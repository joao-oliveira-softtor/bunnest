import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Module } from '@nestjs/common';
import { GraphQLModule, Query, Resolver } from '@nestjs/graphql';
import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo';
import { ApolloServer, HeaderMap } from '@apollo/server';
import { YogaDriver, type YogaDriverConfig } from '@graphql-yoga/nestjs';
import { bootstrap, type TestApp } from './helpers.js';

@Resolver()
class HelloResolver {
  @Query(() => String)
  hello() {
    return 'world';
  }
}

// YogaDriver.start() only knows express/fastify/node; this skips that check and mounts Yoga on the
// adapter's own router, rebuilding the Request because the JSON body parser already consumed it.
class BunYogaDriver extends YogaDriver {
  override async start(options: YogaDriverConfig) {
    const { conditionalSchema, ...rest } = options as any;
    const yoga = this.createYogaServer(conditionalSchema, { ...rest, maskedErrors: false });
    this.httpAdapterHost.httpAdapter.all(yoga.graphqlEndpoint, (req: any, res: any, next: any) =>
      (async () => {
        const get = req.method === 'GET' || req.method === 'HEAD';
        const request = new Request(req.native.url, {
          method: req.method,
          headers: req.native.headers,
          body: get ? undefined : JSON.stringify(req.body),
        });
        const r = await yoga.fetch(request, { req, res });
        r.headers.forEach((v: string, k: string) => res.setHeader(k, v));
        res.status(r.status);
        res.send(Buffer.from(await r.arrayBuffer()));
      })().catch(next),
    );
  }
}

@Module({
  imports: [
    GraphQLModule.forRoot<YogaDriverConfig>({
      driver: BunYogaDriver,
      autoSchemaFile: true,
      path: '/graphql',
    }),
  ],
  providers: [HelloResolver],
})
class YogaModule {}

const post = (t: TestApp, query: string) =>
  t.json('/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query }),
  });

describe('@nestjs/graphql with a Yoga driver subclass', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(YogaModule);
  });
  afterAll(() => t.close());

  it('answers a query', async () => {
    const r = await post(t, '{ hello }');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ data: { hello: 'world' } });
  });

  it('reports an unknown field', async () => {
    const r = await post(t, '{ nope }');
    expect(r.body.errors[0].message).toContain('nope');
  });
});

// ApolloDriver.registerServer() only knows express/node/fastify; this runs the server's
// framework-agnostic executeHTTPGraphQLRequest on the adapter's router.
class BunApolloDriver extends ApolloDriver {
  override async registerServer(options: ApolloDriverConfig) {
    const server = new ApolloServer({ ...options } as any);
    await server.start();
    this.httpAdapterHost.httpAdapter.all(options.path!, (req: any, res: any, next: any) =>
      (async () => {
        const r = await server.executeHTTPGraphQLRequest({
          httpGraphQLRequest: {
            method: req.method,
            headers: new HeaderMap(Object.entries(req.headers) as [string, string][]),
            search: new URL(req.native.url).search,
            body: req.body,
          },
          context: async () => ({ req, res }),
        });
        for (const [k, v] of r.headers) res.setHeader(k, v);
        res.status(r.status ?? 200);
        if (r.body.kind !== 'complete') throw new Error('incremental delivery is not covered');
        res.send(r.body.string);
      })().catch(next),
    );
    this.apolloServer = server; // the inherited stop() uses it
  }
}

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: BunApolloDriver,
      autoSchemaFile: true,
      path: '/graphql',
    }),
  ],
  providers: [HelloResolver],
})
class ApolloModule {}

describe('@nestjs/graphql with an Apollo driver subclass', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(ApolloModule);
  });
  afterAll(() => t.close());

  it('answers a query', async () => {
    const r = await post(t, '{ hello }');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ data: { hello: 'world' } });
  });

  it('reports an unknown field', async () => {
    const r = await post(t, '{ nope }');
    expect(r.body.errors[0].message).toContain('nope');
  });
});
