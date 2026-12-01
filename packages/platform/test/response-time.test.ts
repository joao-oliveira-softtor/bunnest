import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Module, Res } from '@nestjs/common';
import responseTime from 'response-time';
import { bootstrap, type TestApp } from './helpers.js';

@Controller()
class TimeController {
  @Get()
  index() {
    return { ok: true };
  }

  @Get('stream')
  stream(@Res() res: { write(s: string): void; end(s: string): void }) {
    res.write('a');
    res.end('b');
  }
}
@Module({ controllers: [TimeController] })
class TimeModule {}

describe('response-time (on-headers)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(TimeModule, { configure: (app) => app.use(responseTime()) });
  });
  afterAll(() => t.close());

  it('sets X-Response-Time on a whole response', async () => {
    const res = await t.json('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-response-time')).toMatch(/^\d+(\.\d+)?ms$/);
    expect(res.body).toEqual({ ok: true });
  });

  it('sets X-Response-Time on a streamed response', async () => {
    const res = await t.fetch('/stream');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-response-time')).toMatch(/^\d+(\.\d+)?ms$/);
    expect(await res.text()).toBe('ab');
  });
});

describe('whole responses without middleware', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(TimeModule);
  });
  afterAll(() => t.close());

  it('keep Content-Length and are not chunked', async () => {
    const res = await t.fetch('/');
    const body = await res.text();
    expect(res.headers.get('content-length')).toBe(String(Buffer.byteLength(body)));
    expect(res.headers.get('transfer-encoding')).toBeNull();
  });
});
