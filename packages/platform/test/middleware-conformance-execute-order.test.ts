import 'reflect-metadata';
import { Global, MiddlewareConsumer, Module } from '@nestjs/common';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

const RETURN_VALUE_A = 'test_A';
const RETURN_VALUE_B = 'test_B';
const RETURN_VALUE_X = 'test_X';
const RETURN_VALUE_GLOBAL = 'test_GLOBAL';

@Global()
@Module({})
class GlobalModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: any, _next: any) => res.send(RETURN_VALUE_GLOBAL))
      .forRoutes('ping');
  }
}

@Global()
@Module({})
class GlobalModule2 {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: any, _next: any) => res.send(RETURN_VALUE_GLOBAL + '2'))
      .forRoutes('ping');
  }
}

@Module({ imports: [GlobalModule, GlobalModule2] })
class ModuleX {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: any, _next: any) => res.send(RETURN_VALUE_X))
      .forRoutes('hello')
      .apply((req: any, res: any, _next: any) => res.send(RETURN_VALUE_X))
      .forRoutes('ping');
  }
}

@Module({ imports: [ModuleX] })
class ModuleA {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: any, _next: any) => res.send(RETURN_VALUE_A))
      .forRoutes('hello')
      .apply((req: any, res: any, _next: any) => res.send(RETURN_VALUE_A))
      .forRoutes('ping');
  }
}

@Module({
  imports: [ModuleA],
})
class ModuleB {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: any, _next: any) => res.send(RETURN_VALUE_B))
      .forRoutes('hello')
      .apply((req: any, res: any, _next: any) => res.send(RETURN_VALUE_B))
      .forRoutes('ping');
  }
}

@Module({
  imports: [ModuleB],
})
class TestModule {}

describe('Middleware (execution order)', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await bootstrap(TestModule);
  });

  it(`should execute middleware in topological order`, () => {
    return request(t).get('/hello').expect(200, RETURN_VALUE_B);
  });

  it('should execute global middleware first', () => {
    return request(t).get('/ping').expect(200, RETURN_VALUE_GLOBAL);
  });

  afterEach(async () => {
    await t.close();
  });
});

const RETURN_VALUE_LOGGER = 'test_LOGGER';
const RETURN_VALUE_AUTH = 'test_AUTH';

@Module({})
class LoggerModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: any, _next: any) => res.send(RETURN_VALUE_LOGGER))
      .forRoutes('hello');
  }
}

@Module({ imports: [LoggerModule] })
class AuthModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: any, _next: any) => res.send(RETURN_VALUE_AUTH))
      .forRoutes('hello');
  }
}

@Module({ imports: [LoggerModule, AuthModule] })
class SiblingTestModule {}

describe('Middleware (execution order of a module also imported by a sibling)', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await bootstrap(SiblingTestModule);
  });

  it('should execute the middleware of the importing module first', () => {
    return request(t).get('/hello').expect(200, RETURN_VALUE_AUTH);
  });

  afterEach(async () => {
    await t.close();
  });
});

const RETURN_VALUE_FIRST = 'test_FIRST';
const RETURN_VALUE_SECOND = 'test_SECOND';

@Module({})
class AsyncFirstModule {
  async configure(consumer: MiddlewareConsumer) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    consumer
      .apply((req: any, res: any, _next: any) => res.send(RETURN_VALUE_FIRST))
      .forRoutes('hello');
  }
}

@Module({})
class SecondModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: any, _next: any) => res.send(RETURN_VALUE_SECOND))
      .forRoutes('hello');
  }
}

@Module({ imports: [AsyncFirstModule, SecondModule] })
class AsyncTestModule {}

describe('Middleware (execution order with an asynchronous "configure")', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await bootstrap(AsyncTestModule);
  });

  it('should execute the middleware in the order of the "imports" array', () => {
    return request(t).get('/hello').expect(200, RETURN_VALUE_FIRST);
  });

  afterEach(async () => {
    await t.close();
  });
});
