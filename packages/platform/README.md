# @softtor/bunnest-platform

Run [NestJS](https://nestjs.com) directly on [`Bun.serve()`](https://bun.com/docs/api/http). No Express, no `node:http`, no build step.

**Docs:** https://joao-oliveira-softtor.github.io/bunnest/docs/getting-started/

```ts
import { NestFactory } from '@nestjs/core';
import { BunAdapter, type NestBunApplication } from '@softtor/bunnest-platform';

const app = await NestFactory.create<NestBunApplication>(AppModule, new BunAdapter());
await app.listen(3000);
```

That is the whole migration. Controllers, pipes, guards, interceptors, filters, middleware, `@Res()`, SSE, `StreamableFile`, cookies, CORS, versioning, static assets, `@nestjs/swagger`: all unchanged.

## Install

1.0 is in release candidate: until 1.0.0 is out, install with the `next` tag as shown (without it you get 0.5.0).

```bash
bun add @softtor/bunnest-platform@next
```

Requires Bun ≥ 1.4 and NestJS ≥ 12. In a monorepo, keep a `tsconfig.json` at the root: Bun resolves it from the working directory, and without `experimentalDecorators` it compiles TC39 decorators, which Nest cannot use.

## Why

- **Speed.** The fastest of the four NestJS HTTP adapters we measured on the Bun runtime. 1.0.0-rc.3 served 29% more GET and 45% more POST requests per second than rc.2. Median ratios on a 6-vCPU VPS with Bun 1.5.0 ([method and a second machine](https://joao-oliveira-softtor.github.io/bunnest/docs/benchmarks/#100-rc3)):

  | `bunnest` compared with | GET /users/:id | POST /users (JSON) |
  |---|---:|---:|
  | `@nestjs/platform-express` | 1.75x | 2.07x |
  | `@nestjs/platform-fastify` | 1.34x | 1.37x |
  | `@nestjs/platform-node` | 1.25x | 1.23x |

  An earlier measurement, in requests per second:

  | adapter | GET /users/:id | POST /users (JSON) |
  |---|---:|---:|
  | `@nestjs/platform-express` | 93k req/s | 72k req/s |
  | `@nestjs/platform-fastify` | 116k req/s | 92k req/s |
  | **`@softtor/bunnest-platform`** | **119k req/s** | **98k req/s** |

  Raw `Bun.serve` with no framework does 157k on the same test. Apple M-series laptop, 64 connections, 3s runs, load generator in a separate process. Reproduce with `bun run bench` in the repo.

- **Web standards.** Requests are Web `Request`s, responses become Web `Response`s, files go out via `Bun.file()` with zero-copy `sendfile`.
- **Testing without sockets.** `adapter.fetch(new Request(...))` runs a request through the full Nest pipeline in-process. No supertest, no port.

## What works

1,155 of 1,155 applicable cases of the official NestJS 12.6.3 integration suite have a test here; method and the cases that do not apply: <https://joao-oliveira-softtor.github.io/bunnest/docs/compatibility/#conformance-with-the-nestjs-test-suite>.

### NestJS features

| Feature | Status |
|---|---|
| Routing, params, wildcards, `@All`, HEAD → GET fallback | ✅ |
| Route conflict detection (`routeConflictPolicy`: `duplicate` / `shadow` as `warn` or `error`) and the `specificity` route resolution strategy | ✅ |
| HTTP `QUERY` method (`@QueryMethod()`) with params, query, body, guards, interceptors, pipes and filters | ✅ |
| `@Body` / `@Query` / `@Param` / `@Headers` / `@Ip` / `@Req` / `@Res` / `@Next` | ✅ |
| JSON + urlencoded parsing, `rawBody`, `bodyParser: false`, `useBodyParser('text' \| 'raw')`, 413 limits | ✅ |
| Body charsets like body-parser 2: `utf-*` JSON, iso-8859-1 and utf-16 text, 415 for the rest, urlencoded `defaultCharset`, `charsetSentinel`, `interpretNumericEntities`, `parameterLimit`, limits up to `tb`/`pb` | ✅ |
| `useBodyParser('urlencoded', { extended: true })` nests with `qs` like body-parser (default is flat; needs `qs`) | ✅ |
| Exception filters, 404 / 500 shapes identical to Express | ✅ |
| Errors from middleware (`next(err)`, throw, rejection, http-errors-style, `{ statusCode, message }`) reach filters; 4xx http-errors become `HttpException` with the original error as `cause`, like Express 5 | ✅ |
| Handler returning an `Error` with status >= 400 is sent as `{ statusCode, message }` | ✅ |
| Nest middleware (`MiddlewareConsumer`, `forRoutes`, `exclude`, method-scoped), `app.use()` (also with an array of paths), `next(err)` | ✅ |
| Global prefix with `exclude`; URI / header / media-type / custom versioning | ✅ |
| CORS (`app.enableCors`), with headers on middleware errors and ended responses, preflight before middleware, dynamic options delegate | ✅ |
| `@Redirect`, `@Header`, `@HttpCode`, `res.cookie()` / `clearCookie()`, `setCookie` | ✅ |
| `res.redirect()` / `@Redirect` answer plain text or HTML by `Accept` with `Vary: Accept`, and an empty body with no `Content-Type` when neither is acceptable, as Express' `res.format` | ✅ |
| `@Cookies()` / `@SignedCookies()` with `cookies: { secret }` (rotated secrets), `setCookie()` / `clearCookie()` | ✅ |
| Server-Sent Events with disconnect detection, and `Observable` responses, as in the official Nest suite | ✅ |
| `StreamableFile`, manual `res.write()` streaming | ✅ |
| Static assets with ETag / Last-Modified / 304, byte ranges (206 / 416), `extensions` | ✅ |
| `res.sendFile()` / `res.download()` with `root`, ranges, ETag / 304, 404, directory fall-through and callback | ✅ |
| `StreamableFile` edge cases: `HEAD`, 204/304, client disconnect, mid-stream failure | ✅ |
| Handler returning a `Response`, `ReadableStream`, async iterable or `Readable` | ✅ |
| A header value Node rejects (for example `'€'`) answers 500 | ✅ |
| Backpressure: a streamed response stops pulling its source while the client does not read | ✅ |
| View engines: `ejs`, `hbs`, `pug`, custom `render()` | ✅ |
| `app.setLocal()`, `res.locals` in views, `app.set('views' \| 'view engine')`, `app.engine(ext, fn)` (the engine reads the directory from `settings.views`), `app.enable()` / `app.disable()` | ✅ |
| A view falls back to `<view>/index.<ext>`, also when named with its extension | ✅ |
| `req.app.locals`, and `setOnRequestHook()` / `setOnResponseHook()` with Express semantics | ✅ |
| `httpsOptions` (Bun TLS options only, see [Differences](https://joao-oliveira-softtor.github.io/bunnest/docs/differences-from-express/)), `forceCloseConnections`, `return503OnClosing`, graceful shutdown (503 also for a request queued on a keep-alive connection) | ✅ |
| HTTP/2 via `serve: { http2: true }` (Bun's experimental option: cleartext prior knowledge and TLS ALPN; HTTP/1.1 still served on the same port; tested on Bun 1.4.5) | ⚠️ experimental |
| Unix socket listen | ✅ |
| App type inferred: `NestFactory.create(AppModule, new BunAdapter())` returns `NestBunApplication` | ✅ |
| `app.getUrl()` (loopback without a host, `0.0.0.0` → `127.0.0.1`, `https://`) and `listen()` rejecting `EADDRINUSE` / `EADDRNOTAVAIL` / `ERR_SOCKET_BAD_PORT` | ✅ |
| Security hooks (`useSecurityHeaders`, `enableCsrfProtection`) | ✅ via `AbstractHttpAdapter` |
| `trustProxy` (`req.ip`, `req.ips`, `req.protocol`, `req.host` via `X-Forwarded-*`) | ✅ |
| `req.hostname` with IPv6 hosts (`[::1]:3000` → `[::1]`) | ✅ |
| `trustProxy` as a hop count, list, CIDR or `(addr, hop) => boolean` (`1`, `'loopback'`, `['10.0.0.0/8']`), as Express' `trust proxy` | ✅ |
| `maxParamLength` (longer route parameters do not match; `414` if nothing else serves the request) | ✅ |
| `querystringParser` (e.g. `qs` for nested query objects) | ✅ |
| `app.set('trust proxy', value)`, `enable` / `disable`, as the `trustProxy` option | ✅ |
| `app.set('query parser', 'simple' \| 'extended' \| false \| fn)` (`'extended'` needs `qs`) | ✅ |
| `app.set('strict routing', true)` and `app.set('case sensitive routing', true)`, before routes are registered | ✅ |
| `req.route` (`{ path, methods }` of the route that matched, as in Express) | ✅ |
| `@Controller({ host })` with `@HostParam()` (port ignored, as in Express) | ✅ |
| `HttpAdapterHost` (`getType()` is `'bun'`; raw routes on `httpAdapter`) | ✅ |
| Hybrid apps: `connectMicroservice()` (TCP, TCP with TLS, gRPC) next to HTTP | ✅ |
| Request-scoped and `durable` providers (`ContextIdFactory` strategies) | ✅ |
| `LazyModuleLoader` | ✅ |
| `enableShutdownHooks()`: a signal runs `onApplicationShutdown(signal)` and closes the server | ✅ |
| WebSocket gateways | ✅ [`@softtor/bunnest-ws`](https://joao-oliveira-softtor.github.io/bunnest/docs/websockets/) (`BunWsAdapter`: one path per gateway, `{ event, data }` messages, pub/sub rooms, `messageParser` and `setMessageParser()`; `verifyClient` refused at startup) |
| Socket.IO gateways | ✅ [`@softtor/bunnest-socket.io`](https://joao-oliveira-softtor.github.io/bunnest/docs/websockets/#socketio) (`BunIoAdapter`: namespaces, rooms, acks, middleware, `websocket` and `polling` on the HTTP port) |
| Multipart via `@UploadedFile()` and `FileInterceptor` & co. (install `multer`) | ✅ |
| Single-file executables (`bun build --compile`, and `bun compile` on Bun 1.5+), with `multer`, `qs` and the view engines included when installed; view and static files stay on disk | ✅ |
| Multipart via `req.native.formData()` (Web `Request`, limit via `serve.maxRequestBodySize`) | ✅ |

### Ecosystem packages

| Package | Status |
|---|---|
| `@nestjs/testing` | ✅ `createNestApplication(new BunAdapter())`, `overrideProvider()` |
| `@nestjs/swagger` | ✅ UI, JSON, YAML and assets |
| `@nestjs/throttler` | ✅ `ThrottlerGuard`, `X-RateLimit-*` / `Retry-After` headers, `@SkipThrottle()` |
| `@nestjs/terminus` | ✅ `@HealthCheck()`: 200 when up, 503 with details when down |
| `@nestjs/passport` + `passport-jwt` | ✅ `AuthGuard('jwt')`, `req.user` |
| `helmet` | ✅ `app.use(helmet())` |
| `cookie-parser` | ✅ `app.use(cookieParser(secret))`, `req.cookies` / `req.signedCookies` |
| `cors` | ✅ used internally |
| `@nestjs/cache-manager` | ✅ `CacheInterceptor`: GET cached, POST not |
| `@nestjs/microservices` | ✅ TCP, TCP with TLS and gRPC in a hybrid app; Redis, NATS, MQTT and RabbitMQ clients tested only against an unreachable broker (408) |
| `compression` | ✅ `app.use(compression())`: gzip over the threshold, streamed `res.write()` bodies |
| `express-session` | ✅ cookie session: login, restore, destroy |
| `response-time` (and other `on-headers` middleware) | ✅ `X-Response-Time` on whole and streamed responses |
| `@nestjs/graphql` | ✅ `BunYogaDriver` and `BunApolloDriver` from `@softtor/bunnest-graphql` ([GraphQL](https://joao-oliveira-softtor.github.io/bunnest/docs/graphql/)); no `graphql-ws`, no Apollo subscriptions. Mercurius ❌ (Fastify plugin) |
| `@nestjs/serve-static` | ⚠️ works, SPA fallback included, but the module loads `express` (`express.static`) for this adapter, so `express` must be installed; without it, use `useStaticAssets` |
| `@nestjs/platform-socket.io`, `@nestjs/platform-ws` | ❌ attach to a Node server (the adapter logs a warning when one does); use `BunWsAdapter` from `@softtor/bunnest-ws` and `BunIoAdapter` from `@softtor/bunnest-socket.io` instead |
| `supertest` | ❌ use `adapter.fetch()` |
| `multer` / `@nestjs/platform-express` interceptors | ✅ same interceptors from `@softtor/bunnest-platform` |
| Arbitrary Express middleware | ⚠️ see [Differences from Express](https://joao-oliveira-softtor.github.io/bunnest/docs/differences-from-express/) |

## Options

```ts
new BunAdapter({
  trustProxy: true,          // honor X-Forwarded-For / -Proto / -Host; or a hop count, 'loopback', a CIDR list, a function
  maxParamLength: 100,       // longer route params don't match (414); default: no limit
  querystringParser: (s) => qs.parse(s), // default: flat, like Express 5
  bodyLimit: '1mb',          // default 100kb, same as Express
  serve: {                   // forwarded to Bun.serve()
    idleTimeout: 120,        // seconds, max 255
    maxRequestBodySize: 128 * 1024 * 1024,
    shutdownTimeout: 10_000, // ms to wait for in-flight requests on app.close()
    reusePort: true,
  },
});
```

## Testing without a port

```ts
const adapter = new BunAdapter();
const app = moduleRef.createNestApplication(adapter);
await app.init();

const res = await adapter.fetch(new Request('http://localhost/users/1'));
expect(res.status).toBe(200);
```

## Differences from Express you may notice

- Query strings use Express 5's simple parser: repeated keys become arrays, no `a[b]=c` nesting. `app.set('query parser', 'extended')` enables nesting (needs `qs`).
- Urlencoded bodies are flat: `a[b]=1` stays a literal key. `app.useBodyParser('urlencoded', { extended: true })` nests it like Express (needs `qs`).
- Route registration order matters (first match wins), exactly as in Express. Declare `:id` routes after static siblings.
- `Buffer` return values are sent as `application/octet-stream` bytes rather than JSON-encoded.
- `Content-Type` strings get `charset=utf-8` when set through Nest or `res.set()`, but not through Node-level `res.setHeader()`, matching Express.

## How it works

`BunAdapter` extends Nest's `AbstractHttpAdapter`. Each `Bun.serve` request is wrapped in a `BunRequest` (a Node `Readable` with Express-shaped fields, computed lazily) and a `BunResponse` (a Node `Writable` that resolves into a Web `Response`). A small Express-style layer router built on `path-to-regexp` v8 runs middleware and routes in order. Because the response is a real `Writable`, Nest's own SSE stream and `StreamableFile` pipe into it unchanged; `end()` without a prior `write()` takes a buffered fast path, anything else becomes a `ReadableStream`.

## License

MIT
