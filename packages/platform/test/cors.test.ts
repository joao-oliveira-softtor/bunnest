import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  Controller,
  Get,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  UnauthorizedException,
} from '@nestjs/common';
import type {
  CorsOptions,
  CorsOptionsDelegate,
} from '@nestjs/common/interfaces/external/cors-options.interface.js';
import { bootstrap, type TestApp } from './helpers.js';

// Scenarios ported from the official @nestjs/platform-express CORS e2e suites.
const A = {
  origin: 'example.com',
  methods: 'GET',
  credentials: true,
  exposedHeaders: ['foo', 'bar'],
  allowedHeaders: ['baz', 'woo'],
  maxAge: 123,
};
const B = {
  origin: 'sample.com',
  methods: 'GET',
  credentials: true,
  exposedHeaders: ['zoo', 'bar'],
  allowedHeaders: ['baz', 'foo'],
  maxAge: 321,
};

@Controller()
class EmptyController {
  @Get()
  root() {
    return '';
  }
}
@Module({ controllers: [EmptyController] })
class EmptyModule {}

type Cors = CorsOptions | CorsOptionsDelegate<any>;
/** The same CORS config applied once through `app.enableCors` and once through the `cors` option. */
const viaBoth: [string, (cors: Cors) => Parameters<typeof bootstrap>[1]][] = [
  ['enableCors()', (cors) => ({ configure: (app) => app.enableCors(cors) })],
  ['the cors option', (cors) => ({ app: { cors } })],
];

describe.each(viaBoth)('CORS with %s', (_, opts) => {
  describe('dynamic delegate', () => {
    let t: TestApp;
    beforeAll(async () => {
      const configs = [A, B];
      let n = 0;
      t = await bootstrap(
        EmptyModule,
        opts((_req, cb) => cb(null, configs[n++] ?? B)),
      );
    });
    afterAll(() => t.close());

    it('answers each request with its own config', async () => {
      const get = await t.fetch('/');
      expect(get.headers.get('access-control-allow-origin')).toBe('example.com');
      expect(get.headers.get('vary')).toBe('Origin');
      expect(get.headers.get('access-control-allow-credentials')).toBe('true');
      expect(get.headers.get('access-control-expose-headers')).toBe('foo,bar');
      expect(get.headers.get('content-length')).toBe('0');

      const options = await t.fetch('/', { method: 'OPTIONS' });
      expect(options.headers.get('access-control-allow-origin')).toBe('sample.com');
      expect(options.headers.get('vary')).toBe('Origin');
      expect(options.headers.get('access-control-allow-credentials')).toBe('true');
      expect(options.headers.get('access-control-expose-headers')).toBe('zoo,bar');
      expect(options.headers.get('access-control-allow-methods')).toBe('GET');
      expect(options.headers.get('access-control-allow-headers')).toBe('baz,foo');
      expect(options.headers.get('access-control-max-age')).toBe('321');
      // Bun drops Content-Length from 204 responses (RFC 9110); Express sends `content-length: 0`.
    });
  });

  describe('static config', () => {
    let t: TestApp;
    beforeAll(async () => {
      t = await bootstrap(EmptyModule, opts(A));
    });
    afterAll(() => t.close());

    it('adds the CORS headers to a plain GET', async () => {
      const r = await t.fetch('/');
      expect(r.headers.get('access-control-allow-origin')).toBe('example.com');
      expect(r.headers.get('vary')).toBe('Origin');
      expect(r.headers.get('access-control-allow-credentials')).toBe('true');
      expect(r.headers.get('access-control-expose-headers')).toBe('foo,bar');
      expect(r.headers.get('content-length')).toBe('0');
    });
  });
});

const middlewareCalls: string[] = [];

@Controller()
class AppController {
  @Get()
  getRoot() {
    return 'ok';
  }

  @Get('ended')
  getEnded() {
    return 'unreachable';
  }
}

@Module({ controllers: [AppController] })
class MiddlewareModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: any, next: () => void) => {
        middlewareCalls.push(req.method);
        if ((req.originalUrl ?? req.url).startsWith('/ended')) {
          res.statusCode = 418;
          res.end();
          return;
        }
        if (!req.headers.authorization) throw new UnauthorizedException();
        next();
      })
      .forRoutes(AppController);
  }
}

const anyOrigin: [string, Cors][] = [
  ['enableCors()', { origin: '*' }],
  ['the cors option', { origin: '*' }],
  ['an options delegate', (_req, cb) => cb(null, { origin: '*' })],
];

describe.each(anyOrigin)('CORS and middleware with %s', (name, cors) => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(
      MiddlewareModule,
      name === 'the cors option' ? { app: { cors } } : { configure: (app) => app.enableCors(cors) },
    );
  });
  beforeEach(() => {
    middlewareCalls.length = 0;
  });
  afterAll(() => t.close());

  const acao = (r: Response) => r.headers.get('access-control-allow-origin');

  it('adds the headers to a 401 from the middleware', async () => {
    const r = await t.fetch('/', { headers: { origin: 'https://a.test' } });
    expect(r.status).toBe(401);
    expect(acao(r)).toBe('*');
  });

  it('adds the headers when the middleware ends the response', async () => {
    const r = await t.fetch('/ended', { headers: { origin: 'https://a.test' } });
    expect(r.status).toBe(418);
    expect(acao(r)).toBe('*');
  });

  it('answers the preflight before the middleware runs', async () => {
    const r = await t.fetch('/', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://a.test',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization',
      },
    });
    expect(r.status).toBe(204);
    expect(acao(r)).toBe('*');
    expect(r.headers.get('access-control-allow-headers')).toBe('authorization');
    expect(middlewareCalls).toEqual([]);
  });

  it('adds the headers to an authorized 200', async () => {
    const r = await t.fetch('/', {
      headers: { origin: 'https://a.test', authorization: 'Bearer x' },
    });
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('ok');
    expect(acao(r)).toBe('*');
  });
});
