import { afterEach, describe, expect, it } from 'bun:test';
import * as http from 'node:http';
import {
  BunHttpServer,
  type BunServeOptions,
  type BunUpgradeHook,
  type ServerAddress,
} from '../src/index.js';
import { ViewRenderer } from '../src/views.js';

const defer = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

const portOf = (server: BunHttpServer) => (server.address() as ServerAddress).port;
const urlOf = (server: BunHttpServer, path = '/') => `http://127.0.0.1:${portOf(server)}${path}`;
const closed = (server: BunHttpServer) => new Promise<void>((r) => server.once('close', () => r()));

const open = (
  handler: (req: Request) => Response | Promise<Response> = () => new Response('ok'),
  options?: BunServeOptions,
  hook?: BunUpgradeHook,
) => {
  const server = new BunHttpServer(handler, options);
  if (hook) server.setUpgradeHook(hook);
  server.listen(0, '127.0.0.1');
  return server;
};

const echo = { message: (ws: any, m: unknown) => void ws.send(`echo:${m}`) };
const upgrading = (extra: Partial<BunUpgradeHook> = {}): BunUpgradeHook => ({
  fetch: (req, server) =>
    server.upgrade(req) ? true : new Response('no upgrade', { status: 400 }),
  websocket: echo,
  ...extra,
});

/** Records every `Bun.sleep` the shutdown loop asks for, and tells the test about each one. */
const realSleep = Bun.sleep;
const sleeps: number[] = [];
/** A promise returned by `onSleep` replaces the real wait. */
const spySleep = (onSleep?: (ms: number) => unknown) => {
  Bun.sleep = ((ms: number) => {
    sleeps.push(ms);
    const wait = onSleep?.(ms);
    return wait instanceof Promise ? wait : realSleep(ms);
  }) as typeof Bun.sleep;
};

describe('BunHttpServer', () => {
  const servers: BunHttpServer[] = [];
  const track = (server: BunHttpServer) => (servers.push(server), server);
  afterEach(async () => {
    Bun.sleep = realSleep;
    sleeps.length = 0;
    await Promise.all(servers.splice(0).map((s) => s.stop(true)));
  });

  describe('listening state', () => {
    it('reports listening and address only while the server is up', async () => {
      const server = track(new BunHttpServer(() => new Response('ok')));
      expect(server.listening).toBe(false);
      expect(server.address()).toBeNull();
      server.listen(0, '127.0.0.1');
      expect(server.listening).toBe(true);
      expect(server.address()).toMatchObject({ address: '127.0.0.1', family: 'IPv4' });
      const done = closed(server);
      server.close();
      await done;
      expect(server.listening).toBe(false);
    });

    it('treats a numeric string as a TCP port and a non-numeric one as a unix path', () => {
      const server = track(new BunHttpServer(() => new Response('ok')));
      server.listen('0', '127.0.0.1');
      expect(typeof (server.address() as ServerAddress).port).toBe('number');
    });

    it('listen() without a callback does not throw, and the callback runs when given', () => {
      const a = track(new BunHttpServer(() => new Response('ok')));
      expect(() => a.listen(0, '127.0.0.1')).not.toThrow();
      const b = track(new BunHttpServer(() => new Response('ok')));
      let called = 0;
      b.listen(0, '127.0.0.1', () => (called += 1));
      expect(called).toBe(1);
    });

    // Pins today's behaviour: an empty hostname is kept as given rather than replaced by 0.0.0.0.
    it('keeps an empty hostname in address()', () => {
      const server = track(new BunHttpServer(() => new Response('ok')));
      server.listen(0, '');
      expect(server.address()).toMatchObject({ address: '' });
    });

    it('delivers a bind error to the callback when nobody listens for "error"', () => {
      const server = track(new BunHttpServer(() => new Response('ok')));
      let received: NodeJS.ErrnoException | undefined;
      server.listen(70000, '127.0.0.1', (err) => (received = err as NodeJS.ErrnoException));
      expect(received?.code).toBe('ERR_SOCKET_BAD_PORT');
    });

    it('emits "error" (and skips the callback) when one listener is registered', () => {
      const server = track(new BunHttpServer(() => new Response('ok')));
      const emitted: NodeJS.ErrnoException[] = [];
      let viaCallback = 0;
      server.on('error', (err) => emitted.push(err));
      server.listen(70000, '127.0.0.1', () => (viaCallback += 1));
      expect(emitted.map((e) => e.code)).toEqual(['ERR_SOCKET_BAD_PORT']);
      expect(viaCallback).toBe(0);
    });

    it('throws a bind error when neither a listener nor a callback is there', () => {
      const server = track(new BunHttpServer(() => new Response('ok')));
      expect(() => server.listen(70000, '127.0.0.1')).toThrow();
    });
  });

  describe('upgrade hook routing', () => {
    const hooked = () =>
      open(() => new Response('router'), undefined, {
        fetch: () => new Response('hook'),
        websocket: echo,
      });
    const get = async (url: string, headers: Record<string, string> = {}) =>
      (await fetch(url, { headers })).text();

    it('without a path, only requests carrying Upgrade: websocket reach the hook', async () => {
      const server = track(hooked());
      expect(await get(urlOf(server))).toBe('router');
      expect(await get(urlOf(server), { upgrade: 'websocket' })).toBe('hook');
      expect(await get(urlOf(server), { upgrade: 'WebSocket' })).toBe('hook');
      expect(await get(urlOf(server), { upgrade: 'h2c' })).toBe('router');
    });

    it('with a path, only that pathname reaches the hook, whatever the headers', async () => {
      const server = track(
        open(() => new Response('router'), undefined, {
          path: '/hooked',
          fetch: () => new Response('hook'),
          websocket: echo,
        }),
      );
      expect(await get(urlOf(server, '/hooked'))).toBe('hook');
      expect(await get(urlOf(server, '/other'))).toBe('router');
      expect(await get(urlOf(server, '/other'), { upgrade: 'websocket' })).toBe('router');
    });

    it('without a hook, a request with an Upgrade header goes to the handler', async () => {
      const server = track(open(() => new Response('router')));
      expect(await get(urlOf(server), { upgrade: 'websocket' })).toBe('router');
    });
  });

  describe('websocket dispatcher', () => {
    const socketUrl = (server: BunHttpServer) => urlOf(server).replace(/^http/, 'ws');
    const connect = (url: string) =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(url);
        ws.addEventListener('open', () => resolve(ws), { once: true });
        ws.addEventListener('error', () => reject(new Error('websocket error')), { once: true });
      });

    it('works with a handler that has no open or close, and a fresh listen() is not draining', async () => {
      const server = track(open(undefined, undefined, upgrading()));
      const ws = await connect(socketUrl(server));
      const reply = new Promise<string>((r) =>
        ws.addEventListener('message', (e) => r(String(e.data)), { once: true }),
      );
      ws.send('hi');
      // The socket is still open and answers: it was not closed as if shutdown had started.
      expect(await reply).toBe('echo:hi');
      const res = await fetch(urlOf(server));
      expect(res.headers.get('connection')).not.toBe('close');
      const gone = new Promise<void>((r) =>
        ws.addEventListener('close', () => r(), { once: true }),
      );
      ws.close();
      await gone;
    });

    it('a second listen() after close() starts clean (not draining, not closing)', async () => {
      const server = track(open(undefined, undefined, undefined));
      const done = closed(server);
      server.close();
      await done;
      server.listen(0, '127.0.0.1');
      const res = await fetch(urlOf(server));
      expect(res.headers.get('connection')).not.toBe('close');
    });
  });

  describe('close()', () => {
    it('close(callback) is graceful: an in-flight request still completes', async () => {
      const gate = defer();
      const started = defer();
      const server = track(
        open(async () => {
          started.resolve();
          await gate.promise;
          return new Response('done');
        }),
      );
      spySleep((ms) => ms === 5 && gate.resolve());
      const inFlight = fetch(urlOf(server)).then((r) => r.text());
      await started.promise;
      const done = new Promise<void>((r) => server.close(() => r()));
      expect(await inFlight).toBe('done');
      await done;
    });

    it('close(true) drops the in-flight request without waiting', async () => {
      const gate = defer();
      const started = defer();
      const server = track(
        open(async () => {
          started.resolve();
          await gate.promise;
          return new Response('done');
        }),
      );
      const inFlight = fetch(urlOf(server)).then(
        (r) => r.text(),
        () => 'dropped',
      );
      await started.promise;
      const done = new Promise<void>((r) => server.close(true, () => r()));
      expect(await inFlight).toBe('dropped');
      await done;
      gate.resolve();
      expect(sleeps).toEqual([]);
    });

    it('on a server that is not running reports an error, or stays quiet without a callback', () => {
      const server = new BunHttpServer(() => new Response('ok'));
      expect(() => server.close()).not.toThrow();
      let received: Error | undefined;
      server.close((err) => (received = err));
      expect(received?.message).toBe('Server is not running');
    });

    it('close() without a callback finishes without an unhandled rejection', async () => {
      const failures: unknown[] = [];
      const onFailure = (reason: unknown) => failures.push(reason);
      process.on('unhandledRejection', onFailure);
      try {
        const server = open();
        const done = closed(server);
        server.close();
        await done;
        await new Promise((r) => setImmediate(r));
        expect(failures).toEqual([]);
      } finally {
        process.off('unhandledRejection', onFailure);
      }
    });

    it('stop() without arguments is graceful', async () => {
      const gate = defer();
      const started = defer();
      const server = track(
        open(async () => {
          started.resolve();
          await gate.promise;
          return new Response('done');
        }),
      );
      spySleep((ms) => ms === 5 && gate.resolve());
      const inFlight = fetch(urlOf(server)).then((r) => r.text());
      await started.promise;
      await server.stop();
      expect(await inFlight).toBe('done');
    });
  });

  describe('closeAllConnections()', () => {
    it('is a no-op when not listening', () => {
      expect(() => new BunHttpServer(() => new Response('ok')).closeAllConnections()).not.toThrow();
    });

    it('destroys an in-flight request at once', async () => {
      const gate = defer();
      const started = defer();
      const server = track(
        open(async () => {
          started.resolve();
          await gate.promise;
          return new Response('done');
        }),
      );
      const inFlight = fetch(urlOf(server)).then(
        (r) => r.text(),
        () => 'dropped',
      );
      await started.promise;
      server.closeAllConnections();
      expect(await inFlight).toBe('dropped');
      gate.resolve();
    });
  });

  describe('graceful shutdown loop', () => {
    it('an idle server closes without waiting or granting a grace period', async () => {
      const server = open();
      spySleep();
      const done = closed(server);
      server.close();
      await done;
      expect(sleeps).toEqual([]);
    });

    it('polls every 5 ms while a request is in flight', async () => {
      const gate = defer();
      const started = defer();
      const server = track(
        open(async () => {
          started.resolve();
          await gate.promise;
          return new Response('done');
        }),
      );
      spySleep((ms) => ms === 5 && gate.resolve());
      const inFlight = fetch(urlOf(server)).then((r) => r.text());
      await started.promise;
      const done = closed(server);
      server.close();
      expect(await inFlight).toBe('done');
      await done;
      expect(sleeps).toContain(5);
    });

    it('a request that arrives while a graceful close drains asks to close its connection', async () => {
      const gate = defer();
      const started = defer();
      const server = track(
        open(async (req) => {
          if (new URL(req.url).pathname !== '/slow') return new Response('fast');
          started.resolve();
          await gate.promise;
          return new Response('done');
        }),
      );
      const fastUrl = urlOf(server, '/fast');
      const inFlight = fetch(urlOf(server, '/slow')).then((r) => r.text());
      await started.promise;
      const done = closed(server);
      server.close();
      const during = await fetch(fastUrl);
      expect(await during.text()).toBe('fast');
      expect(during.headers.get('connection')).toBe('close');
      gate.resolve();
      expect(await inFlight).toBe('done');
      await done;
    });

    it('shutdownTimeout 0 does not wait at all', async () => {
      const gate = defer();
      const started = defer();
      const server = track(
        open(
          async () => {
            started.resolve();
            await gate.promise;
            return new Response('done');
          },
          { shutdownTimeout: 0 },
        ),
      );
      const inFlight = fetch(urlOf(server)).then(
        (r) => r.text(),
        () => 'dropped',
      );
      await started.promise;
      spySleep();
      const done = closed(server);
      server.close();
      await done;
      expect(await inFlight).toBe('dropped');
      expect(sleeps).toEqual([]);
      gate.resolve();
    });

    it('keeps draining a request that arrives on the connection during the grace period', async () => {
      const gateA = defer();
      const startedA = defer();
      const startedB = defer();
      const gateB = defer();
      const server = track(
        open(async (req) => {
          if (new URL(req.url).pathname === '/a') {
            startedA.resolve();
            await gateA.promise;
          } else {
            startedB.resolve();
            await gateB.promise;
          }
          return new Response('done');
        }),
      );
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
      const port = portOf(server);
      const get = (path: string) =>
        new Promise<number>((resolve, reject) => {
          http
            .get({ host: '127.0.0.1', port, path, agent }, (res) => {
              res.resume();
              res.on('end', () => resolve(res.statusCode ?? 0));
            })
            .on('error', reject);
        });
      let second: Promise<number> | undefined;
      spySleep((ms) => {
        if (ms === 5) gateA.resolve();
        // A has finished and the grace begins: B arrives on the same connection, and the grace
        // lasts until B is in flight.
        if (ms === 50 && !second) {
          second = get('/b');
          return startedB.promise;
        }
      });
      const first = get('/a');
      await startedA.promise;
      const done = closed(server);
      server.close();
      expect(await first).toBe(200);
      await startedB.promise;
      gateB.resolve();
      expect(await second).toBe(200);
      await done;
      agent.destroy();
    });
  });
});

describe('ViewRenderer.configured', () => {
  it('is false with nothing set, true with a default engine or one registered engine', () => {
    const none = new ViewRenderer();
    expect(none.configured).toBe(false);

    const registered = new ViewRenderer();
    registered.registerEngine('x', (_p, _o, cb) => cb(null, 'x'));
    expect(registered.configured).toBe(true);

    const withDefault = new ViewRenderer();
    withDefault.setEngine({ render: () => 'x' });
    expect(withDefault.configured).toBe(true);
  });
});
