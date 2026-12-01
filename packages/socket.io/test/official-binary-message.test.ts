// Ported from the NestJS v12.6.3 integration suite (websockets, binary-message e2e spec, MIT).
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { MessageBody, SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { io, type Socket } from 'socket.io-client';
import { coreWebsockets, startApp, type IoTestApp } from './helpers.js';

const { WsException } = coreWebsockets;

@WebSocketGateway()
class UploadGateway {
  @SubscribeMessage('upload')
  onUpload(@MessageBody() parts: Buffer[]) {
    return parts.map((part) => part.toString());
  }

  @SubscribeMessage('refused')
  onRefused() {
    throw new WsException('Forbidden');
  }
}

describe('WebSocketGateway - binary messages', () => {
  let t: IoTestApp;
  let socket: Socket;

  beforeEach(async () => {
    t = await startApp({ providers: [UploadGateway] });
    socket = io(t.url, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
  });

  afterEach(async () => {
    socket.disconnect();
    await t.close();
  });

  it('should handle a message that sends the same Buffer twice', async () => {
    const part = Buffer.from('content');

    const reply = await socket.timeout(2000).emitWithAck('upload', [part, part]);

    expect(reply).toEqual(['content', 'content']);
    expect(socket.connected).toBe(true);
  });

  it('should leave binary data out of the cause of an error reply', async () => {
    const exception = new Promise((resolve) => socket.once('exception', resolve));

    socket.emit('refused', { file: Buffer.from('content') });

    expect(await exception).toEqual({
      status: 'error',
      message: 'Forbidden',
      cause: { pattern: 'refused' },
    });
  });
});
