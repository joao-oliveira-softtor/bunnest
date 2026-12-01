import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Inject, Injectable, Module, Scope } from '@nestjs/common';
import {
  type ContextId,
  ContextIdFactory,
  type ContextIdStrategy,
  type HostComponentInfo,
  REQUEST,
} from '@nestjs/core';
import { bootstrap, type TestApp } from './helpers.js';

type Headers = Record<string, string | undefined>;

@Injectable({ scope: Scope.REQUEST })
class RequestService {
  readonly id = crypto.randomUUID();
  constructor(@Inject(REQUEST) readonly request: { headers: Headers }) {}
}

// Durable: one instance per tenant, chosen by the strategy below.
@Injectable({ scope: Scope.REQUEST, durable: true })
class TenantService {
  readonly id = crypto.randomUUID();
}

@Controller('scoped')
class ScopedController {
  constructor(private readonly service: RequestService) {}

  @Get()
  get() {
    return { id: this.service.id, tenant: this.service.request.headers['x-tenant'] };
  }
}

// Kept apart from the scoped controller: a non-durable dependency would make its tree non-durable.
@Controller('durable')
class DurableController {
  constructor(private readonly service: TenantService) {}

  @Get()
  get() {
    return { id: this.service.id };
  }
}

@Module({
  controllers: [ScopedController, DurableController],
  providers: [RequestService, TenantService],
})
class ScopeModule {}

/** Nest's documented pattern: durable providers share one context per x-tenant value. */
class TenantStrategy implements ContextIdStrategy {
  private readonly tenants = new Map<string, ContextId>();

  attach(contextId: ContextId, request: { headers: Headers }) {
    const tenant = request.headers['x-tenant'] ?? '';
    const tenantId = this.tenants.get(tenant) ?? ContextIdFactory.create();
    this.tenants.set(tenant, tenantId);
    return (info: HostComponentInfo) => (info.isTreeDurable ? tenantId : contextId);
  }
}

describe('request-scoped and durable providers', () => {
  let t: TestApp;
  // The strategy is global state: restored in afterAll so other files keep the default.
  let previous: ContextIdStrategy | undefined;

  beforeAll(async () => {
    previous = ContextIdFactory['strategy'];
    ContextIdFactory.apply(new TenantStrategy());
    t = await bootstrap(ScopeModule);
  });
  afterAll(async () => {
    ContextIdFactory.apply(previous as ContextIdStrategy);
    await t?.close();
  });

  it('gives each parallel request its own instance and the request it was built for', async () => {
    const [a, b] = await Promise.all([
      t.json<{ id: string; tenant: string }>('/scoped', { headers: { 'x-tenant': 'a' } }),
      t.json<{ id: string; tenant: string }>('/scoped', { headers: { 'x-tenant': 'b' } }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.id).not.toBe(b.body.id);
    expect(a.body.tenant).toBe('a');
    expect(b.body.tenant).toBe('b');
  });

  it('shares a durable instance for the same tenant and separates tenants', async () => {
    const get = (tenant: string) =>
      t.json<{ id: string }>('/durable', { headers: { 'x-tenant': tenant } });
    const a1 = await get('a');
    const a2 = await get('a');
    const b = await get('b');
    expect(a1.body.id).toBe(a2.body.id);
    expect(b.body.id).not.toBe(a1.body.id);
  });
});
