import { describe, expect, test } from 'bun:test';
import { BunRequest, BunSocket, hasBody, stripPort, typeMatches } from '../src/request.js';

const mk = (path = '/a', init: RequestInit = {}) =>
  new BunRequest(new Request(`http://h.test${path}`, init));
const tick = () => Bun.sleep(5);
const fakeNative = (url: string) =>
  ({
    url,
    method: 'get',
    headers: new Headers(),
    signal: new AbortController().signal,
  }) as unknown as Request;

describe('BunSocket abort watching', () => {
  test('on/once("close") start watching the request abort; other events do not', async () => {
    for (const method of ['on', 'once'] as const) {
      const ac = new AbortController();
      const req = mk('/a', { signal: ac.signal });
      let closed = 0;
      req.socket[method]('data', () => {});
      ac.abort();
      await tick();
      expect(req.aborted).toBe(false);

      const ac2 = new AbortController();
      const req2 = mk('/a', { signal: ac2.signal });
      req2.socket[method]('close', () => closed++);
      ac2.abort();
      await tick();
      expect(req2.aborted).toBe(true);
      expect(closed).toBe(1);
    }
  });

  test('a socket without a request accepts close listeners', () => {
    const s = new BunSocket();
    s.on('close', () => {});
    s.once('close', () => {});
  });

  test('destroy flags the socket and emits close once', () => {
    const s = new BunSocket();
    let closes = 0;
    s.on('close', () => closes++);
    s.destroy();
    s.destroy();
    expect(s.destroyed).toBe(true);
    expect(closes).toBe(1);
  });
});

describe('BunRequest construction', () => {
  test('trustProxy defaults to off', () => {
    const req = mk('/a', {
      headers: { 'x-forwarded-for': '6.6.6.6', 'x-forwarded-proto': 'https' },
    });
    expect(req.ips).toEqual([]);
    expect(req.protocol).toBe('http');
  });

  test('path, search and url for a URL with and without a query', () => {
    expect(mk('/a').query).toEqual({});
    expect(mk('/a?x=1').query).toEqual({ x: '1' });
    expect(mk('/a?x=1').path).toBe('/a');
    expect(mk('/a?x=1').url).toBe('/a?x=1');
  });

  test('the custom query parser gets the query string without "?"', () => {
    const seen: string[] = [];
    const req = new BunRequest(new Request('http://h.test/a?x=1&y=2'), {
      querystringParser: (s) => (seen.push(s), { raw: s }),
    });
    expect(req.query).toEqual({ raw: 'x=1&y=2' });
    expect(seen).toEqual(['x=1&y=2']);
  });

  test('a URL with no path becomes "/" and its host is read from the URL', () => {
    const req = new BunRequest(fakeNative('http://example.com'));
    expect(req.path).toBe('/');
    expect(req.url).toBe('/');
    expect(req.host).toBe('example.com');
    expect(new BunRequest(fakeNative('http://example.com:8080/a?b')).host).toBe('example.com:8080');
    expect(new BunRequest(fakeNative('http://example.com:8080/a?b')).hostname).toBe('example.com');
  });
});

describe('protocol and secure', () => {
  const trusted = (url: string, headers: Record<string, string>) =>
    new BunRequest(new Request(url, { headers }), { trustProxy: true });

  test('an empty first X-Forwarded-Proto value wins over the URL scheme (as today)', () => {
    const req = trusted('https://h.test/', { 'x-forwarded-proto': ', https' });
    expect(req.protocol).toBe('http');
  });

  test('secure follows the protocol', () => {
    expect(new BunRequest(new Request('https://h.test/')).secure).toBe(true);
    expect(new BunRequest(new Request('http://h.test/')).secure).toBe(false);
    expect(new BunRequest(new Request('https://h.test/')).socket.encrypted).toBe(true);
  });
});

describe('get() / header()', () => {
  test('referer and referrer are interchangeable, any case', () => {
    const a = mk('/', { headers: { referrer: 'x' } });
    expect(a.get('Referer')).toBe('x');
    expect(a.get('referrer')).toBe('x');
    const b = mk('/', { headers: { referer: 'y' } });
    expect(b.get('referrer')).toBe('y');
    expect(b.header('Referer')).toBe('y');
  });

  test('an empty referer is returned as is, not replaced by referrer', () => {
    const req = mk('/', { headers: { referer: '', referrer: 'z' } });
    expect(req.get('referer')).toBe('');
  });

  test('other names look up their own header', () => {
    const req = mk('/', { headers: { 'x-foo': 'bar', referer: 'r' } });
    expect(req.get('X-Foo')).toBe('bar');
    expect(req.get('x-missing')).toBeUndefined();
  });
});

describe('is()', () => {
  const body = new Uint8Array([1]);
  test('null without a body, matching type with one', () => {
    expect(mk('/').is('json')).toBeNull();
    const req = mk('/', {
      method: 'POST',
      body: '{}',
      headers: { 'content-type': 'application/json' },
    });
    expect(req.is('json')).toBe('json');
    expect(req.is('html', 'application/json')).toBe('application/json');
    expect(req.is('html')).toBe(false);
  });

  test('a body with no Content-Type matches nothing', () => {
    expect(mk('/', { method: 'POST', body }).is('json')).toBe(false);
  });
});

describe('hasBody', () => {
  test('Transfer-Encoding means a body, from the native headers or the built map', () => {
    const req = mk('/', { headers: { 'transfer-encoding': 'chunked' } });
    expect(hasBody(req)).toBe(true);
    expect(req.headers).toBeDefined();
    expect(hasBody(req)).toBe(true);
  });
});

describe('bodyUsed', () => {
  test('false until the body is consumed', async () => {
    const req = mk('/', { method: 'POST', body: 'abc' });
    expect(req.bodyUsed).toBe(false);
    await req.native.text();
    expect(req.bodyUsed).toBe(true);
  });
});

describe('abort propagation', () => {
  test('watchAbort listens once, and only once, for the abort event', () => {
    const req = mk();
    const calls: unknown[][] = [];
    const orig = req.signal.addEventListener.bind(req.signal);
    req.signal.addEventListener = ((...a: unknown[]) => (
      calls.push(a),
      (orig as any)(...a)
    )) as any;
    req.watchAbort();
    req.watchAbort();
    expect(calls.length).toBe(1);
    expect(calls[0]![2]).toEqual({ once: true });
  });

  test('on/once of close and aborted watch; other events do not', () => {
    const watching = (fn: (r: BunRequest) => void) => {
      const req = mk();
      let n = 0;
      req.signal.addEventListener = (() => n++) as any;
      fn(req);
      return n;
    };
    expect(watching((r) => r.on('close', () => {}))).toBe(1);
    expect(watching((r) => r.on('aborted', () => {}))).toBe(1);
    expect(watching((r) => r.once('close', () => {}))).toBe(1);
    expect(watching((r) => r.once('aborted', () => {}))).toBe(1);
    expect(watching((r) => r.on('data', () => {}))).toBe(0);
    expect(watching((r) => r.once('end', () => {}))).toBe(0);
  });

  test('an already aborted signal marks the request on watch', () => {
    const ac = new AbortController();
    ac.abort();
    const req = mk('/a', { signal: ac.signal });
    req.watchAbort();
    expect(req.aborted).toBe(true);
  });

  test('markAborted flags, emits aborted and destroys the request without socket or response', () => {
    const req = mk();
    let emitted = 0;
    req.on('aborted', () => emitted++);
    req.markAborted();
    req.markAborted();
    expect(req.aborted).toBe(true);
    expect(req.destroyed).toBe(true);
    expect(emitted).toBe(1);
  });

  test('markAborted destroys the socket and a live response, not a dead one', () => {
    const req = mk();
    const socket = req.socket;
    let destroyed = 0;
    const res = { destroyed: false, destroy: () => destroyed++ };
    req.res = res as never;
    req.markAborted();
    expect(socket.destroyed).toBe(true);
    expect(destroyed).toBe(1);

    const req2 = mk();
    let again = 0;
    req2.res = { destroyed: true, destroy: () => again++ } as never;
    req2.markAborted();
    expect(again).toBe(0);
  });

  test('markAborted does not destroy a request that is already destroyed', () => {
    const req = mk();
    req.destroy();
    let destroys = 0;
    const orig = req.destroy.bind(req);
    req.destroy = ((...a: unknown[]) => (destroys++, (orig as any)(...a))) as any;
    req.markAborted();
    expect(destroys).toBe(0);
  });
});

describe('Readable body', () => {
  test('streams the body and marks the request complete', async () => {
    const req = mk('/', { method: 'POST', body: 'hello' });
    expect(req.complete).toBe(false);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('hello');
    expect(req.complete).toBe(true);
  });

  test('a request without a body ends empty', async () => {
    const req = mk('/');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    expect(chunks).toEqual([]);
  });
});

describe('stripPort', () => {
  test('hosts with and without port, IPv6 in brackets', () => {
    expect(stripPort('example.com:80')).toBe('example.com');
    expect(stripPort('example.com')).toBe('example.com');
    expect(stripPort('[::1]:3000')).toBe('[::1]');
    expect(stripPort('[::1]')).toBe('[::1]');
    expect(stripPort('[1::]:80')).toBe('[1::]');
    expect(stripPort(':80')).toBe('');
  });
});

describe('typeMatches', () => {
  test('short names', () => {
    expect(typeMatches('application/json', 'json')).toBe(true);
    expect(typeMatches('text/html', 'html')).toBe(true);
    expect(typeMatches('application/vnd.api+json', 'json')).toBe(true);
    expect(typeMatches('image/png', 'json')).toBe(false);
    expect(typeMatches('text/json', 'json')).toBe(true);
  });

  test('wildcards', () => {
    expect(typeMatches('application/json', 'application/*')).toBe(true);
    expect(typeMatches('text/html', 'application/*')).toBe(false);
    expect(typeMatches('text/html', '*/html')).toBe(true);
    expect(typeMatches('text/html', '*/json')).toBe(false);
    expect(typeMatches('application/vnd.api+json', 'application/*+json')).toBe(true);
    expect(typeMatches('application/json', 'application/*+json')).toBe(false);
    expect(typeMatches('application/json', 'application/xml')).toBe(false);
  });
});
