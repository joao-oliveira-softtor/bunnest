// Copied from https://github.com/nestjs/nest/tree/v12.6.3/integration/hello-world/src (MIT), merged into one module.
// Change: the hello/host/host-array folders share one file; their per-folder pipes and services get distinct names;
// the unused DTOs are dropped.
import {
  ArgumentMetadata,
  BadRequestException,
  Controller,
  Get,
  Header,
  HostParam,
  Injectable,
  Module,
  Param,
  PipeTransform,
} from '@nestjs/common';
import { Observable, of } from 'rxjs';

@Injectable()
export class HelloService {
  greeting(): string {
    return 'Hello world!';
  }
}

@Injectable()
export class UsersService {
  findById(id: string) {
    return { id };
  }
}

@Injectable()
export class UserByIdPipe implements PipeTransform<string> {
  constructor(private readonly usersService: UsersService) {}

  transform(value: string, _metadata: ArgumentMetadata) {
    return this.usersService.findById(value);
  }
}

@Controller('hello')
export class HelloController {
  constructor(private readonly helloService: HelloService) {}

  @Get()
  @Header('Authorization', 'Bearer')
  greeting(): string {
    return this.helloService.greeting();
  }

  @Get('async')
  async asyncGreeting(): Promise<string> {
    return this.helloService.greeting();
  }

  @Get('stream')
  streamGreeting(): Observable<string> {
    return of(this.helloService.greeting());
  }

  @Get('local-pipe/:id')
  localPipe(
    @Param('id', UserByIdPipe)
    user: any,
  ): any {
    return user;
  }
}

@Module({
  controllers: [HelloController],
  providers: [HelloService, UsersService],
})
export class HelloModule {}

@Injectable()
export class HostService {
  greeting(): string {
    return 'Host Greeting!';
  }
}

@Injectable()
export class HostUsersService {
  findById(id: string) {
    return { id, host: true };
  }
}

@Injectable()
export class HostUserByIdPipe implements PipeTransform<string> {
  constructor(private readonly usersService: HostUsersService) {}

  transform(value: string, _metadata: ArgumentMetadata) {
    return this.usersService.findById(value);
  }
}

@Controller({
  path: 'host',
  host: ':tenant.example.com',
})
export class HostController {
  constructor(private readonly hostService: HostService) {}

  @Get()
  @Header('Authorization', 'Bearer')
  greeting(@HostParam('tenant') tenant: string): string {
    return `${this.hostService.greeting()} tenant=${tenant}`;
  }

  @Get('async')
  async asyncGreeting(@HostParam('tenant') tenant: string): Promise<string> {
    return `${this.hostService.greeting()} tenant=${tenant}`;
  }

  @Get('stream')
  streamGreeting(@HostParam('tenant') tenant: string): Observable<string> {
    return of(`${this.hostService.greeting()} tenant=${tenant}`);
  }

  @Get('local-pipe/:id')
  localPipe(
    @Param('id', HostUserByIdPipe)
    user: any,
    @HostParam('tenant') tenant: string,
  ): any {
    return { ...user, tenant };
  }
}

@Module({
  controllers: [HostController],
  providers: [HostService, HostUsersService],
})
export class HostModule {}

@Injectable()
export class HostArrayService {
  greeting(): string {
    return 'Host Greeting!';
  }
}

@Controller({
  path: 'host-array',
  host: [':tenant.example1.com', ':tenant.example2.com'],
})
export class HostArrayController {
  constructor(private readonly hostService: HostArrayService) {}

  @Get()
  @Header('Authorization', 'Bearer')
  greeting(@HostParam('tenant') tenant: string): string {
    return `${this.hostService.greeting()} tenant=${tenant}`;
  }

  @Get('async')
  async asyncGreeting(@HostParam('tenant') tenant: string): Promise<string> {
    return `${this.hostService.greeting()} tenant=${tenant}`;
  }

  @Get('stream')
  streamGreeting(@HostParam('tenant') tenant: string): Observable<string> {
    return of(`${this.hostService.greeting()} tenant=${tenant}`);
  }

  @Get('local-pipe/:id')
  localPipe(
    @Param('id', HostUserByIdPipe)
    user: any,
    @HostParam('tenant') tenant: string,
  ): any {
    return { ...user, tenant };
  }
}

@Module({
  controllers: [HostArrayController],
  providers: [HostArrayService, HostUsersService],
})
export class HostArrayModule {}

@Controller()
export class ErrorsController {
  @Get('sync')
  synchronous() {
    this.throwError();
  }

  @Get('async')
  async asynchronous() {
    this.throwError();
  }

  @Get('unexpected-error')
  @Header('Content-Type', 'application/pdf')
  unexpectedError() {
    throw new Error();
  }

  @Get('error-with-status-code')
  errorWithStatusCode() {
    throw Object.assign(new Error('forbidden by error instance'), {
      statusCode: 403,
    });
  }

  throwError() {
    throw new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      message: 'Integration test',
    });
  }
}

@Module({
  imports: [HelloModule, HostModule, HostArrayModule],
})
export class AppModule {}
