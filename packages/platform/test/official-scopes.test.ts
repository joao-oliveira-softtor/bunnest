// Scenarios of https://github.com/nestjs/nest/tree/v12.6.3/integration/scopes/e2e (MIT) against BunAdapter:
// request-scope, transient-middleware, scoped-filter-resolution-error, durable-providers and the HTTP half of
// durable-request-payload (its TCP half does not touch HTTP).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  type ArgumentsHost,
  BadRequestException,
  Catch,
  Controller,
  type ExceptionFilter,
  Get,
  HttpException,
  Inject,
  Injectable,
  type MiddlewareConsumer,
  Module,
  type NestMiddleware,
  type NestModule,
  NotFoundException,
  Scope,
  type Type,
  UseFilters,
} from '@nestjs/common';
import {
  type ContextId,
  ContextIdFactory,
  type ContextIdStrategy,
  type HostComponentInfo,
  REQUEST,
} from '@nestjs/core';
import { bootstrap, type TestApp } from './helpers.js';
import {
  Guard,
  HelloController,
  HelloModule,
  Interceptor,
  UserByIdPipe,
  UsersService,
} from './official/scopes-hello.module.js';
import { DurableContextIdStrategy, DurableModule } from './official/scopes-durable.module.js';

// The strategy is global state: restored after each file section so other files keep the default.
const previousStrategy = ContextIdFactory['strategy'];
const restoreStrategy = () => ContextIdFactory.apply(previousStrategy as ContextIdStrategy);

describe('Request scope (official request-scope.spec)', () => {
  class Meta {
    static COUNTER = 0;
    constructor() {
      Meta.COUNTER++;
    }
  }
  const OVERLAP_REQUEST_COUNT = 1000;
  let t: TestApp;

  beforeAll(async () => {
    t = await bootstrap(
      HelloModule.forRoot({ provide: 'META', useClass: Meta }) as unknown as Type<unknown>,
    );
    for (let i = 0; i < 3; i++) await (await t.fetch('/hello')).text();
  });
  afterAll(() => t?.close());

  it('should create controller for each request', () => {
    expect(HelloController.COUNTER).toEqual(3);
  });
  it('should create service for each request', () => {
    expect(UsersService.COUNTER).toEqual(3);
  });
  it('should share static provider across requests', () => {
    expect(Meta.COUNTER).toEqual(1);
  });
  it('should create request scoped pipe for each request', () => {
    expect(UserByIdPipe.COUNTER).toEqual(3);
    expect(UserByIdPipe.REQUEST_SCOPED_DATA).toEqual([1, 1, 1]);
  });
  it('should create request scoped interceptor for each request', () => {
    expect(Interceptor.COUNTER).toEqual(3);
    expect(Interceptor.REQUEST_SCOPED_DATA).toEqual([1, 1, 1]);
  });
  it('should create request scoped guard for each request', () => {
    expect(Guard.COUNTER).toEqual(3);
    expect(Guard.REQUEST_SCOPED_DATA).toEqual([1, 1, 1]);
  });

  describe('when overlapping requests are handled', () => {
    const before = {
      controller: 0,
      users: 0,
      pipe: 0,
      interceptor: 0,
      guard: 0,
      pipeData: 0,
      interceptorData: 0,
      guardData: 0,
    };
    let statuses: number[];

    beforeAll(async () => {
      before.controller = HelloController.COUNTER;
      before.users = UsersService.COUNTER;
      before.pipe = UserByIdPipe.COUNTER;
      before.interceptor = Interceptor.COUNTER;
      before.guard = Guard.COUNTER;
      before.pipeData = UserByIdPipe.REQUEST_SCOPED_DATA.length;
      before.interceptorData = Interceptor.REQUEST_SCOPED_DATA.length;
      before.guardData = Guard.REQUEST_SCOPED_DATA.length;
      statuses = await Promise.all(
        Array.from({ length: OVERLAP_REQUEST_COUNT }, async () => {
          const res = await t.fetch('/hello');
          await res.text();
          return res.status;
        }),
      );
    }, 20000);

    const ones = Array.from({ length: OVERLAP_REQUEST_COUNT }, () => 1);

    it('should complete every overlapping request successfully', () => {
      expect(statuses).toEqual(Array.from({ length: OVERLAP_REQUEST_COUNT }, () => 200));
    });
    it('should create a request-scoped controller and service for every overlapping request', () => {
      expect(HelloController.COUNTER - before.controller).toBe(OVERLAP_REQUEST_COUNT);
      expect(UsersService.COUNTER - before.users).toBe(OVERLAP_REQUEST_COUNT);
    });
    it('should create request-scoped enhancers for every overlapping request', () => {
      expect(UserByIdPipe.COUNTER - before.pipe).toBe(OVERLAP_REQUEST_COUNT);
      expect(Interceptor.COUNTER - before.interceptor).toBe(OVERLAP_REQUEST_COUNT);
      expect(Guard.COUNTER - before.guard).toBe(OVERLAP_REQUEST_COUNT);
      expect(UserByIdPipe.REQUEST_SCOPED_DATA.slice(before.pipeData)).toEqual(ones);
      expect(Interceptor.REQUEST_SCOPED_DATA.slice(before.interceptorData)).toEqual(ones);
      expect(Guard.REQUEST_SCOPED_DATA.slice(before.guardData)).toEqual(ones);
    });
  });
});

describe('Transient scope, middleware (official transient-middleware.spec)', () => {
  @Injectable()
  class TokenService {
    isValid(token: string | undefined) {
      return token === 'secret';
    }
  }

  @Injectable({ scope: Scope.TRANSIENT })
  class TransientAuthMiddleware implements NestMiddleware {
    static COUNTER = 0;

    constructor(private readonly tokenService: TokenService) {
      TransientAuthMiddleware.COUNTER++;
    }

    use(req: any, res: any, next: () => void) {
      if (!this.tokenService.isValid(req.headers['x-token'])) {
        res.statusCode = 401;
        return res.end('unauthorized');
      }
      next();
    }
  }

  @Controller('cats')
  class CatsController {
    @Get()
    findAll() {
      return 'cats';
    }
  }

  @Module({ controllers: [CatsController], providers: [TokenService] })
  class CatsModule implements NestModule {
    configure(consumer: MiddlewareConsumer) {
      consumer.apply(TransientAuthMiddleware).forRoutes(CatsController);
    }
  }

  let t: TestApp;
  beforeEach(async () => {
    TransientAuthMiddleware.COUNTER = 0;
    t = await bootstrap(CatsModule);
  });
  afterEach(() => t.close());

  it('should run the middleware', async () => {
    const denied = await t.fetch('/cats');
    expect(denied.status).toBe(401);
    expect(await denied.text()).toBe('unauthorized');
    const allowed = await t.fetch('/cats', { headers: { 'x-token': 'secret' } });
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toBe('cats');
  });

  it('should create the middleware for each request', async () => {
    expect((await t.fetch('/cats')).status).toBe(401);
    expect((await t.fetch('/cats')).status).toBe(401);
    expect(TransientAuthMiddleware.COUNTER).toBe(2);
  });
});

describe('Exception filters of a request-scoped controller that fails to resolve (official scoped-filter-resolution-error.spec)', () => {
  @Injectable()
  class FailureLog {
    readonly entries: string[] = [];

    record(entry: string) {
      this.entries.push(entry);
    }
  }

  // Fails to resolve for an unknown tenant
  @Injectable({ scope: Scope.REQUEST })
  class Tenant {
    readonly name: string;

    constructor(@Inject(REQUEST) req: { headers: Record<string, string> }) {
      if (req.headers['x-tenant'] !== 'acme') {
        throw new BadRequestException('Unknown tenant');
      }
      this.name = 'acme';
    }
  }

  @Injectable({ scope: Scope.REQUEST })
  @Catch(HttpException)
  class RequestScopedFilter implements ExceptionFilter {
    constructor(private readonly log: FailureLog) {}

    async catch(exception: HttpException, host: ArgumentsHost) {
      await Promise.resolve();
      this.log.record(exception.message);
      host
        .switchToHttp()
        .getResponse()
        .status(exception.getStatus())
        .json({ handledBy: 'RequestScopedFilter' });
    }
  }

  @Injectable({ scope: Scope.TRANSIENT })
  @Catch(HttpException)
  class TransientFilter implements ExceptionFilter {
    constructor(private readonly log: FailureLog) {}

    catch(exception: HttpException, host: ArgumentsHost) {
      this.log.record(exception.message);
      host
        .switchToHttp()
        .getResponse()
        .status(exception.getStatus())
        .json({ handledBy: 'TransientFilter' });
    }
  }

  @Catch()
  class UnscopedFilter implements ExceptionFilter {
    constructor(private readonly log: FailureLog) {}

    catch(exception: Error, host: ArgumentsHost) {
      this.log.record(exception.message);
      host.switchToHttp().getResponse().status(503).json({ handledBy: 'UnscopedFilter' });
    }
  }

  @Controller('scoped')
  @UseFilters(RequestScopedFilter)
  class ScopedFilterController {
    constructor(private readonly tenant: Tenant) {}

    @Get()
    find() {
      throw new NotFoundException(`No invoices for ${this.tenant.name}`);
    }
  }

  @Controller('unscoped')
  @UseFilters(UnscopedFilter)
  class UnscopedFilterController {
    constructor(private readonly tenant: Tenant) {}

    @Get()
    find() {
      throw new NotFoundException(`No invoices for ${this.tenant.name}`);
    }
  }

  @Controller('transient')
  @UseFilters(TransientFilter)
  class TransientFilterController {
    @Get()
    find() {
      throw new NotFoundException('No invoices');
    }
  }

  @Module({
    controllers: [ScopedFilterController, UnscopedFilterController, TransientFilterController],
    providers: [FailureLog, Tenant],
  })
  class FilterModule {}

  let t: TestApp;
  let log: FailureLog;
  const acme = { headers: { 'x-tenant': 'acme' } };
  const unknown = { headers: { 'x-tenant': 'unknown' } };

  beforeEach(async () => {
    t = await bootstrap(FilterModule);
    log = t.app.get(FailureLog);
  });
  afterEach(() => t.close());

  it('should run a request-scoped filter of a controller that resolves', async () => {
    const res = await t.json('/scoped', acme);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ handledBy: 'RequestScopedFilter' });
    expect(log.entries).toEqual(['No invoices for acme']);
  });

  it('should leave the error to the built-in filter instead of a request-scoped filter that was not created', async () => {
    const res = await t.json('/scoped', { ...unknown, signal: AbortSignal.timeout(3000) });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ statusCode: 400, message: 'Unknown tenant', error: 'Bad Request' });
    expect(log.entries).toEqual([]);

    // The application still answers
    const again = await t.json('/scoped', acme);
    expect(again.status).toBe(404);
    expect(again.body).toEqual({ handledBy: 'RequestScopedFilter' });
  });

  it('should still run a filter without a scope for the error', async () => {
    const res = await t.json('/unscoped', unknown);
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ handledBy: 'UnscopedFilter' });
    expect(log.entries).toEqual(['Unknown tenant']);
  });

  it('should run a transient filter of a controller without a scope', async () => {
    const res = await t.json('/transient');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ handledBy: 'TransientFilter' });
    expect(log.entries).toEqual(['No invoices']);
  });
});

describe('Durable providers (official durable-providers.spec)', () => {
  const OVERLAP_REQUEST_COUNT = 1000;
  let t: TestApp;

  beforeAll(async () => {
    t = await bootstrap(DurableModule);
    ContextIdFactory.apply(new DurableContextIdStrategy());
  });
  afterAll(async () => {
    restoreStrategy();
    await t?.close();
  });

  const call = (tenantId: number, endpoint = '/durable', forceError = false) =>
    t.json(`${endpoint}`, {
      headers: { 'x-tenant-id': String(tenantId), 'x-force-error': String(forceError) },
    });
  const text = async (tenantId: number) => {
    const res = await t.fetch('/durable', {
      headers: { 'x-tenant-id': String(tenantId), 'x-force-error': 'false' },
    });
    return { status: res.status, text: await res.text() };
  };

  it('should share durable providers per tenant', async () => {
    expect((await text(1)).text).toBe('Hello world! Counter: 1');
    expect((await text(1)).text).toBe('Hello world! Counter: 2');
    expect((await text(1)).text).toBe('Hello world! Counter: 3');
  });

  it('should create per-tenant DI sub-tree', async () => {
    expect((await text(4)).text).toBe('Hello world! Counter: 1');
    expect((await text(5)).text).toBe('Hello world! Counter: 1');
    expect((await text(6)).text).toBe('Hello world! Counter: 1');
  });

  it('should register a custom per-tenant request payload', async () => {
    expect((await call(1, '/durable/echo')).body).toEqual({ tenantId: '1' });
    expect((await call(3, '/durable/echo')).body).toEqual({ tenantId: '3' });
  });

  it('should run a durable global filter with its tenant payload', async () => {
    expect((await call(51, '/durable/filter')).body).toEqual({
      tenantId: '51',
      instanceCounter: 1,
    });
    expect((await call(51, '/durable/filter')).body).toEqual({
      tenantId: '51',
      instanceCounter: 2,
    });
    expect((await call(52, '/durable/filter')).body).toEqual({
      tenantId: '52',
      instanceCounter: 1,
    });
  });

  it('should return the same tenantId both from durable request scoped service and non-durable request scoped service', async () => {
    expect((await call(1, '/durable/request-context')).body).toEqual({
      durableService: '1',
      nonDurableService: '1',
    });
    expect((await call(2, '/durable/request-context')).body).toEqual({
      durableService: '2',
      nonDurableService: '2',
    });
  });

  it('should preserve request context across overlapping requests from different tenants', async () => {
    const tenantIds = Array.from({ length: OVERLAP_REQUEST_COUNT }, (_, index) => index + 21);
    const responses = await Promise.all(
      tenantIds.map((tenantId) => call(tenantId, '/durable/request-context')),
    );
    expect(responses.map((r) => r.status)).toEqual(tenantIds.map(() => 200));
    expect(responses.map((r) => r.body)).toEqual(
      tenantIds.map((tenantId) => ({
        durableService: String(tenantId),
        nonDurableService: String(tenantId),
      })),
    );
  }, 20000);

  it('should reuse the durable subtree across overlapping requests for the same tenant', async () => {
    const responses = await Promise.all(
      Array.from({ length: OVERLAP_REQUEST_COUNT }, () => text(31)),
    );
    const counters = responses
      .map((r) => Number(r.text.match(/Counter: (\d+)/)?.[1]))
      .sort((left, right) => left - right);
    expect(responses.map((r) => r.status)).toEqual(
      Array.from({ length: OVERLAP_REQUEST_COUNT }, () => 200),
    );
    expect(counters).toEqual(Array.from({ length: OVERLAP_REQUEST_COUNT }, (_, i) => i + 1));
  }, 20000);

  it('should not cache durable providers that throw errors', async () => {
    expect((await call(10, '/durable/echo', true)).status).toBe(412);
    // The second request should be successful
    expect((await call(10, '/durable/echo')).body).toEqual({ tenantId: '10' });
  });
});

describe('Request payload of durable providers, HTTP (official durable-request-payload.spec)', () => {
  type TenantPayload = { tenantId: string };

  /** The strategy of the "Durable providers" documentation. */
  class TenantContextIdStrategy implements ContextIdStrategy<{ headers: Record<string, string> }> {
    private readonly tenants = new Map<string, ContextId>();

    attach(contextId: ContextId, request: { headers: Record<string, string> }) {
      const tenantId = request.headers['x-tenant-id']!;
      if (!this.tenants.has(tenantId)) {
        this.tenants.set(tenantId, ContextIdFactory.create());
      }
      const tenantSubTreeId = this.tenants.get(tenantId)!;
      return {
        resolve: (info: HostComponentInfo) => (info.isTreeDurable ? tenantSubTreeId : contextId),
        payload: { tenantId } satisfies TenantPayload,
      };
    }
  }

  @Injectable({ scope: Scope.TRANSIENT })
  class TenantFormatter {
    constructor(@Inject(REQUEST) public readonly tenant: TenantPayload) {}
  }

  @Injectable({ scope: Scope.TRANSIENT })
  class TenantLogger {
    constructor(
      @Inject(REQUEST) public readonly tenant: TenantPayload,
      public readonly formatter: TenantFormatter,
    ) {}
  }

  @Injectable({ scope: Scope.REQUEST, durable: true })
  class TenantStats {
    @Inject(REQUEST)
    public readonly tenantProperty!: TenantPayload;

    constructor(
      @Inject(REQUEST) public readonly tenant: TenantPayload,
      public readonly logger: TenantLogger,
    ) {}
  }

  @Injectable({ scope: Scope.REQUEST })
  class CurrentUser {
    public readonly name: string;

    constructor(@Inject(REQUEST) req: { headers: Record<string, string> }) {
      this.name = req.headers['x-user']!;
    }
  }

  // Not durable, as CurrentUser is not
  @Controller('orders')
  class OrdersController {
    constructor(
      private readonly user: CurrentUser,
      private readonly stats: TenantStats,
    ) {}

    @Get()
    list() {
      return { user: this.user.name };
    }
  }

  // Durable
  @Controller('stats')
  class StatsController {
    constructor(private readonly stats: TenantStats) {}

    @Get()
    describe() {
      return {
        constructorParam: this.stats.tenant,
        property: this.stats.tenantProperty,
        transientDependency: this.stats.logger.tenant,
        nestedTransientDependency: this.stats.logger.formatter.tenant,
      };
    }
  }

  @Module({
    controllers: [OrdersController, StatsController],
    providers: [TenantFormatter, TenantLogger, TenantStats, CurrentUser],
  })
  class PayloadModule {}

  let t: TestApp;
  beforeEach(async () => {
    t = await bootstrap(PayloadModule);
    ContextIdFactory.apply(new TenantContextIdStrategy());
  });
  afterEach(async () => {
    restoreStrategy();
    await t.close();
  });

  const get = (path: string, tenantId: string, user: string) =>
    t.json(path, { headers: { 'x-tenant-id': tenantId, 'x-user': user } });

  it('should build them with the payload of the strategy', async () => {
    for (const tenantId of ['acme', 'globex']) {
      const alice = await get('/orders', tenantId, 'alice');
      expect(alice.status).toBe(200);
      expect(alice.body).toEqual({ user: 'alice' });
      const stats = await get('/stats', tenantId, 'bob');
      expect(stats.status).toBe(200);
      expect(stats.body).toEqual({
        constructorParam: { tenantId },
        property: { tenantId },
        transientDependency: { tenantId },
        nestedTransientDependency: { tenantId },
      });
      const bob = await get('/orders', tenantId, 'bob');
      expect(bob.status).toBe(200);
      expect(bob.body).toEqual({ user: 'bob' });
    }
  });
});
