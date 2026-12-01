---
title: Roadmap
description: What is planned for bunnest after the HTTP adapter.
---

## Next

- **Measure against `@nestjs/platform-node`**: NestJS 12.3's `node:http` adapter also runs on Bun, and the benchmark script includes it (`ADAPTERS=node`). Measure it against this adapter on bare metal, then profile routing (it uses `find-my-way`) and body reading, and bring over what fits before claiming a lead.

## Later

- Make `--adapter bun` the default in `@softtor/create-bunnest` (multipart, which blocked it, has landed).
- GraphQL subscriptions over WebSocket (`graphql-ws`): `@softtor/bunnest-graphql` does not serve them yet. The server takes one upgrade hook, shared with `@softtor/bunnest-ws`; see [GraphQL](../graphql/).
- Stable HTTP/2: it works today through Bun's experimental `serve: { http2: true }` (see [Configuration](../configuration/)); what is missing is stability in Bun. HTTP/3 is untested.

## Not planned

- Running on Node. The adapter is Bun-native on purpose; on Node, use `@nestjs/platform-node` (NestJS 12.3+).
- Full Express middleware emulation. Anything beyond the documented compatible subset is out of scope.

Track progress and vote on items in [GitHub issues](https://github.com/joao-oliveira-softtor/bunnest/issues).
