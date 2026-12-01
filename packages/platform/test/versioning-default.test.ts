import { afterAll, beforeAll, describe, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';
import { AppModule } from './versioning-app.js';

/**
 * `.enableVersioning()` uses `VersioningType.URI` type by default
 * Regression test for #13496
 * @see [Versioning](https://docs.nestjs.com/techniques/versioning)
 */
describe('Default Versioning behavior', () => {
  // ======================================================================== //
  describe('Express', () => {
    let t: TestApp;
    beforeAll(async () => {
      t = await bootstrap(AppModule, {
        configure: (app) => {
          app.enableVersioning();
        },
      });
    });

    describe('GET /', () => {
      it('V1', async () => {
        await request(t).get('/v1').expect(200).expect('Hello World V1!');
      });

      it('No Version', async () => {
        await request(t).get('/').expect(404);
      });
    });

    describe('GET /neutral', () => {
      it('No Version', async () => {
        await request(t).get('/neutral').expect(200).expect('Neutral');
      });
    });

    afterAll(async () => {
      await t.close();
    });
  });
});
