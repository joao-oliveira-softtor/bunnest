import { BadRequestException, VersioningType } from '@nestjs/common';
import { afterAll, beforeAll, describe, it } from 'bun:test';
import type { BunRequest } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';
import { AppModule } from './versioning-app.js';

describe('Custom Versioning', () => {
  const extractor = (req: BunRequest): string | string[] => {
    const versions = req
      .header('Accept')
      ?.split(',')
      .map((header) => header.match(/v(\d+\.?\d*)\+json$/))
      .filter((match) => match && match.length)
      .map((matchArray) => matchArray![1])
      .sort()
      .toReversed();

    return versions as string[];
  };
  let t: TestApp;

  // ======================================================================== //
  describe('without global default version', () => {
    beforeAll(async () => {
      t = await bootstrap(AppModule, {
        configure: (app) => {
          app.enableVersioning({
            type: VersioningType.CUSTOM,
            extractor: extractor as (req: unknown) => string | string[],
          });
        },
      });
    });

    describe('GET /', () => {
      it('V1', async () => {
        await request(t)
          .get('/')
          .set({
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Hello World V1!');
      });

      it('V2', async () => {
        await request(t)
          .get('/')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(200)
          .expect('Hello World V2!');
      });

      // There's a known limitation of the express-adapter, where
      // it cannot handle selection of the highest matched version properly.
      //
      // it('V2, if two versions are requested, select the highest version', () => {
      //   return request(t)
      //     .get('/')
      //     .set({
      //       Accept: 'application/foo.v1+json, application/foo.v2+json',
      //     })
      //     .expect(200)
      //     .expect('Hello World V2!');
      // });

      it('V3', async () => {
        await request(t)
          .get('/')
          .set({
            Accept: 'application/foo.v3+json',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/')
          .set({
            Accept: 'application/json',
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
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Parameter V1!');
      });

      it('V2', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(200)
          .expect('Parameter V2!');
      });

      it('V3', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            Accept: 'application/foo.v3+json',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            Accept: '',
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
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Multiple Versions 1 or 2');
      });

      it('V2', async () => {
        await request(t)
          .get('/multiple')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(200)
          .expect('Multiple Versions 1 or 2');
      });

      it('V2, if an unsupported version is specified, select the lower supported version', async () => {
        await request(t)
          .get('/multiple')
          .set({
            Accept: 'application/foo.v2+json, application/foo.v3+json',
          })
          .expect(200)
          .expect('Multiple Versions 1 or 2');
      });

      it('V3', async () => {
        await request(t)
          .get('/multiple')
          .set({
            Accept: 'application/foo.v3+json',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/multiple')
          .set({
            Accept: 'application/json',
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
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Neutral');
      });

      it('V2', async () => {
        await request(t)
          .get('/neutral')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(200)
          .expect('Neutral');
      });

      it('No Version', async () => {
        await request(t)
          .get('/neutral')
          .set({
            Accept: 'application/json',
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
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Override Version 1');
      });

      it('V2', async () => {
        await request(t)
          .get('/override')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(200)
          .expect('Override Version 2');
      });

      // There's a known limitation of the express-adapter, where
      // it cannot handle selection of the highest matched version properly.
      //
      // it('V2, if two versions are requested, select the highest version', () => {
      //   return request(t)
      //     .get('/override')
      //     .set({
      //       Accept: 'application/foo.v1+json, application/foo.v2+json',
      //     })
      //     .expect(200)
      //     .expect('Override Version 2');
      // });

      it('V3', async () => {
        await request(t)
          .get('/override')
          .set({
            Accept: 'application/foo.v3+json',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/override')
          .set({
            Accept: 'application/json',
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
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Override Partial Version 1');
      });

      it('V2', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(200)
          .expect('Override Partial Version 2');
      });

      it('V3', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            Accept: 'application/foo.v3+json',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            Accept: 'application/json',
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
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Hello FooBar!');
      });

      it('V2', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(200)
          .expect('Hello FooBar!');
      });

      it('V3', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            Accept: 'application/foo.v3+json',
          })
          .expect(200)
          .expect('Hello FooBar!');
      });

      it('No Version', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            Accept: 'application/json',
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
            type: VersioningType.CUSTOM,
            extractor: extractor as (req: unknown) => string | string[],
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
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Hello World V1!');
      });

      it('V2', async () => {
        await request(t)
          .get('/')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(200)
          .expect('Hello World V2!');
      });

      it('V3', async () => {
        await request(t)
          .get('/')
          .set({
            Accept: 'application/foo.v3+json',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/')
          .set({
            Accept: 'application/json',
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
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Parameter V1!');
      });

      it('V2', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(200)
          .expect('Parameter V2!');
      });

      it('V3', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            Accept: 'application/foo.v3+json',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/param/hello')
          .set({
            Accept: '',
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
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Multiple Versions 1 or 2');
      });

      it('V2', async () => {
        await request(t)
          .get('/multiple')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(200)
          .expect('Multiple Versions 1 or 2');
      });

      it('V3', async () => {
        await request(t)
          .get('/multiple')
          .set({
            Accept: 'application/foo.v3+json',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/multiple')
          .set({
            Accept: 'application/json',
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
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Neutral');
      });

      it('V2', async () => {
        await request(t)
          .get('/neutral')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(200)
          .expect('Neutral');
      });

      it('No Version', async () => {
        await request(t)
          .get('/neutral')
          .set({
            Accept: 'application/json',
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
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Override Version 1');
      });

      it('V2', async () => {
        await request(t)
          .get('/override')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(200)
          .expect('Override Version 2');
      });

      it('V3', async () => {
        await request(t)
          .get('/override')
          .set({
            Accept: 'application/foo.v3+json',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/override')
          .set({
            Accept: 'application/json',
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
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Override Partial Version 1');
      });

      it('V2', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(200)
          .expect('Override Partial Version 2');
      });

      it('V3', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            Accept: 'application/foo.v3+json',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/override-partial')
          .set({
            Accept: 'application/json',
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
            Accept: 'application/foo.v1+json',
          })
          .expect(200)
          .expect('Hello FooBar!');
      });

      it('V2', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            Accept: 'application/foo.v2+json',
          })
          .expect(404);
      });

      it('V3', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            Accept: 'application/foo.v3+json',
          })
          .expect(404);
      });

      it('No Version', async () => {
        await request(t)
          .get('/foo/bar')
          .set({
            Accept: 'application/json',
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

  // ======================================================================== //
  describe('with an extractor that throws', () => {
    beforeAll(async () => {
      t = await bootstrap(AppModule, {
        configure: (app) => {
          app.enableVersioning({
            type: VersioningType.CUSTOM,
            extractor: ((req: BunRequest) => {
              if (req.headers['x-throw'] === 'http-exception') {
                throw new BadRequestException('Invalid version');
              }
              if (req.headers['x-throw'] === 'error') {
                throw new Error('extractor failure');
              }
              return extractor(req);
            }) as (req: unknown) => string | string[],
          });
        },
      });
    });

    it('answers an HttpException with its response', async () => {
      await request(t)
        .get('/')
        .set({ 'x-throw': 'http-exception' })
        .expect(400, { statusCode: 400, message: 'Invalid version', error: 'Bad Request' });
    });

    it('answers another exception with 500 and keeps serving requests', async () => {
      await request(t)
        .get('/')
        .set({ 'x-throw': 'error' })
        .expect(500, { statusCode: 500, message: 'Internal server error' });

      await request(t)
        .get('/')
        .set({ Accept: 'application/foo.v1+json' })
        .expect(200)
        .expect('Hello World V1!');
    });

    afterAll(async () => {
      await t.close();
    });
  });
});
