import { afterAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Module } from '@nestjs/common';
import { bootstrap, selfSigned, type TestApp } from './helpers.js';

@Controller()
class HController {
  @Get('h')
  h() {
    return { ok: 1 };
  }
}
@Module({ controllers: [HController] })
class HModule {}

// Safe here: no server is listening yet, so the blocking spawn cannot stall the event loop.
const curlHasHttp2 = /\bHTTP2\b/.test(
  Bun.spawnSync(['curl', '--version'], { stdout: 'pipe', stderr: 'ignore' }).stdout.toString(),
);

// Async spawn: the server lives in this process, so a blocking curl would hang forever.
async function curl(...args: string[]): Promise<string> {
  const proc = Bun.spawn(['curl', '-s', '-i', '--max-time', '5', ...args], { stdout: 'pipe' });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out;
}

describe.skipIf(!curlHasHttp2)('serve: { http2: true } (Bun experimental)', () => {
  const apps: TestApp[] = [];
  afterAll(() => Promise.all(apps.map((a) => a.close())));

  it('speaks HTTP/2 over cleartext (prior knowledge) and HTTP/1.1 on the same port', async () => {
    const t = await bootstrap(HModule, { adapter: { serve: { http2: true } } });
    apps.push(t);
    const h2 = await curl('--http2-prior-knowledge', t.url + '/h');
    expect(h2).toStartWith('HTTP/2 200');
    expect(h2).toEndWith('{"ok":1}');
    expect(await curl(t.url + '/h')).toStartWith('HTTP/1.1 200');
  });

  it('negotiates h2 through ALPN over TLS', async () => {
    const t = await bootstrap(HModule, {
      adapter: { serve: { http2: true } },
      app: { httpsOptions: await selfSigned() },
    });
    apps.push(t);
    expect(await curl('-k', '--http2', t.url + '/h')).toStartWith('HTTP/2 200');
  });
});
