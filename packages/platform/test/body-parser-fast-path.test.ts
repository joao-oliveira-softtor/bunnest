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

  it('sees a body when a middleware set transfer-encoding on a bodyless GET', async () => {
    // Express: type-is says there is a body, and strict JSON parses the empty one as {}.
    await boot((h) => {
      h['transfer-encoding'] = 'chunked';
      h['content-type'] = 'application/json';
    });
    const res = await t.json('/items');
    expect(res.body).toMatchObject({ body: {}, is: 'json' });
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

  // e.g. a wrapper that decompresses the body and keeps the original headers
  it('applies the limit to what it reads when Content-Length understates it', async () => {
    await boot();
    const server = { requestIP: () => null, timeout() {} } as any;
    const res = await t.adapter.fetch(
      new Request('http://localhost/items', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': '10' },
        // two bytes per character: over 100 kB in bytes, under it in characters
        body: JSON.stringify({ a: 'é'.repeat(60_000) }),
      }),
      server,
    );
    expect(res.status).toBe(413);
  });

  it('measures the bytes received, not the text decoded from them', async () => {
    await boot();
    // each invalid byte decodes to U+FFFD, three bytes long: 40 kB here, over 100 kB re-encoded
    const body = Buffer.concat([
      Buffer.from('{"a":"'),
      Buffer.alloc(40_000, 0xff),
      Buffer.from('"}'),
    ]);
    const res = await t.json('/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(res.status).toBe(201);
  });

  it('accepts a body of exactly the limit, 100 kB', async () => {
    await boot();
    const body = `{"a":"${'x'.repeat(100 * 1024 - 8)}"}`;
    const res = await t.json('/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(res.status).toBe(201);
  });
});
