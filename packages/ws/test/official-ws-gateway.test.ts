// Port of integration/websockets/e2e/ws-gateway.spec.ts (NestJS v12.6.3), `ws` client scenarios.
// Not applicable here: "should handle message (2nd port)" and "same path (but different
// ports)": gateways on their own port are refused (see "rejects a gateway on its own port").
import { afterEach, describe, expect, it } from 'bun:test';
import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  Module,
  UseInterceptors,
} from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import { BunWsAdapter } from '../src/index.js';
import { connect, nextMessage, startWsApp, type WsTestApp } from './helpers.js';

@Injectable()
class RequestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const client = context.switchToWs().getClient();
    client.pattern = context.switchToWs().getPattern();
    return next.handle();
  }
}

const push = (data: unknown) => ({ event: 'pop', data });

@WebSocketGateway()
class ServerGateway {
  @SubscribeMessage('push')
  onPush(@ConnectedSocket() _client: unknown, @MessageBody() data: unknown) {
    return push(data);
  }

  @UseInterceptors(RequestInterceptor)
  @SubscribeMessage('getClient')
  getPathCalled(@ConnectedSocket() client: { pattern?: string }, @MessageBody() data: object) {
    return { event: 'popClient', data: { ...data, path: client.pattern } };
  }
}

@WebSocketGateway({ path: '/ws-path' })
class WsPathGateway {
  @SubscribeMessage('push')
  onPush(@MessageBody() data: unknown) {
    return push(data);
  }
}

@WebSocketGateway({ path: '/example' })
class ExamplePathGateway {
  @SubscribeMessage('push')
  onPush(@MessageBody() data: unknown) {
    return push(data);
  }
}

const sendPush = async (ws: WebSocket) => {
  const reply = nextMessage(ws);
  ws.send(JSON.stringify({ event: 'push', data: { test: 'test' } }));
  expect((await reply).data.test).toEqual('test');
  ws.close();
};

describe('WebSocketGateway (BunWsAdapter) - official ws-gateway', () => {
  let t: WsTestApp | undefined;

  afterEach(async () => {
    await t?.close();
    t = undefined;
  });

  it('should handle message (http)', async () => {
    @Module({ providers: [ServerGateway] })
    class AppModule {}
    t = await startWsApp(AppModule);

    await sendPush(await connect(t.wsUrl()));
  });

  it('should handle message on a different path', async () => {
    @Module({ providers: [WsPathGateway] })
    class AppModule {}
    t = await startWsApp(AppModule);

    await sendPush(await connect(t.wsUrl('/ws-path')));
  });

  it('should support 2 different gateways running on different paths', async () => {
    @Module({ providers: [ExamplePathGateway, WsPathGateway] })
    class AppModule {}
    t = await startWsApp(AppModule);

    const [ws, ws2] = await Promise.all([
      connect(t.wsUrl('/example')),
      connect(t.wsUrl('/ws-path')),
    ]);
    await sendPush(ws);
    await sendPush(ws2);
  });

  it('should let the execution context have a getPattern() method on getClient()', async () => {
    @Module({ providers: [ServerGateway] })
    class AppModule {}
    t = await startWsApp(AppModule);
    const ws = await connect(t.wsUrl());

    const reply = nextMessage(ws);
    ws.send(JSON.stringify({ event: 'getClient', data: { test: 'test' } }));

    expect((await reply).data.path).toEqual('getClient');
    ws.close();
  });

  const arrayParser = (data: string | Buffer) => {
    const [event, payload] = JSON.parse(data.toString());
    return { event, data: payload };
  };

  async function expectArrayFrames(makeAdapter: (http: object) => BunWsAdapter) {
    @Module({ providers: [ServerGateway] })
    class AppModule {}
    t = await startWsApp(AppModule, makeAdapter);
    const ws = await connect(t.wsUrl());

    const reply = nextMessage(ws);
    ws.send(JSON.stringify(['push', { test: 'test' }]));

    expect((await reply).data.test).toEqual('test');
    ws.close();
  }

  it('should set messageParser by using setMessageParser method', () =>
    expectArrayFrames((http) => {
      const adapter = new BunWsAdapter(http);
      adapter.setMessageParser(arrayParser);
      return adapter;
    }));

  it('should set messageParser by using constructor options', () =>
    expectArrayFrames((http) => new BunWsAdapter(http, { messageParser: arrayParser })));
});
