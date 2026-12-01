import { VersioningType } from '@nestjs/common';
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';
import { AppModule } from './versioning-app.js';

describe('Header Versioning', () => {
  let t: TestApp;

  // ======================================================================== //
  describe('without global default version', () => {
    beforeAll(async () => {
      t = await bootstrap(AppModule, {
        configure: (app) => {
          app.enableVersioning({
            type: VersioningType.HEADER,
            header: 'X-API-Version',
          });
        },
      });
    });

    describe('GET /', () => {
      it('V1', async () => {
        await request(t)
          .get('/')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Hello World V1!');
      });

      it('V2', async () => {
        await request(t)
          .get('/')
          .set({
            'X-API-Version': '2',
          })
          .expect(200)
          .expect('Hello World V2!');
      });

      it('V3', async () => {
        await request(t)
          .get('/')
          .set({
            'X-API-Version': '3',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/')
          .set({
            'X-API-Version': '',
          })
          .expect(404);
      });

      it('No Header', async () => {
        await request(t).get('/').expect(404);
      });
    });

    describe('GET /:param', () => {
      it('V1', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Parameter V1!');
      });

      it('V2', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            'X-API-Version': '2',
          })
          .expect(200)
          .expect('Parameter V2!');
      });

      it('V3', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            'X-API-Version': '3',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            'X-API-Version': '',
          })
          .expect(404);
      });

      it('No Header', async () => {
        await request(t).get('/').expect(404);
      });
    });

    describe('GET /multiple', () => {
      it('V1', async () => {
        await request(t)
          .get('/multiple')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Multiple Versions 1 or 2');
      });

      it('V2', async () => {
        await request(t)
          .get('/multiple')
          .set({
            'X-API-Version': '2',
          })
          .expect(200)
          .expect('Multiple Versions 1 or 2');
      });

      it('V3', async () => {
        await request(t)
          .get('/multiple')
          .set({
            'X-API-Version': '3',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/multiple')
          .set({
            'X-API-Version': '',
          })
          .expect(404);
      });

      it('No Header', async () => {
        await request(t).get('/multiple').expect(404);
      });
    });

    describe('GET /neutral', () => {
      it('V1', async () => {
        await request(t)
          .get('/neutral')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Neutral');
      });

      it('V2', async () => {
        await request(t)
          .get('/neutral')
          .set({
            'X-API-Version': '2',
          })
          .expect(200)
          .expect('Neutral');
      });

      it('No Version', async () => {
        await request(t)
          .get('/neutral')
          .set({
            'X-API-Version': '',
          })
          .expect(200)
          .expect('Neutral');
      });

      it('No Header', async () => {
        await request(t).get('/neutral').expect(200).expect('Neutral');
      });
    });

    describe('GET /override', () => {
      it('V1', async () => {
        await request(t)
          .get('/override')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Override Version 1');
      });

      it('V2', async () => {
        await request(t)
          .get('/override')
          .set({
            'X-API-Version': '2',
          })
          .expect(200)
          .expect('Override Version 2');
      });

      it('V3', async () => {
        await request(t)
          .get('/override')
          .set({
            'X-API-Version': '3',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/override')
          .set({
            'X-API-Version': '',
          })
          .expect(404);
      });

      it('No Header', async () => {
        await request(t).get('/override').expect(404);
      });
    });

    describe('GET /override-partial', () => {
      it('V1', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Override Partial Version 1');
      });

      it('V2', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            'X-API-Version': '2',
          })
          .expect(200)
          .expect('Override Partial Version 2');
      });

      it('V3', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            'X-API-Version': '3',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            'X-API-Version': '',
          })
          .expect(404);
      });

      it('No Header', async () => {
        await request(t).get('/override-partial').expect(404);
      });
    });

    describe('GET /foo/bar', () => {
      it('V1', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Hello FooBar!');
      });

      it('V2', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            'X-API-Version': '2',
          })
          .expect(200)
          .expect('Hello FooBar!');
      });

      it('V3', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            'X-API-Version': '3',
          })
          .expect(200)
          .expect('Hello FooBar!');
      });

      it('No Version', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            'X-API-Version': '',
          })
          .expect(200)
          .expect('Hello FooBar!');
      });

      it('No Header', async () => {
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
            type: VersioningType.HEADER,
            header: 'X-API-Version',
            defaultVersion: '1',
          });
        },
      });
    });

    describe('GET /', () => {
      it('V1', async () => {
        await request(t)
          .get('/')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Hello World V1!');
      });

      it('V2', async () => {
        await request(t)
          .get('/')
          .set({
            'X-API-Version': '2',
          })
          .expect(200)
          .expect('Hello World V2!');
      });

      it('V3', async () => {
        await request(t)
          .get('/')
          .set({
            'X-API-Version': '3',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/')
          .set({
            'X-API-Version': '',
          })
          .expect(404);
      });

      it('No Header', async () => {
        await request(t).get('/').expect(404);
      });
    });

    describe('GET /:param', () => {
      it('V1', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Parameter V1!');
      });

      it('V2', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            'X-API-Version': '2',
          })
          .expect(200)
          .expect('Parameter V2!');
      });

      it('V3', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            'X-API-Version': '3',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            'X-API-Version': '',
          })
          .expect(404);
      });

      it('No Header', async () => {
        await request(t).get('/').expect(404);
      });
    });

    describe('GET /multiple', () => {
      it('V1', async () => {
        await request(t)
          .get('/multiple')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Multiple Versions 1 or 2');
      });

      it('V2', async () => {
        await request(t)
          .get('/multiple')
          .set({
            'X-API-Version': '2',
          })
          .expect(200)
          .expect('Multiple Versions 1 or 2');
      });

      it('V3', async () => {
        await request(t)
          .get('/multiple')
          .set({
            'X-API-Version': '3',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/multiple')
          .set({
            'X-API-Version': '',
          })
          .expect(404);
      });

      it('No Header', async () => {
        await request(t).get('/multiple').expect(404);
      });
    });

    describe('GET /neutral', () => {
      it('V1', async () => {
        await request(t)
          .get('/neutral')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Neutral');
      });

      it('V2', async () => {
        await request(t)
          .get('/neutral')
          .set({
            'X-API-Version': '2',
          })
          .expect(200)
          .expect('Neutral');
      });

      it('No Version', async () => {
        await request(t)
          .get('/neutral')
          .set({
            'X-API-Version': '',
          })
          .expect(200)
          .expect('Neutral');
      });

      it('No Header', async () => {
        await request(t).get('/neutral').expect(200).expect('Neutral');
      });
    });

    describe('GET /override', () => {
      it('V1', async () => {
        await request(t)
          .get('/override')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Override Version 1');
      });

      it('V2', async () => {
        await request(t)
          .get('/override')
          .set({
            'X-API-Version': '2',
          })
          .expect(200)
          .expect('Override Version 2');
      });

      it('V3', async () => {
        await request(t)
          .get('/override')
          .set({
            'X-API-Version': '3',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/override')
          .set({
            'X-API-Version': '',
          })
          .expect(404);
      });

      it('No Header', async () => {
        await request(t).get('/override').expect(404);
      });
    });

    describe('GET /override-partial', () => {
      it('V1', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Override Partial Version 1');
      });

      it('V2', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            'X-API-Version': '2',
          })
          .expect(200)
          .expect('Override Partial Version 2');
      });

      it('V3', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            'X-API-Version': '3',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            'X-API-Version': '',
          })
          .expect(404);
      });

      it('No Header', async () => {
        await request(t).get('/override-partial').expect(404);
      });
    });

    describe('GET /foo/bar', () => {
      it('V1', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            'X-API-Version': '1',
          })
          .expect(200)
          .expect('Hello FooBar!');
      });

      it('V2', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            'X-API-Version': '2',
          })
          .expect(404);
      });

      it('V3', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            'X-API-Version': '3',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            'X-API-Version': '',
          })
          .expect(404);
      });

      it('No Header', async () => {
        await request(t).get('/foo/bar').expect(404);
      });
    });

    afterAll(async () => {
      await t.close();
    });
  });
});
