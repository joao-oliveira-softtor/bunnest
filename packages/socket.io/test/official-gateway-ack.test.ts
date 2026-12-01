// Ported from the NestJS v12.6.3 integration suite (websockets, gateway-ack e2e spec, MIT).
import { afterEach, describe, expect, it } from 'bun:test';
import { Ack, MessageBody, SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { io } from 'socket.io-client';
import { startApp, type IoTestApp } from './helpers.js';

@WebSocketGateway()
class AckGateway {
  @SubscribeMessage('push')
  onPush() {
    return 'pong';
  }

  @SubscribeMessage('manual-ack')
  async handleManualAck(@MessageBody() data: any, @Ack() ack: (response: any) => void) {
    await new Promise((resolve) => setTimeout(resolve, 20));

    if (data.shouldSucceed) {
      ack({ status: 'success', data });
    } else {
      ack({ status: 'error', message: 'Operation failed' });
    }
    return { status: 'ignored' };
  }
}

describe('WebSocketGateway (ack)', () => {
  let ws: any, t: IoTestApp;

  it(`should handle message with ack (http)`, async () => {
    t = await startApp({ providers: [AckGateway] });

    ws = io(t.url);
    await new Promise<void>((resolve) =>
      ws.emit('push', { test: 'test' }, (data: any) => {
        expect(data).toEqual('pong');
        resolve();
      }),
    );
  });

  it(`should handle message with ack & without data (http)`, async () => {
    t = await startApp({ providers: [AckGateway] });

    ws = io(t.url);
    await new Promise<void>((resolve) =>
      ws.emit('push', (data: any) => {
        expect(data).toEqual('pong');
        resolve();
      }),
    );
  });

  it('should handle manual ack for async operations when @Ack() is used (success case)', async () => {
    t = await startApp({ providers: [AckGateway] });

    ws = io(t.url);
    const payload = { shouldSucceed: true };

    await new Promise<void>((resolve) =>
      ws.emit('manual-ack', payload, (response: any) => {
        expect(response).toEqual({ status: 'success', data: payload });
        resolve();
      }),
    );
  });

  it('should handle manual ack for async operations when @Ack() is used (error case)', async () => {
    t = await startApp({ providers: [AckGateway] });

    ws = io(t.url);
    const payload = { shouldSucceed: false };

    await new Promise<void>((resolve) =>
      ws.emit('manual-ack', payload, (response: any) => {
        expect(response).toEqual({
          status: 'error',
          message: 'Operation failed',
        });
        resolve();
      }),
    );
  });

  afterEach(async () => {
    ws.close();
    await t.close();
  });
});
