import 'reflect-metadata';
import { All, Controller, Get, MiddlewareConsumer, Module, type Type } from '@nestjs/common';
import { afterEach, describe, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

const MIDDLEWARE_VALUE = 'middleware';

@Controller('proxy/*')
class LegacyWildcardController {
  @All()
  forward() {
    return 'proxy';
  }
}

@Controller('files/{*path}')
class WildcardController {
  @Get()
  find() {
    return 'files';
  }
}

@Controller('items/{:id}')
class OptionalParamController {
  @Get()
  find() {
    return 'items';
  }
}

const legacyWildcardCase = [
  LegacyWildcardController,
  '/proxy',
  ['/proxy/', '/proxy/a', '/proxy/a/b/'],
] as const;
const otherCases = [
  [WildcardController, '/files', ['/files/', '/files/a', '/files/a/b']],
  [OptionalParamController, '/items', ['/items/', '/items/1']],
] as const;

describe.each([['Express', [legacyWildcardCase, ...otherCases]]] as const)(
  'Middleware - controller path ending in an optional segment (%s)',
  (_, cases) => {
    let t: TestApp;

    const createApp = async (controller: Type<any>, prefix?: string) => {
      @Module({ controllers: [controller] })
      class TestModule {
        configure(consumer: MiddlewareConsumer) {
          consumer
            .apply((req: any, res: any, _next: any) => res.end(MIDDLEWARE_VALUE))
            .forRoutes(controller);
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

    it.each(cases.map(([controller, base, urls]) => [base, controller, urls] as const))(
      'should run on every path of the "%s" controller, the empty one included',
      async (base, controller, urls) => {
        await createApp(controller);
        for (const url of urls) {
          await request(t).get(url).expect(200, MIDDLEWARE_VALUE);
        }
        await request(t)
          .post(`${base}/`)
          .expect(controller === LegacyWildcardController ? 200 : 404);
      },
    );

    it('should run on the empty wildcard under a global prefix', async () => {
      await createApp(LegacyWildcardController, 'api');
      await request(t).get('/api/proxy/').expect(200, MIDDLEWARE_VALUE);
    });
  },
);
