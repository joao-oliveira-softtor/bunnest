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
  Catch,
  UnauthorizedException,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  type GqlExceptionFilter,
  Args,
  Context,
  Field,
  GraphQLModule,
  Int,
  Mutation,
  ObjectType,
  Query,
  Resolver,
  Subscription,
} from '@nestjs/graphql';
import type { ApolloDriverConfig } from '@nestjs/apollo';
import { BunAdapter } from '@softtor/bunnest-platform';
import { map } from 'rxjs';
import { BunApolloDriver } from '../src/apollo.js';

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

// Port of the official cats fixture (nestjs/graphql apollo tests) in code-first form.
@Injectable()
class DenyGuard implements CanActivate {
  canActivate(): boolean {
    throw new UnauthorizedException();
  }
}

// Port of tests/code-first/common/filters/unauthorized.filter.ts
@Catch(UnauthorizedException)
class UnauthorizedFilter implements GqlExceptionFilter {
  catch(exception: UnauthorizedException) {
    exception.message = 'Unauthorized error';
    return exception;
  }
}

@Injectable()
class ShoutInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(map((value) => String(value).toUpperCase()));
  }
}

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
  @UseGuards(DenyGuard)
  @UseFilters(UnauthorizedFilter)
  secret() {
    return 'secret';
  }

  @Query(() => String)
  @UseInterceptors(ShoutInterceptor)
  quiet() {
    return 'quiet';
  }
}

// Port of subscription-over-http.spec.ts: the guard refuses every subscriber, so `resolve`
// must never run when the subscription arrives as a plain HTTP request.
let resolveCalls = 0;

@Resolver()
@UseGuards(DenyGuard)
class AccountsResolver {
  @Query(() => Int)
  balance(): number {
    return 0;
  }

  @Subscription(() => Int, {
    resolve(_payload: unknown, args: { id: number }) {
      resolveCalls++;
      return args.id * 1000;
    },
  })
  balanceChanged(@Args('id', { type: () => Int }) _id: number) {
    throw new Error('Not reached: the guard refuses every subscriber');
  }
}

@Controller('rest')
class RestController {
  @Get()
  ping() {
    return { ok: true };
  }
}

function appModule(options: Partial<ApolloDriverConfig> = {}) {
  @Module({
    imports: [
      GraphQLModule.forRoot<ApolloDriverConfig>({
        driver: BunApolloDriver,
        autoSchemaFile: true,
        path: '/graphql',
        ...options,
      }),
    ],
    controllers: [RestController],
    providers: [HelloResolver, CatsResolver, AccountsResolver, DenyGuard],
  })
  class AppModule {}
  return AppModule;
}

async function boot(options?: Partial<ApolloDriverConfig>, globalPrefix?: string) {
  const app = await NestFactory.create(appModule(options), new BunAdapter(), { logger: false });
  if (globalPrefix) app.setGlobalPrefix(globalPrefix);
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

describe('BunApolloDriver', () => {
  it('answers a query', async () => {
    const r = await run('{ hello }');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ data: { hello: 'world' } });
  });

  it('reports an unknown field with a validation error', async () => {
    const r = await run('{ nope }');
    expect(r.status).toBe(400);
    expect(r.body.errors[0].message).toContain('nope');
    expect(r.body.errors[0].extensions.code).toBe('GRAPHQL_VALIDATION_FAILED');
  });

  it('answers a POST query (graphql-node.spec getCats)', async () => {
    const r = await run('{ getCats { id color weight } }');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ data: { getCats: [{ id: 1, color: 'black', weight: 5 }] } });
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

  it('answers a GET with ?query= and the CSRF preflight header', async () => {
    const app = await boot();
    try {
      const res = await send(app, `/graphql?query=${encodeURIComponent('{ hello }')}`, {
        headers: { 'apollo-require-preflight': 'true' },
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { hello: 'world' } });
    } finally {
      await app.close();
    }
  });

  it('answers a urlencoded POST with query only (preflight header present)', async () => {
    const app = await boot();
    try {
      const res = await send(app, '/graphql', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'apollo-require-preflight': 'true',
        },
        body: new URLSearchParams({ query: '{ hello }' }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { hello: 'world' } });
    } finally {
      await app.close();
    }
  });

  it('refuses a urlencoded POST without the preflight header (CSRF protection)', async () => {
    const app = await boot();
    try {
      const res = await send(app, '/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ query: '{ hello }' }),
      });
      expect(res.status).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('keeps the error message and path of a resolver error', async () => {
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

  it('blocks a guarded resolver as UNAUTHENTICATED (guards-filters.spec)', async () => {
    const r = await run('{ secret }');
    expect(r.status).toBe(200);
    expect(r.body.data).toBeNull();
    expect(r.body.errors[0].path).toEqual(['secret']);
    expect(r.body.errors[0].message).toBe('Unauthorized error');
    expect(r.body.errors[0].extensions.code).toBe('UNAUTHENTICATED');
    expect(r.body.errors[0].extensions.originalError).toEqual({
      statusCode: 401,
      message: 'Unauthorized',
    });
  });

  it('lets an interceptor change the resolver result', async () => {
    const r = await run('{ quiet }');
    expect(r.body).toEqual({ data: { quiet: 'QUIET' } });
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

  it('rejects a GET without the apollo-require-preflight header (CSRF)', async () => {
    const app = await boot();
    try {
      const res = await send(app, `/graphql?query=${encodeURIComponent('{ hello }')}`);
      expect(res.status).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('fails to boot when @nestjs/apollo has no createRejectSubscriptionsPlugin', async () => {
    class OldApolloDriver extends BunApolloDriver {}
    (OldApolloDriver.prototype as any).createRejectSubscriptionsPlugin = undefined;
    const app = NestFactory.create(
      appModule({ driver: OldApolloDriver as any }),
      new BunAdapter(),
      { logger: false },
    );
    await expect(app.then((a) => a.init())).rejects.toThrow('@nestjs/apollo 14.2.2');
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

  it('refuses a subscription operation sent as a POST', async () => {
    resolveCalls = 0;
    const r = await run('subscription { balanceChanged(id: 1) }');
    expect(r.status).toBe(400);
    expect(r.body.data).toBeUndefined();
    expect(r.body.errors).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('Subscription operations are not supported over HTTP'),
        extensions: expect.objectContaining({ code: 'BAD_REQUEST' }),
      }),
    ]);
    expect(resolveCalls).toBe(0);
  });

  it('refuses a subscription operation sent as a GET', async () => {
    resolveCalls = 0;
    const app = await boot();
    try {
      const query = encodeURIComponent('subscription { balanceChanged(id: 1) }');
      const res = await send(app, `/graphql?query=${query}`, {
        headers: { 'apollo-require-preflight': 'true' },
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(resolveCalls).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('still executes queries next to the refused subscription', async () => {
    const r = await run('{ __typename }');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ data: { __typename: 'Query' } });
  });

  it('serves GraphiQL to a browser GET', async () => {
    const app = await boot();
    try {
      const res = await send(app, '/graphql', { headers: { accept: 'text/html' } });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('<title>GraphiQL</title>');
    } finally {
      await app.close();
    }
  });
});
