// Ported from the NestJS v12.6.3 integration suite (websockets, error-gateway e2e spec, MIT).
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { throwError } from 'rxjs';
import { io } from 'socket.io-client';
import { coreWebsockets, startApp, type IoTestApp } from './helpers.js';

const { WsException } = coreWebsockets;

@WebSocketGateway()
class ErrorGateway {
  @SubscribeMessage('push')
  onPush() {
    return throwError(() => new WsException('test'));
  }
}

describe('ErrorGateway', () => {
  let t: IoTestApp;

  beforeEach(async () => {
    t = await startApp({ providers: [ErrorGateway] });
  });

  it(`should handle error`, async () => {
    const ws = io(t.url);
    const pattern = 'push';
    const data = { test: 'test' };

    ws.emit(pattern, data);

    await new Promise<void>((resolve) =>
      ws.on('exception', (error) => {
        expect(error).toEqual({
          status: 'error',
          message: 'test',
          cause: {
            pattern,
            data,
          },
        });
        resolve();
      }),
    );
    ws.close();
  });

  afterEach(() => t.close());
});
