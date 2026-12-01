// In-process hot-path measurement through the full Nest pipeline (guard, interceptor, pipes, router):
// numbers are relative (compare two builds on one machine), never published.
// Usage: bun bench/hot-path.ts [--server] [--pairs N] [--slice N] [<dirA> [<dirB>]]
// Each dir holds an adapter `src` tree (default packages/platform/src), relative to the repo root.
// Two dirs run in ONE process, in paired ABBA slices, so machine load hits both builds alike
// (separate processes of identical builds differed up to 14% on WSL). Without --server it drives
// adapter.fetch(request); with it, the fetch handler given to Bun.serve (crosses server.ts).
// A slice is a fixed number of requests (--slice, default 10000) timed in CPU microseconds
// (process.cpuUsage), so whole-second stalls of the machine do not count; ratios < 1 mean B is faster.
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
import { resolve } from 'node:path';

const WARMUP_REQUESTS = 2000;
const args = process.argv.slice(2);
const serverMode = args.includes('--server');
const flag = (name: string, fallback: number) => {
  const at = args.indexOf(name);
  return at < 0 ? fallback : Number(args[at + 1]);
};
const PAIRS = flag('--pairs', 30);
const SLICE = flag('--slice', 10000);
const dirs = args.filter(
  (a, i) => !a.startsWith('--') && args[i - 1] !== '--pairs' && args[i - 1] !== '--slice',
);
if (dirs.length === 0) dirs.push('packages/platform/src');
if (!(PAIRS > 0 && SLICE > 0)) throw new Error('--pairs and --slice need a number above 0');
if (dirs.length > 2) throw new Error(`at most two adapter dirs, got ${dirs.length}`);
const repoRoot = resolve(import.meta.dir, '..');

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

type Send = (request: Request) => Promise<Response> | Response;

async function makeApp(dir: string) {
  const { BunAdapter } = await import(resolve(repoRoot, dir, 'index.ts'));
  const adapter = new BunAdapter();
  const app = await NestFactory.create(AppModule, adapter, { logger: false });
  let send: Send;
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
  return { app, send };
}

const body = JSON.stringify({
  name: 'item',
  tags: Array.from({ length: 80 }, (_, i) => `tag-number-${i}`),
});
const base = 'http://localhost';
// What a browser sends, so header parsing costs what it costs in production.
const browser = {
  host: 'localhost',
  'user-agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-encoding': 'gzip, deflate, br',
  'accept-language': 'en-US,en;q=0.9,pt-BR;q=0.8',
  connection: 'keep-alive',
  cookie: 'session=abc123def456; theme=dark; _ga=GA1.2.123456789.1700000000',
};
const scenarios: [string, number, () => Request][] = [
  ['get-json', 200, () => new Request(`${base}/items`, { headers: browser })],
  ['get-param-query', 200, () => new Request(`${base}/items/42?q=abc&x=1`, { headers: browser })],
  [
    'post-json-1k',
    201,
    () =>
      new Request(`${base}/items`, {
        method: 'POST',
        headers: {
          ...browser,
          'content-type': 'application/json',
          'content-length': String(body.length),
        },
        body,
      }),
  ],
  ['not-found', 404, () => new Request(`${base}/missing`, { headers: browser })],
];

// A second copy of Nest between builds would skew the comparison: check before building anything.
if (dirs.length > 1) {
  for (const pkg of ['@nestjs/core', '@nestjs/common']) {
    const found = new Set(
      ['bench', ...dirs].map((d) => Bun.resolveSync(pkg, resolve(repoRoot, d))),
    );
    if (found.size > 1) throw new Error(`builds resolve different ${pkg}: ${[...found]}`);
    console.log(`${pkg} shared by all builds: ${[...found][0]}`);
  }
}

const apps = [];
for (const dir of dirs) apps.push(await makeApp(dir));
for (const { send } of apps) {
  for (const [name, status, make] of scenarios) {
    const res = await send(make());
    if (res.status !== status) throw new Error(`${name}: expected ${status}, got ${res.status}`);
    await res.arrayBuffer();
    for (let i = 0; i < WARMUP_REQUESTS; i++) await (await send(make())).arrayBuffer();
  }
}
// CPU microseconds per request over SLICE requests.
async function slice(send: Send, make: () => Request) {
  const start = process.cpuUsage();
  for (let i = 0; i < SLICE; i++) await (await send(make())).arrayBuffer();
  const { user, system } = process.cpuUsage(start);
  return (user + system) / SLICE;
}

const quantile = (list: number[], q: number) =>
  [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))]!;
const median = (list: number[]) => quantile(list, 0.5);
// Scenarios take turns pair by pair, so a slow spell of the machine hits all of them alike.
// cost[scenario][app] = µs/req per slice; ABBA: even pairs run A then B, odd pairs B then A.
const cost = scenarios.map(() => apps.map(() => [] as number[]));
for (let pair = 0; pair < PAIRS; pair++) {
  for (const [s, [, , make]] of scenarios.entries()) {
    const order = apps.map((_, i) => i);
    if (pair % 2) order.reverse();
    for (const a of order) cost[s]![a]!.push(await slice(apps[a]!.send, make));
  }
}

const mode = serverMode ? 'server' : 'fetch';
const f = (n: number) => n.toFixed(3);
if (apps.length === 1) {
  console.log(
    `| scenario (${mode}) | µs/req (median of ${PAIRS}) | req/s equivalent |\n| --- | --- | --- |`,
  );
  for (const [s, [name]] of scenarios.entries()) {
    const us = median(cost[s]![0]!);
    console.log(`| ${name} | ${us.toFixed(2)} | ${Math.round(1e6 / us)} |`);
  }
} else {
  console.log(
    `| scenario (${mode}, ${PAIRS} pairs x ${SLICE}) | A median µs/req | B median µs/req | median B/A | B/A p25..p75 |\n| --- | --- | --- | --- | --- |`,
  );
  for (const [s, [name]] of scenarios.entries()) {
    const [ca, cb] = [cost[s]![0]!, cost[s]![1]!];
    const ratios = ca.map((x, i) => cb[i]! / x);
    console.log(
      `| ${name} | ${median(ca).toFixed(2)} | ${median(cb).toFixed(2)} | ${f(median(ratios))} | ${f(quantile(ratios, 0.25))}..${f(quantile(ratios, 0.75))} |`,
    );
  }
}
for (const { app } of apps) await app.close();
