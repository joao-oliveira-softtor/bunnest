import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  type ArgumentsHost,
  Catch,
  type CanActivate,
  Controller,
  type ExceptionFilter,
  type ExecutionContext,
  Get,
  HttpException,
  HttpStatus,
  Injectable,
  Module,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { bootstrap, type TestApp } from './helpers.js';

@Injectable()
class RateLimitGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const res = context.switchToHttp().getResponse();
    res.setHeader('Retry-After', '30');
    res.setHeader('Cache-Control', 'no-store');
    throw new HttpException('slow down', HttpStatus.TOO_MANY_REQUESTS);
  }
}

@Catch(HttpException)
class NoStoreFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    res.setHeader('Cache-Control', 'no-store');
    res.status(exception.getStatus()).json({ error: exception.message });
  }
}

@Controller('errors')
class ErrorsController {
  @UseGuards(RateLimitGuard)
  @Get('guard')
  guarded() {
    return { ok: true };
  }

  @UseFilters(NoStoreFilter)
  @Get('filter')
  filtered() {
    throw new HttpException('nope', HttpStatus.CONFLICT);
  }
}

@Module({ controllers: [ErrorsController], providers: [RateLimitGuard] })
class ErrorsModule {}

describe('headers on error responses', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(ErrorsModule);
  });
  afterAll(() => t.close());

  it('keeps headers set before an exception reaches the default filter', async () => {
    const res = await t.json('/errors/guard');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('30');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('keeps headers set by a custom exception filter', async () => {
    const res = await t.json('/errors/filter');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'nope' });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

type RawRes = {
  setHeader(n: string, v: string): void;
  appendHeader(n: string, v: string): void;
  end(s: string): void;
};

@Controller('bad-header')
class BadHeaderController {
  @Get('set')
  set(@Res() res: RawRes) {
    res.setHeader('X A', '1');
    res.end('x');
  }

  @Get('append')
  append(@Res() res: RawRes) {
    res.appendHeader('X A', '1');
    res.end('x');
  }

  @Get('ok')
  ok(@Res() res: RawRes) {
    res.setHeader("X-Ok_1.~!#$%&'*+^`|", '1');
    res.end('x');
  }
}

@Module({ controllers: [BadHeaderController] })
class BadHeaderModule {}

describe('invalid header names', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(BadHeaderModule);
  });
  afterAll(() => t.close());

  for (const route of ['set', 'append']) {
    it(`${route}Header throws at once, so the client gets a 500`, async () => {
      const res = await t.fetch(`/bad-header/${route}`, { signal: AbortSignal.timeout(1000) });
      expect(res.status).toBe(500);
    });
  }

  it('accepts every RFC 9110 token character', async () => {
    const res = await t.fetch('/bad-header/ok', { signal: AbortSignal.timeout(1000) });
    expect(res.status).toBe(200);
  });
});

type StatusRes = {
  status(n: number): void;
  write(s: string): void;
  end(s?: string): void;
};

@Controller('bad-status')
class BadStatusController {
  @Get('buffered')
  buffered(@Res() res: StatusRes) {
    res.status(600);
    res.end('x');
  }

  @Get('streamed')
  streamed(@Res() res: StatusRes) {
    res.status(600);
    res.write('a');
    res.end();
  }
}

@Module({ controllers: [BadStatusController] })
class BadStatusModule {}

describe('status Bun cannot send', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(BadStatusModule);
  });
  afterAll(() => t.close());

  for (const route of ['buffered', 'streamed']) {
    it(`${route} 600 gets a plain 500 instead of no response`, async () => {
      const res = await t.fetch(`/bad-status/${route}`, { signal: AbortSignal.timeout(1000) });
      expect(res.status).toBe(500);
      expect(await res.text()).toBe('Internal Server Error');
    });
  }
});

type VaryRes = { vary(field: string): void; end(s?: string): void };

@Controller('vary')
class VaryController {
  @Get('space')
  space(@Res() res: VaryRes) {
    res.vary('Accept Encoding');
    res.end('x');
  }

  @Get('trailing')
  trailing(@Res() res: VaryRes) {
    res.vary('Accept,');
    res.end('x');
  }

  @Get('empty')
  empty(@Res() res: VaryRes) {
    res.vary('');
    res.end('x');
  }

  @Get('ok')
  ok(@Res() res: VaryRes) {
    res.vary('Accept, Origin');
    res.end('x');
  }
}

@Module({ controllers: [VaryController] })
class VaryModule {}

describe('res.vary() field names', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(VaryModule);
  });
  afterAll(() => t.close());

  for (const route of ['space', 'trailing', 'empty']) {
    it(`${route} is rejected like Express, so the client gets a 500`, async () => {
      const res = await t.fetch(`/vary/${route}`, { signal: AbortSignal.timeout(1000) });
      expect(res.status).toBe(500);
      expect(res.headers.get('vary')).toBeNull();
    });
  }

  it('a comma-separated list of tokens is written as is', async () => {
    const res = await t.fetch('/vary/ok', { signal: AbortSignal.timeout(1000) });
    expect(res.status).toBe(200);
    expect(res.headers.get('vary')).toBe('Accept, Origin');
  });
});
