import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  Catch,
  Controller,
  Get,
  HttpException,
  Module,
  Post,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { bootstrap, jsonInit, type TestApp } from './helpers.js';

const httpError = (status: number, expose: boolean) =>
  Object.assign(new Error('nope'), { status, statusCode: status, expose });

@Catch(HttpException)
class CauseFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse();
    const raw = response.raw ?? response;
    raw.writeHead(499, { 'Content-Type': 'application/json' });
    raw.end(
      JSON.stringify({
        status: exception.getStatus(),
        cause: (exception.cause as Error | undefined)?.constructor.name,
      }),
    );
  }
}

@Controller()
class ErrController {
  @Get('param/:id')
  param() {
    return 'ok';
  }
  @Post('echo')
  echo() {
    return 'ok';
  }
}

@Module({ controllers: [ErrController] })
class ErrModule {}

const errors: Record<string, () => unknown> = {
  '/syntax': () => new SyntaxError('secret line 3'),
  '/http4xx': () => httpError(404, true),
  '/hidden': () => httpError(403, false),
  '/http5xx': () => httpError(503, false),
  '/hidden413': () => httpError(413, false),
  '/bare413': () => Object.assign(new Error('internal password=hunter2'), { status: 413 }),
  '/hidden415': () => httpError(415, false),
};

describe('mapException (as @nestjs/platform-express)', () => {
  let plain: TestApp;
  let filtered: TestApp;

  const configure = (withFilter: boolean) => (app: TestApp['app']) => {
    app.use((req: { url: string }, _res: unknown, next: (e?: unknown) => void) => {
      const make = errors[new URL(req.url, 'http://x').pathname];
      make ? next(make()) : next();
    });
    if (withFilter) app.useGlobalFilters(new CauseFilter());
  };

  beforeAll(async () => {
    plain = await bootstrap(ErrModule, {
      adapter: { bodyLimit: 100 },
      configure: configure(false),
    });
    filtered = await bootstrap(ErrModule, { configure: configure(true) });
  });
  afterAll(async () => {
    await plain.close();
    await filtered.close();
  });

  it('answers 500 without leaking a SyntaxError that is not a 400 parse error', async () => {
    const res = await plain.fetch('/syntax');
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('secret');
  });

  it('answers 400 for a malformed URI parameter', async () => {
    expect((await plain.fetch('/param/%FF')).status).toBe(400);
  });

  it('answers 400 for malformed JSON', async () => {
    const res = await plain.fetch('/echo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad',
    });
    expect(res.status).toBe(400);
  });

  it('maps an http-errors 4xx to an HttpException carrying the original error as cause', async () => {
    const { status, body } = await filtered.json('/http4xx');
    expect(status).toBe(499);
    expect(body).toEqual({ status: 404, cause: 'Error' });
  });

  it('hides the message of a 4xx that is not exposed', async () => {
    const { status, body } = await plain.json('/hidden');
    expect(status).toBe(403);
    expect(body).toEqual({ statusCode: 403, message: 'Forbidden' });
  });

  it('leaves an http-errors 5xx unmapped, so the filter does not see it', async () => {
    const res = await filtered.fetch('/http5xx');
    expect(res.status).not.toBe(499);
    expect(res.status).toBe(503);
  });

  it('answers 413 like Express', async () => {
    const { status, body } = await plain.json('/echo', jsonInit('POST', { data: 'x'.repeat(500) }));
    expect(status).toBe(413);
    expect(body).toEqual({ statusCode: 413, message: 'request entity too large' });
  });

  it('hides the message of a 413 that is not exposed', async () => {
    const { status, body } = await plain.json('/hidden413');
    expect(status).toBe(413);
    expect(body).toEqual({ statusCode: 413, message: 'Payload Too Large' });
  });

  it('answers 500 for a bare status 413 without exposing its message', async () => {
    const res = await plain.fetch('/bare413');
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('hunter2');
  });

  it('hides the message of a 415 that is not exposed', async () => {
    const { status, body } = await plain.json('/hidden415');
    expect(status).toBe(415);
    expect(body).toEqual({ statusCode: 415, message: 'Unsupported Media Type' });
  });
});
