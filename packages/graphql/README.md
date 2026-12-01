# @softtor/bunnest-graphql

GraphQL drivers for `@nestjs/graphql` on `@softtor/bunnest-platform`. The official Apollo and Yoga drivers refuse the `bun` platform; these subclasses run them on the adapter.

```ts
import { BunYogaDriver } from '@softtor/bunnest-graphql/yoga';
// or: import { BunApolloDriver } from '@softtor/bunnest-graphql/apollo';

GraphQLModule.forRoot<YogaDriverConfig>({ driver: BunYogaDriver, autoSchemaFile: true });
```

Install `@softtor/bunnest-graphql@next` and the packages of the driver you use (`@graphql-yoga/nestjs` and `graphql-yoga`, or `@nestjs/apollo` and `@apollo/server`) next to `@nestjs/graphql` and `graphql`. 1.0 is in release candidate: until 1.0.0 is out, use the `next` tag (without it you get an older release candidate that does not match `@softtor/bunnest-platform@next`).
