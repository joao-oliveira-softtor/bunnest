import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Module } from '@nestjs/common';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrap, type TestApp } from './helpers.js';

@Module({})
class EmptyModule {}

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
