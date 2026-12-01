import { Controller, Get, Module, Req } from '@nestjs/common';
import { afterEach, describe, expect, test } from 'bun:test';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { bootstrap, type TestApp } from './helpers.js';

@Controller()
class HostController {
  @Get('h')
  h(@Req() req: { hostname: string }) {
    return { h: req.hostname };
  }
}

@Module({ controllers: [HostController] })
class HostModule {}

/** Sends the headers as-is over a raw socket (fetch would rewrite `Host`). */
async function rawHostname(
  port: number,
  headers: string[],
): Promise<{ status: string; h: string }> {
  const chunks: string[] = [];
  let done!: () => void;
  const closed = new Promise<void>((r) => (done = r));
  const socket = await Bun.connect({
    hostname: '127.0.0.1',
    port,
    socket: {
      data: (_s, d) => void chunks.push(d.toString()),
      close: () => done(),
    },
  });
  socket.write(`GET /h HTTP/1.1\r\n${headers.join('\r\n')}\r\nConnection: close\r\n\r\n`);
  await closed;
  const raw = chunks.join('');
  return { status: raw.split('\r\n')[0]!, h: JSON.parse(raw.split('\r\n\r\n').pop()!).h };
}

const cases: [string, string[], boolean, string][] = [
  ['Host com porta', ['Host: [::1]:3000'], false, '[::1]'],
  ['Host sem porta', ['Host: [::1]'], false, '[::1]'],
  ['Host sem fechar o colchete', ['Host: [::1'], false, '['],
  ['Host com texto depois do colchete', ['Host: [::1]x:3000'], false, '[::1]x'],
  ['X-Forwarded-Host com trust proxy', ['Host: x', 'X-Forwarded-Host: [::1]:3000'], true, '[::1]'],
];

describe('req.hostname com IPv6', () => {
  let app: TestApp;
  afterEach(() => app?.close());

  test.each(cases)('%s dá o mesmo hostname do Express', async (_n, headers, trust, want) => {
    app = await bootstrap(HostModule, { adapter: { trustProxy: trust } });
    const ex = await NestFactory.create(HostModule, new ExpressAdapter(), { logger: false });
    if (trust) ex.getHttpAdapter().getInstance().set('trust proxy', true);
    await ex.listen(0, '127.0.0.1');
    try {
      const expected = await rawHostname(Number(new URL(await ex.getUrl()).port), headers);
      const actual = await rawHostname(Number(new URL(app.url).port), headers);
      expect(expected).toEqual({ status: 'HTTP/1.1 200 OK', h: want });
      expect(actual).toEqual(expected);
    } finally {
      await ex.close();
    }
  });
});
