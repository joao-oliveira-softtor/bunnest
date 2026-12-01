import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller, Get, Module } from '@nestjs/common';
import { ServeStaticModule } from '@nestjs/serve-static';
import { bootstrap, type TestApp } from './helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'bunnest-serve-static-'));
writeFileSync(join(dir, 'index.html'), '<h1>spa</h1>');
writeFileSync(join(dir, 'app.js'), 'console.log("app");');

@Controller('api')
class ApiController {
  @Get('ping')
  ping() {
    return { pong: true };
  }
}
@Module({
  imports: [ServeStaticModule.forRoot({ rootPath: dir, exclude: ['/api/{*path}'] })],
  controllers: [ApiController],
})
class AppModule {}

describe('@nestjs/serve-static', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(AppModule);
  });
  afterAll(async () => {
    await t.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves index.html at /', async () => {
    const r = await t.fetch('/');
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('<h1>spa</h1>');
  });

  it('serves a static file', async () => {
    const r = await t.fetch('/app.js');
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('console.log("app");');
  });

  it('falls back to index.html for an unknown route (SPA)', async () => {
    const r = await t.fetch('/rota-spa');
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('<h1>spa</h1>');
  });

  it('keeps controller routes working', async () => {
    const r = await t.json('/api/ping');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ pong: true });
  });
});

describe('serveStatic setHeaders receiver', () => {
  it('calls a function-style setHeaders with the options object as this', async () => {
    const own = mkdtempSync(join(tmpdir(), 'bunnest-set-headers-'));
    writeFileSync(join(own, 'app.js'), 'x');
    const receivers: unknown[] = [];
    const options = {
      prefix: '/pub',
      setHeaders(this: unknown) {
        receivers.push(this);
      },
    };
    const t = await bootstrap(AppModule, { configure: (app) => app.useStaticAssets(own, options) });
    try {
      expect((await t.fetch('/pub/app.js')).status).toBe(200);
      expect(receivers).toHaveLength(1);
      expect(receivers[0]).toBe(options);
    } finally {
      await t.close();
      rmSync(own, { recursive: true, force: true });
    }
  });
});
