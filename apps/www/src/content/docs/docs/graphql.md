---
title: GraphQL
description: GraphQL with @nestjs/graphql on Bun.serve, through BunYogaDriver and BunApolloDriver from @softtor/bunnest-graphql.
---

`@nestjs/graphql` on `@softtor/bunnest-platform`. The official Yoga and Apollo drivers refuse the `bun` platform; `@softtor/bunnest-graphql` ships a driver for each that runs on the adapter. Resolvers, guards, interceptors and the rest of Nest work unchanged.

1.0 is in release candidate: until 1.0.0 is out, install with the `next` tag as shown (without it you get an older release candidate that does not match `@softtor/bunnest-platform@next`).

Yoga:

```bash
bun add @softtor/bunnest-graphql@next @nestjs/graphql graphql graphql-yoga @graphql-yoga/nestjs
```

```ts
import { GraphQLModule } from '@nestjs/graphql';
import type { YogaDriverConfig } from '@graphql-yoga/nestjs';
import { BunYogaDriver } from '@softtor/bunnest-graphql/yoga';

GraphQLModule.forRoot<YogaDriverConfig>({ driver: BunYogaDriver, autoSchemaFile: true });
```

Apollo:

```bash
bun add @softtor/bunnest-graphql@next @nestjs/graphql graphql @apollo/server @nestjs/apollo
```

```ts
import { GraphQLModule } from '@nestjs/graphql';
import type { ApolloDriverConfig } from '@nestjs/apollo';
import { BunApolloDriver } from '@softtor/bunnest-graphql/apollo';

GraphQLModule.forRoot<ApolloDriverConfig>({ driver: BunApolloDriver, autoSchemaFile: true });
```

There is no root entry: import each driver from its own path, so you only need the packages of the one you use. Minimum versions: `@nestjs/graphql` 14.2.2, `graphql` 16.11, `@nestjs/apollo` 14.2 (14.2.2 or a later 14.2.x), `@apollo/server` 5.5.3, `@graphql-yoga/nestjs` 5.1.1, `graphql-yoga` 6.1.1, NestJS 12, and the same version of `@softtor/bunnest-platform` as this package.

## Behavior

- Both drivers register the endpoint (`path`, default `/graphql`, with the global prefix) as an exact route. A request to `/graphql/anything` is not served, unlike the Yoga driver on Express, which also answers sub-paths.
- Queries, mutations and variables work over POST (JSON or urlencoded) and GET. `@Context('req')` gives the adapter's request, and guards and interceptors on resolvers run as usual. GraphQL runs next to REST controllers in the same app.
- Yoga serves GraphiQL and subscriptions over Server-Sent Events (SSE); a subscription stops when the client disconnects. `conditionalSchema` works.
- Security, same as Yoga on Express: `BunYogaDriver` accepts a POST with `application/x-www-form-urlencoded`, a form any site can submit, and runs no CSRF check on it. If you authenticate with cookies, turn on [Yoga's CSRF prevention plugin](https://the-guild.dev/graphql/yoga-server/docs/features/csrf-prevention), `@graphql-yoga/plugin-csrf-prevention` (installed separately), through the driver's `plugins` option, or require a header a plain form cannot send (a non-simple header):

  ```bash
  bun add @graphql-yoga/plugin-csrf-prevention
  ```

  ```ts
  import { useCSRFPrevention } from '@graphql-yoga/plugin-csrf-prevention';

  GraphQLModule.forRoot({
    driver: BunYogaDriver,
    plugins: [useCSRFPrevention({ requestHeaders: ['x-graphql-yoga-csrf'] })],
  });
  ```
- Apollo serves GraphiQL on a GET with `Accept: text/html`. CSRF prevention is on: a GET or urlencoded request needs the `apollo-require-preflight` header. A `subscription` sent by POST is refused with 400.
- Apollo runs without `ApolloServerPluginDrainHttpServer`: `app.close()` already waits for in-flight requests.
- `BunApolloDriver` relies on a private method of `@nestjs/apollo` (`createRejectSubscriptionsPlugin`). It is tested with 14.2.2 and fails with a clear error if a newer release removes it.

## Not supported

- `graphql-ws` (subscriptions over WebSocket). The server accepts one upgrade hook, which `@softtor/bunnest-ws` also uses; see the [roadmap](../roadmap/). Use Yoga's SSE subscriptions. With `BunApolloDriver` and `subscriptions: { 'graphql-ws': ... }` the app still boots, but `BunAdapter` logs a warning that a WebSocket adapter listens for Node's `upgrade` event (the message mentions ws/Socket.IO gateways), and a WebSocket connection to the GraphQL path is answered with 400. Leave `subscriptions` unset.
- Subscriptions on Apollo over HTTP: Apollo Server 5 does not serve them.
- Apollo Federation and gateway.
- Mercurius: it is a Fastify plugin.
- Sub-paths of the endpoint (see Behavior).
