// Compiled by ../compile.test.ts with none of the optional packages installed.
import 'reflect-metadata';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { BunAdapter, FileInterceptor, type NestBunApplication } from '../../src/index.js';

@Controller()
class AppController {
  @Get()
  hello() {
    return { hello: 'compiled' };
  }
}
@Module({ controllers: [AppController] })
class AppModule {}

const message = (fn: () => unknown) => {
  try {
    fn();
    return 'no error';
  } catch (error) {
    return (error as Error).message;
  }
};

const adapter = new BunAdapter();
const app = await NestFactory.create<NestBunApplication>(AppModule, adapter, { logger: false });
await app.init();
const response = await adapter.fetch(new Request('http://localhost/'));
console.log(
  JSON.stringify({
    body: await response.json(),
    multer: message(() => new (FileInterceptor('file') as new () => unknown)()),
    qs: message(() => adapter.set('query parser', 'extended')),
  }),
);
