// Ported from the NestJS v12.6.3 integration suite (websockets, scoped-connection-hook-error e2e spec, MIT).
// Only case 1 and the socket.io row of case 6; the `ws` cases belong to @softtor/bunnest-ws.
import { Inject, Injectable, Scope } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { WebSocketGateway } from '@nestjs/websockets';
import { afterEach, describe, expect, it } from 'bun:test';
import { io, type Socket } from 'socket.io-client';
import { coreWebsockets, startApp, type IoTestApp } from './helpers.js';

const { WsException } = coreWebsockets;

@Injectable({ scope: Scope.REQUEST })
class ConnectionState {
  constructor(@Inject(REQUEST) readonly client: object) {}
}

@WebSocketGateway()
class RejectingGateway {
  constructor(@Inject(ConnectionState) readonly state: ConnectionState) {}

  handleConnection() {
    throw new WsException('Unauthorized');
  }
}

@WebSocketGateway()
class UnserializableErrorGateway {
  handleConnection() {
    // the default filter cannot send this body
    throw new WsException({ id: 10n });
  }
}

describe('WebSocketGateway request scope - connection hook errors', () => {
  let t: IoTestApp | undefined;
  const sockets: Socket[] = [];

  afterEach(async () => {
    sockets.splice(0).forEach((socket) => socket.disconnect());
    await t?.close();
  });

  it('should send the exception to a socket.io client', async () => {
    t = await startApp({ providers: [ConnectionState, RejectingGateway] });
    const socket = io(t.url, {
      autoConnect: false,
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
    sockets.push(socket);
    const exception = new Promise((resolve) => socket.once('exception', resolve));
    socket.connect();

    expect(await exception).toEqual({
      status: 'error',
      message: 'Unauthorized',
      cause: { pattern: 'handleConnection' },
    });
  });

  it.each([['socket.io']])(
    'should keep serving when the filter of a %s connection hook throws',
    async () => {
      t = await startApp({ providers: [UnserializableErrorGateway] });
      const url = t.url;
      const connectAndClose = async () => {
        const socket = io(url, {
          transports: ['websocket'],
          forceNew: true,
          reconnection: false,
        });
        sockets.push(socket);
        await new Promise((resolve) => socket.once('connect', () => resolve(null)));
      };

      await connectAndClose();
      // the filter's error used to be thrown on a later tick
      await new Promise((resolve) => setTimeout(resolve, 50));
      await connectAndClose();
    },
  );
});
