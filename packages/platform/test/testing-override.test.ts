import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Inject, Injectable, Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { BunAdapter } from '../src/index.js';

@Injectable()
class GreetingService {
  get() {
    return 'real';
  }
}

@Controller()
class GreetingController {
  constructor(@Inject(GreetingService) private readonly svc: GreetingService) {}

  @Get()
  greet() {
    return this.svc.get();
  }
}

@Module({ controllers: [GreetingController], providers: [GreetingService] })
class GreetingModule {}

describe('@nestjs/testing overrideProvider', () => {
  let app: INestApplication;
  let url: string;
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [GreetingModule] })
      .overrideProvider(GreetingService)
      .useValue({ get: () => 'mock' })
      .compile();
    app = moduleRef.createNestApplication(new BunAdapter());
    await app.listen(0);
    url = await app.getUrl();
  });
  afterAll(() => app.close());

  it('serves the overridden provider in the HTTP pipeline', async () => {
    const r = await fetch(url + '/');
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('mock');
  });
});
