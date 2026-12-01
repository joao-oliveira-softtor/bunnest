import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Module } from '@nestjs/common';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrap, type TestApp } from './helpers.js';

@Module({})
class EmptyModule {}

describe('static assets: extensions', () => {
  let t: TestApp;
  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bunnest-static-extensions-'));
    await writeFile(join(dir, 'about.html'), '<h1>about</h1>');
    t = await bootstrap(EmptyModule, {
      configure: (app) => app.useStaticAssets(dir, { extensions: ['htm', 'html'] }),
    });
  });
  afterAll(() => t.close());

  it('serves about.html for /about, trying the extensions in order', async () => {
    const r = await t.fetch('/about');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await r.text()).toBe('<h1>about</h1>');
  });

  it('falls through to the Nest 404 when no extension matches', async () => {
    expect((await t.fetch('/nope')).status).toBe(404);
  });

  it('throws when the root path is not a string', () => {
    const call = () => t.adapter.useStaticAssets({ prefix: '/x' } as never);
    expect(call).toThrow(TypeError);
    expect(call).toThrow('root path must be a string');
  });
});

describe('static assets: extensions only for an extensionless, missing path', () => {
  let t: TestApp;
  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bunnest-static-extensions-edge-'));
    await writeFile(join(dir, 'both'), 'plain');
    await writeFile(join(dir, 'both.html'), 'html');
    await writeFile(join(dir, 'page.txt.html'), 'wrong');
    t = await bootstrap(EmptyModule, {
      configure: (app) => app.useStaticAssets(dir, { extensions: ['html'] }),
    });
  });
  afterAll(() => t.close());

  it('prefers the file that exists over path.ext', async () => {
    expect(await (await t.fetch('/both')).text()).toBe('plain');
  });

  it('does not try extensions for a missing path that already has one', async () => {
    expect((await t.fetch('/page.txt')).status).toBe(404);
  });
});
