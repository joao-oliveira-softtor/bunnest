import { afterEach, describe, it } from 'bun:test';
import {
  Controller,
  Get,
  Module,
  Post,
  Req,
  RequestMethod,
  type MiddlewareConsumer,
} from '@nestjs/common';
import type { BunResponse } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

const MIDDLEWARE_VALUE = 'middleware';
const MIDDLEWARE_PARAM_VALUE = 'middleware_param';

@Controller()
class AppController {
  @Get('hello/:name')
  getHello(@Req() req: any): string {
    return 'Hello: ' + req.extras?.data;
  }

  @Get('params')
  getParams(@Req() req: any): any {
    return req.middlewareParams;
  }

  @Get('health')
  getHealth(): string {
    return 'up';
  }

  @Get('test')
  getTest(): string {
    return 'test';
  }

  @Post('test')
  postTest(): string {
    return 'test';
  }

  @Get()
  getHome(@Req() req: any) {
    return 'Extras: ' + req.extras?.data + ', Count: ' + req.count;
  }

  @Get('count')
  getCount(@Req() req: any) {
    return req.count;
  }
}

@Module({
  controllers: [AppController],
})
class AppModule {
  private count = 0;
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((_req: unknown, res: BunResponse) => res.end(MIDDLEWARE_VALUE))
      .forRoutes({ path: MIDDLEWARE_VALUE, method: RequestMethod.GET })
      .apply((_req: unknown, res: BunResponse) => res.status(201).end(MIDDLEWARE_VALUE))
      .forRoutes({ path: MIDDLEWARE_VALUE, method: RequestMethod.POST })
      .apply((_req: unknown, res: BunResponse) => res.end(MIDDLEWARE_PARAM_VALUE))
      .forRoutes({
        path: MIDDLEWARE_VALUE + '/*path',
        method: RequestMethod.GET,
      })
      .apply((_req: unknown, res: BunResponse) => res.status(201).end(MIDDLEWARE_PARAM_VALUE))
      .forRoutes({
        path: MIDDLEWARE_VALUE + '/*path',
        method: RequestMethod.POST,
      })
      .apply((req: any, _res: BunResponse, next: () => void) => {
        req.extras = { data: 'Data attached in middleware' };
        next();
      })
      .forRoutes({ path: '*path', method: RequestMethod.GET })
      .apply((req: any, _res: BunResponse, next: () => void) => {
        req.middlewareParams = req.params;
        next();
      })
      .forRoutes({ path: '*path', method: RequestMethod.GET })
      .apply((req: any, _res: BunResponse, next: () => void) => {
        this.count += 1;
        req.count = this.count;
        next();
      })
      .forRoutes('*path');
  }
}

describe('Global prefix', () => {
  let t: TestApp;

  it(`should use the global prefix`, async () => {
    t = await bootstrap(AppModule, {
      configure: (app) => app.setGlobalPrefix('/api/v1'),
    });

    await request(t).get('/health').expect(404);

    await request(t).get('/api/v1/health').expect(200);
  });

  it(`should exclude the path as string`, async () => {
    t = await bootstrap(AppModule, {
      configure: (app) => app.setGlobalPrefix('/api/v1', { exclude: ['/test', '/middleware'] }),
    });
    await request(t).get('/test').expect(200);
    await request(t).post('/test').expect(201);

    await request(t).get('/api/v1/test').expect(404);
    await request(t).post('/api/v1/test').expect(404);

    await request(t).get('/middleware').expect(200, MIDDLEWARE_VALUE);
    await request(t).post('/middleware').expect(201, MIDDLEWARE_VALUE);

    await request(t).get('/api/v1/middleware').expect(404);
    await request(t).post('/api/v1/middleware').expect(404);
  });

  it(`should exclude a path written with a trailing slash`, async () => {
    t = await bootstrap(AppModule, {
      configure: (app) => app.setGlobalPrefix('/api/v1', { exclude: ['health/'] }),
    });

    await request(t).get('/health').expect(200, 'up');
    await request(t).get('/api/v1/health').expect(404);
  });

  it(`should exclude the path as RouteInfo`, async () => {
    t = await bootstrap(AppModule, {
      configure: (app) =>
        app.setGlobalPrefix('/api/v1', {
          exclude: [
            { path: '/health', method: RequestMethod.GET },
            { path: '/middleware', method: RequestMethod.POST },
          ],
        }),
    });

    await request(t).get('/health').expect(200);

    await request(t).get('/middleware').expect(404);
    await request(t).post('/middleware').expect(201, MIDDLEWARE_VALUE);

    await request(t).get('/api/v1/health').expect(404);

    await request(t).get('/api/v1/middleware').expect(200, MIDDLEWARE_VALUE);
    await request(t).post('/api/v1/middleware').expect(404);
  });

  it(`should only exclude the GET RequestMethod`, async () => {
    t = await bootstrap(AppModule, {
      configure: (app) =>
        app.setGlobalPrefix('/api/v1', {
          exclude: [{ path: '/test', method: RequestMethod.GET }],
        }),
    });

    await request(t).get('/test').expect(200);

    await request(t).post('/test').expect(404);

    await request(t).post('/api/v1/test').expect(201);
  });

  it(`should exclude the path as a mix of string and RouteInfo`, async () => {
    t = await bootstrap(AppModule, {
      configure: (app) =>
        app.setGlobalPrefix('/api/v1', {
          exclude: ['test', { path: '/health', method: RequestMethod.GET }],
        }),
    });

    await request(t).get('/health').expect(200);

    await request(t).get('/test').expect(200);
  });

  it(`should exclude the path with route param`, async () => {
    t = await bootstrap(AppModule, {
      configure: (app) =>
        app.setGlobalPrefix('/api/v1', {
          exclude: ['/hello/:name', '/middleware/:name'],
        }),
    });

    await request(t).get('/hello/foo').expect(200, 'Hello: Data attached in middleware');

    await request(t).get('/middleware/foo').expect(200, MIDDLEWARE_PARAM_VALUE);

    await request(t).get('/api/v1/middleware/foo').expect(404);
  });

  it(`should get the params in the global prefix`, async () => {
    t = await bootstrap(AppModule, {
      configure: (app) => app.setGlobalPrefix('/api/:tenantId'),
    });

    await request(t)
      .get('/api/test/params')
      .expect(200, { tenantId: 'test', path: ['params'] });
  });

  it(`should execute middleware only once`, async () => {
    t = await bootstrap(AppModule, {
      configure: (app) => app.setGlobalPrefix('/api', { exclude: ['/'] }),
    });

    await request(t).get('/').expect(200, 'Extras: Data attached in middleware, Count: 1');
    await request(t).get('/api/count').expect(200, '2');
  });

  it(`should run a wildcard middleware bound to a method under the prefix when the root path is excluded`, async () => {
    t = await bootstrap(AppModule, {
      configure: (app) => app.setGlobalPrefix('/api', { exclude: ['/', 'health'] }),
    });

    await request(t).get('/api/hello/foo').expect(200, 'Hello: Data attached in middleware');
    await request(t)
      .get('/api/params')
      .expect(200, { path: ['params'] });
    await request(t).get('/').expect(200, 'Extras: Data attached in middleware, Count: 3');
    await request(t).get('/api/count').expect(200, '4');
  });

  afterEach(async () => {
    await t.close();
  });
});
