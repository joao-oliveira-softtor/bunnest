---
title: Differences from Express
description: The handful of behaviors that differ from @nestjs/platform-express, and why.
---

The adapter matches Express wherever a test might notice: default content types, `404` and `500` body shapes, `charset` handling, route order. These are the intentional exceptions.

## Query strings use the simple parser

`?tag=a&tag=b` → `{ tag: ['a', 'b'] }`. Nested syntax like `?filter[name]=x` stays as a literal key. This is what Express 5 does by default too, but the Nest Express adapter turns on the extended `qs` parser. If you need nesting, set the `querystringParser` adapter option (`(str) => qs.parse(str)`), or parse `req.query` with `qs` in a pipe.

## `trustProxy` takes no hop count

Express' `trust proxy` accepts a number (`1`: trust the nearest hop). `trustProxy` takes `true`, a list of addresses, CIDRs or `loopback`/`linklocal`/`uniquelocal`, or a function, and throws on a number, as `@nestjs/platform-node` and Fastify do not count hops either: a client can add its own `X-Forwarded-For` entries, so name the proxies instead (`trustProxy: 'loopback'`, or your load balancer's subnet).

## `Buffer` return values are sent as bytes

```ts
@Get('png')
png() { return Buffer.from(...); }
```

sends `application/octet-stream` bytes. Express JSON-encodes a Buffer as `{"type":"Buffer","data":[...]}`, which nobody wants.

## `httpsOptions` forwards only what Bun's TLS accepts

`key`, `cert`, `ca`, `passphrase`, `requestCert`, `rejectUnauthorized`, `ciphers`, `serverName`, `ALPNProtocols` and the other `TLSOptions` of `Bun.serve` are passed through. Everything else is ignored with a warning: `pfx`, `minVersion`, `maxVersion`, `crl`, `ecdhCurve`, `honorCipherOrder`, `SNICallback` and so on. Bun cannot boot TLS from `pfx` alone (it would silently serve plain HTTP), so the adapter throws at startup when `httpsOptions` has no `key` and `cert`. Convert a `.pfx` to PEM files first.

## `app.set` only configures views

`app.set('views', ...)` and `app.set('view engine', ...)` work. Any other key (`trust proxy`, `etag`, ...) logs a warning and does nothing; pass `new BunAdapter({ trustProxy })` instead.

## CORS preflight has no `Content-Length`

The `204` answer to a preflight `OPTIONS` request carries no `content-length: 0` header, because Bun removes `Content-Length` from `204` responses (as RFC 9110 requires). Express sends it. Browsers do not care.

## Route order is first-match

Exactly like Express, and unlike Fastify. A `@Get(':id')` declared above `@Get('live')` shadows it. Declare parameterized routes after their static siblings, or use Nest's `specificity` route resolution.

## `charset` is added by Nest and `res.set()`, not by `res.setHeader()`

`@Header('Content-Type', 'text/plain')` and `res.set('Content-Type', 'text/plain')` produce `text/plain; charset=utf-8`. The Node-level `res.setHeader()` writes the value verbatim. This mirrors Express, where `res.set` normalizes and `setHeader` does not.

## `413` and `415` are mapped to Nest exceptions

Body-limit and charset failures surface as `PayloadTooLargeException` and `UnsupportedMediaTypeException`, so your exception filters see them. Express leaves them as generic errors.

A user error with status `413` or `415` keeps its message even with `expose: false`; Express answers the status text.

## `req.raw` does not exist

Nest reads `req.raw` as a Node `IncomingMessage` for SSE. The Web `Request` is exposed as `req.native` instead.

## No supertest

It needs a Node `http.Server`. Use [`adapter.fetch()`](../testing/).

## Express middleware compatibility

Works: anything that reads `req.headers`, `req.body`, `req.query`, `req.method`, `req.url` and writes with `res.setHeader`, `res.status`, `res.end`, `res.json`, `res.send`. Does not work: mounting sub-routers, rewriting `req.url` / `req.baseUrl`, or reaching into `IncomingMessage` internals. See the [migration guide](../migrating-from-express/) for replacements.
