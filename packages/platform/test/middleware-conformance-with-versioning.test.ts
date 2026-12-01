import 'reflect-metadata';
import {
  Controller,
  Get,
  INestApplication,
  MiddlewareConsumer,
  Module,
  Req,
  RequestMethod,
  type Type,
  Version,
  VERSION_NEUTRAL,
  type VersioningOptions,
  VersioningType,
} from '@nestjs/common';
import type { RouteInfo } from '@nestjs/common/internal';
import type { CustomVersioningOptions } from '@nestjs/common/interfaces/index.js';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';
import { AppModule } from './middleware-conformance-support.js';

const RETURN_VALUE = 'test';
const VERSIONED_VALUE = 'test_versioned';

@Controller()
class TestController {
  @Version('1')
  @Get('versioned')
  versionedTest() {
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
      .apply((req: any, res: any, _next: any) => res.send(VERSIONED_VALUE))
      .forRoutes({
        path: '/versioned',
        version: '1',
        method: RequestMethod.ALL,
      });
  }
}

async function createAppWithVersioning(
  versioningOptions: VersioningOptions,
  beforeInit?: (app: INestApplication) => Promise<void>,
): Promise<TestApp> {
  return bootstrap(TestModule, {
    configure: async (app) => {
      app.enableVersioning(versioningOptions);
      if (beforeInit) {
        await beforeInit(app);
      }
    },
  });
}

describe('Middleware', () => {
  let t: TestApp;

  describe('when using default URI versioning', () => {
    beforeEach(async () => {
      t = await createAppWithVersioning({
        type: VersioningType.URI,
        defaultVersion: VERSION_NEUTRAL,
      });
    });

    it(`forRoutes({ path: '/versioned', version: '1', method: RequestMethod.ALL })`, () => {
      return request(t).get('/v1/versioned').expect(200, VERSIONED_VALUE);
    });
  });

  describe('when default URI versioning with an alternative prefix', () => {
    beforeEach(async () => {
      t = await createAppWithVersioning({
        type: VersioningType.URI,
        defaultVersion: VERSION_NEUTRAL,
        prefix: 'version',
      });
    });

    it(`forRoutes({ path: '/versioned', version: '1', method: RequestMethod.ALL })`, () => {
      return request(t).get('/version1/versioned').expect(200, VERSIONED_VALUE);
    });
  });

  describe('when using default URI versioning with the global prefix', () => {
    beforeEach(async () => {
      t = await createAppWithVersioning(
        {
          type: VersioningType.URI,
          defaultVersion: VERSION_NEUTRAL,
        },
        async (app: INestApplication) => {
          app.setGlobalPrefix('api');
        },
      );
    });

    it(`forRoutes({ path: '/versioned', version: '1', method: RequestMethod.ALL })`, () => {
      return request(t).get('/api/v1/versioned').expect(200, VERSIONED_VALUE);
    });
  });

  describe('when using HEADER versioning', () => {
    beforeEach(async () => {
      t = await createAppWithVersioning({
        type: VersioningType.HEADER,
        header: 'version',
      });
    });

    it(`forRoutes({ path: '/versioned', version: '1', method: RequestMethod.ALL })`, () => {
      return request(t).get('/versioned').set('version', '1').expect(200, VERSIONED_VALUE);
    });
  });

  describe('when using MEDIA TYPE versioning', () => {
    beforeEach(async () => {
      t = await createAppWithVersioning({
        type: VersioningType.MEDIA_TYPE,
        key: 'v',
        defaultVersion: VERSION_NEUTRAL,
      });
    });

    it(`forRoutes({ path: '/versioned', version: '1', method: RequestMethod.ALL })`, () => {
      return request(t).get('/versioned').expect(200, VERSIONED_VALUE);
    });
  });

  describe('when using CUSTOM TYPE versioning', () => {
    beforeEach(async () => {
      const extractor: CustomVersioningOptions['extractor'] = () => '1';

      t = await createAppWithVersioning({
        type: VersioningType.CUSTOM,
        extractor,
      });
    });

    it(`forRoutes({ path: '/versioned', version: '1', method: RequestMethod.ALL })`, () => {
      return request(t).get('/versioned').expect(200, VERSIONED_VALUE);
    });
  });

  afterEach(async () => {
    await t.close();
  });
});

@Controller('dogs')
class DogsController {
  @Get()
  findAll(@Req() req: { runs?: number }) {
    return `${req.runs ?? 0}`;
  }
}

@Controller({ path: 'dogs', version: VERSION_NEUTRAL })
class NeutralDogsController {
  @Get('neutral')
  findNeutral(@Req() req: { runs?: number }) {
    return `${req.runs ?? 0}`;
  }
}

@Controller({ path: 'dogs', version: ['1', VERSION_NEUTRAL] })
class MultipleDogsController {
  @Get('multiple')
  findMultiple(@Req() req: { runs?: number }) {
    return `${req.runs ?? 0}`;
  }
}

describe('Middleware - URI versioning with a default version', () => {
  let t: TestApp;

  const createApp = async (...routes: (string | Type<any> | RouteInfo)[]): Promise<void> => {
    @Module({
      controllers: [DogsController, NeutralDogsController, MultipleDogsController],
    })
    class DogsModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((req: any, res: any, next: any) => {
            req.runs = (req.runs ?? 0) + 1;
            next();
          })
          .forRoutes(...routes);
      }
    }

    t = await bootstrap(DogsModule, {
      configure: (app) => app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' }),
    });
  };

  afterEach(async () => {
    await t.close();
  });

  it(`forRoutes('dogs') should run on "/v1/dogs"`, async () => {
    await createApp('dogs');
    await request(t).get('/v1/dogs').expect(200, '1');
  });

  it(`forRoutes({ path: 'dogs', method: RequestMethod.GET }) should run on "/v1/dogs"`, async () => {
    await createApp({ path: 'dogs', method: RequestMethod.GET });
    await request(t).get('/v1/dogs').expect(200, '1');
  });

  it(`forRoutes(NeutralDogsController) should only run on its own routes`, async () => {
    await createApp(NeutralDogsController);
    await request(t).get('/dogs/neutral').expect(200, '1');
    await request(t).get('/v1/dogs').expect(200, '0');
  });

  it(`forRoutes(MultipleDogsController) should run once on each of its routes`, async () => {
    await createApp(MultipleDogsController);
    await request(t).get('/dogs/multiple').expect(200, '1');
    await request(t).get('/v1/dogs/multiple').expect(200, '1');
  });
});

// With Fastify, the middleware gets the raw request
type RunsRequest = { runs?: number; raw?: { runs?: number } };
const getRuns = (req: RunsRequest) => (req.raw ?? req).runs ?? 0;

@Controller({ path: 'cats', version: '1' })
class CatsV1Controller {
  @Get()
  findAll(@Req() req: RunsRequest) {
    return `v1:${getRuns(req)}`;
  }
}

@Controller({ path: 'cats', version: '2' })
class CatsV2Controller {
  @Get()
  findAll(@Req() req: RunsRequest) {
    return `v2:${getRuns(req)}`;
  }
}

@Controller({ path: 'birds', version: ['1', '2'] })
class BirdsController {
  @Get()
  findAll(@Req() req: RunsRequest) {
    return `${getRuns(req)}`;
  }
}

describe.each(['Express'])('Middleware - routes that differ only in their version (%s)', () => {
  let t: TestApp;

  const createApp = async (
    versioningOptions: VersioningOptions,
    ...routes: (Type<any> | RouteInfo)[]
  ): Promise<void> => {
    @Module({
      controllers: [CatsV1Controller, CatsV2Controller, BirdsController],
    })
    class CatsModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((req: any, res: any, next: any) => {
            req.runs = (req.runs ?? 0) + 1;
            next();
          })
          .forRoutes(...routes);
      }
    }

    t = await bootstrap(CatsModule, {
      configure: (app) => app.enableVersioning(versioningOptions),
    });
  };

  afterEach(async () => {
    await t.close();
  });

  describe.each([
    [
      'HEADER',
      { type: VersioningType.HEADER, header: 'X-Version' },
      (version: string) => ({ 'X-Version': version }),
    ],
    [
      'MEDIA TYPE',
      { type: VersioningType.MEDIA_TYPE, key: 'v=' },
      (version: string) => ({ Accept: `application/json;v=${version}` }),
    ],
    [
      'CUSTOM',
      {
        type: VersioningType.CUSTOM,
        extractor: (req: any) => req.headers['x-version'],
      },
      (version: string) => ({ 'X-Version': version }),
    ],
  ] as [string, VersioningOptions, (version: string) => Record<string, string>][])(
    'when using %s versioning',
    (_, versioningOptions, headers) => {
      const get = (path: string, version: string) => request(t).get(path).set(headers(version));

      it(`forRoutes(CatsV1Controller, CatsV2Controller) should run once for each version`, async () => {
        await createApp(versioningOptions, CatsV1Controller, CatsV2Controller);
        await get('/cats', '1').expect(200, 'v1:1');
        await get('/cats', '2').expect(200, 'v2:1');
      });

      it(`forRoutes(BirdsController) should run once for each of its versions`, async () => {
        await createApp(versioningOptions, BirdsController);
        await get('/birds', '1').expect(200, '1');
        await get('/birds', '2').expect(200, '1');
      });
    },
  );
});
