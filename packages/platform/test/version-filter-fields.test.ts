import { Controller, Get, Version, VersioningType } from '@nestjs/common';
import { Module } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';

@Controller()
class VersionedController {
  @Version(['1', '2'])
  @Get('multi')
  multi() {
    return 'multi';
  }

  @Version('"1')
  @Get('open')
  open() {
    return 'open';
  }

  @Version('1"')
  @Get('close')
  close() {
    return 'close';
  }

  @Version('2')
  @Get('semi')
  semi() {
    return 'semi';
  }
}

@Module({ controllers: [VersionedController] })
class AppModule {}

describe('version filter fields', () => {
  describe('custom extractor', () => {
    let t: TestApp;
    beforeAll(async () => {
      t = await bootstrap(AppModule, {
        configure: (app) =>
          app.enableVersioning({
            type: VersioningType.CUSTOM,
            extractor: (req: any) => req.headers['x-v'],
          }),
      });
    });
    afterAll(() => t.close());

    it('a string outside a version list falls through to 404', async () => {
      expect((await t.fetch('/multi', { headers: { 'x-v': '2' } })).status).toBe(200);
      expect((await t.fetch('/multi', { headers: { 'x-v': '3' } })).status).toBe(404);
    });
  });

  describe('media type', () => {
    let t: TestApp;
    beforeAll(async () => {
      t = await bootstrap(AppModule, {
        configure: (app) => app.enableVersioning({ type: VersioningType.MEDIA_TYPE, key: 'v=' }),
      });
    });
    afterAll(() => t.close());
    const get = async (path: string, accept: string) =>
      (await t.fetch(path, { headers: { accept } })).status;

    it('reads a parameter that opens the header', async () => {
      expect(await get('/semi', ';v=2')).toBe(200);
    });

    it('unquotes only a value that opens and closes with a quote', async () => {
      expect(await get('/open', 'application/json;v="1')).toBe(200);
      expect(await get('/close', 'application/json;v=1"')).toBe(200);
    });
  });
});
