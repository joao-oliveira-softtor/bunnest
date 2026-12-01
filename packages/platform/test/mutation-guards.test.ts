import 'reflect-metadata';
import {
  Controller,
  Get,
  MiddlewareConsumer,
  Module,
  Param,
  type NestModule,
} from '@nestjs/common';
import { afterEach, describe, expect, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

// Each test below fails when one specific branch of src is removed (review B-8).
describe('Guards for src branches that no other test pins', () => {
  let t: TestApp;
  const get = (path: string) => request(t).get(path);
  afterEach(() => t.close());

  const mark = (
    _req: unknown,
    res: { setHeader(k: string, v: string): void },
    next: () => void,
  ) => {
    res.setHeader('x-mw', 'ran');
    next();
  };

  // Under a global prefix Nest mounts forRoutes('*') on ["/api$", "/api/*path"]: "/api$" is the exact
  // path of the prefix itself, so it is registered as a route (`all`), as Express does. Registered with
  // `use` it would still run the middleware (Nest runs it once per request), but without req.route.
  it('should mount the exact "$" path of a wildcard under a prefix as a route', async () => {
    @Controller()
    class RootController {
      @Get()
      root() {
        return 'root';
      }

      @Get('x')
      child() {
        return 'child';
      }
    }
    const runs: string[] = [];
    const routes: (string | undefined)[] = [];
    @Module({ controllers: [RootController] })
    class ExactModule implements NestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply(
            (req: { path: string; route?: { path: string } }, _res: unknown, next: () => void) => {
              runs.push(req.path);
              routes.push(req.route?.path);
              next();
            },
          )
          .forRoutes('*');
      }
    }
    t = await bootstrap(ExactModule, { configure: (app) => app.setGlobalPrefix('api') });

    expect((await get('/api')).text).toBe('root');
    expect((await get('/api/x')).text).toBe('child');
    expect(runs).toEqual(['/api', '/api/x']);
    expect(routes).toEqual(['/api', undefined]);
  });

  it('should not apply maxParamLength to middleware, only to routes', async () => {
    @Controller('items')
    class ItemsController {
      @Get(':id')
      byId(@Param('id') id: string) {
        return { length: id.length };
      }
    }
    @Module({ controllers: [ItemsController] })
    class LimitModule implements NestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(mark).forRoutes('items/:id');
      }
    }
    t = await bootstrap(LimitModule, { adapter: { maxParamLength: 5 } });

    const res = await get('/items/abcdef');
    expect(res.status).toBe(414);
    expect(res.headers['x-mw']).toBe('ran');
    expect((await get('/items/abcde')).body).toEqual({ length: 5 });
  });

  it('should answer 414 for a long parameter on an excluded route under a prefix', async () => {
    @Controller('health')
    class HealthController {
      @Get(':id')
      byId(@Param('id') id: string) {
        return { length: id.length };
      }
    }
    @Module({ controllers: [HealthController] })
    class ExcludedModule {}
    t = await bootstrap(ExcludedModule, {
      adapter: { maxParamLength: 5 },
      configure: (app) => app.setGlobalPrefix('v1', { exclude: ['health/:id'] }),
    });

    expect((await get('/health/abcde')).body).toEqual({ length: 5 });
    expect((await get('/health/abcdef')).status).toBe(414);
  });
});
