import { afterAll, beforeAll, expect, test } from 'bun:test';
import 'reflect-metadata';
import { Controller, Get, type INestApplication, Module, Query, Res } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { BunAdapter } from '../src/index.js';

@Controller()
class CookieController {
  @Get('set')
  set(@Query('mode') mode: string, @Res({ passthrough: true }) res: any) {
    const path = { empty: '', null: null, undef: undefined, x: '/x' }[mode];
    res.cookie('a', 'b', { path });
    return 'ok';
  }
}

@Module({ controllers: [CookieController] })
class CookieModule {}

const names = ['express', 'bun'] as const;
type Name = (typeof names)[number];
const apps = {} as Record<Name, { app: INestApplication; url: string }>;

beforeAll(async () => {
  for (const name of names) {
    const app = await NestFactory.create(
      CookieModule,
      name === 'bun' ? new BunAdapter() : new ExpressAdapter(),
      { logger: false },
    );
    await app.listen(0, '127.0.0.1');
    apps[name] = { app, url: await app.getUrl() };
  }
});
afterAll(async () => {
  for (const name of names) await apps[name].app.close();
});

const setCookie = async (name: Name, mode: string) =>
  (await fetch(`${apps[name].url}/set?mode=${mode}`)).headers.get('set-cookie');

test.each([
  ['empty', 'a=b'],
  ['null', 'a=b; Path=/'],
  ['undef', 'a=b; Path=/'],
  ['x', 'a=b; Path=/x'],
])('cookie path %s matches Express', async (mode, expected) => {
  const express = await setCookie('express', mode);
  expect(express).toBe(expected);
  expect(await setCookie('bun', mode)).toBe(express);
});
