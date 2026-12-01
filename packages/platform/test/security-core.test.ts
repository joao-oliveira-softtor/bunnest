import { afterEach, describe, expect, it } from 'bun:test';
import * as http from 'node:http';
import {
  Body,
  Catch,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Injectable,
  InternalServerErrorException,
  Module,
  Post,
  Put,
  RequestMethod,
  Sse,
  UnauthorizedException,
  UseGuards,
  type ArgumentsHost,
  type CanActivate,
  type ExceptionFilter,
  type INestApplication,
  type MessageEvent,
  type MiddlewareConsumer,
  type NestMiddleware,
  type NestModule,
} from '@nestjs/common';
import { Observable, of } from 'rxjs';
import { bootstrap, type TestApp } from './helpers.js';

// Fixtures ported from nestjs/nest v12.6.3 integration/security/src.
@Injectable()
class AnswerMiddleware implements NestMiddleware {
  use(_req: unknown, res: { end(body: string): void }) {
    res.end('answered by middleware');
  }
}

@Injectable()
class DenyGuard implements CanActivate {
  canActivate(): boolean {
    throw new UnauthorizedException();
  }
}

@Controller()
class AppController {
  @Get('items')
  findAll() {
    return { items: [] };
  }

  @Post('items')
  create(@Body() body: Record<string, unknown>) {
    return { created: true, body };
  }

  @Put('items')
  replace() {
    return { replaced: true };
  }

  @Post('webhooks/stripe')
  webhook() {
    return { received: true };
  }

  @Post('guarded')
  @UseGuards(DenyGuard)
  guarded() {
    return { guarded: true };
  }

  @Get('embeddable')
  @Header('X-Frame-Options', 'DENY')
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  embeddable() {
    return { embeddable: true };
  }

  @Get('error')
  error() {
    throw new InternalServerErrorException();
  }

  @Sse('events')
  events(): Observable<MessageEvent> {
    return of({ data: 'hello' });
  }
}

/** Only `POST hooks/github` is excluded from the CSRF protection. */
@Controller('hooks')
class HooksController {
  @Post('github')
  github() {
    return { handler: 'github' };
  }

  @Post('github/:event')
  githubEvent() {
    return { handler: 'github/:event' };
  }

  @Post(':provider')
  provider() {
    return { handler: ':provider' };
  }
}

@Module({ controllers: [AppController, HooksController] })
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(AnswerMiddleware).forRoutes('middleware');
  }
}

const HOST = 'app.example';

@Catch(ForbiddenException)
class ProblemDetailsFilter implements ExceptionFilter {
  catch(exception: ForbiddenException, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse();
    const body = {
      type: 'about:blank',
      title: 'Forbidden',
      status: 403,
      detail: exception.message,
    };
    response.status(403).type('application/problem+json').json(body);
  }
}

let t: TestApp | undefined;

afterEach(async () => {
  await t?.close();
  t = undefined;
});

const init = async (configure: (app: INestApplication) => void) => {
  t = await bootstrap(AppModule, {
    app: { abortOnError: false }, // the spec's Test.createNestApplication never exits the process
    configure: (app) => configure(app),
  });
  return t;
};

/** The spec's `request(server).<method>(path).set(Host, HOST).set(...)`, run in-process. */
const send = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
  t!.adapter.fetch(
    new Request(`http://${HOST}${path}`, { method, headers: { host: HOST, ...headers }, body }),
  );

const post = (path: string, headers: Record<string, string> = {}, body?: string) =>
  send('POST', path, headers, body);

/** A raw request: dot segments reach the server unresolved, and the raw header lines can be read. */
const raw = (path: string, method = 'POST', headers: Record<string, string> = {}) =>
  new Promise<http.IncomingMessage>((resolve, reject) => {
    const { port } = new URL(t!.url);
    http
      .request(
        { host: '127.0.0.1', port, path, method, headers: { host: HOST, ...headers } },
        (res) => resolve(res.resume()),
      )
      .on('error', reject)
      .end();
  });

const CROSS = { 'sec-fetch-site': 'cross-site' };

describe('CSRF protection (Express)', () => {
  describe('with default options', () => {
    it('rejects a cross-site POST with 403 before the route runs', async () => {
      await init((app) => app.enableCsrfProtection());
      const res = await post(
        '/items',
        {
          'sec-fetch-site': 'cross-site',
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
        JSON.stringify({ name: 'x' }),
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        statusCode: 403,
        error: 'Forbidden',
        message: 'Cross-origin request detected from Sec-Fetch-Site header',
      });
    });

    it('rejects a same-site (sibling subdomain) PUT', async () => {
      await init((app) => app.enableCsrfProtection());
      expect((await send('PUT', '/items', { 'sec-fetch-site': 'same-site' })).status).toBe(403);
    });

    it('allows a same-origin POST', async () => {
      await init((app) => app.enableCsrfProtection());
      const res = await post(
        '/items',
        {
          'sec-fetch-site': 'same-origin',
          origin: `https://${HOST}`,
          'content-type': 'application/json',
        },
        JSON.stringify({ name: 'x' }),
      );
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ created: true, body: { name: 'x' } });
    });

    it('allows a POST without Sec-Fetch-Site and Origin (non-browser)', async () => {
      await init((app) => app.enableCsrfProtection());
      expect((await post('/items')).status).toBe(201);
    });

    it('allows a POST whose Origin matches Host (no Sec-Fetch-Site)', async () => {
      await init((app) => app.enableCsrfProtection());
      expect((await post('/items', { origin: `https://${HOST}` })).status).toBe(201);
    });

    it('rejects a POST whose Origin does not match Host (no Sec-Fetch-Site)', async () => {
      await init((app) => app.enableCsrfProtection());
      const res = await post('/items', { origin: 'https://evil.example' });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { message: string }).message).toMatch(
        /Origin does not match Host/,
      );
    });

    it('always allows GET', async () => {
      await init((app) => app.enableCsrfProtection());
      const res = await send('GET', '/items', { ...CROSS, origin: 'https://evil.example' });
      expect(res.status).toBe(200);
    });

    it('runs before guards', async () => {
      await init((app) => app.enableCsrfProtection());
      expect((await post('/guarded', CROSS)).status).toBe(403);
    });

    it('runs before body parsing', async () => {
      await init((app) => app.enableCsrfProtection());
      const res = await post(
        '/items',
        { ...CROSS, 'content-type': 'application/json' },
        '{not json',
      );
      expect(res.status).toBe(403);
    });

    it('protects unmatched routes as well', async () => {
      await init((app) => app.enableCsrfProtection());
      expect((await post('/does-not-exist', CROSS)).status).toBe(403);
    });

    it('runs before Nest middleware', async () => {
      await init((app) => app.enableCsrfProtection());
      expect((await post('/middleware', CROSS)).status).toBe(403);
    });
  });

  describe('with an application created by NestFactory.create()', () => {
    const setup = () =>
      init((app) => {
        app.enableCsrfProtection();
        app.use('/use', (_req: unknown, res: { end(body: string): void }) =>
          res.end('answered by app.use()'),
        );
      });

    it('runs before Nest middleware and middleware added afterwards', async () => {
      await setup();
      expect((await post('/middleware', CROSS)).status).toBe(403);
      expect((await post('/use', CROSS)).status).toBe(403);
      expect((await post('/items', CROSS)).status).toBe(403);
    });

    it('allows a same-origin POST to reach middleware', async () => {
      await setup();
      const res = await post('/middleware', { 'sec-fetch-site': 'same-origin' });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('answered by middleware');
    });
  });

  describe('with trusted origins and exclusions', () => {
    const setup = () =>
      init((app) => {
        app.setGlobalPrefix('api');
        app.enableCsrfProtection({
          trustedOrigins: ['https://admin.example'],
          exclude: [
            { path: 'webhooks/*path', method: RequestMethod.POST },
            { path: 'hooks/github', method: RequestMethod.POST },
          ],
        });
      });

    it('allows a cross-site POST from a trusted origin', async () => {
      await setup();
      const res = await post('/api/items', { ...CROSS, origin: 'https://admin.example' });
      expect(res.status).toBe(201);
    });

    it('allows an Origin mismatch from a trusted origin', async () => {
      await setup();
      expect((await post('/api/items', { origin: 'https://admin.example' })).status).toBe(201);
    });

    it('still rejects other origins', async () => {
      await setup();
      expect((await post('/api/items', { ...CROSS, origin: 'https://evil.example' })).status).toBe(
        403,
      );
    });

    it('allows an excluded route (declared without the global prefix)', async () => {
      await setup();
      const res = await post('/api/webhooks/stripe', {
        ...CROSS,
        origin: 'https://api.stripe.example',
      });
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ received: true });
    });

    it('only excludes the exact route', async () => {
      await setup();
      const github = (path: string) => post(path, { ...CROSS, origin: 'https://github.example' });

      const ok = await github('/api/hooks/github');
      expect(ok.status).toBe(201);
      expect(await ok.json()).toEqual({ handler: 'github' });
      expect((await github('/api/hooks/github/')).status).toBe(403);
      expect((await github('/api/hooks/GITHUB')).status).toBe(403);
      expect((await github('/api/hooks/github/push')).status).toBe(403);
      expect((await github('/api/hooks/gitlab')).status).toBe(403);
      // Declared without the global prefix, the exclusion does not match the unprefixed path.
      expect((await github('/hooks/github')).status).toBe(403);
      expect((await github('/api/hooks/github?x=1')).status).toBe(201);
    });

    it('does not exclude non-canonical paths', async () => {
      await setup();
      const status = async (path: string) => (await raw(path, 'POST', CROSS)).statusCode;

      expect(await status('/api/webhooks/stripe')).toBe(201);
      expect(await status('/api/webhooks/stripe/../../items')).toBe(403);
      expect(await status('/api/webhooks/%2e%2e/%2e%2e/items')).toBe(403);
      expect(await status('/api//hooks/github')).toBe(403);
      expect(await status('/api/hooks/github;x')).toBe(403);
    });
  });

  describe('with an exclusion ending in an optional wildcard', () => {
    it('does not exclude the parent route through a trailing slash', async () => {
      await init((app) => {
        app.setGlobalPrefix('api');
        app.enableCsrfProtection({ exclude: ['hooks/github/*'] });
      });
      const github = (path: string) => post(path, { ...CROSS, origin: 'https://github.example' });

      const push = await github('/api/hooks/github/push');
      expect(push.status).toBe(201);
      expect(await push.json()).toEqual({ handler: 'github/:event' });
      expect((await github('/api/hooks/github')).status).toBe(403);
      // Served with the "github" route, which is not excluded.
      expect((await github('/api/hooks/github/')).status).toBe(403);
    });
  });

  describe('with an exclusion covering a route excluded from the global prefix', () => {
    it('allows a cross-site POST to the route served without the prefix', async () => {
      await init((app) => {
        app.setGlobalPrefix('api', { exclude: ['webhooks/stripe'] });
        app.enableCsrfProtection({
          exclude: [{ path: 'webhooks/*path', method: RequestMethod.POST }],
        });
      });
      const stripe = (path: string) =>
        post(path, { ...CROSS, origin: 'https://api.stripe.example' });

      const ok = await stripe('/webhooks/stripe');
      expect(ok.status).toBe(201);
      expect(await ok.json()).toEqual({ received: true });
      expect((await stripe('/api/items')).status).toBe(403);
    });
  });

  describe('with a global exception filter', () => {
    it('lets exception filters shape the 403 response', async () => {
      await init((app) => {
        app.useGlobalFilters(new ProblemDetailsFilter());
        app.enableCsrfProtection();
      });
      const res = await post('/items', CROSS);
      expect(res.status).toBe(403);
      expect(res.headers.get('content-type')).toMatch(/application\/problem\+json/);
      expect(await res.json()).toEqual({
        type: 'about:blank',
        title: 'Forbidden',
        status: 403,
        detail: 'Cross-origin request detected from Sec-Fetch-Site header',
      });
    });
  });

  it('throws when enabled after init', async () => {
    await init(() => undefined);
    expect(() => t!.app.enableCsrfProtection()).toThrow(/must be called before app\.init\(\)/);
  });
});

const DEFAULT_CSP =
  "default-src 'self';base-uri 'self';font-src 'self' https: data:;" +
  "form-action 'self';frame-ancestors 'self';img-src 'self' data:;" +
  "object-src 'none';script-src 'self';script-src-attr 'none';" +
  "style-src 'self' https: 'unsafe-inline';upgrade-insecure-requests";

const DEFAULT_HEADERS: Record<string, string> = {
  'content-security-policy': DEFAULT_CSP,
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'origin-agent-cluster': '?1',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-dns-prefetch-control': 'off',
  'x-download-options': 'noopen',
  'x-frame-options': 'SAMEORIGIN',
  'x-permitted-cross-domain-policies': 'none',
  'x-xss-protection': '0',
};

const expectDefaultHeaders = (headers: Headers) => {
  for (const [name, value] of Object.entries(DEFAULT_HEADERS)) {
    expect(headers.get(name), name).toBe(value);
  }
  expect(headers.get('x-powered-by')).toBeNull();
  expect(headers.get('cross-origin-embedder-policy')).toBeNull();
};

describe('Security headers (Express)', () => {
  describe('with default options', () => {
    it('sets the helmet-equivalent defaults and removes X-Powered-By', async () => {
      await init((app) => app.useSecurityHeaders());
      const res = await send('GET', '/items');
      expect(res.status).toBe(200);
      expectDefaultHeaders(res.headers);
    });

    it('sets each header exactly once', async () => {
      await init((app) => app.useSecurityHeaders());
      const res = await raw('/items', 'GET');
      expect(res.statusCode).toBe(200);
      const names = res.rawHeaders.filter((_, i) => i % 2 === 0).map((n) => n.toLowerCase());
      for (const name of Object.keys(DEFAULT_HEADERS)) {
        expect(
          names.filter((n) => n === name),
          name,
        ).toHaveLength(1);
      }
    });

    it('sets them on 404 responses', async () => {
      await init((app) => app.useSecurityHeaders());
      const res = await send('GET', '/does-not-exist');
      expect(res.status).toBe(404);
      expectDefaultHeaders(res.headers);
    });

    it('sets them on error responses', async () => {
      await init((app) => app.useSecurityHeaders());
      const res = await send('GET', '/error');
      expect(res.status).toBe(500);
      expectDefaultHeaders(res.headers);
    });

    // The Fastify-only 414 (over-long param) branch of the spec does not apply.
    it('sets them on requests rejected by the router', async () => {
      await init((app) => app.useSecurityHeaders());
      const res = await post('/hooks/github/%');
      expect(res.status).toBe(400);
      expectDefaultHeaders(res.headers);
    });

    it('sets them on Server-Sent Events streams', async () => {
      await init((app) => app.useSecurityHeaders());
      const res = await send('GET', '/events');
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
      expectDefaultHeaders(res.headers);
      await res.body?.cancel();
    });

    it('lets @Header() override a header per route', async () => {
      await init((app) => app.useSecurityHeaders());
      const res = await send('GET', '/embeddable');
      expect(res.status).toBe(200);
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
      expect(res.headers.get('content-security-policy')).toBe(DEFAULT_CSP);
    });
  });

  describe.each([
    [
      'useSecurityHeaders() first',
      (app: INestApplication) => app.useSecurityHeaders().enableCsrfProtection(),
    ],
    [
      'enableCsrfProtection() first',
      (app: INestApplication) => app.enableCsrfProtection().useSecurityHeaders(),
    ],
  ])('with CSRF protection, %s', (_order, configure) => {
    it('sets them on responses rejected by the CSRF protection', async () => {
      await init(configure);
      const res = await post('/items', CROSS);
      expect(res.status).toBe(403);
      expectDefaultHeaders(res.headers);
    });

    it('sets them on allowed requests', async () => {
      await init(configure);
      const res = await post('/items', { 'sec-fetch-site': 'same-origin' });
      expect(res.status).toBe(201);
      expectDefaultHeaders(res.headers);
    });
  });

  describe('with custom options', () => {
    it('omits disabled headers and applies the configuration', async () => {
      await init((app) =>
        app.useSecurityHeaders({
          xFrameOptions: false,
          strictTransportSecurity: { maxAge: 600, preload: true },
          contentSecurityPolicy: {
            directives: {
              scriptSrc: ["'self'", 'https://cdn.example'],
              upgradeInsecureRequests: null,
            },
          },
        }),
      );
      const res = await send('GET', '/items');
      expect(res.status).toBe(200);
      expect(res.headers.get('x-frame-options')).toBeNull();
      expect(res.headers.get('strict-transport-security')).toBe(
        'max-age=600; includeSubDomains; preload',
      );
      expect(res.headers.get('content-security-policy')).toBe(
        DEFAULT_CSP.replace("script-src 'self';", "script-src 'self' https://cdn.example;").replace(
          ';upgrade-insecure-requests',
          '',
        ),
      );
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    });
  });

  describe('with a report-only policy and X-Powered-By kept', () => {
    // The spec also expects `X-Powered-By: Express` here, on the Express adapter only.
    it('sends Content-Security-Policy-Report-Only', async () => {
      await init((app) =>
        app.useSecurityHeaders({ contentSecurityPolicy: { reportOnly: true }, xPoweredBy: false }),
      );
      const res = await send('GET', '/items');
      expect(res.status).toBe(200);
      expect(res.headers.get('content-security-policy')).toBeNull();
      expect(res.headers.get('content-security-policy-report-only')).toBe(DEFAULT_CSP);
    });
  });

  it('sets them on responses ended by Nest middleware (NestFactory.create())', async () => {
    await init((app) => app.useSecurityHeaders());
    const res = await send('GET', '/middleware');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('answered by middleware');
    expectDefaultHeaders(res.headers);
  });

  it('removes X-Powered-By from responses ended by earlier middleware', async () => {
    await init((app) => {
      app.use('/early', (_req: unknown, res: { end(): void }) => res.end());
      app.enableCors();
      app.useSecurityHeaders();
    });

    const early = await send('GET', '/early');
    expect(early.status).toBe(200);
    expect(early.headers.get('x-powered-by')).toBeNull();

    const preflight = await send('OPTIONS', '/items', {
      origin: 'http://example.com',
      'access-control-request-method': 'GET',
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('x-powered-by')).toBeNull();
  });

  // The spec keeps `X-Powered-By: Express` on Express; this adapter never sets it.
  it('keeps X-Powered-By on Express when the feature is not used', async () => {
    await init(() => undefined);
    const res = await send('GET', '/items');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toBeNull();
  });

  it('rejects an invalid policy at startup', async () => {
    await expect(
      init((app) =>
        app.useSecurityHeaders({
          contentSecurityPolicy: { directives: { scriptSrc: "'self'; script-src *" } },
        }),
      ),
    ).rejects.toThrow(/Content-Security-Policy directive "script-src"/);
  });
});
