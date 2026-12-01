---
title: Configuration
description: BunAdapter options and the Bun.serve() settings it forwards.
---

```ts
new BunAdapter({
  trustProxy: true,
  maxParamLength: 100,
  bodyLimit: '1mb',
  serve: {
    idleTimeout: 120,
    maxRequestBodySize: 128 * 1024 * 1024,
    shutdownTimeout: 10_000,
    reusePort: true,
  },
});
```

## Adapter options

| Option | Default | What it does |
|---|---|---|
| `trustProxy` | `false` | Use `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host` for `req.ip`, `req.ips`, `req.protocol` and `req.hostname`. `true` trusts every hop. To trust only some proxies, pass a hop count as Express does (`1`: the nearest proxy, counted from the socket), a comma-separated string or an array of IPs, CIDRs and `loopback`, `linklocal`, `uniquelocal` (`'loopback, 10.0.0.0/8'`), or a function `(addr, hop) => boolean`. Requests run in-process with `adapter.fetch()` have no socket: a list trusts nothing, a hop count counts the missing socket as its first hop, and a function receives `undefined` as the address. |
| `maxParamLength` | no limit | Longest value (after decoding) a string route parameter may have. A route with a longer one does not match; if no other route serves the request, the answer is `414 Route parameter too long`. `@nestjs/platform-node` limits to 100; Express does not limit. Wildcard parameters are not limited. |
| `querystringParser` | flat | Function `(str) => object` that parses the query string, without the `?` (an empty string when there is none). Pass `(str) => qs.parse(str)` for nested objects. |
| `bodyLimit` | `'100kb'` | Size limit for the built-in JSON and urlencoded parsers, matching Express. Bodies over the limit get a `413`. |
| `serve` | | Options forwarded to `Bun.serve()`, below. |

## Express settings (`app.set`)

`app.set(key, value)` honors these Express settings; set them before `app.init()` or `app.listen()`. `app.enable(key)` and `app.disable(key)` work too, and `app.set(key)` reads the value back. Other keys are stored and log a warning, except `x-powered-by`, which is accepted silently.

| Key | Values |
| --- | --- |
| `trust proxy` | the same as the `trustProxy` option: `true`, a hop count, a list or CIDRs, `'loopback'`, or `(addr, hop) => boolean` |
| `query parser` | `'simple'` or `true` (default), `'extended'` (needs `bun add qs`), `false` (empty `req.query`) or `(str) => object` |
| `strict routing` | `true` makes `/a/` not match a route declared as `a`. Takes effect only before the first route is registered; later it logs a warning and is ignored |
| `case sensitive routing` | `true` makes `/A` not match a route declared as `a`, in routes and middleware. Same timing as `strict routing` |

`app.set` overrides the matching adapter option.

## `serve` options

| Option | Default | What it does |
|---|---|---|
| `idleTimeout` | `120` | Seconds a connection may sit idle before Bun closes it. Max 255, `0` disables. Bun's own default is 10, which is too short for slow handlers. |
| `maxRequestBodySize` | 128 MiB | Hard cap enforced by Bun before the adapter sees the body. |
| `shutdownTimeout` | `10000` | Milliseconds `app.close()` waits for in-flight requests before dropping them. |
| `reusePort` | `false` | Let several processes bind the same port (cluster mode). |
| `tls` | | TLS options. Set automatically from Nest's `httpsOptions`. |
| `http2` | | Bun's experimental HTTP/2: cleartext prior knowledge (`curl --http2-prior-knowledge`), or ALPN `h2` over TLS. HTTP/1.1 is still served on the same port. Tested on Bun 1.4.5. |
| `development` | | Bun's development mode (verbose errors). |

## Nest application options

These `NestFactory.create()` options are honored:

- `httpsOptions` maps `key`, `cert`, `ca` and `passphrase` to Bun's TLS config.
- `rawBody: true` exposes the unparsed body as `req.rawBody` (a `Buffer`).
- `bodyParser: false` skips the default parsers.
- `forceCloseConnections: true` drops in-flight requests on `app.close()` instead of draining.
- `return503OnClosing: true` answers `503` with `Connection: close` while shutting down, also to a request queued behind an in-flight one on the same keep-alive connection (in-flight responses keep their connection; a graceful close that had requests in flight waits 50 ms more for such a request).
- `cors` and `app.enableCors()` use the `cors` package with the same options as Express.

## Listening

```ts
await app.listen(3000);                 // all interfaces
await app.listen(3000, '127.0.0.1');    // one interface
await app.listen(0);                    // random free port; read it with app.getUrl()
await app.listen('/tmp/api.sock');      // unix socket
```

`app.getHttpServer()` returns a `BunHttpServer`: an `EventEmitter` with `listen`, `close`, `address()` and a `bun` property holding the live `Bun.serve()` instance. Without a host, `address()` reports `0.0.0.0` (Bun listens on every interface), so `app.getUrl()` gives `http://127.0.0.1:<port>`.
