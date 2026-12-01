/* oxlint-disable unicorn/prefer-add-event-listener -- the official spec assigns onmessage/onerror */
// Ported from the NestJS v12.6.3 integration suite (websockets, gateway e2e spec, MIT).
// Not applicable: "should handle message (2nd port)", the adapter serves gateways on the HTTP port.
import { afterEach, describe, expect, it, mock } from 'bun:test';
import {
  Controller,
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type MessageEvent,
  type OnApplicationShutdown,
  Sse,
  UseFilters,
  UseInterceptors,
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
} from '@nestjs/common';
import { MessageBody, SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { EventSource } from 'eventsource';
import { interval, map, type Observable, throwError } from 'rxjs';
import { io } from 'socket.io-client';
import { coreWebsockets, startApp, type IoTestApp } from './helpers.js';

const { WsException } = coreWebsockets;

@Injectable()
class RequestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const client = context.switchToWs().getClient();
    const pattern = context.switchToWs().getPattern();
    client.pattern = pattern;
    return next.handle();
  }
}

@Catch(WsException)
class RequestFilter implements ExceptionFilter {
  catch(exception: InstanceType<typeof WsException>, host: ArgumentsHost) {
    const wsCtx = host.switchToWs();
    const pattern = wsCtx.getPattern();
    const client = wsCtx.getClient();
    client.emit('exception', { pattern, message: exception.message });
  }
}

@WebSocketGateway()
class ApplicationGateway {
  @SubscribeMessage('push')
  onPush(@MessageBody() data: any) {
    return {
      event: 'pop',
      data,
    };
  }

  @UseInterceptors(RequestInterceptor)
  @SubscribeMessage('getClient')
  getPathCalled(client: any, data: any) {
    return {
      event: 'popClient',
      data: { ...data, path: client.pattern },
    };
  }

  @UseFilters(RequestFilter)
  @SubscribeMessage('getClientWithError')
  getPathCalledWithError() {
    return throwError(() => new WsException('This is an error'));
  }
}

@WebSocketGateway({ namespace: 'test' })
class NamespaceGateway {
  @SubscribeMessage('push')
  onPush(client: any, data: any) {
    return {
      event: 'pop',
      data,
    };
  }
}

@WebSocketGateway()
class ServerGateway implements OnApplicationShutdown {
  @SubscribeMessage('push')
  onPush(client: any, data: any) {
    return {
      event: 'pop',
      data,
    };
  }

  @UseInterceptors(RequestInterceptor)
  @SubscribeMessage('getClient')
  getPathCalled(client: any, data: any) {
    return {
      event: 'popClient',
      data: { ...data, path: client.pattern },
    };
  }

  onApplicationShutdown = mock();
}

// The long-lived connection of the official `sse` controller.
@Controller()
class LongConnectionController {
  @Sse('sse')
  sse(): Observable<MessageEvent> {
    return interval(1000).pipe(map(() => ({ data: { hello: 'world' } }) as MessageEvent));
  }
}

describe('WebSocketGateway', () => {
  let ws: ReturnType<typeof io>, t: IoTestApp;

  it(`should handle message (http)`, async () => {
    t = await startApp({ providers: [ServerGateway] });

    ws = io(t.url);
    ws.emit('push', {
      test: 'test',
    });
    await new Promise<void>((resolve) =>
      ws.on('pop', (data) => {
        expect(data.test).toEqual('test');
        resolve();
      }),
    );
  });

  it(`should handle message (2 gateways)`, async () => {
    t = await startApp({ providers: [ApplicationGateway, NamespaceGateway] });

    ws = io(t.url);
    io(`${t.url}/test`).emit('push', {});
    ws.emit('push', {
      test: 'test',
    });
    await new Promise<void>((resolve) =>
      ws.on('pop', (data) => {
        expect(data.test).toEqual('test');
        resolve();
      }),
    );
  });

  it(`should be able to get the pattern in an interceptor`, async () => {
    t = await startApp({ providers: [ApplicationGateway] });

    ws = io(t.url);
    ws.emit('getClient', {
      test: 'test',
    });
    await new Promise<void>((resolve) =>
      ws.on('popClient', (data) => {
        expect(data.path).toEqual('getClient');
        resolve();
      }),
    );
  });

  it(`should be able to get the pattern in a filter (when the error comes from a known handler)`, async () => {
    t = await startApp({ providers: [ApplicationGateway] });

    ws = io(t.url);
    ws.emit('getClientWithError', {
      test: 'test',
    });
    await new Promise<void>((resolve) =>
      ws.on('exception', (data) => {
        expect(data.pattern).toEqual('getClientWithError');
        resolve();
      }),
    );
  });

  describe('shared server for WS and Long-Running connections', () => {
    it(
      'should block application shutdown',
      () =>
        new Promise<void>((done) => {
          let eventSource: EventSource;

          void (async () => {
            setTimeout(() => {
              const instance = t.app.get(ServerGateway);
              expect(instance.onApplicationShutdown).not.toHaveBeenCalled();
              eventSource.close();
              done();
            }, 25000);

            // Node's server.close() waits for the SSE stream without a limit; BunAdapter drains for
            // `serve.shutdownTimeout` (10 s by default) and then forces the close, so the 25 s of
            // this spec need a longer drain to observe the same blocking.
            t = await startApp(
              { providers: [ServerGateway], controllers: [LongConnectionController] },
              {},
              { serve: { shutdownTimeout: 60_000 } },
            );

            ws = io(t.url);
            eventSource = new EventSource(`${t.url}/sse`);

            await new Promise<void>((resolve, reject) => {
              ws.on('connect', resolve);
              ws.on('error', reject);
            });

            await new Promise((resolve, reject) => {
              eventSource.onmessage = resolve;
              eventSource.onerror = reject;
            });

            await t.app.close();
          })();
        }),
      30000,
    );

    it('should shutdown application immediately when forceCloseConnections is true', async () => {
      t = await startApp(
        { providers: [ServerGateway], controllers: [LongConnectionController] },
        { forceCloseConnections: true },
      );

      ws = io(t.url);
      const eventSource = new EventSource(`${t.url}/sse`);

      await new Promise<void>((resolve, reject) => {
        ws.on('connect', resolve);
        ws.on('error', reject);
      });

      await new Promise((resolve, reject) => {
        eventSource.onmessage = resolve;
        eventSource.onerror = reject;
      });

      await t.app.close();

      const instance = t.app.get(ServerGateway);
      expect(instance.onApplicationShutdown).toHaveBeenCalled();
      eventSource.close();
    });
  });

  afterEach(async () => {
    ws.close();
    await t.close();
  });
});
