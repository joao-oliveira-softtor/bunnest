# bunnest

[![CI](https://github.com/joao-oliveira-softtor/bunnest/actions/workflows/ci.yml/badge.svg)](https://github.com/joao-oliveira-softtor/bunnest/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@softtor/bunnest-platform)](https://www.npmjs.com/package/@softtor/bunnest-platform)
[![license](https://img.shields.io/npm/l/@softtor/bunnest-platform)](./LICENSE)

Run [NestJS](https://nestjs.com) natively on the [Bun](https://bun.com) runtime: an HTTP adapter built on `Bun.serve()`, with no Express and no `node:http` underneath, plus a project generator.

**[Documentation](https://joao-oliveira-softtor.github.io/bunnest/docs/getting-started/)** · [Compatibility](https://joao-oliveira-softtor.github.io/bunnest/docs/compatibility/) · [Benchmarks](https://joao-oliveira-softtor.github.io/bunnest/docs/benchmarks/) · [Roadmap](https://joao-oliveira-softtor.github.io/bunnest/docs/roadmap/)

1,155 of 1,155 applicable cases of the official NestJS 12.6.3 integration suite [have a test here](https://joao-oliveira-softtor.github.io/bunnest/docs/compatibility/#conformance-with-the-nestjs-test-suite). The fastest of the four NestJS HTTP adapters we measured on the Bun runtime (this one, `platform-express`, `platform-fastify` and `platform-node`). On a 6-vCPU VPS with Bun 1.5.0, 1.0.0-rc.3 served 29% more GET and 45% more POST requests per second than rc.2 ([benchmarks](https://joao-oliveira-softtor.github.io/bunnest/docs/benchmarks/)).

What does not work yet: [Differences from Express](https://joao-oliveira-softtor.github.io/bunnest/docs/differences-from-express/).

## Quick start

**1.0 is in release candidate.** Until 1.0.0 is out, install it with the `next` tag: `bunx @softtor/create-bunnest@next my-api`, `bun add @softtor/bunnest-platform@next` (same for the other packages). Without the tag you get 0.5.0.

Requires **Bun ≥ 1.4** (`bun upgrade`) and **NestJS ≥ 12**.

### New project

```bash
bunx @softtor/create-bunnest@next my-api
cd my-api
bun dev
```

This generates a NestJS 12 project with Zod validation, `bun test`, and no build step. Add `--adapter express` to start on Express instead (the generator's default before this release). All flags are in the [`@softtor/create-bunnest` README](./packages/create).

### Existing NestJS project

```bash
bun add @softtor/bunnest-platform@next
```

Pass the adapter to `NestFactory.create()`. This is the only code change:

```ts
// src/main.ts
import { NestFactory } from '@nestjs/core';
import { BunAdapter, type NestBunApplication } from '@softtor/bunnest-platform';
import { AppModule } from './app.module.js';

const app = await NestFactory.create<NestBunApplication>(AppModule, new BunAdapter());
await app.listen(3000);
```

```bash
bun src/main.ts
```

Controllers, pipes, guards, interceptors, filters, middleware, SSE, static assets and `@nestjs/swagger` work unchanged. For a larger app, read [Migrating from Express](https://joao-oliveira-softtor.github.io/bunnest/docs/migrating-from-express/) and [Differences from Express](https://joao-oliveira-softtor.github.io/bunnest/docs/differences-from-express/).

### Configure and test

```ts
new BunAdapter({
  trustProxy: true, // honor X-Forwarded-For / -Proto / -Host
  bodyLimit: '1mb', // default 100kb, same as Express
  serve: { idleTimeout: 120 }, // forwarded to Bun.serve()
});
```

Tests can run requests through the full Nest pipeline in-process, with no port and no supertest:

```ts
const adapter = new BunAdapter();
const app = moduleRef.createNestApplication(adapter);
await app.init();

const res = await adapter.fetch(new Request('http://localhost/users/1'));
expect(res.status).toBe(200);
```

More in [Configuration](https://joao-oliveira-softtor.github.io/bunnest/docs/configuration/) and [Testing](https://joao-oliveira-softtor.github.io/bunnest/docs/testing/).

## Packages

| Package | What | Status |
|---|---|---|
| [`@softtor/bunnest-platform`](./packages/platform) | HTTP adapter running Nest on `Bun.serve()` | ready |
| [`@softtor/create-bunnest`](./packages/create) | `nest new`, but on Bun: `bunx @softtor/create-bunnest@next my-api` | ready |
| [`@softtor/bunnest-ws`](./packages/ws) | WebSocket gateways on `Bun.serve({ websocket })`, on the HTTP port | ready |
| [`@softtor/bunnest-socket.io`](./packages/socket.io) | Socket.IO gateways on `Bun.serve()` through `@socket.io/bun-engine`, on the HTTP port | ready |
| [`@softtor/bunnest-graphql`](./packages/graphql) | `@nestjs/graphql` drivers for Yoga and Apollo on the adapter | ready |

## Repo layout

```
packages/platform   the adapter and its integration tests against real Nest apps
packages/ws         WebSocket gateways (@softtor/bunnest-ws)
packages/socket.io  Socket.IO gateways (@softtor/bunnest-socket.io)
packages/graphql    GraphQL drivers (@softtor/bunnest-graphql)
packages/create     the generator (@softtor/create-bunnest); templates/base is the starter it copies
examples/basic      minimal app: REST + Zod validation + SSE
bench/              same app on express / fastify / node / bun adapters, one runtime
apps/www            landing page + docs (Astro + Starlight)
```

## Contributing

Pull requests and bug reports are welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md), or [open an issue](https://github.com/joao-oliveira-softtor/bunnest/issues).

## License

[MIT](./LICENSE). bunnest started as a copy of [nestbun](https://github.com/mguay22/nestbun) by Michael Guay.
