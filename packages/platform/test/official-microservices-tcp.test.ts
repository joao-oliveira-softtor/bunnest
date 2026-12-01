// Ported from https://github.com/nestjs/nest/tree/v12.6.3/integration/microservices/e2e (MIT):
// sum-rpc, sum-rpc-tls, disconnected-client, buffer-logs-tcp (hybrid case), init-hooks (hybrid cases),
// hybrid-shutdown-hooks and inherited-http-filter-tcp, with BunAdapter as the HTTP side.
import 'reflect-metadata';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  BadRequestException,
  Catch,
  Controller,
  HttpException,
  HttpStatus,
  Injectable,
  Module,
  UseFilters,
  UseGuards,
  UseInterceptors,
  UsePipes,
  type ArgumentsHost,
  type CallHandler,
  type CanActivate,
  type ExceptionFilter,
  type ExecutionContext,
  type LoggerService,
  type NestInterceptor,
  type OnApplicationBootstrap,
  type OnModuleInit,
  type PipeTransform,
} from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost, NestFactory } from '@nestjs/core';
import {
  ClientTCP,
  MessagePattern,
  Payload,
  RpcException,
  Server,
  Transport,
  type CustomTransportStrategy,
  type MicroserviceOptions,
} from '@nestjs/microservices';
import * as net from 'node:net';
import { defer, firstValueFrom, throwError, timeout } from 'rxjs';
import { BunAdapter, type NestBunApplication } from '../src/index.js';
import { bootstrap, selfSigned, type TestApp } from './helpers.js';
import { DisconnectedClientController } from './official/disconnected-client.controller.js';
import { AppController, AppModule, tcpTarget } from './official/sum-rpc.module.js';
import { TlsModule, tlsTarget } from './official/sum-rpc-tls.module.js';
import { request } from './supertest.js';
import { freePort, startHybrid, waitFor } from './official/support.js';

const HOST = '127.0.0.1';
const tcp = (p: number): MicroserviceOptions => ({
  transport: Transport.TCP,
  options: { host: HOST, port: p },
});

describe('RPC transport (sum-rpc)', () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startHybrid(AppModule, tcp, (port) => (tcpTarget.port = port));
  });
  afterEach(() => t.close());

  it('/POST', () => request(t).post('/?command=sum').send([1, 2, 3, 4, 5]).expect(200, '15'));

  it('/POST (Promise/async)', () =>
    request(t).post('/?command=asyncSum').send([1, 2, 3, 4, 5]).expect(200, '15'));

  it('/POST (Observable stream)', () =>
    request(t).post('/?command=streamSum').send([1, 2, 3, 4, 5]).expect(200, '15'));

  it('/POST (useFactory client)', () =>
    request(t).post('/useFactory?command=sum').send([1, 2, 3, 4, 5]).expect(200, '15'));

  it('/POST (useClass client)', () =>
    request(t).post('/useClass?command=sum').send([1, 2, 3, 4, 5]).expect(200, '15'));

  it('/POST (concurrent)', () =>
    request(t)
      .post('/concurrent')
      .send(
        Array.from({ length: 10 }, (_, i) => Array.from({ length: 10 }, (__, k) => k + 1 + i * 10)),
      )
      .expect(200, 'true'));

  it('/POST (streaming)', () => request(t).post('/stream').send([1, 2, 3, 4, 5]).expect(200, '15'));

  it('/POST (pattern not found)', () => request(t).post('/?command=test').expect(500));

  it('/POST (event notification)', async () => {
    AppController.IS_NOTIFIED = false;
    await request(t).post('/notify').send([1, 2, 3, 4, 5]);
    await waitFor(() => expect(AppController.IS_NOTIFIED).toBe(true), 1000);
  });

  it('/POST (custom client)', () =>
    request(t).post('/error?client=custom').send({}).expect(200).expect('true'));

  it('/POST (standard client)', () =>
    request(t).post('/error?client=standard').send({}).expect(200).expect('false'));
});

describe('RPC TLS transport (sum-rpc-tls)', () => {
  let t: TestApp;
  let pems: { key: string; cert: string };
  // the spec reads a committed PEM pair; this one is generated (CN=localhost) so no key is in the repository
  beforeAll(async () => {
    pems = await selfSigned();
  });
  beforeEach(async () => {
    t = await startHybrid(
      TlsModule,
      (p) => ({
        transport: Transport.TCP,
        options: { host: '0.0.0.0', port: p, tlsOptions: { key: pems.key, cert: pems.cert } },
      }),
      (port) => Object.assign(tlsTarget, { port, ca: pems.cert }),
    );
  });
  afterEach(() => t.close());

  it('/POST TLS', () => request(t).post('/?command=sum').send([1, 2, 3, 4, 5]).expect(200, '15'));

  it('/POST (Promise/async)', () =>
    request(t).post('/?command=asyncSum').send([1, 2, 3, 4, 5]).expect(200, '15'));

  it('/POST (Observable stream)', () =>
    request(t).post('/?command=streamSum').send([1, 2, 3, 4, 5]).expect(200, '15'));

  it('/POST (useFactory client)', () =>
    request(t).post('/useFactory?command=sum').send([1, 2, 3, 4, 5]).expect(200, '15'));

  it('/POST (useClass client)', () =>
    request(t).post('/useClass?command=sum').send([1, 2, 3, 4, 5]).expect(200, '15'));

  it('/POST (concurrent)', () =>
    request(t)
      .post('/concurrent')
      .send(
        Array.from({ length: 10 }, (_, i) => Array.from({ length: 10 }, (__, k) => k + 1 + i * 10)),
      )
      .expect(200, 'true'));

  it('/POST (streaming)', () => request(t).post('/stream').send([1, 2, 3, 4, 5]).expect(200, '15'));

  it('/POST (pattern not found)', () => request(t).post('/?command=test').expect(500));

  it('/POST (event notification)', async () => {
    AppController.IS_NOTIFIED = false;
    await request(t).post('/notify').send([1, 2, 3, 4, 5]);
    await waitFor(() => expect(AppController.IS_NOTIFIED).toBe(true), 1000);
  });

  it('/POST (custom client)', () =>
    request(t).post('/error?client=custom').send({}).expect(200).expect('true'));

  it('/POST (standard client)', () =>
    request(t).post('/error?client=standard').send({}).expect(200).expect('false'));
});

describe('Disconnected client', () => {
  let t: TestApp;
  beforeEach(async () => {
    @Module({ controllers: [DisconnectedClientController] })
    class DisconnectedModule {}
    t = await bootstrap(DisconnectedModule);
  });
  afterEach(() => t.close());

  // The spec targets fixed ports (3000, 3333, 4224, 183, ...) and relies on nothing listening there. Whatever
  // listens or filters on a fixed port here can make the connect hang instead of being refused, so each case
  // uses a port that was just freed.
  const unreachable: [string, (port: number) => unknown][] = [
    ['TCP', (port) => ({ transport: Transport.TCP, options: { host: HOST, port } })],
    ['REDIS', (port) => ({ transport: Transport.REDIS, options: { host: HOST, port } })],
    [
      'NATS',
      (port) => ({ transport: Transport.NATS, options: { servers: `nats://${HOST}:${port}` } }),
    ],
    ['MQTT', (port) => ({ transport: Transport.MQTT, options: { host: HOST, port } })],
    [
      'RMQ',
      (port) => ({
        transport: Transport.RMQ,
        options: { urls: [`amqp://${HOST}:${port}`], queue: 'test' },
      }),
    ],
  ];
  for (const [name, options] of unreachable) {
    it(`answers 408 when the ${name} server is unreachable`, async () => {
      const port = await freePort();
      const body = options(port);
      await request(t).post('/').send(body).expect(408);
    });
  }
});

class CollectingLogger implements LoggerService {
  readonly messages: string[] = [];
  log(message: any) {
    this.messages.push(String(message));
  }
  error(message: any) {
    this.messages.push(String(message));
  }
  warn(message: any) {
    this.messages.push(String(message));
  }
}

describe('Buffered logs (hybrid application)', () => {
  let app: NestBunApplication | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('should flush buffered logs of a hybrid application on init()', async () => {
    @Module({})
    class EmptyModule {}
    const logger = new CollectingLogger();
    app = await NestFactory.create<NestBunApplication>(EmptyModule, new BunAdapter(), {
      bufferLogs: true,
      logger,
    });
    app.connectMicroservice<MicroserviceOptions>({
      transport: Transport.TCP,
      options: { host: HOST, port: 0 },
    });
    expect(logger.messages).toEqual([]);

    await app.init();

    expect(logger.messages).toContain('Nest application successfully started');
  });
});

class NoopTransport extends Server implements CustomTransportStrategy {
  listen(callback: () => void) {
    callback();
  }
  close() {}
  on() {}
  unwrap<T>(): T {
    return null as T;
  }
}

@Injectable()
class HooksTracker implements OnModuleInit, OnApplicationBootstrap {
  moduleInit = 0;
  applicationBootstrap = 0;
  onModuleInit() {
    this.moduleInit++;
  }
  onApplicationBootstrap() {
    this.applicationBootstrap++;
  }
}

@Module({ providers: [HooksTracker] })
class HooksModule {}

describe('Init hooks of a hybrid application with a deferred microservice', () => {
  let app: NestBunApplication;

  beforeEach(async () => {
    app = await NestFactory.create<NestBunApplication>(HooksModule, new BunAdapter(), {
      logger: false,
    });
    app.connectMicroservice({ strategy: new NoopTransport() }, { deferInitialization: true });
  });
  afterEach(() => app.close());

  it('should be called once, by the application, when the microservice starts first', async () => {
    await app.startAllMicroservices();
    expect(app.get(HooksTracker)).toMatchObject({ moduleInit: 0, applicationBootstrap: 0 });

    await app.init();
    expect(app.get(HooksTracker)).toMatchObject({ moduleInit: 1, applicationBootstrap: 1 });
  });

  it('should be called once when the application starts first', async () => {
    await app.init();
    await app.startAllMicroservices();

    expect(app.get(HooksTracker)).toMatchObject({ moduleInit: 1, applicationBootstrap: 1 });
  });
});

describe('Hybrid application shutdown hooks', () => {
  let app: NestBunApplication | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('should remove the process signal listeners registered by a connected microservice', async () => {
    const baseline = process.listenerCount('SIGTERM');
    app = await NestFactory.create<NestBunApplication>(AppModule, new BunAdapter(), {
      logger: false,
    });
    const microservice = app.connectMicroservice<MicroserviceOptions>({
      transport: Transport.TCP,
      options: { host: HOST, port: 0 },
    });

    microservice.enableShutdownHooks(['SIGTERM']);
    expect(process.listenerCount('SIGTERM')).toBe(baseline + 1);

    await app.startAllMicroservices();
    await app.init();

    await app.close();
    app = undefined;

    expect(process.listenerCount('SIGTERM')).toBe(baseline);
  });
});

// The two catch-everything filters of the exception filters chapter. On RPC,
// getResponse() is the TcpContext, so replying through the adapter throws.
@Catch()
class CatchEverythingFilter implements ExceptionFilter {
  constructor(private readonly httpAdapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.httpAdapterHost;
    const ctx = host.switchToHttp();
    const httpStatus =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const responseBody = {
      statusCode: httpStatus,
      timestamp: new Date().toISOString(),
      path: httpAdapter.getRequestUrl(ctx.getRequest()),
    };
    httpAdapter.reply(ctx.getResponse(), responseBody, httpStatus);
  }
}

@Catch()
class AllExceptionsFilter extends BaseExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    super.catch(exception, host);
  }
}

@Catch()
class RpcStyleFilter implements ExceptionFilter {
  catch(exception: unknown) {
    const message = exception instanceof RpcException ? exception.getError() : 'filtered';
    return throwError(() => (typeof message === 'string' ? { status: 'error', message } : message));
  }
}

class DenyGuard implements CanActivate {
  canActivate() {
    return false;
  }
}

@Injectable()
class BoomPipe implements PipeTransform {
  transform() {
    throw new BadRequestException('pipe');
  }
}

// With an interceptor bound, the handler runs inside the response stream, so
// its error reaches the filters from there rather than from its promise
@Injectable()
class PassThroughInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle();
  }
}

@Controller()
class Svc {
  @MessagePattern('ok')
  ok(@Payload() data: { n: number }) {
    return { n: data.n + 1 };
  }

  @MessagePattern('throw')
  throw() {
    throw new Error('boom');
  }

  @MessagePattern('async')
  async asyncThrow() {
    throw new Error('async boom');
  }

  @MessagePattern('reject')
  reject() {
    return Promise.reject(new Error('rejected'));
  }

  @MessagePattern('http')
  http() {
    throw new BadRequestException('bad input');
  }

  @MessagePattern('rpc')
  rpc() {
    throw new RpcException('nope');
  }

  @UseGuards(DenyGuard)
  @MessagePattern('guard')
  guard() {
    return 'nope';
  }

  @UsePipes(BoomPipe)
  @MessagePattern('pipe')
  pipe(@Payload() data: unknown) {
    return data;
  }

  @UseFilters(RpcStyleFilter)
  @MessagePattern('rpc-filter')
  rpcFilter() {
    throw new RpcException('kept');
  }

  @UseInterceptors(PassThroughInterceptor)
  @MessagePattern('intercepted')
  intercepted() {
    throw new Error('intercepted boom');
  }

  @MessagePattern('stream')
  stream() {
    return defer(() => throwError(() => new Error('stream boom')));
  }
}

@Module({ controllers: [Svc] })
class FilterAppModule {}

const UNKNOWN_ERROR = { status: 'error', message: 'Internal server error' };

describe('Inherited HTTP exception filter (TCP)', () => {
  let app: NestBunApplication | undefined;
  let client: ClientTCP | undefined;

  afterEach(async () => {
    await client?.close();
    client = undefined;
    await app?.close();
    app = undefined;
  });

  async function connect(createFilter: (app: NestBunApplication) => ExceptionFilter) {
    app = await NestFactory.create<NestBunApplication>(FilterAppModule, new BunAdapter(), {
      logger: false,
    });
    app.useGlobalFilters(createFilter(app));
    const microservice = app.connectMicroservice<MicroserviceOptions>(
      { transport: Transport.TCP, options: { host: HOST, port: 0 } },
      { inheritAppConfig: true },
    );
    await app.startAllMicroservices();
    await app.init();
    const { port } = microservice.unwrap<net.Server>().address() as net.AddressInfo;

    client = new ClientTCP({ host: HOST, port });
    await client.connect();
  }

  function call(pattern: string, data: unknown = { n: 1 }) {
    return firstValueFrom(client!.send(pattern, data).pipe(timeout(1000)));
  }

  async function expectEveryRequestAnswered() {
    await expect(call('ok')).resolves.toEqual({ n: 2 });
    await expect(call('throw')).rejects.toEqual(UNKNOWN_ERROR);
    await expect(call('async')).rejects.toEqual(UNKNOWN_ERROR);
    await expect(call('reject')).rejects.toEqual(UNKNOWN_ERROR);
    await expect(call('http')).rejects.toEqual(UNKNOWN_ERROR);
    await expect(call('rpc')).rejects.toEqual(UNKNOWN_ERROR);
    await expect(call('guard')).rejects.toEqual(UNKNOWN_ERROR);
    await expect(call('pipe')).rejects.toEqual(UNKNOWN_ERROR);
    await expect(call('intercepted')).rejects.toEqual(UNKNOWN_ERROR);
    await expect(call('stream')).rejects.toEqual(UNKNOWN_ERROR);
    await expect(call('rpc-filter')).rejects.toEqual({ status: 'error', message: 'kept' });
    await expect(call('ok', { n: 4 })).resolves.toEqual({ n: 5 });
  }

  it('answers the requests an inherited CatchEverythingFilter cannot', async () => {
    await connect((a) => new CatchEverythingFilter(a.get(HttpAdapterHost)));
    await expectEveryRequestAnswered();
  });

  it('answers the requests an inherited AllExceptionsFilter cannot', async () => {
    await connect((a) => new AllExceptionsFilter(a.get(HttpAdapterHost).httpAdapter));
    await expectEveryRequestAnswered();
  });
});
