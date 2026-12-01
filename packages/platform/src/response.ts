import { stat } from 'node:fs/promises';
import { isAbsolute, join, normalize, resolve as resolvePath, sep } from 'node:path';
import { pipeline, Readable, Writable } from 'node:stream';
import { HttpException } from '@nestjs/common';
import type { BunFile } from 'bun';
import type { BunRequest } from './request.js';
import type { NextFunction } from './router.js';
import { contentDisposition, sendStat, type SendOptions } from './send.js';
import {
  escapeHtml,
  isObject,
  lookupType,
  negotiateRedirectType,
  normalizeContentType,
  statusText,
} from './utils.js';

export interface CookieOptions {
  maxAge?: number;
  expires?: Date;
  path?: string;
  domain?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: boolean | 'lax' | 'strict' | 'none';
  partitioned?: boolean;
  priority?: 'low' | 'medium' | 'high';
  encode?: (value: string) => string;
}

export type SendFileOptions = SendOptions & {
  root?: string;
  headers?: Record<string, string>;
  dotfiles?: 'allow' | 'deny' | 'ignore';
};

type FileError = Error & { status: number; code?: string };
const UP_PATH = /(?:^|[\\/])\.\.(?:[\\/]|$)/;
const NOT_FOUND_CODES = new Set(['ENOENT', 'ENAMETOOLONG', 'ENOTDIR']);

/** The error `sendFile` reports: Nest's own `HttpException`, plus the `send`/`http-errors` fields. */
function fileError(status: number, code?: string): FileError {
  return Object.assign(new HttpException(statusText(status), status), {
    code,
    statusCode: status,
    expose: true,
  }) as unknown as FileError;
}

type HeaderValue = string | string[];
type Mode = 'idle' | 'buffered' | 'streaming';

const EMPTY_STATUSES = new Set([204, 205, 304]);
/** Bytes queued for the socket before `_write` holds its callback (backpressure). */
const STREAM_HWM = 64 * 1024;

/**
 * Express-shaped response that implements the `node:stream` Writable
 * interface (Bun's native implementation of it; no Node runtime involved) and
 * resolves into a Web `Response` that `Bun.serve` sends. Nest's core pipes its
 * SSE stream and `StreamableFile` into the response with `stream.pipe()`,
 * which is why the response must speak that interface.
 *
 * Two paths:
 * - `end(body)` with no prior write → the whole body is buffered and sent as
 *   one fixed-length `Response` (the common case).
 * - `write()` / `writeHead()` / `flushHeaders()` → headers are committed and
 *   the body becomes a `ReadableStream`; every later write is enqueued. This
 *   is what SSE and `StreamableFile` use.
 */
export class BunResponse extends Writable {
  statusCode = 200;
  statusMessage = '';
  locals: Record<string, unknown> = {};
  readonly req: BunRequest;
  /** Resolves once headers are committed (streaming) or the body is complete (buffered). */
  readonly response: Promise<Response>;
  [key: string]: unknown;

  private readonly headerMap = new Map<string, { name: string; value: HeaderValue }>();
  private mode: Mode = 'idle';
  private committed = false;
  private chunks: Buffer[] = [];
  private controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  private resolveResponse!: (response: Response) => void;
  private fileBody: BunFile | null = null;
  private noRanges = false;
  /** Callback of the last write, held until the socket has read what is queued. */
  private pendingWrite: (() => void) | null = null;

  constructor(req: BunRequest) {
    super({ decodeStrings: true });
    this.req = req;
    this.response = new Promise((resolve) => {
      this.resolveResponse = resolve;
    });
  }

  /** Watching `'close'` means the caller cares about disconnects, so start propagating aborts. */
  override on(event: string | symbol, listener: (...args: any[]) => void): this {
    if (event === 'close') this.req.watchAbort();
    return super.on(event, listener);
  }

  override once(event: string | symbol, listener: (...args: any[]) => void): this {
    if (event === 'close') this.req.watchAbort();
    return super.once(event, listener);
  }

  // ---- Node ServerResponse surface -----------------------------------------

  get headersSent(): boolean {
    return this.committed;
  }

  private headWritten = false;

  /** Node holds the header block or `null`; express-session and on-headers only test truthiness. */
  get _header(): boolean {
    return this.headWritten || this.committed;
  }

  /** Goes through `this.writeHead` so a wrapper installed by on-headers sees it. */
  _implicitHeader(): void {
    this.writeHead(this.statusCode);
  }

  /** Node's deprecated alias, still read by some middleware. */
  get finished(): boolean {
    return this.writableFinished;
  }

  setHeader(name: string, value: HeaderValue | number): this {
    this.assertHeadersNotSent();
    assertHeaderName(name);
    assertHeaderValue(name, value);
    const key = name.toLowerCase();
    this.headerMap.set(key, {
      name,
      value: Array.isArray(value) ? value.map(String) : String(value),
    });
    return this;
  }

  getHeader(name: string): HeaderValue | undefined {
    return this.headerMap.get(name.toLowerCase())?.value;
  }

  getHeaders(): Record<string, HeaderValue> {
    const out: Record<string, HeaderValue> = {};
    for (const [key, { value }] of this.headerMap) out[key] = value;
    return out;
  }

  getHeaderNames(): string[] {
    return [...this.headerMap.keys()];
  }

  hasHeader(name: string): boolean {
    return this.headerMap.has(name.toLowerCase());
  }

  removeHeader(name: string): void {
    this.assertHeadersNotSent();
    this.headerMap.delete(name.toLowerCase());
  }

  appendHeader(name: string, value: HeaderValue): this {
    this.assertHeadersNotSent();
    assertHeaderName(name);
    assertHeaderValue(name, value);
    const key = name.toLowerCase();
    const existing = this.headerMap.get(key);
    const incoming = Array.isArray(value) ? value : [value];
    if (!existing) {
      this.headerMap.set(key, { name, value: incoming.length === 1 ? incoming[0]! : incoming });
    } else {
      const current = Array.isArray(existing.value) ? existing.value : [existing.value];
      existing.value = [...current, ...incoming];
    }
    return this;
  }

  writeHead(
    statusCode: number,
    statusMessage?: string | Record<string, HeaderValue>,
    headers?: Record<string, HeaderValue>,
  ): this {
    if (typeof statusMessage === 'object') {
      headers = statusMessage;
      statusMessage = undefined;
    }
    const original = statusCode;
    statusCode |= 0;
    if (statusCode < 100 || statusCode > 999) {
      throw Object.assign(new RangeError(`Invalid status code: ${original}`), {
        code: 'ERR_HTTP_INVALID_STATUS_CODE',
      });
    }
    this.statusCode = statusCode;
    if (statusMessage && /[^\t\x20-\x7e\x80-\xff]/.test(statusMessage)) {
      throw Object.assign(
        new TypeError(`Invalid character in statusMessage: ${JSON.stringify(statusMessage)}`),
        {
          code: 'ERR_INVALID_CHAR',
        },
      );
    }
    if (statusMessage) this.statusMessage = statusMessage;
    if (headers) for (const [name, value] of Object.entries(headers)) this.setHeader(name, value);
    this.headWritten = true;
    // inside a whole-body `end()` the commit waits for `_final`, which knows the Content-Length
    if (this.mode !== 'buffered') this.flushHeaders();
    return this;
  }

  /** Commit headers now and switch to streaming mode. */
  flushHeaders(): void {
    if (this.committed) return;
    this.mode = 'streaming';
    this.req.watchAbort(); // a streaming producer must stop when the client goes away
    const stream = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.controller = controller;
        },
        pull: () => {
          this.releaseWrite();
        },
        cancel: () => {
          this.controller = null;
          this.releaseWrite();
          this.req.markAborted();
          if (!this.destroyed) this.destroy();
        },
      },
      { highWaterMark: STREAM_HWM, size: (chunk) => chunk!.byteLength },
    );
    this.commit(this.isBodyless() ? null : stream);
  }

  // ---- Writable internals -----------------------------------------------------

  override write(chunk: any, encoding?: any, cb?: any): boolean {
    if (this.mode === 'idle') {
      if (this.headWritten) this.flushHeaders();
      else this._implicitHeader();
    }
    return super.write(chunk, encoding, cb);
  }

  override end(chunk?: any, encoding?: any, cb?: any): this {
    if (this.mode === 'idle') {
      this.mode = 'buffered';
      if (!this.headWritten) this.writeHead(this.statusCode); // lets on-headers listeners run before commit
    }
    return super.end(chunk, encoding, cb);
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    if (this.mode === 'buffered') {
      this.chunks.push(chunk);
    } else if (this.controller) {
      try {
        this.controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      } catch (error) {
        return callback(error as Error);
      }
      // A full queue holds the callback, so the Writable fills up and the producer sees `false`
      if (this.controller.desiredSize! <= 0 && !this.isBodyless()) this.pendingWrite = callback;
      else callback();
      return;
    }
    callback();
  }

  private releaseWrite(): void {
    const callback = this.pendingWrite;
    this.pendingWrite = null;
    callback?.();
  }

  override _final(callback: (error?: Error | null) => void): void {
    if (this.mode === 'streaming') {
      const controller = this.controller;
      const close = () => {
        try {
          controller?.close();
        } catch {
          // stream already cancelled by the client
        }
      };
      // Bun sends Content-Length for a stream that ends in the turn it was written, and drops
      // the Transfer-Encoding the handler asked for
      if (this.hasHeader('Transfer-Encoding')) setImmediate(close);
      else close();
      this.controller = null;
    } else {
      const body =
        this.fileBody ?? (this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks));
      this.chunks = [];
      // Bun answers Range itself for any body it knows is a file; a piped stream it does not
      const wire =
        this.noRanges && !this.isBodyless()
          ? this.fileBody!.stream().pipeThrough(new TransformStream())
          : this.hasHeader('Transfer-Encoding') && !this.isBodyless() && !this.fileBody
            ? chunkedBody(body as Buffer)
            : body;
      this.commit(this.isBodyless() ? null : (wire as unknown as BodyInit), body);
    }
    callback();
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    if (this.controller) {
      try {
        // error() so a client sees an incomplete body, not a clean end, when the response is cut
        if (this.writableFinished) this.controller.close();
        else {
          // a turn later: error() drops a chunk Bun has taken but not yet written to the socket
          const controller = this.controller;
          setTimeout(() => {
            try {
              controller.error(error ?? new Error('aborted'));
            } catch {
              // already closed
            }
          }, 0);
        }
      } catch {
        // already closed
      }
      this.controller = null;
    }
    this.releaseWrite();
    if (!this.committed) {
      // Client went away before anything was sent; release the pending fetch.
      this.commit(null);
    }
    callback(error);
  }

  private commit(body: BodyInit | null, bufferedBody?: Buffer | BunFile): void {
    if (this.committed) return;
    this.committed = true;
    try {
      const headers = new Headers();
      for (const { name, value } of this.headerMap.values()) {
        if (Array.isArray(value)) for (const v of value) headers.append(name, v);
        else headers.set(name, value);
      }
      if (this.req.method === 'HEAD' && bufferedBody && !headers.has('content-length')) {
        const size = 'size' in bufferedBody ? bufferedBody.size : bufferedBody.byteLength;
        headers.set('content-length', String(size));
      }
      this.resolveResponse(
        new Response(body, {
          status: this.statusCode,
          statusText: this.statusMessage || undefined,
          headers,
        }),
      );
    } catch {
      // Bun's Response rejects statuses outside 200-599 (except 101), which Express would send.
      try {
        if (body instanceof ReadableStream) void body.cancel().catch(() => {});
      } catch {}
      this.resolveResponse(new Response('Internal Server Error', { status: 500 }));
    }
  }

  private isBodyless(): boolean {
    return this.req.method === 'HEAD' || EMPTY_STATUSES.has(this.statusCode);
  }

  private assertHeadersNotSent(): void {
    if (this.committed) {
      const err = new Error('Cannot set headers after they are sent to the client');
      (err as Error & { code: string }).code = 'ERR_HTTP_HEADERS_SENT';
      throw err;
    }
  }

  // ---- Express surface ----------------------------------------------------------

  status(code: number): this {
    if (!Number.isInteger(code)) throw new TypeError(`Invalid status code: ${String(code)}`);
    if (code < 100 || code > 999) {
      throw new RangeError(
        `Invalid status code: ${code}. Status code must be greater than 99 and less than 1000.`,
      );
    }
    this.statusCode = code;
    return this;
  }

  sendStatus(code: number): this {
    this.statusCode = code;
    this.type('txt');
    return this.send(statusText(code));
  }

  /** Express `res.set()`: like `setHeader`, but adds `charset=utf-8` to text-like Content-Types. */
  set(field: string | Record<string, HeaderValue | number>, value?: HeaderValue | number): this {
    if (typeof field === 'object') {
      for (const [name, v] of Object.entries(field)) this.set(name, v);
      return this;
    }
    if (field.toLowerCase() === 'content-type' && typeof value === 'string') {
      return this.setHeader(field, normalizeContentType(value));
    }
    return this.setHeader(field, value ?? '');
  }

  header(field: string | Record<string, HeaderValue | number>, value?: HeaderValue | number): this {
    return this.set(field, value);
  }

  get(field: string): HeaderValue | undefined {
    return this.getHeader(field);
  }

  append(field: string, value: HeaderValue): this {
    return this.appendHeader(field, value);
  }

  type(type: string): this {
    return this.set('Content-Type', lookupType(type));
  }

  contentType(type: string): this {
    return this.type(type);
  }

  vary(field: string): this {
    if (!field) throw new TypeError('field argument is required');
    // as vary@1.1.2: every comma-separated item must be a token, empty ones included
    if (!field.split(',').every((f) => TOKEN.test(f.trim()))) {
      throw new TypeError('field argument contains an invalid header name');
    }
    const current = this.getHeader('Vary');
    if (!current) return this.setHeader('Vary', field);
    const list = String(current)
      .split(',')
      .map((s) => s.trim().toLowerCase());
    if (list.includes('*') || list.includes(field.toLowerCase())) return this;
    return this.setHeader('Vary', `${current}, ${field}`);
  }

  location(url: string): this {
    return this.setHeader('Location', encodeUrl(url));
  }

  redirect(url: string): void;
  redirect(status: number, url: string): void;
  redirect(statusOrUrl: number | string, maybeUrl?: string): void {
    const status = typeof statusOrUrl === 'number' ? statusOrUrl : 302;
    const url = typeof statusOrUrl === 'number' ? (maybeUrl ?? '/') : statusOrUrl;
    const address = String(this.location(url).getHeader('Location'));
    const note = `${statusText(status)}. Redirecting to `;
    const type = negotiateRedirectType(this.req.headers.accept);
    this.vary('Accept');
    this.statusCode = status;
    if (type === 'text/html') {
      this.type('html');
      this.send(
        `<!DOCTYPE html><head><title>${statusText(status)}</title></head>` +
          `<body><p>${note}${escapeHtml(address)}</p></body>`,
      );
    } else if (type) {
      this.type('txt');
      this.send(note + address);
    } else this.end('');
  }

  json(body: unknown): this {
    if (!this.hasHeader('Content-Type')) this.set('Content-Type', 'application/json');
    return this.send(JSON.stringify(body));
  }

  jsonp(body: unknown): this {
    return this.json(body);
  }

  send(body?: unknown): this {
    if (body === undefined || body === null) {
      this.end();
      return this;
    }
    if (typeof body === 'string') {
      if (!this.hasHeader('Content-Type')) this.set('Content-Type', 'text/html');
      this.end(body);
      return this;
    }
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
      if (!this.hasHeader('Content-Type'))
        this.setHeader('Content-Type', 'application/octet-stream');
      this.end(Buffer.isBuffer(body) ? body : Buffer.from(body));
      return this;
    }
    if (isObject(body) || typeof body === 'number' || typeof body === 'boolean') {
      return this.json(body);
    }
    this.end(String(body));
    return this;
  }

  /** Zero-copy send of a `Bun.file()`; sets Content-Type/Length from the file. */
  sendBunFile(file: BunFile, noRanges = false): this {
    if (!this.hasHeader('Content-Type') && file.type) this.setHeader('Content-Type', file.type);
    if (!this.hasHeader('Content-Length')) this.setHeader('Content-Length', String(file.size));
    // a middleware that wrapped end/write (express-session, compression) must see the bytes
    if (Object.hasOwn(this, 'end') || Object.hasOwn(this, 'write')) {
      if (this.req.method === 'HEAD') this.end();
      else pipeline(Readable.fromWeb(file.stream() as never), this, () => {});
      return this;
    }
    this.fileBody = file;
    this.noRanges = noRanges;
    this.end();
    return this;
  }

  /**
   * Express `res.sendFile`: ranges, conditional requests and path protection as in `send`.
   * Errors go to `callback`, or to the request's `next` (a directory falls through as not found).
   */
  sendFile(
    path: string,
    options?: SendFileOptions | ((err?: Error) => void),
    callback?: (err?: Error) => void,
  ): void {
    if (typeof options === 'function') [callback, options] = [options, undefined];
    const opts = options ?? {};
    if (!path) throw new TypeError('path argument is required to res.sendFile');
    if (typeof path !== 'string') throw new TypeError('path must be a string to res.sendFile');
    if (!opts.root && !isAbsolute(path))
      throw new TypeError('path must be absolute or specify root to res.sendFile');

    const next = this.req.next as NextFunction | undefined;
    const fail = (err: unknown) => {
      if (next) return next(err);
      if (!this.headersSent) this.status((err as { status?: number }).status ?? 500).end();
    };
    const finish = (err?: FileError) => {
      if (callback) {
        try {
          const result = callback(err) as unknown;
          if (result instanceof Promise) result.catch(fail);
        } catch (thrown) {
          fail(thrown);
        }
      } else if (err?.code === 'EISDIR' && next) next();
      else if (err) fail(err);
    };

    void (async () => {
      if (path.includes('\0')) return finish(fileError(400));
      let target: string;
      let parts: string[];
      if (opts.root) {
        const relative = normalize('.' + sep + path);
        if (UP_PATH.test(relative)) return finish(fileError(403));
        parts = relative.split(sep);
        target = normalize(join(opts.root, relative));
      } else {
        if (UP_PATH.test(path)) return finish(fileError(403));
        parts = normalize(path).split(sep);
        target = resolvePath(path);
      }
      const dotfiles = opts.dotfiles ?? 'ignore';
      if (dotfiles !== 'allow' && parts.some((p) => p.length > 1 && p.startsWith('.'))) {
        return finish(fileError(dotfiles === 'deny' ? 403 : 404));
      }
      let info;
      try {
        info = await stat(target);
      } catch (e) {
        const code = (e as { code?: string }).code;
        return finish(fileError(NOT_FOUND_CODES.has(code ?? '') ? 404 : 500, code));
      }
      if (info.isDirectory()) return finish(fileError(404, 'EISDIR'));
      if (opts.headers) this.set(opts.headers);
      const sent = sendStat(this.req, this, target, info, { ...opts, maxAge: opts.maxAge ?? 0 });
      finish(sent ? undefined : fileError(416));
    })().catch(fail);
  }

  /** Express `res.download`: `sendFile` with `Content-Disposition: attachment`. */
  download(
    path: string,
    filename?: string | SendFileOptions | ((err?: Error) => void),
    options?: SendFileOptions | ((err?: Error) => void),
    callback?: (err?: Error) => void,
  ): void {
    let name: string | undefined;
    let opts: SendFileOptions = {};
    if (typeof filename === 'function') callback = filename;
    else if (typeof filename === 'object') {
      opts = filename;
      if (typeof options === 'function') callback = options;
    } else {
      name = filename;
      if (typeof options === 'function') callback = options;
      else opts = options ?? {};
    }
    const headers: Record<string, string> = {
      'Content-Disposition': contentDisposition(name || path),
    };
    for (const [key, value] of Object.entries(opts.headers ?? {})) {
      if (key.toLowerCase() !== 'content-disposition') headers[key] = value;
    }
    this.sendFile(opts.root ? path : resolvePath(path), { ...opts, headers }, callback);
  }

  cookie(name: string, value: string | object, options: CookieOptions = {}): this {
    const val = typeof value === 'object' ? `j:${JSON.stringify(value)}` : String(value);
    const opts = { ...options };
    if (opts.maxAge != null && opts.expires === undefined) {
      const maxAge = opts.maxAge - 0; // Express coerces numeric strings
      if (!isNaN(maxAge)) {
        opts.expires = new Date(Date.now() + maxAge);
        opts.maxAge = Math.floor(maxAge / 1000);
      }
    }
    return this.appendHeader('Set-Cookie', serializeCookie(name, val, opts));
  }

  clearCookie(name: string, options: CookieOptions = {}): this {
    return this.cookie(name, '', {
      path: '/',
      ...options,
      expires: new Date(1),
      maxAge: undefined,
    });
  }

  /** Attaches a `render` implementation; installed by the adapter when a view engine is set. */
  render(
    view: string,
    options?: object,
    callback?: (err: Error | null, html?: string) => void,
  ): void {
    const renderer = this.viewRenderer;
    if (!renderer) {
      const err = new Error('No view engine configured. Call app.setViewEngine() first.');
      if (callback) return callback(err);
      throw err;
    }
    void renderer(view, options ?? {}).then(
      (html) => {
        if (callback) return callback(null, html);
        this.type('html').send(html);
      },
      (err) => {
        if (callback) return callback(err);
        const next = this.req.next as NextFunction | undefined;
        if (next) return next(err);
        if (!this.headersSent) this.status((err as { status?: number }).status ?? 500).end();
      },
    );
  }

  /** @internal set by the adapter */
  viewRenderer?: (view: string, options: object) => Promise<string>;
}

/** RFC 9110 token, what Node accepts as a header name. */
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function assertHeaderName(name: string): void {
  if (!TOKEN.test(name)) {
    throw Object.assign(new TypeError(`Header name must be a valid HTTP token ["${name}"]`), {
      code: 'ERR_INVALID_HTTP_TOKEN',
    });
  }
}

/** Node's `res.setHeader` throws for a value with a character outside `\t\x20-\x7e\x80-\xff`. */
function assertHeaderValue(name: string, value: HeaderValue | number): void {
  for (const v of Array.isArray(value) ? value : [value]) {
    if (/[^\t\x20-\x7e\x80-\xff]/.test(String(v))) {
      throw Object.assign(new TypeError(`Invalid character in header content ["${name}"]`), {
        code: 'ERR_INVALID_CHAR',
      });
    }
  }
}

function encodeUrl(url: string): string {
  return url.replace(/[^\x21-\x7E]|[<>"`{}|\\^]/g, (c) => encodeURIComponent(c));
}

// RFC 6265 grammar, copied from cookie@0.7.2 (what Express uses).
const cookieNameRegExp = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const cookieValueRegExp = /^("?)[\u0021\u0023-\u002B\u002D-\u003A\u003C-\u005B\u005D-\u007E]*\1$/;
const domainValueRegExp =
  /^([.]?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)([.][a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const pathValueRegExp = /^[\u0020-\u003A\u003D-\u007E]*$/;

function serializeCookie(name: string, value: string, o: CookieOptions): string {
  const encode = o.encode ?? encodeURIComponent;
  if (!cookieNameRegExp.test(name)) throw new TypeError('argument name is invalid');
  const encoded = encode(value);
  if (!cookieValueRegExp.test(encoded)) throw new TypeError('argument val is invalid');
  let str = `${name}=${encoded}`;
  if (o.maxAge != null) {
    const maxAge = Math.floor(o.maxAge);
    if (!isFinite(maxAge)) throw new TypeError('option maxAge is invalid');
    str += `; Max-Age=${maxAge}`;
  }
  if (o.domain) {
    if (!domainValueRegExp.test(o.domain)) throw new TypeError('option domain is invalid');
    str += `; Domain=${o.domain}`;
  }
  const path = o.path ?? '/';
  if (!pathValueRegExp.test(path)) throw new TypeError('option path is invalid');
  str += `; Path=${path}`;
  if (o.expires) {
    if (!(o.expires instanceof Date) || isNaN(o.expires.valueOf())) {
      throw new TypeError('option expires is invalid');
    }
    str += `; Expires=${o.expires.toUTCString()}`;
  }
  if (o.httpOnly) str += '; HttpOnly';
  if (o.secure) str += '; Secure';
  if (o.partitioned) str += '; Partitioned';
  if (o.priority) {
    const priority = String(o.priority).toLowerCase();
    if (!['low', 'medium', 'high'].includes(priority)) {
      throw new TypeError('option priority is invalid');
    }
    str += `; Priority=${priority[0]!.toUpperCase()}${priority.slice(1)}`;
  }
  if (o.sameSite) {
    const sameSite = o.sameSite === true ? 'strict' : String(o.sameSite).toLowerCase();
    if (!['lax', 'strict', 'none'].includes(sameSite)) {
      throw new TypeError('option sameSite is invalid');
    }
    str += `; SameSite=${sameSite[0]!.toUpperCase()}${sameSite.slice(1)}`;
  }
  return str;
}

/** Bun sends Content-Length for a body it knows whole; one that closes a turn later goes chunked. */
function chunkedBody(body: Buffer): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
      setImmediate(() => {
        try {
          controller.close();
        } catch {
          // cancelled by the client
        }
      });
    },
  });
}
