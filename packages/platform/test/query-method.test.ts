import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import * as http from 'node:http';
import {
  BadRequestException,
  Body,
  Controller,
  Injectable,
  Module,
  Param,
  Query,
  QueryMethod,
  UseFilters,
  UseGuards,
  UseInterceptors,
  Catch,
  HttpStatus,
  type ArgumentsHost,
  type CallHandler,
  type CanActivate,
  type ExceptionFilter,
  type ExecutionContext,
  type NestInterceptor,
  type PipeTransform,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { map } from 'rxjs/operators';
import { bootstrap, type TestApp } from './helpers.js';

interface SearchFilters {
  name?: string;
  page?: number;
}

@Injectable()
class AllowGuard implements CanActivate {
  canActivate(): boolean {
    return true;
  }
}

@Injectable()
class TagInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(map((result) => ({ ...result, intercepted: true })));
  }
}

@Injectable()
class UppercasePipe implements PipeTransform {
  transform(value: string) {
    return typeof value === 'string' ? value.toUpperCase() : value;
  }
}

@Catch(BadRequestException)
class RejectFilter implements ExceptionFilter {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(_exception: BadRequestException, host: ArgumentsHost) {
    const { httpAdapter } = this.adapterHost;
    httpAdapter.reply(host.switchToHttp().getResponse(), { handledBy: 'RejectFilter' }, 400);
  }
}

@Controller('items')
class QueryMethodController {
  @QueryMethod()
  findAll(@Body() filters: SearchFilters) {
    return { results: [], filters };
  }

  @QueryMethod('search')
  search(@Body() filters: SearchFilters) {
    return { endpoint: 'search', filters };
  }

  @UseFilters(RejectFilter)
  @QueryMethod('reject')
  reject(): never {
    throw new BadRequestException('nope');
  }

  // Declared after "search" and "reject": a param route registered first would shadow them.
  @UseGuards(AllowGuard)
  @UseInterceptors(TagInterceptor)
  @QueryMethod(':id')
  findOne(
    @Param('id') id: string,
    @Query('tenant', UppercasePipe) tenant: string,
    @Body() filters: SearchFilters,
  ) {
    return { id, tenant, filters };
  }
}

@Module({ controllers: [QueryMethodController] })
class QueryMethodModule {}

function httpRequest(
  url: string,
  method: string,
  body?: string,
): Promise<{ statusCode: number; json: any }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const options: http.RequestOptions = {
      hostname: parsed.hostname,
      port: Number(parsed.port),
      path: parsed.pathname + parsed.search,
      method,
      headers: body
        ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
        : {},
    };
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        resolve({ statusCode: res.statusCode!, json: data ? JSON.parse(data) : null });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

describe('QueryMethod', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await bootstrap(QueryMethodModule);
  });
  afterEach(() => t.close());

  it('routes QUERY /items to the handler', async () => {
    const { statusCode, json } = await httpRequest(
      `${t.url}/items`,
      'QUERY',
      JSON.stringify({ name: 'nestjs', page: 1 }),
    );
    expect(statusCode).toBe(HttpStatus.OK);
    expect(json.filters).toEqual({ name: 'nestjs', page: 1 });
  });

  it('routes QUERY /items/search to the @QueryMethod("search") handler', async () => {
    const { statusCode, json } = await httpRequest(
      `${t.url}/items/search`,
      'QUERY',
      JSON.stringify({ name: 'test' }),
    );
    expect(statusCode).toBe(HttpStatus.OK);
    expect(json.endpoint).toBe('search');
    expect(json.filters).toEqual({ name: 'test' });
  });

  it('returns 404 for GET /items (wrong method)', async () => {
    const { statusCode } = await httpRequest(`${t.url}/items`, 'GET');
    expect(statusCode).toBe(HttpStatus.NOT_FOUND);
  });

  it('combines @Param(), @Query() and @Body() on a QUERY route, through a guard/interceptor/pipe', async () => {
    const { statusCode, json } = await httpRequest(
      `${t.url}/items/42?tenant=acme`,
      'QUERY',
      JSON.stringify({ name: 'nestjs' }),
    );
    expect(statusCode).toBe(HttpStatus.OK);
    expect(json).toEqual({
      id: '42',
      tenant: 'ACME',
      filters: { name: 'nestjs' },
      intercepted: true,
    });
  });

  it('runs exception filters for a QUERY route', async () => {
    const { statusCode, json } = await httpRequest(
      `${t.url}/items/reject`,
      'QUERY',
      JSON.stringify({}),
    );
    expect(statusCode).toBe(HttpStatus.BAD_REQUEST);
    expect(json).toEqual({ handledBy: 'RejectFilter' });
  });
});
