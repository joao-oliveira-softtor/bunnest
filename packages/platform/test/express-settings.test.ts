import { Controller, Get, Module, Req } from '@nestjs/common';
import { afterEach, describe, expect, test } from 'bun:test';
import { BunAdapter, compileQueryParser } from '../src/adapter.js';
import { bootstrap, type TestApp } from './helpers.js';

type Echo = { ip?: string; ips: string[]; query: Record<string, unknown> };

@Controller()
class EchoController {
  @Get('echo')
  echo(@Req() req: Echo): Echo {
    return { ip: req.ip, ips: req.ips, query: req.query };
  }
}

@Module({ controllers: [EchoController] })
class EchoModule {}

const chain = { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' };

describe('app.set trust proxy', () => {
  let t: TestApp;
  afterEach(() => t?.close());

  test('true trusts the whole chain', async () => {
    t = await bootstrap(EchoModule, { configure: (app) => app.set('trust proxy', true) });
    expect((await t.json<Echo>('/echo', { headers: chain })).body.ip).toBe('203.0.113.7');
  });

  test('a hop count trusts that many hops', async () => {
    t = await bootstrap(EchoModule, { configure: (app) => app.set('trust proxy', 1) });
    expect((await t.json<Echo>('/echo', { headers: chain })).body.ip).toBe('10.0.0.1');
  });

  test('enable and disable go through set', async () => {
    t = await bootstrap(EchoModule, { configure: (app) => app.enable('trust proxy') });
    expect((await t.json<Echo>('/echo', { headers: chain })).body.ip).toBe('203.0.113.7');
    await t.close();
    t = await bootstrap(EchoModule, {
      adapter: { trustProxy: true },
      configure: (app) => app.disable('trust proxy'),
    });
    expect((await t.json<Echo>('/echo', { headers: chain })).body.ip).toMatch(/127\.0\.0\.1|::1/);
  });

  test('a name list is compiled', async () => {
    t = await bootstrap(EchoModule, { configure: (app) => app.set('trust proxy', 'loopback') });
    const res = await t.json<Echo>('/echo', { headers: { 'x-forwarded-for': '203.0.113.7' } });
    expect(res.body.ip).toBe('203.0.113.7');
  });

  test('reads the raw value back', async () => {
    t = await bootstrap(EchoModule, {
      configure: (app) => {
        app.set('trust proxy', 1);
        expect(app.set('trust proxy')).toBe(1);
      },
    });
  });

  test('refuses an invalid value', async () => {
    // Straight on the adapter: Nest's app.set proxy turns a throw into a process exit.
    expect(() => new BunAdapter().set('trust proxy', {})).toThrow('Invalid trustProxy');
  });
});

describe('app.set query parser', () => {
  let t: TestApp;
  afterEach(() => t?.close());
  const query = async (value: unknown) => {
    t = await bootstrap(EchoModule, { configure: (app) => app.set('query parser', value) });
    return (await t.json<Echo>('/echo?a[b]=1&c=2')).body.query;
  };

  test("'extended' nests brackets", async () => {
    expect(await query('extended')).toEqual({ a: { b: '1' }, c: '2' });
  });

  test("'simple' and true keep the flat parser", async () => {
    expect(await query('simple')).toEqual({ 'a[b]': '1', c: '2' });
    await t.close();
    expect(await query(true)).toEqual({ 'a[b]': '1', c: '2' });
  });

  test('false gives an empty query', async () => {
    expect(await query(false)).toEqual({});
  });

  test('a function is the parser', async () => {
    expect(await query((s: string) => ({ raw: s }))).toEqual({ raw: 'a[b]=1&c=2' });
  });

  test('an unknown value throws at set time', async () => {
    expect(() => new BunAdapter().set('query parser', 'bogus')).toThrow(
      new TypeError('unknown value for query parser function: bogus'),
    );
  });

  test('a missing qs names the package', () => {
    const load = () => {
      throw Object.assign(new Error('x'), { code: 'MODULE_NOT_FOUND' });
    };
    expect(() => compileQueryParser('extended', load)).toThrow('bun add qs');
  });

  test('another load error is passed on', () => {
    const load = () => {
      throw new Error('boom');
    };
    expect(() => compileQueryParser('extended', load)).toThrow('boom');
  });
});
