import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Module } from '@nestjs/common';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrap, type TestApp } from './helpers.js';

@Controller('pub')
class DynController {
  @Get('dyn')
  dyn() {
    return 'dynamic';
  }
}
@Module({})
class EmptyModule {}
@Module({ controllers: [DynController] })
class DynModule {}

// fetch() normalizes `//evil.com`, so the request goes over a raw socket.
function rawGet(url: string, target: string): Promise<string> {
  const { port } = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(port), '127.0.0.1');
    let data = '';
    socket.setTimeout(1000, () => reject(new Error('timeout')));
    socket.on('data', (c) => (data += c));
    socket.on('error', reject);
    socket.on('close', () => resolve(data));
    socket.write(`GET ${target} HTTP/1.1\r\nHost: app.test\r\nConnection: close\r\n\r\n`);
  });
}

describe('static assets: directory redirect', () => {
  let t: TestApp;
  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bunnest-static-redirect-'));
    await mkdir(join(dir, 'evil.com'));
    await writeFile(join(dir, 'evil.com', 'index.html'), 'x');
    t = await bootstrap(EmptyModule, { configure: (app) => app.useStaticAssets(dir) });
  });
  afterAll(() => t.close());

  it('keeps the redirect for //evil.com on the same origin', async () => {
    const raw = await rawGet(t.url, '//evil.com');
    expect(raw.split('\r\n')[0]).toContain('301');
    expect(raw).toMatch(/^location: \/evil\.com\/\r$/im);
  });
});

describe('static assets: option edges', () => {
  let t: TestApp;
  beforeAll(async () => {
    const base = await mkdtemp(join(tmpdir(), 'bunnest-static-edges-'));
    const root = join(base, 'root');
    await mkdir(join(root, 'sub'), { recursive: true });
    await writeFile(join(base, 'secret.txt'), 'secret');
    await writeFile(join(root, 'index.html'), 'index');
    await writeFile(join(root, 'sub', 'a.txt'), 'a');
    t = await bootstrap(DynModule, {
      configure: (app) => {
        app.useStaticAssets(root, { prefix: '/pub' });
        app.useStaticAssets(root, { prefix: '/strict', fallthrough: false });
        app.useStaticAssets(root, { prefix: '/nolm', lastModified: false });
        app.useStaticAssets(root, { prefix: '/noredir', redirect: false, dotfiles: 'allow' });
        app.useStaticAssets(root, { prefix: '/slash/' });
      },
    });
  });
  afterAll(() => t.close());

  it('falls through to the next handler by default', async () => {
    const r = await t.fetch('/pub/dyn');
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('dynamic');
  });

  it('fallthrough: false answers 404 itself', async () => {
    const r = await t.fetch('/strict/missing.txt');
    expect(r.status).toBe(404);
    expect(r.headers.get('content-type')).toContain('text/plain');
    expect(await r.text()).toBe('Not Found');
  });

  it('lastModified: false sends no Last-Modified, the default does', async () => {
    expect((await t.fetch('/nolm/sub/a.txt')).headers.get('last-modified')).toBeNull();
    expect((await t.fetch('/pub/sub/a.txt')).headers.get('last-modified')).not.toBeNull();
  });

  it('redirect: false serves the index for a directory without a trailing slash', async () => {
    const r = await t.fetch('/noredir/sub%2F..', { redirect: 'manual' });
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('index');
  });

  it('never serves a file outside the root, even with dotfiles allowed', async () => {
    const r = await t.fetch('/noredir/..%2Fsecret.txt');
    expect(r.status).toBe(404);
    expect(await r.text()).not.toBe('secret');
  });

  it('does not treat a lone "." segment as a dotfile', async () => {
    const r = await t.fetch('/pub/sub%2F.%2Fa.txt');
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('a');
  });

  it('accepts a prefix with a trailing slash', async () => {
    const r = await t.fetch('/slash/sub/a.txt');
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('a');
  });
});
