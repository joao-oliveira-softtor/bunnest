// Copied from https://github.com/nestjs/nest/blob/v12.6.3/integration/microservices/src/grpc/grpc.controller.ts (MIT)
// Changes: the two `@Client(...)` properties become clients injected from ClientsModule (MATH_CLIENT, MATH_MULTI_CLIENT)
// and the `customClient` takes its address from `grpcTarget`, because a decorator argument is read at import time,
// before the test has a free port; type annotations and the unused `body` parameter (now `_body`) satisfy the repo's
// lint and strict typecheck.
import { Body, Controller, HttpCode, Inject, Post, Query } from '@nestjs/common';
import {
  type ClientGrpc,
  ClientGrpcProxy,
  GrpcAlreadyExistsException,
  GrpcMethod,
  GrpcStreamCall,
  GrpcStreamMethod,
  RpcException,
} from '@nestjs/microservices';
import { join } from 'path';
import { catchError, from, mergeMap, Observable, of } from 'rxjs';

export const grpcTarget = { url: '127.0.0.1:0' };

class ErrorHandlingProxy extends ClientGrpcProxy {
  serializeError(err: any) {
    return new RpcException(err);
  }
}

@Controller()
export class GrpcController {
  private readonly customClient: ClientGrpc;
  constructor(
    @Inject('MATH_CLIENT') private readonly client: ClientGrpc,
    @Inject('MATH_MULTI_CLIENT') private readonly clientMulti: ClientGrpc,
  ) {
    this.customClient = new ErrorHandlingProxy({
      url: grpcTarget.url,
      package: 'math',
      protoPath: join(import.meta.dirname, 'math.proto'),
    });
  }

  @Post('sum')
  @HttpCode(200)
  call(@Body() data: number[]): Observable<number> {
    const svc = this.client.getService<any>('Math');
    return svc.sum({ data });
  }

  // Test that getService generate both lower and uppercase method
  @Post('upperMethod/sum')
  @HttpCode(200)
  callWithOptions(@Body() data: number[]): Observable<number> {
    const svc = this.client.getService<any>('Math');
    return svc.Sum({ data });
  }

  @GrpcMethod('Math')
  async sum({ data }: { data: number[] }): Promise<any> {
    return of({
      result: data.reduce((a: number, b: number) => a + b),
    });
  }

  @GrpcStreamMethod('Math')
  async sumStream(messages: Observable<any>): Promise<any> {
    return new Promise<any>((resolve, reject) => {
      messages.subscribe({
        next: (msg) => {
          resolve({
            result: msg.data.reduce((a: number, b: number) => a + b),
          });
        },
        error: (err) => {
          reject(err as Error);
        },
      });
    });
  }

  @GrpcStreamCall('Math')
  async sumStreamPass(stream: any) {
    stream.on('data', (msg: any) => {
      stream.write({ result: msg.data.reduce((a: number, b: number) => a + b) });
    });
  }

  @GrpcMethod('Math')
  async divide(request: { dividend: number; divisor: number }): Promise<any> {
    if (request.divisor === 0) {
      throw new RpcException({
        code: 3,
        message: 'dividing by 0 is not possible',
      });
    }
    return {
      result: request.dividend / request.divisor,
    };
  }

  @GrpcMethod('Math')
  async alreadyExists(): Promise<any> {
    throw new GrpcAlreadyExistsException('email already exists');
  }

  // contrived example meant to show when an error is encountered, like dividing by zero, the
  // application does not crash and the error is returned appropriately to the client
  @GrpcMethod('Math', 'StreamDivide')
  streamDivide({ data }: { data: { dividend: number; divisor: number }[] }): Observable<any> {
    return from(data).pipe(mergeMap((request) => this.divide(request)));
  }

  @GrpcMethod('Math2')
  async sum2({ data }: { data: number[] }): Promise<any> {
    return of({
      result: data.reduce((a: number, b: number) => a + b),
    });
  }

  @Post('multi/sum')
  @HttpCode(200)
  callMultiSum(@Body() data: number[]): Observable<number> {
    const svc = this.clientMulti.getService<any>('Math');
    return svc.sum({ data });
  }

  @Post('multi/sum2')
  @HttpCode(200)
  callMultiSum2(@Body() data: number[]): Observable<number> {
    const svc = this.clientMulti.getService<any>('Math2');
    return svc.sum2({ data });
  }

  @GrpcMethod('Math')
  streamLargeMessages(_req: unknown, _meta: unknown) {
    // Send 1000 messages of >1MB each relatively fast
    // This should be enough to trigger backpressure issues
    // while writing to the socket.
    return new Observable((subscriber) => {
      let n = 0;
      const interval = setInterval(() => {
        // We'll be checking the ids. The `data` is just to make the
        // message large enough to trigger backpressure issues.
        subscriber.next({ id: n++, data: 'a'.repeat(1024 * 1024) });
        if (n === 1000) {
          subscriber.complete();
        }
      }, 0);
      return () => {
        clearInterval(interval);
      };
    });
  }

  @Post('error')
  @HttpCode(200)
  serializeError(
    @Query('client') query: 'custom' | 'standard' = 'standard',
    @Body() _body: Record<string, any>,
  ): Observable<boolean> {
    const client = query === 'custom' ? this.customClient : this.client;
    const svc = client.getService<any>('Math');

    const errorDivideRequest = {
      dividend: 1,
      divisor: 0,
    };
    return svc.divide(errorDivideRequest).pipe(
      catchError((err) => {
        return of(err instanceof RpcException);
      }),
    );
  }
}
