// Ported from the NestJS v12.6.3 integration suite (hello-world e2e specs: express-not-found, express-instance,
// express-multiple, fastify-adapter, fastify-redirect, fastify-listen-socket-path, middleware-before-init-node,
// capturing-logger, exclude-middleware-fastify; MIT). Where a spec runs on Fastify/node only, the expected value is
// the one Express 5 gives (checked against @nestjs/platform-express 12.6.3), as noted on each case.
import { afterEach, describe, expect, it } from 'bun:test';
import {
  Controller,
  Get,
  Injectable,
  Logger,
  Module,
  Query,
  Redirect,
  RequestMethod,
  VersioningType,
  type ArgumentsHost,
  type HttpException,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
  type OnModuleInit,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CapturingLogger, Test } from '@nestjs/testing';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BunAdapter, type BunResponse, type NestBunApplication } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';
import { AppModule } from './official/hello-world.module.js';
import { request } from './supertest.js';

const jsonFilter = {
  catch(exception: HttpException, host: ArgumentsHost) {
    host.switchToHttp().getResponse().status(exception.getStatus()).json({ handledBy: 'nest' });
  },
};

// KNOWN DIFFERENCE (reported, not fixed): Express 5's finalhandler sends a full HTML document
// (`<!DOCTYPE html>...<pre>Cannot POST /v2/hello</pre>...` plus CSP and nosniff headers); the router's
// finalNotFound sends the bare text "Cannot POST /v2/hello" as text/html. The test/router-index.test.ts
// pins that bare body, so only status, content type and the message are asserted here.
const notFoundBody = (method: string, path: string) => (res: { text: string }) =>
  expect(res.text).toContain(`Cannot ${method} ${path}`);

describe('Hello world (express not-found handling, official suite)', () => {
  let t: TestApp;
  afterEach(() => t.close());

  const createApp = async (configure: (app: NestBunApplication) => void) => {
    t = await bootstrap(AppModule, {
      configure: (app) => {
        configure(app);
        app.useGlobalFilters(jsonFilter);
      },
    });
    return t;
  };

  it.each([
    { prefix: 'api', path: '/api/missing' },
    { prefix: '/api', path: '/api/missing' },
    { prefix: 'api', path: '/api' },
    { prefix: '/api', path: '/api/' },
    { prefix: 'api/', path: '/api/missing' },
    { prefix: '/api/', path: '/api/missing' },
    { prefix: 'api/', path: '/api' },
    { prefix: '/api/', path: '/api/' },
    { prefix: 'api/v1', path: '/api/v1/missing' },
    { prefix: 'api/v1/', path: '/api/v1/missing' },
    { prefix: undefined, path: '/missing' },
    { prefix: '', path: '/missing' },
    { prefix: '/', path: '/missing' },
    { prefix: '/', path: '/' },
  ])('uses the global exception filter for $path with prefix $prefix', async ({ prefix, path }) => {
    await createApp((app) => {
      if (prefix !== undefined) app.setGlobalPrefix(prefix);
    });
    await request(t).get(path).expect(404).expect({ handledBy: 'nest' });
  });

  describe('a method miss on an excluded route', () => {
    it('is answered by the exception filter', async () => {
      await createApp((app) => app.setGlobalPrefix('api', { exclude: ['hello'] }));
      await request(t).post('/hello').expect(404).expect({ handledBy: 'nest' });
    });

    it('is answered when the exclusion names a method', async () => {
      await createApp((app) =>
        app.setGlobalPrefix('api', { exclude: [{ path: 'hello', method: RequestMethod.GET }] }),
      );
      await request(t).post('/hello').expect(404).expect({ handledBy: 'nest' });
    });

    it('is answered under a wildcard exclusion', async () => {
      await createApp((app) => app.setGlobalPrefix('api', { exclude: ['hello/{*splat}'] }));
      await request(t).post('/hello/async').expect(404).expect({ handledBy: 'nest' });
    });

    it('still serves the excluded route itself', async () => {
      await createApp((app) => app.setGlobalPrefix('api', { exclude: ['hello'] }));
      await request(t).get('/hello').expect(200);
    });
  });

  describe('a method miss on an excluded route under URI versioning', () => {
    const createVersionedApp = (exclude: string[]) =>
      createApp((app) => {
        app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
        app.setGlobalPrefix('api', { exclude });
      });

    it('is answered by the exception filter', async () => {
      await createVersionedApp(['hello']);
      await request(t).post('/v1/hello').expect(404).expect({ handledBy: 'nest' });
    });

    it('is answered under a wildcard exclusion', async () => {
      await createVersionedApp(['hello/{*splat}']);
      await request(t).post('/v1/hello/async').expect(404).expect({ handledBy: 'nest' });
    });

    it('is answered for an undeclared path under a wildcard exclusion', async () => {
      await createVersionedApp(['hello/{*splat}']);
      await request(t).post('/v1/hello/other').expect(404).expect({ handledBy: 'nest' });
    });

    it('still serves the excluded route itself', async () => {
      await createVersionedApp(['hello']);
      await request(t).get('/v1/hello').expect(200);
    });

    it('leaves an undeclared version to the router (Express: text/html finalhandler page)', async () => {
      await createVersionedApp(['hello']);
      await request(t)
        .post('/v2/hello')
        .expect(404)
        .expect('Content-Type', /text\/html/)
        .expect(notFoundBody('POST', '/v2/hello'));
    });

    it('leaves the unversioned path to the router (Express: text/html finalhandler page)', async () => {
      await createVersionedApp(['hello']);
      await request(t)
        .post('/hello')
        .expect(404)
        .expect('Content-Type', /text\/html/)
        .expect(notFoundBody('POST', '/hello'));
    });

    it('does not shadow a raw route on the unversioned path', async () => {
      await createVersionedApp(['hello']);
      t.app.getHttpAdapter().get('/hello', (_req: unknown, res: BunResponse) => res.send('raw'));
      await request(t).get('/hello').expect(200, 'raw');
    });
  });
});

describe('Hello world (instance, official express-instance / fastify-adapter specs)', () => {
  // Not ported: the spec hands the app an `express()` instance (`new ExpressAdapter(express())`), and Fastify's
  // `inject()` chaining; neither exists on BunAdapter. What a client observes through the Nest API is ported.
  let t: TestApp;
  afterEach(() => t.close());

  const hostNotFound = (path: string) => ({
    statusCode: 404,
    error: 'Not Found',
    message: `Cannot GET ${path}`,
  });

  it('/GET', async () => {
    t = await bootstrap(AppModule);
    await request(t).get('/hello').expect(200).expect('Hello world!');
  });

  it('/GET (Promise/async)', async () => {
    t = await bootstrap(AppModule);
    await request(t).get('/hello/async').expect(200).expect('Hello world!');
  });

  it('/GET (Observable stream)', async () => {
    t = await bootstrap(AppModule);
    await request(t).get('/hello/stream').expect(200).expect('Hello world!');
  });

  it('/GET { host: ":tenant.example.com" } not matched', async () => {
    t = await bootstrap(AppModule);
    await request(t).get('/host').expect(404).expect(hostNotFound('/host'));
  });

  it('/GET { host: [":tenant.example1.com", ":tenant.example2.com"] } not matched', async () => {
    t = await bootstrap(AppModule);
    await request(t).get('/host-array').expect(404).expect(hostNotFound('/host-array'));
  });

  it('/HEAD should respond to with a 200', async () => {
    t = await bootstrap(AppModule);
    await request(t).head('/hello').expect(200);
  });
});

describe('Hello world (multiple applications on one adapter, official express-multiple spec)', () => {
  const apps: INestApplication[] = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  const createApplication = async (adapter: BunAdapter, handledBy: string, prefix?: string) => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = module.createNestApplication(adapter, { logger: false });
    apps.push(app);
    if (prefix !== undefined) app.setGlobalPrefix(prefix);
    app.useGlobalFilters({
      catch(exception: HttpException, host: ArgumentsHost) {
        host.switchToHttp().getResponse().status(exception.getStatus()).json({ handledBy });
      },
    });
    await app.init();
    return app;
  };
  const get = (adapter: BunAdapter, path: string) =>
    adapter.fetch(new Request(`http://localhost${path}`));
  const expectBody = async (res: Response, status: number, body: string) => {
    expect(res.status).toBe(status);
    expect(await res.text()).toBe(body);
  };

  describe('with two applications, the second prefixed with "/app2"', () => {
    const create = async () => {
      const adapter = new BunAdapter();
      const module1 = await Test.createTestingModule({ imports: [AppModule] }).compile();
      const module2 = await Test.createTestingModule({ imports: [AppModule] }).compile();
      apps.push(
        module1.createNestApplication(adapter, { logger: false }),
        module2.createNestApplication(adapter, { logger: false }).setGlobalPrefix('/app2'),
      );
      await Promise.all(apps.map((app) => app.init()));
      return adapter;
    };

    it.each([
      ['/GET', '/hello'],
      ['/GET (app2)', '/app2/hello'],
      ['/GET (Promise/async)', '/hello/async'],
      ['/GET (app2 Promise/async)', '/app2/hello/async'],
      ['/GET (Observable stream)', '/hello/stream'],
      ['/GET (app2 Observable stream)', '/app2/hello/stream'],
    ])('%s', async (_name, path) => {
      const adapter = await create();
      await expectBody(await get(adapter, path), 200, 'Hello world!');
    });
  });

  describe.each([undefined, '', '/'])('with root application prefix %j', (rootPrefix) => {
    it.each(['api', '/api', 'api/', '/api/'])(
      'preserves routes and not-found ownership with prefix %s',
      async (prefix) => {
        const adapter = new BunAdapter();
        await createApplication(adapter, 'root', rootPrefix);
        await createApplication(adapter, 'prefixed', prefix);

        await expectBody(await get(adapter, '/api/hello'), 200, 'Hello world!');
        await expectBody(await get(adapter, '/hello'), 200, 'Hello world!');
        await expectBody(await get(adapter, '/api/missing'), 404, '{"handledBy":"prefixed"}');
        await expectBody(await get(adapter, '/apiary/missing'), 404, '{"handledBy":"root"}');
        await expectBody(await get(adapter, '/'), 404, '{"handledBy":"root"}');
      },
    );
  });

  it('leaves a root application alone when the prefixed one is built first', async () => {
    const adapter = new BunAdapter();
    await createApplication(adapter, 'prefixed', 'api');
    await createApplication(adapter, 'root');

    await expectBody(await get(adapter, '/hello'), 200, 'Hello world!');
    await expectBody(await get(adapter, '/api/hello'), 200, 'Hello world!');
  });

  it('leaves a raw route registered after init alone', async () => {
    const adapter = new BunAdapter();
    await createApplication(adapter, 'prefixed', 'api');
    adapter.get('/metrics', (_req: unknown, res: BunResponse) => res.send('metrics'));

    await expectBody(await get(adapter, '/metrics'), 200, 'metrics');
  });

  it('leaves a subtree mounted after init alone', async () => {
    const adapter = new BunAdapter();
    await createApplication(adapter, 'prefixed', 'api');
    adapter.use('/docs', (_req: unknown, res: BunResponse) => res.send('docs'));

    await expectBody(await get(adapter, '/docs'), 200, 'docs');
    await expectBody(await get(adapter, '/docs/index.html'), 200, 'docs');
  });
});

describe('Hello world (listen on a socket path with a host, official fastify-listen-socket-path spec)', () => {
  let app: NestBunApplication;
  let socketPath: string;
  afterEach(() => app.close());

  const listen = async (...args: [string] | [string, string]) => {
    socketPath = join(await mkdtemp(join(tmpdir(), 'bunnest-listen-')), 'app.sock');
    app = await NestFactory.create<NestBunApplication>(AppModule, new BunAdapter(), {
      logger: false,
    });
    await app.listen(socketPath, ...(args.slice(1) as [string]));
  };

  it('should listen on the socket path when a host is given', async () => {
    await listen('x', '127.0.0.1');
    const res = await fetch('http://localhost/hello', { unix: socketPath });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('Hello world!');
  });

  // Express/Node give the same string (verified on ExpressAdapter 12.6.3)
  it('should return the +unix:// url of the socket path', async () => {
    await listen('x');
    expect(await app.getUrl()).toBe(`http+unix://${encodeURIComponent(socketPath)}`);
  });
});

describe('@Redirect() with a non-ASCII url (official fastify-redirect spec)', () => {
  @Controller()
  class RedirectController {
    @Get('old')
    @Redirect('/new')
    redirect(@Query('to') to?: string) {
      return to ? { url: to } : undefined;
    }
  }
  @Module({ controllers: [RedirectController] })
  class RedirectModule {}

  it('encodes the Location like Express 5 (encodeurl) and keeps answering', async () => {
    const t = await bootstrap(RedirectModule);
    try {
      // The Fastify spec expects 500 here; Express answers 302 with the url percent-encoded, which is the yardstick.
      const res = await t.fetch(`/old?to=${encodeURIComponent('/€')}`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/%E2%82%AC');

      const next = await t.fetch('/old', { redirect: 'manual' });
      expect(next.status).toBe(302);
      expect(next.headers.get('location')).toBe('/new');
    } finally {
      await t.close();
    }
  });
});

describe('Middleware registered after init (official middleware-before-init-node spec)', () => {
  @Injectable()
  class TestService {
    getData(): string {
      return 'test_data';
    }
  }

  @Controller()
  class TestController {
    constructor(private readonly testService: TestService) {}
    @Get('test')
    test() {
      return { data: this.testService.getData() };
    }
  }

  @Module({ controllers: [TestController], providers: [TestService] })
  class TestModule implements NestModule {
    configure(consumer: MiddlewareConsumer) {
      consumer
        .apply((_req: unknown, res: BunResponse, next: () => void) => {
          res.setHeader('x-middleware', 'applied');
          next();
        })
        .forRoutes('*');
    }
  }

  it('should register middleware successfully after init', async () => {
    const t = await bootstrap(TestModule);
    try {
      t.app.use((_req: unknown, res: BunResponse, next: () => void) => {
        res.setHeader('x-global-middleware', 'applied');
        next();
      });
      const res = await request(t).get('/test').expect(200, { data: 'test_data' });
      expect(res.headers['x-middleware']).toBe('applied');
    } finally {
      await t.close();
    }
  });
});

describe('CapturingLogger (official capturing-logger spec)', () => {
  @Injectable()
  class OrdersService implements OnModuleInit {
    private readonly logger = new Logger(OrdersService.name);
    onModuleInit() {
      this.logger.log('Orders service ready', { region: 'eu' });
    }
    fail(): never {
      throw new Error('Database unavailable');
    }
  }

  @Controller('orders')
  class OrdersController {
    constructor(private readonly ordersService: OrdersService) {}
    @Get('broken')
    broken() {
      return this.ordersService.fail();
    }
  }

  it('should capture unhandled exceptions', async () => {
    const logger = new CapturingLogger();
    const moduleRef = await Test.createTestingModule({
      controllers: [OrdersController],
      providers: [OrdersService],
    })
      .setLogger(logger)
      .compile();
    const app = moduleRef.createNestApplication(new BunAdapter());
    await app.listen(0);
    try {
      logger.clear();
      const res = await fetch(`${await app.getUrl()}/orders/broken`);
      expect(res.status).toBe(500);

      const entry = logger.assertLogged({ level: 'error', context: 'ExceptionsHandler' });
      expect(entry.message).toBe('Database unavailable');
      expect(entry.error).toBeInstanceOf(Error);
    } finally {
      await app.close();
    }
  });
});

describe('Exclude middleware (official exclude-middleware-fastify spec)', () => {
  const RETURN_VALUE = 'test';
  const MIDDLEWARE_VALUE = 'middleware';
  const endMiddleware = (_req: unknown, res: BunResponse) => res.end(MIDDLEWARE_VALUE);

  @Controller()
  class TestController {
    @Get('test')
    test() {
      return RETURN_VALUE;
    }
    @Get('test/test')
    testTest() {
      return RETURN_VALUE;
    }
  }
  @Module({ controllers: [TestController] })
  class TestModule implements NestModule {
    configure(consumer: MiddlewareConsumer) {
      consumer.apply(endMiddleware).exclude('test').forRoutes('*');
    }
  }

  @Controller('thumbnails')
  class ThumbnailsController {
    @Get(':id.png')
    thumbnail() {
      return RETURN_VALUE;
    }
    @Get(':id')
    findOne() {
      return RETURN_VALUE;
    }
  }
  @Module({ controllers: [ThumbnailsController] })
  class ThumbnailsModule implements NestModule {
    configure(consumer: MiddlewareConsumer) {
      consumer.apply(endMiddleware).exclude('thumbnails/:id.png').forRoutes(ThumbnailsController);
    }
  }

  it('should not exclude "/test/test" endpoint', async () => {
    const t = await bootstrap(TestModule);
    try {
      await request(t).get('/test').expect(200, RETURN_VALUE);
      await request(t).get('/test/test').expect(200, MIDDLEWARE_VALUE);
    } finally {
      await t.close();
    }
  });

  it('should exclude "/thumbnails/7.png" and, with a case-insensitive router, "/thumbnails/7.PNG"', async () => {
    const t = await bootstrap(ThumbnailsModule);
    try {
      await request(t).get('/thumbnails/7.png').expect(200, RETURN_VALUE);
      // Adapted: the Fastify spec keeps the middleware for 7.PNG because its router is case-sensitive about the
      // ".png" suffix. Express 5 (case-insensitive) serves 7.PNG with ":id.png" and excludes it, so that is the result here.
      await request(t).get('/thumbnails/7.PNG').expect(200, RETURN_VALUE);
    } finally {
      await t.close();
    }
  });
});
