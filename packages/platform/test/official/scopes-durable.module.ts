// Copied from https://github.com/nestjs/nest/tree/v12.6.3/integration/scopes/src/durable (MIT), the files used by durable-providers.spec.ts merged into one (the forward-ref and cross-module services are left out: they are not reached by that spec).
import {
  type ArgumentsHost,
  BadRequestException,
  Catch,
  type CanActivate,
  Controller,
  type ExceptionFilter,
  Get,
  Inject,
  Injectable,
  Module,
  PreconditionFailedException,
  Scope,
} from '@nestjs/common';
import {
  APP_FILTER,
  APP_GUARD,
  type ContextId,
  type ContextIdStrategy,
  type HostComponentInfo,
  REQUEST,
} from '@nestjs/core';

export type TenantContext = {
  tenantId: string;
  forceError?: boolean;
};

const tenants = new Map<string, ContextId>();

export class DurableContextIdStrategy implements ContextIdStrategy {
  attach(contextId: ContextId, request: { headers: Record<string, string> }) {
    const tenantId = request.headers['x-tenant-id'] as string;
    const forceError = request.headers['x-force-error'] === 'true';

    let tenantSubTreeId: ContextId;
    if (tenants.has(tenantId)) {
      tenantSubTreeId = tenants.get(tenantId)!;
    } else {
      tenantSubTreeId = { id: +tenantId } as ContextId;
      tenants.set(tenantId, tenantSubTreeId);
    }

    const payload: TenantContext = { tenantId };
    if (forceError) {
      payload.forceError = true;
    }
    return {
      resolve: (info: HostComponentInfo) => (info.isTreeDurable ? tenantSubTreeId : contextId),
      payload,
    };
  }
}

@Injectable({ scope: Scope.REQUEST, durable: true })
export class DurableService {
  public instanceCounter = 0;

  constructor(@Inject(REQUEST) private readonly requestPayload: TenantContext) {
    if (requestPayload.forceError) {
      throw new PreconditionFailedException('Forced error');
    }
  }

  greeting() {
    ++this.instanceCounter;
    return `Hello world! Counter: ${this.instanceCounter}`;
  }

  getTenantId() {
    return this.requestPayload.tenantId;
  }
}

@Injectable()
export class NonDurableService {
  constructor(@Inject(REQUEST) private readonly requestPayload: TenantContext) {}

  getTenantId() {
    return this.requestPayload.tenantId;
  }
}

@Injectable({ scope: Scope.REQUEST, durable: true })
export class DurableGuard implements CanActivate {
  public instanceCounter = 0;
  constructor(private readonly durableService: DurableService) {}

  public async canActivate(): Promise<boolean> {
    if (typeof this.durableService === 'undefined') {
      throw new Error('Durable service is undefined');
    }
    this.instanceCounter++;
    return true;
  }
}

@Catch(BadRequestException)
@Injectable({ scope: Scope.REQUEST, durable: true })
export class DurableFilter implements ExceptionFilter {
  public instanceCounter = 0;
  constructor(@Inject(REQUEST) private readonly requestPayload: TenantContext) {}

  catch(exception: BadRequestException, host: ArgumentsHost) {
    host
      .switchToHttp()
      .getResponse()
      .status(exception.getStatus())
      .json({ tenantId: this.requestPayload.tenantId, instanceCounter: ++this.instanceCounter });
  }
}

@Controller('durable')
export class DurableController {
  constructor(
    private readonly durableService: DurableService,
    private readonly nonDurableService: NonDurableService,
  ) {}

  @Get()
  greeting(): string {
    return this.durableService.greeting();
  }

  @Get('echo')
  echo() {
    return { tenantId: this.durableService.getTenantId() };
  }

  @Get('request-context')
  getRequestContext() {
    return {
      durableService: this.durableService.getTenantId(),
      nonDurableService: this.nonDurableService.getTenantId(),
    };
  }

  @Get('filter')
  filter() {
    throw new BadRequestException();
  }
}

@Module({
  controllers: [DurableController],
  providers: [
    DurableService,
    NonDurableService,
    { provide: APP_GUARD, useClass: DurableGuard },
    { provide: APP_FILTER, useClass: DurableFilter },
  ],
})
export class DurableModule {}
