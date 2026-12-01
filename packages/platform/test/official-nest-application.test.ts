// Scenarios ported from https://github.com/nestjs/nest/tree/v12.6.3/integration/nest-application (MIT):
// app-locals, raw-body, request-hooks and use-body-parser (express and node blocks).
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import {
  Controller,
  Get,
  Logger,
  Module,
  Post,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { BunAdapter, type NestBunApplication } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';

let current: { close: () => Promise<unknown> } | undefined;
afterEach(async () => {
  await current?.close();
  current = undefined;
});
const boot: typeof bootstrap = async (module, opts) => (current = await bootstrap(module, opts));

describe('app-locals', () => {
  @Controller()
  class AppController {
    @Get()
    getGlobals(@Req() req: any) {
      return req.app.locals;
    }
  }
  @Module({ controllers: [AppController] })
  class AppModule {}

  it('should get "title" from "app.locals"', async () => {
    const t = await boot(AppModule, { configure: (app) => app.setLocal('title', 'My Website') });
    const { status, body } = await t.json('/');
    expect(status).toBe(200);
    expect(body.title).toBe('My Website');
  });

  it('should get "email" from "app.locals"', async () => {
    const t = await boot(AppModule, {
      configure: (app) => app.setLocal('email', 'admin@example.com'),
    });
    const { status, body } = await t.json('/');
    expect(status).toBe(200);
    expect(body.email).toBe('admin@example.com');
  });
});

describe('raw-body', () => {
  @Controller()
  class RawController {
    @Post()
    getRawBody(@Req() req: RawBodyRequest<any>) {
      return { parsed: req.body, raw: req.rawBody!.toString() };
    }
  }
  @Module({ controllers: [RawController] })
  class RawModule {}
  const post = (t: TestApp, type: string, body?: string) =>
    t.json('/', { method: 'POST', headers: { 'content-type': type }, body });

  describe('application/json', () => {
    const body = '{ "amount":0.0 }';
    it('should return exact post body', async () => {
      const t = await boot(RawModule, { app: { rawBody: true } });
      const res = await post(t, 'application/json', body);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ parsed: { amount: 0 }, raw: body });
    });
    it('should work if post body is empty', async () => {
      const t = await boot(RawModule, { app: { rawBody: true } });
      expect((await post(t, 'application/json')).status).toBe(201);
    });
  });

  describe('application/x-www-form-urlencoded', () => {
    const body = 'content=this is a post\'s content by "Nest"';
    it('should return exact post body', async () => {
      const t = await boot(RawModule, { app: { rawBody: true } });
      const res = await post(t, 'application/x-www-form-urlencoded', body);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        parsed: { content: 'this is a post\'s content by "Nest"' },
        raw: body,
      });
    });
    it('should work if post body is empty', async () => {
      const t = await boot(RawModule, { app: { rawBody: true } });
      expect((await post(t, 'application/x-www-form-urlencoded')).status).toBe(201);
    });
  });
});

describe('request-hooks', () => {
  const storage = new AsyncLocalStorage<string>();
  @Controller()
  class HooksController {
    @Get()
    async get() {
      await new Promise((resolve) => setImmediate(resolve));
      return 'ok';
    }
    @Post()
    post() {
      return storage.getStore();
    }
  }
  @Module({ controllers: [HooksController] })
  class HooksModule {}
  const hooked = async () => {
    const adapter = new BunAdapter();
    const app = await NestFactory.create<NestBunApplication>(HooksModule, adapter, {
      logger: false,
    });
    await app.listen(0);
    current = app;
    return { adapter, url: await app.getUrl() };
  };

  it('should send a request hook rejection to the exception filters', async () => {
    const { adapter, url } = await hooked();
    adapter.setOnRequestHook(async () => {
      throw new UnauthorizedException();
    });
    const res = await fetch(url);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ message: 'Unauthorized', statusCode: 401 });
  });

  it('should log a request hook rejection after done() and keep the response', async () => {
    const { adapter, url } = await hooked();
    const error = new Error('Late hook failure');
    const logError = spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    try {
      adapter.setOnRequestHook(async (_req, _res, done) => {
        done();
        throw error;
      });
      const res = await fetch(url);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('ok');
      expect(logError).toHaveBeenCalledTimes(1);
      expect(logError).toHaveBeenCalledWith(error);
    } finally {
      logError.mockRestore();
    }
  });

  it('should run a request with a body in the async context of the request hook', async () => {
    const { adapter, url } = await hooked();
    adapter.setOnRequestHook((_req, _res, done) => storage.run('hook', done));
    const responseHookStore = new Promise<string | undefined>((resolve) =>
      adapter.setOnResponseHook(() => resolve(storage.getStore())),
    );
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'nest' }),
    });
    expect(res.status).toBe(201);
    expect(await res.text()).toBe('hook');
    expect(await responseHookStore).toBe('hook');
  });
});

describe('use-body-parser', () => {
  @Controller()
  class ParserController {
    @Post()
    index(@Req() req: RawBodyRequest<any>) {
      return { raw: req.rawBody?.toString() };
    }
  }
  @Module({ controllers: [ParserController] })
  class ParserModule {}
  const post = (t: TestApp, type: string, body: string) =>
    t.json('/', { method: 'POST', headers: { 'content-type': type }, body });

  describe('application/json', () => {
    const stringLimit = '{ "msg": "Hello, World" }';
    const stringOverLimit = '{ "msg": "Hello, World!" }';
    const setup = () =>
      boot(ParserModule, {
        app: { rawBody: true },
        configure: (app) =>
          app.useBodyParser('json', { limit: Buffer.from(stringLimit).byteLength }),
      });
    it('should allow request with matching body limit', async () => {
      const res = await post(await setup(), 'application/json', stringLimit);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ raw: stringLimit });
    });
    it('should fail if post body is larger than limit', async () => {
      expect((await post(await setup(), 'application/json', stringOverLimit)).status).toBe(413);
    });
  });

  describe('application/x-www-form-urlencoded', () => {
    const stringLimit = 'msg=Hello, World';
    const stringOverLimit = 'msg=Hello, World!';
    const setup = () =>
      boot(ParserModule, {
        app: { rawBody: true },
        configure: (app) =>
          // `extended` is body-parser's option, absent from our BodyParserOptions type
          app.useBodyParser('urlencoded', {
            limit: Buffer.from(stringLimit).byteLength,
            extended: true,
          } as object),
      });
    it('should allow request with matching body limit', async () => {
      const res = await post(await setup(), 'application/x-www-form-urlencoded', stringLimit);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ raw: stringLimit });
    });
    it('should fail if post body is larger than limit', async () => {
      const res = await post(await setup(), 'application/x-www-form-urlencoded', stringOverLimit);
      expect(res.status).toBe(413);
    });
  });
});
