import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { Controller, Get, Logger, Module } from '@nestjs/common';
import {
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  type WsResponse,
} from '@nestjs/websockets';
import { BunWsAdapter } from '../src/index.js';
import {
  bootstrapWs,
  connect,
  createWsApp,
  nextMessage,
  request,
  startWsApp,
  until,
} from './helpers.js';

let upgradeHits = 0;

@WebSocketGateway({ path: '/probe' })
class ProbeGateway {
  @SubscribeMessage('echo')
  echo(@MessageBody() data: unknown): WsResponse<unknown> {
    return { event: 'echo', data };
  }

  @SubscribeMessage('null')
  nothing() {
    return null;
  }

  @SubscribeMessage('void')
  nada() {}
}

@Controller()
class ProbeController {
  @Get('probe')
  probe() {
    upgradeHits++;
    return { ok: true };
  }
}

@Module({ controllers: [ProbeController], providers: [ProbeGateway] })
class ProbeModule {}

@Module({ controllers: [ProbeController] })
class PlainModule {}

const sockets: WebSocket[] = [];
afterEach(() => {
  for (const ws of sockets.splice(0)) ws.close();
});

describe('BunWsAdapter edges', () => {
  it('builds without an app and only fails when a gateway needs the HTTP server', () => {
    const adapter = new BunWsAdapter();
    expect(() => adapter.create(0, { path: '/x' })).toThrow('requires BunAdapter');
  });

  it('does not send null or undefined replies', async () => {
    const t = await bootstrapWs(ProbeModule);
    try {
      const ws = await connect(t.wsUrl('/probe'));
      sockets.push(ws);
      const received: unknown[] = [];
      ws.addEventListener('message', (e) => received.push(JSON.parse(String(e.data))));
      ws.send(JSON.stringify({ event: 'null' }));
      ws.send(JSON.stringify({ event: 'void' }));
      await request(ws, 'echo', 'last');
      await until(() => received.length > 1);
      expect(received).toEqual([{ event: 'echo', data: 'last' }]);
    } finally {
      await t.close();
    }
  });

  it('does not run the HTTP router for a successful upgrade', async () => {
    upgradeHits = 0;
    const t = await bootstrapWs(ProbeModule);
    try {
      const ws = await connect(t.wsUrl('/probe'));
      sockets.push(ws);
      await request(ws, 'echo', 1);
      expect(upgradeHits).toBe(0);
      expect(await (await fetch(`${t.url}/probe`)).json()).toEqual({ ok: true });
      expect(upgradeHits).toBe(1);
    } finally {
      await t.close();
    }
  });

  it('hooks again when a gateway is created after dispose()', async () => {
    let adapter!: BunWsAdapter;
    const app = await createWsApp(PlainModule, (http) => (adapter = new BunWsAdapter(http)));
    try {
      adapter.create(0, { path: '/late' });
      await adapter.dispose();
      adapter.create(0, { path: '/late' });
      await app.listen(0);
      const ws = await connect((await app.getUrl()).replace(/^http/, 'ws') + '/late');
      sockets.push(ws);
      expect(ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      await app.close();
    }
  });

  describe('logging', () => {
    const logged = () => spyOn(Logger.prototype, 'error').mockImplementation(() => {});

    it('stays quiet for bad client input with the default parser and for unknown events', async () => {
      const error = logged();
      const t = await startWsApp(ProbeModule);
      try {
        const ws = await connect(t.wsUrl('/probe'));
        sockets.push(ws);
        ws.send('not json');
        ws.send(JSON.stringify({ event: 'nope', data: 1 }));
        expect(await request(ws, 'echo', 'ok')).toEqual({ event: 'echo', data: 'ok' });
        expect(error).not.toHaveBeenCalled();
      } finally {
        error.mockRestore();
        await t.close();
      }
    });

    it('logs a custom parser that throws', async () => {
      const error = logged();
      const boom = new Error('parser bug');
      const t = await startWsApp(
        ProbeModule,
        (http) =>
          new BunWsAdapter(http, {
            messageParser: (raw) => {
              if (String(raw) === 'boom') throw boom;
              return JSON.parse(String(raw));
            },
          }),
      );
      try {
        const ws = await connect(t.wsUrl('/probe'));
        sockets.push(ws);
        ws.send('boom');
        const reply = nextMessage(ws);
        ws.send(JSON.stringify({ event: 'echo', data: 'ok' }));
        await reply;
        expect(error).toHaveBeenCalledWith(boom);
      } finally {
        error.mockRestore();
        await t.close();
      }
    });
  });
});
