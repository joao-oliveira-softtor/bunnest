// Ported from the NestJS v12.6.3 integration suite (hello-world e2e specs: guards, interceptors, local-pipes,
// hello-world, router-module, overriding-route-params, exceptions; Express/node blocks, MIT).
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import {
  Body,
  Catch,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  Module,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  ValidationPipe,
  type ArgumentsHost,
  type CallHandler,
  type ExceptionFilter,
  type ExecutionContext,
  type NestInterceptor,
  type Type,
} from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, RouterModule, type Routes } from '@nestjs/core';
import { of } from 'rxjs';
import { map } from 'rxjs/operators';
import { bootstrap, type TestApp } from './helpers.js';
import { AppModule, ErrorsController } from './official/hello-world.module.js';
import { request } from './supertest.js';

// `http-errors` is not a dependency here: createError(status, message) builds the error it makes
// (statusCode/status, expose true only below 500)
const createError = (status: number, message = 'error') =>
  Object.assign(new Error(message), { status, statusCode: status, expose: status < 500 });

const withProvider = (provide: symbol | string, useValue: unknown): Type<unknown> => {
  @Module({ imports: [AppModule], providers: [{ provide, useValue }] })
  class TestModule {}
  return TestModule;
};

describe('Guards (official suite, hello-world e2e)', () => {
  let t: TestApp;
  afterEach(() => t.close());

  it('should prevent access (unauthorized)', async () => {
    const guard = {
      canActivate() {
        throw new UnauthorizedException();
      },
    };
    t = await bootstrap(withProvider(APP_GUARD as never, guard));
    await request(t)
      .get('/hello')
      .expect(401)
      .expect(({ body }) => {
        expect(body.message).toBe('Unauthorized');
        expect(body.statusCode).toBe(401);
      });
  });

  it('should allow access when guard returns true', async () => {
    t = await bootstrap(withProvider(APP_GUARD as never, { canActivate: () => true }));
    await request(t).get('/hello').expect(200).expect('Hello world!');
  });
});

class OverrideInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, _next: CallHandler) {
    return of('test');
  }
}

class TransformInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(map((data) => ({ data })));
  }
}

class StatusInterceptor implements NestInterceptor {
  constructor(private readonly statusCode: number) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    context.switchToHttp().getResponse().status(this.statusCode);
    return next.handle().pipe(map((data) => ({ data })));
  }
}

class HeaderInterceptor implements NestInterceptor {
  constructor(private readonly headers: Record<string, string>) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    const res = context.switchToHttp().getResponse();
    for (const key in this.headers) res.header(key, this.headers[key]);
    return next.handle().pipe(map((data) => ({ data })));
  }
}

describe('Interceptors (official suite, hello-world e2e)', () => {
  let t: TestApp;
  const start = async (interceptor: NestInterceptor) => {
    t = await bootstrap(withProvider(APP_INTERCEPTOR as never, interceptor));
  };
  afterEach(() => t.close());

  it('should transform response (sync)', async () => {
    await start(new OverrideInterceptor());
    await request(t).get('/hello').expect(200, 'test');
  });

  it('should map response', async () => {
    await start(new TransformInterceptor());
    await request(t).get('/hello').expect(200, { data: 'Hello world!' });
  });

  it('should map response (async)', async () => {
    await start(new TransformInterceptor());
    await request(t).get('/hello/stream').expect(200, { data: 'Hello world!' });
  });

  it('should map response (stream)', async () => {
    await start(new TransformInterceptor());
    await request(t).get('/hello/async').expect(200, { data: 'Hello world!' });
  });

  it('should modify response status', async () => {
    await start(new StatusInterceptor(400));
    await request(t).get('/hello').expect(400, { data: 'Hello world!' });
  });

  it('should modify Authorization header', async () => {
    await start(new HeaderInterceptor({ Authorization: 'jwt' }));
    await request(t).get('/hello').expect(200).expect('Authorization', 'jwt');
  });
});

describe('Local pipes (official suite, hello-world e2e)', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await bootstrap(AppModule);
  });
  afterEach(() => t.close());

  it('host=example.com should execute locally injected pipe by HelloController', async () => {
    await request(t).get('/hello/local-pipe/1').expect(200).expect({ id: '1' });
  });

  it('host=host.example.com should execute locally injected pipe by HostController', async () => {
    await request(t)
      .get('/host/local-pipe/1')
      .set('Host', 'acme.example.com')
      .expect(200)
      .expect({ id: '1', host: true, tenant: 'acme' });
  });

  it('should return 404 for mismatched host', async () => {
    await request(t).get('/host/local-pipe/1').expect(404).expect({
      error: 'Not Found',
      message: 'Cannot GET /host/local-pipe/1',
      statusCode: 404,
    });
  });
});

describe('Hello world (official suite, hello-world e2e)', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await bootstrap(AppModule);
  });
  afterEach(() => t.close());

  for (const { host, path, greeting } of [
    { host: 'example.com', path: '/hello', greeting: 'Hello world!' },
    { host: 'acme.example.com', path: '/host', greeting: 'Host Greeting! tenant=acme' },
    { host: 'acme.example1.com', path: '/host-array', greeting: 'Host Greeting! tenant=acme' },
    { host: 'acme.example2.com', path: '/host-array', greeting: 'Host Greeting! tenant=acme' },
  ]) {
    describe(`host=${host}`, () => {
      it(`/GET should return "${greeting}"`, async () => {
        await request(t).get(path).set('Host', host).expect(200).expect(greeting);
      });

      it('/GET should attach response header', async () => {
        await request(t).get(path).set('Host', host).expect(200).expect('Authorization', 'Bearer');
      });

      it(`/GET (Promise/async) returns "${greeting}"`, async () => {
        await request(t).get(`${path}/async`).set('Host', host).expect(200).expect(greeting);
      });

      it(`/GET (Observable stream) "${greeting}"`, async () => {
        await request(t).get(`${path}/stream`).set('Host', host).expect(200).expect(greeting);
      });
    });
  }
});

describe('RouterModule (official suite, hello-world e2e)', () => {
  abstract class BaseController {
    @Get()
    getName() {
      return this.constructor.name;
    }
  }

  @Controller('/parent-controller')
  class ParentController extends BaseController {}
  @Controller('/child-controller')
  class ChildController extends BaseController {}
  @Controller('no-slash-controller')
  class NoSlashController extends BaseController {}

  @Module({ controllers: [ParentController] })
  class ParentModule {}
  @Module({ controllers: [ChildController] })
  class ChildModule {}
  @Module({})
  class AuthModule {}
  @Module({})
  class PaymentsModule {}
  @Module({ controllers: [NoSlashController] })
  class NoSlashModule {}

  const routes1: Routes = [
    { path: 'parent', module: ParentModule, children: [{ path: 'child', module: ChildModule }] },
  ];
  const routes2: Routes = [{ path: 'v1', children: [AuthModule, PaymentsModule, NoSlashModule] }];

  @Module({ imports: [ParentModule, ChildModule, RouterModule.register(routes1)] })
  class MainModule {}

  @Module({
    imports: [AuthModule, PaymentsModule, NoSlashModule, RouterModule.register(routes2)],
  })
  class RoutedModule {}

  @Module({ imports: [MainModule, RoutedModule] })
  class Root {}

  let t: TestApp;
  beforeEach(async () => {
    t = await bootstrap(Root);
  });
  afterEach(() => t.close());

  it('should hit the "ParentController"', async () => {
    await request(t).get('/parent/parent-controller').expect(200, 'ParentController');
  });

  it('should hit the "ChildController"', async () => {
    await request(t).get('/parent/child/child-controller').expect(200, 'ChildController');
  });

  it('should hit the "NoSlashController"', async () => {
    await request(t).get('/v1/no-slash-controller').expect(200, 'NoSlashController');
  });
});

class CrudController {
  @Post()
  create(@Body() dto: unknown) {
    return { dto };
  }

  @Get(':id')
  find(@Query('page', ParseIntPipe) page: number): object {
    return { page };
  }

  @Get('report/latest')
  report(@Res({ passthrough: true }) _res: unknown): object {
    return { from: 'parent' };
  }
}

@Controller('items')
class ItemsController extends CrudController {
  @Post()
  override create(@Req() req: any, @Body() dto?: unknown) {
    return { hasRequest: typeof req?.headers === 'object', dto };
  }

  @Get(':id')
  // @ts-expect-error the child narrows the parent's signature, as the official spec does
  override find(@Param('id') id: string) {
    return { id };
  }

  // Sends the response itself, after Nest would have sent the return value
  @Get('report/latest')
  override report(@Res() res: any): any {
    setTimeout(() => res.status(200).send({ from: 'child' }), 10);
  }
}

describe('Overriding method with its own param decorators (official suite, express block)', () => {
  @Module({ controllers: [ItemsController] })
  class ItemsModule {}

  let t: TestApp;
  beforeEach(async () => {
    t = await bootstrap(ItemsModule, {
      configure: (app) => app.useGlobalPipes(new ValidationPipe()),
    });
  });
  afterEach(() => t.close());

  it('should pass the request to @Req() rather than the inherited @Body()', async () => {
    await request(t)
      .post('/items')
      .send({ name: 'x' })
      .expect(201)
      .expect({ hasRequest: true, dto: { name: 'x' } });
  });

  it('should not run the inherited @Query() pipe', async () => {
    await request(t).get('/items/42').expect(200).expect({ id: '42' });
  });

  it('should not let the inherited @Query() overwrite @Param()', async () => {
    await request(t).get('/items/42?page=7').expect(200).expect({ id: '42' });
  });

  it('should leave the response to the handler of a plain @Res()', async () => {
    await request(t).get('/items/report/latest').expect(200).expect({ from: 'child' });
  });
});

@Controller()
class ErrorBodyController {
  @Get('error-body')
  findAll() {
    throw new UnauthorizedException(new Error('invalid signature'));
  }
}

@Controller()
class ErrorCauseController {
  @Get('error-cause')
  findAll() {
    throw new InternalServerErrorException('Oops', { cause: createError(404) });
  }
}

@Controller()
class EchoController {
  @Post('echo')
  echo(@Body() body: unknown) {
    return body;
  }
}

@Catch(HttpException)
class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost) {
    host
      .switchToHttp()
      .getResponse()
      .status(exception.getStatus())
      .send({ caught: exception.getStatus() });
  }
}

describe('Error messages (official suite, express and node blocks)', () => {
  @Module({ controllers: [ErrorsController, ErrorBodyController, ErrorCauseController] })
  class ErrorsModule {}
  @Module({ controllers: [ErrorsController, EchoController] })
  class FilterModule {}

  let t: TestApp;
  let logError: ReturnType<typeof spyOn>;
  afterEach(async () => {
    await t.close();
    logError?.mockRestore();
  });

  describe('default filter', () => {
    beforeEach(async () => {
      t = await bootstrap(ErrorsModule, {
        configure: (app) =>
          app.use(
            '/middleware-error',
            (_req: unknown, _res: unknown, next: (e?: unknown) => void) =>
              next(createError(503, 'connect ECONNREFUSED 127.0.0.1:6379')),
          ),
      });
    });

    it('/GET', async () => {
      await request(t).get('/sync').expect(HttpStatus.BAD_REQUEST).expect({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Integration test',
      });
    });

    it('/GET (Promise/async)', async () => {
      await request(t).get('/async').expect(HttpStatus.BAD_REQUEST).expect({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Integration test',
      });
    });

    it('/GET (InternalServerError despite custom content-type)', async () => {
      await request(t)
        .get('/unexpected-error')
        .expect(HttpStatus.INTERNAL_SERVER_ERROR)
        .expect('Content-Type', /application\/json/)
        .expect({ statusCode: 500, message: 'Internal server error' });
    });

    it('/GET (InternalServerError when Error instance has statusCode)', async () => {
      await request(t)
        .get('/error-with-status-code')
        .expect(HttpStatus.INTERNAL_SERVER_ERROR)
        .expect({ statusCode: 500, message: 'Internal server error' });
    });

    it('/GET (Unauthorized when the body of the HttpException is an Error)', async () => {
      await request(t)
        .get('/error-body')
        .expect(HttpStatus.UNAUTHORIZED)
        .expect({ statusCode: 401, message: 'Unauthorized' });
    });

    it('/GET (ServiceUnavailable logged when a middleware passes an "http-errors" error to next())', async () => {
      logError = spyOn(Logger.prototype, 'error').mockImplementation(() => {});

      await request(t)
        .get('/middleware-error')
        .expect(HttpStatus.SERVICE_UNAVAILABLE)
        .expect({ statusCode: 503, message: 'Service Unavailable' });
      expect(logError).toHaveBeenCalledTimes(1);
      expect(logError.mock.calls[0]![0]).toMatchObject({
        statusCode: 503,
        message: 'connect ECONNREFUSED 127.0.0.1:6379',
      });
    });

    it('/GET (InternalServerError not logged when its cause is a 4xx "http-errors" error)', async () => {
      logError = spyOn(Logger.prototype, 'error').mockImplementation(() => {});

      await request(t)
        .get('/error-cause')
        .expect(HttpStatus.INTERNAL_SERVER_ERROR)
        .expect({ statusCode: 500, error: 'Internal Server Error', message: 'Oops' });
      expect(logError).not.toHaveBeenCalled();
    });
  });

  describe('HttpException filter', () => {
    beforeEach(async () => {
      t = await bootstrap(FilterModule, {
        configure: (app) => {
          app.useGlobalFilters(new HttpExceptionFilter());
          app.useBodyParser('json', { limit: 16 });
          app.use(
            '/middleware-error',
            (_req: unknown, _res: unknown, next: (e?: unknown) => void) =>
              next(createError(413, 'request entity too large')),
          );
        },
      });
    });

    it('/GET (a 4xx "http-errors" error from a middleware reaches the filter)', async () => {
      await request(t)
        .get('/middleware-error')
        .expect(HttpStatus.PAYLOAD_TOO_LARGE)
        .expect({ caught: 413 });
    });

    it('/POST (a body parser error reaches the filter)', async () => {
      await request(t)
        .post('/echo')
        .set('content-type', 'application/json')
        .send(JSON.stringify({ name: 'x'.repeat(32) }))
        .expect(HttpStatus.PAYLOAD_TOO_LARGE)
        .expect({ caught: 413 });
    });
  });
});
