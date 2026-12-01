import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller, Get, Module, Post, Req, Res } from '@nestjs/common';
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

describe('express-session', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(AuthModule, {
      configure: (app) =>
        app.use(session({ secret: 's', resave: false, saveUninitialized: false })),
    });
  });
  afterAll(() => t.close());

  it('login stores the session and sets the connect.sid cookie', async () => {
    const res = await t.fetch('/login', { method: 'POST' });
    expect(res.status).toBe(201);
    expect(res.headers.get('set-cookie')).toStartWith('connect.sid=');
  });

  it('restores the session from the cookie', async () => {
    const login = await t.fetch('/login', { method: 'POST' });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const res = await t.json('/me', { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user: 'ana' });
  });

  it('answers an empty session without a cookie', async () => {
    const res = await t.json('/me');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
  });

  it('logout destroys the session and the old cookie no longer restores it', async () => {
    const login = await t.fetch('/login', { method: 'POST' });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const out = await t.fetch('/logout', { method: 'POST', headers: { cookie } });
    expect(out.status).toBe(201);
    const res = await t.json('/me', { headers: { cookie } });
    expect(res.body).toEqual({});
  });
});

describe('express-session with files', () => {
  const content = 'file body '.repeat(50);
  let t: TestApp;
  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bunnest-session-files-'));
    await writeFile(join(dir, 'a.txt'), content);
    @Controller()
    class FileController {
      @Get('send')
      send(@Res() res: { sendFile(p: string): void }) {
        res.sendFile(join(dir, 'a.txt'));
      }
    }
    @Module({ controllers: [FileController] })
    class FileModule {}
    t = await bootstrap(FileModule, {
      configure: (app) => {
        app.use(session({ secret: 's', resave: false, saveUninitialized: true }));
        app.useStaticAssets(dir, { prefix: '/public' });
      },
    });
  });
  afterAll(() => t.close());

  for (const path of ['/send', '/public/a.txt']) {
    it(`${path} sends the file body and sets the session cookie`, async () => {
      const res = await t.fetch(path);
      expect(res.status).toBe(200);
      expect(res.headers.get('set-cookie')).toStartWith('connect.sid=');
      expect(await res.text()).toBe(content);
    });
  }
});
