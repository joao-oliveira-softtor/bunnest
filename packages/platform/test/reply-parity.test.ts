import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  Catch,
  Controller,
  Get,
  HttpCode,
  Module,
  Res,
  UseFilters,
  type ArgumentsHost,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { bootstrap, type TestApp } from './helpers.js';

@Catch()
class RawReplyFilter {
  constructor(private readonly host: HttpAdapterHost) {}
  catch(_e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    const ct = host.switchToHttp().getRequest().headers['x-ct'];
    if (ct) res.setHeader('Content-Type', ct);
    this.host.httpAdapter.reply(res, { error: 'x' }, 404);
  }
}

@Controller()
class C {
  @Get('err')
  @HttpCode(500)
  err() {
    return Object.assign(new Error('x'), { config: { secret: 's' } });
  }
  @Get('boom')
  @UseFilters(RawReplyFilter)
  boom(): never {
    throw new Error('boom');
  }
  @Get('bad-header')
  badHeader(@Res({ passthrough: true }) res: { setHeader(n: string, v: string): void }) {
    res.setHeader('x', '€');
    return 'ok';
  }
  @Get('web-error')
  webError() {
    return Response.error();
  }
}
@Module({ controllers: [C] })
class M {}

describe('reply() parity with Express', () => {
  let t: TestApp;
  beforeAll(async () => (t = await bootstrap(M)));
  afterAll(() => t.close());

  it('replaces an Error body with statusCode and message', async () => {
    const res = await t.fetch('/err');
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('{"statusCode":500,"message":"Internal Server Error"}');
  });

  it('forces application/json when a non-JSON Content-Type meets an error body', async () => {
    const res = await t.fetch('/boom', { headers: { 'x-ct': 'text/html' } });
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toStartWith('application/json');
  });

  it('keeps application/problem+json', async () => {
    const res = await t.fetch('/boom', { headers: { 'x-ct': 'application/problem+json' } });
    expect(res.headers.get('content-type')).toStartWith('application/problem+json');
  });

  it('answers 500 when the handler returns an invalid status (Response.error())', async () => {
    const res = await t.fetch('/web-error');
    expect(res.status).toBe(500);
  });

  it('answers 500 when a header value has a character Node rejects', async () => {
    const res = await t.fetch('/bad-header');
    expect(res.status).toBe(500);
  });
});
