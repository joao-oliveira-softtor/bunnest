// Copied from https://github.com/nestjs/nest/tree/v12.6.3/integration/microservices/src/app.controller.ts and app.module.ts (MIT)
// Changes: the TCP port is a variable (`tcpTarget`) instead of the default 3000, so tests can use a free port; the
// `@Client({ transport: Transport.TCP })` property is a client injected from ClientsModule with that same address.
import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Injectable,
  Module,
  Post,
  Query,
} from '@nestjs/common';
import {
  ClientsModule,
  ClientTCP,
  EventPattern,
  MessagePattern,
  RpcException,
  Transport,
  type ClientOptions,
  type ClientProxy,
  type ClientsModuleOptionsFactory,
} from '@nestjs/microservices';
import { from, lastValueFrom, of, throwError, type Observable } from 'rxjs';
import { catchError, scan } from 'rxjs/operators';

export const tcpTarget = { host: '127.0.0.1', port: 3000 };

@Controller()
export class AppController {
  constructor(
    @Inject('USE_CLASS_CLIENT') private useClassClient: ClientProxy,
    @Inject('USE_FACTORY_CLIENT') private useFactoryClient: ClientProxy,
    @Inject('CUSTOM_PROXY_CLIENT') private customClient: ClientProxy,
    @Inject('DEFAULT_CLIENT') private client: ClientProxy,
  ) {}
  static IS_NOTIFIED = false;

  @Post()
  @HttpCode(200)
  call(@Query('command') cmd: string, @Body() data: number[]): Observable<number> {
    return this.client.send<number>({ cmd }, data);
  }

  @Post('useFactory')
  @HttpCode(200)
  callWithClientUseFactory(
    @Query('command') cmd: string,
    @Body() data: number[],
  ): Observable<number> {
    return this.useFactoryClient.send<number>({ cmd }, data);
  }

  @Post('useClass')
  @HttpCode(200)
  callWithClientUseClass(
    @Query('command') cmd: string,
    @Body() data: number[],
  ): Observable<number> {
    return this.useClassClient.send<number>({ cmd }, data);
  }

  @Post('stream')
  @HttpCode(200)
  stream(@Body() data: number[]): Observable<number> {
    return this.client.send<number>({ cmd: 'streaming' }, data).pipe(scan((a, b) => a + b));
  }

  @Post('concurrent')
  @HttpCode(200)
  concurrent(@Body() data: number[][]): Promise<boolean> {
    const send = async (tab: number[]) => {
      const expected = tab.reduce((a, b) => a + b);
      const result = await lastValueFrom(this.client.send<number>({ cmd: 'sum' }, tab));

      return result === expected;
    };
    return data.map(async (tab) => send(tab)).reduce(async (a, b) => (await a) && b);
  }

  @Post('error')
  @HttpCode(200)
  serializeError(
    @Query('client') query: 'custom' | 'standard' = 'standard',
    @Body() _body: Record<string, any>,
  ): Observable<boolean> {
    const client = query === 'custom' ? this.customClient : this.client;
    return client.send({ cmd: 'err' }, {}).pipe(
      catchError((err) => {
        return of(err instanceof RpcException);
      }),
    );
  }

  @MessagePattern({ cmd: 'sum' })
  sum(data: number[]): number {
    return (data || []).reduce((a, b) => a + b);
  }

  @MessagePattern({ cmd: 'asyncSum' })
  async asyncSum(data: number[]): Promise<number> {
    return (data || []).reduce((a, b) => a + b);
  }

  @MessagePattern({ cmd: 'streamSum' })
  streamSum(data: number[]): Observable<number> {
    return of((data || []).reduce((a, b) => a + b));
  }

  @MessagePattern({ cmd: 'streaming' })
  streaming(data: number[]): Observable<number> {
    return from(data);
  }

  @MessagePattern({ cmd: 'err' })
  throwAnError() {
    return throwError(() => new Error('err'));
  }

  @Post('notify')
  async sendNotification(): Promise<any> {
    return this.client.emit<number>('notification', true);
  }

  @EventPattern('notification')
  eventHandler(data: boolean) {
    AppController.IS_NOTIFIED = data;
  }
}

class ErrorHandlingProxy extends ClientTCP {
  serializeError(err: any) {
    return new RpcException(err);
  }
}

@Injectable()
class ConfigService {
  private readonly config: Record<string, unknown> = {
    transport: Transport.TCP,
  };
  get(key: string) {
    return this.config[key];
  }
}

@Module({
  providers: [ConfigService],
  exports: [ConfigService],
})
class ConfigModule {}

@Injectable()
class ClientOptionService implements ClientsModuleOptionsFactory {
  constructor(private readonly configService: ConfigService) {}
  createClientOptions(): Promise<ClientOptions> | ClientOptions {
    return {
      transport: this.configService.get('transport'),
      options: { ...tcpTarget },
    } as ClientOptions;
  }
}

@Module({
  imports: [
    ClientsModule.registerAsync([
      {
        name: 'DEFAULT_CLIENT',
        useFactory: () => ({ transport: Transport.TCP, options: { ...tcpTarget } }),
      },
      {
        imports: [ConfigModule],
        name: 'USE_FACTORY_CLIENT',
        useFactory: (configService: ConfigService) =>
          ({
            transport: configService.get('transport'),
            options: { ...tcpTarget },
          }) as ClientOptions,
        inject: [ConfigService],
      },
      {
        imports: [ConfigModule],
        name: 'USE_CLASS_CLIENT',
        useClass: ClientOptionService,
        inject: [ConfigService],
      },
      {
        imports: [ConfigModule],
        inject: [ConfigService],
        name: 'CUSTOM_PROXY_CLIENT',
        useFactory: () => ({ customClass: ErrorHandlingProxy, options: { ...tcpTarget } }),
      },
    ]),
  ],
  controllers: [AppController],
})
export class AppModule {}
