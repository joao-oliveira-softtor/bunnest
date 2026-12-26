// Compiled into an executable by ../compile.test.ts, which runs it away from its sources.
import 'reflect-metadata';
import {
  Controller,
  Get,
  Injectable,
  Module,
  Post,
  Query,
  Render,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { BunAdapter, FileInterceptor, type NestBunApplication } from '../../src/index.js';

@Injectable()
class GreetingService {
  greet() {
    return { hello: 'compiled' };
  }
}

@Controller()
class AppController {
  constructor(private readonly greeting: GreetingService) {}

  @Get('hello')
  hello() {
    return this.greeting.greet();
  }
  @Get('query')
  query(@Query() query: unknown) {
    return query;
  }
  @Get('view')
  @Render('index')
  view() {
    return { name: 'Tom' };
  }
  @Post('upload')
  @UseInterceptors(FileInterceptor('file'))
  upload(@UploadedFile() file: { size: number }) {
    return { size: file.size };
  }
}
@Module({ controllers: [AppController], providers: [GreetingService] })
class AppModule {}

const app = await NestFactory.create<NestBunApplication>(AppModule, new BunAdapter(), {
  logger: false,
});
app.set('query parser', 'extended');
app.setBaseViewsDir(process.env.VIEWS_DIR!);
app.setViewEngine(process.env.VIEW_ENGINE as 'ejs');
await app.listen(0);
console.log(await app.getUrl());
