---
title: Migrating from Express
description: Migrate a NestJS app from Express to Bun. What changes when you swap @nestjs/platform-express for the bunnest adapter, and what to check.
---

Most apps migrate by changing one import. This page lists what to check.

## 1. Swap the adapter

```diff
- import { NestExpressApplication } from '@nestjs/platform-express';
+ import { BunAdapter, type NestBunApplication } from '@softtor/bunnest-platform';

- const app = await NestFactory.create<NestExpressApplication>(AppModule);
+ const app = await NestFactory.create<NestBunApplication>(AppModule, new BunAdapter());
```

1.0 is in release candidate: until 1.0.0 is out, install with the `next` tag as shown (without it you get 0.5.0).

```bash
bun add @softtor/bunnest-platform@next
```

## 2. Replace the run scripts

```json title="package.json"
{
  "scripts": {
    "dev": "bun --watch src/main.ts",
    "start": "bun src/main.ts",
    "test": "bun test"
  }
}
```

`nest build` and `dist/` are no longer needed. Keep `tsc --noEmit` as a type-check step if you like.

## 3. Check your `@Res()` handlers

`res` is a `BunResponse`. It has the Express surface you already use: `status()`, `set()`, `json()`, `send()`, `redirect()`, `cookie()`, `sendFile()`, `write()`, `end()`, plus the Node `ServerResponse` methods (`setHeader`, `writeHead`, `flushHeaders`).

Type it explicitly if you were importing `Response` from Express:

```ts
import type { BunResponse } from '@softtor/bunnest-platform';

@Get('download')
download(@Res() res: BunResponse) {
  res.set('Content-Disposition', 'attachment; filename="report.csv"');
  res.send(csv);
}
```

## 4. Check third-party Express middleware

Middleware that only reads `req.headers`, `req.body`, `req.query`, `req.method` and writes through `res.setHeader`, `res.status`, `res.end` or `res.json` works as-is. That covers `cors`, most loggers, and most auth checks.

Middleware that mounts Express sub-routers, rewrites `req.url`, or reaches into `IncomingMessage` internals does not. Common cases and their replacements:

| Express middleware | On the Bun adapter |
|---|---|
| `express.static` | `app.useStaticAssets(dir, options)` |
| `express.json()` / `urlencoded()` | registered by default; `app.useBodyParser('text')` for more |
| `cookie-parser` | works unchanged: `app.use(cookieParser(secret))` |
| `multer` | import `FileInterceptor` & co. from `@softtor/bunnest-platform` and `bun add multer`; see [File upload](../file-upload/) |
| `helmet` | Nest 12's `app.useSecurityHeaders()` |

## 5. Uploads

Change the import and install multer; the rest of the controller stays as it is. Without `multer` the app does not start, and the error tells you what to install: `FileInterceptor needs the "multer" package: bun add multer`.

```diff
- import { FileInterceptor } from '@nestjs/platform-express';
+ import { FileInterceptor } from '@softtor/bunnest-platform';
```

```bash
bun add multer
```

See [File upload](../file-upload/).

## 6. Express settings with `app.set`

`trust proxy`, `query parser`, `strict routing` and `case sensitive routing` work, plus `views` and `view engine`; `x-powered-by` is accepted silently, and any other key logs a warning and does nothing. `'extended'` needs `qs` (`bun add qs`), and without it the app fails at startup with `app.set('query parser', 'extended') needs the "qs" package: bun add qs`. The two routing settings only take effect before the first route is registered, so set them before `app.listen()`.

```ts
app.set('trust proxy', 1);
app.set('query parser', 'extended'); // bun add qs
app.set('strict routing', true);
await app.listen(3000);
```

See [Configuration](../configuration/).

## 7. `res.sendFile()` and `res.download()`

They work as in Express: `root`, ranges, `ETag` and `304`.

```ts
@Get('files/:name')
file(@Param('name') name: string, @Res() res: BunResponse) {
  res.sendFile(name, { root: '/srv/files' });
}
```

One difference: a missing file answers `404 Not Found` without the absolute path that Express puts in the error message. See [Differences from Express](../differences-from-express/#ressendfile-errors-and-callback) and [Static files and views](../static-files-and-views/).

## 8. `express-session` and `compression`

Both are plain Express middleware and work unchanged with `app.use(...)`; nothing to migrate.

```ts
import compression from 'compression';
import session from 'express-session';

app.use(compression());
app.use(session({ secret: 'change-me', resave: false, saveUninitialized: false }));
```

## 9. Tests

supertest needs a Node `http.Server`. Use the in-process `adapter.fetch()` instead, see [Testing without a port](../testing/).

## 10. What can break

- Nested urlencoded forms (`a[b]=1`) are flat by default here, while Nest's Express adapter nests them: `bun add qs` and `app.useBodyParser('urlencoded', { extended: true })`. See [Differences from Express](../differences-from-express/#urlencoded-bodies-are-flat-by-default).
- `httpsOptions` without `key` and `cert` (for example `pfx` only) stops startup. See [Differences from Express](../differences-from-express/#httpsoptions-forwards-only-what-buns-tls-accepts).
- `@nestjs/platform-ws` and `@nestjs/platform-socket.io` become `@softtor/bunnest-ws` and `@softtor/bunnest-socket.io`, and `@softtor/bunnest-ws` refuses `verifyClient` at startup. See [WebSockets](../websockets/).
- supertest does not work; use `adapter.fetch()`. See [Differences from Express](../differences-from-express/#no-supertest).
- `@nestjs/serve-static` still needs `express` installed. See [Compatibility](../compatibility/).
- Bun caps bodies at `serve.maxRequestBodySize` (128 MiB) and may reset the connection on the 413. See [Differences from Express](../differences-from-express/#bun-caps-every-request-body-uploads-included).
- `app.close()` drains for 10 s (`serve.shutdownTimeout`). See [Differences from Express](../differences-from-express/#appclose-drains-for-a-limited-time).
- `req.raw` is now `req.native`. See [Differences from Express](../differences-from-express/#reqraw-does-not-exist).
- Statuses outside 200-599 answer 500. See [Differences from Express](../differences-from-express/#statuses-outside-200-599-answer-500).
- `Buffer` return values are sent as bytes. See [Differences from Express](../differences-from-express/#buffer-return-values-are-sent-as-bytes).

The full list: [Differences from Express](../differences-from-express/).
