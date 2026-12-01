// Copied from https://github.com/nestjs/nest/blob/v12.6.3/integration/microservices/src/grpc-advanced/advanced.grpc.controller.ts (MIT)
// Changes: the `@Client(...)` property becomes the client ORDERS_CLIENT injected from ClientsModule, with its address
// taken from `ordersTarget` (a decorator argument is read at import time, before the test has a free port).
// `find`'s `{ id }` parameter became `_req`, the unused `msg` parameters are underscored and `join` is dropped (unused
// once the `@Client` property is gone), all for the repo's lint.
import { Metadata } from '@grpc/grpc-js';
import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import {
  type ClientGrpc,
  GrpcMethod,
  GrpcStreamCall,
  GrpcStreamMethod,
} from '@nestjs/microservices';
import { Observable, of, ReplaySubject, Subject } from 'rxjs';

export const ordersTarget = { url: '127.0.0.1:0' };

@Controller()
export class AdvancedGrpcController {
  constructor(@Inject('ORDERS_CLIENT') private readonly client: ClientGrpc) {}

  /**
   * HTTP Proxy entry for support non-stream find method
   * @param id
   */
  @Post()
  @HttpCode(200)
  call(@Body() id: number): Observable<number> {
    const svc = this.client.getService<any>('OrderService');
    return svc.find({ id });
  }

  /**
   * HTTP Proxy entry for support client-side stream find method
   * @param id
   */
  @Post('client-streaming')
  @HttpCode(200)
  stream(): Observable<number> {
    const svc = this.client.getService<any>('OrderService');
    const upstream = new ReplaySubject();
    upstream.next({
      id: 1,
      itemTypes: [1],
      shipmentType: {
        from: 'test',
        to: 'test1',
        carrier: 'test-carrier',
      },
    });
    upstream.complete();
    return svc.streamReq(upstream);
  }

  /**
   * GRPC stub for Find method
   * @param id
   */
  @GrpcMethod('orders.OrderService')
  async find(_req: { id: number }): Promise<any> {
    return of({
      id: 1,
      itemTypes: [1],
      shipmentType: {
        from: 'test',
        to: 'test1',
        carrier: 'test-carrier',
      },
    });
  }

  /**
   * GRPC stub implementation for sync stream method
   * @param messages
   */
  @GrpcStreamMethod('orders.OrderService')
  async sync(messages: Observable<any>, metadata: Metadata, call: any): Promise<any> {
    // Set Set-Cookie from Metadata
    const srvMetadata = new Metadata();
    srvMetadata.add('Set-Cookie', 'test_cookie=abcd');
    call.sendMetadata(srvMetadata);

    const s = new Subject();
    const o = s.asObservable();
    messages.subscribe((_msg) => {
      s.next({
        id: 1,
        itemTypes: [1],
        shipmentType: {
          from: 'test',
          to: 'test1',
          carrier: 'test-carrier',
        },
      });
    });
    return o;
  }

  /**
   * GRPC stub implementation for syncCall stream method (implemented through call)
   * @param stream
   */
  @GrpcStreamCall('orders.OrderService')
  async syncCall(stream: any) {
    stream.on('data', (_msg: any) => {
      stream.write({
        id: 1,
        itemTypes: [1],
        shipmentType: {
          from: 'test',
          to: 'test1',
          carrier: 'test-carrier',
        },
      });
    });
  }

  @GrpcStreamMethod('orders.OrderService')
  async streamReq(messages: Observable<any>): Promise<any> {
    const s = new Subject();
    const o = s.asObservable();
    messages.subscribe({
      next: () => {
        s.next({
          id: 1,
          itemTypes: [1],
          shipmentType: {
            from: 'test',
            to: 'test1',
            carrier: 'test-carrier',
          },
        });
      },
      complete: () => s.complete(),
    });
    return o;
  }

  @GrpcStreamCall('orders.OrderService')
  async streamReqCall(stream: any, callback: Function) {
    stream.on('data', (_msg: any) => {
      // process msg
    });
    stream.on('end', () => {
      callback(null, {
        id: 1,
        itemTypes: [1],
        shipmentType: {
          from: 'test',
          to: 'test1',
          carrier: 'test-carrier',
        },
      });
    });
  }
}
