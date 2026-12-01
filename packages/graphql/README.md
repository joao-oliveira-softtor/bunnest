# @softtor/bunnest-graphql

GraphQL drivers for `@nestjs/graphql` on `@softtor/bunnest-platform`. The official Apollo and Yoga drivers refuse the `bun` platform; these subclasses run them on the adapter.

```ts
import { BunYogaDriver } from '@softtor/bunnest-graphql/yoga';
// or: import { BunApolloDriver } from '@softtor/bunnest-graphql/apollo';

GraphQLModule.forRoot<YogaDriverConfig>({ driver: BunYogaDriver, autoSchemaFile: true });
```

Install the packages of the driver you use (`@graphql-yoga/nestjs` and `graphql-yoga`, or `@nestjs/apollo` and `@apollo/server`) next to `@nestjs/graphql` and `graphql`.
