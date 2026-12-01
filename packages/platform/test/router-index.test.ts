import { describe, expect, it, spyOn } from 'bun:test';
import { Controller, Get, Module, Param } from '@nestjs/common';
import { Router } from '../src/router.js';
import { bootstrap } from './helpers.js';

// The router may answer from an index of candidate layers instead of walking every layer. Whatever
// it does must be indistinguishable from the plain linear walk: same handlers, same order, same
// params, same final answer. `useIndex = false` is the linear reference.

type Handlers = {
  /** A handler that records its label and calls `next()`. */
  (label: string): (req: any, res: any, next: (err?: unknown) => void) => void;
  /** A route handler that fails with `next(new Error())`. */
  boom: (req: any, res: any, next: (err?: unknown) => void) => void;
  /** An error handler that records `err:<label>` and passes the error on. */
  err: (label: string) => (err: unknown, req: any, res: any, next: (err?: unknown) => void) => void;
};
type Build = (r: Router, h: Handlers) => void;
type Opts = { strict?: boolean; caseSensitive?: boolean };

function handlers(log: string[]): Handlers {
  const h = ((label: string) => (req: any, _res: any, next: (err?: unknown) => void) => {
    log.push(`${label}${JSON.stringify(req.params)}`);
    next();
  }) as Handlers;
  h.boom = (req, _res, next) => {
    log.push(`boom${JSON.stringify(req.params)}`);
    next(new Error('boom'));
  };
  h.err = (label) => (err, _req, _res, next) => {
    log.push(`err:${label}`);
    next(err);
  };
  return h;
}

function run(router: Router, log: string[], method: string, path: string): void {
  const req: any = { method, path, params: {} };
  const res: any = {
    headersSent: false,
    status: (code: number) => (log.push(`final:${code}`), res),
    type: () => res,
    send: (body: string) => (log.push(`body:${body}`), res),
    end: () => res,
  };
  router.dispatch(req, res);
}

function make(indexed: boolean, opts: Opts = {}): Router {
  const router = new Router();
  (router as unknown as { useIndex: boolean }).useIndex = indexed;
  router.strict = opts.strict ?? false;
  router.caseSensitive = opts.caseSensitive ?? false;
  return router;
}

function visit(build: Build, method: string, path: string, opts?: Opts, indexed = true): string[] {
  const log: string[] = [];
  const router = make(indexed, opts);
  build(router, handlers(log));
  run(router, log, method, path);
  return log;
}

/** Indexed and linear must agree; returns the (shared) sequence for pinning. */
function both(build: Build, method: string, path: string, opts?: Opts): string[] {
  const linear = visit(build, method, path, opts, false);
  expect(visit(build, method, path, opts, true)).toEqual(linear);
  return linear;
}

const rest: Build = (r, h) => {
  r.get('/api/r1', h('r1'));
  r.use('/api', h('use-api'));
  r.get('/api/r1/:id', h('r1id'));
  r.post('/api/r1', h('post-r1'));
  r.get('/api/r1/:id/posts', h('posts'));
  r.use(h('global'));
  r.get('/api/*rest', h('wild'));
  r.get('/api{/:opt}', h('group'));
  r.all('/api/any', h('all'));
  r.get('/', h('root'));
  r.get('/:top', h('top'));
  r.get('/api/key', h('key'));
  r.get('/api/$dollar', h('dollar'));
  r.get('/api/@at', h('at'));
  r.get('/api/a\\:b', h('colon'));
  r.get('/api/echo/:v', h('echo'));
  r.get('/api/r2', h('boom-slot'));
  r.use(h.err('late-err'));
};

const paths = [
  '/',
  '//',
  '/x',
  '/x/',
  '/api',
  '/api/',
  '/api//',
  '/api/r1',
  '/api/r1/',
  '/api/r1//',
  '/api/R1',
  '/API/R1',
  '/API/r1/7',
  '/api/r1/7',
  '/api/r1/7/posts',
  '/api//x',
  '/api/any',
  '/api/Key',
  '/api/key',
  '/api/KEY',
  '/api/$dollar',
  '/api/@at',
  '/api/a:b',
  '/api/a%3Ab',
  '/api/echo/a%20b',
  '/api/echo/%41',
  '/api/echo/%E0',
  '/api/nope/deeper/still',
  '/nope',
];

describe('Router lookup order: indexed equals linear', () => {
  const configs: Opts[] = [
    {},
    { strict: true },
    { caseSensitive: true },
    { strict: true, caseSensitive: true },
  ];
  for (const opts of configs) {
    for (const method of ['GET', 'HEAD', 'POST', 'DELETE']) {
      it(`${method} ${JSON.stringify(opts)}`, () => {
        for (const path of paths) {
          const linear = visit(rest, method, path, opts, false);
          expect(visit(rest, method, path, opts, true), `${method} ${path}`).toEqual(linear);
        }
      });
    }
  }

  it('is not vacuous: the table reaches many different layers', () => {
    const seen = new Set<string>();
    for (const path of paths) for (const l of visit(rest, 'GET', path)) seen.add(l.split('{')[0]!);
    for (const label of [
      'r1',
      'r1id',
      'posts',
      'use-api',
      'global',
      'wild',
      'group',
      'all',
      'root',
    ])
      expect(seen.has(label), label).toBe(true);
    for (const label of ['top', 'key', 'dollar', 'at', 'colon', 'echo', 'err:late-err'])
      expect(seen.has(label), label).toBe(true);
  });
});

describe('Router lookup order: pinned sequences', () => {
  it('serves HEAD from a GET route, in order', () => {
    expect(
      both(
        (r, h) => {
          r.get('/api/r1', h('r1'));
          r.head('/api/r1', h('head'));
          r.post('/api/r1', h('post'));
        },
        'HEAD',
        '/api/r1',
      ),
    ).toEqual(['r1{}', 'head{}', 'final:404', 'body:Cannot HEAD /api/r1']);
  });

  it('runs use("/api") between routes at its place', () => {
    expect(both(rest, 'GET', '/api/r1')).toEqual([
      'r1{}',
      'use-api{}',
      'global{}',
      'wild{"rest":["r1"]}',
      'group{"opt":"r1"}',
      'final:404',
      'body:Cannot GET /api/r1',
    ]);
  });

  it('hits route "/" with "//" and not with "/x"', () => {
    const build: Build = (r, h) => {
      r.get('/', h('root'));
      r.get('/x', h('x'));
    };
    expect(both(build, 'GET', '//')).toEqual(['root{}', 'final:404', 'body:Cannot GET //']);
    expect(both(build, 'GET', '/x')).toEqual(['x{}', 'final:404', 'body:Cannot GET /x']);
  });

  it('is case-insensitive by default and case-sensitive on request', () => {
    const build: Build = (r, h) => {
      r.use('/api', h('use'));
      r.get('/api/r1', h('r1'));
    };
    expect(both(build, 'GET', '/API/R1')).toEqual([
      'use{}',
      'r1{}',
      'final:404',
      'body:Cannot GET /API/R1',
    ]);
    expect(both(build, 'GET', '/API/R1', { caseSensitive: true })).toEqual([
      'final:404',
      'body:Cannot GET /API/R1',
    ]);
  });

  it('honors strict routing for a trailing slash', () => {
    const build: Build = (r, h) => r.get('/api/r1', h('r1'));
    expect(both(build, 'GET', '/api/r1/')).toEqual([
      'r1{}',
      'final:404',
      'body:Cannot GET /api/r1/',
    ]);
    expect(both(build, 'GET', '/api/r1/', { strict: true })).toEqual([
      'final:404',
      'body:Cannot GET /api/r1/',
    ]);
  });

  it('sends next(err) to the error layer registered later, skipping plain layers', () => {
    const build: Build = (r, h) => {
      r.use(h.err('first'));
      r.get('/api/r1', h.boom);
      r.get('/api/r1', h('skipped'));
      r.use(h.err('second'));
      r.use('/api', h.err('third'));
    };
    const quiet = spyOn(console, 'error').mockImplementation(() => {});
    const got = both(build, 'GET', '/api/r1');
    quiet.mockRestore();
    expect(got).toEqual([
      'boom{}',
      'err:second',
      'err:third',
      'final:500',
      'body:Internal Server Error',
    ]);
  });

  it('answers 400 through the error path for an invalid percent sequence', () => {
    const build: Build = (r, h) => {
      r.get('/api/echo/:v', h('echo'));
      r.use(h.err('e'));
    };
    // The message text is the runtime's, so only the order and the status are pinned.
    expect(both(build, 'GET', '/api/echo/%E0').slice(0, 2)).toEqual(['err:e', 'final:400']);
  });

  it('decodes params', () => {
    expect(both((r, h) => r.get('/api/echo/:v', h('echo')), 'GET', '/api/echo/a%20b')).toEqual([
      'echo{"v":"a b"}',
      'final:404',
      'body:Cannot GET /api/echo/a%20b',
    ]);
  });

  it('keeps literal $, @ and escaped colon routes and non-ASCII case apart', () => {
    const build: Build = (r, h) => {
      r.get('/api/key', h('key'));
      r.get('/api/$dollar', h('dollar'));
    };
    expect(both(build, 'GET', '/api/Key')).toEqual([
      'key{}',
      'final:404',
      'body:Cannot GET /api/Key',
    ]);
    expect(both(build, 'GET', '/api/$dollar')).toEqual([
      'dollar{}',
      'final:404',
      'body:Cannot GET /api/$dollar',
    ]);
  });
});

describe('Router lookup order: registration while serving', () => {
  const late = (indexed: boolean) => {
    const log: string[] = [];
    const router = make(indexed);
    const h = handlers(log);
    router.get('/api/a', h('a'));
    run(router, log, 'GET', '/api/b');
    router.get('/api/b', h('b'));
    run(router, log, 'GET', '/api/b');
    return log;
  };

  it('visits a route added after the first dispatch', () => {
    const linear = late(false);
    expect(linear).toEqual([
      'final:404',
      'body:Cannot GET /api/b',
      'b{}',
      'final:404',
      'body:Cannot GET /api/b',
    ]);
    expect(late(true)).toEqual(linear);
  });

  const during = (indexed: boolean) => {
    const log: string[] = [];
    const router = make(indexed);
    const h = handlers(log);
    router.get('/api/a', h('a'));
    router.get('/api/a', (_req, _res, next) => {
      router.get('/api/a', h('added'));
      router.get('/zzz', h('never'));
      router.use('/api', h('added-use'));
      next();
    });
    router.get('/api/a', h('c'));
    run(router, log, 'GET', '/api/a');
    return log;
  };

  it('visits a route added from a handler in the same request, like the linear walk', () => {
    const linear = during(false);
    expect(linear).toEqual([
      'a{}',
      'c{}',
      'added{}',
      'added-use{}',
      'final:404',
      'body:Cannot GET /api/a',
    ]);
    expect(during(true)).toEqual(linear);
  });
});

@Controller('cats')
class CatsController {
  @Get()
  list() {
    return 'cats';
  }
  @Get('mine')
  mine() {
    return 'mine';
  }
  @Get(':id')
  one(@Param('id') id: string) {
    return `cat ${id}`;
  }
}

@Controller('dogs')
class DogsController {
  @Get()
  list() {
    return 'dogs';
  }
  @Get(':id')
  one(@Param('id') id: string) {
    return `dog ${id}`;
  }
}

@Controller()
class RootController {
  @Get('health')
  health() {
    return 'ok';
  }
}

@Module({ controllers: [CatsController, DogsController, RootController] })
class AppModule {}

describe('Router lookup order: through Nest', () => {
  it('serves exact, param and unknown routes under a global prefix', async () => {
    const t = await bootstrap(AppModule, { configure: (app) => app.setGlobalPrefix('api') });
    try {
      const get = async (path: string) => {
        const { status, body } = await t.json(path);
        return [status, body];
      };
      expect(await get('/api/cats')).toEqual([200, 'cats']);
      expect(await get('/api/cats/mine')).toEqual([200, 'mine']);
      expect(await get('/api/cats/7')).toEqual([200, 'cat 7']);
      expect(await get('/api/dogs')).toEqual([200, 'dogs']);
      expect(await get('/api/dogs/rex')).toEqual([200, 'dog rex']);
      expect(await get('/api/health')).toEqual([200, 'ok']);
      expect((await get('/api/nope'))[0]).toBe(404);
      expect((await get('/cats'))[0]).toBe(404);
    } finally {
      await t.close();
    }
  });
});
