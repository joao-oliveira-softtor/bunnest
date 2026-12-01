// Helpers to run scenarios ported from the NestJS integration suite
// (https://github.com/nestjs/nest/tree/v12.6.3/integration, MIT) against BunAdapter.
import 'reflect-metadata';
import type { NestApplicationOptions, Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { get, request as httpRequest, type Agent, type IncomingHttpHeaders } from 'node:http';
import * as net from 'node:net';
import type { MicroserviceOptions } from '@nestjs/microservices';
import type { NestHybridApplicationOptions } from '@nestjs/common';
import { BunAdapter, type NestBunApplication } from '../../src/index.js';
import { bootstrap, type TestApp } from '../helpers.js';

export async function createApp(
  module: Type<unknown>,
  setup?: (app: NestBunApplication) => unknown,
  options: NestApplicationOptions = {},
): Promise<NestBunApplication> {
  const app = await NestFactory.create<NestBunApplication>(module, new BunAdapter(), {
    logger: false,
    ...options,
  });
  await setup?.(app);
  await app.listen(0, '127.0.0.1');
  return app;
}

/** vitest's `vi.waitFor`: retries `check` until it stops throwing. */
export async function waitFor(check: () => unknown, timeout = 1000): Promise<void> {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await Bun.sleep(10);
    }
  }
}

export const sleep = (ms: number) => Bun.sleep(ms);

export interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
  // Whether the client got the whole response, as told by how it ended
  complete: boolean;
}

export function send(
  baseUrl: string,
  path: string,
  options: { method?: string; agent?: Agent; headers?: Record<string, string> } = {},
  body?: string,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${baseUrl}${path}`, options, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (text += chunk));
      res.on('close', () =>
        resolve({ status: res.statusCode!, headers: res.headers, text, complete: res.complete }),
      );
      res.on('error', () => undefined);
    });
    // Bun's client also fails the request when a started response is cut; Node only aborts the response
    req.on('error', (err) => {
      if (!(req as { res?: unknown }).res) reject(err);
    });
    req.end(body);
  });
}

/** Starts a request and leaves when the client has the response headers, or right after sending it. */
export function sendAndLeave(baseUrl: string, path: string, leaveWhen: 'headers' | 'sent') {
  return new Promise<void>((resolve, reject) => {
    const req = get(`${baseUrl}${path}`, (res) => {
      res.on('error', () => undefined);
      req.destroy();
      resolve();
    });
    req.on('error', (err) => {
      if (!req.destroyed) reject(err);
    });
    if (leaveWhen === 'sent') {
      req.once('finish', () =>
        setTimeout(() => {
          req.destroy();
          resolve();
        }, 30),
      );
    }
  });
}

/** Opens a GET and returns a function that drops the socket, like a client going away. */
export function startRequest(baseUrl: string, path: string): () => void {
  const req = get(`${baseUrl}${path}`, (res) => res.resume());
  // as the official utils.ts: only the reset that leaving causes is expected
  req.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code !== 'ECONNRESET' && !req.destroyed) throw err;
  });
  return () => req.destroy();
}

/** Opens a GET, waits `ms`, then disconnects. */
export async function requestAndAbort(baseUrl: string, path: string, ms: number): Promise<void> {
  const abort = startRequest(baseUrl, path);
  await Bun.sleep(ms);
  abort();
}

/** Polls a boolean predicate; resolves `true` once it holds, throws after `timeout` ms. */
export async function pollUntil(predicate: () => boolean, timeout = 1000): Promise<true> {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeout}ms`);
    await Bun.sleep(5);
  }
  return true;
}

/** A port the OS just freed: unlike a random pick, it is outside what open sockets hold. */
export async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/**
 * Boots `module` with a microservice on a free port. `onPort` runs before bootstrap, so targets are set
 * before provider factories read them. Retries once on a busy port (grpc-js words a failed bind "No address added").
 */
export async function startHybrid(
  module: Parameters<typeof bootstrap>[0],
  microservice: (port: number) => MicroserviceOptions,
  onPort?: (port: number) => void,
  extra: {
    configure?: (app: NestBunApplication) => unknown;
    hybrid?: NestHybridApplicationOptions;
  } = {},
): Promise<TestApp> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const p = await freePort();
    onPort?.(p);
    const started: { app?: NestBunApplication } = {};
    try {
      return await bootstrap(module, {
        configure: async (app) => {
          started.app = app;
          await extra.configure?.(app);
          app.connectMicroservice(microservice(p), extra.hybrid);
          await app.startAllMicroservices();
        },
      });
    } catch (err) {
      await started.app?.close();
      if (!/EADDRINUSE|No address added/.test(String(err))) throw err;
      lastErr = err;
    }
  }
  throw lastErr;
}
