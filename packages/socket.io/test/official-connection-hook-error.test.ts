// Ported from the NestJS v12.6.3 integration suite (websockets, connection-hook-error e2e spec, MIT).
// Only the socket.io client case; the `ws` client case belongs to @softtor/bunnest-ws.
import { afterEach, describe, expect, it } from 'bun:test';
import { WebSocketGateway } from '@nestjs/websockets';
import { io, type Socket } from 'socket.io-client';
import { coreWebsockets, startApp, type IoTestApp } from './helpers.js';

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

describe('WebSocketGateway - connection hook errors', () => {
  let t: IoTestApp | undefined;
  const sockets: Socket[] = [];

  afterEach(async () => {
    sockets.splice(0).forEach((socket) => socket.disconnect());
    await t?.close();
  });

  const expectedException = {
    status: 'error',
    message: 'Unauthorized',
    cause: { pattern: 'handleConnection' },
  };

  describe.each([
    ['throws', SyncRejectingGateway],
    ['rejects', AsyncRejectingGateway],
  ])('when the hook %s', (_, gateway) => {
    it('should send the exception to a socket.io client', async () => {
      t = await startApp({ providers: [gateway] });
      const socket = io(t.url, {
        autoConnect: false,
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
      });
      sockets.push(socket);
      const exception = new Promise((resolve) => socket.once('exception', resolve));
      socket.connect();

      expect(await exception).toEqual(expectedException);
    });
  });
});
