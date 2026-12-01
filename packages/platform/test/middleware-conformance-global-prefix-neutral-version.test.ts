import 'reflect-metadata';
import {
  Controller,
  Get,
  MiddlewareConsumer,
  Module,
  VERSION_NEUTRAL,
  VersioningType,
} from '@nestjs/common';
import { afterEach, describe, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

const RETURN_VALUE = 'metrics';
const MIDDLEWARE_VALUE = 'middleware';

// The path starts with a segment that reads like a version segment
@Controller({ path: 'v1/metrics', version: [VERSION_NEUTRAL, '1'] })
class MetricsController {
  @Get()
  find() {
    return RETURN_VALUE;
  }
}

@Module({ controllers: [MetricsController] })
class MetricsModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: any, _next: any) => res.end(MIDDLEWARE_VALUE))
      .forRoutes(MetricsController);
  }
}

describe.each(['Express'])(
  'Middleware - version-neutral route excluded from the global prefix (%s)',
  () => {
    let t: TestApp;

    const createApp = async (exclude: string[]) => {
      t = await bootstrap(MetricsModule, {
        configure: (app) => {
          app.setGlobalPrefix('api', { exclude });
          app.enableVersioning({ type: VersioningType.URI });
        },
      });
    };

    afterEach(async () => {
      await t.close();
    });

    it(`should keep the version-neutral path "/v1/metrics" under the prefix when "metrics" is excluded`, async () => {
      await createApp(['metrics']);
      await request(t).get('/api/v1/metrics').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/v1/metrics').expect(404);
    });

    it(`should take the version-neutral path "/v1/metrics" out of the prefix when "v1/metrics" is excluded`, async () => {
      await createApp(['v1/metrics']);
      await request(t).get('/v1/metrics').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/v1/v1/metrics').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/api/v1/metrics').expect(404);
    });
  },
);
