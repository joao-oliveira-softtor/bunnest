import { VersioningType } from '@nestjs/common';
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';
import { AppModule } from './versioning-app.js';

describe('URI Versioning', () => {
  let t: TestApp;

  // ======================================================================== //
  describe('without global default version', () => {
    beforeAll(async () => {
      t = await bootstrap(AppModule, {
        configure: (app) => {
          app.enableVersioning({
            type: VersioningType.URI,
          });
        },
      });
    });

    describe('GET /', () => {
      it('V1', async () => {
        await request(t).get('/v1/').expect(200).expect('Hello World V1!');
      });

      it('V2', async () => {
        await request(t).get('/v2/').expect(200).expect('Hello World V2!');
      });

      it('V1, without the trailing slash', async () => {
        await request(t).get('/v1').expect(200).expect('Hello World V1!');
      });

      it('V2, without the trailing slash', async () => {
        await request(t).get('/v2').expect(200).expect('Hello World V2!');
      });

      it('V3', async () => {
        await request(t).get('/v3/').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/').expect(404);
      });
    });

    describe('GET /:param', () => {
      it('V1', async () => {
        await request(t).get('/v1/param/hello').expect(200).expect('Parameter V1!');
      });

      it('V2', async () => {
        await request(t).get('/v2/param/hello').expect(200).expect('Parameter V2!');
      });

      it('V3', async () => {
        await request(t).get('/v3/param/hello').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/param/hello').expect(404);
      });
    });

    describe('GET /multiple', () => {
      it('V1', async () => {
        await request(t).get('/v1/multiple').expect(200).expect('Multiple Versions 1 or 2');
      });

      it('V2', async () => {
        await request(t).get('/v2/multiple').expect(200).expect('Multiple Versions 1 or 2');
      });

      it('V3', async () => {
        await request(t).get('/v3/multiple').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/multiple').expect(404);
      });
    });

    describe('GET /neutral', () => {
      it('No Version', async () => {
        await request(t).get('/neutral').expect(200).expect('Neutral');
      });
    });

    describe('GET /override', () => {
      it('V1', async () => {
        await request(t).get('/v1/override').expect(200).expect('Override Version 1');
      });

      it('V2', async () => {
        await request(t).get('/v2/override').expect(200).expect('Override Version 2');
      });

      it('V3', async () => {
        await request(t).get('/v3/override').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/override').expect(404);
      });
    });

    describe('GET /override-partial', () => {
      it('V1', async () => {
        await request(t)
          .get('/v1/override-partial')
          .expect(200)
          .expect('Override Partial Version 1');
      });

      it('V2', async () => {
        await request(t)
          .get('/v2/override-partial')
          .expect(200)
          .expect('Override Partial Version 2');
      });

      it('V3', async () => {
        await request(t).get('/v3/override-partial').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/override-partial').expect(404);
      });
    });

    describe('GET /foo/bar', () => {
      it('V1', async () => {
        await request(t).get('/v1/foo/bar').expect(404);
      });

      it('V2', async () => {
        await request(t).get('/v2/foo/bar').expect(404);
      });

      it('V3', async () => {
        await request(t).get('/v3/foo/bar').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/foo/bar').expect(200).expect('Hello FooBar!');
      });
    });

    afterAll(async () => {
      await t.close();
    });
  });

  // ======================================================================== //
  describe('with the global default version: "1"', () => {
    beforeAll(async () => {
      t = await bootstrap(AppModule, {
        configure: (app) => {
          app.enableVersioning({
            type: VersioningType.URI,
            defaultVersion: '1',
          });
        },
      });
    });

    describe('GET /', () => {
      it('V1', async () => {
        await request(t).get('/v1').expect(200).expect('Hello World V1!');
      });

      it('V2', async () => {
        await request(t).get('/v2').expect(200).expect('Hello World V2!');
      });

      it('V3', async () => {
        await request(t).get('/v3').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/').expect(404);
      });
    });

    describe('GET /:param', () => {
      it('V1', async () => {
        await request(t).get('/v1/param/hello').expect(200).expect('Parameter V1!');
      });

      it('V2', async () => {
        await request(t).get('/v2/param/hello').expect(200).expect('Parameter V2!');
      });

      it('V3', async () => {
        await request(t).get('/v3/param/hello').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/param/hello').expect(404);
      });
    });

    describe('GET /multiple', () => {
      it('V1', async () => {
        await request(t).get('/v1/multiple').expect(200).expect('Multiple Versions 1 or 2');
      });

      it('V2', async () => {
        await request(t).get('/v2/multiple').expect(200).expect('Multiple Versions 1 or 2');
      });

      it('V3', async () => {
        await request(t).get('/v3/multiple').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/multiple').expect(404);
      });
    });

    describe('GET /neutral', () => {
      it('No Version', async () => {
        await request(t).get('/neutral').expect(200).expect('Neutral');
      });
    });

    describe('GET /override', () => {
      it('V1', async () => {
        await request(t).get('/v1/override').expect(200).expect('Override Version 1');
      });

      it('V2', async () => {
        await request(t).get('/v2/override').expect(200).expect('Override Version 2');
      });

      it('V3', async () => {
        await request(t).get('/v3/override').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/override').expect(404);
      });
    });

    describe('GET /override-partial', () => {
      it('V1', async () => {
        await request(t)
          .get('/v1/override-partial')
          .expect(200)
          .expect('Override Partial Version 1');
      });

      it('V2', async () => {
        await request(t)
          .get('/v2/override-partial')
          .expect(200)
          .expect('Override Partial Version 2');
      });

      it('V3', async () => {
        await request(t).get('/v3/override-partial').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/override-partial').expect(404);
      });
    });

    describe('GET /foo/bar', () => {
      it('V1', async () => {
        await request(t).get('/v1/foo/bar').expect(200).expect('Hello FooBar!');
      });

      it('V2', async () => {
        await request(t).get('/v2/foo/bar').expect(404);
      });

      it('V3', async () => {
        await request(t).get('/v3/foo/bar').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/foo/bar').expect(404);
      });
    });

    afterAll(async () => {
      await t.close();
    });
  });

  // ======================================================================== //
  describe('with the global prefix enabled and an excluded route', () => {
    beforeAll(async () => {
      t = await bootstrap(AppModule, {
        configure: (app) => {
          app.setGlobalPrefix('api', { exclude: ['/foo/bar'] });
          app.enableVersioning({
            type: VersioningType.URI,
            defaultVersion: '1',
          });
        },
      });
    });

    describe('GET /', () => {
      it('V1', async () => {
        await request(t).get('/api/v1').expect(200).expect('Hello World V1!');
      });

      it('V2', async () => {
        await request(t).get('/api/v2').expect(200).expect('Hello World V2!');
      });

      it('V3', async () => {
        await request(t).get('/api/v3').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/api').expect(404);
      });
    });

    describe('GET /foo/bar (excluded from the API prefix)', () => {
      it('V1', async () => {
        await request(t).get('/v1/foo/bar').expect(200).expect('Hello FooBar!');
      });

      it('V2', async () => {
        await request(t).get('/v2/foo/bar').expect(404);
      });

      it('V3', async () => {
        await request(t).get('/v3/foo/bar').expect(404);
      });

      it('No Version', async () => {
        await request(t).get('/foo/bar').expect(404);
      });
    });

    afterAll(async () => {
      await t.close();
    });
  });

  // ======================================================================== //
  describe('with middleware applied', () => {
    beforeAll(async () => {
      t = await bootstrap(AppModule, {
        configure: (app) => {
          app.enableVersioning({
            type: VersioningType.URI,
            defaultVersion: '1',
          });
        },
      });
    });

    describe('GET /middleware', () => {
      it('should return "Hello from middleware function!"', async () => {
        await request(t)
          .get('/v1/middleware')
          .expect(200)
          .expect('Hello from middleware function!');
      });
    });

    describe('GET /middleware/override', () => {
      it('should return "Hello from middleware function!"', async () => {
        await request(t)
          .get('/v2/middleware/override')
          .expect(200)
          .expect('Hello from middleware function!');
      });
    });

    describe('GET /middleware/multiple', () => {
      it('should return "Hello from middleware function!" (v1)', async () => {
        await request(t)
          .get('/v1/middleware/multiple')
          .expect(200)
          .expect('Hello from middleware function!');
      });

      it('should return "Hello from middleware function!" (v2)', async () => {
        await request(t)
          .get('/v2/middleware/multiple')
          .expect(200)
          .expect('Hello from middleware function!');
      });
    });

    describe('GET /middleware/neutral', () => {
      it('should return "Hello from middleware function!"', async () => {
        await request(t)
          .get('/middleware/neutral')
          .expect(200)
          .expect('Hello from middleware function!');
      });
    });

    afterAll(async () => {
      await t.close();
    });
  });
});
