---
title: Compatibility
description: NestJS Bun compatibility table. Which Nest features and ecosystem packages (swagger, testing, SSE, static files) work on the bunnest adapter.
---

Every ✅ row has an integration test in `packages/platform/test` (WebSocket, Socket.IO and GraphQL rows: in `packages/ws/test`, `packages/socket.io/test` and `packages/graphql/test`) that boots a real Nest app on the adapter.

## Conformance with the NestJS test suite

1,155 of 1,155 applicable cases of the official NestJS 12.6.3 integration suite have a test here. The upstream suite is at <https://github.com/nestjs/nest/tree/v12.6.3/integration>.

How it was counted: each `it` in `integration/*.spec.ts` that boots an app with an HTTP adapter or tests the adapter API is one case. The same scenario copied for express, fastify and node is counted once. A case is "applicable" when it tests something the adapter is responsible for.

| Package | Applicable cases | With a test | Without a test |
|---|---|---|---|
| `@softtor/bunnest-platform` | 1,100 | 1,100 | 0 |
| `@softtor/bunnest-socket.io` | 32 | 32 | 0 |
| `@softtor/bunnest-ws` | 15 | 15 | 0 |
| `@softtor/bunnest-graphql` | 8 | 8 | 0 |
| Total | 1,155 | 1,155 | 0 |

Not applicable (306 platform cases, 10 more for WebSocket):

| Why | Cases |
|---|---|
| Tests dependency injection only; HTTP is just the trigger | 109 |
| API or option that exists only in the Fastify or Node adapter | 103 |
| Needs an external broker (Kafka, MQTT, NATS, Redis, RabbitMQ) | 60 |
| Does not touch the HTTP adapter | 13 |
| Asserts behavior contrary to Express, which this adapter follows | 9 |
| Needs a real external database | 9 |
| Limit of Bun | 3 |

Nine of the 10 WebSocket cases need a gateway on its own port or an app with no HTTP server, and the WebSocket adapters serve on the HTTP port only; the tenth is a `verifyClient` case that expects a 401, which `@softtor/bunnest-ws` now refuses at startup.

The last 31 to get a test were `math-grpc` and `orders-grpc` (gRPC next to HTTP in a hybrid app), `sum-rpc-tls` (TCP with TLS) and the Redis, NATS, MQTT and RabbitMQ cases of `disconnected-client`. None of them needs a running broker: `disconnected-client` checks the 408 when the broker is unreachable.

17 of the covered cases assert a different value from the official one, because Express, Bun or the test setup differs (for example a gateway test that raises `serve.shutdownTimeout`); the behavior differences are in [Differences from Express](../differences-from-express/).

## NestJS features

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
| `httpsOptions` (Bun TLS options only, see [Differences](../differences-from-express/)), `forceCloseConnections`, `return503OnClosing`, graceful shutdown (503 also for a request queued on a keep-alive connection) | ✅ |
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
| WebSocket gateways | ✅ [`@softtor/bunnest-ws`](../websockets/) (`BunWsAdapter`: one path per gateway, `{ event, data }` messages, pub/sub rooms, `messageParser` and `setMessageParser()`; `verifyClient` refused at startup) |
| Socket.IO gateways | ✅ [`@softtor/bunnest-socket.io`](../websockets/#socketio) (`BunIoAdapter`: namespaces, rooms, acks, middleware, `websocket` and `polling` on the HTTP port) |
| Multipart via `@UploadedFile()` and `FileInterceptor` & co. (install `multer`) | ✅ |
| Single-file executables (`bun build --compile`, and `bun compile` on Bun 1.5+), with `multer`, `qs` and the view engines included when installed; view and static files stay on disk | ✅ |
| Multipart via `req.native.formData()` (Web `Request`, limit via `serve.maxRequestBodySize`) | ✅ |

## Ecosystem packages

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
| `@nestjs/graphql` | ✅ `BunYogaDriver` and `BunApolloDriver` from `@softtor/bunnest-graphql` ([GraphQL](../graphql/)); no `graphql-ws`, no Apollo subscriptions. Mercurius ❌ (Fastify plugin) |
| `@nestjs/serve-static` | ⚠️ works, SPA fallback included, but the module loads `express` (`express.static`) for this adapter, so `express` must be installed; without it, use `useStaticAssets` |
| `@nestjs/platform-socket.io`, `@nestjs/platform-ws` | ❌ attach to a Node server (the adapter logs a warning when one does); use `BunWsAdapter` from `@softtor/bunnest-ws` and `BunIoAdapter` from `@softtor/bunnest-socket.io` instead |
| `supertest` | ❌ use `adapter.fetch()` |
| `multer` / `@nestjs/platform-express` interceptors | ✅ same interceptors from `@softtor/bunnest-platform` |
| Arbitrary Express middleware | ⚠️ see [Differences from Express](../differences-from-express/) |

Found something missing? [Open an issue](https://github.com/joao-oliveira-softtor/bunnest/issues) with a minimal controller.
