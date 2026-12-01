// In-process hot-path measurement through the full Nest pipeline (guard, interceptor, pipes, router):
// numbers are relative (compare two builds on one machine), never published.
// Usage: bun bench/hot-path.ts            drives adapter.fetch(request)
//        bun bench/hot-path.ts --server   drives the fetch handler given to Bun.serve (crosses server.ts)
import 'reflect-metadata';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  ParseIntPipe,
  Param,
  Post,
  Query,
  type CallHandler,
  type CanActivate,
  type ExecutionContext,
  type NestInterceptor,
  type PipeTransform,
} from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { map } from 'rxjs';
import { BunAdapter } from '../packages/platform/src/index.js';

const MEASURE_MS = 1000;
const PASSES = 5;
const WARMUP_REQUESTS = 2000;
const serverMode = process.argv.includes('--server');

@Injectable()
class AllowGuard implements CanActivate {
  canActivate() {
    return true;
  }
}

@Injectable()
class PassInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(map((x) => x));
  }
}

// Hand-written: no class-validator is installed in the repo.
@Injectable()
class ItemPipe implements PipeTransform {
  transform(body: unknown) {
    const b = body as { name?: unknown; tags?: unknown } | null;
    if (
      typeof b !== 'object' ||
      b === null ||
      typeof b.name !== 'string' ||
      !Array.isArray(b.tags) ||
      !b.tags.every((t) => typeof t === 'string')
    )
      throw new BadRequestException('invalid item');
    return b as { name: string; tags: string[] };
  }
}

@Controller('items')
class ItemsController {
  @Get()
  list() {
    return { ok: true, n: 1 };
  }
  @Get(':id')
  one(@Param('id', ParseIntPipe) id: number, @Query('q') q: string) {
    return { id, q };
  }
  @Post()
  create(@Body(ItemPipe) body: { name: string; tags: string[] }) {
    return { received: body.tags.length };
  }
}

@Module({
  controllers: [ItemsController],
  providers: [
    { provide: APP_GUARD, useClass: AllowGuard },
    { provide: APP_INTERCEPTOR, useClass: PassInterceptor },
  ],
})
class AppModule {}

const adapter = new BunAdapter();
const app = await NestFactory.create(AppModule, adapter, { logger: false });

let send: (request: Request) => Promise<Response> | Response;
if (serverMode) {
  const realServe = Bun.serve;
  let captured: { fetch: (request: Request, server: unknown) => Promise<Response> | Response };
  const fakeServer = {
    port: 0,
    hostname: 'x',
    url: new URL('http://x/'),
    pendingRequests: 0,
    stop() {},
    reload() {},
    upgrade: () => false,
    requestIP: () => null,
    timeout() {},
  };
  (Bun as any).serve = (options: typeof captured) => {
    captured = options;
    return fakeServer;
  };
  try {
    await app.listen(0);
  } finally {
    (Bun as any).serve = realServe;
  }
  send = (request) => captured.fetch(request, fakeServer);
} else {
  await app.init();
  send = (request) => adapter.fetch(request);
}

const body = JSON.stringify({
  name: 'item',
  tags: Array.from({ length: 80 }, (_, i) => `tag-number-${i}`),
});
const base = 'http://localhost';
const scenarios: [string, number, () => Request][] = [
  ['get-json', 200, () => new Request(`${base}/items`)],
  ['get-param-query', 200, () => new Request(`${base}/items/42?q=abc&x=1`)],
  [
    'post-json-1k',
    201,
    () =>
      new Request(`${base}/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': String(body.length) },
        body,
      }),
  ],
  ['not-found', 404, () => new Request(`${base}/missing`)],
];

for (const [name, status, make] of scenarios) {
  const res = await send(make());
  if (res.status !== status) throw new Error(`${name}: expected ${status}, got ${res.status}`);
  await res.arrayBuffer();
  for (let i = 0; i < WARMUP_REQUESTS; i++) await (await send(make())).arrayBuffer();
}
// Scenarios take turns, PASSES times each, so a slow spell of the machine hits all of them alike.
const rates = new Map<string, number[]>();
for (let pass = 0; pass < PASSES; pass++) {
  for (const [name, , make] of scenarios) {
    let count = 0;
    const start = performance.now();
    let elapsed = 0;
    while ((elapsed = performance.now() - start) < MEASURE_MS) {
      await (await send(make())).arrayBuffer();
      count++;
    }
    rates.set(name, [...(rates.get(name) ?? []), (count / elapsed) * 1000]);
  }
}
console.log(
  `| scenario (${serverMode ? 'server' : 'fetch'}) | req/s (median of ${PASSES}) |\n| --- | --- |`,
);
for (const [name, list] of rates) {
  const median = list.sort((a, b) => a - b)[list.length >> 1]!;
  console.log(`| ${name} | ${Math.round(median)} |`);
}
await app.close();
