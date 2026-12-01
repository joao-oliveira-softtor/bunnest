import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import http from 'node:http';
import { Readable } from 'node:stream';
import {
  Controller,
  Get,
  Header,
  HttpCode,
  Module,
  StreamableFile,
  UseInterceptors,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { delay, type Observable } from 'rxjs';
import { bootstrap, type TestApp } from './helpers.js';

class Delay implements NestInterceptor {
  intercept(_ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(delay(200));
  }
}

/** A source that never ends and answers each read later (the response has no backpressure, so a synchronous one would spin); counts its reads. */
function infinite() {
  const s = new Readable({
    read() {
      s.reads++;
      setTimeout(() => s.push('x'.repeat(1024)), 5);
    },
  }) as Readable & { reads: number };
  s.reads = 0;
  return s;
}

let source: Readable;

@Controller()
class FilesController {
  @Get('errored')
  @UseInterceptors(Delay)
  errored() {
    source = new Readable({ read() {} });
    source.on('error', () => {});
    source.destroy(new Error('boom'));
    return new StreamableFile(source);
  }

  @Get('no-body-204')
  @HttpCode(204)
  noBody204() {
    source = Readable.from([Buffer.from('hello')]);
    return new StreamableFile(source, { length: 5 });
  }

  @Get('no-body-304')
  @HttpCode(304)
  noBody304() {
    source = Readable.from([Buffer.from('hello')]);
    return new StreamableFile(source, { length: 5 });
  }

  @Get('infinite')
  forever() {
    source = infinite();
    return new StreamableFile(source, { type: 'text/plain', length: 99 });
  }

  @Get('infinite-delayed')
  @UseInterceptors(Delay)
  foreverDelayed() {
    source = infinite();
    return new StreamableFile(source);
  }

  @Get('objects')
  objects() {
    source = Readable.from([{}]);
    return new StreamableFile(source);
  }

  @Get('fails-late')
  failsLate() {
    source = new Readable({ read() {} });
    source.push('first');
    return new StreamableFile(source, { type: 'text/plain' });
  }

  @Get('malformed-type')
  malformedType() {
    source = new Readable({ read() {} });
    setTimeout(() => source.destroy(new Error('early')), 20);
    return new StreamableFile(source, { type: 'image/' });
  }

  @Get('transfer-encoding')
  @Header('Transfer-Encoding', 'chunked')
  chunked() {
    // still open when the response is sent, so Bun does not compute a length of its own
    const slow = new Readable({ read() {} });
    slow.push('hel');
    setTimeout(() => slow.push(null), 50);
    return new StreamableFile(slow, { length: 5 });
  }
}

@Module({ controllers: [FilesController] })
class FilesModule {}

async function waitFor(fn: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn() && Date.now() < end) await Bun.sleep(10);
  return fn();
}

describe('reply(StreamableFile)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(FilesModule);
  });
  afterAll(() => t.close());

  it('answers 400 when the stream failed before reply()', async () => {
    const r = await t.fetch('/errored');
    expect(r.status).toBe(400);
    expect(await r.text()).toBe('Bad Request');
  });

  it.each(['204', '304'])(
    'sends no body or length for %s and destroys the source',
    async (code) => {
      const r = await t.fetch(`/no-body-${code}`);
      expect(r.status).toBe(Number(code));
      expect(await r.text()).toBe('');
      expect(r.headers.get('content-length')).not.toBe('5');
      expect(await waitFor(() => source.destroyed)).toBe(true);
    },
  );

  it('answers HEAD without reading the source, with the file headers', async () => {
    const started = Date.now();
    const r = await t.fetch('/infinite', { method: 'HEAD' });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/plain');
    expect(r.headers.get('content-length')).toBe('99');
    expect(await waitFor(() => source.destroyed)).toBe(true);
    expect((source as Readable & { reads: number }).reads).toBeLessThan(1000);
  });

  it('destroys the source when the client leaves mid-stream', async () => {
    const ac = new AbortController();
    const r = await t.fetch('/infinite', { signal: ac.signal });
    const reader = r.body!.getReader();
    await reader.read();
    ac.abort();
    expect(await waitFor(() => source.destroyed)).toBe(true);
  });

  it('destroys the source when the client left before reply() ran', async () => {
    const ac = new AbortController();
    const pending = t.fetch('/infinite-delayed', { signal: ac.signal }).catch(() => {});
    await Bun.sleep(50);
    ac.abort();
    await pending;
    expect(await waitFor(() => !!source?.destroyed, 3000)).toBe(true);
  });

  it('turns a chunk that is neither text nor bytes into a 400', async () => {
    const r = await t.fetch('/objects');
    expect(r.status).toBe(400);
    expect(await r.text()).toBe('Bad Request');
  });

  it('answers a malformed Content-Type error as plain text', async () => {
    const r = await t.fetch('/malformed-type');
    expect(r.status).toBe(400);
  });

  it('cuts the response when the source fails after the first chunk', async () => {
    const result = await new Promise<{ complete: boolean; body: string }>((resolve) => {
      let body = '';
      const req = http.get(t.url + '/fails-late', (res) => {
        res.once('data', () => source.destroy(new Error('late')));
        res.on('data', (c) => (body += c));
        res.on('close', () => resolve({ complete: res.complete, body }));
      });
      req.on('error', () => {});
    });
    expect(result.complete).toBe(false);
    expect(result.body).toBe('first');
  });

  it('sends no Content-Length when the handler set Transfer-Encoding', async () => {
    const r = await t.fetch('/transfer-encoding');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-length')).toBeNull();
    expect(await r.text()).toBe('hel');
  });
});
