import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createHmac } from 'node:crypto';
import {
  Controller,
  Cookies,
  Get,
  Injectable,
  Module,
  ParseIntPipe,
  Query,
  Res,
  SignedCookies,
  Sse,
  type CookieSerializeOptions,
  type MessageEvent,
  type MiddlewareConsumer,
  type NestApplicationOptions,
  type NestMiddleware,
  type NestModule,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { of, type Observable } from 'rxjs';
import { bootstrap, type TestApp } from './helpers.js';

// Fixtures ported from nestjs/nest v12.6.3 integration/cookies/src.
@Controller()
class AppController {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  private get httpAdapter() {
    return this.adapterHost.httpAdapter;
  }

  @Get('cookies')
  all(@Cookies() cookies: Record<string, string>) {
    return { ...cookies };
  }

  @Get('cookies/theme')
  one(@Cookies('theme') theme?: string) {
    return { theme: theme ?? null };
  }

  @Get('cookies/count')
  count(@Cookies('count', ParseIntPipe) count: number) {
    return { count };
  }

  @Get('signed')
  allSigned(@SignedCookies() cookies: Record<string, string>) {
    return { ...cookies };
  }

  @Get('signed/uid')
  oneSigned(@SignedCookies('uid') uid?: string) {
    return { uid: uid ?? null };
  }

  @Get('set')
  set(@Res({ passthrough: true }) res: unknown) {
    this.httpAdapter.setCookie(res, 'a', '1');
    this.httpAdapter.setCookie(res, 'b', 'two words; x=y', {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 60,
    });
    this.httpAdapter.setCookie(res, 'uid', '42', { signed: true });
    return { ok: true };
  }

  @Sse('set-sse')
  setSse(@Res({ passthrough: true }) res: unknown): Observable<MessageEvent> {
    this.httpAdapter.setCookie(res, 'a', '1');
    return of({ data: 'ok' });
  }

  @Get('clear')
  clear(@Res({ passthrough: true }) res: unknown) {
    this.httpAdapter.clearCookie(res, 'a');
    this.httpAdapter.clearCookie(res, 'b', { path: '/app' });
    return { ok: true };
  }

  @Get('set-option')
  setOption(@Res({ passthrough: true }) res: any, @Query('case') name: string) {
    const [n, v, options] = OPTION_CASES[name]!;
    // The Express-style `res.cookie()` of the raw response; Nest's `setCookie()` validates on its own.
    res.cookie(n, v, options);
    return { ok: true };
  }

  @Get('set-custom')
  setCustom(
    @Res({ passthrough: true }) res: unknown,
    @Query('name') name: string,
    @Query('value') value: string,
    @Query('path') path?: string,
    @Query('domain') domain?: string,
  ) {
    const options: CookieSerializeOptions = {};
    if (path !== undefined) {
      options.path = path;
    }
    if (domain !== undefined) {
      options.domain = domain;
    }
    this.httpAdapter.setCookie(res, name, value, options);
    return { ok: true };
  }
}

const OPTION_CASES: Record<string, [string, string, CookieSerializeOptions]> = {
  path: ['a', 'v', { path: '/; Domain=evil.example' }],
  domain: ['a', 'v', { domain: 'a;b' }],
  name: ['a;b', 'v', {}],
  sameSite: ['a', 'v', { sameSite: 'bogus' as never }],
  priority: ['a', 'v', { priority: 'bogus' as never }],
  expires: ['a', 'v', { expires: new Date('x') }],
  maxAge: ['a', 'v', { maxAge: Infinity }],
  maxAgeString: ['a', 'v', { maxAge: '5000' as never }],
  maxAgeNull: ['a', 'v', { maxAge: null as never }],
  sameSiteUpper: ['a', 'v', { sameSite: 'LAX' as never }],
  priorityUpper: ['a', 'v', { priority: 'HIGH' as never }],
};

const MIDDLEWARE_COOKIE_HEADER = 'x-middleware-cookie';

/** Sets a cookie with `setCookie()` on the raw response a Nest middleware receives. */
@Injectable()
class SessionCookieMiddleware implements NestMiddleware {
  constructor(private readonly adapterHost: HttpAdapterHost) {}

  use(req: any, res: any, next: () => void) {
    if (req.headers[MIDDLEWARE_COOKIE_HEADER]) {
      this.adapterHost.httpAdapter.setCookie(res, 'session', 'abc');
    }
    next();
  }
}

@Module({ controllers: [AppController] })
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(SessionCookieMiddleware).forRoutes(AppController);
  }
}

const SIMULATE_PARSER_HEADER = 'x-simulate-cookie-parser';
const RAW_COOKIE_HEADER = 'x-raw-cookie';

/** The `s:<value>.<hmac>` format of cookie-signature (cookie-parser / express-session). */
const signature = (secret: string, value: string) =>
  `${value}.${createHmac('sha256', secret).update(value).digest('base64').replace(/=+$/, '')}`;

/** Emulates cookie-parser: `req.cookies` and, with a secret, `req.signedCookies` (`false` when invalid). */
function emulateCookieParser(req: any, secret: string) {
  if (!req.headers[SIMULATE_PARSER_HEADER]) {
    return;
  }
  req.cookies = { theme: 'from-middleware' };
  const raw = /(?:^|;\s*)uid=([^;]*)/.exec(req.headers.cookie ?? '')?.[1];
  req.signedCookies = {};
  if (raw !== undefined) {
    const value = decodeURIComponent(raw);
    req.signedCookies.uid =
      value.startsWith('s:') && value.slice(2) === signature(secret, value.slice(2).split('.')[0]!)
        ? value.slice(2).split('.')[0]
        : false;
  }
}

function createApp(options: NestApplicationOptions, parserSecret = 'parser-secret') {
  return bootstrap(AppModule, {
    app: options,
    configure: (app) => {
      app.use((req: any, _res: any, next: () => void) => {
        emulateCookieParser(req, parserSecret);
        next();
      });
      // A session-style middleware that writes its cookie on the raw response.
      app.use((req: any, res: any, next: () => void) => {
        if (req.headers[RAW_COOKIE_HEADER]) {
          res.setHeader('Set-Cookie', 'session=abc');
        }
        next();
      });
    },
  });
}

function signedWith(secret: string, value: string) {
  return encodeURIComponent(`s:${signature(secret, value)}`);
}

const cookieHeader = (cookie: string, extra: Record<string, string> = {}) => ({
  headers: { cookie, ...extra },
});

describe('Cookies (express)', () => {
  describe('with a cookie secret', () => {
    let t: TestApp;

    beforeAll(async () => {
      t = await createApp({ cookies: { secret: ['new-secret', 'old-secret'] } });
    });

    afterAll(() => t.close());

    describe('@Cookies()', () => {
      it('should read all cookies', async () => {
        const res = await t.json(
          '/cookies',
          cookieHeader('theme=dark; lang=en%20US; theme=ignored'),
        );
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ theme: 'dark', lang: 'en US' });
      });

      it('should read an empty set of cookies', async () => {
        const res = await t.json('/cookies');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({});
      });

      it('should read a single cookie', async () => {
        const dark = await t.json('/cookies/theme', cookieHeader('lang=en; theme=dark'));
        expect([dark.status, dark.body]).toEqual([200, { theme: 'dark' }]);
        const none = await t.json('/cookies/theme');
        expect([none.status, none.body]).toEqual([200, { theme: null }]);
      });

      it('should apply pipes', async () => {
        const ok = await t.json('/cookies/count', cookieHeader('count=41'));
        expect([ok.status, ok.body]).toEqual([200, { count: 41 }]);
        expect((await t.json('/cookies/count', cookieHeader('count=abc'))).status).toBe(400);
      });

      it('should not expose prototype members', async () => {
        const res = await t.fetch('/cookies', cookieHeader('__proto__=x; constructor=y'));
        expect(res.status).toBe(200);
        // Stored as plain entries, not as prototype mutations.
        expect(await res.text()).toBe('{"__proto__":"x","constructor":"y"}');
      });

      it('should use req.cookies when a cookie middleware populated it', async () => {
        const res = await t.json(
          '/cookies/theme',
          cookieHeader('theme=from-header', { [SIMULATE_PARSER_HEADER]: '1' }),
        );
        expect([res.status, res.body]).toEqual([200, { theme: 'from-middleware' }]);
      });
    });

    describe('@SignedCookies()', () => {
      const uid = async (cookie: string, extra?: Record<string, string>) => {
        const res = await t.json('/signed/uid', cookieHeader(cookie, extra));
        return [res.status, res.body];
      };

      it('should read a cookie signed with the current secret', async () => {
        expect(await uid(`uid=${signedWith('new-secret', '42')}`)).toEqual([200, { uid: '42' }]);
      });

      it('should read a cookie signed with a rotated-out secret', async () => {
        expect(await uid(`uid=${signedWith('old-secret', '42')}`)).toEqual([200, { uid: '42' }]);
      });

      it('should resolve a tampered cookie to undefined', async () => {
        const tampered = signedWith('new-secret', '42').replace('42', '43');
        expect(await uid(`uid=${tampered}`)).toEqual([200, { uid: null }]);
      });

      it('should resolve a cookie signed with an unknown secret to undefined', async () => {
        expect(await uid(`uid=${signedWith('unknown', '42')}`)).toEqual([200, { uid: null }]);
      });

      it('should never return an unsigned value', async () => {
        expect(await uid('uid=42')).toEqual([200, { uid: null }]);
      });

      it('should read all valid signed cookies only', async () => {
        const res = await t.json(
          '/signed',
          cookieHeader(
            [
              `uid=${signedWith('new-secret', '42')}`,
              `legacy=${signedWith('old-secret', 'yes')}`,
              `forged=${signedWith('unknown', 'no')}`,
              'plain=value',
            ].join('; '),
          ),
        );
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ uid: '42', legacy: 'yes' });
      });

      it('should verify the Cookie header even when a middleware populated req.cookies', async () => {
        expect(
          await uid(`uid=${signedWith('new-secret', '42')}`, { [SIMULATE_PARSER_HEADER]: '1' }),
        ).toEqual([200, { uid: '42' }]);
      });
    });

    describe('setCookie() / clearCookie()', () => {
      it('should set several cookies in one response', async () => {
        const res = await t.fetch('/set');
        expect(res.status).toBe(200);
        const cookies = res.headers.getSetCookie();

        expect(cookies).toHaveLength(3);
        expect(cookies[0]).toBe('a=1; Path=/');
        expect(cookies[1]).toBe(
          'b=two%20words%3B%20x%3Dy; Path=/; Max-Age=60; HttpOnly; SameSite=Lax',
        );
        expect(cookies[2]).toMatch(/^uid=s%3A42\.[^;]+; Path=\/$/);
      });

      it('should keep a cookie when a middleware set it on the raw response', async () => {
        const res = await t.fetch('/set', { headers: { [RAW_COOKIE_HEADER]: '1' } });
        expect(res.status).toBe(200);
        const cookies = res.headers.getSetCookie();

        expect(cookies).toHaveLength(4);
        expect(cookies[0]).toBe('session=abc');
        expect(cookies[1]).toBe('a=1; Path=/');
      });

      it('should keep a raw cookie when an SSE handler sets a cookie', async () => {
        const res = await t.fetch('/set-sse', { headers: { [RAW_COOKIE_HEADER]: '1' } });
        expect(res.status).toBe(200);

        expect(res.headers.getSetCookie()).toEqual(['session=abc', 'a=1; Path=/']);
        await res.body?.cancel();
      });

      it('should keep a cookie that a Nest middleware set with setCookie()', async () => {
        const res = await t.fetch('/set', { headers: { [MIDDLEWARE_COOKIE_HEADER]: '1' } });
        expect(res.status).toBe(200);
        const cookies = res.headers.getSetCookie();

        expect(cookies).toHaveLength(4);
        expect(cookies[0]).toBe('session=abc; Path=/');
        expect(cookies[1]).toBe('a=1; Path=/');
      });

      it('should round-trip the cookies it sets', async () => {
        const res = await t.fetch('/set');
        expect(res.status).toBe(200);
        const header = res.headers
          .getSetCookie()
          .map((cookie) => cookie.split(';')[0])
          .join('; ');

        const all = await t.json('/cookies', cookieHeader(header));
        expect(all.status).toBe(200);
        expect(all.body.a).toBe('1');
        expect(all.body.b).toBe('two words; x=y');

        const signed = await t.json('/signed/uid', cookieHeader(header));
        expect([signed.status, signed.body]).toEqual([200, { uid: '42' }]);
      });

      it('should sign cookies in the format cookie-parser verifies', async () => {
        const res = await t.fetch('/set');
        expect(res.status).toBe(200);
        const uid = res.headers.getSetCookie()[2]!.split(';')[0]!.slice('uid='.length);
        const value = decodeURIComponent(uid);
        expect(value.slice(2)).toBe(signature('new-secret', '42'));
      });

      it('should clear cookies', async () => {
        const res = await t.fetch('/clear');
        expect(res.status).toBe(200);
        expect(res.headers.getSetCookie()).toEqual([
          'a=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
          'b=; Path=/app; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
        ]);
      });

      it.each([
        ['a name with CR/LF', { name: 'a\r\nX-Injected: 1', value: 'v' }],
        ['a name with ";"', { name: 'a;b', value: 'v' }],
        ['a path with ";"', { name: 'a', value: 'v', path: '/; Domain=evil' }],
        ['a path with CR/LF', { name: 'a', value: 'v', path: '/\r\nX: 1' }],
        ['an invalid domain', { name: 'a', value: 'v', domain: 'x.com; Secure' }],
      ])('should reject %s', async (_label, query) => {
        const res = await t.fetch('/set-custom?' + new URLSearchParams(query));
        expect(res.status).toBe(500);
        expect(res.headers.getSetCookie()).toEqual([]);
        expect(res.headers.get('x-injected')).toBeNull();
      });

      it.each(['path', 'domain', 'name', 'sameSite', 'priority', 'expires', 'maxAge'])(
        'should reject an invalid %s option',
        async (key) => {
          const res = await t.fetch('/set-option?case=' + key);
          expect(res.status).toBe(500);
          expect(res.headers.getSetCookie()).toEqual([]);
        },
      );

      it('should coerce a string maxAge as Express does', async () => {
        const res = await t.fetch('/set-option?case=maxAgeString');
        expect(res.status).toBe(200);
        const [cookie] = res.headers.getSetCookie();
        expect(cookie).toContain('Max-Age=5');
        const expires = /Expires=([^;]+)/.exec(cookie!)?.[1];
        expect(Number.isNaN(new Date(expires!).getTime())).toBe(false);
      });

      it('should set neither Max-Age nor Expires for maxAge null', async () => {
        const res = await t.fetch('/set-option?case=maxAgeNull');
        expect(res.status).toBe(200);
        expect(res.headers.getSetCookie()).toEqual(['a=v; Path=/']);
      });

      it('should normalize the casing of sameSite and priority like cookie@0.7.2', async () => {
        const a = await t.fetch('/set-option?case=sameSiteUpper');
        expect(a.headers.getSetCookie()).toEqual(['a=v; Path=/; SameSite=Lax']);
        const b = await t.fetch('/set-option?case=priorityUpper');
        expect(b.headers.getSetCookie()).toEqual(['a=v; Path=/; Priority=High']);
      });

      it('should percent-encode CR/LF and ";" in values', async () => {
        const res = await t.fetch(
          '/set-custom?' +
            new URLSearchParams({ name: 'a', value: 'v\r\nX-Injected: 1; Domain=evil' }),
        );
        expect(res.status).toBe(200);
        expect(res.headers.getSetCookie()).toEqual([
          'a=v%0D%0AX-Injected%3A%201%3B%20Domain%3Devil; Path=/',
        ]);
        expect(res.headers.get('x-injected')).toBeNull();
      });
    });
  });

  describe('without a cookie secret', () => {
    let t: TestApp;

    beforeAll(async () => {
      t = await createApp({}, 'parser-secret');
    });

    afterAll(() => t.close());

    it('should still read plain cookies', async () => {
      const res = await t.json('/cookies/theme', cookieHeader('theme=dark'));
      expect([res.status, res.body]).toEqual([200, { theme: 'dark' }]);
    });

    it('should fail loudly when reading signed cookies', async () => {
      const res = await t.fetch(
        '/signed/uid',
        cookieHeader(`uid=${signedWith('parser-secret', '42')}`),
      );
      expect(res.status).toBe(500);
    });

    it('should fail loudly when setting a signed cookie', async () => {
      const res = await t.fetch('/set');
      expect(res.status).toBe(500);
      expect(res.headers.getSetCookie().filter((cookie) => cookie.startsWith('uid='))).toEqual([]);
    });

    it('should fall back to req.signedCookies from a cookie middleware', async () => {
      const ok = await t.json(
        '/signed/uid',
        cookieHeader(`uid=${signedWith('parser-secret', '42')}`, { [SIMULATE_PARSER_HEADER]: '1' }),
      );
      expect([ok.status, ok.body]).toEqual([200, { uid: '42' }]);
      const bad = await t.json(
        '/signed/uid',
        cookieHeader(`uid=${signedWith('other-secret', '42')}`, { [SIMULATE_PARSER_HEADER]: '1' }),
      );
      expect([bad.status, bad.body]).toEqual([200, { uid: null }]);
    });
  });
});
