import { describe, expect, it } from 'bun:test';
import * as http from 'node:http';
import { Controller, Get, Injectable, Module, type OnModuleDestroy } from '@nestjs/common';
import { bootstrap } from './helpers.js';

/** Resolved by the slow handler when it is entered; re-armed by each test. */
let started: Promise<void>;
let markStarted: () => void;
const arm = () => {
  started = new Promise<void>((r) => (markStarted = r));
};

@Controller()
class SlowController {
  @Get()
  root() {
    return { ok: true };
  }
  @Get('slow')
  async slow() {
    markStarted();
    await Bun.sleep(300);
    return { slow: true };
  }
}
@Module({ controllers: [SlowController] })
class SlowModule {}

/** Settles to the response status, or to the error, so the promise is never left unhandled. */
const settle = (p: Promise<Response>) =>
  p.then(
    async (r) => ({ status: r.status, body: await r.text() }),
    (err: Error) => err,
  );

describe('graceful shutdown', () => {
  it('lets in-flight requests finish before closing', async () => {
    const t = await bootstrap(SlowModule);
    arm();
    const inFlight = settle(t.fetch('/slow'));
    await started;
    const t0 = Date.now();
    await t.close();

    expect(await inFlight).toEqual({ status: 200, body: '{"slow":true}' });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(200);
    await expect(fetch(t.url + '/')).rejects.toThrow();
  });

  it('stops waiting after shutdownTimeout', async () => {
    const t = await bootstrap(SlowModule, { adapter: { serve: { shutdownTimeout: 50 } } });
    arm();
    const inFlight = settle(t.fetch('/slow'));
    await started;
    const t0 = Date.now();
    await t.close();

    expect(Date.now() - t0).toBeLessThan(250);
    expect(await inFlight).toBeInstanceOf(Error);
  });

  it('return503OnClosing answers 503 to new requests while draining', async () => {
    const t = await bootstrap(SlowModule, { app: { return503OnClosing: true } });
    arm();
    const inFlight = settle(t.fetch('/slow'));
    await started;
    const closed = t.close();
    const during = await settle(fetch(t.url + '/'));
    await closed;

    expect(during).toMatchObject({ status: 503 });
    expect(await inFlight).toMatchObject({ status: 200 });
  });

  it('return503OnClosing answers 503 to NEW queued requests on existing connections', async () => {
    const t = await bootstrap(SlowModule, { app: { return503OnClosing: true } });
    arm();
    const { port } = new URL(t.url);
    // One socket, so request B is queued behind request A on the same keep-alive connection.
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

    const req1 = http.get(`http://127.0.0.1:${port}/slow`, { agent });
    req1.on('error', () => {});
    await started;

    const closePromise = t.close();
    await Bun.sleep(0);

    const status = await new Promise<number>((resolve, reject) => {
      http
        .get(`http://127.0.0.1:${port}/slow`, { agent }, (res) => resolve(res.statusCode ?? 0))
        .on('error', reject);
    });
    expect(status).toBe(503);

    await closePromise;
    agent.destroy();
  });
});

// Ported from nestjs/nest v12.6.3 integration/graceful-shutdown/e2e/node.spec.ts (MIT).
let hookEntered: Promise<void>;
let enterHook: () => void;
let hookReleased: Promise<void>;
let releaseHook: () => void;

@Injectable()
class SlowShutdownHook implements OnModuleDestroy {
  onModuleDestroy() {
    enterHook();
    return hookReleased;
  }
}
@Module({ controllers: [SlowController], providers: [SlowShutdownHook] })
class SlowHookModule {}

const requestSlow = (port: number, agent: http.Agent | false = false) =>
  new Promise<http.IncomingMessage>((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/slow', agent }, (res) => {
        res.resume();
        res.on('end', () => resolve(res));
      })
      .on('error', reject);
  });

describe('graceful shutdown while the shutdown hooks run', () => {
  const portOf = (url: string) => Number(new URL(url).port);

  it('answers 503 with Connection: close before Nest middleware runs', async () => {
    hookEntered = new Promise((r) => (enterHook = r));
    hookReleased = new Promise((r) => (releaseHook = r));
    let hits = 0;
    const t = await bootstrap(SlowHookModule, {
      app: { return503OnClosing: true },
      configure: (app) => {
        app.use((_req: unknown, _res: unknown, next: () => void) => {
          hits += 1;
          next();
        });
      },
    });
    const port = portOf(t.url);
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      arm();
      expect((await requestSlow(port, agent)).statusCode).toBe(200);
      expect(hits).toBe(1);

      const closed = t.close();
      await hookEntered;
      const res = await requestSlow(port, agent);
      expect(res.statusCode).toBe(503);
      expect(res.headers.connection).toBe('close');
      expect(hits).toBe(1);

      releaseHook();
      await closed;
    } finally {
      releaseHook();
      agent.destroy();
    }
  });

  it('keeps serving while the hooks run when return503OnClosing is not set', async () => {
    hookEntered = new Promise((r) => (enterHook = r));
    hookReleased = new Promise((r) => (releaseHook = r));
    const t = await bootstrap(SlowHookModule);
    try {
      arm();
      const closed = t.close();
      await hookEntered;
      expect((await requestSlow(portOf(t.url))).statusCode).toBe(200);
      releaseHook();
      await closed;
    } finally {
      releaseHook();
    }
  });
});
