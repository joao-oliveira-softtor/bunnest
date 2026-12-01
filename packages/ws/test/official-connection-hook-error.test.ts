// Port of integration/websockets/e2e/connection-hook-error.spec.ts (NestJS v12.6.3): the `ws`
// case of each `describe.each` row. The socket.io case belongs to packages/socket.io.
import { afterEach, describe, expect, it } from 'bun:test';
import { Module, type Type } from '@nestjs/common';
import { WebSocketGateway } from '@nestjs/websockets';
import { coreWebsockets, nextMessage, startWsApp, type WsTestApp } from './helpers.js';

const { WsException } = coreWebsockets;

@WebSocketGateway()
class SyncRejectingGateway {
  handleConnection() {
    throw new WsException('Unauthorized');
  }
}

@WebSocketGateway()
class AsyncRejectingGateway {
  async handleConnection() {
    await Promise.resolve();
    throw new WsException('Unauthorized');
  }
}

describe('WebSocketGateway - connection hook errors (BunWsAdapter)', () => {
  let t: WsTestApp | undefined;
  const clients: WebSocket[] = [];

  afterEach(async () => {
    clients.splice(0).forEach((client) => client.close());
    await t?.close();
    t = undefined;
  });

  const expectedException = {
    status: 'error',
    message: 'Unauthorized',
    cause: { pattern: 'handleConnection' },
  };

  describe.each<[string, Type<unknown>]>([
    ['throws', SyncRejectingGateway],
    ['rejects', AsyncRejectingGateway],
  ])('when the hook %s', (_, gateway) => {
    it('should send the exception to a ws client', async () => {
      @Module({ providers: [gateway] })
      class AppModule {}
      t = await startWsApp(AppModule);
      const client = new WebSocket(t.wsUrl());
      clients.push(client);
      const message = await nextMessage(client);

      expect(message).toEqual({ event: 'exception', data: expectedException });
    });
  });
});
