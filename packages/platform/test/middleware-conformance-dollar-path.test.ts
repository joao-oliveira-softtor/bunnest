import 'reflect-metadata';
import { Controller, Get, MiddlewareConsumer, Module, RequestMethod } from '@nestjs/common';
import type { RouteInfo } from '@nestjs/common/internal';
import { afterEach, describe, expect, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

const MIDDLEWARE_VALUE = 'middleware';

@Controller('prices')
class PricesController {
  // The path really ends in "$", which the core also uses to mark a path
  // that matches exactly
  @Get('usd$')
  usd() {
    return 'usd';
  }

  @Get('usd')
  usdLegacy() {
    return 'usd-legacy';
  }
}

describe.each(['Express'])('Middleware - route path ending in "$" (%s)', () => {
  let t: TestApp;

  const createApp = async (
    route: typeof PricesController | string | RouteInfo,
    prefix?: string,
  ) => {
    @Module({ controllers: [PricesController] })
    class TestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((req: any, res: any, _next: any) => res.end(MIDDLEWARE_VALUE))
          .forRoutes(route);
      }
    }

    t = await bootstrap(TestModule, {
      configure: (app) => {
        if (prefix) {
          app.setGlobalPrefix(prefix);
        }
      },
    });
  };

  afterEach(async () => {
    await t.close();
  });

  it.each([
    ['the controller', PricesController],
    ['a plain string', 'prices/usd$'],
    ['a route', { path: 'prices/usd$', method: RequestMethod.GET }],
  ] as const)('should run on the "$" route bound by %s', async (__, route) => {
    await createApp(route);
    await request(t).get('/prices/usd$').expect(200, MIDDLEWARE_VALUE);
  });

  it('should not run on the route without the "$" bound by a route with it', async () => {
    await createApp({ path: 'prices/usd$', method: RequestMethod.GET });
    await request(t).get('/prices/usd').expect(200, 'usd-legacy');
  });

  it('should run on the "$" route under a global prefix', async () => {
    await createApp(PricesController, 'api');
    await request(t).get('/api/prices/usd$').expect(200, MIDDLEWARE_VALUE);
  });

  // The cases above only use a route that literally ends in "$". The "$" Nest itself appends to the
  // prefix root of forRoutes('*') goes through the exact-route branch of the adapter (`all`, not `use`),
  // so the middleware sees req.route there.
  it('should run on the "$" prefix root as a route when bound by "*" under a global prefix', async () => {
    let route: string | undefined;
    @Module({ controllers: [PricesController] })
    class WildcardModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((req: any, res: any, _next: any) => {
            route = req.route?.path;
            res.end(MIDDLEWARE_VALUE);
          })
          .forRoutes('*');
      }
    }
    t = await bootstrap(WildcardModule, { configure: (app) => app.setGlobalPrefix('api') });

    await request(t).get('/api').expect(200, MIDDLEWARE_VALUE);
    expect(route).toBe('/api');
  });
});
