import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { CacheInterceptor, CacheModule } from '@nestjs/cache-manager';
import { Controller, Get, Module, Post } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { bootstrap, type TestApp } from './helpers.js';

@Controller('counter')
class CounterController {
  private n = 0;

  @Get()
  get() {
    return { n: ++this.n };
  }

  @Post()
  post() {
    return { n: ++this.n };
  }
}

@Module({
  imports: [CacheModule.register()],
  controllers: [CounterController],
  providers: [{ provide: APP_INTERCEPTOR, useClass: CacheInterceptor }],
})
class CounterModule {}

describe('@nestjs/cache-manager', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(CounterModule);
  });
  afterAll(() => t.close());

  it('caches GET responses and leaves POST on the same path uncached', async () => {
    expect(await t.json('/counter')).toMatchObject({ body: { n: 1 } });
    expect(await t.json('/counter')).toMatchObject({ body: { n: 1 } });

    expect(await t.json('/counter', { method: 'POST' })).toMatchObject({ body: { n: 2 } });
  });
});
