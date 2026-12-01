// Ported from the NestJS v12.6.3 integration suite (sse, express e2e spec, MIT).
// The official `./utils.js` was not downloaded: its helpers are rebuilt here from how the spec uses them.
// The `eventsource` package is not installed, so TestEventSource below replaces it with a fetch reader.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { AppModule } from './official/sse.module.js';
import { createApp, send, sleep } from './official/support.js';

// Union of the stats routes' fields; the controller returns only some of them per route.
interface Stats {
  abortsObserved: number;
  closeEventsObserved: number;
  requestsStarted: number;
  resourcesAllocated: number;
  resourcesCleaned: number;
  runningStreams: number;
  subscriptionsStarted: number;
  teardownsObserved: number;
}

/** Stands in for the `eventsource` package: streams `url` with fetch and emits 'message' events until close(). */
class TestEventSource {
  private readonly controller = new AbortController();
  private readonly listeners: Array<(event: { data: string }) => void> = [];

  constructor(url: string) {
    void this.run(url);
  }

  addEventListener(_type: 'message', listener: (event: { data: string }) => void) {
    this.listeners.push(listener);
  }

  close() {
    this.controller.abort();
  }

  private async run(url: string) {
    try {
      const response = await fetch(url, {
        headers: { accept: 'text/event-stream', connection: 'keep-alive' },
        signal: this.controller.signal,
      });
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let end = buffer.indexOf('\n\n');
        while (end !== -1) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = block
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).replace(/^ /, ''))
            .join('\n');
          if (data) for (const listener of this.listeners) listener({ data });
          end = buffer.indexOf('\n\n');
        }
      }
    } catch (error) {
      if (!this.controller.signal.aborted) throw error;
    }
  }
}

const getStats = async (url: string, path: string): Promise<Stats> =>
  JSON.parse((await send(url, path)).text);

/** Polls a stats route until `done` holds; throws naming the condition instead of falling through. */
async function until(
  name: string,
  url: string,
  path: string,
  done: (stats: Stats) => boolean,
): Promise<Stats> {
  const deadline = Date.now() + 2000;
  for (;;) {
    const stats = await getStats(url, path);
    if (done(stats)) return stats;
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${name}: ${JSON.stringify(stats)}`);
    }
    await sleep(10);
  }
}

const release = async (url: string, path: string): Promise<number> =>
  JSON.parse((await send(url, path, { method: 'POST' })).text).released;

const waitForPromiseDelayedSseRequestStart = (url: string) =>
  until(
    'promise-delayed request start',
    url,
    '/sse/promise-delayed/stats',
    (s) => s.requestsStarted >= 1,
  );
const waitForPromiseDelayedSseClose = (url: string) =>
  until(
    'promise-delayed close',
    url,
    '/sse/promise-delayed/stats',
    (s) => s.closeEventsObserved >= 1,
  );
const releasePromiseDelayedSse = (url: string) => release(url, '/sse/promise-delayed/release');
const fetchPromiseDelayedSseStats = (url: string) => getStats(url, '/sse/promise-delayed/stats');

const waitForInterceptorDelayedSseRequestStart = (url: string) =>
  until(
    'interceptor-delayed request start',
    url,
    '/sse/interceptor/promise-delayed/stats',
    (s) => s.requestsStarted >= 1,
  );
const waitForInterceptorDelayedSseClose = (url: string) =>
  until(
    'interceptor-delayed close',
    url,
    '/sse/interceptor/promise-delayed/stats',
    (s) => s.closeEventsObserved >= 1,
  );
const releaseInterceptorDelayedSse = (url: string) =>
  release(url, '/sse/interceptor/promise-delayed/release');
const fetchInterceptorDelayedSseStats = (url: string) =>
  getStats(url, '/sse/interceptor/promise-delayed/stats');

const waitForSignalDelayedSseRequestStart = (url: string) =>
  until(
    'signal-delayed request start',
    url,
    '/sse/signal/promise-delayed/stats',
    (s) => s.requestsStarted >= 1,
  );
const waitForSignalDelayedSseResourceCleanup = (url: string) =>
  until(
    'signal-delayed resource cleanup',
    url,
    '/sse/signal/promise-delayed/stats',
    (s) => s.resourcesCleaned >= 1,
  );
const fetchSignalDelayedSseStats = (url: string) =>
  getStats(url, '/sse/signal/promise-delayed/stats');

const waitForSignalCompletingSseAbort = (url: string) =>
  until(
    'completing stream abort and teardown',
    url,
    '/sse/signal/completing/stats',
    (s) => s.abortsObserved > 0, // as the official utils.ts: one field only
  );
const waitForSignalStreamingSseTeardown = (url: string) =>
  until(
    'streaming stream abort and teardown',
    url,
    '/sse/signal/streaming/stats',
    (s) => s.teardownsObserved > 0, // as the official utils.ts: one field only
  );

const validationPipe = (app: INestApplication) => {
  app.useGlobalPipes(new ValidationPipe({ transform: true }));
};

describe('Sse (BunAdapter)', () => {
  let app: INestApplication;
  let eventSource: TestEventSource;

  describe('without forceCloseConnections', () => {
    beforeEach(async () => {
      app = await createApp(AppModule, validationPipe);
      const url = await app.getUrl();

      eventSource = new TestEventSource(url + '/sse');
    });

    // The order of actions is very important here. When not using `forceCloseConnections`,
    // the SSe eventsource should close the connections in order to signal the server that
    // the keep-alive connection can be ended.
    afterEach(async () => {
      eventSource.close();

      await app.close();
    });

    it('receives events from server', () =>
      new Promise<void>((done) => {
        eventSource.addEventListener('message', (event) => {
          expect(JSON.parse(event.data)).toEqual({
            hello: 'world',
          });
          done();
        });
      }));

    it('returns a validation error status before opening the SSE stream', async () => {
      const response = await fetch(`${await app.getUrl()}/sse/validated?limit=invalid`, {
        headers: {
          accept: 'text/event-stream',
        },
      });

      expect(response.status).toBe(400);
      expect(response.headers.get('content-type')).toContain('application/json');
    });

    it('returns the status that an asynchronous exception filter sets before opening the SSE stream', async () => {
      const response = await fetch(
        `${await app.getUrl()}/sse/validated/deferred-filter?limit=invalid`,
        {
          headers: {
            accept: 'text/event-stream',
          },
        },
      );

      expect(response.status).toBe(400);
      expect(response.headers.get('content-type')).toContain('application/json');
    });
  });

  describe('with forceCloseConnections', () => {
    beforeEach(async () => {
      app = await createApp(AppModule, validationPipe, { forceCloseConnections: true });
      const url = await app.getUrl();

      eventSource = new TestEventSource(url + '/sse');
    });

    afterEach(async () => {
      await app.close();

      eventSource.close();
    });

    it('receives events from server', () =>
      new Promise<void>((done) => {
        eventSource.addEventListener('message', (event) => {
          expect(JSON.parse(event.data)).toEqual({
            hello: 'world',
          });
          done();
        });
      }));

    it('returns a validation error status before opening the SSE stream', async () => {
      const response = await fetch(`${await app.getUrl()}/sse/validated?limit=invalid`, {
        headers: {
          accept: 'text/event-stream',
        },
      });

      expect(response.status).toBe(400);
      expect(response.headers.get('content-type')).toContain('application/json');
    });
  });

  describe('backpressure', () => {
    beforeEach(async () => {
      app = await createApp(AppModule, undefined, { forceCloseConnections: true });
    });

    afterEach(async () => {
      await app.close();
    });

    it('should return SSE headers when the producer completes without events', async () => {
      const response = await fetch(`${await app.getUrl()}/sse/empty`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      expect(response.headers.get('cache-control')).toContain('no-cache');
      expect(await response.text()).toBe('\n');
    });

    it('should deliver all events when bursting large payloads', async () => {
      const url = await app.getUrl();
      const n = 50;
      const size = 65536;

      const response = await fetch(`${url}/sse/burst?n=${n}&size=${size}`);
      const body = await response.text();

      const dataLines = body.split('\n').filter((line) => line.startsWith('data: '));

      expect(dataLines).toHaveLength(n);
    });

    it('should stream events from POST SSE routes with a request body', async () => {
      const url = await app.getUrl();

      const response = await fetch(`${url}/sse/post`, {
        method: 'POST',
        headers: {
          accept: 'text/event-stream',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ content: 'chunk-0' }),
      });

      expect(response.status).toBe(201);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      expect(await response.text()).toContain('data: {"content":"chunk-0"}');
    });
  });

  describe('event data that cannot be serialized', () => {
    beforeEach(async () => {
      app = await createApp(AppModule, undefined, { forceCloseConnections: true });
    });

    afterEach(async () => {
      await app.close();
    });

    it('should send number and boolean data as JSON', async () => {
      const response = await fetch(`${await app.getUrl()}/sse/primitives`, {
        signal: AbortSignal.timeout(2000),
      });

      expect(await response.text()).toBe(
        '\nid: 1\ndata: 1\n\nid: 2\ndata: 0\n\nid: 3\ndata: true\n\n',
      );
    });

    it('should send an error event and end the stream', async () => {
      const response = await fetch(`${await app.getUrl()}/sse/unserializable`, {
        signal: AbortSignal.timeout(2000),
      });
      const body = await response.text();

      expect(response.status).toBe(200);
      expect(body).toContain('data: {"n":1}');
      expect(body).toContain('event: error\nid: 2\ndata: Internal server error');
      expect(body).not.toContain('data: {"n":3}');
    });

    it('should send an error event and end the stream when an event field cannot be serialized', async () => {
      const response = await fetch(`${await app.getUrl()}/sse/unserializable-field`, {
        signal: AbortSignal.timeout(2000),
      });
      const body = await response.text();

      expect(response.status).toBe(200);
      expect(body).toContain('data: {"n":1}');
      expect(body).toContain('event: error');
      expect(body).not.toContain('data: {"n":3}');
    });

    it('should return an error status when a field of the first event cannot be serialized', async () => {
      const response = await fetch(`${await app.getUrl()}/sse/unserializable-field-first`, {
        signal: AbortSignal.timeout(2000),
      });

      expect(response.status).toBe(500);
      expect(response.headers.get('content-type')).not.toContain('text/event-stream');
    });

    it('should return an error status when the first event cannot be serialized', async () => {
      const response = await fetch(`${await app.getUrl()}/sse/unserializable-first`, {
        signal: AbortSignal.timeout(2000),
      });

      expect(response.status).toBe(500);
      expect(response.headers.get('content-type')).not.toContain('text/event-stream');
    });
  });

  describe('Promise<Observable> disconnect handling', () => {
    beforeEach(async () => {
      app = await createApp(AppModule, undefined, { forceCloseConnections: true });
    });

    afterEach(async () => {
      await app.close();
    });

    it('should not subscribe the producer if the GET SSE client disconnects before the promise resolves', async () => {
      const url = await app.getUrl();
      const abortController = new AbortController();
      const responsePromise = fetch(`${url}/sse/promise-delayed`, {
        headers: {
          accept: 'text/event-stream',
        },
        signal: abortController.signal,
      });

      await waitForPromiseDelayedSseRequestStart(url);
      abortController.abort();

      await responsePromise.catch((error) => {
        expect(error.name).toBe('AbortError');
      });

      await waitForPromiseDelayedSseClose(url);

      expect(await releasePromiseDelayedSse(url)).toBe(1);

      // Allow the released promise to resolve and the deferred path to run.
      await sleep(0);

      const stats = await fetchPromiseDelayedSseStats(url);
      expect(stats.closeEventsObserved).toBe(1);
      expect(stats.requestsStarted).toBe(1);
      expect(stats.runningStreams).toBe(0);
      expect(stats.subscriptionsStarted).toBe(0);
      expect(stats.teardownsObserved).toBe(0);
    });

    it('should not subscribe the producer if the POST SSE client disconnects before the promise resolves', async () => {
      const url = await app.getUrl();
      const abortController = new AbortController();
      const responsePromise = fetch(`${url}/sse/post/promise-delayed`, {
        method: 'POST',
        headers: {
          accept: 'text/event-stream',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ content: 'chunk-0' }),
        signal: abortController.signal,
      });

      await waitForPromiseDelayedSseRequestStart(url);
      abortController.abort();

      await responsePromise.catch((error) => {
        expect(error.name).toBe('AbortError');
      });

      await waitForPromiseDelayedSseClose(url);

      expect(await releasePromiseDelayedSse(url)).toBe(1);

      // Allow the released promise to resolve and the deferred path to run.
      await sleep(0);

      const stats = await fetchPromiseDelayedSseStats(url);
      expect(stats.closeEventsObserved).toBe(1);
      expect(stats.requestsStarted).toBe(1);
      expect(stats.runningStreams).toBe(0);
      expect(stats.subscriptionsStarted).toBe(0);
      expect(stats.teardownsObserved).toBe(0);
    });
  });

  describe('Promise<Observable> disconnect handling with interceptor', () => {
    beforeEach(async () => {
      app = await createApp(AppModule, undefined, { forceCloseConnections: true });
    });

    afterEach(async () => {
      await app.close();
    });

    it('should not subscribe the producer if the GET SSE client disconnects before the promise resolves', async () => {
      const url = await app.getUrl();
      const abortController = new AbortController();
      const responsePromise = fetch(`${url}/sse/interceptor/promise-delayed`, {
        headers: {
          accept: 'text/event-stream',
        },
        signal: abortController.signal,
      });

      await waitForInterceptorDelayedSseRequestStart(url);
      abortController.abort();

      await responsePromise.catch((error) => {
        expect(error.name).toBe('AbortError');
      });

      await waitForInterceptorDelayedSseClose(url);

      expect(await releaseInterceptorDelayedSse(url)).toBe(1);

      // Allow the released promise to resolve and the deferred path to run.
      await sleep(0);

      const stats = await fetchInterceptorDelayedSseStats(url);
      expect(stats.closeEventsObserved).toBe(1);
      expect(stats.requestsStarted).toBe(1);
      expect(stats.runningStreams).toBe(0);
      expect(stats.subscriptionsStarted).toBe(0);
      expect(stats.teardownsObserved).toBe(0);
    });

    it('should not subscribe the producer if the POST SSE client disconnects before the promise resolves', async () => {
      const url = await app.getUrl();
      const abortController = new AbortController();
      const responsePromise = fetch(`${url}/sse/post/interceptor/promise-delayed`, {
        method: 'POST',
        headers: {
          accept: 'text/event-stream',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ content: 'chunk-0' }),
        signal: abortController.signal,
      });

      await waitForInterceptorDelayedSseRequestStart(url);
      abortController.abort();

      await responsePromise.catch((error) => {
        expect(error.name).toBe('AbortError');
      });

      await waitForInterceptorDelayedSseClose(url);

      expect(await releaseInterceptorDelayedSse(url)).toBe(1);

      // Allow the released promise to resolve and the deferred path to run.
      await sleep(0);

      const stats = await fetchInterceptorDelayedSseStats(url);
      expect(stats.closeEventsObserved).toBe(1);
      expect(stats.requestsStarted).toBe(1);
      expect(stats.runningStreams).toBe(0);
      expect(stats.subscriptionsStarted).toBe(0);
      expect(stats.teardownsObserved).toBe(0);
    });

    it('should clean up setup-phase resources via AbortSignal when the client disconnects mid-await', async () => {
      const url = await app.getUrl();
      const abortController = new AbortController();
      const responsePromise = fetch(`${url}/sse/signal/promise-delayed`, {
        headers: {
          accept: 'text/event-stream',
        },
        signal: abortController.signal,
      });

      await waitForSignalDelayedSseRequestStart(url);
      abortController.abort();

      await responsePromise.catch((error) => {
        expect(error.name).toBe('AbortError');
      });

      // The handler's 80ms setup completes after the disconnect; it should
      // observe signal.aborted and clean up the allocated resource itself,
      // without the producer Observable ever being subscribed.
      await waitForSignalDelayedSseResourceCleanup(url);

      const stats = await fetchSignalDelayedSseStats(url);
      expect(stats.requestsStarted).toBe(1);
      expect(stats.resourcesAllocated).toBe(1);
      expect(stats.resourcesCleaned).toBe(1);
      expect(stats.subscriptionsStarted).toBe(0);
    });
  });
  describe('SseSignal lifetime', () => {
    beforeEach(async () => {
      app = await createApp(AppModule, undefined, { forceCloseConnections: true });
    });

    afterEach(async () => {
      await app.close();
    });

    it('aborts the signal once a stream that runs to completion has ended', async () => {
      const url = await app.getUrl();

      const response = await fetch(`${url}/sse/signal/completing`, {
        headers: {
          accept: 'text/event-stream',
        },
      });
      const body = await response.text();

      expect(body).toContain('data: {"chunk":0}');
      expect(body).toContain('data: {"chunk":1}');

      // The client never disconnected: the signal is a request-lifetime token,
      // so it aborts because the stream itself ended.
      const stats = await waitForSignalCompletingSseAbort(url);
      expect(stats.subscriptionsStarted).toBe(1);
      expect(stats.teardownsObserved).toBe(1);
      expect(stats.abortsObserved).toBe(1);
    });

    it('aborts the signal when the client disconnects after the producer is subscribed', async () => {
      const url = await app.getUrl();
      const abortController = new AbortController();

      const response = await fetch(`${url}/sse/signal/streaming`, {
        headers: {
          accept: 'text/event-stream',
        },
        signal: abortController.signal,
      });

      // Read until the first event arrives so the producer is definitely
      // subscribed before the client goes away.
      if (!response.body) {
        throw new Error('Expected the SSE response to expose a readable body.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let received = '';

      while (!received.includes('data:')) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        received += decoder.decode(value, { stream: true });
      }

      expect(received).toContain('data:');

      abortController.abort();
      await reader.cancel().catch(() => undefined);

      const stats = await waitForSignalStreamingSseTeardown(url);
      expect(stats.subscriptionsStarted).toBe(1);
      expect(stats.abortsObserved).toBe(1);
      expect(stats.teardownsObserved).toBe(1);
    });
  });
});
