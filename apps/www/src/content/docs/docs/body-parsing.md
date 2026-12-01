---
title: Body parsing
description: Default parsers, limits, raw bodies, and adding text or binary parsers.
---

## Defaults

JSON (`application/json` and `+json` types) and urlencoded bodies are parsed automatically, with a `100kb` limit, like `@nestjs/platform-express`, except that urlencoded bodies are flat unless you set `extended: true` (see [Nested urlencoded bodies](#nested-urlencoded-bodies)). Requests without a body, or with an unrecognized `Content-Type`, leave `req.body` undefined. A request with `Content-Length: 0` has a body, as in Express: JSON and urlencoded parse it as `{}`.

- Invalid JSON → `400 Bad Request` with the parser message.
- Top-level primitives (`"str"`, `42`) are rejected in strict mode, like body-parser.
- Bodies over the limit → `413 Payload Too Large`.
- Unsupported charsets → `415`.

## Charsets

The charset comes from the `Content-Type` parameter (name in any case, the first one wins, a quoted value is one token, an empty one means the default). A body with an invalid byte is read with U+FFFD in its place, not rejected.

- JSON accepts only `utf-*` charsets and ignores `defaultCharset` (always `utf-8`).
- `text` reads any charset `TextDecoder` knows. `iso-8859-1`, `latin1` and `ascii` are real latin1 (byte `0x80` is U+0080); `utf-16` takes its byte order from the byte order mark.
- urlencoded accepts `utf-8` and `iso-8859-1`. Options: `defaultCharset` (used when the request has none; any other value throws at startup), `charsetSentinel` (a `utf8=` pair in the body picks the charset and is dropped from the result), `interpretNumericEntities` (iso-8859-1 only: `&#9786;` becomes `☺`) and `parameterLimit` (default `1000`; more `&`-separated pairs answer `413` "too many parameters").

```ts
app.useBodyParser('urlencoded', { defaultCharset: 'iso-8859-1', charsetSentinel: true });
```

## Nested urlencoded bodies

`@nestjs/platform-express` parses urlencoded bodies with `qs`, so `a[b]=1` becomes `{ a: { b: '1' } }`. The adapter keeps them flat (`{ 'a[b]': '1' }`) unless you opt in. `extended: true` needs `qs` installed (`bun add qs`); without it `useBodyParser` throws at startup. It parses like body-parser's extended mode: `parameterLimit` still applies, and input nested deeper than 32 levels answers `400` "The input exceeded the depth".

```ts
app.useBodyParser('urlencoded', { extended: true });
```

Limits take `b`, `kb`, `mb`, `gb`, `tb` and `pb`, or `Infinity`.

Raise the limit for the whole app:

```ts
new BunAdapter({ bodyLimit: '5mb' });
```

## Raw body

Webhook signatures need the exact bytes:

```ts
const app = await NestFactory.create<NestBunApplication>(AppModule, new BunAdapter(), { rawBody: true });
```

```ts
@Post('stripe')
webhook(@RawBody() raw: Buffer, @Headers('stripe-signature') sig: string) { ... }
```

## More parsers

```ts
app.useBodyParser('text');                       // text/plain → string
app.useBodyParser('raw', { type: 'image/*' });   // → Buffer
app.useBodyParser('json', { limit: '10mb', type: 'application/vnd.custom+json' });
```

Parsers run in registration order and each one only handles requests whose `Content-Type` matches its `type`.

For `multipart/form-data` with `@UploadedFile()` and friends, see [File upload](../file-upload/).

## Turning parsing off

```ts
NestFactory.create(AppModule, new BunAdapter(), { bodyParser: false });
```

Then read the body yourself from the Web `Request`:

```ts
@Post('upload')
async upload(@Req() req: BunRequest) {
  const form = await req.native.formData();
  const file = form.get('file') as File;
}
```

`req.native` is the underlying Web `Request`. Its `json()`, `text()`, `arrayBuffer()` and `formData()` are all available as long as no parser consumed the body first.
