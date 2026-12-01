// Ported from the NestJS v12.6.3 integration suite (observable response lifecycle, express e2e spec, MIT).
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { INestApplication } from '@nestjs/common';
import {
  AppModule,
  readEvents,
  readTicks,
  resetState,
} from './official/observable-response.module.js';
import {
  createApp,
  pollUntil,
  requestAndAbort,
  send,
  sleep,
  startRequest,
} from './official/support.js';

describe('Observable response lifecycle (Express Application)', () => {
  let app: INestApplication;
  let baseUrl: string;

  const getJson = async (path: string) => JSON.parse((await send(baseUrl, path)).text);

  beforeEach(async () => {
    app = await createApp(AppModule);
    baseUrl = await app.getUrl();
    resetState();
  });

  afterEach(async () => {
    await app.close();
  });

  it('stops the producer Observable once the client disconnects', async () => {
    await requestAndAbort(baseUrl, '/observable', 100);

    // The server sees the disconnect only once the socket close reaches it,
    // and the producer may tick once more in between
    await expect(pollUntil(() => readEvents().includes('producer-stopped'))).resolves.toBe(true);
    const ticksAtStop = readTicks();
    expect(ticksAtStop).toBeGreaterThan(0);

    await sleep(200);
    expect(readTicks()).toBe(ticksAtStop);
  });

  it('still replies normally when the Observable completes', async () => {
    await expect(getJson('/final')).resolves.toEqual({ ok: true });
  });

  it('stops an intercepted producer Observable once the client disconnects', async () => {
    await requestAndAbort(baseUrl, '/observable-intercepted', 100);

    // The server sees the disconnect only once the socket close reaches it,
    // and the producer may tick once more in between
    await expect(pollUntil(() => readEvents().includes('producer-stopped'))).resolves.toBe(true);
    const ticksAtStop = readTicks();
    expect(ticksAtStop).toBeGreaterThan(0);

    await sleep(200);
    expect(readTicks()).toBe(ticksAtStop);
  });

  it('still replies normally when an intercepted Observable completes', async () => {
    await expect(getJson('/final-intercepted')).resolves.toEqual({
      value: 3,
    });
  });

  it('lets interceptors finish after a disconnect when the handler returns no Observable', async () => {
    const abort = startRequest(baseUrl, '/slow-intercepted');
    await pollUntil(() => readEvents().includes('handler-start'));
    abort();

    await pollUntil(
      () => readEvents().includes('handler-done') && readEvents().includes('finalize'),
    );
    expect(readEvents()).toEqual(['handler-start', 'handler-done', 'commit', 'finalize']);
  });

  it('routes a late error to the exception filters after a disconnect when the handler returns no Observable', async () => {
    const abort = startRequest(baseUrl, '/slow-intercepted-error');
    await pollUntil(() => readEvents().includes('handler-start'));
    abort();

    await pollUntil(() => readEvents().includes('filter:late failure'));
    expect(readEvents()).toEqual(['handler-start', 'filter:late failure']);
  });
});
