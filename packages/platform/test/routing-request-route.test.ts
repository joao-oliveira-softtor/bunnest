import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { METHODS } from 'node:http';
import { bootstrap, type TestApp } from './helpers.js';
import { RequestRouteModule } from './routing-apps.js';
import { request } from './supertest.js';

describe('req.route (express)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await bootstrap(RequestRouteModule, { configure: (app) => app.setGlobalPrefix('api') });
  });

  afterAll(async () => {
    await t.close();
  });

  it('should be the route the handler runs for, not the URL', async () => {
    const res = await request(t).get('/api/cats/%31');

    expect(res.body).toEqual({
      path: '/api/cats/:id',
      methods: { get: true },
    });
  });

  it('should list every method for a route of all methods', async () => {
    const res = await request(t).delete('/api/cats/any/1');

    expect(res.body.path).toBe('/api/cats/any/:id');
    expect(Object.keys(res.body.methods).sort()).toEqual(
      METHODS.map((method) => method.toLowerCase()).sort(),
    );
  });
});
