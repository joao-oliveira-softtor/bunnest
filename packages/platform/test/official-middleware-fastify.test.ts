// Ported from https://github.com/nestjs/nest/tree/v12.6.3/integration/hello-world/e2e/middleware-fastify.spec.ts
// and request-target-node.spec.ts (MIT). Only the cases that do not depend on Fastify-only router options.
import 'reflect-metadata';
import {
  All,
  BadRequestException,
  Controller,
  Get,
  Injectable,
  type MiddlewareConsumer,
  Module,
  type NestMiddleware,
  Options,
  Param,
  Query,
  Req,
  RequestMethod,
  UnauthorizedException,
  VersioningType,
} from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { connect } from 'node:net';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';
import { AppModule } from './middleware-conformance-support.js';
import type { NestBunApplication } from '../src/index.js';

describe('Middleware (generic cases of the Fastify spec)', () => {
  let t: TestApp;

  afterEach(async () => {
    await t.close();
  });

  describe('trailing slash handling', () => {
    @Injectable()
    class AuthMiddleware implements NestMiddleware {
      use(req: any, res: any, next: () => void) {
        if (req.headers['x-auth'] === '1') return next();
        res.statusCode = 401;
        res.end('unauthorized');
      }
    }

    @Controller('users')
    class UsersController {
      @Get()
      findAll() {
        return 'users';
      }

      @Get(':id')
      findOne(@Param('id') id: string) {
        return `user:${id}`;
      }
    }

    @Module({ controllers: [UsersController] })
    class ManualRoutesModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply(AuthMiddleware)
          .forRoutes(
            { path: 'users', method: RequestMethod.ALL },
            { path: 'users/:id', method: RequestMethod.ALL },
          );
      }
    }

    @Module({ controllers: [UsersController] })
    class ControllerRoutesModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(AuthMiddleware).forRoutes(UsersController);
      }
    }

    it.each([
      ['manual routes', ManualRoutesModule],
      ['forRoutes(UsersController)', ControllerRoutesModule],
    ])('does not bypass middleware on a trailing slash variant (%s)', async (_name, module) => {
      t = await bootstrap(module);
      for (const path of ['/users', '/users/', '/users/1']) {
        await request(t).get(path).expect(401, 'unauthorized');
      }
    });
  });

  describe('should return expected values depending on the route', () => {
    const INCLUDED_VALUE = 'test_included';
    const QUERY_VALUE = 'test_query';
    const REQ_URL_VALUE = 'test_req_url';
    const RETURN_VALUE = 'test';
    const WILDCARD_VALUE = 'test_wildcard';

    @Controller()
    class TestController {
      @Get('query')
      query() {
        return RETURN_VALUE;
      }

      @Get('tests/wildcard_nested')
      wildcard_nested() {
        return RETURN_VALUE;
      }

      @Get('tests/included')
      included() {
        return RETURN_VALUE;
      }
    }

    @Controller(QUERY_VALUE)
    class TestQueryController {
      @Get()
      [QUERY_VALUE](@Query('test') test: string) {
        return test;
      }
    }

    @Module({ imports: [AppModule], controllers: [TestController, TestQueryController] })
    class TestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((req: any, res: any, _next: any) => res.end(INCLUDED_VALUE))
          .forRoutes({ path: 'tests/included', method: RequestMethod.POST })
          .apply((req: any, res: any, _next: any) => res.end(REQ_URL_VALUE))
          .forRoutes('req/url/*')
          .apply((req: any, res: any, _next: any) => res.end(WILDCARD_VALUE))
          .forRoutes('tests/*path')
          .apply((req: any, res: any, _next: any) => res.end(QUERY_VALUE))
          .forRoutes('query')
          .apply((req: any, res: any, next: any) => next())
          .forRoutes(TestQueryController)
          .apply((req: any, res: any, _next: any) => res.end(RETURN_VALUE))
          .exclude({ path: QUERY_VALUE, method: -1 as any })
          .forRoutes('*');
      }
    }

    beforeEach(async () => {
      t = await bootstrap(TestModule);
    });

    it(`query?test=${QUERY_VALUE} forRoutes(query)`, () =>
      request(t).get(`/query?test=${QUERY_VALUE}`).expect(200, QUERY_VALUE));

    it(`${QUERY_VALUE}?test=${QUERY_VALUE} forRoutes(${QUERY_VALUE})`, () =>
      request(t).get(`/${QUERY_VALUE}?test=${QUERY_VALUE}`).expect(200, QUERY_VALUE));

    it('forRoutes(req/url/*) matches on the request url', () =>
      request(t).get('/req/url/test').expect(200, REQ_URL_VALUE));

    it('GET forRoutes(POST tests/included) falls to the wildcard middleware', () =>
      request(t).get('/tests/included').expect(200, WILDCARD_VALUE));

    it('POST forRoutes(POST tests/included)', () =>
      request(t).post('/tests/included').expect(200, INCLUDED_VALUE));

    // Spec (Fastify decodes the path): INCLUDED_VALUE. Express matches the raw path, so "%69" never
    // equals "i" for the POST middleware and the "tests/*path" one answers (checked on ExpressAdapter).
    it('POST forRoutes(POST /tests/%69ncluded) is not matched by the POST middleware, as in Express', () =>
      request(t).post('/tests/%69ncluded').expect(200, WILDCARD_VALUE));
  });

  describe('should execute middleware only once for given routes', () => {
    class CountingMiddleware implements NestMiddleware {
      use(req: any, _res: any, next: () => void) {
        req.middlewareExecutionCount = (req.middlewareExecutionCount ?? 0) + 1;
        next();
      }
    }

    const count = (req: any) => ({
      success: (req.middlewareExecutionCount ?? 0) === 1,
      actual: req.middlewareExecutionCount ?? 0,
      expected: 1,
    });

    @Controller()
    class AbcController {
      @Get('/a')
      a(@Req() req: any) {
        return count(req);
      }

      @Get('/a/b')
      ab(@Req() req: any) {
        return count(req);
      }

      @Get('/a/b/c')
      abc(@Req() req: any) {
        return count(req);
      }

      @Get('/similar')
      withSimilar(@Req() req: any) {
        return count(req);
      }

      @Get('/similar/test')
      withSimilarTest(@Req() req: any) {
        return count(req);
      }

      @Get('/similar/:id')
      withSimilarId(@Req() req: any) {
        return count(req);
      }
    }

    @Module({ controllers: [AbcController] })
    class OnceModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(CountingMiddleware).forRoutes(AbcController);
      }
    }

    it.each(['/a/b/c', '/a/b', '/a', '/similar', '/similar/test', '/similar/arbitrary'])(
      'GET %s runs the middleware once',
      async (path) => {
        t = await bootstrap(OnceModule);
        await request(t).get(path).expect(200, { success: true, actual: 1, expected: 1 });
      },
    );
  });

  describe('should have data attached in middleware', () => {
    @Controller()
    class DataController {
      @Get('data')
      data(@Req() req: any) {
        return { success: true, extras: req.extras, pong: req.headers.ping };
      }

      @Get('pong')
      pong(@Req() req: any) {
        return { success: true, pong: req.headers.ping };
      }

      @Get('')
      rootPath() {
        return { success: true, root: true };
      }

      @Get('record/:id')
      record(@Param('id') id: string) {
        return { success: true, record: id };
      }
    }

    @Module({ controllers: [DataController] })
    class DataModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((req: any, res: any, next: any) => {
            req.extras = { data: 'Data attached in middleware' };
            req.headers['ping'] = 'pong';
            // When the global prefix is set and the route is the root path
            if (req.originalUrl === '/api') {
              return res.end(JSON.stringify({ success: true, pong: 'pong' }));
            }
            next();
          })
          .forRoutes('{*path}');
      }
    }

    const createApp = async (configure: (app: NestBunApplication) => void) => {
      t = await bootstrap(DataModule, { configure });
    };

    it('with global prefix and exclude pattern with wildcard', async () => {
      await createApp((app) => app.setGlobalPrefix('/api', { exclude: ['/record/{*path}'] }));
      await request(t).get('/api/pong').expect(200, { success: true, pong: 'pong' });
      await request(t).get('/record/abc123').expect(200, { success: true, record: 'abc123' });
    });

    it('with global prefix and exclude pattern with parameter', async () => {
      await createApp((app) => app.setGlobalPrefix('/api', { exclude: ['/record/:id'] }));
      await request(t).get('/record/abc123').expect(200, { success: true, record: 'abc123' });
      await request(t).get('/api/pong').expect(200, { success: true, pong: 'pong' });
    });

    it("with global prefix and exclude of '/' (string exclude, root route)", async () => {
      await createApp((app) => app.setGlobalPrefix('/api', { exclude: ['/'] }));
      await request(t).get('/').expect(200, { success: true, root: true });
    });

    it('with global prefix and global prefix options', async () => {
      await createApp((app) => app.setGlobalPrefix('/api', { exclude: ['/'] }));
      await request(t)
        .get('/api/data')
        .expect(200, {
          success: true,
          extras: { data: 'Data attached in middleware' },
          pong: 'pong',
        });
      await request(t).get('/').expect(200, { success: true, root: true });
    });
  });

  describe('should handle exceptions thrown from a middleware', () => {
    @Injectable()
    class ThrowingMiddleware implements NestMiddleware {
      use(req: any, _res: any, next: () => void) {
        if (req.headers['x-throw'] === 'error-body') {
          throw new UnauthorizedException(new Error('invalid signature'));
        }
        if (req.headers['x-throw'] === 'unserializable-body') {
          throw new BadRequestException({ n: 10n });
        }
        next();
      }
    }

    @Controller('protected')
    class ProtectedController {
      @Get()
      findAll() {
        return 'protected';
      }
    }

    @Module({ controllers: [ProtectedController] })
    class ThrowingMiddlewareModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(ThrowingMiddleware).forRoutes(ProtectedController);
      }
    }

    beforeEach(async () => {
      t = await bootstrap(ThrowingMiddlewareModule);
    });

    it('should send the status of an HttpException whose body is an Error', () =>
      request(t)
        .get('/protected')
        .set('x-throw', 'error-body')
        .expect(401, { statusCode: 401, message: 'Unauthorized' }));

    it('should send the internal server error response when the exception layer fails', async () => {
      await request(t)
        .get('/protected')
        .set('x-throw', 'unserializable-body')
        .expect(500, { statusCode: 500, message: 'Internal server error' });
      await request(t).get('/protected').expect(200);
    });
  });

  describe('request target forms', () => {
    const MIDDLEWARE_RETURN_VALUE = 'middleware_return';
    const HANDLER_RETURN_VALUE = 'handler_return';

    @Controller('users')
    class UsersController {
      @Get()
      findAll() {
        return HANDLER_RETURN_VALUE;
      }
    }

    @Controller()
    class RootController {
      @Options()
      options() {
        return 'root options';
      }
    }

    @Module({ controllers: [UsersController, RootController] })
    class RequestTargetModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((_req: any, res: any, _next: any) => res.end(MIDDLEWARE_RETURN_VALUE))
          .forRoutes({ path: 'users', method: RequestMethod.GET });
      }
    }

    let port: number;

    /** fetch normalizes the request target, so the request is written to the socket by hand. */
    const sendRawRequest = (requestTarget: string, method = 'GET') =>
      new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
        let response = '';
        const socket = connect(port, '127.0.0.1', () => {
          socket.write(
            `${method} ${requestTarget} HTTP/1.1\r\n` +
              `Host: 127.0.0.1:${port}\r\n` +
              `Connection: close\r\n\r\n`,
          );
        });
        socket.setEncoding('utf8');
        socket.on('data', (chunk) => (response += chunk));
        socket.on('error', reject);
        socket.on('end', () => {
          const [head, body = ''] = response.split('\r\n\r\n');
          resolve({ statusCode: Number(head!.split(' ')[1]), body });
        });
      });

    beforeEach(async () => {
      t = await bootstrap(RequestTargetModule);
      port = Number(new URL(t.url).port);
    });

    it('runs middleware for an origin-form request target', async () => {
      const response = await sendRawRequest('/users');
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(MIDDLEWARE_RETURN_VALUE);
    });

    it('does not bypass middleware with an absolute-form request target', async () => {
      const response = await sendRawRequest(`http://127.0.0.1:${port}/users`);
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe(MIDDLEWARE_RETURN_VALUE);
    });

    // Bun.serve rewrites an absolute-form target without a path before the adapter sees it:
    // "http://host?a/users" arrives as "/?a/users" (Express on Node reports the original target).
    // The property of the spec holds: the route never runs without its middleware.
    it('answers an absolute-form request target whose query precedes a "/" with the not-found handler', async () => {
      const response = await sendRawRequest(`http://127.0.0.1:${port}?a/users`);
      expect(response.statusCode).toBe(404);
      expect(JSON.parse(response.body)).toEqual({
        message: 'Cannot GET /?a/users',
        error: 'Not Found',
        statusCode: 404,
      });
    });

    // Bun limit: Bun.serve's HTTP parser answers 400 with an empty body to "*users" and "OPTIONS *"
    // before fetch() runs (Express on Node answers 404 "Cannot GET *users" / "Cannot OPTIONS *").
    it('does not run the route without its middleware for a request target starting with "*" (Bun answers 400)', async () => {
      const response = await sendRawRequest('*users');
      expect(response.statusCode).toBe(400);
      expect(response.body).toBe('');
    });

    it('rejects "OPTIONS *" before the adapter (Bun answers 400)', async () => {
      const response = await sendRawRequest('*', 'OPTIONS');
      expect(response.statusCode).toBe(400);
      expect(response.body).toBe('');
    });
  });

  describe('empty route parameters', () => {
    const MIDDLEWARE_RETURN_VALUE = 'middleware_return';
    const handlerCalls: string[] = [];

    @Controller('users')
    class UsersController {
      @Get(':id')
      findOne(@Param('id') id: string) {
        handlerCalls.push(`findOne:${id}`);
        return `user:${id}`;
      }

      @Get(':id/profile')
      profile(@Param('id') id: string) {
        handlerCalls.push(`profile:${id}`);
        return `profile:${id}`;
      }
    }

    @Controller('ranges')
    class RangesController {
      @Get(':from-:to')
      range(@Param('from') from: string, @Param('to') to: string) {
        handlerCalls.push(`range:${from}-${to}`);
        return `range:${from}-${to}`;
      }
    }

    @Controller('actions')
    class ActionsController {
      @All(':id/run')
      run(@Param('id') id: string) {
        handlerCalls.push(`run:${id}`);
        return `run:${id}`;
      }
    }

    @Controller({ path: 'versioned', version: '1' })
    class VersionedController {
      @Get(':id/profile')
      profile(@Param('id') id: string) {
        handlerCalls.push(`versioned:${id}`);
        return `versioned:${id}`;
      }
    }

    // Both parameters have the same name: the handler gets the last value
    @Controller('projects/:id/tasks')
    class TasksController {
      @Get(':id')
      findOne(@Param('id') id: string) {
        handlerCalls.push(`task:${id}`);
        return `task:${id}`;
      }
    }

    @Module({
      controllers: [
        UsersController,
        RangesController,
        ActionsController,
        VersionedController,
        TasksController,
      ],
    })
    class EmptyRouteParamsModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((_req: any, res: any, _next: any) => res.end(MIDDLEWARE_RETURN_VALUE))
          .forRoutes(
            UsersController,
            RangesController,
            ActionsController,
            VersionedController,
            TasksController,
          );
      }
    }

    const createApp = async (globalPrefix?: string) => {
      t = await bootstrap(EmptyRouteParamsModule, {
        configure: (app) => {
          if (globalPrefix) app.setGlobalPrefix(globalPrefix);
          app.enableVersioning({ type: VersioningType.HEADER, header: 'X-API-Version' });
        },
      });
    };

    const expectNotFound = async (
      method: 'GET' | 'HEAD' | 'POST',
      path: string,
      headers: Record<string, string> = {},
    ) => {
      const response = await t.fetch(path, { method, headers });
      expect(response.status).toBe(404);
      expect(handlerCalls).toEqual([]);
      return response;
    };

    beforeEach(() => {
      handlerCalls.length = 0;
    });

    it('responds with 404 to an empty route parameter at the end of the path', async () => {
      await createApp();
      await expectNotFound('GET', '/users/');
    });

    it('responds with 404 to an empty route parameter in the HEAD route generated for a GET route', async () => {
      await createApp();
      await expectNotFound('HEAD', '/users//profile');
    });

    it('responds with 404 to an empty route parameter in a multi-parameter segment', async () => {
      await createApp();
      await request(t).get('/ranges/a-b').expect(200, MIDDLEWARE_RETURN_VALUE);
      await expectNotFound('GET', '/ranges/-b');
      await expectNotFound('GET', '/ranges/a-');
    });

    it('responds with 404 to an empty value of a repeated route parameter name', async () => {
      await createApp();
      await request(t).get('/projects/1/tasks/5').expect(200, MIDDLEWARE_RETURN_VALUE);
      await expectNotFound('GET', '/projects//tasks/5');
      await expectNotFound('HEAD', '/projects//tasks/5');
      await expectNotFound('GET', '/projects/1/tasks/');
    });

    it('responds with 404 to an empty value of a parameter name repeated by the global prefix', async () => {
      await createApp('tenants/:id');
      await request(t).get('/tenants/1/users/5').expect(200, MIDDLEWARE_RETURN_VALUE);
      await expectNotFound('GET', '/tenants//users/5');
    });

    it('responds with 404 to an empty route parameter of an @All() route', async () => {
      await createApp();
      await request(t).post('/actions/1/run').expect(200, MIDDLEWARE_RETURN_VALUE);
      await expectNotFound('GET', '/actions//run');
      await expectNotFound('POST', '/actions//run');
    });

    it('responds with 404 to an empty route parameter of a versioned route', async () => {
      await createApp();
      const headers = { 'X-API-Version': '1' };
      await request(t)
        .get('/versioned/1/profile')
        .set(headers)
        .expect(200, MIDDLEWARE_RETURN_VALUE);
      await expectNotFound('GET', '/versioned//profile', headers);
      await expectNotFound('HEAD', '/versioned//profile', headers);
    });
  });
});
