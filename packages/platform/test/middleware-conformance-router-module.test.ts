import { afterEach, beforeEach, describe, it } from 'bun:test';
import { Controller, Get, Module, type MiddlewareConsumer } from '@nestjs/common';
import { RouterModule } from '@nestjs/core';
import type { BunResponse } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

const RETURN_VALUE = 'test';
const SCOPED_VALUE = 'test_scoped';

const sendScoped = (_req: unknown, res: BunResponse) => res.send(SCOPED_VALUE);

@Controller()
class TestController {
  @Get('test')
  test() {
    return RETURN_VALUE;
  }

  @Get('test2')
  test2() {
    return RETURN_VALUE;
  }
}

@Module({
  controllers: [TestController],
})
class TestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(sendScoped).forRoutes(TestController);
  }
}

@Module({
  imports: [
    TestModule,
    RouterModule.register([
      {
        path: '/module-path/',
        module: TestModule,
      },
    ]),
  ],
})
class RouterTestRoot {}

describe('RouterModule with Middleware functions', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await bootstrap(RouterTestRoot);
  });

  it(`forRoutes(TestController) - /test`, async () => {
    await request(t).get('/module-path/test').expect(200, SCOPED_VALUE);
  });

  it(`forRoutes(TestController) - /test2`, async () => {
    await request(t).get('/module-path/test2').expect(200, SCOPED_VALUE);
  });

  afterEach(async () => {
    await t.close();
  });
});

@Controller('shared')
class SharedController {
  @Get()
  findAll() {
    return RETURN_VALUE;
  }
}

@Module({
  controllers: [SharedController],
})
class FirstHostModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(sendScoped).forRoutes(SharedController);
  }
}

@Module({
  controllers: [SharedController],
})
class SecondHostModule {}

@Module({
  imports: [
    FirstHostModule,
    SecondHostModule,
    RouterModule.register([
      { path: 'first', module: FirstHostModule },
      { path: 'second', module: SecondHostModule },
    ]),
  ],
})
class SharedRoot {}

describe('RouterModule with Middleware functions - controller in more than one module', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await bootstrap(SharedRoot);
  });

  it(`forRoutes(SharedController) - /first/shared`, async () => {
    await request(t).get('/first/shared').expect(200, SCOPED_VALUE);
  });

  it(`forRoutes(SharedController) - /second/shared`, async () => {
    await request(t).get('/second/shared').expect(200, SCOPED_VALUE);
  });

  afterEach(async () => {
    await t.close();
  });
});
