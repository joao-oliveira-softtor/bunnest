---
title: Differences from Express
description: The handful of behaviors that differ from @nestjs/platform-express, and why.
---

The adapter matches Express wherever a test might notice: default content types, `404` and `500` body shapes, `charset` handling, route order. These are the intentional exceptions.

## Query strings use the simple parser

`?tag=a&tag=b` → `{ tag: ['a', 'b'] }`. Nested syntax like `?filter[name]=x` stays as a literal key. Express 5 does this by default too, and the Nest Express adapter does not turn on `qs` either. For nesting, call `app.set('query parser', 'extended')` (or pass the `querystringParser` adapter option). `'extended'` needs `qs` installed (`bun add qs`): Express bundles it, the adapter does not, so through Nest's `app.set`, a missing `qs` makes the app fail at startup.

## Urlencoded bodies are flat by default

`a[b]=1` in a form body stays `{ 'a[b]': '1' }`. `@nestjs/platform-express` registers its urlencoded parser with `extended: true`, which nests it with `qs` as `{ a: { b: '1' } }`. For the same result call `app.useBodyParser('urlencoded', { extended: true })`. It needs `qs` installed (`bun add qs`): Express bundles it, the adapter does not, so a missing `qs` makes `useBodyParser` throw at startup. The extended mode follows body-parser (`parameterLimit`, a `400` past 32 levels of nesting). See [Body parsing](../body-parsing/#nested-urlencoded-bodies).

## `Buffer` return values are sent as bytes

```ts
@Get('png')
png() { return Buffer.from(...); }
```

sends `application/octet-stream` bytes. Express JSON-encodes a Buffer as `{"type":"Buffer","data":[...]}`, which nobody wants.

## `httpsOptions` forwards only what Bun's TLS accepts

`key`, `cert`, `ca`, `passphrase`, `requestCert`, `rejectUnauthorized`, `ciphers`, `serverName`, `ALPNProtocols` and the other `TLSOptions` of `Bun.serve` are passed through. Everything else is ignored with a warning: `pfx`, `minVersion`, `maxVersion`, `crl`, `ecdhCurve`, `honorCipherOrder`, `SNICallback` and so on. Bun cannot boot TLS from `pfx` alone (it would silently serve plain HTTP), so the adapter throws at startup when `httpsOptions` has no `key` and `cert`. Convert a `.pfx` to PEM files first.

## `app.set` supports a subset of Express settings

`views`, `view engine`, `trust proxy`, `query parser`, `strict routing` and `case sensitive routing` work. Any other key (`etag`, ...) logs a warning and does nothing, except `x-powered-by`, which is accepted silently because the adapter never sends that header.

## `strict routing` and `case sensitive routing` only apply before routes exist

`app.set('strict routing', true)` and `app.set('case sensitive routing', true)` work until the first route or middleware is registered (Nest does that in `app.init()` / `app.listen()`). After that the adapter logs a warning and ignores the change, so the router never mixes strict and loose layers. With the Nest Express adapter, Express reads these keys from the Express instance you pass to `ExpressAdapter`, so set them there; `app.set` after `NestFactory.create` has no effect there either.

## CORS preflight has no `Content-Length`

The `204` answer to a preflight `OPTIONS` request carries no `content-length: 0` header, because Bun removes `Content-Length` from `204` responses (as RFC 9110 requires). Express sends it. Browsers do not care.

## Route order is first-match

Exactly like Express, and unlike Fastify. A `@Get(':id')` declared above `@Get('live')` shadows it. Declare parameterized routes after their static siblings, or use Nest's `specificity` route resolution.

## `charset` is added by Nest and `res.set()`, not by `res.setHeader()`

`@Header('Content-Type', 'text/plain')` and `res.set('Content-Type', 'text/plain')` produce `text/plain; charset=utf-8`. The Node-level `res.setHeader()` writes the value verbatim. This mirrors Express, where `res.set` normalizes and `setHeader` does not.

## Statuses outside 200-599 answer `500`

Express sends any status, such as `res.status(600)`. Bun's `Response` rejects every code outside 200-599 except 101, so the adapter answers a plain `500 Internal Server Error` instead.

## Bun caps every request body, uploads included

`Bun.serve()` rejects a body above `serve.maxRequestBodySize` (128 MiB by default) with `413` before multer sees it, and drops a connection idle longer than `serve.idleTimeout`. Express has neither cap. Raise them for large or slow [uploads](../file-upload/).

The `413` also closes the connection early: when a body is over `serve.maxRequestBodySize` (Bun answers, the adapter never sees it), Bun sends the `413` and closes the connection without reading the rest of the body. A client that is still uploading may see a connection reset (`ECONNRESET`/`EPIPE`) instead of the `413`. Express (body-parser) reads and discards the rest, so the client always gets the `413`. Keep a size check on the client before uploading, and treat a reset during a large upload as probably "too large" when you know the server limit (measured on Bun 1.4.5).

## Requests Bun rewrites or rejects before the adapter runs

Bun parses the request line and headers first, so a few requests never reach the router the way Express sees them (measured on Bun 1.4.5):

- **GET and HEAD bodies are dropped.** `req.body` is `{}` for a `GET` that carries a body. Express parses it.
- **`Content-Encoding: gzip` request bodies get `400`.** Express inflates them. A `br` or `deflate` label on a plain-text body is accepted, where Express (5.3.0, measured with `express.text()` and `express.json()`) answers `400` for a body that is not really compressed. There is no decompression bomb to defend against.
- **The query string has no 1000-pair cap.** Express truncates at 1000 keys. Here the limit is Bun's header size, near 16 KB.
- **The path is normalized first.** `./`, `%2e%2e` and `#` in the path are resolved before routing, so the router and its middleware always see the cleaned path.
- **Odd request targets.** A target of `*` (`OPTIONS *`, `GET *users`) gets an empty `400` from Bun, where Express answers `404`. An absolute-form target with a query (`http://host?a/users`) becomes `/?a/users`.
- **`X-Forwarded-Proto` is lowercased.** `HTTPS` gives `req.protocol === 'https'`, and an empty first entry (`,https`) gives `http`. Express keeps the case and returns `''`.

## The last-resort `404` is plain

When no Nest handler matches, the router sends `Cannot GET /path` as `text/html`. Express wraps it in an HTML page and adds a `Content-Security-Policy` and `X-Content-Type-Options: nosniff`. Nest's own `404` for unmatched routes is a JSON `NotFoundException` on both, so this only shows when a filter is bypassed.

## Smaller API differences

- **View engines get `settings.views` only.** A function registered with `app.engine()` receives `options.settings` with just `views`, not Express's whole settings object.
- **`req.app` exposes only `locals`.** It is not the Express application.
- **`app.use(['/a', '/a/b'], fn)` registers one layer per path.** Where two paths in the list both match a request, the handler runs twice. Express registers one layer for the whole list.
- **Custom reason phrases are dropped.** Bun always sends the standard one, whether set with `res.statusMessage` or given to `writeHead(code, message)`. `writeHead` still rejects control characters in the message, like Node; a `res.statusMessage` assigned directly is not checked.

## Byte ranges

Bun answers `Range` requests on its own for any whole file sent with `Bun.file()`, so with `acceptRanges: false` the whole file goes out as a stream Bun does not slice: a request with `Range` gets the whole file with `200`, as in Express. A large file is sent `chunked`, without `Content-Length`, because Bun would otherwise answer the range itself; a small one that is read at once may still carry it (see "Streaming responses"). A range that cannot be satisfied gets `416` with `Content-Range: bytes */<size>` from `useStaticAssets`; Express's `serve-static` passes it on and, with `fallthrough`, ends in a 404. Several ranges in one request get the whole file with `200`, as in Express.

## `res.sendFile()` errors and callback

- A missing file is a Nest `HttpException` with status 404 and the message `Not Found` (plus `code: 'ENOENT'`, `status` and `statusCode`). Express passes the `fs` error, whose message holds the absolute path.
- The callback runs once the file is handed to Bun, not when the last byte reaches the client. If reading fails after that, the connection is cut.

## Streaming responses

Six limits of `Bun.serve()` show up when a handler streams (measured on Bun 1.4.5):

- **Headers wait for the first byte.** Bun sends the status and headers together with the first non-empty chunk, so a stream that yields an empty chunk first does not flush its headers early.
- **No pipelined async requests.** A client that sends a second request on the same connection before the first answer is complete gets nothing back while the first handler is async. Browsers and `fetch()` do not pipeline.
- **Content-Length or chunked.** When a stream is already closed by the time Bun reads it, Bun sends `Content-Length` instead of `Transfer-Encoding: chunked`. The body is the same.
- **`fetch()` responses keep their encoding headers.** Returning what `fetch()` gives you sends the already decoded body still labelled with the upstream `Content-Encoding` and `Content-Length`, so a client that honours `Content-Encoding: gzip` fails to decode it. Bun's `fetch()` reports `Response.type` as `'default'`, which is how Nest tells a fetched response from one you built. Return a new `Response` without those two headers instead:

  ```ts
  const upstream = await fetch(url);
  const headers = new Headers(upstream.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(upstream.body, { status: upstream.status, headers });
  ```

- **Long streams lose Content-Length.** Bun drops `Content-Length` on a streamed body that is still open when sent and uses chunked.
- **HEAD without a known length says `Content-Length: 0`.** Bun adds it to any body-less answer; Node leaves it out. Give a `StreamableFile` its `length` when you know it.

## Same as Express: known risks

These behave the same as on Express, so a migration neither adds nor removes them.

- A symlink inside a static folder that points outside it is followed and served. Keep symlinks out of public folders. See [Static files and views](../static-files-and-views/).
- An upload cut halfway can leave a partial file on disk with multer's `diskStorage`. Sweep the destination folder on a schedule. See [File upload](../file-upload/#limits).

## `req.raw` does not exist

Nest reads `req.raw` as a Node `IncomingMessage` for SSE. The Web `Request` is exposed as `req.native` instead.

## `app.close()` drains for a limited time

`app.close()` waits for in-flight requests (an open SSE stream, a long poll) only up to `serve.shutdownTimeout` (10 s by default) and then drops them, while Node and Express wait without limit; raise the option to wait longer.

## No supertest

It needs a Node `http.Server`. Use [`adapter.fetch()`](../testing/).

## `listen()` errors on macOS

On macOS, Bun rejects `app.listen()` on an address it cannot bind with a plain `Error` ("Failed to start server"), without the `code` (for example `EADDRNOTAVAIL`) that Node and Bun on Linux set. `EADDRINUSE` keeps its code on both.

## Express middleware compatibility

Works: anything that reads `req.headers`, `req.body`, `req.query`, `req.method`, `req.url` and writes with `res.setHeader`, `res.status`, `res.end`, `res.json`, `res.send`. Does not work: mounting sub-routers, rewriting `req.url` / `req.baseUrl`, or reaching into `IncomingMessage` internals. See the [migration guide](../migrating-from-express/) for replacements.
