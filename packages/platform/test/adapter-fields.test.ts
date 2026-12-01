import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { Readable } from 'node:stream';
import {
  Controller,
  Get,
  HttpException,
  Logger,
  Module,
  RequestMethod,
  StreamableFile,
  type Type,
} from '@nestjs/common';
import { BunAdapter, type BunResponse } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';

@Controller()
class OkController {
  @Get('ok')
  ok() {
    return 'fine';
  }
}
@Module({ controllers: [OkController] })
class OkModule {}

const call = (a: BunAdapter, path: string, init?: RequestInit) =>
  a.fetch(new Request(`http://localhost${path}`, init));

const quiet = () => ({
  warn: spyOn(Logger.prototype, 'warn').mockImplementation(() => {}),
  error: spyOn(Logger.prototype, 'error').mockImplementation(() => {}),
});

let apps: TestApp[] = [];
const boot = async (module: Type<unknown>, configure: (a: BunAdapter) => void, opts = {}) => {
  const t = await bootstrap(module, { ...opts, configure: (_app, a) => configure(a) });
  apps.push(t);
  return t;
};

afterEach(async () => {
  for (const t of apps) await t.close();
  apps = [];
  mock.restore();
});

describe('adapter options and settings', () => {
  it('rejects a querystringParser that is not a function and accepts one that is', () => {
    expect(() => new BunAdapter({ querystringParser: 'qs' as never })).toThrow(
      'Invalid querystringParser: qs (expected a function)',
    );
    expect(() => new BunAdapter({ querystringParser: () => ({}) })).not.toThrow();
  });

  it("keeps prototype-named keys with the 'extended' query parser, as Express' qs does", async () => {
    const a = new BunAdapter();
    a.set('query parser', 'extended');
    expect(a.set('query parser')).toBe('extended');
    a.router.get('/q', (req: any, res: BunResponse) => res.json(req.query));
    const body = await (await call(a, '/q?hasOwnProperty=1&a[b]=2')).json();
    expect(body).toEqual({ hasOwnProperty: '1', a: { b: '2' } });
  });

  it('warns for an unknown setting but not for x-powered-by', () => {
    const { warn } = quiet();
    const a = new BunAdapter();
    a.set('x-powered-by', false);
    expect(warn).not.toHaveBeenCalled();
    a.set('foo', 1);
    expect(warn).toHaveBeenCalledWith(
      "app.set('foo') has no effect on BunAdapter; use the BunAdapter options.",
    );
    expect(a.set('foo')).toBe(1);
    warn.mockRestore();
  });

  it('reports route matching options, with maxParamLength only when set', () => {
    expect(new BunAdapter().getRouteMatchingOptions()).toStrictEqual({
      caseSensitive: false,
      ignoreTrailingSlash: true,
    });
    expect(new BunAdapter({ maxParamLength: 10 }).getRouteMatchingOptions()).toStrictEqual({
      caseSensitive: false,
      ignoreTrailingSlash: true,
      maxParamLength: 10,
    });
  });

  it('is route-order sensitive and of type bun', () => {
    const a = new BunAdapter();
    expect(a.isRouteOrderSensitive()).toBe(true);
    expect(a.getType()).toBe('bun');
  });

  it('registers the body parsers once', () => {
    const count = (a: BunAdapter) => (a.router as any).layers.length;
    const a = new BunAdapter();
    const base = count(a);
    a.registerParserMiddleware();
    const once = count(a);
    a.registerParserMiddleware();
    expect(once).toBeGreaterThan(base);
    expect(count(a)).toBe(once);
  });

  it('refuses useStaticAssets without a root path', () => {
    const a = new BunAdapter();
    expect(() => a.useStaticAssets({} as never)).toThrow('root path must be a string');
    expect(a.useStaticAssets('/tmp')).toBe(a);
  });
});

describe('initHttpServer and lifecycle', () => {
  it('accepts no options at all', () => {
    expect(() => new BunAdapter().initHttpServer(undefined as never)).not.toThrow();
  });

  it('answers 503 once closing only when return503OnClosing is on', async () => {
    const on = new BunAdapter();
    on.initHttpServer({ return503OnClosing: true });
    on.router.get('/x', (_req: any, res: BunResponse) => res.send('hi'));
    expect((await call(on, '/x')).status).toBe(200);
    on.beforeClose();
    const closing = await call(on, '/x');
    expect(closing.status).toBe(503);
    expect(closing.headers.get('connection')).toBe('close');

    const off = new BunAdapter();
    off.initHttpServer({});
    off.router.get('/x', (_req: any, res: BunResponse) => res.send('hi'));
    off.beforeClose();
    expect((await call(off, '/x')).status).toBe(200);
  });

  it('close() marks the adapter as shutting down and works before init', async () => {
    const a = new BunAdapter();
    a.initHttpServer({ return503OnClosing: true });
    a.router.get('/x', (_req: any, res: BunResponse) => res.send('hi'));
    await a.close();
    expect((await call(a, '/x')).status).toBe(503);
    await expect(new BunAdapter().close()).resolves.toBeUndefined();
  });

  it('binds the hostname given to listen(), and every interface without one', async () => {
    const listen = async (...args: [string] | []) => {
      const a = new BunAdapter();
      a.initHttpServer({});
      await new Promise<void>((resolve) => (a.listen as any)(0, ...args, () => resolve()));
      const address = (a.getHttpServer() as any).address().address;
      await a.close();
      return address;
    };
    expect(await listen('127.0.0.1')).toBe('127.0.0.1');
    expect(await listen()).toBe('0.0.0.0');
  });

  it("warns once with the full guidance when a ws adapter listens for 'upgrade'", () => {
    const { warn } = quiet();
    const a = new BunAdapter();
    a.initHttpServer({});
    const server = a.getHttpServer();
    server.on('request', () => {});
    expect(warn).not.toHaveBeenCalled();
    server.on('upgrade', () => {});
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toBe(
      "A WebSocket adapter is listening for Node's 'upgrade' event, which BunAdapter never emits, " +
        'so its gateways will not accept connections. Use BunWsAdapter from @softtor/bunnest-ws instead of ' +
        '@nestjs/platform-ws, and BunIoAdapter from @softtor/bunnest-socket.io instead of the IoAdapter of ' +
        '@nestjs/platform-socket.io: https://joao-oliveira-softtor.github.io/bunnest/docs/websockets/',
    );
    server.on('upgrade', () => {});
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('httpsOptions needs both key and cert', () => {
  const init = (tls: unknown) => () =>
    new BunAdapter({ serve: { tls } as never }).initHttpServer({});
  const msg = 'httpsOptions needs both key and cert: Bun does not support pfx.';

  it('throws for an empty list, a null entry, a key alone and a cert alone', () => {
    expect(init([])).toThrow(msg);
    expect(init([undefined])).toThrow(msg);
    expect(init([null])).toThrow(msg);
    expect(init({ key: 'k' })).toThrow(msg);
    expect(init({ cert: 'c' })).toThrow(msg);
    expect(init({ keyFile: 'k' })).toThrow(msg);
    expect(init({ certFile: 'c' })).toThrow(msg);
  });

  it('accepts inline or file key and cert', () => {
    expect(init({ key: 'k', cert: 'c' })).not.toThrow();
    expect(init({ keyFile: 'k', certFile: 'c' })).not.toThrow();
    expect(init([{ key: 'k', cert: 'c' }])).not.toThrow();
  });
});

describe('request hook', () => {
  const hooked = (hook: (req: any, res: any, next: (e?: unknown) => void) => unknown) =>
    boot(OkModule, (a) => a.setOnRequestHook(hook as never));

  it('lets a sync hook that calls next() through without logging anything', async () => {
    const { error } = quiet();
    const t = await hooked((_req, _res, next) => void next());
    expect((await t.fetch('/ok')).status).toBe(200);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('lets an async hook through', async () => {
    const t = await hooked(async (_req, _res, next) => next());
    expect(await (await t.fetch('/ok')).text()).toBe('fine');
  });

  it('logs a second completion instead of advancing again', async () => {
    const { error } = quiet();
    const late = new Error('late');
    const t = await hooked((_req, _res, next) => {
      next();
      next(late);
    });
    expect((await t.fetch('/ok')).status).toBe(200);
    expect(error).toHaveBeenCalledWith(late);
    error.mockRestore();
  });

  it('fails the request with the rejection of an async hook', async () => {
    const t = await hooked(() => Promise.reject(new HttpException('teapot', 418)));
    expect((await t.fetch('/ok')).status).toBe(418);
  });

  it('answers 500 for a hook that rejects or throws with nothing', async () => {
    const rejecting = await hooked(() => Promise.reject(undefined));
    expect((await rejecting.fetch('/ok')).status).toBe(500);
    const throwing = await hooked(() => {
      throw undefined;
    });
    expect((await throwing.fetch('/ok')).status).toBe(500);
  });

  it('does not fail a response when the response hook is removed before it finishes', async () => {
    const { error } = quiet();
    let ran = 0;
    const t = await boot(OkModule, (a) => {
      a.setOnResponseHook(() => void ran++);
      a.setOnRequestHook(((_req: unknown, _res: unknown, next: () => void) => {
        a.setOnResponseHook(undefined as never);
        next();
      }) as never);
    });
    expect((await t.fetch('/ok')).status).toBe(200);
    await Bun.sleep(50);
    expect(ran).toBe(0);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe('reply', () => {
  const replying = (fn: (a: BunAdapter, res: BunResponse) => void) => {
    const a = new BunAdapter();
    a.router.get('/r', (_req: any, res: BunResponse) => fn(a, res));
    return a;
  };

  it('hides the properties of an Error body, from status 400 up', async () => {
    const a = replying((ad, res) =>
      ad.reply(res, Object.assign(new Error('x'), { secret: 1 }), 400),
    );
    const r = await call(a, '/r');
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ statusCode: 400, message: 'Bad Request' });
  });

  it('sends a plain Uint8Array as bytes', async () => {
    const a = replying((ad, res) => ad.reply(res, new Uint8Array([104, 105])));
    expect(await (await call(a, '/r')).text()).toBe('hi');
  });

  describe('a JSON body under a non-JSON Content-Type', () => {
    const run = async (body: unknown, status?: number) => {
      const { warn } = quiet();
      const a = replying((ad, res) => {
        res.setHeader('Content-Type', 'text/plain');
        ad.reply(res, body, status);
      });
      const r = await call(a, '/r');
      const warned = warn.mock.calls.length;
      warn.mockRestore();
      return { warned, type: r.headers.get('content-type') };
    };

    it('warns and switches to JSON for an error status argument', async () => {
      expect(await run({ message: 'x' }, 400)).toEqual({
        warned: 1,
        type: 'application/json',
      });
    });

    it('warns for a body carrying statusCode 400 exactly', async () => {
      expect((await run({ statusCode: 400 })).warned).toBe(1);
    });

    it('stays quiet for an object with a success status, or none', async () => {
      expect((await run({ a: 1 }, 200)).warned).toBe(0);
      expect((await run({ a: 1 })).warned).toBe(0);
    });

    it('stays quiet for a string body with an error status', async () => {
      expect(await run('nope', 500)).toEqual({ warned: 0, type: 'text/plain' });
    });
  });
});

describe('mapException', () => {
  const a = new BunAdapter();
  const http = (status: number, expose: boolean) =>
    Object.assign(new Error('boom'), { expose, status, statusCode: status });

  it('turns a 4xx http-errors error into an HttpException', () => {
    const mapped = a.mapException(http(499, true)) as HttpException;
    expect(mapped).toBeInstanceOf(HttpException);
    expect(mapped.getStatus()).toBe(499);
    expect(mapped.message).toBe('boom');
  });

  it('leaves a 500 error untouched', () => {
    const e = http(500, false);
    expect(a.mapException(e)).toBe(e);
  });
});

describe('createMiddlewareFactory', () => {
  const setup = (strict = false) => {
    const a = new BunAdapter();
    if (strict) a.set('strict routing', true);
    const hits: string[] = [];
    const add = (method: RequestMethod, path: string, name = path, pass = false) =>
      a.createMiddlewareFactory(method)(path, (_req: any, res: BunResponse, next: () => void) => {
        hits.push(name);
        if (pass) next();
        else res.send('hit');
      });
    return { a, hits, add };
  };

  it("registers a '$' path as an exact route for ALL, ignoring deeper paths", async () => {
    const { a, hits, add } = setup();
    add(RequestMethod.ALL, '/api$');
    await call(a, '/api');
    expect(hits).toEqual(['/api$']);
    await call(a, '/api/x');
    expect(hits).toEqual(['/api$']);
  });

  it("keeps the method of a '$' path", async () => {
    const { a, hits, add } = setup();
    add(RequestMethod.GET, '/api$');
    await call(a, '/api', { method: 'POST' });
    expect(hits).toEqual([]);
    await call(a, '/api');
    expect(hits).toEqual(['/api$']);
  });

  it('under strict routing, a path ending in / also serves without it', async () => {
    const { a, hits, add } = setup(true);
    add(RequestMethod.GET, '/api/');
    await call(a, '/api');
    await call(a, '/api/');
    expect(hits).toEqual(['/api/', '/api/']);
  });

  it('under strict routing, a path without a trailing / registers once only', async () => {
    const { a, hits, add } = setup(true);
    add(RequestMethod.GET, '/api');
    await call(a, '/ap');
    expect(hits).toEqual([]);
    await call(a, '/api');
    expect(hits).toEqual(['/api']);
  });

  it('under strict routing, the root path registers once only', async () => {
    const { a, hits, add } = setup(true);
    add(RequestMethod.GET, '/', 'first', true);
    await call(a, '/');
    expect(hits).toEqual(['first']);
  });
});

describe('setNotFoundHandler', () => {
  it('leaves requests under a registered prefix to that prefix, and takes the rest', async () => {
    const a = new BunAdapter();
    a.setNotFoundHandler((_req: unknown, _res: unknown, next: () => void) => next(), '/api');
    a.setNotFoundHandler((_req: unknown, res: BunResponse) => res.send('global'));
    const text = async (path: string) => {
      const r = await call(a, path);
      return r.status === 404 && (await r.text()) !== 'global' ? 'other' : r.text();
    };
    expect(await text('/other')).toBe('global');
    expect(await text('/apix')).toBe('global');
    expect(await text('/api')).not.toBe('global');
    expect(await text('/api/x')).not.toBe('global');
  });
});

describe('StreamableFile replies', () => {
  @Controller()
  class StreamController {
    @Get('objects-ok')
    objectsOk() {
      return new StreamableFile(Readable.from(['he', new Uint8Array([108, 108, 111])]));
    }
    @Get('handler-throws')
    handlerThrows() {
      const source = new Readable({ read() {} });
      setTimeout(() => source.destroy(new Error('early')), 20);
      const file = new StreamableFile(source, { type: 'text/plain' });
      file.setErrorHandler(() => {
        throw new Error('handler failed');
      });
      return file;
    }
    @Get('plain')
    plain() {
      return new StreamableFile(Buffer.from('abc'));
    }
    @Get('bad-chunk')
    badChunk() {
      return new StreamableFile(Readable.from([{ a: 1 }]));
    }
    @Get('early-error')
    earlyError() {
      const source = new Readable({
        read() {
          this.destroy(new Error('early'));
        },
      });
      return new StreamableFile(source, { type: 'image/' });
    }
    @Get('endless')
    endless() {
      const source = new Readable({ read() {} });
      source.push('x');
      sourceClosed = new Promise((resolve) => source.once('close', () => resolve('closed')));
      return new StreamableFile(source);
    }
  }
  let sourceClosed: Promise<string>;
  @Module({ controllers: [StreamController] })
  class StreamModule {}

  it('sends the string and byte chunks of an object-mode source', async () => {
    const t = await boot(StreamModule, () => {});
    expect(await (await t.fetch('/objects-ok')).text()).toBe('hello');
  });

  it('destroys the response when the error handler itself throws', async () => {
    const t = await boot(StreamModule, () => {});
    const outcome = await Promise.race([
      t
        .fetch('/handler-throws')
        .then((r) => r.text())
        .then(
          () => 'done',
          () => 'done',
        ),
      Bun.sleep(1500).then(() => 'hung'),
    ]);
    expect(outcome).toBe('done');
  });

  it('turns an object chunk of an object-mode source into a 400 answer', async () => {
    const t = await boot(StreamModule, () => {});
    const r = await t.fetch('/bad-chunk');
    expect(r.status).toBe(400);
    expect(await r.text()).toBe('Bad Request');
  });

  it('answers a stream that fails before sending anything even with a malformed type', async () => {
    const t = await boot(StreamModule, () => {});
    const r = await t.fetch('/early-error');
    expect(r.status).toBe(400);
    expect(r.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await r.text()).toBe('Bad Request');
  });

  it('closes the source of a stream whose client leaves before the end', async () => {
    const t = await boot(StreamModule, () => {});
    const controller = new AbortController();
    const r = await t.fetch('/endless', { signal: controller.signal });
    const reader = r.body!.getReader();
    await reader.read();
    controller.abort();
    const outcome = await Promise.race([sourceClosed, Bun.sleep(2000).then(() => 'still open')]);
    expect(outcome).toBe('closed');
  });

  it('declares the length of a file in the answer it hands back', async () => {
    const t = await boot(StreamModule, () => {});
    const r = await t.adapter.fetch(new Request(`${t.url}/plain`));
    expect(r.headers.get('content-length')).toBe('3');
  });

  it('sets no Content-Disposition when the file has none, and the default type', async () => {
    const t = await boot(StreamModule, () => {});
    const r = await t.fetch('/plain');
    expect(r.headers.get('content-disposition')).toBeNull();
    expect(r.headers.get('content-type')).toBe('application/octet-stream');
    expect(r.headers.get('content-length')).toBe('3');
  });
});
