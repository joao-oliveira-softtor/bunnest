import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller, Get, Module, Req } from '@nestjs/common';
import type { BunRequest } from '../src/index.js';
import { bootstrap, selfSigned, type TestApp } from './helpers.js';

@Controller()
class RootController {
  @Get()
  root(@Req() req: BunRequest) {
    return { protocol: req.protocol, secure: req.secure };
  }
}
@Module({ controllers: [RootController] })
class RootModule {}

// The certificate is self-signed, so the client skips chain validation.
const insecure = { tls: { rejectUnauthorized: false } } as RequestInit;

describe('httpsOptions', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(RootModule, { app: { httpsOptions: await selfSigned() } });
  });
  afterAll(() => t.close());

  it('serves over TLS and reports an https URL', async () => {
    expect(t.url).toStartWith('https://');
    const r = await t.fetch('/', insecure);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ protocol: 'https', secure: true });
  });

  it('reports an http URL when the app has no httpsOptions', async () => {
    const plain = await bootstrap(RootModule);
    try {
      expect(plain.url).toStartWith('http://');
    } finally {
      await plain.close();
    }
  });

  it('does not answer plain HTTP on the TLS port', async () => {
    const plain = t.url.replace('https://', 'http://');
    const outcome = await fetch(plain + '/').then(
      (r) => r.status,
      (err: Error) => err,
    );
    expect(outcome).not.toBe(200);
  });
});

describe('httpsOptions client certificates', () => {
  let t: TestApp;
  let pair: { key: string; cert: string };
  beforeAll(async () => {
    pair = await selfSigned();
    t = await bootstrap(RootModule, {
      app: {
        httpsOptions: { ...pair, ca: pair.cert, requestCert: true, rejectUnauthorized: true },
      },
    });
  });
  afterAll(() => t.close());

  it('rejects a client that presents no certificate', async () => {
    const url = t.url.replace(/^https:\/\/[^:/]+/, 'https://localhost') + '/';
    const init = { tls: { ca: pair.cert } } as RequestInit;
    expect(
      await fetch(url, init).then(
        (r) => r.status,
        (e: Error) => e,
      ),
    ).toBeInstanceOf(Error);
  });

  it('accepts a client whose certificate the CA signed', async () => {
    const url = t.url.replace(/^https:\/\/[^:/]+/, 'https://localhost') + '/';
    const init = { tls: { ca: pair.cert, ...pair } } as RequestInit;
    expect((await fetch(url, init)).status).toBe(200);
  });
});

describe('httpsOptions without key and cert', () => {
  it('refuses to boot plain HTTP when only pfx is given', async () => {
    await expect(bootstrap(RootModule, { app: { httpsOptions: { pfx: 'x' } } })).rejects.toThrow(
      /key and cert/,
    );
  });

  it.each([
    ['empty key and cert lists in httpsOptions', { app: { httpsOptions: { key: [], cert: [] } } }],
    [
      'empty key and cert buffers in httpsOptions',
      { app: { httpsOptions: { key: Buffer.alloc(0), cert: Buffer.alloc(0) } } },
    ],
    ['an empty serve.tls list', { adapter: { serve: { tls: [] } as never } }],
    ['a serve.tls list item without key and cert', { adapter: { serve: { tls: [{}] } as never } }],
    ['a serve.tls object without key and cert', { adapter: { serve: { tls: {} } as never } }],
  ])('refuses to boot plain HTTP with %s', async (_name, opts) => {
    await expect(bootstrap(RootModule, opts)).rejects.toThrow(/key and cert/);
  });
});

describe('adapter serve.tls as an array', () => {
  it('leaves a valid per-hostname list untouched', async () => {
    const pair = await selfSigned();
    const t = await bootstrap(RootModule, {
      adapter: { serve: { tls: [{ ...pair, serverName: 'localhost' }] } as never },
      app: { httpsOptions: { pfx: 'x' } },
    });
    try {
      expect(t.url).toStartWith('https://');
      expect((await t.fetch('/', insecure)).status).toBe(200);
    } finally {
      await t.close();
    }
  });
});

describe('adapter serve.tls with keyFile and certFile', () => {
  it('boots HTTPS from PEM files on disk', async () => {
    const pair = await selfSigned();
    const dir = await mkdtemp(join(tmpdir(), 'bunnest-tls-files-'));
    const keyFile = join(dir, 'key.pem');
    const certFile = join(dir, 'cert.pem');
    await writeFile(keyFile, pair.key);
    await writeFile(certFile, pair.cert);
    const t = await bootstrap(RootModule, {
      adapter: { serve: { tls: { keyFile, certFile } } as never },
    });
    try {
      expect(t.url).toStartWith('https://');
      expect((await t.fetch('/', insecure)).status).toBe(200);
    } finally {
      await t.close();
    }
  });
});
