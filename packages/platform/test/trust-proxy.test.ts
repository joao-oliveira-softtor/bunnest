import { Controller, Get, Module, Req } from '@nestjs/common';
import { afterEach, describe, expect, test } from 'bun:test';
import { BunAdapter } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';

type Echo = { ip?: string; ips: string[]; protocol: string; host: string };

@Controller()
class IpController {
  @Get('ip')
  ip(@Req() req: Echo): Echo {
    return { ip: req.ip, ips: req.ips, protocol: req.protocol, host: req.host };
  }
}

@Module({ controllers: [IpController] })
class IpModule {}

const forwarded = {
  'x-forwarded-for': '203.0.113.7',
  'x-forwarded-proto': 'https, http',
  'x-forwarded-host': 'api.example.com, proxy.local',
};

describe('trustProxy', () => {
  let app: TestApp;
  afterEach(() => app?.close());

  test('com trustProxy, lê o primeiro salto de x-forwarded-for e lista todos', async () => {
    app = await bootstrap(IpModule, { adapter: { trustProxy: true } });
    const res = await app.json<Echo>('/ip', {
      headers: { 'x-forwarded-for': '203.0.113.7,  10.0.0.1 ,10.0.0.2' },
    });
    expect(res.body.ip).toBe('203.0.113.7');
    expect(res.body.ips).toEqual(['203.0.113.7', '10.0.0.1', '10.0.0.2']);
  });

  test('com trustProxy e x-forwarded-for vazio, cai no endereço do socket', async () => {
    app = await bootstrap(IpModule, { adapter: { trustProxy: true } });
    const res = await app.json<Echo>('/ip', { headers: { 'x-forwarded-for': '' } });
    expect(res.body.ips).toEqual([]);
    expect(res.body.ip).toMatch(/127\.0\.0\.1|::1/);
  });

  test('com trustProxy, req.protocol e req.host vêm do primeiro valor de X-Forwarded-*', async () => {
    app = await bootstrap(IpModule, { adapter: { trustProxy: true } });
    const res = await app.json<Echo>('/ip', { headers: forwarded });
    expect(res.body.protocol).toBe('https');
    expect(res.body.host).toBe('api.example.com');
  });

  test('com trustProxy, X-Forwarded-* vazio não sobrescreve o valor real', async () => {
    app = await bootstrap(IpModule, { adapter: { trustProxy: true } });
    const res = await app.json<Echo>('/ip', {
      headers: { 'x-forwarded-host': '', 'x-forwarded-for': ', 6.6.6.6' },
    });
    expect(res.body.host).toBe(new URL(app.url).host);
    expect(res.body.ips).toEqual(['6.6.6.6']);
    expect(res.body.ip).toBe('6.6.6.6');
    const proto = await app.adapter.fetch(
      new Request('https://app.test/ip', { headers: { 'x-forwarded-proto': '' } }),
    );
    expect((await proto.json()).protocol).toBe('https');
  });

  test('sem trustProxy, ignora x-forwarded-for (não deixa o cliente forjar o IP)', async () => {
    app = await bootstrap(IpModule);
    const res = await app.json<Echo>('/ip', { headers: forwarded });
    expect(res.body.ips).toEqual([]);
    expect(res.body.ip).not.toBe('203.0.113.7');
  });

  test('sem trustProxy, req.protocol e req.host vêm da conexão, não de X-Forwarded-*', async () => {
    app = await bootstrap(IpModule);
    const res = await app.json<Echo>('/ip', { headers: forwarded });
    expect(res.body.protocol).toBe('http');
    expect(res.body.host).toBe(new URL(app.url).host);
  });

  const chain = {
    ...forwarded,
    'x-forwarded-for': '203.0.113.7, 10.0.0.1',
  };

  test.each([
    ['uma lista com nome', 'loopback'],
    ['uma lista separada por vírgula', 'linklocal, loopback'],
    ['um array com CIDR', ['10.0.0.0/8', '127.0.0.0/8', '::1']],
    ['uma função', (addr: string) => /^(127\.|::1|::ffff:127\.)/.test(addr)],
  ])('com %s que confia no socket, lê X-Forwarded-*', async (_name, trustProxy) => {
    app = await bootstrap(IpModule, { adapter: { trustProxy } });
    const res = await app.json<Echo>('/ip', { headers: forwarded });
    expect(res.body.ip).toBe('203.0.113.7');
    expect(res.body.ips).toEqual(['203.0.113.7']);
    expect(res.body.protocol).toBe('https');
    expect(res.body.host).toBe('api.example.com');
  });

  test('com uma lista que não inclui o socket, ignora X-Forwarded-*', async () => {
    app = await bootstrap(IpModule, { adapter: { trustProxy: '10.0.0.0/8' } });
    const res = await app.json<Echo>('/ip', { headers: forwarded });
    expect(res.body.ips).toEqual([]);
    expect(res.body.ip).toMatch(/127\.0\.0\.1|::1/);
    expect(res.body.protocol).toBe('http');
    expect(res.body.host).toBe(new URL(app.url).host);
  });

  test('com lista, o salto confiável intermediário não vira o IP do cliente', async () => {
    app = await bootstrap(IpModule, { adapter: { trustProxy: ['loopback', '10.0.0.1'] } });
    const res = await app.json<Echo>('/ip', { headers: chain });
    expect(res.body.ip).toBe('203.0.113.7');
    expect(res.body.ips).toEqual(['203.0.113.7', '10.0.0.1']);
  });

  test('com função, recebe o endereço e o salto, e para no primeiro não confiável', async () => {
    const seen: [string, number][] = [];
    app = await bootstrap(IpModule, {
      adapter: {
        trustProxy: (addr, hop) => {
          seen.push([addr, hop]);
          return hop < 2;
        },
      },
    });
    const res = await app.json<Echo>('/ip', {
      headers: { 'x-forwarded-for': '198.51.100.9, 203.0.113.7, 10.0.0.1' },
    });
    expect(res.body.ip).toBe('203.0.113.7');
    expect(res.body.ips).toEqual(['203.0.113.7', '10.0.0.1']);
    expect(seen[0]![1]).toBe(0);
    // Each of ip, ips, protocol and host walks the chain again, so compare the distinct (address,
    // hop) pairs: the socket, then each forwarded address with its hop, and never 198.51.100.9.
    const distinct = [...new Set(seen.map(([addr, hop]) => `${addr}@${hop}`))];
    expect(distinct).toEqual([`${seen[0]![0]}@0`, '10.0.0.1@1', '203.0.113.7@2']);
    expect(seen[0]![0]).toMatch(/127\.0\.0\.1|::1/);
  });

  test('com lista e sem servidor (adapter.fetch), não lança e não confia no cliente', async () => {
    app = await bootstrap(IpModule, { adapter: { trustProxy: 'loopback' } });
    const res = await app.adapter.fetch(new Request('http://localhost/ip', { headers: forwarded }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Echo;
    expect(body.ip).toBeUndefined();
    expect(body.protocol).toBe('http');
  });

  const forged = {
    ...forwarded,
    'x-forwarded-for': '198.51.100.9, 203.0.113.7, 10.0.0.1',
  };

  test.each([
    [1, '10.0.0.1', ['10.0.0.1']],
    [2, '203.0.113.7', ['203.0.113.7', '10.0.0.1']],
  ])(
    'com uma contagem de %i saltos, como o Express, o cliente não passa do salto permitido',
    async (trustProxy, ip, ips) => {
      app = await bootstrap(IpModule, { adapter: { trustProxy } });
      const res = await app.json<Echo>('/ip', { headers: forged });
      expect(res.body.ip).toBe(ip);
      expect(res.body.ips).toEqual(ips);
      expect(res.body.protocol).toBe('https');
      expect(res.body.host).toBe('api.example.com');
    },
  );

  test('com contagem 0, não confia em ninguém', async () => {
    app = await bootstrap(IpModule, { adapter: { trustProxy: 0 } });
    const res = await app.json<Echo>('/ip', { headers: forged });
    expect(res.body.ip).toMatch(/127\.0\.0\.1|::1/);
    expect(res.body.ips).toEqual([]);
    expect(res.body.protocol).toBe('http');
    expect(res.body.host).toBe(new URL(app.url).host);
  });

  test('com contagem e sem servidor (adapter.fetch), o socket ausente conta como o 1º salto', async () => {
    app = await bootstrap(IpModule, { adapter: { trustProxy: 1 } });
    const res = await app.adapter.fetch(new Request('http://localhost/ip', { headers: forged }));
    const body = (await res.json()) as Echo;
    expect(body.ip).toBe('10.0.0.1');
    expect(body.protocol).toBe('https');
  });

  test('recusa um valor que não é booleano, número, string, array nem função', () => {
    expect(() => new BunAdapter({ trustProxy: {} as never })).toThrow(
      'Invalid trustProxy: [object Object] (expected a boolean, a number, a string, an array or a function)',
    );
  });
});
