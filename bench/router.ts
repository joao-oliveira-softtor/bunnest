// In-process router lookup measurement: numbers are relative (compare two router builds on one machine), never published.
// Usage: bun run bench/router.ts [router-module-path]
import { resolve } from 'node:path';

const target = process.argv[2]
  ? resolve(process.cwd(), process.argv[2])
  : new URL('../packages/platform/src/router.ts', import.meta.url).pathname;
const { Router } = (await import(target)) as { Router: new () => any };

let hits = 0;
let misses = 0;
const count = () => void hits++;

function build(routes: number) {
  const router = new Router();
  for (let i = 0; i < 3; i++)
    router.use((_req: unknown, _res: unknown, next: () => void) => next());
  const registered: [string, string][] = [];
  for (let n = 0; registered.length < routes; n++) {
    const base = `/api/r${n}`;
    registered.push(['GET', base], ['POST', base]);
    for (const m of ['GET', 'PUT', 'DELETE']) registered.push([m, `${base}/:id`]);
  }
  registered.length = routes;
  for (const [m, p] of registered) router[m.toLowerCase()](p, count);
  router.use(() => void misses++);
  const [lastMethod, lastPath] = registered[routes - 1]!;
  return { router, last: [lastMethod, lastPath.replace(':id', '42')] as const };
}

console.log('| routes | case | req/s |\n| --- | --- | --- |');
for (const routes of [10, 100, 500]) {
  const { router, last } = build(routes);
  const iterations = Math.round(3_000_000 / Math.sqrt(routes));
  const cases = [
    ['first', 'GET', '/api/r0'],
    ['last', ...last],
    ['missing', 'GET', '/nope/x'],
  ] as const;
  for (const [name, method, path] of cases) {
    hits = misses = 0;
    const start = performance.now();
    for (let i = 0; i < iterations; i++) router.dispatch({ method, path, params: {} }, {});
    const seconds = (performance.now() - start) / 1000;
    if (hits !== (name === 'missing' ? 0 : iterations) || misses !== iterations - hits)
      throw new Error(`${routes} ${name}: unexpected dispatch (hits ${hits}, misses ${misses})`);
    console.log(`| ${routes} | ${name} | ${Math.round(iterations / seconds)} |`);
  }
}
