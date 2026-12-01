import { describe, expect, it } from 'bun:test';
import * as http from 'node:http';
import { Controller, Get, Module } from '@nestjs/common';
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
