import { afterEach, describe, expect, it } from 'bun:test';
import { Body, Controller, Get, Module, Post, Req } from '@nestjs/common';
import { bootstrap, type TestApp } from './helpers.js';

@Controller()
class ItemsController {
  @Get('items')
  list(@Body() body: unknown, @Req() req: any) {
    return { body: body ?? null, is: req.is('json'), headers: Object.keys(req.headers).sort() };
  }

  @Post('items')
  create(@Body() body: unknown, @Req() req: any) {
    return { body: body ?? null, is: req.is('json') };
  }
}
@Module({ controllers: [ItemsController] })
class ItemsModule {}

describe('body parsers: bodyless and rewritten-header requests', () => {
  let t: TestApp;
  afterEach(() => t.close());

  const boot = async (edit?: (headers: Record<string, string>) => void) => {
    t = await bootstrap(ItemsModule, {
      configure: (app) =>
        app.use((req: any, _res: any, next: () => void) => {
          // Runs before the parsers that init() registers, like an Express middleware would.
          edit?.(req.headers);
          next();
        }),
    });
  };

  it('parses a body whose content-type a middleware rewrote', async () => {
    await boot((h) => (h['content-type'] = 'application/json'));
    const res = await t.json('/items', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{"a":1}',
    });
    expect(res.body).toEqual({ body: { a: 1 }, is: 'json' });
  });

  it('leaves @Body() undefined on a bodyless GET and keeps req.is() null', async () => {
    await boot();
    const res = await t.json('/items', { headers: { 'x-one': '1', 'x-two': '2' } });
    expect(res.body.body).toBeNull(); // @Body() is undefined, serialized as null
    expect(res.body.is).toBeNull();
  });

  it('still sees every header on a GET after the parsers ran', async () => {
    await boot();
    const res = await t.json('/items', { headers: { 'x-one': '1', 'x-two': '2' } });
    expect(res.body.headers).toEqual(expect.arrayContaining(['x-one', 'x-two']));
  });

  it('treats a body as absent when a middleware set content-length to 0', async () => {
    await boot((h) => (h['content-length'] = '0'));
    const res = await t.json('/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}',
    });
    expect(res.body).toEqual({ body: null, is: null });
  });

  it('answers req.is("json") for a JSON POST', async () => {
    await boot();
    const res = await t.json('/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"b":2}',
    });
    expect(res.body).toEqual({ body: { b: 2 }, is: 'json' });
  });
});
