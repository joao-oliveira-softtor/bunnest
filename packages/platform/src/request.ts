import { EventEmitter } from 'node:events';
import type { Server, SocketAddress } from 'bun';
import proxyAddr from 'proxy-addr';
import { LazyReadable } from './lazy-stream.js';
import type { BunResponse } from './response.js';
import { parseQuery } from './utils.js';

/** Minimal `net.Socket` stand-in: Nest's SSE support and some middleware poke at it. */
export class BunSocket extends EventEmitter {
  remoteAddress?: string;
  remotePort?: number;
  remoteFamily?: string;
  localPort?: number;
  encrypted = false;
  destroyed = false;

  constructor(private readonly request?: BunRequest) {
    super();
  }

  /** Listening for `'close'` is what SSE does to detect disconnects, so only then do we watch the abort signal. */
  override on(event: string | symbol, listener: (...args: any[]) => void): this {
    if (event === 'close') this.request?.watchAbort();
    return super.on(event, listener);
  }
  override once(event: string | symbol, listener: (...args: any[]) => void): this {
    if (event === 'close') this.request?.watchAbort();
    return super.once(event, listener);
  }
  override addListener(event: string | symbol, listener: (...args: any[]) => void): this {
    return this.on(event, listener);
  }

  setKeepAlive(): this {
    return this;
  }
  setNoDelay(): this {
    return this;
  }
  setTimeout(): this {
    return this;
  }
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
  destroy(): this {
    if (!this.destroyed) {
      this.destroyed = true;
      this.emit('close');
    }
    return this;
  }
}

export interface BunRequestInit {
  server?: Server<unknown> | null;
  /** `true` trusts every `X-Forwarded-*` header; a function decides per hop (see `proxy-addr`). */
  trustProxy?: boolean | ((addr: string, hop: number) => boolean);
  /** Replaces the flat query parser; receives the query string without `?`. */
  querystringParser?: (str: string) => Record<string, any>;
}

/**
 * Express-shaped request built from a Web `Request`. Extends `Readable` so
 * stream-based middleware (multipart parsers, etc.) can consume the body.
 *
 * Everything that is not needed on the hot path (`query`, `headers`, `socket`,
 * `ip`, `hostname`, the abort listener, the stream state) is computed lazily on first access.
 *
 * The underlying Web `Request` is exposed as `native` (not `raw`: Nest reads
 * `req.raw` as a Node `IncomingMessage` for SSE).
 */
export class BunRequest extends LazyReadable {
  readonly native: Request;
  readonly method: string;
  /** Path + query string, e.g. `/users?limit=5`. Same as `originalUrl` (no router mounting). */
  url: string;
  readonly originalUrl: string;
  readonly path: string;
  declare baseUrl: string;
  params: Record<string, string> = {};
  body: unknown = undefined;
  declare rawBody?: Buffer;
  declare readonly httpVersion: '1.1';
  declare readonly httpVersionMajor: 1;
  declare readonly httpVersionMinor: 1;
  /** Set by the router when a route was skipped only because a parameter exceeded `maxParamLength`. */
  declare paramTooLong?: boolean;
  declare aborted: boolean;
  declare complete: boolean;
  res?: BunResponse;
  /** The application, as far as Express's `req.app` goes: its `locals` (see `setLocal`). */
  app?: { locals: Record<string, unknown> };
  /** Set by third-party middleware (sessions, uploads). */
  declare session?: unknown;
  declare file?: unknown;
  declare files?: unknown;
  [key: string]: unknown;

  private readonly search: string;
  private readonly trustProxy: boolean | ((addr: string, hop: number) => boolean);
  private readonly querystringParser?: (str: string) => Record<string, any>;
  private readonly server: Server<unknown> | null;
  declare private streamReader: ReadableStreamDefaultReader<Uint8Array> | null;
  declare private abortWatched: boolean;
  /** `hasBody()` as the native headers tell it; unused once the header map is built. */
  declare private _hasBody?: boolean;
  declare private _query?: Record<string, any>;
  declare private _headers?: Record<string, string>;
  declare private _socket?: BunSocket;
  declare private _remote?: SocketAddress | null;

  constructor(native: Request, init: BunRequestInit = {}) {
    super();
    this.native = native;
    this.method = native.method.toUpperCase();
    this.trustProxy = init.trustProxy ?? false;
    this.querystringParser = init.querystringParser;
    this.server = init.server ?? null;

    // "scheme://host[:port]/path?query" → split without paying for `new URL()`.
    const full = native.url;
    const pathStart = full.indexOf('/', full.indexOf('//') + 2);
    const rest = pathStart === -1 ? '/' : full.slice(pathStart);
    const q = rest.indexOf('?');
    this.path = q === -1 ? rest : rest.slice(0, q);
    this.search = q === -1 ? '' : rest.slice(q);
    this.url = rest;
    this.originalUrl = rest;
  }

  get signal(): AbortSignal {
    return this.native.signal;
  }

  /** Express 5 "simple" query parsing, computed on first access. */
  get query(): Record<string, any> {
    return (this._query ??= this.querystringParser
      ? this.querystringParser(this.search.slice(1))
      : parseQuery(this.search));
  }

  /** Lower-cased header map, built on first access. */
  get headers(): Record<string, string> {
    if (!this._headers) {
      const headers: Record<string, string> = {};
      this.native.headers.forEach((value, key) => {
        headers[key] = value;
      });
      this._headers = headers;
    }
    return this._headers;
  }

  get ips(): string[] {
    const trust = this.trustProxy;
    if (typeof trust === 'function')
      return proxyAddr
        .all(this as never, trust)
        .toReversed()
        .slice(0, -1);
    const forwarded = trust ? this.headers['x-forwarded-for'] : undefined;
    return forwarded
      ? forwarded
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  }

  get ip(): string | undefined {
    const trust = this.trustProxy;
    if (typeof trust === 'function') return proxyAddr(this as never, trust);
    return this.ips[0] ?? this.remote?.address;
  }

  /** Whether `X-Forwarded-*` headers count: always with `true`, when the socket peer is trusted with a function. */
  private get trustsForwarded(): boolean {
    const trust = this.trustProxy;
    if (typeof trust !== 'function') return trust;
    // As Express: the socket address, `undefined` without a socket (adapter.fetch).
    return trust(this.remote?.address as string, 0);
  }

  get protocol(): 'http' | 'https' {
    const raw = this.trustsForwarded ? this.headers['x-forwarded-proto'] : undefined;
    const proto =
      (raw ? raw.split(',')[0]?.trim() : undefined) ??
      (this.native.url.startsWith('https:') ? 'https' : 'http');
    return proto.toLowerCase() === 'https' ? 'https' : 'http';
  }

  get secure(): boolean {
    return this.protocol === 'https';
  }

  get host(): string {
    const raw = this.trustsForwarded ? this.headers['x-forwarded-host'] : undefined;
    return (
      (raw ? raw.split(',')[0]?.trim() : undefined) ??
      this.headers['host'] ??
      hostOf(this.native.url)
    );
  }

  get hostname(): string {
    return stripPort(this.host);
  }

  get socket(): BunSocket {
    if (!this._socket) {
      const socket = new BunSocket(this);
      const remote = this.remote;
      socket.remoteAddress = remote?.address;
      socket.remotePort = remote?.port;
      socket.remoteFamily = remote?.family;
      socket.encrypted = this.secure;
      this._socket = socket;
    }
    return this._socket;
  }

  private get remote(): SocketAddress | null {
    if (this._remote === undefined) this._remote = this.server?.requestIP(this.native) ?? null;
    return this._remote;
  }

  /** Express `req.get()` / `req.header()`: case-insensitive header lookup. */
  get(name: string): string | undefined {
    const key = name.toLowerCase();
    if (key === 'referer' || key === 'referrer') {
      return this.headers['referer'] ?? this.headers['referrer'];
    }
    return this.headers[key];
  }

  header(name: string): string | undefined {
    return this.get(name);
  }

  /** Express `req.is()`: does the Content-Type match? Returns `null` when there is no body. */
  is(...types: string[]): string | false | null {
    if (!hasBody(this)) return null;
    const contentType = mime(this.headers['content-type']);
    if (!contentType) return false;
    for (const t of types.flat()) {
      if (typeMatches(contentType, t)) return t;
    }
    return false;
  }

  /** Whether the body has already been consumed (by a parser or the stream). */
  get bodyUsed(): boolean {
    return this.native.bodyUsed || this.streamReader !== null;
  }

  /** Start propagating client aborts to `socket`, this stream and the response. Idempotent. */
  watchAbort(): void {
    if (this.abortWatched) return;
    this.abortWatched = true;
    if (this.signal.aborted) return this.markAborted();
    this.signal.addEventListener('abort', () => this.markAborted(), { once: true });
  }

  override on(event: string | symbol, listener: (...args: any[]) => void): this {
    if (event === 'close' || event === 'aborted') this.watchAbort();
    return super.on(event, listener);
  }

  override once(event: string | symbol, listener: (...args: any[]) => void): this {
    if (event === 'close' || event === 'aborted') this.watchAbort();
    return super.once(event, listener);
  }

  markAborted(): void {
    if (this.aborted) return;
    this.aborted = true;
    this._socket?.destroy();
    this.emit('aborted');
    if (!this.destroyed) this.destroy();
    if (this.res && !this.res.destroyed) this.res.destroy();
  }

  override _read(): void {
    if (!this.native.body) {
      this.push(null);
      return;
    }
    this.streamReader ??= this.native.body.getReader();
    this.streamReader.read().then(
      ({ done, value }) => {
        if (done) {
          this.complete = true;
          this.push(null);
        } else {
          this.push(Buffer.from(value));
        }
      },
      (err) => this.destroy(err),
    );
  }
}

// Starting values of the fields most requests never write. On the prototype (hence `declare` in the
// class, which emits no field) they cost nothing per request; a write creates the own property.
Object.assign(BunRequest.prototype, {
  baseUrl: '',
  httpVersion: '1.1',
  httpVersionMajor: 1,
  httpVersionMinor: 1,
  aborted: false,
  complete: false,
  streamReader: null,
  abortWatched: false,
});

function hostOf(url: string): string {
  const start = url.indexOf('//') + 2;
  const end = url.indexOf('/', start);
  return end === -1 ? url.slice(start) : url.slice(start, end);
}

export function stripPort(host: string): string {
  const off = host[0] === '[' ? host.indexOf(']') + 1 : 0;
  const i = host.indexOf(':', off);
  return i === -1 ? host : host.slice(0, i);
}

/** One request header, without building the whole `req.headers` map for it. */
export function headerOf(req: BunRequest, name: string): string | undefined {
  // A middleware may have edited the built header map, so it wins.
  const built = req['_headers'];
  return built ? built[name] : (req.native.headers.get(name) ?? undefined);
}

export function hasBody(req: BunRequest): boolean {
  if (req['_headers']) return detectBody(req);
  return (req['_hasBody'] ??= detectBody(req));
}

function detectBody(req: BunRequest): boolean {
  const len = headerOf(req, 'content-length');
  if (len != null && !Number.isNaN(Number(len))) return true; // type-is: Content-Length: 0 is a body
  if (headerOf(req, 'transfer-encoding') != null) return true;
  if (len != null) return false;
  // In-process requests (adapter.fetch) carry no Content-Length; trust the Web Request.
  return req.native.body !== null;
}

/** Strip parameters from a Content-Type value. */
export function mime(contentType: string | undefined): string | undefined {
  if (!contentType) return undefined;
  return contentType.split(';')[0]!.trim().toLowerCase();
}

/** `type-is`-style matching: `json`, `application/json`, wildcard subtypes, `+json` suffixes. */
export function typeMatches(actual: string, expected: string): boolean {
  const e = expected.toLowerCase();
  if (e === actual) return true;
  if (!e.includes('/')) {
    if (e.startsWith('+')) return actual.endsWith(e);
    return actual === `application/${e}` || actual === `text/${e}` || actual.endsWith(`+${e}`);
  }
  const [et, es] = e.split('/') as [string, string];
  const [at, as] = actual.split('/') as [string, string];
  if (et !== '*' && et !== at) return false;
  if (es === '*') return true;
  if (es.startsWith('*+')) return as.endsWith(es.slice(1));
  return es === as;
}
