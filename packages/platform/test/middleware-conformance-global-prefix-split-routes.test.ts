import 'reflect-metadata';
import {
  Controller,
  Get,
  INestApplication,
  MiddlewareConsumer,
  Module,
  RequestMethod,
  type Type,
  VersioningType,
} from '@nestjs/common';
import type { RouteInfo } from '@nestjs/common/internal';
import type { GlobalPrefixOptions } from '@nestjs/common/interfaces/index.js';
import { afterEach, describe, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

const RETURN_VALUE = 'test';
const MIDDLEWARE_VALUE = 'middleware';

@Controller('files')
class FilesController {
  @Get(':name')
  findOne() {
    return RETURN_VALUE;
  }

  @Get(':name/versions')
  findVersions() {
    return RETURN_VALUE;
  }
}

@Controller('health')
class HealthController {
  @Get('deep')
  deep() {
    return RETURN_VALUE;
  }
}

@Controller('users')
class UsersController {
  @Get()
  findAll() {
    return RETURN_VALUE;
  }

  @Get('me')
  findMe() {
    return RETURN_VALUE;
  }

  @Get(':id')
  findOne() {
    return RETURN_VALUE;
  }
}

const adapters = ['Express'];

describe('Middleware - routes on both sides of the global prefix', () => {
  let t: TestApp;

  const createApp = async (
    controllers: Type<any>[],
    route: string | RouteInfo,
    prefixOptions: GlobalPrefixOptions,
    configure: (app: INestApplication) => void = () => {},
  ) => {
    @Module({ controllers })
    class TestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((req: any, res: any, _next: any) => res.end(MIDDLEWARE_VALUE))
          .forRoutes(route);
      }
    }

    t = await bootstrap(TestModule, {
      configure: (app) => {
        app.setGlobalPrefix('api', prefixOptions);
        configure(app);
      },
    });
  };

  afterEach(async () => {
    await t.close();
  });

  describe.each(adapters)('with the %s adapter', () => {
    it(`forRoutes('files/*path') should run on the prefixed routes it covers when it reads as excluded`, async () => {
      // "files/:name" matches the text "files/*path", but not the route
      // "files/:name/versions", which the router keeps under the prefix
      await createApp([FilesController], 'files/*path', {
        exclude: ['files/:name'],
      });
      await request(t).get('/files/x').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/api/files/x/versions').expect(200, MIDDLEWARE_VALUE);
    });

    it(`forRoutes('files/*path') should run on the excluded routes it covers`, async () => {
      await createApp([FilesController], 'files/*path', {
        exclude: ['files/:name/versions'],
      });
      await request(t).get('/api/files/x').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/files/x/versions').expect(200, MIDDLEWARE_VALUE);
    });

    it(`an all-methods route should run on a route excluded for GET only`, async () => {
      await createApp(
        [HealthController],
        { path: 'health/deep', method: RequestMethod.ALL },
        { exclude: [{ path: 'health/{*path}', method: RequestMethod.GET }] },
      );
      await request(t).get('/health/deep').expect(200, MIDDLEWARE_VALUE);
    });

    it(`forRoutes('users/:id') should run on the route excluded for GET only`, async () => {
      await createApp([UsersController], 'users/:id', {
        exclude: [{ path: 'users/:id', method: RequestMethod.GET }],
      });
      await request(t).get('/users/42').expect(200, MIDDLEWARE_VALUE);
    });

    it(`should not run on a path no route covered by it serves`, async () => {
      await createApp([FilesController], 'files/*path', {
        exclude: ['files/:name'],
      });
      // Under the prefix, only "files/:name/versions" is served
      await request(t).get('/api/files/x').expect(404);
    });
  });

  describe.each(adapters)(
    'with the %s adapter, which mounts a plain string on its sub-paths',
    () => {
      it(`forRoutes('users') should run on the prefixed routes below it when it is excluded`, async () => {
        await createApp([UsersController], 'users', {
          exclude: ['users'],
        });
        await request(t).get('/users').expect(200, MIDDLEWARE_VALUE);
        await request(t).get('/api/users/42').expect(200, MIDDLEWARE_VALUE);
      });

      it(`forRoutes('users') should run on the excluded routes below it`, async () => {
        await createApp([UsersController], 'users', {
          exclude: ['users/me'],
        });
        await request(t).get('/api/users/42').expect(200, MIDDLEWARE_VALUE);
        await request(t).get('/users/me').expect(200, MIDDLEWARE_VALUE);
      });
    },
  );
});

describe('Middleware - wildcard on routes excluded from the global prefix', () => {
  let t: TestApp;

  const createApp = async (
    controller: Type<any>,
    route: string | RouteInfo,
    exclude: GlobalPrefixOptions['exclude'],
    configure: (app: INestApplication) => void = () => {},
  ) => {
    @Module({ controllers: [controller, UsersController] })
    class TestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((req: any, res: any, _next: any) => res.end(MIDDLEWARE_VALUE))
          .forRoutes(route);
      }
    }

    t = await bootstrap(TestModule, {
      configure: (app) => {
        app.setGlobalPrefix('api', { exclude });
        configure(app);
      },
    });
  };

  afterEach(async () => {
    await t.close();
  });

  describe.each(adapters)('with the %s adapter', () => {
    // Fastify reads "*path" as a static segment
    const wildcard = '*path';

    @Controller('documents')
    class DocumentsController {
      @Get(':id')
      findOne() {
        return RETURN_VALUE;
      }

      @Get(wildcard)
      download() {
        return RETURN_VALUE;
      }
    }

    it.each([
      ['{*splat}', '{*splat}'],
      ['RequestMethod.ALL {*splat}', { path: '{*splat}', method: RequestMethod.ALL }],
      ['RequestMethod.GET *path', { path: '*path', method: RequestMethod.GET }],
    ])(
      `forRoutes(%s) should run on the wildcard route a parameterized exclusion takes out of the prefix`,
      async (_, route) => {
        // The router tests the route as written ("/documents/*path"), which
        // the exclusion matches, and serves it at "/documents/a/b"
        await createApp(DocumentsController, route, ['documents/:id']);
        await request(t).get('/documents/42').expect(200, MIDDLEWARE_VALUE);
        await request(t).get('/documents/2026/payroll.pdf').expect(200, MIDDLEWARE_VALUE);
        await request(t).get('/api/users/1').expect(200, MIDDLEWARE_VALUE);
      },
    );

    it(`forRoutes('{*splat}') should run on the wildcard route excluded under the default version`, async () => {
      await createApp(DocumentsController, '{*splat}', ['documents/:id'], (app) =>
        app.enableVersioning({
          type: VersioningType.URI,
          defaultVersion: '1',
        }),
      );
      await request(t).get('/v1/documents/42').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/v1/documents/2026/payroll.pdf').expect(200, MIDDLEWARE_VALUE);
    });
  });

  it.skip(`forRoutes('{*splat}') should run on a route excluded in another letter case (node)`, () => {
    // node adapter only: relies on @nestjs/platform-node's case-sensitive router
  });
});
