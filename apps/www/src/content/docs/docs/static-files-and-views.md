---
title: Static files and views
description: Serve a directory with Bun.file() and render templates with ejs, hbs, pug or your own engine.
---

## Static assets

```ts
app.useStaticAssets('public', { prefix: '/static', maxAge: '1d' });
```

Files are served with `Bun.file()` (zero-copy), with `Content-Type` inferred from the extension, a weak `ETag`, `Last-Modified`, `304` responses for `If-None-Match` / `If-Modified-Since`, and byte ranges (`206`, `416`, `If-Range`) so audio and video can seek.

| Option | Default | |
|---|---|---|
| `prefix` | `/` | URL path the directory is mounted under |
| `index` | `index.html` | Directory index file, or `false` |
| `maxAge` | | `Cache-Control: max-age`, in milliseconds or `'1d'`-style strings |
| `immutable` | `false` | Add `immutable` to `Cache-Control` |
| `dotfiles` | `ignore` | `allow`, `deny` (403) or `ignore` (404) |
| `redirect` | `true` | Redirect `/dir` to `/dir/` |
| `fallthrough` | `true` | Call `next()` for misses so Nest's 404 answers; `false` sends 404 directly |
| `extensions` | | Extensions to try when a path without one is missing, e.g. `['html']` serves `/about` from `about.html` |
| `acceptRanges` | `true` | Send `Accept-Ranges: bytes` (see [Differences from Express](../differences-from-express/#byte-ranges)) |
| `setHeaders` | | `(res, path, stat) => void`; runs first, so its headers win over the defaults |

Path traversal (`..`) and null bytes are rejected before touching the filesystem.

A symlink inside the static root that points outside it is followed and served. Express does the same. Keep symlinks out of public folders, or resolve the path with `realpath` in a guard before serving.

As with Express, `useStaticAssets` needs the directory as its first argument; calling it with only an options object throws `TypeError: root path must be a string`.

## Sending one file

```ts
@Get('report')
report(@Res() res: BunResponse) {
  res.download('/srv/reports/latest.pdf', 'report.pdf');
}

@Get('files/:name')
file(@Param('name') name: string, @Res() res: BunResponse) {
  res.sendFile(name, { root: '/srv/files' });
}
```

`res.sendFile(path, options?, callback?)` behaves like Express 5: `path` is absolute or relative to `root`, a `..` segment is refused with 403, dotfiles follow `dotfiles` (default `ignore`, 404), and the response gets `Content-Type`, `Accept-Ranges`, `ETag`, `Last-Modified`, `Cache-Control: public, max-age=0`, ranges and `304`. Without a callback a missing file reaches your exception filters as a 404 and a directory answers like an unmatched route; with a callback, the error is yours to answer. Options: `root`, `headers`, `dotfiles`, `maxAge`, `immutable`, `cacheControl`, `etag`, `lastModified`, `acceptRanges`. `res.download(path, filename?, options?, callback?)` adds `Content-Disposition: attachment`.

## View engines

```ts
app.setBaseViewsDir('views');
app.setViewEngine('ejs'); // or 'hbs' | 'handlebars' | 'pug'
```

```ts
@Get()
@Render('home')
home() {
  return { title: 'Hello' };
}
```

Install the engine you pick (`bun add ejs`). The extension is appended automatically (`home` → `views/home.ejs`).

### Custom engine

Any object with a `render(file, data)` method works, so you can plug in Eta, Nunjucks, or a function that renders JSX to a string:

```ts
app.setViewEngine({
  extension: 'eta',
  render: (file, data) => eta.renderFile(file, data),
});
```

`res.render(view, data)` is also available on `@Res()` handlers.

### Locals

```ts
app.setLocal('siteName', 'Cats'); // available in every view
```

`res.locals.user = user` (for example in a middleware) is available in the views of that request. When names collide the later wins: app locals, then `res.locals`, then the data your handler returns.

### Express-style configuration

```ts
app.set('views', 'views');
app.set('view engine', 'ejs');
app.engine('html', (path, options, cb) => cb(null, renderSomehow(path, options)));
```

`app.set` accepts only `views` and `view engine`; any other key logs a warning (see [Differences](../differences-from-express/)). A view engine name that is not installed or registered fails at the first render, as in Express, not at startup.
