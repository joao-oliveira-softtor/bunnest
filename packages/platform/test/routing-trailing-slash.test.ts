import { Controller, Get, Module } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { TrailingSlashModule } from './routing-apps.js';
import { request } from './supertest.js';

// A catch-all registered before more specific routes of its controller, with
// middleware excluded for one of them ("files/public"). Express and Node
// treat "/files/public/" as "/files/public" (as their exclude() does), while
// Fastify treats it as another path.

describe('Paths ending with "/" (express)', () => {
  let t: TestApp;
  const get = (path: string) => request(t).get(path);

  beforeEach(async () => {
    t = await bootstrap(TrailingSlashModule);
  });

  afterEach(async () => {
    await t.close();
  });

  it('should run the middleware for every path but the excluded one', async () => {
    const excluded = ['/files/public', '/files/public/'];
    for (const path of [
      '/files/public',
      '/files/public/',
      '/files/42',
      '/files/42/',
      '/files/a/b',
      '/files/a/b/',
    ]) {
      const res = await get(path);

      expect(res.status).toBe(200);
      expect(res.headers['x-middleware']).toBe(excluded.includes(path) ? undefined : 'ran');
    }
  });

  it('should give the more specific routes their paths', async () => {
    const handlers = await Promise.all(
      ['/files/public', '/files/42', '/files/a/b'].map(async (path) => (await get(path)).text),
    );

    expect(handlers).toEqual(['catch-all', 'catch-all', 'catch-all']);
  });

  {
    it('should send a path ending with "/" to the route it would go to without it', async () => {
      for (const path of ['/files/public', '/files/42', '/files/a/b']) {
        const [res, withSlash] = await Promise.all([get(path), get(`${path}/`)]);

        expect(withSlash.text).toBe(res.text);
        expect(withSlash.headers['x-middleware']).toBe(res.headers['x-middleware']);
      }
    });
  }

  // The app above has a catch-all that answers every slash path, so it cannot tell whether the
  // router ignores the trailing slash. A route with nothing else behind it can.
  it('should match a route registered without "/" when the path ends with it', async () => {
    await t.close();
    @Controller('cats')
    class CatsController {
      @Get()
      list() {
        return 'cats';
      }
    }
    @Module({ controllers: [CatsController] })
    class CatsModule {}
    t = await bootstrap(CatsModule);

    const [plain, withSlash] = await Promise.all([get('/cats'), get('/cats/')]);

    expect(plain.text).toBe('cats');
    expect(withSlash.status).toBe(200);
    expect(withSlash.text).toBe('cats');
  });
});
