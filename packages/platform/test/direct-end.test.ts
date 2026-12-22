import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Body, Controller, Get, Module, Post, Req, Res } from '@nestjs/common';
import { connect } from 'node:net';
import { finished, Readable, Writable } from 'node:stream';
import { BunRequest, BunResponse, type BunAdapter } from '../src/index.js';
import { hasBody, headerOf } from '../src/request.js';
import { memoize, parseQuery } from '../src/utils.js';
import { bootstrap, type TestApp } from './helpers.js';

const make = (init?: RequestInit) => {
  const req = new BunRequest(new Request('http://localhost/a', init));
  const res = new BunResponse(req);
  req.res = res;
  return { req, res };
};
/** Whether the Node stream behind the object has been created. */
const hasState = (stream: object) =>
  Object.hasOwn(stream, '_writableState') || Object.hasOwn(stream, '_readableState');
const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

describe('a response ended in one go', () => {
  it('sends the body without creating the streams', async () => {
    const { req, res } = make();
    res.json({ a: 'é' });
    const response = await res.response;
    expect(await response.text()).toBe('{"a":"é"}');
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headersSent).toBe(true);
    expect(res.finished).toBe(true);
    expect(res.writableEnded).toBe(true);
    expect(res.destroyed).toBe(true);
    expect(hasState(res)).toBe(false);
    expect(hasState(req)).toBe(false);
  });

  it('is still a Node stream', () => {
    const { req, res } = make();
    expect(res).toBeInstanceOf(Writable);
    expect(req).toBeInstanceOf(Readable);
    expect(res.writable).toBe(true);
    expect(req.readable).toBe(true);
  });

  it("emits 'finish' then 'close' once to listeners added before the end", async () => {
    const { res } = make();
    const events: string[] = [];
    res.on('finish', () => events.push('finish'));
    res.addListener('close', () => events.push('close'));
    res.send('x');
    expect(events).toEqual([]);
    await tick();
    expect(events).toEqual(['finish', 'close']);
  });

  it.each(['on', 'once', 'addListener', 'prependListener', 'prependOnceListener'] as const)(
    "emits 'finish' to a listener added right after the end with %s()",
    async (method) => {
      const { res } = make();
      let calls = 0;
      res.send('x');
      res[method]('finish', () => calls++);
      await tick();
      expect(calls).toBe(1);
    },
  );

  it('calls back stream.finished(), before and long after the end', async () => {
    const { res } = make();
    const results: unknown[] = [];
    res.send('x');
    finished(res, (err) => results.push(err));
    await tick();
    finished(res, (err) => results.push(err));
    await tick();
    const late = make().res;
    late.send('x');
    await tick();
    finished(late, (err) => results.push(err));
    await tick();
    expect(results).toEqual([undefined, undefined, undefined]);
  });

  it('reports a write after the end', async () => {
    const { res } = make();
    let error: NodeJS.ErrnoException | undefined;
    res.send('x');
    res.on('error', (err: Error) => (error = err));
    res.write('y');
    await tick();
    expect(error?.code).toBe('ERR_STREAM_WRITE_AFTER_END');
    expect(await (await res.response).text()).toBe('x');
  });

  // e.g. a timeout answers and the slow handler answers later: an uncaught error kills the server
  it.each<[string, (res: BunResponse) => unknown]>([
    ['send()', (res) => res.send('y')],
    ['json()', (res) => res.json({ a: 1 })],
    ['write()', (res) => res.write('y')],
    ['end(chunk)', (res) => res.end('y')],
  ])('ignores %s in a later turn', async (_, again) => {
    const { res } = make();
    res.send('x');
    await tick();
    again(res);
    await tick();
    expect(await (await res.response).text()).toBe('x');
  });

  it('hands a late write to its callback only', async () => {
    const { res } = make();
    res.send('x');
    await tick();
    const errors: (string | undefined)[] = [];
    res.write('y', (error: any) => errors.push(error?.code));
    await tick();
    expect(errors).toEqual(['ERR_STREAM_WRITE_AFTER_END']);
  });

  // HEAD and an on-headers wrapper go through the Writable: a double reply must not kill there either
  const behindWriteHead = () => {
    const { res } = make();
    const writeHead = res.writeHead;
    res.writeHead = function (this: BunResponse, ...args: Parameters<typeof writeHead>) {
      return writeHead.apply(this, args);
    } as typeof writeHead;
    return res;
  };
  it.each<[string, () => BunResponse, string]>([
    ['a HEAD request', () => make({ method: 'HEAD' }).res, ''],
    ['a writeHead() wrapper', behindWriteHead, 'x'],
  ])('ignores a second reply in the same turn on %s', async (_, create, body) => {
    for (const again of [
      (res: BunResponse) => res.send('y'),
      (res: BunResponse) => res.json({ a: 1 }),
      (res: BunResponse) => res.write('y'),
      (res: BunResponse) => res.end('y'),
    ]) {
      const res = create();
      res.send('x');
      again(res);
      await tick();
      expect(await (await res.response).text()).toBe(body);
    }
  });

  it('adds one error listener however many late writes there are', async () => {
    const { res } = make({ method: 'HEAD' });
    res.send('x');
    for (let i = 0; i < 20; i++) res.write('y');
    await tick();
    expect(res.listenerCount('error')).toBe(1);
  });

  it('adds no error listener for a late end() without data', async () => {
    const { res } = make({ method: 'HEAD' });
    res.send('x');
    res.end();
    res.end(() => {});
    await tick();
    expect(res.listenerCount('error')).toBe(0);
  });

  // pipe() listens for 'error' itself and re-emits it if it was the only one listening
  it('survives a stream piped into a finished reply', async () => {
    const { res } = make({ method: 'HEAD' });
    res.send('x');
    Readable.from(['y', 'z']).pipe(res);
    await tick();
    expect(res.writableEnded).toBe(true);
  });

  it('lists the header names', () => {
    const { res } = make();
    res.setHeader('X-One', '1');
    res.setHeader('x-two', '2');
    expect(res.getHeaderNames()).toEqual(['x-one', 'x-two']);
  });

  it('ignores a second end() and refuses more headers', async () => {
    const { res } = make();
    res.send('x');
    res.end();
    expect(() => res.setHeader('a', 'b')).toThrow('after they are sent');
    expect(await (await res.response).text()).toBe('x');
  });

  it('calls the callback of end()', async () => {
    const { res } = make();
    let called = false;
    res.end('x', () => (called = true));
    await tick();
    expect(called).toBe(true);
    expect(await (await res.response).text()).toBe('x');
  });

  it('adds no Content-Type to a bare end()', async () => {
    const { res } = make();
    res.end('x');
    expect((await res.response).headers.has('content-type')).toBe(false);
  });

  it('honors the encoding of end()', async () => {
    const { res } = make();
    res.end('eA==', 'base64');
    expect(await (await res.response).text()).toBe('x');
  });

  it.each([204, 205, 304])('sends no body with %i', async (status) => {
    const { res } = make();
    res.status(status).send('x');
    expect((await res.response).body).toBeNull();
  });

  it('runs a writeHead() wrapper before the headers go out, as on-headers needs', async () => {
    const { res } = make();
    const writeHead = res.writeHead;
    res.writeHead = function (this: BunResponse, ...args: Parameters<typeof writeHead>) {
      this.setHeader('x-late', '1');
      return writeHead.apply(this, args);
    } as typeof writeHead;
    res.send('x');
    expect((await res.response).headers.get('x-late')).toBe('1');
  });

  it('keeps every header, repeated ones included', async () => {
    const { res } = make();
    res.setHeader('X-A', '1');
    res.appendHeader('Set-Cookie', 'a=1');
    res.appendHeader('Set-Cookie', 'b=2');
    res.send('x');
    const { headers } = await res.response;
    expect(headers.get('x-a')).toBe('1');
    expect(headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  });
});

@Controller()
class EchoController {
  @Post()
  echo(@Body() body: unknown) {
    return { body };
  }
  @Get('twice')
  twice(@Res() res: BunResponse) {
    res.send('x');
    res.send('y');
  }
  @Get('stream-after')
  streamAfter(@Req() req: BunRequest, @Res() res: BunResponse) {
    req.on('close', () => {});
    res.send(String(req.readable));
  }
}
@Module({ controllers: [EchoController] })
class EchoModule {}

describe('JSON bodies read from a socket', () => {
  let t: TestApp;
  let adapter: BunAdapter;
  beforeAll(async () => {
    t = await bootstrap(EchoModule, {
      adapter: { bodyLimit: 64 },
      configure: (_app, a) => void (adapter = a),
    });
  });
  afterAll(() => t.close());

  const post = (body: BodyInit, type: string) =>
    t.json('/', { method: 'POST', headers: { 'content-type': type }, body });

  // The socket path reads text, adapter.fetch() reads bytes: both must answer the same.
  const json = 'application/json';
  const cases: [string, string | Uint8Array<ArrayBuffer>, string][] = [
    ['an object', '{"a":"é"}', json],
    ['an array after spaces', '  [1,2]', json],
    ['a byte order mark', new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]), json],
    ['invalid UTF-8', new Uint8Array([0x5b, 0x22, 0xff, 0x22, 0x5d]), json],
    ['a primitive', '1', json],
    ['broken JSON', '{"a":', json],
    ['a charset', '{"a":"é"}', 'application/json; charset=UTF-8'],
    ['an unsupported charset', '{}', 'application/json; charset=koi8-r'],
    ['a +json type', '{"a":1}', 'application/vnd.api+json'],
    ['too many bytes', JSON.stringify({ a: 'x'.repeat(100) }), json],
  ];
  it.each(cases)('answers %s like adapter.fetch()', async (_, body, type) => {
    const headers = { 'content-type': type };
    const inProcess = await adapter.fetch(
      new Request('http://localhost/', {
        method: 'POST',
        headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
        body,
      }),
    );
    const socket = await post(body, type);
    expect(socket.body).toEqual(await inProcess.json());
    expect(socket.status).toBe(inProcess.status);
  });

  it('treats Content-Length: 0 as an empty object', async () => {
    const { port } = new URL(t.url);
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = connect(Number(port), '127.0.0.1', () =>
        socket.write(
          'POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: 0\r\n\r\n',
        ),
      );
      let data = '';
      socket.on('data', (chunk) => (data += chunk));
      socket.on('close', () => resolve(data));
      socket.on('error', reject);
    });
    expect(reply).toEndWith('{"body":{}}');
  });

  it('creates the request stream when a handler listens to it', async () => {
    expect(await (await t.fetch('/stream-after')).text()).toBe('true');
  });
});

describe('request and response hooks', () => {
  it('run when they are set after the adapter is built', async () => {
    const calls: string[] = [];
    const t = await bootstrap(EchoModule, {
      configure: (_app, adapter) => {
        adapter.setOnRequestHook((_req, _res, next) => {
          calls.push('request');
          next();
        });
        adapter.setOnResponseHook(() => void calls.push('response'));
      },
    });
    await (await t.fetch('/stream-after')).text();
    await tick();
    await t.close();
    expect(calls).toEqual(['request', 'response']);
  });
});

describe('a handler that replies twice', () => {
  it.each<[string, string, boolean]>([
    ['to a HEAD request', 'HEAD', false],
    ['behind a middleware that wraps writeHead()', 'GET', true],
  ])('leaves the server up %s', async (_, method, wrap) => {
    const t = await bootstrap(EchoModule, {
      configure: (app) => {
        if (!wrap) return;
        app.use((_req: unknown, res: BunResponse, next: () => void) => {
          const writeHead = res.writeHead;
          res.writeHead = function (this: BunResponse, ...args: Parameters<typeof writeHead>) {
            return writeHead.apply(this, args);
          } as typeof writeHead;
          next();
        });
      },
    });
    const first = await t.fetch('/twice', { method });
    expect(await first.text()).toBe(method === 'HEAD' ? '' : 'x');
    await tick();
    expect((await t.fetch('/stream-after')).status).toBe(200);
    await t.close();
  });
});

describe('parseQuery', () => {
  it('reads undecoded queries exactly as URLSearchParams does', () => {
    const alphabet = ['a', 'b', '=', '&', '?', '[', ']', ' ', '#', ';', '/', '%', '+', '%41', 'é'];
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 20_000; i++) {
      const text = Array.from({ length: random(12) }, () => alphabet[random(alphabet.length)]);
      const search = (random(2) ? '?' : '') + text.join('');
      const expected: Record<string, string | string[]> = {};
      const params = new URLSearchParams(search);
      for (const key of new Set(params.keys())) {
        const values = params.getAll(key);
        expected[key] = values.length === 1 ? values[0]! : values;
      }
      expect(parseQuery(search)).toEqual(expected);
    }
  });
});

describe('reading headers without building the map', () => {
  it('keeps an empty header as an empty string, as req.headers does', () => {
    const { req } = make({ headers: { 'x-empty': '' } });
    expect(headerOf(req, 'x-empty')).toBe('');
    expect(req.headers['x-empty']).toBe('');
  });

  it('sees no body behind a Content-Length that is not a number', () => {
    const { req } = make({ headers: { 'content-length': 'abc' } });
    expect(hasBody(req)).toBe(false);
  });
});

it('remembers a key of up to 100 characters and no longer', () => {
  let calls = 0;
  const get = memoize((key: string) => `${++calls}:${key.length}`);
  for (const length of [100, 100, 101, 101]) get('a'.repeat(length));
  expect(calls).toBe(3);
});
