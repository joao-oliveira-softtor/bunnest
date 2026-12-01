import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Module, Query, Res } from '@nestjs/common';
import { bootstrap, type TestApp } from './helpers.js';

const BAD: Record<string, any> = { low: 99, high: 1000, text: 'abc', none: undefined };

@Controller()
class HeadController {
  @Get('bad')
  bad(@Query('v') v: string, @Res() res: any) {
    try {
      res.writeHead(BAD[v]);
      res.end('sent');
    } catch (err: any) {
      res.status(200).end(`${err.name} ${err.code} ${err.message}`);
    }
  }

  @Get('fraction')
  fraction(@Res() res: any) {
    res.writeHead(200.5);
    res.end('ok');
  }

  @Get('implicit')
  implicit(@Res() res: any) {
    res.statusCode = 99;
    res.end('x');
  }

  @Get('message')
  message(@Res() res: any) {
    try {
      res.writeHead(200, 'OK\r\nX: y');
      res.end('sent');
    } catch (err: any) {
      res.status(200).end(`${err.name} ${err.code}`);
    }
  }
}

@Module({ controllers: [HeadController] })
class HeadModule {}

describe('writeHead validation', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(HeadModule);
  });
  afterAll(() => t.close());

  it.each(Object.keys(BAD))('throws RangeError for an invalid status (%s)', async (v) => {
    const res = await t.fetch(`/bad?v=${v}`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toStartWith('RangeError ERR_HTTP_INVALID_STATUS_CODE Invalid status code: ');
  });

  it('truncates a fractional status like Node', async () => {
    expect((await t.fetch('/fraction')).status).toBe(200);
  });

  it('answers 500 when the implicit header carries an invalid status', async () => {
    expect((await t.fetch('/implicit')).status).toBe(500);
  });

  it('rejects control characters in the status message', async () => {
    expect(await (await t.fetch('/message')).text()).toBe('TypeError ERR_INVALID_CHAR');
  });
});
