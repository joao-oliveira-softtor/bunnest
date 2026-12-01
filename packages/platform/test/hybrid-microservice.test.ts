import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Module } from '@nestjs/common';
import {
  ClientProxy,
  ClientProxyFactory,
  MessagePattern,
  Payload,
  Transport,
} from '@nestjs/microservices';
import { firstValueFrom } from 'rxjs';
import type { NestBunApplication } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';

const HOST = '127.0.0.1';
const randomPort = () => 40000 + Math.floor(Math.random() * 20000);

@Controller()
class HybridController {
  @Get()
  root() {
    return { ok: true };
  }

  @MessagePattern('sum')
  sum(@Payload() data: [number, number]) {
    return data[0] + data[1];
  }
}

@Module({ controllers: [HybridController] })
class HybridModule {}

/** Retries once on a busy TCP port; closes the half-built app before retrying. */
async function startHybrid(): Promise<{ t: TestApp; port: number }> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const port = randomPort();
    const started: { app?: NestBunApplication } = {};
    try {
      const t = await bootstrap(HybridModule, {
        configure: async (app) => {
          started.app = app;
          app.connectMicroservice({ transport: Transport.TCP, options: { host: HOST, port } });
          await app.startAllMicroservices();
        },
      });
      return { t, port };
    } catch (err) {
      await started.app?.close();
      if (!String(err).includes('EADDRINUSE')) throw err;
      lastErr = err;
    }
  }
  throw lastErr;
}

describe('hybrid app: HTTP plus a TCP microservice', () => {
  let t: TestApp | undefined;
  let client: ClientProxy | undefined;

  beforeAll(async () => {
    const started = await startHybrid();
    t = started.t;
    client = ClientProxyFactory.create({
      transport: Transport.TCP,
      options: { host: HOST, port: started.port },
    });
  });
  afterAll(async () => {
    client?.close();
    await t?.close();
  });

  it('answers a TCP message pattern and an HTTP route from the same app', async () => {
    expect(await firstValueFrom(client!.send<number>('sum', [1, 2]))).toBe(3);

    const http = await t!.fetch('/');
    expect(http.status).toBe(200);
    expect(await http.json()).toEqual({ ok: true });
  });
});
