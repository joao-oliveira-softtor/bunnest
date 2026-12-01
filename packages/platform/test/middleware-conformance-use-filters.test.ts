import 'reflect-metadata';
import {
  type ArgumentsHost,
  Catch,
  Controller,
  type ExceptionFilter,
  ForbiddenException,
  Get,
  Injectable,
  MiddlewareConsumer,
  Module,
  type NestMiddleware,
  UseFilters,
} from '@nestjs/common';
import { afterEach, describe, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

@Catch(ForbiddenException)
class ForbiddenFilter implements ExceptionFilter {
  catch(exception: ForbiddenException, host: ArgumentsHost) {
    host.switchToHttp().getResponse().status(403).send('filtered');
  }
}

@Injectable()
class GuardMiddleware implements NestMiddleware {
  @UseFilters(new ForbiddenFilter())
  use() {
    throw new ForbiddenException();
  }
}

@Controller()
class TestController {
  @Get('private')
  private() {
    return 'private';
  }

  @Get('public')
  public() {
    return 'public';
  }
}

describe('Middleware - exception filters bound to "use()"', () => {
  let t: TestApp;

  const createApp = async (exclusions: string[]) => {
    @Module({ controllers: [TestController] })
    class TestModule {
      configure(consumer: MiddlewareConsumer) {
        consumer
          .apply(GuardMiddleware)
          .exclude(...exclusions)
          .forRoutes(TestController);
      }
    }

    t = await bootstrap(TestModule);
  };

  afterEach(async () => {
    await t.close();
  });

  it.each([[[]], [['public']]])('should apply them with the exclusions %j', async (exclusions) => {
    await createApp(exclusions);
    await request(t).get('/private').expect(403, 'filtered');
  });
});
