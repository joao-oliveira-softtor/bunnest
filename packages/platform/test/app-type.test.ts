import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { describe, expect, it } from 'bun:test';
import { BunAdapter, type NestBunApplication } from '../src/index.js';

@Module({})
class EmptyModule {}

describe('inferred application type', () => {
  it('NestFactory.create(M, new BunAdapter()) is typed as NestBunApplication', async () => {
    const app = await NestFactory.create(EmptyModule, new BunAdapter(), { logger: false });
    const typed: NestBunApplication = app;
    app.setBaseViewsDir('x');
    expect(typed.getHttpAdapter()).toBeInstanceOf(BunAdapter);
    await app.close();
  });
});
