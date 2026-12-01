import 'reflect-metadata';
import { Controller, Get, MiddlewareConsumer, Module, Req } from '@nestjs/common';
import { afterEach, describe, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';
import { AppModule } from './middleware-conformance-support.js';
import type { NestBunApplication } from '../src/index.js';

const RETURN_VALUE = 'test';
const SCOPED_VALUE = 'test_scoped';
const WILDCARD_VALUE = 'test_wildcard';
const EXCLUDE_VALUE = 'test_exclude';

@Controller()
class TestController {
  @Get('test')
  test() {
    return RETURN_VALUE;
  }

  @Get('tests/wildcard_nested')
  wildcard_nested() {
    return RETURN_VALUE;
  }

  @Get('legacy-wildcard/overview')
  legacyWildcard() {
    return RETURN_VALUE;
  }

  @Get('exclude')
  exclude() {
    return EXCLUDE_VALUE;
  }
}

@Module({
  imports: [AppModule],
  controllers: [TestController],
})
class TestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: any, _next: any) => res.send(WILDCARD_VALUE))
      .forRoutes('tests/*path', 'legacy-wildcard/*')
      .apply((req: any, res: any, _next: any) => res.send(SCOPED_VALUE))
      .exclude('exclude')
      .forRoutes(TestController)
      .apply((req: any, res: any, _next: any) => res.send(RETURN_VALUE))
      .exclude('exclude')
      .forRoutes('*');
  }
}

describe('Middleware', () => {
  let t: TestApp;

  const createApp = async (beforeInit?: (app: NestBunApplication) => void) => {
    t = await bootstrap(TestModule, { configure: (app) => beforeInit?.(app) });
  };

  it(`forRoutes(*)`, async () => {
    await createApp();
    await request(t).get('/hello').expect(200, RETURN_VALUE);
    await request(t).get('/exclude').expect(200, EXCLUDE_VALUE);
  });

  it(`forRoutes(*) with global prefix`, async () => {
    await createApp((app) => app.setGlobalPrefix('api'));
    await request(t).get('/api/hello').expect(200, RETURN_VALUE);
    await request(t).get('/api').expect(200, RETURN_VALUE);
    await request(t).get('/api/exclude').expect(200, EXCLUDE_VALUE);
  });

  it(`forRoutes(TestController)`, async () => {
    await createApp();
    await request(t).get('/test').expect(200, SCOPED_VALUE);
    await request(t).get('/exclude').expect(200, EXCLUDE_VALUE);
  });

  it(`forRoutes(tests/*)`, async () => {
    await createApp();
    return request(t).get('/tests/wildcard').expect(200, WILDCARD_VALUE);
  });

  it(`forRoutes(legacy-wildcard/*)`, async () => {
    await createApp();
    return request(t).get('/legacy-wildcard/overview').expect(200, WILDCARD_VALUE);
  });

  afterEach(async () => {
    await t.close();
  });
});

@Controller()
class RootController {
  @Get()
  root(@Req() req: { runs?: number }) {
    return `${req.runs ?? 0}`;
  }
}

describe('Middleware - wildcard at the global prefix root', () => {
  let t: TestApp;

  const createAppWithWildcard = async (wildcard: string) => {
    @Module({
      controllers: [RootController],
    })
    class RootModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((req: any, res: any, next: any) => {
            req.runs = (req.runs ?? 0) + 1;
            next();
          })
          .forRoutes(wildcard);
      }
    }

    t = await bootstrap(RootModule, { configure: (app) => app.setGlobalPrefix('api') });
  };

  afterEach(async () => {
    await t.close();
  });

  it.each(['*', '{*path}', '*path', '/*splat'])(
    'should run the middleware once for "/api" and "/api/" (%s)',
    async (wildcard) => {
      await createAppWithWildcard(wildcard);
      await request(t).get('/api').expect(200, '1');
      await request(t).get('/api/').expect(200, '1');
    },
  );
});
