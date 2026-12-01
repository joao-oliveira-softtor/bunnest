// Copied from https://github.com/nestjs/nest/tree/v12.6.3/integration/http-adapters/src/responses/responses.module.ts (MIT)
// Trimmed to the handlers of the ported cases (sendFile and binary bodies are not ported).
import {
  Controller,
  Get,
  Header,
  Inject,
  Injectable,
  Module,
  Redirect,
  Res,
  Scope,
} from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
@Controller()
export class ResponsesController {
  @Get('redirect')
  @Redirect('/target?from=a b', 302)
  redirect() {}

  @Get('send-number')
  sendNumber(@Res() res: any) {
    res.send(42);
  }

  @Get('send-boolean')
  sendBoolean(@Res() res: any) {
    res.send(true);
  }

  @Get('html-header')
  @Header('Content-Type', 'text/html')
  htmlHeader() {
    return '<p>zażółć</p>';
  }
}

// Holds only the request, as a GraphQL context does too
@Injectable({ scope: Scope.REQUEST })
export class RequestScopedService {
  constructor(@Inject(REQUEST) private readonly request: any) {}

  setHeader(name: string, value: string) {
    this.request.res.setHeader(name, value);
  }
}

@Controller('request-scoped')
export class RequestScopedController {
  constructor(private readonly service: RequestScopedService) {}

  @Get()
  get() {
    this.service.setHeader('x-from-provider', 'yes');
    return 'ok';
  }
}

@Module({
  controllers: [ResponsesController, RequestScopedController],
  providers: [RequestScopedService],
})
export class ResponsesModule {}
