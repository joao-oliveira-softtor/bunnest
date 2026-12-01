import 'reflect-metadata';
import {
  Controller,
  Get,
  Module,
  RequestMethod,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { BunResponse } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

let middlewareCalls = 0;

@Controller('health')
class HealthController {
  @Get()
  root() {
    return 'root';
  }

  @Get('deep/')
  deep() {
    return 'deep';
  }
}

@Controller('open')
class OpenController {
  @Get()
  root() {
    return 'open';
  }
}

@Module({ controllers: [HealthController, OpenController] })
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((_req: unknown, res: BunResponse) => {
        middlewareCalls++;
        res.statusCode = 403;
        res.end('blocked');
      })
      .exclude({ path: 'open', method: RequestMethod.GET })
      .forRoutes(HealthController, OpenController);
  }
}

describe.each([[''], ['api']])('Middleware with strict routing (global prefix "%s")', (prefix) => {
  let t: TestApp;
  const base = prefix ? `/${prefix}` : '';

  beforeAll(async () => {
    t = await bootstrap(AppModule, {
      configure: (app) => {
        app.set('strict routing', true);
        if (prefix) app.setGlobalPrefix(prefix);
      },
    });
  });

  beforeEach(() => {
    middlewareCalls = 0;
  });

  afterAll(() => t.close());

  it('should run the middleware for the root route of a controller', async () => {
    await request(t).get(`${base}/health`).expect(403, 'blocked');
    expect(middlewareCalls).toBe(1);
  });

  it('should run the middleware for a route declared with a trailing slash', async () => {
    await request(t).get(`${base}/health/deep`).expect(403, 'blocked');
    expect(middlewareCalls).toBe(1);
  });

  it('should still skip the middleware for an excluded root route', async () => {
    await request(t).get(`${base}/open`).expect(200, 'open');
    expect(middlewareCalls).toBe(0);
  });
});
