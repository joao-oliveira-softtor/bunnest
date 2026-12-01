import 'reflect-metadata';
import { describe, expect, it } from 'bun:test';
import {
  type CallHandler,
  type CanActivate,
  Controller,
  Get,
  Injectable,
  Module,
  type NestInterceptor,
  type ExecutionContext,
  UnauthorizedException,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  Args,
  Context,
  GraphQLModule,
  Int,
  Mutation,
  ObjectType,
  Field,
  Query,
  Resolver,
  Subscription,
} from '@nestjs/graphql';
import type { YogaDriverConfig } from '@graphql-yoga/nestjs';
import { BunAdapter, type BodyParserOptions, type ParserType } from '@softtor/bunnest-platform';

import { GraphQLObjectType, GraphQLSchema, GraphQLString } from 'graphql';
import { map } from 'rxjs';
import { BunYogaDriver } from '../src/yoga.js';

@ObjectType()
class Cat {
  @Field(() => Int) id!: number;
  @Field() color!: string;
  @Field(() => Int) weight!: number;
}

@Resolver()
class HelloResolver {
  @Query(() => String)
  hello() {
    return 'world';
  }
}

// Port of the official cats fixture (nestjs/__tests__/fixtures/graphql) in code-first form.
@Injectable()
class DenyGuard implements CanActivate {
  canActivate(): boolean {
    throw new UnauthorizedException();
  }
}

@Injectable()
class ShoutInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(map((value) => String(value).toUpperCase()));
  }
}

const greetings = ['Hi', 'Bonjour', 'Hola', 'Ciao', 'Zdravo'];
let onTicksEnded: () => void = () => {};

@Resolver()
class CatsResolver {
  @Query(() => [Cat])
  getCats() {
    return [{ id: 1, color: 'black', weight: 5 }];
  }

  @Mutation(() => Cat)
  createCat(@Args('color') color: string) {
    return { id: 2, color, weight: 5 };
  }

  @Query(() => String)
  fails(): string {
    throw new Error('boom');
  }

  @Query(() => String)
  header(@Context('req') req: { headers: Record<string, string> }) {
    return req.headers['x-test'] ?? 'none';
  }

  @Query(() => String)
  cookies(@Context('res') res: { cookie: (name: string, value: string) => void }) {
    res.cookie('a', '1');
    res.cookie('b', '2');
    return 'baked';
  }

  @Query(() => String)
  @UseGuards(DenyGuard)
  secret() {
    return 'secret';
  }

  @Query(() => String)
  @UseInterceptors(ShoutInterceptor)
  quiet() {
    return 'quiet';
  }

  @Subscription(() => String)
  async *greetings() {
    for (const hi of greetings) yield { greetings: hi };
  }

  @Subscription(() => String, {
    filter: (payload: { filteredGreetings: string }, variables: { firstLetter: string }) =>
      payload.filteredGreetings.toLowerCase().startsWith(variables.firstLetter.toLowerCase()),
  })
  async *filteredGreetings(@Args('firstLetter') _firstLetter: string) {
    for (const hi of greetings) yield { filteredGreetings: hi };
  }

  @Subscription(() => String)
  async *ticks() {
    try {
      for (;;) {
        yield { ticks: 'tick' };
        await Bun.sleep(10);
      }
    } finally {
      onTicksEnded();
    }
  }
}

@Controller('rest')
class RestController {
  @Get()
  ping() {
    return { ok: true };
  }
}

function appModule(options: Partial<YogaDriverConfig> = {}) {
  @Module({
    imports: [
      GraphQLModule.forRoot<YogaDriverConfig>({
        driver: BunYogaDriver,
        autoSchemaFile: true,
        path: '/graphql',
        ...options,
      }),
    ],
    controllers: [RestController],
    providers: [HelloResolver, CatsResolver],
  })
  class AppModule {}
  return AppModule;
}

async function boot(options?: Partial<YogaDriverConfig>, globalPrefix?: string) {
  const app = await NestFactory.create(appModule(options), new BunAdapter(), { logger: false });
  if (globalPrefix) app.setGlobalPrefix(globalPrefix);
  await app.init();
  return app;
}

async function bootParsed(parser: [ParserType, BodyParserOptions]) {
  const app = await NestFactory.create(appModule(), new BunAdapter(), {
    logger: false,
    bodyParser: false,
  });
  (app.getHttpAdapter() as BunAdapter).useBodyParser(parser[0], false, parser[1]);
  await app.init();
  return app;
}

function send(app: { getHttpAdapter: () => unknown }, path: string, init?: RequestInit) {
  return (app.getHttpAdapter() as BunAdapter).fetch(new Request(`http://localhost${path}`, init));
}

function post(query: string, headers: Record<string, string> = {}): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ query }),
  };
}

async function run(query: string) {
  const app = await boot();
  try {
    const res = await send(app, '/graphql', post(query));
    return { status: res.status, body: (await res.json()) as any };
  } finally {
    await app.close();
  }
}

describe('BunYogaDriver', () => {
  it('answers a query', async () => {
    const r = await run('{ hello }');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ data: { hello: 'world' } });
  });

  it('reports an unknown field', async () => {
    const r = await run('{ nope }');
    expect(r.body.errors[0].message).toContain('nope');
  });

  it('answers a POST query (graphql-node.spec getCats)', async () => {
    const app = await boot();
    try {
      const res = await send(app, '/graphql', post('{ getCats { id color weight } }'));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        data: { getCats: [{ id: 1, color: 'black', weight: 5 }] },
      });
    } finally {
      await app.close();
    }
  });

  it('runs a mutation with variables', async () => {
    const app = await boot();
    try {
      const res = await send(app, '/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query: 'mutation ($color: String!) { createCat(color: $color) { id color } }',
          variables: { color: 'white' },
        }),
      });
      expect(await res.json()).toEqual({ data: { createCat: { id: 2, color: 'white' } } });
    } finally {
      await app.close();
    }
  });

  it('answers a GET with ?query=', async () => {
    const app = await boot();
    try {
      const res = await send(app, `/graphql?query=${encodeURIComponent('{ hello }')}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { hello: 'world' } });
    } finally {
      await app.close();
    }
  });

  it('answers a urlencoded POST with query only', async () => {
    const app = await boot();
    try {
      const res = await send(app, '/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ query: '{ hello }' }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { hello: 'world' } });
    } finally {
      await app.close();
    }
  });

  it('keeps the error message and path of a resolver error (maskedErrors off)', async () => {
    const r = await run('{ fails }');
    expect(r.body.errors[0].message).toBe('boom');
    expect(r.body.errors[0].path).toEqual(['fails']);
  });

  it('reads a request header through @Context(req)', async () => {
    const app = await boot();
    try {
      const res = await send(app, '/graphql', post('{ header }', { 'x-test': 'from-client' }));
      expect(await res.json()).toEqual({ data: { header: 'from-client' } });
    } finally {
      await app.close();
    }
  });

  it('blocks a guarded resolver before it runs', async () => {
    const r = await run('{ secret }');
    expect(r.status).toBe(200);
    expect(r.body.data).toBeNull();
    expect(r.body.errors[0].path).toEqual(['secret']);
    expect(r.body.errors[0].message).toBe('Unauthorized');
  });

  it('lets an interceptor change the resolver result', async () => {
    const r = await run('{ quiet }');
    expect(r.body).toEqual({ data: { quiet: 'QUIET' } });
  });

  it('serves GraphiQL to a browser GET', async () => {
    const app = await boot();
    try {
      const res = await send(app, '/graphql', { headers: { accept: 'text/html' } });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('<title>Yoga GraphiQL</title>');
    } finally {
      await app.close();
    }
  });

  it('keeps the response headers Yoga sets', async () => {
    const r = await send(await boot(), '/graphql', post('{ hello }'));
    expect(r.headers.get('content-type')).toContain('application/json');
  });

  it('does not serve GraphiQL when graphiql is false', async () => {
    const app = await boot({ graphiql: false });
    try {
      const res = await send(app, '/graphql', { headers: { accept: 'text/html' } });
      expect(await res.text()).not.toContain('GraphiQL');
    } finally {
      await app.close();
    }
  });

  // The body parser has consumed the stream, so the driver rebuilds the Request for Yoga.
  describe.each([
    ['text', 'a string'],
    ['raw', 'a Buffer'],
  ] as const)('with the %s body parser', (kind, what) => {
    it(`forwards ${what} body to Yoga`, async () => {
      const app = await bootParsed([kind, { type: 'application/json' }]);
      try {
        const res = await send(app, '/graphql', post('{ hello }'));
        expect(await res.json()).toEqual({ data: { hello: 'world' } });
      } finally {
        await app.close();
      }
    });
  });

  it('sends a parsed form body to Yoga as JSON when the request has no content-type', async () => {
    const app = await bootParsed(['urlencoded', { type: () => true }]);
    try {
      const res = await send(app, '/graphql', {
        method: 'POST',
        body: new TextEncoder().encode('query=%7B+hello+%7D'),
      });
      expect(await res.json()).toEqual({ data: { hello: 'world' } });
    } finally {
      await app.close();
    }
  });

  it('forwards an empty parsed JSON object as no body', async () => {
    const app = await boot();
    try {
      const res = await send(app, '/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(res.status).toBe(400);
      expect((await res.json()).errors[0].message).toBe('POST body sent invalid JSON.');
    } finally {
      await app.close();
    }
  });

  it('does not serve sub-paths of the GraphQL endpoint', async () => {
    const app = await boot();
    try {
      const res = await send(app, '/graphql/anything', post('{ hello }'));
      expect(res.status).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('sends two cookies set by a resolver as separate Set-Cookie headers', async () => {
    const app = await boot();
    try {
      const res = await send(app, '/graphql', post('{ cookies }'));
      expect(await res.json()).toEqual({ data: { cookies: 'baked' } });
      expect(res.headers.getSetCookie()).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it('serves a REST controller next to the GraphQL endpoint', async () => {
    const app = await boot();
    try {
      const res = await send(app, '/rest');
      expect(await res.json()).toEqual({ ok: true });
    } finally {
      await app.close();
    }
  });

  it('serves a custom endpoint path', async () => {
    const app = await boot({ path: '/custom' });
    try {
      const res = await send(app, '/custom', post('{ hello }'));
      expect(await res.json()).toEqual({ data: { hello: 'world' } });
    } finally {
      await app.close();
    }
  });

  it('mounts the endpoint under the global prefix', async () => {
    const app = await boot({ useGlobalPrefix: true }, '/api/v1');
    try {
      const res = await send(app, '/api/v1/graphql', post('{ hello }'));
      expect(await res.json()).toEqual({ data: { hello: 'world' } });
    } finally {
      await app.close();
    }
  });

  it('answers the schema of conditionalSchema instead of the code-first one', async () => {
    const app = await boot({
      conditionalSchema: async () =>
        new GraphQLSchema({
          query: new GraphQLObjectType({
            name: 'Query',
            fields: { dog: { type: GraphQLString, resolve: () => 'Bingo' } },
          }),
        }),
    } as Partial<YogaDriverConfig>);
    try {
      const res = await send(app, '/graphql', post('{ dog }'));
      expect(await res.json()).toEqual({ data: { dog: 'Bingo' } });
    } finally {
      await app.close();
    }
  });

  it('refuses definitions.path without a schema', async () => {
    const driver = new BunYogaDriver();
    await expect(driver.start({ definitions: { path: 'unused.ts' } } as never)).rejects.toThrow(
      'Schema is required when generating definitions',
    );
  });

  it('streams the five greetings of a subscription over SSE', async () => {
    const app = await boot();
    try {
      const res = await send(app, '/graphql', post('subscription { greetings }'));
      const events = greetings
        .map((hi) => `event: next\ndata: {"data":{"greetings":"${hi}"}}\n\n`)
        .join('');
      expect(await res.text()).toBe(`:\n\n${events}event: complete\ndata:\n\n`);
    } finally {
      await app.close();
    }
  });

  it('applies the @Subscription filter to each emitted value', async () => {
    const app = await boot();
    try {
      const res = await send(
        app,
        '/graphql',
        post('subscription { filteredGreetings(firstLetter: "H") }'),
      );
      expect(await res.text()).toBe(
        ':\n\n' +
          'event: next\ndata: {"data":{"filteredGreetings":"Hi"}}\n\n' +
          'event: next\ndata: {"data":{"filteredGreetings":"Hola"}}\n\n' +
          'event: complete\ndata:\n\n',
      );
    } finally {
      await app.close();
    }
  });

  it('runs the subscription generator finally block when the client disconnects', async () => {
    const ended = new Promise<void>((resolve) => (onTicksEnded = resolve));
    const app = await boot();
    await app.listen(0);
    try {
      const url = (await app.getUrl()) + '/graphql';
      const abort = new AbortController();
      const res = await fetch(url, { ...post('subscription { ticks }'), signal: abort.signal });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      while (!text.includes('event: next')) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error('stream ended before the first event');
        text += decoder.decode(chunk.value);
      }
      abort.abort();

      let timer!: ReturnType<typeof setTimeout>;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('generator finally did not run')), 2000);
      });
      try {
        await Promise.race([ended, deadline]);
      } finally {
        clearTimeout(timer);
      }
    } finally {
      await app.close();
    }
  });
});
