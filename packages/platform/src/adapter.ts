import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Logger,
  RequestMethod,
  StreamableFile,
  type CorsOptions,
  type CorsOptionsDelegate,
  type NestApplicationOptions,
  type VersioningOptions,
} from '@nestjs/common';
import type { VersionValue } from '@nestjs/common/internal';
import { AbstractHttpAdapter } from '@nestjs/core';
import { LegacyRouteConverter, RouterMethodFactory } from '@nestjs/core/internal';
import type { Server } from 'bun';
import { STATUS_CODES } from 'node:http';
import { finished, Transform, type Readable } from 'node:stream';
import { types } from 'node:util';
import cors from 'cors';
import { pathToRegexp } from 'path-to-regexp';
import proxyAddr from 'proxy-addr';
import { createBodyParser, type BodyParserOptions, type ParserType } from './body-parser.js';
import { BunRequest } from './request.js';
import { BunResponse } from './response.js';
import { PASSES, Router, type NextFunction, type RequestHandler } from './router.js';
import { BunHttpServer, type BunServeOptions } from './server.js';
import { serveStatic, type StaticOptions } from './static.js';
import { addLeadingSlash, isNil, isObject, loadQs, stripEndSlash } from './utils.js';
import { applyVersionFilter } from './version-filter.js';
import type { NestBunApplication } from './interfaces.js';
import { ViewRenderer, type EngineCallback, type ViewEngineOption } from './views.js';

export interface BunAdapterOptions {
  /** Options forwarded to `Bun.serve()`. */
  serve?: BunServeOptions;
  /**
   * Trust `X-Forwarded-*` headers for `req.ip`, `req.ips`, `req.hostname`, `req.protocol`. Default `false`.
   * Takes what Express' `trust proxy` takes: `true`, a hop count, a comma-separated string or an array of
   * IPs, CIDRs and `loopback`/`linklocal`/`uniquelocal`, or a `(addr, hop) => boolean`.
   */
  trustProxy?: boolean | number | string | string[] | ((addr: string, hop: number) => boolean);
  /**
   * Longest value a string route parameter may have (after decoding). A route whose parameter is longer
   * does not match; if nothing else serves the request it is answered with 414. Default: no limit, as Express.
   */
  maxParamLength?: number;
  /**
   * Replaces the flat query parser (Express 5's "simple"), e.g. `(str) => qs.parse(str)` for nested
   * objects. Receives the query string without `?`, and `''` when there is none.
   */
  querystringParser?: (str: string) => Record<string, any>;
  /** Default body limit for the built-in JSON/urlencoded parsers. Default `100kb`. */
  bodyLimit?: number | string;
}

/** Express' `compileTrust`: a number trusts that many hops from the socket. */
export function compileTrust(value: unknown): boolean | ((addr: string, hop: number) => boolean) {
  // Express: `compileTrust(null)` trusts nothing.
  if (value === null) return false;
  if (
    !['undefined', 'boolean', 'number', 'string', 'function'].includes(typeof value) &&
    !Array.isArray(value)
  ) {
    throw new TypeError(
      `Invalid trustProxy: ${String(value)} (expected a boolean, a number, a string, an array or a function)`,
    );
  }
  if (typeof value === 'number') return (_addr: string, hop: number) => hop < value;
  if (typeof value === 'string' || Array.isArray(value)) {
    return proxyAddr.compile(
      typeof value === 'string' ? value.split(',').map((s) => s.trim()) : (value as string[]),
    );
  }
  return (value as boolean | ((addr: string, hop: number) => boolean) | undefined) ?? false;
}

/** Express' `compileQueryParser`; `undefined` means the built-in simple parser. `qs` is loaded lazily. */
export function compileQueryParser(
  value: unknown,
  load?: (id: string) => any,
): ((str: string) => Record<string, any>) | undefined {
  if (typeof value === 'function') return value as (str: string) => Record<string, any>;
  if (value === true || value === 'simple') return undefined;
  if (value === false) return () => ({});
  if (value === 'extended') {
    const qs = loadQs("app.set('query parser', 'extended')", load);
    return (str) => qs.parse(str, { allowPrototypes: true });
  }
  throw new TypeError('unknown value for query parser function: ' + value);
}

type OnRequestHook = (req: BunRequest, res: BunResponse, next: NextFunction) => unknown;
type OnResponseHook = (req: BunRequest, res: BunResponse) => unknown;

/** The keys of bun-types `TLSOptions`: the only `httpsOptions` Bun's TLS understands. */
const BUN_TLS_OPTIONS = new Set([
  'key',
  'cert',
  'ca',
  'passphrase',
  'dhParamsFile',
  'serverName',
  'lowMemoryMode',
  'rejectUnauthorized',
  'requestCert',
  'secureOptions',
  'ALPNProtocols',
  'ciphers',
  'clientRenegotiationLimit',
  'clientRenegotiationWindow',
]);

/**
 * NestJS HTTP adapter running on `Bun.serve()`.
 *
 * ```ts
 * const app = await NestFactory.create(AppModule, new BunAdapter());
 * await app.listen(3000);
 * ```
 */
export class BunAdapter extends AbstractHttpAdapter<
  BunHttpServer,
  BunRequest,
  BunResponse,
  NestBunApplication
> {
  private readonly logger = new Logger(BunAdapter.name);
  private readonly routerMethodFactory = new RouterMethodFactory();
  private readonly registeredPrefixes = new Set<string>();
  private readonly views = new ViewRenderer();
  private readonly settings = new Map<string, unknown>();
  private readonly locals: Record<string, unknown> = {};
  private readonly appRef = { locals: this.locals };
  private readonly adapterOptions: BunAdapterOptions;
  private trustProxy: boolean | ((addr: string, hop: number) => boolean);
  private queryParser?: (str: string) => Record<string, any>;
  private parsersRegistered = false;
  private isShuttingDown = false;
  private forceCloseConnections = false;
  private return503OnClosing = false;
  private onRequestHook?: OnRequestHook;
  private onResponseHook?: OnResponseHook;

  constructor(options: BunAdapterOptions = {}) {
    super(new Router({ maxParamLength: options.maxParamLength }));
    this.adapterOptions = options;
    const { trustProxy, querystringParser } = options;
    if (querystringParser !== undefined && typeof querystringParser !== 'function') {
      throw new TypeError(
        `Invalid querystringParser: ${String(querystringParser)} (expected a function)`,
      );
    }
    this.trustProxy = compileTrust(trustProxy);
    this.queryParser = querystringParser;
    const hooks = (req: BunRequest, res: BunResponse, next: NextFunction) => {
      if (this.onResponseHook) {
        res.on('finish', async () => {
          try {
            await this.onResponseHook?.(req, res);
          } catch (error) {
            this.logger.error(error);
          }
        });
      }
      if (this.onRequestHook) this.runRequestHook(req, res, next);
      else next();
    };
    const passes = () => this.onRequestHook === undefined && this.onResponseHook === undefined;
    this.router.use(Object.assign(hooks, { [PASSES]: passes }));
  }

  /** Same contract as ExpressAdapter: only the first completion advances; later errors are logged. */
  private runRequestHook(req: BunRequest, res: BunResponse, next: NextFunction): void {
    let completed = false;
    const doneOnce = (error?: unknown) => {
      if (completed) {
        if (error) this.logger.error(error);
        return;
      }
      completed = true;
      next(error);
    };
    const fail = (error: unknown) => doneOnce(error || new Error('Request hook failed'));
    try {
      const result = this.onRequestHook!(req, res, doneOnce) as PromiseLike<unknown> | undefined;
      if (typeof result?.then === 'function') result.then(undefined, fail);
    } catch (error) {
      fail(error);
    }
  }

  /** The underlying layer router (also returned by `app.getHttpAdapter().getInstance()`). */
  get router(): Router {
    return this.instance as Router;
  }

  /**
   * Run a request through the whole Nest pipeline without a listening socket.
   * Ideal for tests: `await adapter.fetch(new Request('http://localhost/users'))`.
   */
  readonly fetch = (request: Request, server?: Server<unknown> | null): Promise<Response> => {
    if (this.isShuttingDown && this.return503OnClosing) {
      return Promise.resolve(
        new Response('Service Unavailable', { status: 503, headers: { connection: 'close' } }),
      );
    }
    const req = new BunRequest(request, {
      server,
      trustProxy: this.trustProxy,
      querystringParser: this.queryParser,
    });
    req.app = this.appRef;
    const res = new BunResponse(req);
    req.res = res;
    if (this.views.configured) res.viewRenderer = (view, data) => this.renderView(res, view, data);
    return this.router.handle(req, res);
  };

  // ---- Lifecycle -----------------------------------------------------------------

  override initHttpServer(options: NestApplicationOptions): void {
    const serve: BunServeOptions = { ...this.adapterOptions.serve };
    if (options?.httpsOptions) this.mergeHttpsOptions(serve, options.httpsOptions);
    assertTlsHasKeyAndCert(serve);
    this.httpServer = new BunHttpServer(this.fetch, serve);
    this.httpServer.on('newListener', this.warnOnUpgrade);
    this.forceCloseConnections = !!options?.forceCloseConnections;
    this.return503OnClosing = !!options?.return503OnClosing;
  }

  private mergeHttpsOptions(serve: BunServeOptions, httpsOptions: object): void {
    const tls: Record<string, unknown> = {};
    const ignored: string[] = [];
    for (const [name, value] of Object.entries(httpsOptions)) {
      if (value === undefined) continue;
      if (BUN_TLS_OPTIONS.has(name)) tls[name] = value;
      else ignored.push(name);
    }
    if (ignored.length) {
      this.logger.warn(`httpsOptions ignored, Bun's TLS does not support: ${ignored.join(', ')}`);
    }
    // A per-hostname TLS list in `serve.tls` wins untouched.
    if (!Array.isArray(serve.tls)) serve.tls = { ...tls, ...serve.tls } as BunServeOptions['tls'];
  }

  // Nest's ws and Socket.IO adapters wait for Node's 'upgrade' event, which Bun.serve never
  // emits: without this, their gateways boot fine and every client fails with no server log.
  private warnOnUpgrade = (event: string | symbol): void => {
    if (event !== 'upgrade') return;
    this.httpServer.off('newListener', this.warnOnUpgrade);
    this.logger.warn(
      "A WebSocket adapter is listening for Node's 'upgrade' event, which BunAdapter never emits, " +
        'so its gateways will not accept connections. Use BunWsAdapter from @softtor/bunnest-ws instead of ' +
        '@nestjs/platform-ws, and BunIoAdapter from @softtor/bunnest-socket.io instead of the IoAdapter of ' +
        '@nestjs/platform-socket.io: https://joao-oliveira-softtor.github.io/bunnest/docs/websockets/',
    );
  };

  override listen(port: string | number, callback?: () => void): void;
  override listen(port: string | number, hostname: string, callback?: () => void): void;
  override listen(port: string | number, ...args: unknown[]): void {
    const callback =
      typeof args[args.length - 1] === 'function'
        ? (args.pop() as (err?: Error) => void)
        : undefined;
    const hostname = typeof args[0] === 'string' ? args[0] : undefined;
    this.httpServer.listen(port, hostname, callback);
  }

  override beforeClose(): void {
    this.isShuttingDown = true;
  }

  override async close(): Promise<void> {
    this.isShuttingDown = true;
    await this.httpServer?.stop(this.forceCloseConnections);
  }

  override getType(): string {
    return 'bun';
  }

  isRouteOrderSensitive(): boolean {
    return true;
  }

  // Same rules the router uses to serve paths, so exclude() skips exactly the requests a route serves.
  getRouteMatchingOptions() {
    const { maxParamLength } = this.adapterOptions;
    return {
      caseSensitive: this.router.caseSensitive,
      ignoreTrailingSlash: !this.router.strict,
      ...(maxParamLength !== undefined && { maxParamLength }),
    };
  }

  override setOnRequestHook(hook: OnRequestHook): void {
    this.onRequestHook = hook;
  }

  override setOnResponseHook(hook: OnResponseHook): void {
    this.onResponseHook = hook;
  }

  // ---- Response helpers ------------------------------------------------------------

  private fixErrorContentType(response: BunResponse, payload: unknown, statusCode?: number): void {
    const contentType = response.getHeader('Content-Type');
    if (typeof contentType !== 'string' || isJsonContentType(contentType)) return;
    const bodyStatus = (payload as { statusCode?: number })?.statusCode;
    if (
      bodyStatus! >= HttpStatus.BAD_REQUEST ||
      (isObject(payload) && !isNil(statusCode) && statusCode >= HttpStatus.BAD_REQUEST)
    ) {
      this.logger.warn(
        "Content-Type doesn't match Reply body, you might need a custom ExceptionFilter for non-JSON responses",
      );
      response.setHeader('Content-Type', 'application/json');
    }
  }

  override reply(response: BunResponse, body: unknown, statusCode?: number): unknown {
    if (!isNil(statusCode)) response.status(statusCode);
    if (isNil(body)) return response.send();

    if (body instanceof StreamableFile) return this.replyStream(response, body);

    const payload = errorBodyFor(response, body);
    this.fixErrorContentType(response, payload, statusCode);
    if (payload instanceof Uint8Array) return response.send(payload);
    return isObject(payload) ? response.json(payload) : response.send(String(payload));
  }

  override status(response: BunResponse, statusCode: number): BunResponse {
    return response.status(statusCode);
  }

  override end(response: BunResponse, message?: string): void {
    response.end(message);
  }

  override render(response: BunResponse, view: string, options: object): Promise<void> {
    return this.renderView(response, view, options ?? {}).then((html) => {
      response.type('html').send(html);
    });
  }

  /** Express order: app locals, then res.locals, then the render data. */
  private renderView(res: BunResponse, view: string, data: object): Promise<string> {
    return this.views.render(view, { ...this.locals, ...res.locals, ...data });
  }

  setLocal(key: string, value: unknown): this {
    this.locals[key] = value;
    return this;
  }

  override redirect(response: BunResponse, statusCode: number, url: string): void {
    response.redirect(statusCode, url);
  }

  override isHeadersSent(response: BunResponse): boolean {
    return response.headersSent;
  }

  override getHeader(response: BunResponse, name: string): string | string[] | undefined {
    return response.getHeader(name);
  }

  override setHeader(response: BunResponse, name: string, value: string): BunResponse {
    return response.set(name, value);
  }

  override appendHeader(response: BunResponse, name: string, value: string): BunResponse {
    return response.appendHeader(name, value);
  }

  // ---- Request helpers -------------------------------------------------------------

  override getRequestHostname(request: BunRequest): string {
    return request.hostname;
  }

  override getRequestMethod(request: BunRequest): string {
    return request.method;
  }

  override getRequestUrl(request: BunRequest): string {
    return request.originalUrl;
  }

  // ---- Registration ----------------------------------------------------------------

  override normalizePath(path: string): string {
    try {
      const converted = LegacyRouteConverter.tryConvert(path);
      pathToRegexp(converted); // throws TypeError on invalid syntax
      return converted;
    } catch (e) {
      if (e instanceof TypeError) LegacyRouteConverter.printError(path);
      throw e;
    }
  }

  override createMiddlewareFactory(
    requestMethod: RequestMethod,
  ): (path: string, callback: Function) => unknown {
    return (path, callback) => {
      try {
        // The core marks an exact-match path with a trailing "$" ("/api$"): drop the mark and
        // register an exact route, as the Express adapter does.
        const isExactPath = path.endsWith('$');
        const converted = LegacyRouteConverter.tryConvert(isExactPath ? path.slice(0, -1) : path);
        let method = this.routerMethodFactory.get(this.router as never, requestMethod);
        if (isExactPath && method === (this.router.use as unknown))
          method = this.router.all as never;
        // Express adapter 12.6.3: under strict routing a path ending in "/" also registers without it.
        if (this.router.strict && converted.length > 1 && converted.endsWith('/'))
          method.call(this.router, converted.slice(0, -1), callback as RequestHandler);
        return method.call(this.router, converted, callback as RequestHandler);
      } catch (e) {
        if (e instanceof TypeError) LegacyRouteConverter.printError(path);
        throw e;
      }
    };
  }

  override setErrorHandler(handler: Function, prefix?: string): void {
    const normalized = this.normalizePrefix(prefix);
    if (normalized) this.router.use(normalized, handler as never);
    this.router.use(handler as never);
  }

  override setNotFoundHandler(
    handler: Function,
    prefix?: string,
    excludedRoutes: { path: string }[] = [],
  ): void {
    const normalized = this.normalizePrefix(prefix);
    const notFound = ((req: BunRequest, res: BunResponse, next: NextFunction) =>
      req.paramTooLong
        ? next(new HttpException('Route parameter too long', HttpStatus.URI_TOO_LONG))
        : (handler as RequestHandler)(req, res, next)) as RequestHandler;
    if (normalized) {
      this.registeredPrefixes.add(normalized);
      this.router.use(normalized, notFound);
      // Excluded routes sit outside the prefix; their unmatched methods need the same 404.
      // Core passes them without the leading slash ('health'), hence normalizePrefix.
      for (const { path } of excludedRoutes) {
        this.router.use(this.normalizePrefix(path), notFound);
      }
      return;
    }
    this.router.use((req: BunRequest, res: BunResponse, next: NextFunction) => {
      for (const registered of this.registeredPrefixes) {
        if (req.path === registered || req.path.startsWith(`${registered}/`)) return next();
      }
      return notFound(req, res, next);
    });
  }

  override registerParserMiddleware(_prefix?: string, rawBody?: boolean): void {
    if (this.parsersRegistered) return;
    this.parsersRegistered = true;
    const limit = this.adapterOptions.bodyLimit;
    this.router.use(createBodyParser('json', { limit, rawBody }));
    this.router.use(createBodyParser('urlencoded', { limit, rawBody }));
  }

  useBodyParser(type: ParserType, rawBody?: boolean, options: BodyParserOptions = {}): this {
    this.router.use(
      createBodyParser(type, { limit: this.adapterOptions.bodyLimit, ...options, rawBody }),
    );
    return this;
  }

  override enableCors(options?: CorsOptions | CorsOptionsDelegate<any>): void {
    this.router.use(cors(options as never) as unknown as RequestHandler);
  }

  override useStaticAssets(path: string | StaticOptions, options: StaticOptions = {}): this {
    // Same error as serve-static when called with only an options object.
    if (typeof path !== 'string') throw new TypeError('root path must be a string');
    this.router.use(serveStatic(path, options));
    return this;
  }

  override setViewEngine(engine: ViewEngineOption | string): this {
    this.settings.set('view engine', engine);
    this.views.setEngine(engine);
    return this;
  }

  setBaseViewsDir(path: string | string[]): this {
    this.settings.set('views', path);
    this.views.setDirs(path);
    return this;
  }

  /** `app.set(key)` reads a setting; `app.set(key, value)` writes one (Express subset: views, trust proxy, query parser). */
  set(key: string, ...value: unknown[]): unknown {
    if (value.length === 0) return this.settings.get(key);
    switch (key) {
      case 'views':
        return this.setBaseViewsDir(value[0] as string | string[]);
      case 'view engine':
        return this.setViewEngine(value[0] as ViewEngineOption);
      case 'strict routing':
      case 'case sensitive routing':
        return this.setRoutingOption(key, value[0]);
      case 'trust proxy':
        this.settings.set(key, value[0]);
        this.trustProxy = compileTrust(value[0]);
        return this;
      case 'query parser':
        this.settings.set(key, value[0]);
        this.queryParser = compileQueryParser(value[0]);
        return this;
      default:
        return this.setIgnoredOption(key, value[0]);
    }
  }

  private setIgnoredOption(key: string, value: unknown): this {
    this.settings.set(key, value);
    // The adapter never sends X-Powered-By, so that setting needs no effect.
    if (key !== 'x-powered-by') {
      this.logger.warn(
        `app.set('${key}') has no effect on BunAdapter; use the BunAdapter options.`,
      );
    }
    return this;
  }

  private setRoutingOption(key: string, value: unknown): this {
    this.settings.set(key, value);
    // Layers already added keep the old flags, so a late change would mix both behaviors.
    if (this.router.hasPathLayers) {
      this.logger.warn(
        `app.set('${key}') has no effect after routes are registered; set it before app.init() or app.listen()`,
      );
    } else if (key === 'strict routing') this.router.strict = !!value;
    else this.router.caseSensitive = !!value;
    return this;
  }

  enable(key: string): this {
    return this.set(key, true) as this;
  }

  disable(key: string): this {
    return this.set(key, false) as this;
  }

  engine(ext: string, fn: EngineCallback): this {
    this.views.registerEngine(ext, fn);
    return this;
  }

  override applyVersionFilter(
    handler: Function,
    version: VersionValue,
    versioningOptions: VersioningOptions,
  ) {
    return applyVersionFilter(handler, version, versioningOptions) as never;
  }

  override mapException(error: unknown): unknown {
    const e = error as { status?: number; statusCode?: number; expose?: boolean };
    if ((error instanceof SyntaxError || error instanceof URIError) && e.status === 400) {
      return new BadRequestException(error.message, { cause: error });
    }
    if (isExposableHttpError(error, e)) {
      const { statusCode } = error;
      const message = error.expose
        ? error.message
        : (STATUS_CODES[statusCode] ?? 'Internal server error');
      return new HttpException(message, statusCode, { cause: error });
    }
    return error;
  }

  private replyStream(response: BunResponse, body: StreamableFile): unknown {
    // A stream that failed while an interceptor awaited has already emitted 'error'.
    const { errored } = body.getStream();
    if (errored) return body.errorHandler(errored, response as never);
    // No body for 204, 205 and 304 (RFC 9110)
    if ([204, 205, 304].includes(response.statusCode)) {
      body.getStream().destroy();
      return response.send();
    }
    this.applyStreamHeaders(response, body);
    const stream = body.getStream();
    stream.once('error', (err) => this.handleStreamError(body, err, response));
    // Registering 'close' triggers watchAbort(), which may destroy the response re-entrantly: intended.
    finished(response, () => {
      if (!stream.readableEnded) stream.destroy();
    });
    // A HEAD body is discarded, so piping would read the whole source: end once it is readable.
    if (response.req?.method === 'HEAD') {
      const end = () => response.end();
      if (stream.readableEnded) end();
      else stream.once('readable', end).once('end', end);
      return response.on('error', (err) => body.errorLogger(err));
    }
    return this.toWritableChunks(stream)
      .pipe(response)
      .on('error', (err) => body.errorLogger(err));
  }

  private applyStreamHeaders(response: BunResponse, body: StreamableFile): void {
    const headers = body.getHeaders();
    setIfMissing(response, 'Content-Type', headers.type);
    setIfMissing(response, 'Content-Disposition', headers.disposition);
    // A Transfer-Encoding forbids a Content-Length (RFC 9112)
    if (response.getHeader('Transfer-Encoding') === undefined)
      setIfMissing(response, 'Content-Length', headers.length as number | undefined);
  }

  // Runs from an 'error' listener, where nothing catches what the handler throws.
  private handleStreamError(body: StreamableFile, err: Error, response: BunResponse): void {
    // res.send() parses the Content-Type to add a charset and throws on a malformed one ("image/")
    if (!response.headersSent) response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    try {
      body.errorHandler(err, response as never);
    } catch (handlerError) {
      this.logger.error(handlerError);
      if (!response.writableEnded) response.destroy();
    }
  }

  // write() throws on a chunk that is not text or bytes, inside pipe()'s 'data' listener where
  // nothing catches it: an object-mode source is checked as it is read instead.
  private toWritableChunks(stream: Readable): Readable {
    if (!stream.readableObjectMode) return stream;
    const checked = new Transform({
      objectMode: true,
      highWaterMark: 1,
      transform(chunk, _encoding, callback) {
        callback(null, isWritableChunk(chunk) ? chunk : undefined);
      },
    });
    stream.on('data', (chunk) => {
      if (!isWritableChunk(chunk)) {
        checked.destroy();
        stream.destroy(
          new TypeError(
            `A StreamableFile can only send string and Uint8Array chunks, received ${typeof chunk}`,
          ),
        );
      }
    });
    return stream.pipe(checked);
  }

  private normalizePrefix(prefix?: string): string {
    return prefix ? stripEndSlash(addLeadingSlash(prefix)) : '';
  }
}

type HttpErrorShape = { status?: number; statusCode?: number; expose?: boolean };

/** http-errors style: an Error with `expose` and a matching `status`/`statusCode` below 500. */
function isExposableHttpError(
  error: unknown,
  e: HttpErrorShape,
): error is Error & { statusCode: number; expose: boolean } {
  return (
    error instanceof Error &&
    typeof e.expose === 'boolean' &&
    typeof e.statusCode === 'number' &&
    e.status === e.statusCode &&
    e.statusCode < 500
  );
}

// json() would serialize every enumerable property of an Error (e.g. an HTTP client's config)
function errorBodyFor(response: BunResponse, body: unknown): unknown {
  if (!(body instanceof Error) || response.statusCode < HttpStatus.BAD_REQUEST) return body;
  return {
    statusCode: response.statusCode,
    message: STATUS_CODES[response.statusCode] ?? 'Error',
  };
}

const hasValue = (v: unknown) =>
  [v].flat().some((x) => x && (x as { length?: number }).length !== 0);

const hasKeyAndCert = (i: Record<string, unknown> | undefined) =>
  (hasValue(i?.key) || hasValue(i?.keyFile)) && (hasValue(i?.cert) || hasValue(i?.certFile));

// Bun.serve silently boots plain HTTP when a key or cert is missing or empty (e.g. only
// `pfx`), while BunHttpServer reports https for any truthy `tls`.
function assertTlsHasKeyAndCert(serve: BunServeOptions): void {
  if (!serve.tls) return;
  const items = (Array.isArray(serve.tls) ? serve.tls : [serve.tls]) as Record<string, unknown>[];
  if (!items.length || !items.every(hasKeyAndCert)) {
    throw new Error('httpsOptions needs both key and cert: Bun does not support pfx.');
  }
}

function isWritableChunk(chunk: unknown): boolean {
  return typeof chunk === 'string' || types.isUint8Array(chunk);
}

function isJsonContentType(contentType: string): boolean {
  const type = contentType.split(';')[0]!.trim().toLowerCase();
  return type.startsWith('application/json') || type.endsWith('+json');
}

function setIfMissing(
  res: BunResponse,
  name: string,
  value: string | string[] | number | undefined,
): void {
  if (value !== undefined && res.getHeader(name) === undefined)
    res.setHeader(name, Array.isArray(value) ? value.join(',') : String(value));
}
