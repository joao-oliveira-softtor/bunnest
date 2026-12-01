// Ported from https://github.com/nestjs/nest/tree/v12.6.3/integration/microservices/e2e (MIT):
// math-grpc and orders-grpc, as hybrid apps with BunAdapter as the HTTP side.
// Deviations from the specs: free ports instead of 5000/5001; `vi.fn()` is bun:test `mock()`; `assert.fail` is a
// throw; the stream cases keep the messages they receive and assert them after the same 1 s wait, so they cannot
// pass without a message; the grpc-js clients are closed in afterAll; the two orders "Sending Stream and receiving a
// single message" cases call end() after the 1 s wait and wait for the callback (upstream never ends the stream, so
// its callback assertion never ran).
import 'reflect-metadata';
import * as GRPC from '@grpc/grpc-js';
import * as ProtoLoader from '@grpc/proto-loader';
import { Module } from '@nestjs/common';
import { ClientsModule, GrpcExceptionFilter, Transport } from '@nestjs/microservices';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { join } from 'node:path';
import { type TestApp } from './helpers.js';
import {
  AdvancedGrpcController,
  ordersTarget,
} from './official/grpc-advanced/advanced.grpc.controller.js';
import { GrpcController, grpcTarget } from './official/grpc/grpc.controller.js';
import { startHybrid } from './official/support.js';
import { request } from './supertest.js';

const HOST = '127.0.0.1';
const mathDir = join(import.meta.dirname, 'official/grpc');
const mathProtos = [join(mathDir, 'math.proto'), join(mathDir, 'math2.proto')];

@Module({
  imports: [
    ClientsModule.registerAsync([
      {
        name: 'MATH_CLIENT',
        useFactory: () => ({
          transport: Transport.GRPC,
          options: { url: grpcTarget.url, package: 'math', protoPath: mathProtos[0]! },
        }),
      },
      {
        name: 'MATH_MULTI_CLIENT',
        useFactory: () => ({
          transport: Transport.GRPC,
          options: { url: grpcTarget.url, package: ['math', 'math2'], protoPath: mathProtos },
        }),
      },
    ]),
  ],
  controllers: [GrpcController],
})
class MathModule {}

const cancelled = (err: unknown) => String(err).toLowerCase().includes('cancelled');

describe('GRPC transport (math-grpc)', () => {
  let t: TestApp;
  let client: any;

  beforeAll(async () => {
    t = await startHybrid(
      MathModule,
      (port) => ({
        transport: Transport.GRPC,
        options: { url: `${HOST}:${port}`, package: ['math', 'math2'], protoPath: mathProtos },
      }),
      (port) => (grpcTarget.url = `${HOST}:${port}`),
      {
        configure: (app) => app.useGlobalFilters(new GrpcExceptionFilter()),
        hybrid: { inheritAppConfig: true },
      },
    );
    const proto = ProtoLoader.loadSync(mathProtos[0]!) as any;
    const protoGRPC = GRPC.loadPackageDefinition(proto) as any;
    client = new protoGRPC.math.Math(grpcTarget.url, GRPC.credentials.createInsecure());
  });

  afterAll(async () => {
    client?.close();
    await t?.close();
  });

  it('GRPC Sending and Receiving HTTP POST', async () => {
    await request(t).post('/sum').send([1, 2, 3, 4, 5]).expect(200, { result: 15 });
    await request(t).post('/upperMethod/sum').send([1, 2, 3, 4, 5]).expect(200, { result: 15 });
  });

  it('GRPC Receiving serialized Error', async () => {
    await request(t).post('/error?client=standard').expect(200).expect('false');
    await request(t).post('/error?client=custom').expect(200).expect('true');
  });

  it('GRPC maps GrpcException to gRPC status code', async () => {
    const call = new Promise<void>((resolve, reject) => {
      client.alreadyExists({}, (err: any) => (err ? reject(err) : resolve()));
    });
    await expect(call).rejects.toThrow('6 ALREADY_EXISTS: email already exists');
  });

  it('GRPC exception filter leaves HTTP exceptions to the HTTP layer', async () => {
    await request(t).get('/missing').expect(404, {
      statusCode: 404,
      message: 'Cannot GET /missing',
      error: 'Not Found',
    });
  });

  it('GRPC Sending and Receiving HTTP POST (multiple proto)', async () => {
    await request(t).post('/multi/sum').send([1, 2, 3, 4, 5]).expect(200, { result: 15 });
    await request(t).post('/multi/sum2').send([1, 2, 3, 4, 5]).expect(200, { result: 15 });
  });

  for (const [title, method] of [
    ['RX handler', 'SumStream'],
    ['Call Passthrough handler', 'SumStreamPass'],
  ] as const) {
    it(`GRPC Sending and receiving Stream from ${title}`, async () => {
      const callHandler = client[method]();
      const received: unknown[] = [];
      const errors: unknown[] = [];
      callHandler.on('data', (msg: unknown) => {
        received.push(msg);
        callHandler.cancel();
      });
      // only real errors count; the cancellation above is expected
      callHandler.on('error', (err: unknown) => {
        if (!cancelled(err)) errors.push(err);
      });
      callHandler.write({ data: [1, 2, 3, 4, 5] });
      await Bun.sleep(1000);
      expect(errors).toEqual([]);
      expect(received[0]).toEqual({ result: 15 });
    });
  }

  it('GRPC with backpressure control', async () => {
    // 1000 messages of > 1 MB each: the writes must pause for drain, and each message must arrive once
    const largeMessages = client.streamLargeMessages();
    const expectedIds = Array.from({ length: 1000 }, (_, n) => n);
    const receivedIds: number[] = [];
    await largeMessages.forEach((msg: { id: number }) => {
      receivedIds.push(msg.id);
    });
    expect(receivedIds).toEqual(expectedIds);
  }, 30000);

  describe('streaming calls that error', () => {
    // the app must not crash with an unhandledRejection: the spy fails the test if it fires
    let processSpy: ReturnType<typeof mock>;

    beforeEach(() => {
      processSpy = mock();
      process.on('unhandledRejection', processSpy);
    });
    afterEach(() => {
      process.off('unhandledRejection', processSpy);
    });

    it('should not crash when replying with an error', async () => {
      const call = new Promise<void>((resolve, reject) => {
        const stream = client.streamDivide({ data: [{ dividend: 1, divisor: 0 }] });
        stream.on('data', () => reject(new Error('Stream should not have emitted any data')));
        stream.on('error', (err: any) => {
          if (err.code !== GRPC.status.CANCELLED) reject(err as Error);
        });
        stream.on('end', () => resolve());
      });
      await expect(call).rejects.toThrow('3 INVALID_ARGUMENT: dividing by 0 is not possible');
      // if this fails the application has crashed
      expect(processSpy).not.toHaveBeenCalled();
    });
  });
});

const ordersProtoDir = join(import.meta.dirname, 'official/grpc-advanced/proto');
const order = {
  id: 1,
  itemTypes: [1],
  shipmentType: { from: 'test', to: 'test1', carrier: 'test-carrier' },
};

@Module({
  imports: [
    ClientsModule.registerAsync([
      {
        name: 'ORDERS_CLIENT',
        useFactory: () => ({
          transport: Transport.GRPC,
          options: {
            url: ordersTarget.url,
            package: 'proto_example.orders',
            protoPath: 'root.proto',
            loader: { includeDirs: [ordersProtoDir], keepCase: true },
          },
        }),
      },
    ]),
  ],
  controllers: [AdvancedGrpcController],
})
class OrdersModule {}

describe('Advanced GRPC transport (orders-grpc)', () => {
  let t: TestApp;
  let client: any;

  beforeAll(async () => {
    t = await startHybrid(
      OrdersModule,
      (port) => ({
        transport: Transport.GRPC,
        options: {
          url: `${HOST}:${port}`,
          package: 'proto_example',
          protoPath: 'root.proto',
          loader: { includeDirs: [ordersProtoDir], keepCase: true },
        },
      }),
      (port) => (ordersTarget.url = `${HOST}:${port}`),
    );
    const proto = ProtoLoader.loadSync('root.proto', { includeDirs: [ordersProtoDir] }) as any;
    const protoGRPC = GRPC.loadPackageDefinition(proto) as any;
    client = new protoGRPC.proto_example.orders.OrderService(
      ordersTarget.url,
      GRPC.credentials.createInsecure(),
    );
  });

  afterAll(async () => {
    client?.close();
    await t?.close();
  });

  it('GRPC Sending and Receiving HTTP POST', () =>
    request(t).post('/').send('1').expect(200, order));

  it('GRPC Streaming and Receiving HTTP POST', () =>
    request(t).post('/client-streaming').send('1').expect(200, order));

  it('GRPC Sending and receiving message', async () => {
    const result = await new Promise((resolve, reject) => {
      client.find({ id: 1 }, (err: unknown, res: unknown) => (err ? reject(err) : resolve(res)));
    });
    expect(result).toEqual(order);
  });

  // The stream cases keep what the call delivers and assert after the same 1 s wait as the spec.
  async function streamCase(method: 'sync' | 'syncCall') {
    const callHandler = client[method]();
    const metadata: GRPC.Metadata[] = [];
    const received: unknown[] = [];
    const errors: unknown[] = [];
    callHandler.on('metadata', (m: GRPC.Metadata) => metadata.push(m));
    callHandler.on('data', (msg: unknown) => received.push(msg));
    callHandler.on('error', (err: unknown) => {
      if (!cancelled(err)) errors.push(err);
    });
    callHandler.write({ id: 1 });
    await Bun.sleep(1000);
    callHandler.cancel();
    expect(errors).toEqual([]);
    expect(received[0]).toEqual(order);
    return metadata;
  }

  it('GRPC Sending and receiving Stream from RX handler', async () => {
    const metadata = await streamCase('sync');
    expect(metadata[0]?.get('Set-Cookie')[0]).toBe('test_cookie=abcd');
  });

  it('GRPC Sending and receiving Stream from Call handler', async () => {
    await streamCase('syncCall');
  });

  for (const [title, method] of [
    ['RX handler', 'streamReq'],
    ['Call handler', 'streamReqCall'],
  ] as const) {
    it(`GRPC Sending Stream and receiving a single message from ${title}`, async () => {
      const results: unknown[] = [];
      const errors: unknown[] = [];
      const callHandler = client[method]((err: unknown, res: unknown) =>
        err ? errors.push(err) : results.push(res),
      );
      callHandler.write({ id: 1 });
      await Bun.sleep(1000);
      callHandler.end();
      // the single reply comes when the client ends the stream
      await waitUntil(() => results.length + errors.length > 0);
      expect(errors).toEqual([]);
      expect(results[0]).toEqual(order);
    });
  }
});

async function waitUntil(check: () => boolean, timeout = 2000) {
  const deadline = Date.now() + timeout;
  while (!check() && Date.now() < deadline) await Bun.sleep(10);
}
