import { afterEach, describe, it } from 'bun:test';
import {
  Controller,
  Get,
  Module,
  Post,
  RequestMethod,
  VersioningType,
  type MiddlewareConsumer,
  type Type,
} from '@nestjs/common';
import type { BunResponse, NestBunApplication } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

const MIDDLEWARE_VALUE = 'middleware';

@Controller({ path: 'reports', version: '1' })
class ReportsV1Controller {
  @Get()
  findAll() {
    return 'v1';
  }

  @Post()
  create() {
    return 'v1';
  }
}

@Controller({ path: 'reports', version: '2' })
class ReportsV2Controller {
  @Get()
  findAll() {
    return 'v2';
  }

  @Post()
  create() {
    return 'v2';
  }
}

@Module({
  controllers: [ReportsV1Controller, ReportsV2Controller],
})
class MiddlewareModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((_req: unknown, res: BunResponse) => res.end(MIDDLEWARE_VALUE))
      .exclude({ path: 'reports', method: RequestMethod.GET, version: '1' })
      .forRoutes('reports');
  }
}

@Module({
  controllers: [ReportsV1Controller, ReportsV2Controller],
})
class CsrfModule {}

describe('Exclude a version with media type versioning (Express)', () => {
  let t: TestApp;

  const createApp = async (
    module: Type<unknown>,
    beforeInit: (app: NestBunApplication) => void = () => {},
  ) => {
    t = await bootstrap(module, {
      configure: (app) => {
        app.enableVersioning({ type: VersioningType.MEDIA_TYPE, key: 'v=' });
        beforeInit(app);
      },
    });
  };

  afterEach(async () => {
    await t.close();
  });

  it('should skip the middleware for the excluded version only', async () => {
    await createApp(MiddlewareModule);
    await request(t).get('/reports').set('Accept', 'application/json;v=1').expect(200, 'v1');
    await request(t)
      .get('/reports')
      .set('Accept', 'application/json;v=2')
      .expect(200, MIDDLEWARE_VALUE);
  });

  it('should read a quoted media type version, like the router does', async () => {
    await createApp(MiddlewareModule);
    await request(t).get('/reports').set('Accept', 'application/json;v="1"').expect(200, 'v1');
    await request(t)
      .get('/reports')
      .set('Accept', 'application/json;v="2"')
      .expect(200, MIDDLEWARE_VALUE);
  });

  it('should read a quoted media type version that follows other parameters', async () => {
    await createApp(MiddlewareModule);
    await request(t)
      .get('/reports')
      .set('Accept', 'application/json; charset=utf-8; v="1" ;q=0.8')
      .expect(200, 'v1');
  });

  it('should read a quoted media type version of any range of the list', async () => {
    await createApp(MiddlewareModule);
    await request(t)
      .get('/reports')
      .set('Accept', 'text/html, application/json;v="1"')
      .expect(200, 'v1');
  });

  it('should ignore a version parameter inside a quoted value', async () => {
    await createApp(MiddlewareModule);
    await request(t)
      .get('/reports')
      .set('Accept', 'application/json;note="a;v=2";v="1"')
      .expect(200, 'v1');
  });

  it('should skip the CSRF check for a quoted excluded version only', async () => {
    await createApp(CsrfModule, (app) =>
      app.enableCsrfProtection({
        exclude: [{ path: 'reports', method: RequestMethod.POST, version: '1' }],
      }),
    );
    const post = (version: string) =>
      request(t)
        .post('/reports')
        .set('Host', 'app.example')
        .set('Sec-Fetch-Site', 'cross-site')
        .set('Origin', 'https://evil.example')
        .set('Accept', `application/json;v="${version}"`);

    await post('1').expect(201, 'v1');
    await post('2').expect(403);
  });
});
