import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  Controller,
  Delete,
  Get,
  Module,
  Post,
  RequestMethod,
  type MiddlewareConsumer,
} from '@nestjs/common';
import { connect } from 'node:net';
import type { BunResponse } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

const RETURN_VALUE = 'test';
const MIDDLEWARE_VALUE = 'middleware';

const sendMiddleware = (_req: unknown, res: BunResponse) => res.send(MIDDLEWARE_VALUE);
const endMiddleware = (_req: unknown, res: BunResponse) => res.end(MIDDLEWARE_VALUE);

@Controller()
class TestController {
  @Get('test')
  test() {
    return RETURN_VALUE;
  }

  @Get('test2')
  test2() {
    return RETURN_VALUE;
  }

  @Get('middleware')
  middleware() {
    return RETURN_VALUE;
  }

  @Post('middleware')
  noMiddleware() {
    return RETURN_VALUE;
  }

  @Get('wildcard/overview')
  testOverview() {
    return RETURN_VALUE;
  }

  @Get('legacy-wildcard/overview')
  testLegacyWildcard() {
    return RETURN_VALUE;
  }

  @Get('splat-wildcard/overview')
  testSplatWildcard() {
    return RETURN_VALUE;
  }

  @Get('overview/:id')
  overviewById() {
    return RETURN_VALUE;
  }

  @Get('multiple/exclude')
  multipleExclude() {
    return RETURN_VALUE;
  }
}

@Module({
  controllers: [TestController],
})
class TestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(sendMiddleware)
      .exclude(
        'test',
        'overview/:id',
        'wildcard/*',
        'legacy-wildcard/(.*)',
        'splat-wildcard/*splat',
        {
          path: 'middleware',
          method: RequestMethod.POST,
        },
      )
      .exclude('multiple/exclude')
      .forRoutes('*path');
  }
}

@Controller('users')
class UsersController {
  @Get('login')
  login() {
    return RETURN_VALUE;
  }

  @Get(':id')
  findOne() {
    return RETURN_VALUE;
  }
}

@Module({
  controllers: [UsersController],
})
class RouteMatchingModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(sendMiddleware).exclude('users/login').forRoutes(UsersController);
  }
}

@Controller('profiles')
class ProfilesController {
  @Get(':id')
  findOne() {
    return RETURN_VALUE;
  }

  @Get(':id/avatar')
  avatar() {
    return RETURN_VALUE;
  }
}

@Module({
  controllers: [ProfilesController],
})
class RequestTargetModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(sendMiddleware).exclude('profiles/:id/avatar').forRoutes(ProfilesController);
  }
}

describe('Exclude middleware - request targets', () => {
  let t: TestApp;
  let port: number;

  /**
   * "supertest" never sends a "#" in the request target, so the request has
   * to be written to the socket manually.
   */
  const sendRawRequest = (requestTarget: string) =>
    new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
      let response = '';
      const socket = connect(port, '127.0.0.1', () => {
        socket.write(
          `GET ${requestTarget} HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${port}\r\n` +
            `Connection: close\r\n\r\n`,
        );
      });
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => (response += chunk));
      socket.on('error', reject);
      socket.on('end', () => {
        const [head, body = ''] = response.split('\r\n\r\n');
        resolve({ statusCode: Number(head!.split(' ')[1]), body });
      });
    });

  beforeEach(async () => {
    t = await bootstrap(RequestTargetModule);
    port = Number(new URL(t.url).port);
  });

  afterEach(async () => {
    await t.close();
  });

  it(`should exclude "/profiles/1/avatar" endpoint`, async () => {
    const response = await sendRawRequest('/profiles/1/avatar');
    expect(response.body).toBe(RETURN_VALUE);
  });

  it(`should not exclude "/profiles/1#/avatar", which the router serves with "/profiles/:id"`, async () => {
    const response = await sendRawRequest('/profiles/1#/avatar');
    expect(response.body).toBe(MIDDLEWARE_VALUE);
  });
});

@Controller('invoices')
class InvoicesController {
  @Get()
  findAll() {
    return RETURN_VALUE;
  }

  @Get(':token')
  findShared() {
    return RETURN_VALUE;
  }
}

@Module({
  controllers: [InvoicesController],
})
class TrailingSlashModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(sendMiddleware).exclude('invoices/*').forRoutes(InvoicesController);
  }
}

describe('Exclude middleware - trailing slash', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await bootstrap(TrailingSlashModule);
  });

  afterEach(async () => {
    await t.close();
  });

  it(`should exclude "/invoices/abc" endpoint`, async () => {
    await request(t).get('/invoices/abc').expect(200, RETURN_VALUE);
  });

  it(`should not exclude "/invoices/", which the router serves with "/invoices"`, async () => {
    await request(t).get('/invoices/').expect(200, MIDDLEWARE_VALUE);
  });
});

@Controller('reports')
class ReportsController {
  // Registered first, so the router serves "/reports/" with it
  @Get('{*path}')
  read() {
    return 'read';
  }

  @Get()
  about() {
    return RETURN_VALUE;
  }
}

@Controller('exports')
class ExportsController {
  @Get()
  list() {
    return RETURN_VALUE;
  }

  // Serves DELETE "/exports/", which the "exports" exclusion covers too
  @Delete('*')
  remove() {
    return 'removed';
  }
}

const createOptionalTailModule = (...exclusions: string[]) => {
  @Module({
    controllers: [ReportsController, ExportsController],
  })
  class OptionalTailModule {
    configure(consumer: MiddlewareConsumer) {
      consumer
        .apply(sendMiddleware)
        .exclude(...exclusions)
        .forRoutes(ReportsController, ExportsController);
    }
  }
  return OptionalTailModule;
};

describe('Exclude middleware - trailing slash next to an optional-tail route (Express)', () => {
  let t: TestApp;

  const createApp = async (...exclusions: string[]) => {
    t = await bootstrap(createOptionalTailModule(...exclusions));
  };

  afterEach(async () => {
    await t.close();
  });

  it(`should exclude "/reports" endpoint`, async () => {
    await createApp('reports', 'exports');
    await request(t).get('/reports').expect(200, RETURN_VALUE);
    await request(t).get('/exports').expect(200, RETURN_VALUE);
  });

  it(`should not exclude "/reports/", which the router serves with "/reports/{*path}"`, async () => {
    await createApp('reports', 'exports');
    await request(t).get('/reports/').expect(200, MIDDLEWARE_VALUE);
    await request(t).delete('/exports/').expect(200, MIDDLEWARE_VALUE);
  });

  it(`should exclude "/reports/" when "/reports/{*path}" is excluded too`, async () => {
    await createApp('reports', 'reports/{*path}');
    await request(t).get('/reports/').expect(200, 'read');
    await request(t).get('/reports/a').expect(200, 'read');
  });
});

@Controller('statements')
class StatementsController {
  @Get(':id.pdf')
  published() {
    return 'published';
  }

  @Get(':name')
  internal() {
    return RETURN_VALUE;
  }
}

@Module({
  controllers: [StatementsController],
})
class MixedSegmentModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(endMiddleware)
      .exclude({ path: 'statements/:id.pdf', method: RequestMethod.GET })
      .forRoutes(StatementsController);
  }
}

describe('Exclude middleware - parameter next to text (Express)', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await bootstrap(MixedSegmentModule);
  });

  afterEach(async () => {
    await t.close();
  });

  it(`should exclude "/statements/1.pdf" endpoint`, async () => {
    await request(t).get('/statements/1.pdf').expect(200, 'published');
  });

  it(`should not exclude "/statements/drafts" endpoint`, async () => {
    await request(t).get('/statements/drafts').expect(200, MIDDLEWARE_VALUE);
  });

  it.each(['%0A', '%0D', '%E2%80%A8', '%E2%80%A9'])(
    `should not exclude "/statements/1%s.pdf", a line terminator in the parameter`,
    async (terminator) => {
      await request(t).get(`/statements/1${terminator}.pdf`).expect(200, MIDDLEWARE_VALUE);
    },
  );
});

describe('Exclude middleware - route matching', () => {
  let t: TestApp;

  afterEach(async () => {
    await t.close();
  });

  describe('by default', () => {
    beforeEach(async () => {
      t = await bootstrap(RouteMatchingModule);
    });

    it(`should exclude "/users/LOGIN", which the router serves with "/users/login"`, async () => {
      await request(t).get('/users/LOGIN').expect(200, RETURN_VALUE);
    });

    it(`should exclude "/users/login/", which the router serves with "/users/login"`, async () => {
      await request(t).get('/users/login/').expect(200, RETURN_VALUE);
    });
  });

  describe('when the router is case-sensitive', () => {
    beforeEach(async () => {
      t = await bootstrap(RouteMatchingModule, {
        configure: (app) => app.set('case sensitive routing', true),
      });
    });

    it(`should exclude "/users/login" endpoint`, async () => {
      await request(t).get('/users/login').expect(200, RETURN_VALUE);
    });

    it(`should not exclude "/users/LOGIN", which the router serves with "/users/:id"`, async () => {
      await request(t).get('/users/LOGIN').expect(200, MIDDLEWARE_VALUE);
    });
  });
});

describe('Exclude middleware', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await bootstrap(TestModule);
  });

  it(`should exclude "/test" endpoint`, async () => {
    await request(t).get('/test').expect(200, RETURN_VALUE);
  });

  it(`should not exclude "/test2" endpoint`, async () => {
    await request(t).get('/test2').expect(200, MIDDLEWARE_VALUE);
  });

  it(`should run middleware for "/middleware" endpoint`, async () => {
    await request(t).get('/middleware').expect(200, MIDDLEWARE_VALUE);
  });

  it(`should exclude POST "/middleware" endpoint`, async () => {
    await request(t).post('/middleware').expect(201, RETURN_VALUE);
  });

  it(`should exclude "/overview/:id" endpoint (by param)`, async () => {
    await request(t).get('/overview/1').expect(200, RETURN_VALUE);
  });

  it(`should exclude "/wildcard/overview" endpoint (by wildcard)`, async () => {
    await request(t).get('/wildcard/overview').expect(200, RETURN_VALUE);
  });

  it(`should exclude "/legacy-wildcard/overview" endpoint (by wildcard, legacy syntax)`, async () => {
    await request(t).get('/legacy-wildcard/overview').expect(200, RETURN_VALUE);
  });

  it(`should exclude "/splat-wildcard/overview" endpoint (by wildcard, new syntax)`, async () => {
    await request(t).get('/splat-wildcard/overview').expect(200, RETURN_VALUE);
  });

  it(`should exclude "/multiple/exclude" endpoint`, async () => {
    await request(t).get('/multiple/exclude').expect(200, RETURN_VALUE);
  });

  afterEach(async () => {
    await t.close();
  });
});
