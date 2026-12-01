// Copied from https://github.com/nestjs/nest/tree/v12.6.3/integration/microservices/src/redis/redis-broadcast.controller.ts (MIT)
// Changes: the client takes its Redis address from services.ts instead of the default Redis address.
import { Controller, Get } from '@nestjs/common';
import { Client, MessagePattern, ClientProxy, Transport } from '@nestjs/microservices';
import { Observable } from 'rxjs';
import { scan, take } from 'rxjs/operators';
import { services } from '../services.js';

// Port 1 never reaches a broker: without BUNNEST_TEST_REDIS_URL the suite is skipped anyway.
const redis = services.redis ?? { host: '127.0.0.1', port: 1 };

@Controller()
export class RedisBroadcastController {
  @Client({ transport: Transport.REDIS, options: redis })
  client!: ClientProxy;

  @Get('broadcast')
  multicats() {
    return this.client.send<number>({ cmd: 'broadcast' }, {}).pipe(
      scan((a, b) => a + b),
      take(2),
    );
  }

  @MessagePattern({ cmd: 'broadcast' })
  replyBroadcast(): Observable<number> {
    return new Observable((observer) => observer.next(1));
  }
}
