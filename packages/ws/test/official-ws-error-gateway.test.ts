// Port of integration/websockets/e2e/ws-error-gateway.spec.ts (NestJS v12.6.3). The gateway
// leaves its own port (8085) for the HTTP port.
import { afterEach, describe, expect, it } from 'bun:test';
import { Module } from '@nestjs/common';
import { SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { throwError } from 'rxjs';
import { connect, coreWebsockets, nextMessage, startWsApp, type WsTestApp } from './helpers.js';

const { WsException } = coreWebsockets;

@WebSocketGateway()
class WsErrorGateway {
  @SubscribeMessage('push')
  onPush() {
    return throwError(() => new WsException('test'));
  }

  @SubscribeMessage('push-error')
  onPushError() {
    // Shaped like an HTTP client error, whose config holds the request headers
    const error = Object.assign(new Error('Request failed'), {
      config: { headers: { Authorization: 'Bearer secret' } },
    });
    throw new WsException(error);
  }
}

@Module({ providers: [WsErrorGateway] })
class AppModule {}

describe('WebSocketGateway (BunWsAdapter) - Error Handling', () => {
  let t: WsTestApp | undefined;

  afterEach(async () => {
    await t?.close();
    t = undefined;
  });

  it('should send WsException error to client via native WebSocket', async () => {
    t = await startWsApp(AppModule);
    const ws = await connect(t.wsUrl());

    const reply = nextMessage(ws);
    ws.send(JSON.stringify({ event: 'push', data: { test: 'test' } }));

    expect(await reply).toEqual({
      event: 'exception',
      data: {
        status: 'error',
        message: 'test',
        cause: { pattern: 'push', data: { test: 'test' } },
      },
    });
    ws.close();
  });

  it('should send the unknown error payload for a WsException holding an error', async () => {
    t = await startWsApp(AppModule);
    const ws = await connect(t.wsUrl());

    const reply = nextMessage(ws);
    ws.send(JSON.stringify({ event: 'push-error', data: {} }));

    expect(await reply).toEqual({
      event: 'exception',
      data: {
        status: 'error',
        message: 'Internal server error',
        cause: { pattern: 'push-error', data: {} },
      },
    });
    ws.close();
  });
});
