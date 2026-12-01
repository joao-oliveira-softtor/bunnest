import 'reflect-metadata';
import {
  Controller,
  Get,
  Injectable,
  MiddlewareConsumer,
  Module,
  type NestMiddleware,
} from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

/**
 * Number of times that the middleware was executed.
 */
let triggerCounter = 0;
@Injectable()
class Middleware implements NestMiddleware {
  use(_req: any, _res: any, next: any) {
    triggerCounter++;
    next();
  }
}

@Controller()
class TestController {
  @Get('/test')
  testA() {}

  @Get('/:id')
  testB() {}

  @Get('/static/route')
  testC() {}

  @Get('/:id/:nested')
  testD() {}
}

@Module({
  controllers: [TestController],
})
class TestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(Middleware).forRoutes(TestController);
  }
}

describe('Middleware (run on route match)', () => {
  let t: TestApp;

  beforeEach(async () => {
    triggerCounter = 0;
    t = await bootstrap(TestModule);
  });

  it(`forRoutes(TestController) should execute middleware once when request url is equal match`, () => {
    return request(t)
      .get('/test')
      .expect(200)
      .then(() => {
        expect(triggerCounter).toBe(1);
      });
  });

  it(`forRoutes(TestController) should execute middleware once when request url is not equal match`, () => {
    return request(t)
      .get('/1')
      .expect(200)
      .then(() => {
        expect(triggerCounter).toBe(1);
      });
  });

  it(`forRoutes(TestController) should execute middleware once when request url is not of nested params`, () => {
    return request(t)
      .get('/static/route')
      .expect(200)
      .then(() => {
        expect(triggerCounter).toBe(1);
      });
  });

  it(`forRoutes(TestController) should execute middleware once when request url is of nested params`, () => {
    return request(t)
      .get('/1/abc')
      .expect(200)
      .then(() => {
        expect(triggerCounter).toBe(1);
      });
  });

  afterEach(async () => {
    await t.close();
  });
});
