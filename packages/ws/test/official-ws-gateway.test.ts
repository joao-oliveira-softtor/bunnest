// Port of integration/websockets/e2e/ws-gateway.spec.ts (NestJS v12.6.3), `ws` client scenarios.
// Not applicable here: "should handle message (2nd port)" and "same path (but different
// ports)": gateways on their own port are refused (see "rejects a gateway on its own port").
import { describe, expect, it } from 'bun:test';
import { Module } from '@nestjs/common';
import { MessageBody, SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { BunWsAdapter } from '../src/index.js';
import { connect, nextMessage, startWsApp } from './helpers.js';

describe('WebSocketGateway (BunWsAdapter) - official ws-gateway', () => {
  @WebSocketGateway()
  class ApplicationGateway {
    @SubscribeMessage('push')
    onPush(@MessageBody() data: unknown) {
      return { event: 'pop', data };
    }
  }
  @Module({ providers: [ApplicationGateway] })
  class AppModule {}

  it('should set messageParser by using setMessageParser method', async () => {
    const t = await startWsApp(AppModule, (http) => {
      const adapter = new BunWsAdapter(http);
      adapter.setMessageParser((data) => {
        const [event, payload] = JSON.parse(data.toString());
        return { event, data: payload };
      });
      return adapter;
    });
    try {
      const ws = await connect(t.wsUrl());
      const reply = nextMessage(ws);
      ws.send(JSON.stringify(['push', { test: 'test' }]));
      expect((await reply).data.test).toEqual('test');
      ws.close();
    } finally {
      await t.close();
    }
  });
});
