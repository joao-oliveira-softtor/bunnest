import { Readable, pipeline } from 'node:stream';
import { printSchema } from 'graphql';
import { YogaDriver, type YogaDriverConfig } from '@graphql-yoga/nestjs';

// YogaDriver.start() only serves the express, fastify and node platforms and refuses `bun`, so this
// mirrors what it does before choosing a platform (@graphql-yoga/nestjs 5.1.1, dist/cjs/index.js,
// YogaDriver.start l. 139-148 and AbstractYogaDriver.start l. 37-46) and mounts Yoga on the adapter.
export class BunYogaDriver extends YogaDriver {
  override async start(options: YogaDriverConfig): Promise<void> {
    if (options.definitions?.path) {
      if (!options.schema) throw new Error('Schema is required when generating definitions');
      await this.graphQlFactory.generateDefinitions(printSchema(options.schema), options);
    }
    const { conditionalSchema, ...rest } = {
      ...options,
      maskedErrors: options.maskedErrors ?? false,
      graphiql: options.graphiql ?? process.env['NODE_ENV'] !== 'production',
    } as YogaDriverConfig & { conditionalSchema?: any };
    const yoga = this.createYogaServer(conditionalSchema, rest as any);
    this.httpAdapterHost.httpAdapter.all(yoga.graphqlEndpoint, (req: any, res: any, next: any) =>
      handle(yoga, req, res).catch(next),
    );
  }
}

/** The Request Yoga should read: the original, or a rebuilt one when the body parser consumed it. */
function toRequest(req: any): Request {
  const native: Request = req.native;
  if (!req.bodyUsed) return native;
  // Same rule as @whatwg-node/server 0.13.3 (esm/utils.js:100-117) for an already-read body.
  const headers = new Headers(native.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  const { body } = req;
  let payload: string | Buffer | undefined;
  if (typeof body === 'string' || Buffer.isBuffer(body)) payload = body;
  else if (body && Object.keys(body).length > 0) {
    payload = JSON.stringify(body);
    if (!headers.get('content-type')?.includes('json'))
      headers.set('content-type', 'application/json');
  }
  return new Request(native.url, {
    method: native.method,
    headers,
    body: payload as BodyInit | undefined,
    signal: native.signal,
  });
}

async function handle(yoga: { fetch: Function }, req: any, res: any): Promise<void> {
  const r: Response = await yoga.fetch(toRequest(req), { req, res });
  res.status(r.status);
  r.headers.forEach((value, name) => {
    if (name !== 'set-cookie') res.setHeader(name, value);
  });
  const cookies = r.headers.getSetCookie();
  if (cookies.length) res.setHeader('set-cookie', cookies);
  const type = r.headers.get('content-type') ?? '';
  if (!r.body) res.end();
  else if (type.includes('text/event-stream') || type.includes('multipart/mixed')) {
    // pipeline (unlike pipe) destroys the Readable when `res` closes, which cancels Yoga's stream
    // and runs the subscription's finally. The no-op callback ignores the error: the client is gone
    // or Yoga already closed the stream with an error event.
    pipeline(Readable.fromWeb(r.body as any), res, () => {});
  } else res.send(Buffer.from(await r.arrayBuffer()));
}
