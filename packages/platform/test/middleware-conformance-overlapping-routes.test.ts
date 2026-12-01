import 'reflect-metadata';
import {
  All,
  Controller,
  Get,
  INestApplication,
  MiddlewareConsumer,
  Module,
  Post,
  RequestMethod,
  type Type,
  VersioningType,
} from '@nestjs/common';
import { afterEach, describe, expect, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

const RETURN_VALUE = 'test';
const MIDDLEWARE_VALUE = 'middleware';

@Controller('docs')
class DocsController {
  @Get('admin')
  admin() {
    return RETURN_VALUE;
  }

  @Get(':id.json')
  json() {
    return RETURN_VALUE;
  }
}

@Controller('files')
class FilesController {
  @Get(':id')
  findOne() {
    return RETURN_VALUE;
  }

  @Get('{*path}')
  findAll() {
    return RETURN_VALUE;
  }
}

@Controller({ path: 'accounts', version: '1' })
class AccountsV1Controller {
  @Get(':id')
  findOne() {
    return RETURN_VALUE;
  }
}

@Controller({ path: 'accounts', version: '2' })
class AccountsV2Controller {
  @Get('me')
  findMe() {
    return RETURN_VALUE;
  }
}

@Controller('users')
class UsersController {
  @Get('me')
  findMe() {
    return RETURN_VALUE;
  }

  @Get(':id')
  findOne() {
    return RETURN_VALUE;
  }
}

@Controller('invoices')
class InvoicesController {
  @Get()
  findAll() {
    return RETURN_VALUE;
  }
}

@Controller(':tenant')
class TenantPagesController {
  @Get('*')
  findPage() {
    return RETURN_VALUE;
  }
}

@Controller('a')
class OptionalIdController {
  @Get()
  findAll() {
    return RETURN_VALUE;
  }

  @Get('{:id}')
  findOne() {
    return RETURN_VALUE;
  }
}

@Controller('shop')
class ShopController {
  @Get('admin/reports')
  findReports() {
    return RETURN_VALUE;
  }

  @Post('admin/reports')
  createReport() {
    return RETURN_VALUE;
  }

  @Get(':id')
  findOne() {
    return RETURN_VALUE;
  }
}

@Controller('shop')
class ShopWithAllController {
  @All(':id')
  handle() {
    return RETURN_VALUE;
  }
}

@Controller('media')
class LegacyWildcardController {
  @Get('favicon.ico')
  favicon() {
    return RETURN_VALUE;
  }

  @Get('*')
  everything() {
    return RETURN_VALUE;
  }
}

@Controller('media')
class AllLegacyWildcardController {
  @Get('favicon.ico')
  favicon() {
    return RETURN_VALUE;
  }

  @All('*')
  everything() {
    return RETURN_VALUE;
  }
}

@Controller('assets')
class WildcardController {
  @Get('health')
  health() {
    return RETURN_VALUE;
  }

  @Get('{*path}')
  everything() {
    return RETURN_VALUE;
  }
}

describe('Middleware - routes next to a parameterized route', () => {
  let t: TestApp;

  const createApp = async (
    controllers: Type<any>[],
    beforeInit: (app: INestApplication) => void = () => {},
  ) => {
    @Module({ controllers })
    class TestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply((req: any, res: any, _next: any) => res.end(MIDDLEWARE_VALUE))
          .forRoutes(...controllers);
      }
    }

    t = await bootstrap(TestModule, { configure: (app) => beforeInit(app) });
  };

  afterEach(async () => {
    await t.close();
  });

  describe.each(['Express'])('with the %s adapter', () => {
    it(`should run on "/docs/admin" next to "/docs/:id.json"`, async () => {
      await createApp([DocsController]);
      await request(t).get('/docs/x.json').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/docs/admin').expect(200, MIDDLEWARE_VALUE);
    });

    it(`should run on "/v2/accounts/me" next to "/v1/accounts/:id"`, async () => {
      await createApp([AccountsV1Controller, AccountsV2Controller], (app) =>
        app.enableVersioning({ type: VersioningType.URI }),
      );
      await request(t).get('/v1/accounts/1').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/v2/accounts/me').expect(200, MIDDLEWARE_VALUE);
    });

    it(`should run on "/users/me" excluded from the global prefix next to "/api/users/:id"`, async () => {
      await createApp([UsersController], (app) =>
        app.setGlobalPrefix('api', { exclude: ['users/me'] }),
      );
      await request(t).get('/api/users/1').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/users/me').expect(200, MIDDLEWARE_VALUE);
    });
  });

  describe.each(['Express'])('with the %s adapter', () => {
    it(`should run on the root route "/invoices" next to "/:tenant/*"`, async () => {
      await createApp([InvoicesController, TenantPagesController]);
      await request(t).get('/acme/settings').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/invoices').expect(200, MIDDLEWARE_VALUE);
    });

    it(`should run on the root route "/a" next to "/a/{:id}"`, async () => {
      await createApp([OptionalIdController]);
      await request(t).get('/a/1').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/a').expect(200, MIDDLEWARE_VALUE);
    });
  });

  it(`should run on "/files/a/b" next to "/files/:id"`, async () => {
    await createApp([FilesController]);
    await request(t).get('/files/a').expect(200, MIDDLEWARE_VALUE);
    await request(t).get('/files/a/b').expect(200, MIDDLEWARE_VALUE);
  });
});

describe('Middleware - a plain string next to a parameterized RequestMethod.ALL route', () => {
  let t: TestApp;

  const createApp = async (
    controller: Type<any>,
    configure: (consumer: MiddlewareConsumer) => void,
  ) => {
    @Module({ controllers: [controller] })
    class TestModule {
      configure(consumer: MiddlewareConsumer) {
        configure(consumer);
      }
    }

    t = await bootstrap(TestModule);
  };

  const middleware = (req: any, res: any, _next: any) => res.end(MIDDLEWARE_VALUE);

  afterEach(async () => {
    await t.close();
  });

  describe.each(['Express'])('with the %s adapter', () => {
    it(`should run under "/shop/admin" next to "/shop/:id"`, async () => {
      await createApp(ShopController, (consumer) =>
        consumer
          .apply(middleware)
          .forRoutes({ path: 'shop/:id', method: RequestMethod.ALL }, 'shop/admin'),
      );
      await request(t).get('/shop/admin').expect(200, MIDDLEWARE_VALUE);
      await request(t).get('/shop/admin/reports').expect(200, MIDDLEWARE_VALUE);
      await request(t).post('/shop/admin/reports').expect(200, MIDDLEWARE_VALUE);
    });

    it('should run under the string next to a controller with an @All() route', async () => {
      await createApp(ShopWithAllController, (consumer) =>
        consumer.apply(middleware).forRoutes(ShopWithAllController, 'shop/admin'),
      );
      await request(t).get('/shop/admin/undeclared').expect(200, MIDDLEWARE_VALUE);
    });
  });
});

describe('Middleware - a static route next to a wildcard route', () => {
  let t: TestApp;
  let runs = 0;
  const countingMiddleware = (req: any, res: any, next: any) => {
    runs++;
    next();
  };

  const createApp = async (controller: Type<any>) => {
    @Module({ controllers: [controller] })
    class TestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer.apply(countingMiddleware).forRoutes(controller);
      }
    }

    t = await bootstrap(TestModule);
  };

  const expectOneRun = async (path: string) => {
    runs = 0;
    await request(t).get(path).expect(200, RETURN_VALUE);
    expect(runs).toBe(1);
  };

  afterEach(async () => {
    await t.close();
  });

  describe.each(['Express'])('with the %s adapter', () => {
    it(`should run once on "/media/favicon.ico" next to "/media/*"`, async () => {
      await createApp(LegacyWildcardController);
      await expectOneRun('/media/favicon.ico');
      await expectOneRun('/media/anything');
    });

    it(`should run once on "/media/favicon.ico" next to the all-methods "/media/*"`, async () => {
      await createApp(AllLegacyWildcardController);
      await expectOneRun('/media/favicon.ico');
      await expectOneRun('/media/anything');
    });
  });

  // Fastify accepts "*" as a wildcard, not "{*path}"
  describe.each(['Express'])('with the %s adapter', () => {
    it(`should run once on "/assets/health" next to "/assets/{*path}"`, async () => {
      await createApp(WildcardController);
      await expectOneRun('/assets/health');
      await expectOneRun('/assets/anything');
    });
  });
});
