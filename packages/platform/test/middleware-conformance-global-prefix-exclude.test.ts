import { afterEach, beforeEach, describe, it } from 'bun:test';
import {
  Controller,
  Get,
  Module,
  Post,
  RequestMethod,
  VERSION_NEUTRAL,
  VersioningType,
  type MiddlewareConsumer,
  type VersioningOptions,
} from '@nestjs/common';
import type { RouteInfo } from '@nestjs/common/internal';
import type { BunResponse } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

const RETURN_VALUE = 'test';
const MIDDLEWARE_VALUE = 'middleware';

const endMiddleware = (_req: unknown, res: BunResponse) => res.end(MIDDLEWARE_VALUE);

@Controller()
class HealthController {
  @Get('health')
  getHealth() {
    return RETURN_VALUE;
  }

  @Post('health')
  postHealth() {
    return RETURN_VALUE;
  }
}

@Controller('users')
class UsersController {
  @Get('me')
  findMe() {
    return RETURN_VALUE;
  }

  @Get(':id')
  findOne() {
    return RETURN_VALUE;
  }
}

@Module({
  controllers: [HealthController, UsersController],
})
class TestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(endMiddleware)
      .forRoutes('health', { path: 'users/:id', method: RequestMethod.GET });
  }
}

describe('Middleware - routes excluded from the global prefix (Express)', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await bootstrap(TestModule, {
      configure: (app) =>
        app.setGlobalPrefix('api', {
          exclude: [{ path: 'health', method: RequestMethod.GET }, 'users/me'],
        }),
    });
  });

  afterEach(async () => {
    await t.close();
  });

  it(`forRoutes('health') should run on "GET /health" excluded for GET`, async () => {
    await request(t).get('/health').expect(200, MIDDLEWARE_VALUE);
    await request(t).post('/api/health').expect(200, MIDDLEWARE_VALUE);
    await request(t).post('/health').expect(404);
  });

  it(`forRoutes('users/:id') should run on "/users/me" excluded from the prefix`, async () => {
    await request(t).get('/api/users/1').expect(200, MIDDLEWARE_VALUE);
    await request(t).get('/users/me').expect(200, MIDDLEWARE_VALUE);
  });
});

@Controller('reports')
class ReportsController {
  @Get()
  findAll() {
    return RETURN_VALUE;
  }

  @Get(':id')
  findOne() {
    return RETURN_VALUE;
  }
}

describe('Middleware - controller root excluded from the global prefix by a wildcard (Express)', () => {
  let t: TestApp;

  const createApp = async (route: string) => {
    @Module({
      controllers: [ReportsController],
    })
    class ReportsModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(endMiddleware).forRoutes(route);
      }
    }

    t = await bootstrap(ReportsModule, {
      // The router tests the root route of the controller as "/reports/",
      // which the exclusion matches, and serves it at "/reports"
      configure: (app) => app.setGlobalPrefix('api', { exclude: ['reports/{*path}'] }),
    });
  };

  afterEach(async () => {
    await t.close();
  });

  it.each(['{*path}', 'reports'])(`forRoutes('%s') should run on "/reports"`, async (route) => {
    await createApp(route);
    await request(t).get('/reports').expect(200, MIDDLEWARE_VALUE);
  });
});

@Controller('health')
class ProbesController {
  @Get()
  live() {
    return RETURN_VALUE;
  }

  @Get('ready')
  ready() {
    return RETURN_VALUE;
  }
}

describe('Middleware - exclusion covering routes excluded from the global prefix (Express)', () => {
  let t: TestApp;

  const createApp = async (exclusion: string, prefixExclusions: string[]) => {
    @Module({
      controllers: [ProbesController, ReportsController, UsersController],
    })
    class ProbesModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(endMiddleware).exclude(exclusion).forRoutes('{*path}');
      }
    }

    t = await bootstrap(ProbesModule, {
      configure: (app) => app.setGlobalPrefix('api', { exclude: prefixExclusions }),
    });
  };

  afterEach(async () => {
    await t.close();
  });

  it.each(['health/{*path}', 'health/:check', 'health/(.*)'])(
    `exclude('%s') should skip "/health/ready" excluded from the prefix`,
    async (exclusion) => {
      await createApp(exclusion, ['health', 'health/ready']);
      await request(t).get('/health/ready').expect(200, RETURN_VALUE);
      await request(t).get('/health').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/api/users/1').expect(200, MIDDLEWARE_VALUE);
    },
  );

  it.each(['health/{*path}', 'health/*', 'health/(.*)'])(
    `exclude('%s') should not skip "/health" excluded from the prefix as "health/"`,
    async (exclusion) => {
      // Served at "/health", which the exclusion does not match
      await createApp(exclusion, ['health/']);
      await request(t).get('/health').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/api/health/ready').expect(200, RETURN_VALUE);
    },
  );

  it(`exclude('reports') should skip "/reports" excluded by a wildcard`, async () => {
    await createApp('reports', ['reports/{*path}']);
    await request(t).get('/reports').expect(200, RETURN_VALUE);
    await request(t).get('/reports/1').expect(200, MIDDLEWARE_VALUE);
  });
});

@Controller({ path: 'admin', version: '2' })
class VersionedAdminController {
  @Get('secret')
  getSecret() {
    return RETURN_VALUE;
  }

  @Get('items/:version')
  findItem() {
    return RETURN_VALUE;
  }
}

describe('Middleware - wildcard on versioned routes excluded from the global prefix (Express)', () => {
  let t: TestApp;

  const createApp = async (versioning: VersioningOptions, route: string | RouteInfo = '*') => {
    @Module({
      controllers: [VersionedAdminController],
    })
    class VersionedAdminModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(endMiddleware).forRoutes(route);
      }
    }

    t = await bootstrap(VersionedAdminModule, {
      configure: (app) => {
        app.setGlobalPrefix('api', {
          exclude: ['admin/secret', 'admin/items/:version'],
        });
        app.enableVersioning(versioning);
      },
    });
  };

  afterEach(async () => {
    await t.close();
  });

  it.each<[string, VersioningOptions, string]>([
    ['a default version', { type: VersioningType.URI, defaultVersion: '1' }, '/v2/admin/secret'],
    ['no default version', { type: VersioningType.URI }, '/v2/admin/secret'],
    [
      'a neutral default version',
      { type: VersioningType.URI, defaultVersion: VERSION_NEUTRAL },
      '/v2/admin/secret',
    ],
    [
      'a custom version prefix',
      { type: VersioningType.URI, defaultVersion: '1', prefix: 'ver' },
      '/ver2/admin/secret',
    ],
    [
      'no version prefix',
      { type: VersioningType.URI, defaultVersion: '1', prefix: false },
      '/2/admin/secret',
    ],
  ])(`forRoutes('*') should run with %s`, async (_, versioning, url) => {
    await createApp(versioning);
    await request(t).get(url).expect(200, MIDDLEWARE_VALUE);
  });

  it(`forRoutes('*') should run on an excluded route with a "version" parameter`, async () => {
    await createApp({ type: VersioningType.URI, defaultVersion: '1' });
    await request(t).get('/v2/admin/items/1').expect(200, MIDDLEWARE_VALUE);
  });

  it(`forRoutes({ path: '*', version: '1' }) should not run for another version`, async () => {
    await createApp(
      { type: VersioningType.URI, defaultVersion: '1' },
      { path: '*', method: RequestMethod.ALL, version: '1' },
    );
    await request(t).get('/v2/admin/secret').expect(200, RETURN_VALUE);
  });
});
