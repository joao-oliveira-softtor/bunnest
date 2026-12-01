import 'reflect-metadata';
import {
  Controller,
  Get,
  Injectable,
  MiddlewareConsumer,
  Module,
  RequestMethod,
} from '@nestjs/common';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';
import { AppModule } from './middleware-conformance-support.js';
import type { BunResponse } from '../src/index.js';

const INCLUDED_VALUE = 'test_included';
const RETURN_VALUE = 'test';
const WILDCARD_VALUE = 'test_wildcard';

@Injectable()
class Middleware {
  use(req: any, res: any, _next: any) {
    res.send(WILDCARD_VALUE);
  }
}

@Controller()
class TestController {
  @Get('test')
  test() {
    return RETURN_VALUE;
  }
}

@Module({
  imports: [AppModule],
  controllers: [TestController],
})
class TestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: BunResponse, _next: any) => res.status(201).end(INCLUDED_VALUE))
      .forRoutes({ path: 'tests/included', method: RequestMethod.POST })
      .apply(Middleware)
      .forRoutes('*');
  }
}

describe('Middleware (class)', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await bootstrap(TestModule);
  });

  it(`forRoutes(*)`, () => {
    return request(t).get('/hello').expect(200, WILDCARD_VALUE);
  });

  it(`/test forRoutes(*)`, () => {
    return request(t).get('/test').expect(200, WILDCARD_VALUE);
  });

  it(`GET forRoutes(POST tests/included)`, () => {
    return request(t).get('/tests/included').expect(200, WILDCARD_VALUE);
  });

  it(`POST forRoutes(POST tests/included)`, () => {
    return request(t).post('/tests/included').expect(201, INCLUDED_VALUE);
  });

  afterEach(async () => {
    await t.close();
  });
});
