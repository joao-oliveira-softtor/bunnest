import { ApolloServer, HeaderMap, type ApolloServerPlugin } from '@apollo/server';
import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo';

// ApolloDriver.registerServer() only serves express, fastify and node and refuses `bun`, so this
// mirrors registerExpress (@nestjs/apollo 14.2.2, dist/drivers/apollo-base.driver.js:236-274)
// on the adapter's router, through Apollo Server's framework-agnostic executeHTTPGraphQLRequest.
export class BunApolloDriver extends ApolloDriver {
  override async registerServer(options: ApolloDriverConfig): Promise<void> {
    const { typeDefs, resolvers, schema } = options;
    // No ApolloServerPluginDrainHttpServer: it needs a node:http server, and the adapter's close()
    // already waits for in-flight requests.
    const server = new ApolloServer({
      typeDefs,
      resolvers,
      schema,
      ...options,
      plugins: [...(options.plugins ?? []), rejectSubscriptions(this)],
    } as any);
    await server.start();
    this.apolloServer = server; // the inherited stop() uses it
    this.httpAdapterHost.httpAdapter.all(options.path!, (req: any, res: any, next: any) =>
      handle(server, options, req, res).catch(next),
    );
  }
}

/**
 * Without this plugin a `subscription` sent by POST runs `resolve` without the Nest guards
 * (apollo-base.driver.js:338-345). The method is private in @nestjs/apollo 14.2.2, the version
 * tested, so a missing one fails loudly instead of leaving subscriptions unguarded.
 */
function rejectSubscriptions(driver: ApolloDriver): ApolloServerPlugin {
  const create = (driver as any).createRejectSubscriptionsPlugin;
  if (typeof create !== 'function') {
    throw new Error(
      '@nestjs/apollo no longer has createRejectSubscriptionsPlugin; @softtor/bunnest-graphql was tested with @nestjs/apollo 14.2.2',
    );
  }
  return create.call(driver);
}

async function handle(
  server: ApolloServer<any>,
  options: ApolloDriverConfig,
  req: any,
  res: any,
): Promise<void> {
  const headers = new HeaderMap();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value !== undefined)
      headers.set(key, Array.isArray(value) ? value.join(', ') : String(value));
  }
  const r = await server.executeHTTPGraphQLRequest({
    httpGraphQLRequest: {
      method: req.method.toUpperCase(),
      headers,
      search: new URL(req.native.url).search,
      body: req.body ?? {}, // the landing page needs one (nestjs/graphql#3451), as in the official driver
    },
    context: () => (options.context as any)({ req, res }),
  });
  for (const [key, value] of r.headers) res.setHeader(key, value);
  res.status(r.status ?? 200);
  if (r.body.kind === 'complete') {
    res.send(r.body.string);
    return;
  }
  // Chunked bodies only come from incremental delivery (@defer), which needs graphql 17: outside
  // the supported peer range, so this path is not exercised by tests.
  for await (const chunk of r.body.asyncIterator) res.write(chunk);
  res.end();
}
