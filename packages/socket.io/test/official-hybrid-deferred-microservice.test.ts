// Ported from the NestJS v12.6.3 integration suite (websockets, hybrid-deferred-microservice e2e spec, MIT).
// Not the official value: `servers[0].httpServer === app.getHttpServer()` does not exist here (the
// Bun engine is attached with `bind`, so the socket.io server has no `httpServer`); a socket.io
// client connecting to the app's URL after `listen(0)` stands in for it.
import { Inject, Injectable } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { type CustomTransportStrategy, Server } from '@nestjs/microservices';
import { type OnGatewayInit, WebSocketGateway } from '@nestjs/websockets';
import { BunAdapter, type NestBunApplication } from '@softtor/bunnest-platform';
import { Module } from '@nestjs/common';
import { afterEach, describe, expect, it } from 'bun:test';
import { type Server as IoServer } from 'socket.io';
import { BunIoAdapter } from '../src/index.js';
import { connect } from './helpers.js';

class NoopTransport extends Server implements CustomTransportStrategy {
  listen(callback: () => void) {
    callback();
  }
  close() {}
  on() {}
  unwrap<T>(): T {
    return null as T;
  }
}

@Injectable()
class Tracker {
  servers: IoServer[] = [];
}

@WebSocketGateway()
class AppGateway implements OnGatewayInit {
  constructor(@Inject(Tracker) private readonly tracker: Tracker) {}

  afterInit(server: IoServer) {
    this.tracker.servers.push(server);
  }
}

@Module({ providers: [Tracker, AppGateway] })
class TestModule {}

describe('Hybrid application with a deferred microservice', () => {
  let app: NestBunApplication;

  afterEach(async () => {
    await app.close();
  });

  it.each([false, true])(
    'should bind the gateways once, to the HTTP server (inheritAppConfig: %s)',
    async (inheritAppConfig) => {
      app = await NestFactory.create<NestBunApplication>(TestModule, new BunAdapter(), {
        logger: false,
      });
      app.useWebSocketAdapter(new BunIoAdapter(app.getHttpServer()));
      app.connectMicroservice(
        { strategy: new NoopTransport() },
        { deferInitialization: true, inheritAppConfig },
      );

      await app.startAllMicroservices();
      await app.init();

      const { servers } = app.get(Tracker);
      expect(servers).toHaveLength(1);

      await app.listen(0);
      (await connect(await app.getUrl(), { transports: ['websocket'] })).close();
    },
  );
});
