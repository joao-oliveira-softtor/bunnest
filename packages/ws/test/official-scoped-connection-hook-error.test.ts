// Port of integration/websockets/e2e/scoped-connection-hook-error.spec.ts (NestJS v12.6.3):
// cases 2-5 and the `ws` row of case 6. Case 1 and the socket.io row belong to packages/socket.io.
import { afterEach, describe, expect, it } from 'bun:test';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  Inject,
  Injectable,
  Module,
  type Provider,
  Scope,
  UseFilters,
} from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { WebSocketGateway } from '@nestjs/websockets';
import { connect, coreWebsockets, nextMessage, startWsApp, type WsTestApp } from './helpers.js';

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

@Injectable({ scope: Scope.REQUEST })
class Session {
  constructor(@Inject(REQUEST) private readonly client: WebSocket) {}

  end(reason: string) {
    this.client.close(4401, reason);
  }
}

@Catch(WsException)
@Injectable({ scope: Scope.REQUEST })
class EndSessionFilter implements ExceptionFilter {
  constructor(@Inject(Session) private readonly session: Session) {}

  catch(exception: InstanceType<typeof WsException>) {
    this.session.end(exception.message);
  }
}

@UseFilters(EndSessionFilter)
@WebSocketGateway()
class SessionGateway {
  handleConnection() {
    throw new WsException('Unauthorized');
  }
}

@Injectable({ scope: Scope.REQUEST })
class CurrentUser {
  constructor() {
    // e.g. a token check that turns the client away
    throw new WsException('Unauthorized');
  }
}

@UseFilters(EndSessionFilter)
@WebSocketGateway()
class UserGateway {
  constructor(@Inject(CurrentUser) readonly user: CurrentUser) {}

  handleConnection() {}
}

@Injectable()
class AuditLog {
  readonly entries: string[] = [];

  record(entry: string) {
    this.entries.push(entry);
  }
}

@Catch(WsException)
@Injectable({ scope: Scope.TRANSIENT })
class AuditFilter implements ExceptionFilter {
  constructor(@Inject(AuditLog) private readonly auditLog: AuditLog) {}

  catch(exception: InstanceType<typeof WsException>, host: ArgumentsHost) {
    this.auditLog.record(exception.message);
    host.switchToWs().getClient<WebSocket>().close(4401, exception.message);
  }
}

@UseFilters(AuditFilter)
@WebSocketGateway()
class AuditedGateway {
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

/** Resolves with the close code and reason, rejecting after 5 s like the official `once` signal. */
const closeInfo = (ws: WebSocket) =>
  new Promise<[number, string]>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no close within 5000 ms')), 5000);
    ws.addEventListener(
      'close',
      (e) => {
        clearTimeout(timer);
        resolve([e.code, e.reason]);
      },
      { once: true },
    );
  });

describe('WebSocketGateway request scope - connection hook errors (BunWsAdapter)', () => {
  let t: WsTestApp | undefined;
  const clients: WebSocket[] = [];

  async function start(providers: Provider[]) {
    @Module({ providers })
    class AppModule {}
    t = await startWsApp(AppModule);
    return t;
  }

  afterEach(async () => {
    clients.splice(0).forEach((client) => client.close());
    await t?.close();
    t = undefined;
  });

  it('should send the exception to a ws client', async () => {
    const { wsUrl } = await start([ConnectionState, RejectingGateway]);
    const client = new WebSocket(wsUrl());
    clients.push(client);

    expect(await nextMessage(client)).toEqual({
      event: 'exception',
      data: {
        status: 'error',
        message: 'Unauthorized',
        cause: { pattern: 'handleConnection' },
      },
    });
  });

  it('should run a request-scoped filter with the instance of the connection', async () => {
    const { wsUrl } = await start([Session, SessionGateway]);
    const client = new WebSocket(wsUrl());
    clients.push(client);
    const [code, reason] = await closeInfo(client);

    expect(code).toBe(4401);
    expect(reason).toBe('Unauthorized');
  });

  it('should run a request-scoped filter when the gateway fails to resolve', async () => {
    const { wsUrl } = await start([Session, CurrentUser, UserGateway]);
    const client = new WebSocket(wsUrl());
    clients.push(client);
    const [code, reason] = await closeInfo(client);

    expect(code).toBe(4401);
    expect(reason).toBe('Unauthorized');
  });

  it('should run a transient filter of a default-scoped gateway with its dependencies', async () => {
    const { wsUrl, app } = await start([AuditLog, AuditedGateway]);
    const client = new WebSocket(wsUrl());
    clients.push(client);
    const [code, reason] = await closeInfo(client);

    expect(code).toBe(4401);
    expect(reason).toBe('Unauthorized');
    expect(app.get(AuditLog).entries).toEqual(['Unauthorized']);
  });

  it('should keep serving when the filter of a ws connection hook throws', async () => {
    const { wsUrl } = await start([UnserializableErrorGateway]);
    clients.push(await connect(wsUrl()));
    // the filter's error used to be thrown on a later tick
    await new Promise((resolve) => setTimeout(resolve, 50));
    clients.push(await connect(wsUrl()));
  });
});
