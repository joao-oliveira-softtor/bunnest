// Ported from the NestJS v12.6.3 integration suite (sse late headers, MIT). Reduced to BunAdapter.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { INestApplication } from '@nestjs/common';
import { LateHeadersModule } from './official/sse-late-headers.module.js';
import { createApp } from './official/support.js';

describe('Sse late headers (BunAdapter)', () => {
  let app: INestApplication;
  let abortController: AbortController;

  beforeEach(async () => {
    app = await createApp(LateHeadersModule);
    abortController = new AbortController();
  });

  afterEach(async () => {
    abortController.abort();
    await app.close();
  });

  const openStream = async (route: string) =>
    fetch(`${await app.getUrl()}/late-headers/${route}`, {
      signal: abortController.signal,
    });

  it('sends a header set with @Header()', async () => {
    const response = await openStream('decorator');

    expect(response.headers.get('x-decorator')).toBe('set');
  });

  it('sends a header that an interceptor sets on the reply', async () => {
    const response = await openStream('interceptor');

    expect(response.headers.get('x-interceptor')).toBe('set');
  });

  it('sends a header that the handler sets on the reply', async () => {
    const response = await openStream('handler');

    expect(response.headers.get('x-handler')).toBe('set');
  });

  it('keeps the event stream content type over one that an interceptor sets', async () => {
    const response = await openStream('content-type');

    expect(response.headers.get('content-type')).toBe('text/event-stream');
  });

  it('sends the status code that an interceptor sets on the reply', async () => {
    const response = await openStream('status');

    expect(response.status).toBe(202);
  });

  it('sends the status and header that an async handler sets before returning the stream', async () => {
    const response = await openStream('async-handler');

    expect(response.status).toBe(202);
    expect(response.headers.get('x-async-handler')).toBe('set');
  });

  it('keeps the event stream content type over one set with @Header()', async () => {
    const response = await openStream('header-content-type');

    expect(response.headers.get('content-type')).toBe('text/event-stream');
  });

  it('answers 500 when a header set on the reply is not a valid header value', async () => {
    const response = await openStream('query-header?value=%E2%82%AC');

    expect(response.status).toBe(500);
    expect((await openStream('decorator')).status).toBe(200);
  });
});
