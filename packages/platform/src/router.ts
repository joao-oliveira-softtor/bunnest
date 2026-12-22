import { METHODS } from 'node:http';
import { match, parse, type MatchFunction, type Text, type Token } from 'path-to-regexp';
import type { BunRequest } from './request.js';
import type { BunResponse } from './response.js';
import { escapeHtml } from './utils.js';

export type NextFunction = (err?: unknown) => void;
export type RequestHandler = (req: BunRequest, res: BunResponse, next: NextFunction) => unknown;
export type ErrorRequestHandler = (
  err: unknown,
  req: BunRequest,
  res: BunResponse,
  next: NextFunction,
) => unknown;
export type AnyHandler = RequestHandler | ErrorRequestHandler;

/**
 * A handler may carry this predicate: when it returns `true` for a request, the handler would only
 * call `next()`, so the router moves on without calling it, or even matching its path.
 */
export const PASSES = Symbol('bunnest.passes');

interface Layer {
  /** Upper-case verb, or `null` for every method. */
  method: string | null;
  path: string | null;
  matcher: MatchFunction<Record<string, string>> | null;
  handler: Function;
  passes?: (req: BunRequest) => boolean;
  isError: boolean;
  /** Express' `req.route` for a route layer: its path and methods (every method for `all()`). */
  route?: { path: string; methods: Record<string, true> };
  /** Index bucket: `exact` matches only paths with this key, `prefix` this key and below; none = every path. */
  bucket?: { exact: boolean; key: string };
}

/** Lookup key shared by registration and requests: lowercase, no trailing slashes. */
function key(s: string): string {
  const lower = s.toLowerCase();
  let end = lower.length;
  while (end > 0 && lower.charCodeAt(end - 1) === 47 /* / */) end--;
  return end === lower.length ? lower : lower.slice(0, end);
}
// Route regexes use flag `i` without `u`, so a non-ASCII char never matches an ASCII literal: an
// ASCII-only literal is matched only by request text that lowercases to the same key.
const LITERAL = /^[A-Za-z0-9._~%/-]*$/;

function isSlashText(t: Token | undefined): t is Text {
  return t?.type === 'text' && t.value.startsWith('/');
}

function makeBucket(exact: boolean, k: string): Layer['bucket'] {
  return k === '' && !exact ? undefined : { exact, key: k };
}

/** Nest's mount form `/cats{/*path}`: the group starts with a slash, so `/cats` itself is the prefix. */
function isSlashGroup(t: Token): boolean {
  return t.type === 'group' && isSlashText(t.tokens[0]);
}

/** Where `matcher` can match, from the same pattern string it was built on. */
function bucketOf(pattern: string, end: boolean): Layer['bucket'] {
  const [first, second, ...more] = parse(pattern).tokens;
  if (!isSlashText(first) || !LITERAL.test(first.value)) return undefined;
  const text = first.value;
  if (!second) return makeBucket(end, key(text));
  if (!more.length && isSlashGroup(second)) return makeBucket(false, key(text));
  return makeBucket(false, key(text.slice(0, text.lastIndexOf('/'))));
}

/** `s` cut before each `/` after the first character, longest first: `/a/b/c` → `/a/b`, `/a`. */
function* cuts(s: string): Generator<string> {
  for (let i = s.lastIndexOf('/'); i >= 1; i = s.lastIndexOf('/', i - 1)) yield s.slice(0, i);
}

const VERBS = [
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'head',
  'options',
  'search',
  'query',
  'propfind',
  'proppatch',
  'mkcol',
  'copy',
  'move',
  'lock',
  'unlock',
] as const;
type Verb = (typeof VERBS)[number];

function methodMatches(layer: Layer, method: string): boolean {
  return !layer.method || layer.method === method || (method === 'HEAD' && layer.method === 'GET');
}

/** Error layers run only after `next(err)`; `'route'` skips to the next route, not an error. */
function isFailure(err: unknown): boolean {
  return err !== undefined && err !== null && err !== 'route';
}

/** Error layers see only `next(err)`, other layers only a clean `next()`, and the method must fit. */
function eligible(layer: Layer, err: unknown, method: string, req: BunRequest): boolean {
  return layer.isError === isFailure(err) && methodMatches(layer, method) && !layer.passes?.(req);
}

function tagDecodeError(e: unknown): unknown {
  if (e instanceof URIError) (e as { status?: number }).status = 400;
  return e;
}

/** A layer added since the request started may sit anywhere: drop the index, walk them all. */
function liveOrder(order: number[] | null, current: number, started: number): number[] | null {
  return order && current !== started ? null : order;
}

function hasLongParam(params: Record<string, unknown>, maxParamLength: number): boolean {
  return Object.values(params).some((v) => typeof v === 'string' && v.length > maxParamLength);
}

/**
 * The layer's `params` for `path`, or `null` when it does not match. A URIError from the matcher
 * propagates. Only routes are limited (not middleware); a wildcard's array value is not. A route
 * skipped for this alone leaves `paramTooLong` for the not-found handler to answer 414.
 */
function matchParams(
  layer: Layer,
  path: string,
  req: BunRequest,
  maxParamLength: number | undefined,
): Record<string, string> | null {
  if (!layer.matcher) return {};
  const matched = layer.matcher(path);
  if (!matched) return null;
  const params = matched.params ?? {};
  if (layer.route && maxParamLength !== undefined && hasLongParam(params, maxParamLength)) {
    req.paramTooLong = true;
    return null;
  }
  return params;
}

function bindMatch(layer: Layer, req: BunRequest, params: Record<string, string>): void {
  req.params = params;
  if (layer.route) req.route = layer.route;
}

function invokeLayer(
  layer: Layer,
  err: unknown,
  req: BunRequest,
  res: BunResponse,
  next: NextFunction,
): void {
  try {
    const result = layer.isError
      ? (layer.handler as ErrorRequestHandler)(err, req, res, next)
      : (layer.handler as RequestHandler)(req, res, next);
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      (result as Promise<unknown>).then(undefined, (asyncError) =>
        next(asyncError ?? new Error('Handler rejected')),
      );
    }
  } catch (syncError) {
    next(syncError ?? new Error('Handler threw'));
  }
}

/** Express' router "loosens" paths: `/users/` is registered as `/users`, then matches both.
 * `use` layers always loosen; route layers only when not strict (Express' Layer). */
function loosenedPattern(path: string | null, end: boolean, strict: boolean): string | null {
  const matchAll = path === null || path === '/' || path === '';
  if (matchAll && !end) return null;
  return end && strict ? path! : path!.replace(/\/+$/, '') || '/';
}

const decodeParam = (value: string): string =>
  value.includes('%') ? decodeURIComponent(value) : value;

function buildMatcher(
  pattern: string | null,
  end: boolean,
  sensitive: boolean,
  strict: boolean,
): Layer['matcher'] {
  if (pattern === null) return null;
  return match<Record<string, string>>(pattern, {
    end,
    sensitive,
    trailing: end ? !strict : true,
    decode: decodeParam,
  });
}

/**
 * Express-style layer stack: middleware and routes in registration order,
 * first match wins, `next()` advances, `next(err)` jumps to the next
 * 4-arity handler. Route syntax is `path-to-regexp` v8, same as Express 5.
 */
export class Router {
  private readonly layers: Layer[] = [];
  private readonly maxParamLength?: number;
  // Index from 17 layers: the bench/router.ts sweep put the crossover near 19 layers,
  // and 16 keeps the 10-route case on the linear walk.
  private indexFrom = 16;
  /** Bumped by every `add()`: a dispatch that sees it change finishes with the linear walk. */
  private version = 0;
  /** Built on the first dispatch after an `add()`. */
  private lookup?: {
    exact: Map<string, number[]>;
    prefix: Map<string, number[]>;
    linear: number[];
  };
  /** Express' `strict routing` and `case sensitive routing`, read when a layer is added. */
  strict = false;
  caseSensitive = false;

  get hasPathLayers(): boolean {
    return this.layers.some((l) => l.path !== null);
  }

  constructor(options: { maxParamLength?: number } = {}) {
    const { maxParamLength } = options;
    if (
      maxParamLength !== undefined &&
      (typeof maxParamLength !== 'number' || !(maxParamLength >= 1))
    ) {
      throw new TypeError(
        `Invalid maxParamLength: ${String(maxParamLength)} (expected a number greater than 0)`,
      );
    }
    this.maxParamLength = maxParamLength;
  }

  use(handler: RequestHandler): this;
  use(handler: ErrorRequestHandler): this;
  use(path: string, handler: RequestHandler): this;
  use(path: string, handler: ErrorRequestHandler): this;
  use(...handlers: AnyHandler[]): this;
  use(path: string, ...handlers: AnyHandler[]): this;
  use(paths: string[], ...handlers: AnyHandler[]): this;
  use(...args: unknown[]): this {
    // Express mounts a list of paths as one layer; here each path gets its own, so a request that
    // matches two overlapping paths of the list runs the handler twice.
    if (Array.isArray(args[0])) {
      const paths = args.shift() as string[];
      for (const path of paths) this.use(path, ...(args as AnyHandler[]));
      return this;
    }
    const path = typeof args[0] === 'string' ? (args.shift() as string) : null;
    for (const handler of args as AnyHandler[]) this.add(null, path, handler, false);
    return this;
  }

  all(handler: RequestHandler): this;
  all(path: string, handler: RequestHandler): this;
  all(...args: unknown[]): this {
    return this.route(null, args as [RequestHandler] | [string, RequestHandler]);
  }

  private route(method: string | null, args: [RequestHandler] | [string, RequestHandler]): this {
    const path = typeof args[0] === 'string' ? args[0] : '/';
    const handler = (typeof args[0] === 'string' ? args[1] : args[0]) as RequestHandler;
    this.add(method, path, handler, true);
    const methods = method === null ? METHODS : [method];
    this.layers[this.layers.length - 1]!.route = {
      path,
      methods: Object.fromEntries(methods.map((m) => [m.toLowerCase(), true])),
    };
    return this;
  }

  private add(method: string | null, path: string | null, handler: Function, end: boolean): void {
    if (typeof handler !== 'function') throw new TypeError('Router handlers must be functions');
    const pattern = loosenedPattern(path, end, this.strict);
    const matcher = buildMatcher(pattern, end, this.caseSensitive, this.strict);
    const isError = handler.length === 4;
    const bucket = pattern === null || isError ? undefined : bucketOf(pattern, end);
    const passes = (handler as { [PASSES]?: Layer['passes'] })[PASSES];
    this.layers.push({ method, path, matcher, handler, passes, isError, bucket });
    this.version++;
    this.lookup = undefined;
  }

  /** Candidate layer positions per key, in registration order; rebuilt as new arrays, never mutated. */
  private rebuild(): NonNullable<Router['lookup']> {
    const linear: number[] = [];
    const exact = new Map<string, number[]>();
    const prefix = new Map<string, number[]>();
    this.layers.forEach(({ bucket }, i) => {
      if (!bucket) return void linear.push(i);
      const map = bucket.exact ? exact : prefix;
      map.get(bucket.key)?.push(i) ?? map.set(bucket.key, [i]);
    });
    // A prefix layer is a candidate for its own key and every key below it.
    const withAncestors = (k: string, own: number[]) =>
      [...linear, ...own, ...[k, ...cuts(k)].flatMap((p) => prefix.get(p) ?? [])].sort(
        (a, b) => a - b,
      );
    const list = (map: Map<string, number[]>, own: (k: string) => number[]) =>
      new Map([...map.keys()].map((k) => [k, withAncestors(k, own(k))]));
    return (this.lookup = {
      exact: list(exact, (k) => exact.get(k)!),
      prefix: list(prefix, () => []),
      linear,
    });
  }

  /** Positions of the layers that can match `path`: the deepest indexed key wins, since its list holds every shallower one. */
  private candidates(path: string): number[] {
    const { exact, prefix, linear } = this.lookup ?? this.rebuild();
    // Keys are already normalized, so a hit on the raw path is the same hit `key(path)` would give.
    const raw = exact.get(path);
    if (raw) return raw;
    const k = key(path);
    const hit = exact.get(k);
    if (hit) return hit;
    // `k` itself, then the same cuts as `cuts()`, without allocating per request.
    for (let i = k.length; i >= 1; i = k.lastIndexOf('/', i - 1)) {
      const list = prefix.get(k.slice(0, i));
      if (list) return list;
    }
    return linear;
  }

  /** In-process dispatch. Resolves when the response has been committed. */
  handle(req: BunRequest, res: BunResponse): Promise<Response> {
    this.dispatch(req, res);
    return res.response;
  }

  dispatch(req: BunRequest, res: BunResponse): void {
    const { layers } = this;
    const method = req.method;
    const path = req.path;
    const { maxParamLength, version } = this;
    // `index` is always the last visited layer + 1, so a walk can leave `order` for the linear one.
    let order = layers.length > this.indexFrom ? this.candidates(path) : null;
    let pos = 0;
    let index = 0;

    const next: NextFunction = (err?: unknown) => {
      // A layer added since this request started may sit anywhere after `index`: walk them all.
      order = liveOrder(order, this.version, version);
      while (order ? pos < order.length : index < layers.length) {
        if (order) index = order[pos++]!;
        const layer = layers[index++]!;
        if (!eligible(layer, err, method, req)) continue;
        let params: Record<string, string> | null;
        try {
          params = matchParams(layer, path, req, maxParamLength);
        } catch (decodeError) {
          return next(tagDecodeError(decodeError));
        }
        if (!params) continue;
        bindMatch(layer, req, params);
        return invokeLayer(layer, err, req, res, next);
      }
      this.finish(err, req, res);
    };

    req.next = next;
    next();
  }

  private finish(err: unknown, req: BunRequest, res: BunResponse): void {
    err ? this.finalError(err, req, res) : this.finalNotFound(req, res);
  }

  private finalNotFound(req: BunRequest, res: BunResponse): void {
    if (res.headersSent) return void res.end();
    res
      .status(404)
      .type('html')
      .send(`Cannot ${req.method} ${escapeHtml(req.path)}`);
  }

  private finalError(err: unknown, _req: BunRequest, res: BunResponse): void {
    const code = errorStatusCode(err);
    if (code >= 500) console.error(err);
    if (res.headersSent) return void res.end();
    const expose = code < 500 && err instanceof Error;
    res
      .status(code)
      .type('txt')
      .send(expose ? err.message : code === 500 ? 'Internal Server Error' : String(code));
  }
}

/** Same rule as finalhandler: `status`, then `statusCode`, each only if a number in 400..599. */
function errorStatusCode(err: unknown): number {
  const e = (err ?? {}) as { status?: unknown; statusCode?: unknown };
  for (const status of [e.status, e.statusCode]) {
    if (typeof status === 'number' && status >= 400 && status < 600) return status;
  }
  return 500;
}

// Attach the verb methods (get/post/...) dynamically so the class stays short.
type VerbMethod = {
  (handler: RequestHandler): Router;
  (path: string, handler: RequestHandler): Router;
};
export interface Router extends Record<Verb, VerbMethod> {}
for (const verb of VERBS) {
  Object.defineProperty(Router.prototype, verb, {
    value(this: Router, ...args: [RequestHandler] | [string, RequestHandler]) {
      return (this as unknown as { route(m: string, a: unknown): Router }).route(
        verb.toUpperCase(),
        args,
      );
    },
    writable: true,
    configurable: true,
  });
}
