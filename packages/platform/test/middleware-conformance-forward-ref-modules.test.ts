import 'reflect-metadata';
import {
  type DynamicModule,
  forwardRef,
  Injectable,
  MiddlewareConsumer,
  Module,
} from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

const AUTH_VALUE = 'unauthorized';
const DASHBOARD_VALUE = 'dashboard';

let registerCalls = 0;
let serviceInstances = 0;

@Injectable()
class DashboardService {
  constructor() {
    serviceInstances++;
  }
}

@Module({})
class DashboardModule {
  static register(): DynamicModule {
    registerCalls++;
    return {
      module: DashboardModule,
      providers: [DashboardService],
      exports: [DashboardService],
    };
  }

  configure(consumer: MiddlewareConsumer) {
    // Answers the requests itself, behind the authentication of the parent
    consumer
      .apply((req: any, res: any, _next: any) => res.end(DASHBOARD_VALUE))
      .forRoutes('dashboard');
  }
}

@Module({ providers: [DashboardService] })
class ReportsModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: any, res: any, _next: any) => res.end(DASHBOARD_VALUE))
      .forRoutes('dashboard');
  }
}

@Module({})
class FeatureModule {
  static register(): DynamicModule {
    return {
      module: FeatureModule,
      imports: [forwardRef(() => ReportsModule)],
    };
  }
}

const countModules = (app: TestApp['app'], metatype: unknown) =>
  [...app.get(ModulesContainer).values()].filter((moduleRef) => moduleRef.metatype === metatype)
    .length;

describe('Middleware - modules imported through forwardRef()', () => {
  let t: TestApp;

  const createApp = async (imports: any[]) => {
    @Module({ imports })
    class AppModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((req: any, res: any, _next: any) => res.end(AUTH_VALUE))
          .forRoutes('{*path}');
      }
    }

    t = await bootstrap(AppModule);
  };

  beforeEach(() => {
    registerCalls = 0;
    serviceInstances = 0;
  });

  afterEach(async () => {
    await t.close();
  });

  it('should register a dynamic module given as forwardRef() once, below its importer', async () => {
    await createApp([forwardRef(() => DashboardModule.register())]);

    expect(registerCalls).toBe(1);
    expect(countModules(t.app, DashboardModule)).toBe(1);
    await request(t).get('/dashboard').expect(200, AUTH_VALUE);
  });

  it('should register a module given as forwardRef() in the imports of a dynamic module once', async () => {
    await createApp([FeatureModule.register()]);

    expect(countModules(t.app, ReportsModule)).toBe(1);
    expect(serviceInstances).toBe(1);
    await request(t).get('/dashboard').expect(200, AUTH_VALUE);
  });
});
