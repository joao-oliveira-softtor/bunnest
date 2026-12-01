// Port of integration/websockets/e2e/shared-server-options.spec.ts (NestJS v12.6.3).
// Case 1 ("should create the server with the options of the gateway declared first", 401) is not
// applicable: BunWsAdapter refuses "verifyClient" instead of applying it, see the last test.
import { afterEach, describe, expect, it } from 'bun:test';
import { Module } from '@nestjs/common';
import { SubscribeMessage, WebSocketGateway, type WsResponse } from '@nestjs/websockets';
import type { NestBunApplication } from '@softtor/bunnest-platform';
import { createWsApp } from './helpers.js';

@WebSocketGateway({ verifyClient: () => false })
class CheckedGateway {
  @SubscribeMessage('checked')
  onChecked(): WsResponse<string> {
    return { event: 'checked', data: 'reply' };
  }
}

@WebSocketGateway()
class OtherGateway {
  @SubscribeMessage('other')
  onOther(): WsResponse<string> {
    return { event: 'other', data: 'reply' };
  }
}

describe('Gateways sharing a server (BunWsAdapter) - official shared-server-options', () => {
  let app: NestBunApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('should not start when the gateway declared first sets no "verifyClient" and a later one does', async () => {
    @Module({ providers: [OtherGateway, CheckedGateway] })
    class AppModule {}
    app = await createWsApp(AppModule);

    await expect(app.init()).rejects.toThrow(
      'The gateway CheckedGateway sets "verifyClient", but shares the server on port 0',
    );
  });

  it('refuses a gateway that sets verifyClient', async () => {
    @Module({ providers: [CheckedGateway] })
    class AppModule {}
    app = await createWsApp(AppModule);

    await expect(app.init()).rejects.toThrow(
      'BunWsAdapter does not support "verifyClient": it would receive a web Request instead of an IncomingMessage. Check the upgrade request in handleConnection(client, request) and close the client instead',
    );
  });
});
