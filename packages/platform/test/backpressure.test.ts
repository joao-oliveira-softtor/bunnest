import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import http from 'node:http';
import { connect } from 'node:net';
import { Readable } from 'node:stream';
import { Controller, Get, Module, Req, Res, StreamableFile } from '@nestjs/common';
import { bootstrap, type TestApp } from './helpers.js';
import { StreamingModule, streaming } from './official/streaming.module.js';
import { waitFor } from './official/support.js';

const CHUNK = 4096;
const TOTAL = 40 * 1024 * 1024; // more than the socket and the queue can hold
const written = { bytes: 0 };

@Controller()
class ManualController {
  @Get('manual')
  manual(@Res() res: any) {
    written.bytes = 0;
    res.status(200);
    const chunk = Buffer.alloc(CHUNK, 'x');
    const pump = () => {
      while (written.bytes < TOTAL) {
        written.bytes += CHUNK;
        if (!res.write(chunk)) return void res.once('drain', pump);
      }
      res.end();
    };
    pump();
  }

  @Get('partial')
  partial() {
    let reads = 0;
    const source = new Readable({
      read() {
        if (reads++) return;
        this.push('partial');
        // fails before the server has read the chunk it just queued
        process.nextTick(() => this.destroy(new Error('boom')));
      },
    });
    return new StreamableFile(source);
  }

  @Get('head')
  head(@Req() _req: any, @Res() res: any) {
    res.write('a');
    res.end();
  }
}

@Module({ controllers: [ManualController] })
class AppModule {}

describe('backpressure on streamed responses', () => {
  let t: TestApp;
  let port: number;
  beforeAll(async () => {
    t = await bootstrap(AppModule);
    port = Number(new URL(t.url).port);
  });
  afterAll(() => t.close());

  const rawGet = (path: string) => {
    const socket = connect(port, '127.0.0.1');
    socket.on('error', () => undefined);
    socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
    return socket;
  };

  it('stops writing while the client does not read, and finishes once it does', async () => {
    const socket = rawGet('/manual');
    socket.pause();
    await waitFor(() => expect(written.bytes).toBeGreaterThan(0));
    await Bun.sleep(300);
    const first = written.bytes;
    await Bun.sleep(300);
    expect(written.bytes).toBe(first);
    expect(first).toBeLessThan(32 * 1024 * 1024);

    let received = 0;
    socket.on('data', (c) => (received += c.length));
    const closed = new Promise((resolve) => socket.once('close', resolve));
    socket.resume();
    await closed;
    expect(written.bytes).toBe(TOTAL);
    expect(received).toBeGreaterThan(TOTAL); // body plus the head
  }, 20_000);

  it('sends status and the queued body before cutting a response whose source fails', async () => {
    const res = await new Promise<{ status: number; text: string; complete: boolean }>(
      (resolve, reject) => {
        const req = http.get(`${t.url}/partial`, (r) => {
          let text = '';
          r.setEncoding('utf8');
          r.on('data', (c) => (text += c));
          r.on('error', () => undefined);
          r.on('close', () => resolve({ status: r.statusCode!, text, complete: r.complete }));
        });
        req.on('error', (err) => {
          if (!(req as { res?: unknown }).res) reject(err);
        });
      },
    );
    expect(res).toEqual({ status: 200, text: 'partial', complete: false });
  });

  it('finishes a HEAD response whose body is written', async () => {
    const res = await fetch(`${t.url}/head`, { method: 'HEAD' });
    expect(res.status).toBe(200);
  });
});

describe('backpressure on an async generator', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(StreamingModule);
  });
  afterAll(() => t.close());
  beforeEach(() => streaming.reset());

  it('does not read ahead of a client that does not read', async () => {
    const socket = connect(Number(new URL(t.url).port), '127.0.0.1');
    socket.on('error', () => undefined);
    socket.write('GET /generator/big HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
    socket.pause();
    await waitFor(() => expect(streaming.pulled).toBeGreaterThan(0));
    await Bun.sleep(300);
    const pulled = streaming.pulled;
    expect(pulled).toBeLessThan(32);
    await Bun.sleep(100);
    expect(streaming.pulled).toBe(pulled);
    socket.destroy();
    await waitFor(() => expect(streaming.stopped).toBe(1));
  });
});
