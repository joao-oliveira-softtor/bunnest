// Adapted from https://github.com/nestjs/nest/tree/v12.6.3/integration/microservices/src/tcp-tls/app.module.ts and
// app.controller.ts (MIT)
// Changes: the controller is the one in sum-rpc.module.ts (identical to the upstream tcp-tls one apart from how its
// client is made); the `@Client` property becomes the injected DEFAULT_CLIENT; address and CA come from `tlsTarget`
// (a free port and a generated certificate instead of the PEM files), read when the providers are built; the
// upstream ConfigService/ConfigModule indirection in ClientOptionService was dropped.
import { Injectable, Module } from '@nestjs/common';
import {
  ClientsModule,
  ClientTCP,
  RpcException,
  Transport,
  type ClientOptions,
  type ClientsModuleOptionsFactory,
} from '@nestjs/microservices';
import { AppController } from './sum-rpc.module.js';

export const tlsTarget = { host: 'localhost', port: 0, ca: '' };
const options = () => ({
  host: tlsTarget.host,
  port: tlsTarget.port,
  tlsOptions: { ca: tlsTarget.ca },
});

class ErrorHandlingProxy extends ClientTCP {
  constructor() {
    super(options());
  }

  serializeError(err: any) {
    return new RpcException(err);
  }
}

@Injectable()
class ClientOptionService implements ClientsModuleOptionsFactory {
  createClientOptions(): ClientOptions {
    return { transport: Transport.TCP, options: options() };
  }
}

@Module({
  imports: [
    ClientsModule.registerAsync([
      {
        name: 'DEFAULT_CLIENT',
        useFactory: () => ({ transport: Transport.TCP, options: options() }),
      },
      {
        name: 'USE_FACTORY_CLIENT',
        useFactory: () => ({ transport: Transport.TCP, options: options() }),
      },
      { name: 'USE_CLASS_CLIENT', useClass: ClientOptionService },
      {
        name: 'CUSTOM_PROXY_CLIENT',
        useFactory: () => ({ customClass: ErrorHandlingProxy, options: options() }),
      },
    ]),
  ],
  controllers: [AppController],
})
export class TlsModule {}
