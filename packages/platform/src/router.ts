import { METHODS } from 'node:http';
import { match, type MatchFunction } from 'path-to-regexp';
import type { BunRequest } from './request.js';
import type { BunResponse } from './response.js';

export type NextFunction = (err?: unknown) => void;
export type RequestHandler = (req: BunRequest, res: BunResponse, next: NextFunction) => unknown;
export type ErrorRequestHandler = (
  err: unknown,
  req: BunRequest,
  res: BunResponse,
  next: NextFunction,
) => unknown;
export type AnyHandler = RequestHandler | ErrorRequestHandler;

interface Layer {
  /** Upper-case verb, or `null` for every method. */
  method: string | null;
  path: string | null;
  matcher: MatchFunction<Record<string, string>> | null;
  handler: Function;
  isError: boolean;
  /** Express' `req.route` for a route layer: its path and methods (every method for `all()`). */
  route?: { path: string; methods: Record<string, true> };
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

/**
 * Express-style layer stack: middleware and routes in registration order,
 * first match wins, `next()` advances, `next(err)` jumps to the next
 * 4-arity handler. Route syntax is `path-to-regexp` v8, same as Express 5.
 */
export class Router {
  private readonly layers: Layer[] = [];
  private readonly maxParamLength?: number;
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
  use(...args: unknown[]): this {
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
    const matchAll = path === null || path === '/' || path === '';
    const matcher =
      matchAll && !end
        ? null
        : // Express' router "loosens" paths: `/users/` is registered as `/users`, then matches both.
          // `use` layers always loosen; route layers only when not strict (Express' Layer).
          match<Record<string, string>>(
            end && this.strict ? path! : path!.replace(/\/+$/, '') || '/',
            {
              end,
              sensitive: this.caseSensitive,
              trailing: end ? !this.strict : true,
              decode: decodeURIComponent,
            },
          );
    this.layers.push({ method, path, matcher, handler, isError: handler.length === 4 });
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
    const { maxParamLength } = this;
    let index = 0;

    const next: NextFunction = (err?: unknown) => {
      while (index < layers.length) {
        const layer = layers[index++]!;
        if (layer.isError !== (err !== undefined && err !== null && err !== 'route')) continue;
        if (
          layer.method &&
          layer.method !== method &&
          !(method === 'HEAD' && layer.method === 'GET')
        )
          continue;

        if (layer.matcher) {
          let matched: ReturnType<typeof layer.matcher>;
          try {
            matched = layer.matcher(path);
          } catch (decodeError) {
            if (decodeError instanceof URIError) (decodeError as { status?: number }).status = 400;
            return next(decodeError);
          }
          if (!matched) continue;
          // Only routes are limited (not middleware); a wildcard's array value is not. A route skipped
          // for this alone leaves `paramTooLong` for the not-found handler to answer 414.
          if (
            layer.route &&
            maxParamLength !== undefined &&
            Object.values(matched.params ?? {}).some(
              (v) => typeof v === 'string' && v.length > maxParamLength,
            )
          ) {
            req.paramTooLong = true;
            continue;
          }
          req.params = matched.params ?? {};
          if (layer.route) req.route = layer.route;
        } else {
          req.params = {};
        }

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
        return;
      }
      err ? this.finalError(err, req, res) : this.finalNotFound(req, res);
    };

    req.next = next;
    next();
  }

  private finalNotFound(req: BunRequest, res: BunResponse): void {
    if (res.headersSent) return void res.end();
    res
      .status(404)
      .type('html')
      .send(`Cannot ${req.method} ${escapeHtml(req.path)}`);
  }

  private finalError(err: unknown, _req: BunRequest, res: BunResponse): void {
    const status =
      (err as { status?: number; statusCode?: number })?.status ??
      (err as { statusCode?: number })?.statusCode;
    const code = typeof status === 'number' && status >= 400 && status < 600 ? status : 500;
    if (code >= 500) console.error(err);
    if (res.headersSent) return void res.end();
    const expose = code < 500 && err instanceof Error;
    res
      .status(code)
      .type('txt')
      .send(expose ? err.message : code === 500 ? 'Internal Server Error' : String(code));
  }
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

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}
