import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { LazyModuleLoader } from '@nestjs/core';
import { bootstrap, type TestApp } from './helpers.js';

let constructions = 0;

@Injectable()
class LazyService {
  readonly value = 'loaded';
  constructor() {
    constructions++;
  }
}

// Not imported by the root module: it is only built when the controller asks for it.
@Module({ providers: [LazyService], exports: [LazyService] })
class LazyFeatureModule {}

@Controller('lazy')
class LazyController {
  constructor(private readonly loader: LazyModuleLoader) {}

  @Get()
  async get() {
    const ref = await this.loader.load(() => LazyFeatureModule);
    return { value: ref.get(LazyService).value };
  }
}

@Module({ controllers: [LazyController] })
class RootModule {}

describe('LazyModuleLoader', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(RootModule);
  });
  afterAll(() => t?.close());

  it('builds the lazy module on first use and reuses it after', async () => {
    expect(constructions).toBe(0);

    const first = await t.json('/lazy');
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ value: 'loaded' });

    const second = await t.json('/lazy');
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ value: 'loaded' });
    expect(constructions).toBe(1);
  });
});
