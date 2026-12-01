import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Module, Param, Query, Req, Res } from '@nestjs/common';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BunRequest } from '../src/request.js';
import { BunResponse } from '../src/response.js';
import { bootstrap, type TestApp } from './helpers.js';

type Probe = (res: any, req: any, q: Record<string, string>) => unknown;

let DIR = '';
let FILE = '';
const state: Record<string, any> = {};

const probes: Record<string, Probe> = {
  // an on-headers style wrapper around writeHead, called by end() before the commit
  hook: (res) => {
    const orig = res.writeHead;
    let calls = 0;
    res.writeHead = function (this: any, ...args: unknown[]) {
      calls++;
      const out = orig.apply(this, args);
      res.setHeader('x-seen', String(res._header));
      res.setHeader('x-calls', String(calls));
      return out;
    };
    res.end('ok');
  },
  append: (res) => {
    res.appendHeader('x-one', 'v');
    res.appendHeader('x-two', ['a', 'b']);
    res.appendHeader('x-empty', []);
    res.json({
      one: res.getHeader('x-one'),
      two: res.getHeader('x-two'),
      empty: res.getHeader('x-empty'),
    });
  },
  head: (res, _req, q) => {
    try {
      res.writeHead(Number(q.c));
    } catch {
      res.statusCode = 200;
      res.end('threw');
      return;
    }
    res.end('sent');
  },
  message: (res) => {
    res.writeHead(201, 'Made Up');
    res.end('x');
  },
  written: (res, _req, q) => {
    res.write(Buffer.alloc(Number(q.n), 'x'));
    res.end(`len=${res.writableLength}`);
  },
  chunked: (res) => {
    res.setHeader('Transfer-Encoding', 'chunked');
    res.end('hello');
  },
  empty: (res) => res.end(),
  status: (res) => {
    const out: Record<number, string> = {};
    for (const c of [99, 100, 999, 1000]) {
      try {
        res.status(c);
        out[c] = 'ok';
      } catch (e: any) {
        out[c] = e.name;
      }
    }
    res.statusCode = 200;
    res.json(out);
  },
  set: (res) => {
    res.set('X-Kind', 'text/plain');
    res.set('X-Zero', 0);
    res.json({ kind: res.getHeader('x-kind'), zero: res.getHeader('x-zero') });
  },
  vary: (res) => {
    const out: Record<string, unknown> = {};
    res.setHeader('Vary', 'Accept-Encoding');
    res.vary('Accept');
    out.append = res.getHeader('Vary');
    res.setHeader('Vary', '*');
    res.vary('Accept');
    out.star = res.getHeader('Vary');
    res.setHeader('Vary', 'accept');
    res.vary('Accept');
    out.same = res.getHeader('Vary');
    res.json(out);
  },
  redirect: (res, _req, q) => {
    if (q.mode === 'empty') res.redirect(301, '');
    else if (q.mode === 'none') res.redirect(301);
    else if (q.mode === 'status') res.redirect(307, '/y');
    else res.redirect('/x?a=<b>');
  },
  'send-u8': (res) => res.send(new Uint8Array([104, 105])),
  'send-buf': (res, _req, q) => {
    if (q.ct) res.setHeader('Content-Type', q.ct);
    res.send(Buffer.from('x'));
  },
  'send-value': (res, _req, q) => {
    const values: Record<string, unknown> = { num: 42, bool: true, obj: { a: 1 }, big: 5n };
    res.send(values[q.v!]);
  },
  'bun-file': (res) => res.sendBunFile(Bun.file(FILE)),
  'bun-file-length': (res) => {
    res.sendBunFile(Bun.file(FILE));
    state.length = res.getHeader('content-length');
  },
  'bun-file-wrapped': (res) => {
    const write = res.write.bind(res);
    state.wrapped = 0;
    res.write = (chunk: Buffer, ...rest: unknown[]) => {
      state.wrapped += chunk.length;
      return write(chunk, ...rest);
    };
    res.sendBunFile(Bun.file(FILE));
  },
  'bun-file-chunked': (res) => {
    res.setHeader('Transfer-Encoding', 'chunked');
    res.sendBunFile(Bun.file(FILE));
  },
  'file-next': (res, req) => {
    state.next = [];
    req.next = (err?: unknown) => state.next.push(err === undefined ? 'called' : 'error');
    res.sendFile(FILE, () => undefined);
    res.sendFile(FILE);
  },
  'file-error': (res) => {
    res.sendFile(join(DIR, 'missing.txt'), (err: any) => {
      state.fileError = {
        expose: err.expose,
        statusCode: err.statusCode,
        code: err.code,
        status: err.status,
      };
      res.status(200).end('done');
    });
  },
  'file-dot': (res, req) => {
    req.next = (err?: unknown) => {
      state.dot = err === undefined ? 'next()' : 'next(err)';
      res.end('x');
    };
    res.sendFile('.', { root: DIR });
  },
  'download-object': (res) => {
    state.dlObject = false;
    res.download(FILE, { headers: { 'X-Custom': 'yes', 'content-disposition': 'inline' } }, () => {
      state.dlObject = true;
    });
  },
  'download-name': (res) => {
    state.dlName = false;
    res.download(FILE, 'name.txt', () => {
      state.dlName = true;
    });
  },
  'download-headers': (res) => {
    res.download(FILE, 'name.txt', {
      headers: { 'X-Custom': 'yes', 'content-disposition': 'inline' },
    });
  },
  cookies: (res) => {
    res.cookie('a', 'b', { maxAge: 60000 });
    res.cookie('b', 'v', { path: '' });
    res.cookie('c', 'v', { sameSite: true });
    res.clearCookie('d');
    res.end();
  },
  'render-none': (res) => {
    try {
      res.render('v');
    } catch (e: any) {
      res.status(200).end(e.message);
    }
  },
  'render-none-callback': (res) => {
    res.render('v', {}, (err: Error) => res.status(200).end(err.message));
  },
  'render-fail': (res, req, q) => {
    req.next = undefined;
    res.viewRenderer = async () => {
      throw Object.assign(new Error('x'), q.status ? { status: Number(q.status) } : {});
    };
    res.render('v');
  },
  'maxage-empty': (res) => res.sendFile(FILE, { maxAge: '' }),
  'close-on': (res) => res.on('close', () => (state.closed = 'on')),
  'close-once': (res) => res.once('close', () => (state.closed = 'once')),
  // listens to `finish` only: a client that leaves must not mark the request aborted
  'finish-once': (res, req) => {
    res.once('finish', () => undefined);
    state.listening = true;
    req.native.signal.addEventListener('abort', () => (state.abortedSeen = req.aborted));
  },
  state: (res) => res.json(state),
};

@Controller('p')
class ProbeController {
  @Get(':name')
  run(
    @Param('name') name: string,
    @Query() q: Record<string, string>,
    @Req() req: any,
    @Res() res: any,
  ) {
    return probes[name]!(res, req, q);
  }
}
@Module({ controllers: [ProbeController] })
class ProbeModule {}

describe('BunResponse fields and branches', () => {
  let t: TestApp;
  let port: number;
  beforeAll(async () => {
    DIR = await mkdtemp(join(tmpdir(), 'bunnest-response-'));
    FILE = join(DIR, 'a.txt');
    await writeFile(FILE, 'hello');
    t = await bootstrap(ProbeModule);
    port = Number(new URL(t.url).port);
  });
  afterAll(() => t.close());

  const get = (name: string, query = '', init?: RequestInit) =>
    t.fetch(`/p/${name}${query ? `?${query}` : ''}`, init);
  const probeState = async () => (await get('state')).json() as Promise<Record<string, any>>;
  const raw = (path: string) =>
    new Promise<string>((resolve) => {
      let out = '';
      const socket = connect(port, '127.0.0.1');
      socket.on('error', () => undefined);
      socket.on('data', (c) => (out += c));
      socket.on('close', () => resolve(out));
      socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
    });

  it('shows the head as written to a writeHead wrapper that runs inside end()', async () => {
    const res = await get('hook');
    expect(res.headers.get('x-seen')).toBe('true');
    expect(res.headers.get('x-calls')).toBe('1');
  });

  it('keeps a single appended value a string and an array an array', async () => {
    expect(await (await get('append')).json()).toEqual({ one: 'v', two: ['a', 'b'], empty: [] });
  });

  it.each([100, 999])('accepts status %d in writeHead (Bun then answers 500)', async (c) => {
    const res = await get('head', `c=${c}`);
    expect(res.status).toBe(500);
  });

  it('accepts a status message in writeHead', async () => {
    const res = await get('message');
    expect(res.status).toBe(201);
  });

  it.each([
    [65536, 65536],
    [65537, 65537],
    [65535, 0],
    [1, 0],
  ])('write of %d bytes leaves %d queued in the Writable', async (n, queued) => {
    const text = await (await get('written', `n=${n}`)).text();
    expect(text.endsWith(`len=${queued}`)).toBe(true);
  });

  it('frames a handler-set Transfer-Encoding as chunked, not by length', async () => {
    const text = (await raw('/p/chunked')).toLowerCase();
    expect(text).toContain('transfer-encoding: chunked');
    expect(text).not.toContain('content-length');
  });

  it('answers a HEAD for an empty body with Content-Length 0', async () => {
    const res = await get('empty', '', { method: 'HEAD' });
    expect(res.headers.get('content-length')).toBe('0');
  });

  it('keeps the status message of writeHead on the Response handed to the caller', async () => {
    const res = await t.adapter.fetch(new Request(`${t.url}/p/message`));
    expect(res.status).toBe(201);
    expect(res.statusText).toBe('Made Up');
  });

  it('declares Content-Length 0 on an empty HEAD answer before Bun adds anything', async () => {
    const res = await t.adapter.fetch(new Request(`${t.url}/p/empty`, { method: 'HEAD' }));
    expect(res.headers.get('content-length')).toBe('0');
  });

  it('accepts status 100 and 999 and rejects 99 and 1000 in status()', async () => {
    expect(await (await get('status')).json()).toEqual({
      99: 'RangeError',
      100: 'ok',
      999: 'ok',
      1000: 'RangeError',
    });
  });

  it('leaves non-Content-Type values alone and keeps a zero', async () => {
    expect(await (await get('set')).json()).toEqual({ kind: 'text/plain', zero: '0' });
  });

  it('adds to Vary only when neither * nor the field is there', async () => {
    expect(await (await get('vary')).json()).toEqual({
      append: 'Accept-Encoding, Accept',
      star: '*',
      same: 'accept',
    });
  });

  describe('redirect', () => {
    const redirect = (query: string, accept?: string) =>
      get('redirect', query, { redirect: 'manual', headers: accept ? { accept } : {} });

    it('defaults to 302 and answers HTML with an escaped address', async () => {
      const res = await redirect('', 'text/html');
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/x?a=%3Cb%3E');
      expect(res.headers.get('content-type')).toStartWith('text/html');
      expect(await res.text()).toBe(
        '<!DOCTYPE html><head><title>Found</title></head>' +
          '<body><p>Found. Redirecting to /x?a=%3Cb%3E</p></body>',
      );
    });

    it('answers plain text, or an empty body for other types', async () => {
      const plain = await redirect('', 'text/plain');
      expect(plain.headers.get('content-type')).toStartWith('text/plain');
      expect(await plain.text()).toBe('Found. Redirecting to /x?a=%3Cb%3E');
      const json = await redirect('', 'application/json');
      expect(json.status).toBe(302);
      expect(await json.text()).toBe('');
    });

    it('takes an explicit status, an empty address and a missing address', async () => {
      expect((await redirect('mode=status')).status).toBe(307);
      const empty = await redirect('mode=empty');
      expect([empty.status, empty.headers.get('location')]).toEqual([301, '']);
      const none = await redirect('mode=none');
      expect([none.status, none.headers.get('location')]).toEqual([301, '/']);
    });
  });

  describe('send', () => {
    it('sends a Uint8Array as octet-stream bytes', async () => {
      const res = await get('send-u8');
      expect(res.headers.get('content-type')).toBe('application/octet-stream');
      expect(await res.text()).toBe('hi');
    });

    it('keeps a Content-Type set before sending a Buffer', async () => {
      const set = await get('send-buf', 'ct=image/png');
      expect(set.headers.get('content-type')).toBe('image/png');
      const unset = await get('send-buf');
      expect(unset.headers.get('content-type')).toBe('application/octet-stream');
    });

    it.each([
      ['num', '42', true],
      ['bool', 'true', true],
      ['obj', '{"a":1}', true],
      ['big', '5', false],
    ])('sends %s as %s (JSON: %p)', async (v, body, json) => {
      const res = await get('send-value', `v=${v}`);
      expect(await res.text()).toBe(body);
      expect(res.headers.get('content-type')?.startsWith('application/json') ?? false).toBe(json);
    });
  });

  describe('sendBunFile', () => {
    it('lets Bun answer a Range by default', async () => {
      const res = await get('bun-file', '', { headers: { range: 'bytes=0-1' } });
      expect(res.status).toBe(206);
      expect(await res.text()).toBe('he');
    });

    it('sets Content-Length from the file', async () => {
      expect(await (await get('bun-file-length')).text()).toBe('hello');
      expect((await probeState()).length).toBe('5');
    });

    it('routes the bytes through a write wrapped by middleware', async () => {
      expect(await (await get('bun-file-wrapped')).text()).toBe('hello');
      expect((await probeState()).wrapped).toBe(5);
    });

    it('sends the file itself when Transfer-Encoding was set', async () => {
      expect(await raw('/p/bun-file-chunked')).toContain('hello');
    });
  });

  describe('sendFile and download', () => {
    it('refuses an empty maxAge instead of reading it as 0', async () => {
      expect((await get('maxage-empty')).status).toBe(500);
    });

    it('does not call next after a successful sendFile', async () => {
      expect(await (await get('file-next')).text()).toBe('hello');
      await Bun.sleep(50);
      expect((await probeState()).next).toEqual([]);
    });

    it('reports a missing file as an exposed 404', async () => {
      await get('file-error');
      expect((await probeState()).fileError).toEqual({
        expose: true,
        statusCode: 404,
        code: 'ENOENT',
        status: 404,
      });
    });

    it('treats "." under a root as the directory, not as a dotfile', async () => {
      await get('file-dot');
      expect((await probeState()).dot).toBe('next()');
    });

    it('calls the callback given after an options object or a filename', async () => {
      expect(await (await get('download-object')).text()).toBe('hello');
      expect(await (await get('download-name')).text()).toBe('hello');
      await Bun.sleep(50);
      const s = await probeState();
      expect([s.dlObject, s.dlName]).toEqual([true, true]);
    });

    it('keeps custom headers but not a Content-Disposition of its own', async () => {
      const res = await get('download-headers');
      expect(res.headers.get('x-custom')).toBe('yes');
      expect(res.headers.get('content-disposition')).toBe('attachment; filename="name.txt"');
    });
  });

  it('writes the cookie attributes derived from maxAge, path, sameSite and clearCookie', async () => {
    const cookies = (await get('cookies')).headers.getSetCookie();
    const [a, b, c, d] = cookies as [string, string, string, string];
    const [head, maxAge, path, expires] = a.split('; ');
    expect([head, maxAge, path]).toEqual(['a=b', 'Max-Age=60', 'Path=/']);
    const wait = Date.parse(expires!.slice('Expires='.length)) - Date.now();
    expect(Math.abs(wait - 60000)).toBeLessThan(5000);
    // pinned: Express would leave the attribute out for an empty path
    expect(b).toBe('b=v; Path=');
    expect(c).toBe('c=v; Path=/; SameSite=Strict');
    expect(d).toBe('d=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  });

  describe('render', () => {
    it('refuses without a view engine, by throwing or through the callback', async () => {
      const message = 'No view engine configured. Call app.setViewEngine() first.';
      expect(await (await get('render-none')).text()).toBe(message);
      expect(await (await get('render-none-callback')).text()).toBe(message);
    });

    it('answers with the error status when the renderer fails and there is no next', async () => {
      expect((await get('render-fail', 'status=418')).status).toBe(418);
      expect((await get('render-fail')).status).toBe(500);
    });
  });

  it('destroys a streaming response whose body the client cancels, even one not linked to its request', async () => {
    const res = new BunResponse(new BunRequest(new Request('http://localhost/')));
    res.flushHeaders();
    await (await res.response).body!.cancel();
    expect(res.destroyed).toBe(true);
  });

  it('does not watch for a client that leaves when only finish is listened to', async () => {
    delete state.abortedSeen;
    delete state.listening;
    const controller = new AbortController();
    const pending = get('finish-once', '', { signal: controller.signal }).catch(() => undefined);
    for (let i = 0; i < 100 && !state.listening; i++) await Bun.sleep(5);
    controller.abort();
    await pending;
    for (let i = 0; i < 100 && state.abortedSeen === undefined; i++) await Bun.sleep(10);
    expect(state.abortedSeen).toBe(false);
  });

  it.each(['on', 'once'])(
    'stops the response when the client leaves and close was %s()',
    async (kind) => {
      delete state.closed;
      const controller = new AbortController();
      const pending = get(`close-${kind}`, '', { signal: controller.signal }).catch(
        () => undefined,
      );
      await Bun.sleep(100);
      controller.abort();
      await pending;
      await Bun.sleep(100);
      expect((await probeState()).closed).toBe(kind);
    },
  );
});
