import { Controller, Get, Module, Next, Param } from '@nestjs/common';
import qs from 'qs';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { BunAdapter } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';
import {
  CatchEverythingFilter,
  NodeSpecificsModule,
  RequestOptionsModule,
} from './route-options-apps.js';
import { request } from './supertest.js';

// Ported from integration/http-adapters/e2e/{node-specifics,request-options}.spec.ts. The Node adapter
// limits parameters to 100 characters by default; bunnest has no default, so the limit is explicit.
const long = (length: number) => 'x'.repeat(length);

describe('Route parameter length', () => {
  let t: TestApp;
  const get = (path: string) => request(t).get(path);

  beforeEach(async () => {
    t = await bootstrap(NodeSpecificsModule, { adapter: { maxParamLength: 100 } });
  });
  afterEach(() => t.close());

  it('should match parameters of up to 100 characters', async () => {
    const res = await get(`/items/${long(100)}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ length: 100 });
  });

  it('should answer a longer parameter no other route matches with 414', async () => {
    expect((await get(`/items/${long(101)}`)).status).toBe(414);
    // The decoded length counts
    expect((await get(`/items/${'%2F'.repeat(101)}`)).status).toBe(414);
  });

  it('should let a sibling catch-all route take a longer parameter', async () => {
    const res = await get(`/files/${long(101)}`);

    expect(res.status).toBe(200);
    expect(res.text).toBe('catch-all');
  });

  it('should answer paths that are not routes with 404, however long', async () => {
    expect((await get(`/nowhere/${long(101)}`)).status).toBe(404);
  });

  // bunnest follows Express: paths match case-insensitively
  it.skip('should match paths case-sensitively', async () => {});
});

describe('Node adapter specifics', () => {
  let t: TestApp;
  const get = (path: string) => request(t).get(path);

  afterEach(() => t.close());

  describe('maxParamLength', () => {
    it('should answer with a 414 Nest error body', async () => {
      t = await bootstrap(NodeSpecificsModule, { adapter: { maxParamLength: 100 } });

      const res = await get(`/items/${long(101)}`);

      expect(res.status).toBe(414);
      expect(res.body).toEqual({ statusCode: 414, message: 'Route parameter too long' });
    });

    it('should let exception filters handle the 414', async () => {
      t = await bootstrap(NodeSpecificsModule, {
        adapter: { maxParamLength: 100 },
        configure: (app) => app.useGlobalFilters(new CatchEverythingFilter()),
      });

      const res = await get(`/items/${long(101)}`);

      expect(res.status).toBe(414);
      expect(res.body).toEqual({ filtered: true, status: 414 });
    });

    it('should take the limit from the adapter options', async () => {
      t = await bootstrap(NodeSpecificsModule, { adapter: { maxParamLength: 200 } });

      expect((await get(`/items/${long(150)}`)).body).toEqual({ length: 150 });
      expect((await get(`/items/${long(201)}`)).status).toBe(414);
    });

    it('should not limit parameters by default, as Express', async () => {
      t = await bootstrap(NodeSpecificsModule);

      expect((await get(`/items/${long(500)}`)).body).toEqual({ length: 500 });
    });

    it('should answer 414 under a global prefix', async () => {
      t = await bootstrap(NodeSpecificsModule, {
        adapter: { maxParamLength: 100 },
        configure: (app) => app.setGlobalPrefix('api'),
      });

      expect((await get(`/api/items/${long(100)}`)).status).toBe(200);
      const res = await get(`/api/items/${long(101)}`);
      expect(res.status).toBe(414);
      expect(res.body).toEqual({ statusCode: 414, message: 'Route parameter too long' });
    });

    // Express has no such limit; this is bunnest's own: the flag stays on the request, so a later
    // route that only calls next() leaves the client with 414 instead of 404. Pinned on purpose.
    it('should answer 414 when a later route skipped a long parameter by calling next()', async () => {
      @Controller('chain')
      class ChainController {
        @Get(':id')
        first(@Param('id') id: string) {
          return { length: id.length };
        }

        @Get('*')
        second(@Next() next: () => void) {
          next();
        }
      }
      @Module({ controllers: [ChainController] })
      class ChainModule {}
      t = await bootstrap(ChainModule, { adapter: { maxParamLength: 100 } });

      expect((await get(`/chain/${long(100)}`)).status).toBe(200);
      const res = await get(`/chain/${long(101)}`);
      expect(res.status).toBe(414);
      expect(res.body).toEqual({ statusCode: 414, message: 'Route parameter too long' });
    });

    it.each([0, -1, Number.NaN, '5' as unknown as number])(
      'should reject %p as maxParamLength',
      (value) => {
        expect(() => new BunAdapter({ maxParamLength: value })).toThrow(
          new TypeError(
            `Invalid maxParamLength: ${String(value)} (expected a number greater than 0)`,
          ),
        );
      },
    );
  });

  describe('case sensitivity', () => {
    // bunnest follows Express: paths match case-insensitively
    it.skip('should not run the middleware of a route for a path in another case', async () => {});
  });

  describe('requests outside the global prefix', () => {
    // Node answers with its own final 404 (plain text, nosniff, CSP); bunnest follows Express
    it.skip('should echo the path as received, and forbid sniffing and scripts', async () => {});
    it.skip('should send no body in answer to HEAD', async () => {});
  });
});

const FORWARDED = {
  'X-Forwarded-For': '203.0.113.7',
  'X-Forwarded-Proto': 'https',
  'X-Forwarded-Host': 'example.com',
};

describe('Adapter options for requests', () => {
  let t: TestApp;

  afterEach(() => t.close());

  it('should read the client address, protocol and host a trusted proxy forwards', async () => {
    t = await bootstrap(RequestOptionsModule, { adapter: { trustProxy: 'loopback' } });

    const res = await request(t).get('/client').set(FORWARDED);

    expect(res.body).toEqual({ ip: '203.0.113.7', protocol: 'https', hostname: 'example.com' });
  });

  it('should ignore the X-Forwarded-* headers by default', async () => {
    t = await bootstrap(RequestOptionsModule);

    const res = await request(t).get('/client').set(FORWARDED);

    expect(res.body).toEqual({
      ip: expect.stringMatching(/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/),
      protocol: 'http',
      hostname: new URL(t.url).hostname,
    });
  });

  const QUERY = 'filter[where][name]=John&item[]=1&item[]=2';

  it('should parse nested objects and arrays in the query string with the parser it is given', async () => {
    t = await bootstrap(RequestOptionsModule, {
      adapter: { querystringParser: (str) => qs.parse(str) },
    });

    const res = await request(t).get(`/search?${QUERY}`);

    expect(res.body).toEqual({ filter: { where: { name: 'John' } }, item: ['1', '2'] });
  });

  it('should leave the query string flat by default', async () => {
    t = await bootstrap(RequestOptionsModule);

    const res = await request(t).get(`/search?${QUERY}`);

    expect(res.body).toEqual({ 'filter[where][name]': 'John', 'item[]': ['1', '2'] });
  });

  it('should hand the parser the query without "?", and an empty string when there is none', async () => {
    const seen: string[] = [];
    t = await bootstrap(RequestOptionsModule, {
      adapter: {
        querystringParser: (str) => {
          seen.push(str);
          return { parsed: str };
        },
      },
    });

    expect((await request(t).get('/search?a=1&b=2')).body).toEqual({ parsed: 'a=1&b=2' });
    expect((await request(t).get('/search')).body).toEqual({ parsed: '' });
    expect(seen).toEqual(['a=1&b=2', '']);
  });

  it.each([null, 'qs', {}])('should reject %p as querystringParser', (value) => {
    expect(() => new BunAdapter({ querystringParser: value as never })).toThrow(
      new TypeError(`Invalid querystringParser: ${String(value)} (expected a function)`),
    );
  });
});
