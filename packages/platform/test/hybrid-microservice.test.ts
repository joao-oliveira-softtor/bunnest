import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Module } from '@nestjs/common';
import {
  ClientProxy,
  ClientProxyFactory,
  MessagePattern,
  Payload,
  Transport,
} from '@nestjs/microservices';
import type { AddressInfo, Server } from 'node:net';
import { firstValueFrom } from 'rxjs';
import { bootstrap, type TestApp } from './helpers.js';

const HOST = '127.0.0.1';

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

/** Binds the TCP microservice to port 0 and reads the port the OS picked. */
async function startHybrid(): Promise<{ t: TestApp; port: number }> {
  let port = 0;
  const t = await bootstrap(HybridModule, {
    configure: async (app) => {
      const micro = app.connectMicroservice({
        transport: Transport.TCP,
        options: { host: HOST, port: 0 },
      });
      await app.startAllMicroservices();
      port = (micro.unwrap<Server>().address() as AddressInfo).port;
    },
  });
  return { t, port };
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
