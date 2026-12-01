import { describe, expect, test } from 'bun:test';
import 'reflect-metadata';
import { Controller, Module, Post, Req } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { BunAdapter } from '../src/index.js';
import { createBodyParser } from '../src/body-parser.js';

@Controller('echo')
class EchoController {
  @Post()
  post(@Req() req: any) {
    return { body: req.body };
  }
}

@Module({ controllers: [EchoController] })
class EchoModule {}

const names = ['express', 'bun'] as const;
type Name = (typeof names)[number];
type Options = { extended?: boolean; parameterLimit?: number };

async function boot(name: Name, options?: Options) {
  const app = await NestFactory.create(
    EchoModule,
    name === 'bun' ? new BunAdapter() : new ExpressAdapter(),
    { logger: false },
  );
  // Express' own default is extended; the flat default is what is pinned for bun below
  app.useBodyParser('urlencoded', options ?? { extended: false });
  await app.listen(0, '127.0.0.1');
  return { app, url: await app.getUrl() };
}

async function post(name: Name, body: string, options?: Options) {
  const t = await boot(name, options);
  const res = await fetch(`${t.url}/echo`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const text = await res.text();
  await t.app.close();
  return { status: res.status, body: res.ok ? JSON.parse(text) : undefined };
}

const extended = { extended: true };

describe('urlencoded extended: true', () => {
  test.each([
    ['nested keys', 'a[b]=1&a[c]=2&d[]=x&d[]=y'],
    ['a large numeric key stays an object key', 'a[100000]=1'],
    ['indices become an array', 'a[0]=x&a[1]=y'],
    ['repeated keys', 'k=1&k=2'],
    ['encoded brackets', 'a%5Bb%5D=1'],
    ['empty body', ''],
  ])('%s matches Express', async (_title, body) => {
    const expected = await post('express', body, extended);
    const actual = await post('bun', body, extended);
    expect(actual).toEqual(expected);
    expect(actual.status).toBe(201);
  });

  test('a[b]=1 nests', async () => {
    expect((await post('bun', 'a[b]=1', extended)).body).toEqual({ body: { a: { b: '1' } } });
  });

  test('500 levels answer 400 like Express', async () => {
    const body = 'a' + '[b]'.repeat(500) + '=1';
    const expected = await post('express', body, extended);
    const actual = await post('bun', body, extended);
    expect(expected.status).toBe(400);
    expect(actual.status).toBe(400);
  });

  test('parameterLimit still applies', async () => {
    const body = Array.from({ length: 5 }, (_, i) => `a[${i}]=1`).join('&');
    const opts = { extended: true, parameterLimit: 3 };
    const expected = await post('express', body, opts);
    const actual = await post('bun', body, opts);
    expect(expected.status).toBe(413);
    expect(actual.status).toBe(413);
  });

  test('prototype keys do not pollute and match Express', async () => {
    const body =
      '__proto__[polluted]=1&constructor[prototype][polluted]=2&a[__proto__][polluted]=3';
    const expected = await post('express', body, extended);
    const actual = await post('bun', body, extended);
    expect(actual).toEqual(expected);
    expect(({} as any).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
  });

  test('without extended the body stays flat', async () => {
    expect((await post('bun', 'a[b]=1&a[c]=2')).body).toEqual({
      body: { 'a[b]': '1', 'a[c]': '2' },
    });
  });

  test('a missing qs fails when the parser is created, naming the package', () => {
    const load = () => {
      throw Object.assign(new Error('x'), { code: 'MODULE_NOT_FOUND' });
    };
    expect(() => createBodyParser('urlencoded', extended, load)).toThrow('bun add qs');
    expect(() => createBodyParser('urlencoded', extended, load)).toThrow(
      "useBodyParser('urlencoded', { extended: true })",
    );
  });
});
