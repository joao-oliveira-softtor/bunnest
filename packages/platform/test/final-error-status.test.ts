import { afterAll, beforeAll, expect, test } from 'bun:test';
import 'reflect-metadata';
import { type INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { BunAdapter } from '../src/index.js';

@Module({})
class EmptyModule {}

// Each case is an error handed to `next(err)` by a plain middleware, so it reaches the final handler.
const cases: Record<string, Record<string, unknown>> = {
  'status 0 + statusCode 418': { status: 0, statusCode: 418 },
  'status "" + statusCode 418': { status: '', statusCode: 418 },
  'status 200 + statusCode 418': { status: 200, statusCode: 418 },
  'status 700 + statusCode 418': { status: 700, statusCode: 418 },
  'status "404" + statusCode 418': { status: '404', statusCode: 418 },
  'status 600 + statusCode 418': { status: 600, statusCode: 418 },
  'status 400 alone': { status: 400 },
  'status 599 alone': { status: 599 },
  'status 404 alone': { status: 404 },
  'statusCode 418 alone': { statusCode: 418 },
  neither: {},
};

const names = ['express', 'bun'] as const;
type Name = (typeof names)[number];
const apps = {} as Record<Name, { app: INestApplication; url: string }>;

beforeAll(async () => {
  for (const name of names) {
    const adapter = name === 'bun' ? new BunAdapter() : new ExpressAdapter();
    // Nest's own error handler would answer first; drop it so the error reaches the final handler.
    adapter.setErrorHandler = () => {};
    const app = await NestFactory.create(EmptyModule, adapter, { logger: false });
    app.use((req: { url: string }, _res: unknown, next: (err: unknown) => void) => {
      const key = decodeURIComponent(req.url.slice(1));
      next(Object.assign(new Error('boom'), cases[key]));
    });
    await app.listen(0, '127.0.0.1');
    apps[name] = { app, url: await app.getUrl() };
  }
});
afterAll(async () => {
  for (const name of names) await apps[name].app.close();
});

const hit = async (name: Name, key: string) => {
  const res = await fetch(`${apps[name].url}/${encodeURIComponent(key)}`);
  await res.arrayBuffer();
  return res.status; // the body differs by design (Express answers HTML, with the stack in development)
};

test.each(Object.keys(cases))('final error status for %s matches Express', async (key) => {
  const express = await hit('express', key);
  expect(await hit('bun', key)).toEqual(express);
});

test('the rule itself: 418 only when status is not a 4xx/5xx number', async () => {
  expect(await hit('express', 'status 200 + statusCode 418')).toBe(418);
  expect(await hit('express', 'status 0 + statusCode 418')).toBe(418);
  expect(await hit('express', 'status 600 + statusCode 418')).toBe(418);
  expect(await hit('express', 'status 400 alone')).toBe(400);
  expect(await hit('express', 'neither')).toBe(500);
});
