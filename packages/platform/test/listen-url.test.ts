import { afterEach, describe, expect, it } from 'bun:test';
import { Controller, Get, Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { BunAdapter } from '../src/index.js';
import { selfSigned } from './helpers.js';

@Controller()
class AppController {
  @Get()
  getHello() {
    return 'Hello World!';
  }
}
@Module({ controllers: [AppController] })
class AppModule {}

const loopback = (port: number) => new RegExp(`^http://(\\[::1\\]|127\\.0\\.0\\.1):${port}$`);

describe('getUrl() and listen()', () => {
  const apps: INestApplication[] = [];
  const create = async (options: Parameters<typeof NestFactory.create>[2] = {}) => {
    const app = await NestFactory.create(AppModule, new BunAdapter(), {
      logger: false,
      ...options,
    });
    apps.push(app);
    return app;
  };
  /** A free port, taken from a throwaway listen(0). */
  const freePort = async () => {
    const probe = await create();
    await probe.listen(0);
    const { port } = probe.getHttpServer().address() as { port: number };
    await probe.close();
    return port;
  };
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close().catch(() => {})));
  });

  it('gets a loopback address', async () => {
    const port = await freePort();
    const app = await create();
    await app.listen(port);
    expect(await app.getUrl()).toMatch(loopback(port));
  });

  it('gets the IPv4 address', async () => {
    const port = await freePort();
    const app = await create();
    await app.listen(port, '127.0.0.1');
    expect(await app.getUrl()).toEqual(`http://127.0.0.1:${port}`);
  });

  it('returns 127.0.0.1 for 0.0.0.0', async () => {
    const port = await freePort();
    const app = await create();
    await app.listen(port, '0.0.0.0');
    expect(await app.getUrl()).toEqual(`http://127.0.0.1:${port}`);
  });

  it('returns a loopback address in a callback (default bind)', async () => {
    const port = await freePort();
    const app = await create();
    const url = await new Promise<string>((resolve, reject) => {
      void app.listen(port, () => app.getUrl().then(resolve, reject));
    });
    expect(url).toMatch(loopback(port));
  });

  it('throws when getUrl() is called before listen()', async () => {
    const app = await create();
    await expect(app.getUrl()).rejects.toEqual(
      'app.listen() needs to be called before calling app.getUrl()',
    );
  });

  it('returns an https url for "httpsOptions"', async () => {
    const port = await freePort();
    const app = await create({ httpsOptions: await selfSigned() });
    await app.listen(port, '127.0.0.1');
    expect(await app.getUrl()).toEqual(`https://127.0.0.1:${port}`);
  });

  it('resolves listen() with the http server', async () => {
    const app = await create();
    expect(await app.listen(0)).toEqual(app.getHttpServer());
  });

  it('rejects listen() if the port is not available', async () => {
    const first = await create();
    await first.listen(0);
    const { port } = first.getHttpServer().address() as { port: number };
    const second = await create();
    await expect(second.listen(port)).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });

  it('rejects listen() on an invalid host', async () => {
    const app = await create();
    const rejected = expect(app.listen(0, '1')).rejects;
    // Bun on macOS rejects with a plain "Failed to start server" error, without the errno code it gives on Linux
    if (process.platform === 'darwin') await rejected.toThrow();
    else await rejected.toMatchObject({ code: 'EADDRNOTAVAIL' });
  });

  it('rejects listen() if the port is out of range', async () => {
    const app = await create();
    await expect(app.listen(70000)).rejects.toMatchObject({ code: 'ERR_SOCKET_BAD_PORT' });
  });
});
