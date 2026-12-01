import { afterEach, describe, expect, it } from 'bun:test';
import {
  Catch,
  Controller,
  Get,
  HttpException,
  Injectable,
  Module,
  type ArgumentsHost,
  type ExceptionFilter,
  type MiddlewareConsumer,
  type NestMiddleware,
  type NestModule,
} from '@nestjs/common';
import { bootstrap, type TestApp } from './helpers.js';

// Port of the official http-adapters middleware-errors e2e suite.
class CsrfError extends Error {
  readonly status = 403;
  readonly statusCode = 403;
  readonly expose = true;
  readonly code = 'EBADCSRFTOKEN';
  constructor() {
    super('invalid csrf token');
  }
}

@Catch(HttpException)
class CsrfErrorFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse();
    const raw = response.raw ?? response;
    const cause = exception.cause as CsrfError | undefined;
    raw.writeHead(499, { 'Content-Type': 'application/json' });
    raw.end(
      JSON.stringify({
        status: exception.getStatus(),
        cause: cause?.constructor.name,
        code: cause?.code,
        isCsrfError: cause instanceof CsrfError,
      }),
    );
  }
}

@Injectable()
class CsrfMiddleware implements NestMiddleware {
  use(_req: unknown, _res: unknown, next: (error?: unknown) => void) {
    next(new CsrfError());
  }
}

@Controller()
class ErrorsController {
  @Get('ok')
  ok() {
    return 'ok';
  }
  @Get('guarded')
  guarded() {
    return 'guarded';
  }
}

@Module({ controllers: [ErrorsController] })
class ErrorsModule {}

@Module({ controllers: [ErrorsController] })
class ClassMiddlewareErrorsModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(CsrfMiddleware).forRoutes('guarded');
  }
}

type Next = (e?: unknown) => void;

describe('Errors from middleware', () => {
  let t: TestApp;
  afterEach(() => t.close());

  it('hands an error passed to next() to filters as the cause of an HttpException', async () => {
    t = await bootstrap(ErrorsModule, {
      configure: (app) => {
        app.use((_req: unknown, _res: unknown, next: Next) => next(new CsrfError()));
        app.useGlobalFilters(new CsrfErrorFilter());
      },
    });
    const { status, body } = await t.json('/ok');
    expect(status).toBe(499);
    expect(body).toEqual({
      status: 403,
      cause: 'CsrfError',
      code: 'EBADCSRFTOKEN',
      isCsrfError: true,
    });
  });

  it('hands an error from a class middleware to filters as the cause', async () => {
    t = await bootstrap(ClassMiddlewareErrorsModule, {
      configure: (app) => app.useGlobalFilters(new CsrfErrorFilter()),
    });
    const { status, body } = await t.json('/guarded');
    expect(status).toBe(499);
    expect(body.isCsrfError).toBe(true);
  });

  it('answers an http-errors-style error with its status and message without a filter', async () => {
    t = await bootstrap(ErrorsModule, {
      configure: (app) =>
        app.use((_req: unknown, _res: unknown, next: Next) => next(new CsrfError())),
    });
    const { status, body } = await t.json('/ok');
    expect(status).toBe(403);
    expect(body).toEqual({ statusCode: 403, message: 'invalid csrf token' });
  });

  it('answers an error thrown synchronously by middleware the same way', async () => {
    t = await bootstrap(ErrorsModule, {
      configure: (app) =>
        app.use(() => {
          throw new CsrfError();
        }),
    });
    expect((await t.fetch('/ok')).status).toBe(403);
  });

  it('answers a plain { statusCode, message } object with its status', async () => {
    t = await bootstrap(ErrorsModule, {
      configure: (app) =>
        app.use((_req: unknown, _res: unknown, next: Next) =>
          next({ statusCode: 422, message: 'plain object' }),
        ),
    });
    const { status, body } = await t.json('/ok');
    expect(status).toBe(422);
    expect(body).toEqual({ statusCode: 422, message: 'plain object' });
  });

  it('answers an HttpException from middleware with its response', async () => {
    t = await bootstrap(ErrorsModule, {
      configure: (app) =>
        app.use((_req: unknown, _res: unknown, next: Next) =>
          next(new HttpException({ reason: 'teapot' }, 418)),
        ),
    });
    const { status, body } = await t.json('/ok');
    expect(status).toBe(418);
    expect(body).toEqual({ reason: 'teapot' });
  });

  it('hands the rejection of an async middleware to filters as the cause', async () => {
    t = await bootstrap(ErrorsModule, {
      configure: (app) => {
        app.use(async () => {
          throw new CsrfError();
        });
        app.useGlobalFilters(new CsrfErrorFilter());
      },
    });
    const { status, body } = await t.json('/ok');
    expect(status).toBe(499);
    expect(body.isCsrfError).toBe(true);
  });

  // Needs res.sendFile (L06, wave 2): a filter whose res.sendFile() fails must not loop forever.
  it.todo('does not run a filter again and again when its res.sendFile() fails', () => {});
});
