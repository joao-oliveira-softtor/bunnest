// Ported from the NestJS v12.6.3 integration suite (http-adapters: response-param,
// foreign-exception-filters, wrapped-send, mount-paths; MIT).
import {
  type ArgumentsHost,
  Catch,
  Controller,
  type ExceptionFilter,
  Get,
  HttpException,
  Module,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { throwError } from 'rxjs';
import { bootstrap, type TestApp } from './helpers.js';
import { MountPathsModule } from './official/mount-paths.module.js';
import { ResponseParamModule } from './official/response-param.module.js';
import { sentBodies, WrappedSendModule } from './official/wrapped-send.module.js';
import { markMiddleware } from './routing-apps.js';
import { request } from './supertest.js';

describe('Custom param decorators', () => {
  describe.each([
    { label: 'without a global pipe', withPipe: false },
    { label: 'with a global pipe', withPipe: true },
  ])('$label', ({ withPipe }) => {
    let t: TestApp;

    beforeAll(async () => {
      t = await bootstrap(ResponseParamModule, {
        configure: (app) => {
          if (withPipe) app.useGlobalPipes(new ValidationPipe({ validateCustomDecorators: true }));
        },
      });
    });

    afterAll(() => t.close());

    it('should let the handler answer through the response a decorator gives it', async () => {
      const res = await request(t).get('/response');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ same: true });
      expect(res.headers['x-from-param']).toBe('yes');
    });

    it('should run no pipe on the response a decorator gives', async () => {
      const res = await request(t).get('/response-with-pipe');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ piped: false });
      expect(res.headers['x-from-param']).toBe('yes');
    });

    it('should give the handler what an async factory resolves to', async () => {
      const res = await request(t).get('/later?from=factory');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ from: 'factory' });
    });

    if (withPipe) {
      it('should run the pipe on what an async factory resolves to', async () => {
        const res = await request(t).get('/later');

        expect(res.status).toBe(400);
      });
    }
  });
});

// The shape of the GraphQL exception filter in the docs: it returns the error for GraphQL to report
@Catch(HttpException)
class GraphQLStyleFilter implements ExceptionFilter {
  catch(exception: HttpException) {
    return exception;
  }
}

// An async RPC exception filter, as a hybrid application shares it with its HTTP routes
@Catch()
class AsyncRpcStyleFilter implements ExceptionFilter {
  async catch() {
    await new Promise((resolve) => setImmediate(resolve));
    return throwError(() => ({ status: 'error', message: 'Internal error' }));
  }
}

// An HTTP filter that answers after awaiting something
@Catch()
class AsyncHttpFilter implements ExceptionFilter {
  async catch(_exception: unknown, host: ArgumentsHost) {
    await new Promise((resolve) => setImmediate(resolve));
    const response = host.switchToHttp().getResponse();
    const raw = response.raw ?? response;
    raw.statusCode = 418;
    raw.setHeader('Content-Type', 'text/plain');
    raw.end('from the filter');
  }
}

@Controller()
class FiltersController {
  @Get('guarded')
  @UseGuards({ canActivate: () => false })
  guarded() {}

  @Get('fails')
  fails() {
    throw new Error('internal detail');
  }
}

@Module({ controllers: [FiltersController] })
class FiltersModule {}

describe('Global exception filters for another context', () => {
  let t: TestApp;
  const start = async (filter: ExceptionFilter) => {
    t = await bootstrap(FiltersModule, { configure: (app) => app.useGlobalFilters(filter) });
  };

  afterEach(() => t.close());

  it('should answer the HTTP errors a GraphQL-style filter returns', async () => {
    await start(new GraphQLStyleFilter());

    await request(t).get('/missing').expect(404);
    await request(t).get('/guarded').expect(403);
  });

  it('should answer the HTTP errors an async RPC-style filter leaves', async () => {
    await start(new AsyncRpcStyleFilter());

    await request(t).get('/missing').expect(404);
    await request(t).get('/guarded').expect(403);
    await request(t)
      .get('/fails')
      .expect(500, { statusCode: 500, message: 'Internal server error' });
  });

  it('should leave the answer to an async filter that answers', async () => {
    await start(new AsyncHttpFilter());

    await request(t).get('/missing').expect(418, 'from the filter');
    await request(t).get('/fails').expect(418, 'from the filter');
  });
});

// Middleware written for Express wraps res.send() or res.json() to log the body or to reshape it,
// and sees every reply, since the Express adapter replies through them
describe('Replies through a res.send() or res.json() a middleware wrapped', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await bootstrap(WrappedSendModule);
  });

  beforeEach(() => {
    sentBodies.length = 0;
  });

  afterAll(() => t.close());

  it('should send the body the wrapped res.json() reshaped', async () => {
    const res = await request(t).get('/wrapped/object');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { hello: 'world' } });
    expect(sentBodies).toEqual(['{"data":{"hello":"world"}}']);
  });

  it('should hand a text body to the wrapped res.send()', async () => {
    const res = await request(t).get('/wrapped/text');

    expect(res.text).toBe('plain');
    expect(sentBodies).toEqual(['plain']);
  });

  it('should hand the body of an exception to them as well', async () => {
    const res = await request(t).get('/wrapped/missing');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      data: { message: 'Missing', error: 'Not Found', statusCode: 404 },
    });
  });

  it('should hand an empty reply to the wrapped res.send()', async () => {
    const res = await request(t).delete('/wrapped/item');

    expect(res.status).toBe(204);
    expect(sentBodies).toEqual([undefined]);
  });
});

describe('app.use() with a list of paths', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await bootstrap(MountPathsModule, {
      configure: (app) => app.use(['/css', '/js'], markMiddleware),
    });
  });

  afterAll(() => t.close());

  it.each(['/css/site.css', '/js/app.js'])('should run the middleware under %s', async (path) => {
    const res = await request(t).get(path);

    expect(res.status).toBe(200);
    expect(res.headers['x-middleware']).toBe('ran');
  });

  it('should not run the middleware under another path', async () => {
    const res = await request(t).get('/api/users');

    expect(res.status).toBe(200);
    expect(res.headers['x-middleware']).toBeUndefined();
  });
});
