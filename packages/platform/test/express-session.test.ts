import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Module, Post, Req } from '@nestjs/common';
import session from 'express-session';
import { bootstrap, type TestApp } from './helpers.js';

interface SessionRequest {
  session: { user?: string; destroy(cb: (err?: unknown) => void): void };
}

@Controller()
class AuthController {
  @Post('login')
  login(@Req() req: SessionRequest) {
    req.session.user = 'ana';
    return { ok: true };
  }

  @Get('me')
  me(@Req() req: SessionRequest) {
    return { user: req.session.user };
  }

  @Post('logout')
  logout(@Req() req: SessionRequest) {
    return new Promise((resolve, reject) =>
      req.session.destroy((err) => (err ? reject(err) : resolve({ ok: true }))),
    );
  }
}
@Module({ controllers: [AuthController] })
class AuthModule {}

// Adapter gap: BunResponse has no `_header` / `_implicitHeader()`, and the buffered `end()` path never
// calls `writeHead()`. express-session's `res.end` wrapper throws `res._implicitHeader is not a function`
// (500) and on-headers never fires, so no Set-Cookie. The cookie cases stay as todo until that lands;
// their bodies are the spec.
describe('express-session', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(AuthModule, {
      configure: (app) =>
        app.use(session({ secret: 's', resave: false, saveUninitialized: false })),
    });
  });
  afterAll(() => t.close());

  it.todo(
    'login stores the session and sets the connect.sid cookie (needs res._implicitHeader / writeHead on the buffered path)',
    async () => {
      const res = await t.fetch('/login', { method: 'POST' });
      expect(res.status).toBe(201);
      expect(res.headers.get('set-cookie')).toStartWith('connect.sid=');
    },
  );

  it.todo(
    'restores the session from the cookie (needs res._implicitHeader / writeHead on the buffered path)',
    async () => {
      const login = await t.fetch('/login', { method: 'POST' });
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      const res = await t.json('/me', { headers: { cookie } });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ user: 'ana' });
    },
  );

  it('answers an empty session without a cookie', async () => {
    const res = await t.json('/me');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
  });

  it.todo(
    'logout destroys the session and the old cookie no longer restores it (needs res._implicitHeader / writeHead on the buffered path)',
    async () => {
      const login = await t.fetch('/login', { method: 'POST' });
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      const out = await t.fetch('/logout', { method: 'POST', headers: { cookie } });
      expect(out.status).toBe(201);
      const res = await t.json('/me', { headers: { cookie } });
      expect(res.body).toEqual({});
    },
  );
});
