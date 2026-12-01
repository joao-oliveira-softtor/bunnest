import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Module } from '@nestjs/common';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BunAdapter } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';

@Module({})
class EmptyModule {}

const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);

describe('static assets: byte ranges', () => {
  let t: TestApp;
  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bunnest-static-range-'));
    await writeFile(join(dir, 'video.bin'), bytes);
    t = await bootstrap(EmptyModule, {
      configure: (app) => {
        app.useStaticAssets(dir, { prefix: '/public' });
        app.useStaticAssets(dir, { prefix: '/noranges', acceptRanges: false });
        app.useStaticAssets(dir, {
          prefix: '/hdr',
          maxAge: 1000,
          setHeaders: (res) => res.setHeader('Cache-Control', 'no-store'),
        });
      },
    });
  });
  afterAll(() => t.close());

  it('serves the requested range with 206', async () => {
    const r = await t.fetch('/public/video.bin', { headers: { range: 'bytes=100-199' } });
    expect(r.status).toBe(206);
    expect(r.headers.get('content-length')).toBe('100');
    expect(r.headers.get('content-range')).toBe('bytes 100-199/1000');
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes.slice(100, 200));
  });

  it('advertises Accept-Ranges on a plain request', async () => {
    const r = await t.fetch('/public/video.bin');
    expect(r.status).toBe(200);
    expect(r.headers.get('accept-ranges')).toBe('bytes');
    expect((await r.arrayBuffer()).byteLength).toBe(1000);
  });

  it('answers HEAD with a range with 206 and no body', async () => {
    const r = await t.fetch('/public/video.bin', {
      method: 'HEAD',
      headers: { range: 'bytes=0-9' },
    });
    expect(r.status).toBe(206);
    expect(r.headers.get('content-length')).toBe('10');
    expect(await r.text()).toBe('');
  });

  it('answers 416 with Content-Range when the range starts past the end', async () => {
    const r = await t.fetch('/public/video.bin', { headers: { range: 'bytes=2000-' } });
    expect(r.status).toBe(416);
    expect(r.headers.get('content-range')).toBe('bytes */1000');
  });

  // Bun.serve answers a Range on a whole-file body by itself, so only the advertisement can be off.
  it('does not advertise Accept-Ranges when acceptRanges is false', async () => {
    const r = await t.fetch('/noranges/video.bin');
    expect(r.status).toBe(200);
    expect(r.headers.get('accept-ranges')).toBeNull();
    expect((await r.arrayBuffer()).byteLength).toBe(1000);
  });

  it('lets setHeaders override the maxAge Cache-Control', async () => {
    const r = await t.fetch('/hdr/video.bin');
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  // In-process, so Bun.serve's own Range handling cannot be what answers.
  it('applies ranges itself, without Bun.serve', async () => {
    const get = (path: string) =>
      t.adapter.fetch(
        new Request(`http://localhost${path}`, { headers: { range: 'bytes=100-199' } }),
      );
    const r = await get('/public/video.bin');
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe('bytes 100-199/1000');
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes.slice(100, 200));
    const off = await get('/noranges/video.bin');
    expect(off.status).toBe(200);
    expect((await off.arrayBuffer()).byteLength).toBe(1000);
  });
});

describe('static assets: options checked when mounting', () => {
  it('rejects an invalid maxAge in useStaticAssets, not on the first request', () => {
    const adapter = new BunAdapter();
    expect(() => adapter.useStaticAssets(tmpdir(), { maxAge: 'banana' })).toThrow(
      'Invalid maxAge: banana',
    );
  });
});

describe('static assets: acceptRanges false over a real port', () => {
  let t: TestApp;
  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bunnest-static-range-'));
    await writeFile(join(dir, 'video.bin'), bytes);
    t = await bootstrap(EmptyModule, {
      configure: (app) => app.useStaticAssets(dir, { prefix: '/noranges', acceptRanges: false }),
    });
  });
  afterAll(() => t.close());

  it('answers a Range request with the whole file and 200', async () => {
    const r = await t.fetch('/noranges/video.bin', { headers: { range: 'bytes=0-3' } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-range')).toBeNull();
    expect(r.headers.get('accept-ranges')).toBeNull();
    expect(r.headers.get('content-length')).toBeNull();
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes);
  });

  it('keeps Content-Length without Range', async () => {
    const r = await t.fetch('/noranges/video.bin');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-length')).toBe('1000');
  });

  it('HEAD with Range: 200, Content-Length, no body', async () => {
    const r = await t.fetch('/noranges/video.bin', {
      method: 'HEAD',
      headers: { range: 'bytes=0-3' },
    });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-length')).toBe('1000');
    expect((await r.arrayBuffer()).byteLength).toBe(0);
  });
});
