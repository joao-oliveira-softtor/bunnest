import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import 'reflect-metadata';
import { Controller, Get, type INestApplication, Module, Post, Req } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { BunAdapter } from '../src/index.js';

@Controller('echo')
class EchoController {
  @Post()
  post(@Req() req: any) {
    return this.echo(req);
  }
  @Get()
  get(@Req() req: any) {
    return this.echo(req);
  }
  private echo(req: any) {
    const body = req.body;
    return {
      body: Buffer.isBuffer(body)
        ? { type: 'buffer', length: body.length }
        : body === undefined
          ? '<undefined>'
          : body,
      is: req.is('json'),
    };
  }
}

@Module({ controllers: [EchoController] })
class EchoModule {}

const names = ['express', 'bun'] as const;
type Name = (typeof names)[number];
const apps = {} as Record<Name, { app: INestApplication; url: string }>;

beforeAll(async () => {
  for (const name of names) {
    const app = await NestFactory.create(
      EchoModule,
      name === 'bun' ? new BunAdapter() : new ExpressAdapter(),
      { logger: false },
    );
    app.useBodyParser('text');
    app.useBodyParser('raw');
    await app.listen(0, '127.0.0.1');
    apps[name] = { app, url: await app.getUrl() };
  }
});
afterAll(async () => {
  for (const name of names) await apps[name].app.close();
});

const send = async (name: Name, method: string, headers: Record<string, string>) => {
  const res = await fetch(`${apps[name].url}/echo`, {
    method,
    headers,
    ...(method === 'POST' ? { body: '' } : {}),
  });
  return { status: res.status, json: await res.json() };
};

async function bothAgree(method: string, headers: Record<string, string>, expected: unknown) {
  const [express, bun] = [
    await send('express', method, headers),
    await send('bun', method, headers),
  ];
  expect(bun).toEqual(express);
  expect(bun.json).toEqual(expected);
}

describe('empty body with Content-Length: 0', () => {
  // `content-length: abc` never reaches the adapter: Bun.serve answers 400 on its own (checked by hand).
  // fetch() with body '' sends `content-length: 0`; curl -X POST sends none (checked with -v).

  test('json', () =>
    bothAgree(
      'POST',
      { 'content-type': 'application/json', 'content-length': '0' },
      { body: {}, is: 'json' },
    ));

  test('urlencoded', () =>
    bothAgree(
      'POST',
      { 'content-type': 'application/x-www-form-urlencoded' },
      { body: {}, is: false },
    ));

  test('text', () => bothAgree('POST', { 'content-type': 'text/plain' }, { body: '', is: false }));

  test('raw', () =>
    bothAgree(
      'POST',
      { 'content-type': 'application/octet-stream' },
      {
        body: { type: 'buffer', length: 0 },
        is: false,
      },
    ));

  test('GET with content-length: 0', () =>
    bothAgree(
      'GET',
      { 'content-type': 'application/json', 'content-length': '0' },
      { body: {}, is: 'json' },
    ));

  test('no parser for the type (text/csv)', async () => {
    const h = { 'content-type': 'text/csv' };
    const [express, bun] = [await send('express', 'POST', h), await send('bun', 'POST', h)];
    expect(bun).toEqual(express);
  });

  test('no content-length and no body (curl) stays undefined', async () => {
    const run = async (name: Name) => {
      const proc = Bun.spawn(
        [
          'curl',
          '-s',
          '-X',
          'POST',
          '-H',
          'content-type: application/json',
          `${apps[name].url}/echo`,
        ],
        { stdout: 'pipe' },
      );
      return JSON.parse(await new Response(proc.stdout).text());
    };
    const [express, bun] = [await run('express'), await run('bun')];
    expect(bun).toEqual(express);
    expect(bun).toEqual({ body: '<undefined>', is: null });
  });
});
