import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { bootstrap, type TestApp } from './helpers.js';

@Injectable()
class RawRouteService implements OnModuleInit {
  constructor(readonly httpAdapterHost: HttpAdapterHost) {}

  onModuleInit() {
    const httpAdapter = this.httpAdapterHost.httpAdapter;
    httpAdapter.get('/raw', (_req: unknown, res: unknown) =>
      httpAdapter.reply(res, { ok: true }, 200),
    );
  }
}

@Controller()
class EmptyController {}

@Module({ controllers: [EmptyController], providers: [RawRouteService] })
class RawModule {}

describe('HttpAdapterHost', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(RawModule);
  });
  afterAll(() => t.close());

  it('exposes the BunAdapter type and its router instance', () => {
    const httpAdapter = t.app.get(HttpAdapterHost).httpAdapter;
    expect(httpAdapter.getType()).toBe('bun');
    expect(httpAdapter.getInstance<unknown>()).toBe(t.adapter.router);
  });

  it('serves a route registered on the raw adapter from onModuleInit', async () => {
    const r = await t.json('/raw');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true });
  });
});
