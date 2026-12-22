import { stat } from 'node:fs/promises';
import { isAbsolute, join, normalize, resolve as resolvePath, sep } from 'node:path';
import type { Stats } from 'node:fs';
import { pipeline, Readable, Writable } from 'node:stream';
import { HttpException } from '@nestjs/common';
import type { BunFile } from 'bun';
import { LazyWritable } from './lazy-stream.js';
import type { BunRequest } from './request.js';
import type { NextFunction } from './router.js';
import { contentDisposition, sendStat, type SendOptions } from './send.js';
import {
  escapeHtml,
  isObject,
  lookupType,
  memoize,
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
const EMPTY_BODY = new Uint8Array(0);
const ignore = () => {};
/** Bytes queued for the socket before `_write` holds its callback (backpressure). */
const STREAM_HWM = 64 * 1024;

/**
 * Express-shaped response that implements the `node:stream` Writable
 * interface (Bun's native implementation of it; no Node runtime involved) and
 * resolves into a Web `Response` that `Bun.serve` sends. Nest's core pipes its
 * SSE stream and `StreamableFile` into the response with `stream.pipe()`,
 * which is why the response must speak that interface.
 *
 * Three paths:
 * - `end(body)` on a response nothing has used as a stream → the body goes straight into the
 *   `Response` (`endDirect`, the common case). The Writable state is not even created; a later
 *   access to it finds a stream that has ended.
 * - `end(body)` with no prior write, otherwise → the whole body is buffered and sent as
 *   one fixed-length `Response`.
 * - `write()` / `writeHead()` / `flushHeaders()` → headers are committed and
 *   the body becomes a `ReadableStream`; every later write is enqueued. This
 *   is what SSE and `StreamableFile` use.
 */
export class BunResponse extends LazyWritable {
  statusCode = 200;
  statusMessage = '';
  locals: Record<string, unknown> = {};
  readonly req: BunRequest;
  /** Resolves once headers are committed (streaming) or the body is complete (buffered). */
  readonly response: Promise<Response>;
  [key: string]: unknown;

  /** Created by the first header set. */
  private headerMap: Map<string, { name: string; value: HeaderValue }> | null = null;
  private mode: Mode = 'idle';
  private committed = false;
  declare private chunks: Buffer[] | null;
  declare private controller: ReadableStreamDefaultController<Uint8Array> | null;
  private resolveResponse!: (response: Response) => void;
  declare private fileBody: BunFile | null;
  declare private noRanges: boolean;
  /** Callback of the last write, held until the socket has read what is queued. */
  declare private pendingWrite: (() => void) | null;
  /** Whether the Writable state exists. */
  private streamReady = false;
  /** `endDirect` sent the response while the Writable state did not exist. */
  private endedDirect = false;

  constructor(req: BunRequest) {
    super();
    this.req = req;
    this.response = new Promise((resolve) => {
      this.resolveResponse = resolve;
    });
  }

  /** @internal Called once the Writable state exists; brings it up to date with `endDirect`. */
  _streamReady(): void {
    this.streamReady = true;
    if (this.endedDirect) super.end();
  }

  /** Watching `'close'` means the caller cares about disconnects, so start propagating aborts. */
  override on(event: string | symbol, listener: (...args: any[]) => void): this {
    if (event === 'close') this.req.watchAbort();
    super.on(event, listener);
    return this.listenerAdded();
  }

  override once(event: string | symbol, listener: (...args: any[]) => void): this {
    if (event === 'close') this.req.watchAbort();
    super.once(event, listener);
    return this.listenerAdded();
  }

  override addListener(event: string | symbol, listener: (...args: any[]) => void): this {
    super.addListener(event, listener);
    return this.listenerAdded();
  }

  override prependListener(event: string | symbol, listener: (...args: any[]) => void): this {
    super.prependListener(event, listener);
    return this.listenerAdded();
  }

  override prependOnceListener(event: string | symbol, listener: (...args: any[]) => void): this {
    super.prependOnceListener(event, listener);
    return this.listenerAdded();
  }

  /** `'finish'` and `'close'` come from the Writable, which `endDirect` left uncreated. */
  private listenerAdded(): this {
    if (this.endedDirect && !this.streamReady) this.createStream();
    return this;
  }

  private createStream(): void {
    void (this as unknown as { _writableState: unknown })._writableState;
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
    const key = headerKey(name);
    assertHeaderValue(name, value);
    (this.headerMap ??= new Map()).set(key, {
      name,
      value: Array.isArray(value) ? value.map(String) : String(value),
    });
    return this;
  }

  getHeader(name: string): HeaderValue | undefined {
    return this.headerMap?.get(lowerCase(name))?.value;
  }

  getHeaders(): Record<string, HeaderValue> {
    const out: Record<string, HeaderValue> = {};
    for (const [key, { value }] of this.headerMap ?? []) out[key] = value;
    return out;
  }

  getHeaderNames(): string[] {
    return [...(this.headerMap?.keys() ?? [])];
  }

  hasHeader(name: string): boolean {
    return this.headerMap !== null && this.headerMap.has(lowerCase(name));
  }

  removeHeader(name: string): void {
    this.assertHeadersNotSent();
    this.headerMap?.delete(name.toLowerCase());
  }

  appendHeader(name: string, value: HeaderValue): this {
    this.assertHeadersNotSent();
    const key = headerKey(name);
    assertHeaderValue(name, value);
    const headerMap = (this.headerMap ??= new Map());
    const existing = headerMap.get(key);
    const incoming = Array.isArray(value) ? value : [value];
    if (!existing) {
      headerMap.set(key, { name, value: incoming.length === 1 ? incoming[0]! : incoming });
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
    this.statusCode = validStatusCode(statusCode);
    if (statusMessage) {
      assertStatusMessage(statusMessage);
      this.statusMessage = statusMessage;
    }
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
    this.hearLateWrite(chunk);
    if (this.mode === 'idle') {
      if (this.headWritten) this.flushHeaders();
      else this._implicitHeader();
    }
    return super.write(chunk, encoding, cb);
  }

  override end(chunk?: any, encoding?: any, cb?: any): this {
    this.hearLateWrite(chunk);
    if (this.mode === 'idle') {
      if (this.canEndDirect(chunk, encoding, cb)) return this.endDirect(chunk);
      this.mode = 'buffered';
      if (!this.headWritten) this.writeHead(this.statusCode); // lets on-headers listeners run before commit
    }
    return super.end(chunk, encoding, cb);
  }

  /**
   * A whole-body reply (`mode` is `buffered` only once `end()` was called) is already decided, so a
   * late write is a handler bug to report to whoever listens, not to kill the process with.
   */
  private hearLateWrite(chunk: unknown): void {
    if (this.mode !== 'buffered' || chunk == null || typeof chunk === 'function') return;
    if (!this.listeners('error').includes(ignore)) super.on('error', ignore);
  }

  /** Whether this `end()` can skip the Writable with no difference a caller could observe. */
  private canEndDirect(chunk: unknown, encoding: unknown, callback: unknown): boolean {
    return (
      !this.streamReady &&
      !this.headWritten &&
      isPlainBody(chunk, encoding, callback) &&
      this.fileBody === null &&
      this.req.method !== 'HEAD' &&
      // on-headers wraps writeHead to run its listeners right before the headers go out
      this.writeHead === BunResponse.prototype.writeHead &&
      !this.headerMap?.has('transfer-encoding')
    );
  }

  private endDirect(chunk: string | Uint8Array | undefined): this {
    this.statusCode = validStatusCode(this.statusCode);
    this.mode = 'buffered';
    this.headWritten = true;
    this.endedDirect = true;
    let body: BodyInit | null = null;
    if (!EMPTY_STATUSES.has(this.statusCode)) {
      // a Response adds a text/plain Content-Type of its own to a string, but not to bytes
      body = (
        chunk === undefined
          ? EMPTY_BODY
          : typeof chunk === 'string' && !this.headerMap?.has('content-type')
            ? Buffer.from(chunk)
            : chunk
      ) as BodyInit;
    }
    this.commit(body);
    // Someone listens for 'finish' or 'close': let the Writable end and emit them.
    if ((this as unknown as { _events?: object })._events) this.createStream();
    return this;
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    if (this.mode === 'buffered') {
      (this.chunks ??= []).push(chunk);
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
    if (this.mode === 'streaming') this.closeStream();
    else this.commitBuffered();
    callback();
  }

  private closeStream(): void {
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
  }

  private commitBuffered(): void {
    const chunks = this.chunks ?? [];
    const body = this.fileBody ?? (chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks));
    this.chunks = null;
    this.commit(this.isBodyless() ? null : (this.wireBody(body) as unknown as BodyInit), body);
  }

  /** Bun answers Range itself for any body it knows is a file; a piped stream it does not. */
  private wireBody(body: Buffer | BunFile): Buffer | BunFile | ReadableStream<Uint8Array> {
    if (this.noRanges && !this.isBodyless()) {
      return this.fileBody!.stream().pipeThrough(new TransformStream());
    }
    if (this.hasHeader('Transfer-Encoding') && !this.isBodyless() && !this.fileBody) {
      return chunkedBody(body as Buffer);
    }
    return body;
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
      this.resolveResponse(
        new Response(body, {
          status: this.statusCode,
          statusText: this.statusMessage || undefined,
          headers: this.buildHeaders(bufferedBody),
        }),
      );
    } catch {
      this.commitFailed(body);
    }
  }

  private buildHeaders(bufferedBody?: Buffer | BunFile): Headers | Record<string, string> {
    const lone = this.loneHeader();
    if (lone) return lone;
    const headers = new Headers();
    for (const { name, value } of this.headerMap?.values() ?? []) {
      if (Array.isArray(value)) for (const v of value) headers.append(name, v);
      else headers.set(name, value);
    }
    if (this.req.method === 'HEAD' && bufferedBody) declareLength(headers, bufferedBody);
    return headers;
  }

  /** The usual lone Content-Type: an object literal spares creating a Headers to be copied. */
  private loneHeader(): Record<string, string> | null {
    if (this.headerMap?.size !== 1 || this.req.method === 'HEAD') return null;
    for (const { name, value } of this.headerMap.values())
      if (typeof value === 'string') return { [name]: value };
    return null;
  }

  /** Bun's Response rejects statuses outside 200-599 (except 101), which Express would send. */
  private commitFailed(body: BodyInit | null): void {
    try {
      if (body instanceof ReadableStream) void body.cancel().catch(() => {});
    } catch {}
    this.resolveResponse(new Response('Internal Server Error', { status: 500 }));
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
    if (typeof value === 'string' && lowerCase(field) === 'content-type') {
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
    const text = JSON.stringify(body) as string | undefined;
    // send() would only check the Content-Type again; middleware that wraps it must still see it
    if (text === undefined || this.send !== BunResponse.prototype.send) return this.send(text);
    this.end(text);
    return this;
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
    if (body instanceof Uint8Array) {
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
    assertSendFilePath(path, opts.root);
    const next = this.req.next as NextFunction | undefined;

    void (async () => {
      const resolved = resolveTarget(path, opts);
      if ('status' in resolved) return this.finishFile(next, callback, fileError(resolved.status));
      const { target } = resolved;
      const info = await statTarget(target);
      if (info instanceof Error) return this.finishFile(next, callback, info);
      if (info.isDirectory()) return this.finishFile(next, callback, fileError(404, 'EISDIR'));
      if (opts.headers) this.set(opts.headers);
      const sent = sendStat(this.req, this, target, info, { ...opts, maxAge: opts.maxAge ?? 0 });
      this.finishFile(next, callback, sent ? undefined : fileError(416));
    })().catch((err) => this.failFile(next, err));
  }

  private failFile(next: NextFunction | undefined, err: unknown): void {
    if (next) return next(err);
    if (!this.headersSent) this.status((err as { status?: number }).status ?? 500).end();
  }

  private finishFile(
    next: NextFunction | undefined,
    callback: ((err?: Error) => void) | undefined,
    err?: FileError,
  ): void {
    if (callback) {
      try {
        const result = callback(err) as unknown;
        if (result instanceof Promise) result.catch((e) => this.failFile(next, e));
      } catch (thrown) {
        this.failFile(next, thrown);
      }
    } else if (err?.code === 'EISDIR' && next) next();
    else if (err) this.failFile(next, err);
  }

  /** Express `res.download`: `sendFile` with `Content-Disposition: attachment`. */
  download(
    path: string,
    filename?: string | SendFileOptions | ((err?: Error) => void),
    options?: SendFileOptions | ((err?: Error) => void),
    callback?: (err?: Error) => void,
  ): void {
    const args = downloadArgs(filename, options, callback);
    const { name, opts } = args;
    callback = args.callback;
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

// Starting values of the fields only streamed and file responses write; on the prototype (hence
// `declare` in the class) they cost nothing per request.
Object.assign(BunResponse.prototype, {
  chunks: null,
  controller: null,
  fileBody: null,
  noRanges: false,
  pendingWrite: null,
});

// After `endDirect` the stream is over: these answer so without creating it just to be asked.
// Defined here because TypeScript types them as plain fields of Writable.
for (const name of ['writableEnded', 'writableFinished', 'destroyed', 'closed'] as const) {
  const inherited = Object.getOwnPropertyDescriptor(Writable.prototype, name)!;
  Object.defineProperty(BunResponse.prototype, name, {
    ...inherited,
    get(this: BunResponse) {
      return this['endedDirect'] && !this['streamReady'] ? true : inherited.get!.call(this);
    },
  });
}

/** An `end()` with no encoding or callback, and nothing but text or bytes. */
function isPlainBody(chunk: unknown, encoding: unknown, callback: unknown): boolean {
  if (encoding !== undefined || callback !== undefined) return false;
  return chunk === undefined || typeof chunk === 'string' || chunk instanceof Uint8Array;
}

/** A HEAD reply declares the length of the body it does not send. */
function declareLength(headers: Headers, body: Buffer | BunFile): void {
  if (headers.has('content-length')) return;
  headers.set('content-length', String('size' in body ? body.size : body.byteLength));
}

function assertSendFilePath(path: unknown, root: string | undefined): void {
  if (!path) throw new TypeError('path argument is required to res.sendFile');
  if (typeof path !== 'string') throw new TypeError('path must be a string to res.sendFile');
  if (!root && !isAbsolute(path)) {
    throw new TypeError('path must be absolute or specify root to res.sendFile');
  }
}

/** The file to serve and its path segments, or `undefined` when the path climbs out of root. */
function locate(path: string, root: string | undefined) {
  if (root) {
    const relative = normalize('.' + sep + path);
    if (UP_PATH.test(relative)) return undefined;
    return { parts: relative.split(sep), target: normalize(join(root, relative)) };
  }
  if (UP_PATH.test(path)) return undefined;
  return { parts: normalize(path).split(sep), target: resolvePath(path) };
}

/** The status to refuse a hidden path with, or `undefined` when it may be served. */
function dotfileStatus(parts: string[], dotfiles: string): number | undefined {
  if (dotfiles === 'allow' || !parts.some((p) => p.length > 1 && p.startsWith('.'))) return;
  return dotfiles === 'deny' ? 403 : 404;
}

/** The absolute file to serve, or the HTTP status that refuses the path (400, 403, 404). */
function resolveTarget(
  path: string,
  opts: SendFileOptions,
): { target: string } | { status: number } {
  if (path.includes('\0')) return { status: 400 };
  const found = locate(path, opts.root);
  if (!found) return { status: 403 };
  const blocked = dotfileStatus(found.parts, opts.dotfiles ?? 'ignore');
  return blocked ? { status: blocked } : { target: found.target };
}

async function statTarget(target: string): Promise<Stats | FileError> {
  try {
    return await stat(target);
  } catch (e) {
    const code = (e as { code?: string }).code;
    return fileError(NOT_FOUND_CODES.has(code ?? '') ? 404 : 500, code);
  }
}

type DoneCallback = (err?: Error) => void;

/** Express `res.download` overloads: `(path[, filename][, options][, callback])`. */
function downloadArgs(
  filename: string | SendFileOptions | DoneCallback | undefined,
  options: SendFileOptions | DoneCallback | undefined,
  callback: DoneCallback | undefined,
): { name: string | undefined; opts: SendFileOptions; callback: DoneCallback | undefined } {
  if (typeof filename === 'function') return { name: undefined, opts: {}, callback: filename };
  const done = typeof options === 'function' ? options : callback;
  if (typeof filename === 'object') return { name: undefined, opts: filename, callback: done };
  const opts = typeof options === 'function' ? {} : (options ?? {});
  return { name: filename, opts, callback: done };
}

/** RFC 9110 token, what Node accepts as a header name. */
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function validStatusCode(original: number): number {
  const statusCode = original | 0;
  if (statusCode < 100 || statusCode > 999) {
    throw Object.assign(new RangeError(`Invalid status code: ${original}`), {
      code: 'ERR_HTTP_INVALID_STATUS_CODE',
    });
  }
  return statusCode;
}

function assertStatusMessage(statusMessage: string): void {
  if (/[^\t\x20-\x7e\x80-\xff]/.test(statusMessage)) {
    throw Object.assign(
      new TypeError(`Invalid character in statusMessage: ${JSON.stringify(statusMessage)}`),
      { code: 'ERR_INVALID_CHAR' },
    );
  }
}

const lowerCase = memoize((name: string): string => name.toLowerCase());

/** The lower-cased name, once it is known to be one Node accepts. */
const headerKey = memoize((name: string): string => {
  if (!TOKEN.test(name)) {
    throw Object.assign(new TypeError(`Header name must be a valid HTTP token ["${name}"]`), {
      code: 'ERR_INVALID_HTTP_TOKEN',
    });
  }
  return name.toLowerCase();
});

const hasInvalidChar = (v: unknown): boolean => /[^\t\x20-\x7e\x80-\xff]/.test(String(v));

/** Node's `res.setHeader` throws for a value with a character outside `\t\x20-\x7e\x80-\xff`. */
function assertHeaderValue(name: string, value: HeaderValue | number): void {
  if (Array.isArray(value) ? value.some(hasInvalidChar) : hasInvalidChar(value)) {
    throw Object.assign(new TypeError(`Invalid character in header content ["${name}"]`), {
      code: 'ERR_INVALID_CHAR',
    });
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

function cookieMaxAge(maxAge: number | undefined): string {
  if (maxAge == null) return '';
  const floored = Math.floor(maxAge);
  if (!isFinite(floored)) throw new TypeError('option maxAge is invalid');
  return `; Max-Age=${floored}`;
}

function cookieDomain(domain: string | undefined): string {
  if (!domain) return '';
  if (!domainValueRegExp.test(domain)) throw new TypeError('option domain is invalid');
  return `; Domain=${domain}`;
}

function cookiePath(path: string): string {
  if (!path) return '';
  if (!pathValueRegExp.test(path)) throw new TypeError('option path is invalid');
  return `; Path=${path}`;
}

function cookieExpires(expires: Date | undefined): string {
  if (!expires) return '';
  if (!(expires instanceof Date) || isNaN(expires.valueOf())) {
    throw new TypeError('option expires is invalid');
  }
  return `; Expires=${expires.toUTCString()}`;
}

function cookieFlags(o: CookieOptions): string {
  return (
    (o.httpOnly ? '; HttpOnly' : '') +
    (o.secure ? '; Secure' : '') +
    (o.partitioned ? '; Partitioned' : '')
  );
}

/** The lower-cased `value` if it is in `allowed`, capitalized; else `option <name> is invalid`. */
function capitalizedChoice(value: unknown, allowed: readonly string[], option: string): string {
  const lower = String(value).toLowerCase();
  if (!allowed.includes(lower)) throw new TypeError(`option ${option} is invalid`);
  return `${lower[0]!.toUpperCase()}${lower.slice(1)}`;
}

function cookieChoices(o: CookieOptions): string {
  let str = '';
  if (o.priority) {
    str += `; Priority=${capitalizedChoice(o.priority, ['low', 'medium', 'high'], 'priority')}`;
  }
  if (o.sameSite) {
    const sameSite = o.sameSite === true ? 'strict' : o.sameSite;
    str += `; SameSite=${capitalizedChoice(sameSite, ['lax', 'strict', 'none'], 'sameSite')}`;
  }
  return str;
}

function serializeCookie(name: string, value: string, o: CookieOptions): string {
  const encode = o.encode ?? encodeURIComponent;
  if (!cookieNameRegExp.test(name)) throw new TypeError('argument name is invalid');
  const encoded = encode(value);
  if (!cookieValueRegExp.test(encoded)) throw new TypeError('argument val is invalid');
  return (
    `${name}=${encoded}` +
    cookieMaxAge(o.maxAge) +
    cookieDomain(o.domain) +
    cookiePath(o.path ?? '/') +
    cookieExpires(o.expires) +
    cookieFlags(o) +
    cookieChoices(o)
  );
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
