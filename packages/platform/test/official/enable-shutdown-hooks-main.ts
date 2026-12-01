// Copied from https://github.com/nestjs/nest/tree/v12.6.3/integration/hooks/src/enable-shutdown-hooks-main.ts (MIT)
// Changes: BunAdapter, and port 0 instead of 1800.
import 'reflect-metadata';
import {
  Injectable,
  Module,
  type BeforeApplicationShutdown,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { BunAdapter, type NestBunApplication } from '../../src/index.js';

const SIGNAL = process.argv[2] as NodeJS.Signals;
const SIGNAL_TO_LISTEN = process.argv[3] as NodeJS.Signals;
const USE_GRACEFUL_EXIT = process.argv[4] === 'graceful';

@Injectable()
class TestInjectable implements OnApplicationShutdown, BeforeApplicationShutdown {
  beforeApplicationShutdown(signal: string) {
    console.log('beforeApplicationShutdown ' + signal);
  }

  onApplicationShutdown(signal: string) {
    console.log('onApplicationShutdown ' + signal);
  }
}

@Module({
  providers: [TestInjectable],
})
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create<NestBunApplication>(AppModule, new BunAdapter(), {
    logger: false,
  });

  const shutdownOptions = USE_GRACEFUL_EXIT ? { useProcessExit: true } : {};

  if (SIGNAL_TO_LISTEN && (SIGNAL_TO_LISTEN as string) !== 'NONE') {
    app.enableShutdownHooks([SIGNAL_TO_LISTEN], shutdownOptions);
  } else if ((SIGNAL_TO_LISTEN as string) !== 'NONE') {
    app.enableShutdownHooks([], shutdownOptions);
  }

  await app.listen(0);
  process.kill(process.pid, SIGNAL);
}

void bootstrap();
