import { describe, expect, test } from 'bun:test';
import 'reflect-metadata';
import { Controller, Module, Post, Req } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { BunAdapter } from '../src/index.js';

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

async function boot(name: Name, options?: object) {
  const app = await NestFactory.create(
    EchoModule,
    name === 'bun' ? new BunAdapter() : new ExpressAdapter(),
    { logger: false },
  );
  if (options) app.useBodyParser('urlencoded', options);
  await app.listen(0, '127.0.0.1');
  return { app, url: await app.getUrl() };
}

const fields = (n: number) => Array.from({ length: n }, (_, i) => `k${i}=${i}`).join('&');

const post = async (url: string, body: string) => {
  const res = await fetch(`${url}/echo`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'content-length': String(Buffer.byteLength(body)),
    },
    body,
  });
  return { status: res.status, json: await res.json() };
};

function suite(title: string, options: object | undefined, body: string, expectedStatus: number) {
  test(title, async () => {
    const out = {} as Record<Name, Awaited<ReturnType<typeof post>>>;
    for (const name of names) {
      const t = await boot(name, options);
      out[name] = await post(t.url, body);
      await t.app.close();
    }
    expect(out.bun).toEqual(out.express);
    expect(out.bun.status).toBe(expectedStatus);
    if (expectedStatus === 201) expect(out.bun.json).toEqual({ body: expect.anything() });
  });
}

describe('urlencoded parameterLimit', () => {
  suite('allows pairs up to the limit', { parameterLimit: 2 }, 'a=1&b=2', 201);
  suite('answers 413 above the limit', { parameterLimit: 2 }, 'a=1&b=2&c=3', 413);
  suite('accepts a fractional limit', { parameterLimit: 2.9 }, 'a=1&b=2&c=3', 413);
  suite(
    'coerces a numeric string like Express',
    { parameterLimit: '2' as never },
    'a=1&b=2&c=3',
    413,
  );
  suite('Infinity lifts the limit', { parameterLimit: Infinity }, fields(1500), 201);
  suite('defaults to 1000', undefined, fields(1001), 413);
  suite('accepts 1000 by default', undefined, fields(1000), 201);

  test('Infinity yields every key', async () => {
    const t = await boot('bun', { parameterLimit: Infinity });
    const { json } = await post(t.url, fields(1500));
    expect(Object.keys(json.body)).toHaveLength(1500);
    await t.app.close();
  });

  test('2 pairs give the parsed body', async () => {
    const t = await boot('bun', { parameterLimit: 2 });
    expect((await post(t.url, 'a=1&b=2')).json).toEqual({ body: { a: '1', b: '2' } });
    await t.app.close();
  });

  for (const parameterLimit of [0, NaN]) {
    test(`rejects ${parameterLimit} at registration`, async () => {
      // abortOnError: false, or Nest turns the thrown TypeError into process.exit(1)
      const app = await NestFactory.create(EchoModule, new BunAdapter(), {
        logger: false,
        abortOnError: false,
      });
      expect(() => app.useBodyParser('urlencoded', { parameterLimit })).toThrow(
        new TypeError('option parameterLimit must be a positive number'),
      );
    });
  }

  test('rejects a non-numeric string at registration', async () => {
    const app = await NestFactory.create(EchoModule, new BunAdapter(), {
      logger: false,
      abortOnError: false,
    });
    expect(() => app.useBodyParser('urlencoded', { parameterLimit: 'abc' as never })).toThrow(
      new TypeError('option parameterLimit must be a positive number'),
    );
  });

  test('json ignores the option', async () => {
    const app = await NestFactory.create(EchoModule, new BunAdapter(), {
      logger: false,
    });
    expect(() => app.useBodyParser('json', { parameterLimit: 0 })).not.toThrow();
  });
});
