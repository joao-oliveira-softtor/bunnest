import { describe, expect, it, spyOn } from 'bun:test';
import {
  Controller,
  Get,
  Injectable,
  Module,
  Param,
  type MiddlewareConsumer,
  type NestMiddleware,
  type NestModule,
} from '@nestjs/common';
import { Router } from '../src/router.js';
import { bootstrap } from './helpers.js';

// The router may answer from an index of candidate layers instead of walking every layer. Whatever
// it does must be indistinguishable from the plain linear walk: same handlers, same order, same
// params, same final answer. `indexFrom = Infinity` is the linear reference, `0` forces the index.

type Handlers = {
  /** A handler that records its label and calls `next()`. */
  (label: string): (req: any, res: any, next: (err?: unknown) => void) => void;
  /** A route handler that fails with `next(new Error())`. */
  boom: (req: any, res: any, next: (err?: unknown) => void) => void;
  /** An error handler that records `err:<label>` and passes the error on. */
  err: (label: string) => (err: unknown, req: any, res: any, next: (err?: unknown) => void) => void;
  /** An error handler that records `recover:<label>` and calls `next()` to resume the routes. */
  recover: (
    label: string,
  ) => (err: unknown, req: any, res: any, next: (err?: unknown) => void) => void;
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
  h.recover = (label) => (_err, _req, _res, next) => {
    log.push(`recover:${label}`);
    next();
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
  (router as unknown as { indexFrom: number }).indexFrom = indexed ? 0 : Infinity;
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

  it('is not vacuous: the router has the index switch the tests flip', () => {
    expect('indexFrom' in new Router()).toBe(true);
    expect((new Router() as unknown as { indexFrom: number }).indexFrom).toBe(16);
  });

  it('answers the same below and above the default index threshold', () => {
    // Default router: `rest` alone (18 layers) uses the index; with a 16-layer cap it would not.
    // Pad a small build to either side of 16 layers and compare with the forced-linear walk.
    const small: Build = (r, h) => {
      r.use('/api', h('use-api'));
      r.get('/api/r1', h('r1'));
      r.get('/api/r1/:id', h('r1id'));
      r.use(h('global'));
    };
    const answers = (fill: number, indexed?: boolean) => {
      const log: string[] = [];
      const router = indexed === undefined ? new Router() : make(indexed);
      const h = handlers(log);
      for (let i = 0; i < fill; i++) router.get(`/fill/${i}`, h(`fill${i}`));
      small(router, h);
      for (const path of paths) run(router, log, 'GET', path);
      expect((router as unknown as { layers: unknown[] }).layers.length).toBe(fill + 4);
      return log;
    };
    expect(answers(12)).toEqual(answers(12, false)); // 16 layers: linear by default
    expect(answers(13)).toEqual(answers(13, false)); // 17 layers: indexed by default
    expect(answers(13)).toEqual(answers(0, false));
  });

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
    // The Kelvin sign lowercases to an ASCII 'k', but the route regex has no `u` flag, so it never
    // matches the literal: the index may offer the route, the matcher must still refuse it.
    expect(both(build, 'GET', '/api/Key')).toEqual(['final:404', 'body:Cannot GET /api/Key']);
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

  // An async handler that adds a route and resumes after an await, with two requests waiting in it.
  const inFlight = async (indexed: boolean) => {
    const log: string[] = [];
    const router = make(indexed);
    const h = handlers(log);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const send = (path: string) =>
      new Promise<void>((resolve) => {
        const res: any = {
          headersSent: false,
          status: (code: number) => (log.push(`final:${code}`), res),
          type: () => res,
          send: (body: string) => (log.push(`body:${body}`), resolve(), res),
          end: () => res,
        };
        router.dispatch({ method: 'GET', path, params: {} } as any, res);
      });
    router.get('/api/a', h('a'));
    router.get('/api/:x', async (req: any, _res: any, next: () => void) => {
      log.push(`wait:${req.path}`);
      await gate;
      if (req.path === '/api/a') {
        router.get('/api/a', h('added-a'));
        router.get('/api/b', h('added-b'));
        router.use('/api', h('added-use'));
      }
      next();
    });
    router.get('/api/b', h('b'));
    const waiting = Promise.all([send('/api/a'), send('/api/b')]);
    release();
    await waiting;
    await send('/api/b');
    return log;
  };

  it('visits routes added by an async handler after an await, with two requests in flight', async () => {
    const linear = await inFlight(false);
    expect(linear).toEqual([
      'a{}',
      'wait:/api/a',
      'wait:/api/b',
      'added-a{}',
      'added-use{}',
      'final:404',
      'body:Cannot GET /api/a',
      'b{}',
      'added-b{}',
      'added-use{}',
      'final:404',
      'body:Cannot GET /api/b',
      'wait:/api/b',
      'b{}',
      'added-b{}',
      'added-use{}',
      'final:404',
      'body:Cannot GET /api/b',
    ]);
    expect(await inFlight(true)).toEqual(linear);
  });
});

// Each scenario is small on purpose: with few layers, a layer the index forgets to offer shows up as
// a missing handler instead of being masked by a broad `use('/api')` that also matches.
const scenarios: { name: string; build: Build; paths: string[] }[] = [
  {
    name: 'non-ASCII literal, percent form and the Kelvin sign',
    build: (r, h) => {
      r.get('/api/café', h('cafe'));
      r.get('/api/key', h('key'));
    },
    paths: [
      '/api/café',
      '/api/CAFÉ',
      '/api/caf%C3%A9',
      '/api/Caf%C3%A9',
      '/api/Key',
      '/api/key',
      '/api/KEY',
    ],
  },
  {
    name: 'next(err) around indexed routes, in other buckets, with a recovering error layer',
    build: (r, h) => {
      r.use(h.err('before'));
      r.get('/api/r1', h.boom);
      r.use(h.err('between'));
      r.get('/api/r1', h('after-boom'));
      r.get('/other/z', h.boom);
      r.use('/api', h.recover('api'));
      r.get('/api/r1', h('resumed'));
      r.get('/api/r2', h('r2'));
      r.get('/other/z', h('other-resumed'));
      r.use(h.err('last'));
    },
    paths: ['/api/r1', '/api/r2', '/other/z', '/other', '/api/r1/7'],
  },
  {
    name: 'use("/x") alone with unrelated layers',
    build: (r, h) => {
      r.use('/x', h('use-x'));
      r.get('/y/:id', h('y'));
      r.get('/z', h('z'));
    },
    paths: ['/x', '/x/', '/x/y', '/xy', '/X/Y', '/y/1', '/z'],
  },
  {
    name: 'three-level ancestor chain',
    build: (r, h) => {
      r.use('/a', h('use-a'));
      r.use('/a/b', h('use-ab'));
      r.get('/a/b/c/:id', h('abc'));
      r.get('/a/b/c/d', h('abcd'));
    },
    paths: ['/a/b/c/5', '/a/b/c/d', '/a/b/x', '/a/x', '/a', '/a/b/c', '/A/B/C/5', '/b'],
  },
  {
    name: 'boundaries of a prefix',
    build: (r, h) => {
      r.use('/api', h('use-api'));
      r.get('/api/r1', h('r1'));
      r.get('/api/r1/:id', h('r1id'));
    },
    paths: ['/apix', '/api.json', '/api%2Fr1', '/api/r1x', '/api/r1/', '/apix/r1', '/api/r1/x/y'],
  },
  {
    name: 'use with trailing slashes and use("//")',
    build: (r, h) => {
      r.use('/api/', h('use-api-s'));
      r.use('/api//', h('use-api-ss'));
      r.use('//', h('use-ss'));
      r.get('/q', h('q'));
    },
    paths: ['/api', '/api/', '/api//', '/api/x', '/', '//', '/q', '/api//x'],
  },
  {
    name: 'a deep bucket exists but only a shallower use matches',
    build: (r, h) => {
      r.use('/api', h('use-api'));
      r.get('/api/r1/deep/:id', h('deep'));
    },
    paths: ['/api/r1/deep/1', '/api/r1/other', '/api/r1', '/api/r1/deep'],
  },
  {
    name: 'slashes everywhere',
    build: (r, h) => {
      r.get('/', h('root'));
      r.get('/x', h('x'));
      r.get('/api/r1', h('r1'));
      r.get('/api/r1/:id', h('r1id'));
      r.get('/api/echo/:v', h('echo'));
    },
    paths: [
      '/x//',
      '/x/',
      '//x',
      '///',
      '/api///',
      '/api/r1/7/',
      '/api/r1/7//',
      '/api/r1//7',
      '//api/r1',
      '/api/echo//',
      '/api/echo/',
    ],
  },
  {
    name: 'Nest mount forms, groups and wildcards',
    build: (r, h) => {
      r.get('/cats{/*path}', h('cats'));
      r.get('/cats/:id', h('cat'));
      r.get('/a/b{/:x}', h('ab'));
      r.get('/a/b:x', h('abx'));
      r.get('/x/*s', h('xs'));
      r.get('/x{/:v}/y', h('xvy'));
    },
    paths: [
      '/cats',
      '/cats/',
      '/cats/1',
      '/cats/1/2',
      '/cats//x',
      '/a/b',
      '/a/b/c',
      '/a/bz',
      '/a/b/',
      '/x',
      '/x/q',
      '/x/q/r',
      '/x/y',
      '/x/1/y',
    ],
  },
  {
    name: 'strict and caseSensitive flipped between add() calls',
    build: (r, h) => {
      r.strict = true;
      r.get('/api/s', h('strict'));
      r.use('/api/su', h('use-strict'));
      r.strict = false;
      r.get('/api/t', h('loose'));
      r.caseSensitive = true;
      r.get('/API/C', h('sens'));
      r.use('/API/CU', h('use-sens'));
      r.caseSensitive = false;
      r.get('/api/c', h('insens'));
    },
    paths: [
      '/api/s',
      '/api/s/',
      '/api/S',
      '/api/t',
      '/api/t/',
      '/API/C',
      '/api/C',
      '/api/c',
      '/API/c',
      '/API/CU/x',
      '/api/cu/x',
      '/api/su/x/',
    ],
  },
  {
    name: 'a route added mid-request into a bucket that did not exist, and global/error layers',
    build: (r, h) => {
      r.get('/api/a', h('a'));
      r.use((req: any, _res: any, next: () => void) => {
        if (req.path === '/fresh/1') r.get('/fresh/:id', h('fresh'));
        if (req.path === '/api/a') {
          r.use(h('late-global'));
          r.use(h.recover('late-recover'));
        }
        next();
      });
      r.get('/api/a', (_req, _res, next) => next(new Error('x')));
      r.get('/api/a', h('after'));
    },
    paths: ['/fresh/1', '/fresh/2', '/api/a'],
  },
];

describe('Router lookup order: scenarios, indexed equals linear', () => {
  const configs: Opts[] = [
    {},
    { strict: true },
    { caseSensitive: true },
    { strict: true, caseSensitive: true },
  ];
  for (const { name, build, paths: scenarioPaths } of scenarios) {
    it(name, () => {
      const quiet = spyOn(console, 'error').mockImplementation(() => {});
      try {
        for (const opts of configs)
          for (const method of ['GET', 'HEAD', 'POST'])
            for (const path of scenarioPaths) {
              const linear = visit(build, method, path, opts, false);
              expect(
                visit(build, method, path, opts, true),
                `${method} ${path} ${JSON.stringify(opts)}`,
              ).toEqual(linear);
            }
      } finally {
        quiet.mockRestore();
      }
    });
  }

  it('pins the scenarios that matter most', () => {
    const chain = scenarios[3]!;
    expect(both(chain.build, 'GET', '/a/b/c/5')).toEqual([
      'use-a{}',
      'use-ab{}',
      'abc{"id":"5"}',
      'final:404',
      'body:Cannot GET /a/b/c/5',
    ]);
    const errors = scenarios[1]!;
    expect(both(errors.build, 'GET', '/api/r1')).toEqual([
      'boom{}',
      'err:between',
      'recover:api',
      'resumed{}',
      'final:404',
      'body:Cannot GET /api/r1',
    ]);
    const bound = scenarios[4]!;
    expect(both(bound.build, 'GET', '/apix')).toEqual(['final:404', 'body:Cannot GET /apix']);
    const mixed = scenarios[9]!;
    expect(both(mixed.build, 'GET', '/api/s/')).toEqual(['final:404', 'body:Cannot GET /api/s/']);
    expect(both(mixed.build, 'GET', '/api/t/')).toEqual([
      'loose{}',
      'final:404',
      'body:Cannot GET /api/t/',
    ]);
    const fresh = scenarios[10]!;
    expect(both(fresh.build, 'GET', '/fresh/1')).toEqual([
      'fresh{"id":"1"}',
      'final:404',
      'body:Cannot GET /fresh/1',
    ]);
  });

  it('sees use and error layers added after the first dispatch', () => {
    const steps = (indexed: boolean) => {
      const log: string[] = [];
      const router = make(indexed);
      const h = handlers(log);
      router.get('/api/a', h('a'));
      router.get('/other', h('other'));
      run(router, log, 'GET', '/api/a/deep');
      router.use('/api', h('late-use'));
      router.use(h('late-global'));
      run(router, log, 'GET', '/api/a/deep');
      router.get('/api/a/deep', h.boom);
      router.use('/api/a', h.recover('late-recover'));
      router.use(h.err('late-err'));
      const quiet = spyOn(console, 'error').mockImplementation(() => {});
      run(router, log, 'GET', '/api/a/deep');
      quiet.mockRestore();
      return log;
    };
    const linear = steps(false);
    expect(linear).toEqual([
      'final:404',
      'body:Cannot GET /api/a/deep',
      'late-use{}',
      'late-global{}',
      'final:404',
      'body:Cannot GET /api/a/deep',
      'late-use{}',
      'late-global{}',
      'boom{}',
      'recover:late-recover',
      'final:404',
      'body:Cannot GET /api/a/deep',
    ]);
    expect(steps(true)).toEqual(linear);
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

@Controller('files')
class FilesController {
  @Get('*path')
  file(@Param('path') path: string[]) {
    return `file ${path.join('/')}`;
  }
}

@Injectable()
class TagMiddleware implements NestMiddleware {
  use(_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) {
    res.setHeader('x-tag', 'dogs');
    next();
  }
}

@Controller()
class RootController {
  @Get('health')
  health() {
    return 'ok';
  }
}

@Module({ controllers: [CatsController, DogsController, RootController, FilesController] })
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TagMiddleware).forRoutes(DogsController);
  }
}

describe('Router lookup order: through Nest', () => {
  it('serves exact, param and unknown routes under a global prefix', async () => {
    const t = await bootstrap(AppModule, {
      configure: (app, adapter) => {
        app.setGlobalPrefix('api');
        (adapter.router as unknown as { indexFrom: number }).indexFrom = 0;
      },
    });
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

  it('serves forRoutes middleware and wildcard routes the same through the index and linearly', async () => {
    const answers = async (indexFrom: number) => {
      const t = await bootstrap(AppModule, {
        configure: (app, adapter) => {
          app.setGlobalPrefix('api');
          (adapter.router as unknown as { indexFrom: number }).indexFrom = indexFrom;
        },
      });
      try {
        const out: unknown[] = [];
        for (const path of ['/api/dogs', '/api/dogs/rex', '/api/cats/7', '/api/files/a/b.txt'])
          out.push(await t.json(path).then((r) => [r.status, r.body, r.headers.get('x-tag')]));
        out.push((await t.json('/api/files'))?.status);
        return out;
      } finally {
        await t.close();
      }
    };
    const indexed = await answers(0);
    expect(indexed).toEqual([
      [200, 'dogs', 'dogs'],
      [200, 'dog rex', 'dogs'],
      [200, 'cat 7', null],
      [200, 'file a/b.txt', null],
      404,
    ]);
    expect(await answers(Infinity)).toEqual(indexed);
  });
});

describe('Router index: where each layer is filed', () => {
  const bucketsOf = (build: Build) => {
    const router = new Router();
    build(router, handlers([]));
    return (router as unknown as { layers: { bucket?: unknown }[] }).layers.map((l) => l.bucket);
  };

  it('files literal paths under their own key and unindexable ones with every request', () => {
    expect(
      bucketsOf((r, h) => {
        r.get('/cats', h('a'));
        r.use('/cats', h('b'));
        r.get('/', h('c'));
        r.use('//', h('d'));
        r.get('/cats/:id', h('e'));
        r.get('/cats{/*path}', h('f'));
        r.get('cats', h('g'));
        r.get(':id', h('h'));
        r.get('/σ', h('i'));
        r.get('/cats{/a}x', h('j'));
        r.get('/cats{:a/b}', h('k'));
      }),
    ).toEqual([
      { exact: true, key: '/cats' },
      { exact: false, key: '/cats' },
      { exact: true, key: '' },
      undefined,
      { exact: false, key: '/cats' },
      { exact: false, key: '/cats' },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('still answers what a narrower filing would hide', () => {
    const build: Build = (r, h) => {
      r.get('/σ', h('sigma'));
      r.get('/cats{/a}x', h('tail'));
      r.get('/cats{:a/b}', h('group'));
    };
    // Sigma and final sigma share an upper case, so the route regex matches both; their lower cases differ.
    expect(both(build, 'GET', '/ς')).toEqual(['sigma{}', 'final:404', 'body:Cannot GET /ς']);
    expect(both(build, 'GET', '/catsx')).toEqual(['tail{}', 'final:404', 'body:Cannot GET /catsx']);
    expect(both(build, 'GET', '/catsx/b')).toEqual([
      'group{"a":"x"}',
      'final:404',
      'body:Cannot GET /catsx/b',
    ]);
  });

  /** How many layer matchers a GET to the first of `n` routes runs; the rest are walked past. */
  const matcherCalls = (n: number) => {
    const log: string[] = [];
    const router = new Router();
    const h = handlers(log);
    for (let i = 0; i < n; i++) router.get(`/fill/${i}`, h(`f${i}`));
    let calls = 0;
    for (const layer of (router as unknown as { layers: { matcher: Function }[] }).layers) {
      const matcher = layer.matcher;
      layer.matcher = (path: string) => (calls++, matcher(path));
    }
    run(router, log, 'GET', '/fill/0');
    return calls;
  };

  it('walks every layer up to 16 and consults the index from 17', () => {
    expect(matcherCalls(16)).toBe(16);
    expect(matcherCalls(17)).toBe(1);
  });
});

describe('Router registration and failure edges', () => {
  it('validates maxParamLength from 1 up', () => {
    expect(() => new Router({ maxParamLength: 1 })).not.toThrow();
    expect(() => new Router({ maxParamLength: 0 })).toThrow(TypeError);
  });

  it('mounts a list of paths and takes handlers without a path', () => {
    const log: string[] = [];
    const router = new Router();
    const h = handlers(log);
    router.use(['/a', '/b'], h('list'));
    router.get(h('get'));
    router.all(h('all'));
    run(router, log, 'GET', '/b');
    run(router, log, 'GET', '/');
    expect(log).toEqual([
      'list{}',
      'final:404',
      'body:Cannot GET /b',
      'get{}',
      'all{}',
      'final:404',
      'body:Cannot GET /',
    ]);
  });

  it('files a route with an empty path under strict routing with every request', () => {
    const log: string[] = [];
    const router = new Router();
    router.strict = true;
    router.get('', handlers(log)('empty'));
    expect((router as unknown as { layers: { bucket?: unknown }[] }).layers[0]!.bucket).toBe(
      undefined,
    );
  });

  it('lets use("/") and use("") match every path', () => {
    const log: string[] = [];
    const router = new Router();
    const h = handlers(log);
    router.use('/', h('slash'));
    router.use('', h('empty'));
    run(router, log, 'GET', '/x/y');
    expect(log.slice(0, 2)).toEqual(['slash{}', 'empty{}']);
  });

  it('hands a falsy rejection or throw to the error layer unchanged', async () => {
    const fails = [
      () => Promise.reject(0),
      () => Promise.reject(''),
      () => {
        throw 0;
      },
    ];
    for (const fail of fails) {
      const seen: unknown[] = [];
      const router = new Router();
      router.get('/', fail);
      router.use((err: unknown, _req: any, _res: any, _next: any) => void seen.push(err));
      run(router, [], 'GET', '/');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(seen).toHaveLength(1);
      expect(seen[0] === 0 || seen[0] === '').toBe(true);
    }
  });

  const answer = (err: unknown) => {
    const log: string[] = [];
    const router = new Router();
    router.get('/', () => {
      throw err;
    });
    const quiet = spyOn(console, 'error').mockImplementation(() => {});
    run(router, log, 'GET', '/');
    const logged = quiet.mock.calls.length;
    quiet.mockRestore();
    return { final: log.find((l) => l.startsWith('final:')), logged };
  };

  it('keeps an error status only inside 400-599, and logs only 5xx', () => {
    expect(answer({ status: 404 })).toEqual({ final: 'final:404', logged: 0 });
    expect(answer({ status: 499 })).toEqual({ final: 'final:499', logged: 0 });
    expect(answer({ status: 500 })).toEqual({ final: 'final:500', logged: 1 });
    expect(answer({ status: 599 })).toEqual({ final: 'final:599', logged: 1 });
    for (const status of [600, 399, 100, '404'])
      expect(answer({ status })).toEqual({ final: 'final:500', logged: 1 });
  });
});
