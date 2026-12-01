import 'reflect-metadata';
import { Controller, Get, MiddlewareConsumer, Module } from '@nestjs/common';
import { RouterModule } from '@nestjs/core';
import { afterEach, describe, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

const RETURN_VALUE = 'test';
const MIDDLEWARE_VALUE = 'middleware';

@Controller('tail/')
class TrailingSlashController {
  @Get('child')
  child() {
    return RETURN_VALUE;
  }
}

@Controller('cats')
class CatsController {
  @Get()
  findAll() {
    return RETURN_VALUE;
  }
}

@Module({
  controllers: [TrailingSlashController, CatsController],
})
class TestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: any, _next: any) => res.send(MIDDLEWARE_VALUE))
      .forRoutes(TrailingSlashController, CatsController);
  }
}

// The routes themselves are registered with their slashes normalized, so the
// paths `forRoutes(Controller)` derives must be normalized the same way or the
// middleware never matches the route it was bound to.
describe('Middleware bound to a controller (path joining)', () => {
  let t: TestApp;

  afterEach(async () => {
    await t.close();
  });

  async function createApp(imports: any[] = []) {
    @Module({ imports: [TestModule, ...imports] })
    class RootModule {}
    t = await bootstrap(RootModule);
  }

  it('runs for a controller path ending in a slash', async () => {
    await createApp();

    await request(t).get('/tail/child').expect(200, MIDDLEWARE_VALUE);
  });

  it('runs for a controller mounted at the RouterModule root', async () => {
    await createApp([RouterModule.register([{ path: '/', module: TestModule }])]);

    await request(t).get('/cats').expect(200, MIDDLEWARE_VALUE);
  });

  it('runs for a controller path ending in a slash under a RouterModule path', async () => {
    await createApp([RouterModule.register([{ path: 'parent', module: TestModule }])]);

    await request(t).get('/parent/tail/child').expect(200, MIDDLEWARE_VALUE);
  });
});
