// Ported from https://github.com/nestjs/nest/tree/v12.6.3/integration/microservices/e2e (MIT):
// sum-redis and broadcast-redis, against a real Redis (see CONTRIBUTING.md, "Tests that need services").
// Changes: the Redis address comes from services.ts (not the default Redis address); the Express server is a BunAdapter app;
// requests go through the fetch-based supertest shim; the event case polls with waitFor (1000 ms) instead of a
// fixed 1 s sleep.
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { Module } from '@nestjs/common';
import { Transport, type MicroserviceOptions } from '@nestjs/microservices';
import { bootstrap, type TestApp } from '../helpers.js';
import { waitFor } from '../official/support.js';
import { request } from '../supertest.js';
import { RedisBroadcastController } from './redis/redis-broadcast.controller.js';
import { RedisController } from './redis/redis.controller.js';
import { services, title } from './services.js';

setDefaultTimeout(30_000);

// Port 1 never reaches a broker: without BUNNEST_TEST_REDIS_URL the suite is skipped anyway.
const redis = services.redis ?? { host: '127.0.0.1', port: 1 };
const connect = (count: number) => async (app: TestApp['app']) => {
  for (let i = 0; i < count; i++) {
    app.connectMicroservice<MicroserviceOptions>({ transport: Transport.REDIS, options: redis });
  }
  await app.startAllMicroservices();
};

@Module({ controllers: [RedisController] })
class RedisModule {}

@Module({ controllers: [RedisBroadcastController] })
class RedisBroadcastModule {}

describe.skipIf(!services.redis)(
  title('REDIS transport', 'BUNNEST_TEST_REDIS_URL', services.redis),
  () => {
    let t: TestApp;

    beforeEach(async () => {
      t = await bootstrap(RedisModule, { configure: connect(1) });
    });

    afterEach(async () => {
      await t.close();
    });

    it('/POST', () => request(t).post('/?command=sum').send([1, 2, 3, 4, 5]).expect(200, '15'));

    it('/POST (Promise/async)', () =>
      request(t).post('/?command=asyncSum').send([1, 2, 3, 4, 5]).expect(200, '15'));

    it('/POST (Observable stream)', () =>
      request(t).post('/?command=streamSum').send([1, 2, 3, 4, 5]).expect(200, '15'));

    it('/POST (concurrent)', () =>
      request(t)
        .post('/concurrent')
        .send(
          Array.from({ length: 10 }, (_v, i) =>
            Array.from({ length: 10 }, (_w, k) => k + 1 + i * 10),
          ),
        )
        .expect(200, 'true'));

    it('/POST (streaming)', () =>
      request(t).post('/stream').send([1, 2, 3, 4, 5]).expect(200, '15'));

    it('/POST (event notification)', async () => {
      await request(t).post('/notify').send([1, 2, 3, 4, 5]);
      await waitFor(() => expect(RedisController.IS_NOTIFIED).toBe(true), 1000);
    });
  },
);

describe.skipIf(!services.redis)(
  title('REDIS transport (broadcast)', 'BUNNEST_TEST_REDIS_URL', services.redis),
  () => {
    let t: TestApp;

    beforeEach(async () => {
      t = await bootstrap(RedisBroadcastModule, { configure: connect(2) });
    });

    afterEach(async () => {
      await t.close();
    });

    it('Broadcast (2 subscribers)', () => request(t).get('/broadcast').expect(200, '2'));
  },
);
