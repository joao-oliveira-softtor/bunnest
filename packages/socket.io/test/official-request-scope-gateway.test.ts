// Ported from the NestJS v12.6.3 integration suite (websockets, request-scope-gateway e2e spec and its gateway, MIT).
import { Inject, Injectable, Scope } from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { REQUEST_CONTEXT_ID } from '@nestjs/core/router/request/request-constants.js';
import { ConnectedSocket, SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { io, type Socket } from 'socket.io-client';
import { startApp, type IoTestApp } from './helpers.js';

type TrackableSocket = {
  emit: Function;
  id?: string;
  listeners?(event: string): Function[];
};

function getListenerCount(client: TrackableSocket, event: string) {
  return client.listeners?.(event).length ?? 0;
}

@Injectable()
class SocketLifecycleTracker {
  private latestDisconnectState:
    | {
        stateListeners: number;
        disconnectListeners: number;
        hasRequestContextIdDuringHook: boolean;
        hasRequestContextId: () => boolean;
      }
    | undefined;

  public reset() {
    this.latestDisconnectState = undefined;
  }

  public recordDisconnect(client: TrackableSocket) {
    this.latestDisconnectState = {
      stateListeners: getListenerCount(client, 'state'),
      disconnectListeners: getListenerCount(client, 'disconnect'),
      hasRequestContextIdDuringHook: REQUEST_CONTEXT_ID in client,
      // Read after the hook settles: the context is only released then.
      hasRequestContextId: () => REQUEST_CONTEXT_ID in client,
    };
  }

  public getDisconnectState() {
    return this.latestDisconnectState;
  }
}

@Injectable({ scope: Scope.REQUEST })
class ConnectionStateService {
  private static nextId = 0;

  private readonly instanceId = ++ConnectionStateService.nextId;
  private sequence = 0;

  constructor(@Inject(REQUEST) private readonly client: { id?: string }) {}

  public snapshot(client: { id?: string }, source: 'connection' | 'message') {
    return {
      instanceId: this.instanceId,
      sequence: ++this.sequence,
      source,
      injectedClientId: this.client.id,
      connectedClientId: client.id,
      matchesClient: this.client === client,
    };
  }
}

@WebSocketGateway()
class RequestScopeGateway {
  constructor(
    private readonly connectionState: ConnectionStateService,
    private readonly socketLifecycleTracker: SocketLifecycleTracker,
  ) {}

  handleConnection(@ConnectedSocket() client: TrackableSocket) {
    client.emit('connectedState', this.connectionState.snapshot(client, 'connection'));
  }

  async handleDisconnect(@ConnectedSocket() client: TrackableSocket) {
    await new Promise((resolve) => setImmediate(resolve));
    this.socketLifecycleTracker.recordDisconnect(client);
  }

  @SubscribeMessage('state')
  onState(@ConnectedSocket() client: TrackableSocket) {
    return {
      event: 'state',
      data: this.connectionState.snapshot(client, 'message'),
    };
  }
}

type ConnectionState = {
  instanceId: number;
  sequence: number;
  source: 'connection' | 'message';
  injectedClientId?: string;
  connectedClientId?: string;
  matchesClient: boolean;
};

function onceEvent<T>(socket: Socket, event: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onSuccess = (payload: T) => {
      socket.off('connect_error', onError);
      resolve(payload);
    };
    const onError = (error: Error) => {
      socket.off(event, onSuccess);
      reject(error);
    };

    socket.once(event, onSuccess);
    socket.once('connect_error', onError);
  });
}

async function connectClient(url: string) {
  const socket = io(url, {
    autoConnect: false,
  });
  const connectedStatePromise = onceEvent<ConnectionState>(socket, 'connectedState');

  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
    socket.connect();
  });

  const connectedState = await connectedStatePromise;
  return { socket, connectedState };
}

async function emitState(socket: Socket): Promise<ConnectionState> {
  return new Promise<ConnectionState>((resolve, reject) => {
    socket.emit('state');
    socket.once('state', resolve);
    socket.once('connect_error', reject);
  });
}

async function waitForDisconnectState(tracker: SocketLifecycleTracker) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const state = tracker.getDisconnectState();
    if (state) {
      return state;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error('Disconnect state was not recorded');
}

describe('WebSocketGateway request scope', () => {
  let t: IoTestApp;
  let socketLifecycleTracker: SocketLifecycleTracker;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    t = await startApp({
      providers: [RequestScopeGateway, ConnectionStateService, SocketLifecycleTracker],
    });
    socketLifecycleTracker = t.app.get(SocketLifecycleTracker);
    socketLifecycleTracker.reset();
  });

  it('should reuse the same request-scoped provider per connection and isolate across clients', async () => {
    const firstClient = await connectClient(t.url);
    sockets.push(firstClient.socket);

    expect(firstClient.connectedState.source).toBe('connection');
    expect(firstClient.connectedState.sequence).toBe(1);
    expect(firstClient.connectedState.matchesClient).toBe(true);
    expect(firstClient.connectedState.injectedClientId).toBe(
      firstClient.connectedState.connectedClientId,
    );

    const firstClientMessage = await emitState(firstClient.socket);

    expect(firstClientMessage.source).toBe('message');
    expect(firstClientMessage.sequence).toBe(2);
    expect(firstClientMessage.instanceId).toBe(firstClient.connectedState.instanceId);
    expect(firstClientMessage.matchesClient).toBe(true);
    expect(firstClientMessage.injectedClientId).toBe(firstClient.connectedState.injectedClientId);

    const secondClient = await connectClient(t.url);
    sockets.push(secondClient.socket);

    expect(secondClient.connectedState.source).toBe('connection');
    expect(secondClient.connectedState.sequence).toBe(1);
    expect(secondClient.connectedState.instanceId).not.toBe(firstClient.connectedState.instanceId);
    expect(secondClient.connectedState.matchesClient).toBe(true);

    const secondClientMessage = await emitState(secondClient.socket);

    expect(secondClientMessage.sequence).toBe(2);
    expect(secondClientMessage.instanceId).toBe(secondClient.connectedState.instanceId);
    expect(secondClientMessage.instanceId).not.toBe(firstClient.connectedState.instanceId);
    expect(secondClientMessage.injectedClientId).toBe(secondClient.connectedState.injectedClientId);

    await new Promise<void>((resolve) => {
      firstClient.socket.once('disconnect', () => resolve());
      firstClient.socket.disconnect();
    });

    const disconnectState = await waitForDisconnectState(socketLifecycleTracker);
    expect(disconnectState.stateListeners).toBe(0);
    expect(disconnectState.disconnectListeners).toBe(0);
    expect(disconnectState.hasRequestContextIdDuringHook).toBe(true);
    expect(disconnectState.hasRequestContextId()).toBe(false);
  });

  afterEach(async () => {
    await Promise.all(
      sockets.splice(0).map(
        (socket) =>
          new Promise<void>((resolve) => {
            if (!socket.connected) {
              resolve();
              return;
            }
            socket.once('disconnect', () => resolve());
            socket.disconnect();
          }),
      ),
    );
    await t.close();
  });
});
