import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Module, Res } from '@nestjs/common';
import { bootstrap, type TestApp } from './helpers.js';

interface Seen {
  events: string[];
  inFinish?: { writableFinished: boolean; headersSent: boolean };
  errors: string[];
  cb: boolean;
  done: Promise<void>;
}

const records = new Map<string, Seen>();

/** Records the response's events, and what it reports inside `finish`, for one route. */
function watch(name: string, res: any): Seen {
  let close!: () => void;
  const rec: Seen = {
    events: [],
    errors: [],
    cb: false,
    done: new Promise((resolve) => (close = resolve)),
  };
  records.set(name, rec);
  res.on('finish', () => {
    rec.events.push('finish');
    rec.inFinish = { writableFinished: res.writableFinished, headersSent: res.headersSent };
  });
  res.on('close', () => {
    rec.events.push('close');
    close();
  });
  res.on('error', (err: Error) => rec.errors.push((err as any).code ?? err.message));
  return rec;
}

@Controller()
class BodyController {
  @Get('json')
  json(@Res() res: any) {
    watch('json', res);
    res.json({ hello: 'world' });
  }

  @Get('text')
  text(@Res() res: any) {
    watch('text', res);
    res.send('hello');
  }

  @Get('buffer')
  buffer(@Res() res: any) {
    watch('buffer', res);
    res.send(Buffer.from('bytes'));
  }

  @Get('empty')
  empty(@Res() res: any) {
    watch('empty', res);
    res.send('');
  }

  @Get('base64')
  base64(@Res() res: any) {
    watch('base64', res);
    res.end('aGk=', 'base64');
  }

  @Get('end-cb')
  endCb(@Res() res: any) {
    const rec = watch('end-cb', res);
    res.end(() => (rec.cb = true));
  }

  @Get('end-chunk-cb')
  endChunkCb(@Res() res: any) {
    const rec = watch('end-chunk-cb', res);
    res.end('x', () => (rec.cb = true));
  }

  @Get('bare')
  bare(@Res() res: any) {
    watch('bare', res);
    res.end('x');
  }

  @Get('destroyed')
  destroyed(@Res() res: any) {
    const rec = watch('destroyed', res);
    res.destroy();
    try {
      res.end('x', (err?: Error) => rec.errors.push(`cb:${(err as any)?.code ?? err}`));
    } catch (err) {
      rec.errors.push(`thrown:${(err as any).code ?? (err as Error).message}`);
    }
  }
}
@Module({ controllers: [BodyController] })
class BodyModule {}

describe('whole-body responses', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(BodyModule);
  });
  afterAll(() => t.close());

  const get = async (path: string, init?: RequestInit) => {
    const res = await t.fetch(`/${path}`, init);
    const body = await res.text();
    return { res, body };
  };

  for (const [path, body, type] of [
    ['json', '{"hello":"world"}', 'application/json; charset=utf-8'],
    ['text', 'hello', 'text/html; charset=utf-8'],
    ['buffer', 'bytes', 'application/octet-stream'],
  ] as const) {
    it(`emits finish then close once, finished and sent inside finish, for ${path}`, async () => {
      const { res, body: got } = await get(path);
      await records.get(path)!.done;
      expect(got).toBe(body);
      expect(res.headers.get('content-type')).toBe(type);
      expect(res.headers.get('content-length')).toBe(String(Buffer.byteLength(body)));
      const rec = records.get(path)!;
      expect(rec.events).toEqual(['finish', 'close']);
      expect(rec.inFinish).toEqual({ writableFinished: true, headersSent: true });
      expect(rec.errors).toEqual([]);
    });
  }

  it('answers HEAD on the JSON route with the GET length and no body', async () => {
    const getRes = await get('json');
    const head = await get('json', { method: 'HEAD' });
    expect(head.res.status).toBe(200);
    expect(head.body).toBe('');
    expect(head.res.headers.get('content-length')).toBe(getRes.res.headers.get('content-length'));
    expect(head.res.headers.get('content-length')).toBe('17');
  });

  it("answers HEAD of res.send('') with content-length 0", async () => {
    const head = await get('empty', { method: 'HEAD' });
    expect(head.res.status).toBe(200);
    expect(head.body).toBe('');
    expect(head.res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(head.res.headers.get('content-length')).toBe('0');
  });

  it("sends an empty body for res.send('')", async () => {
    const { res, body } = await get('empty');
    expect(res.status).toBe(200);
    expect(body).toBe('');
    expect(res.headers.get('content-length')).toBe('0');
  });

  it("decodes res.end('aGk=', 'base64')", async () => {
    const { body } = await get('base64');
    expect(body).toBe('hi');
  });

  it('calls the callback of res.end(cb) and res.end(chunk, cb)', async () => {
    const plain = await get('end-cb');
    await records.get('end-cb')!.done;
    expect(plain.body).toBe('');
    expect(records.get('end-cb')!.cb).toBe(true);

    const chunk = await get('end-chunk-cb');
    await records.get('end-chunk-cb')!.done;
    expect(chunk.body).toBe('x');
    expect(records.get('end-chunk-cb')!.cb).toBe(true);
  });

  it("keeps the wire content-type of a bare res.end('x') over a real socket", async () => {
    const { res, body } = await get('bare');
    expect(body).toBe('x');
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
  });

  it("answers res.destroy() then res.end('x') as before", async () => {
    const { res, body } = await get('destroyed');
    await records.get('destroyed')!.done;
    await Bun.sleep(10); // an error or callback the Writable defers to a later tick
    const rec = records.get('destroyed')!;
    expect({ status: res.status, body }).toEqual({ status: 200, body: '' });
    expect({ events: rec.events, errors: rec.errors }).toEqual({
      events: ['close'],
      errors: ['cb:ERR_STREAM_DESTROYED'],
    });
  });
});
