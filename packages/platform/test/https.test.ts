import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Module, Req } from '@nestjs/common';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BunRequest } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';

@Controller()
class RootController {
  @Get()
  root(@Req() req: BunRequest) {
    return { protocol: req.protocol, secure: req.secure };
  }
}
@Module({ controllers: [RootController] })
class RootModule {}

/** A throwaway self-signed certificate, generated per run so no key is ever committed. */
async function selfSigned(): Promise<{ key: string; cert: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'bunnest-tls-'));
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  const args = [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=localhost',
  ];
  const { exitCode, stderr } = Bun.spawnSync(['openssl', ...args, '-keyout', key, '-out', cert], {
    stdout: 'ignore',
    stderr: 'pipe',
  });
  if (exitCode !== 0) throw new Error(`openssl failed: ${stderr.toString()}`);
  return { key: await readFile(key, 'utf8'), cert: await readFile(cert, 'utf8') };
}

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
});

describe('adapter serve.tls as an array', () => {
  it('leaves a per-hostname list untouched and skips the key and cert check', async () => {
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
