import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { join } from 'node:path';
import { bootstrap, type TestApp } from './helpers.js';

// Set in beforeAll; the provider below resolves them with what Nest passes to onApplicationShutdown.
let onSignal!: (signal: string) => void;
let signalSeen!: Promise<string>;
// Nest ends a signal-driven shutdown with process.kill(pid, signal). The stub records that call.
let onKill!: (args: unknown[]) => void;
let killed!: Promise<unknown[]>;

@Injectable()
class ShutdownProbe implements OnApplicationShutdown {
  onApplicationShutdown(signal?: string) {
    onSignal(signal ?? '');
  }
}

@Controller()
class ProbeController {
  @Get()
  root() {
    return { ok: true };
  }
}

@Module({ controllers: [ProbeController], providers: [ShutdownProbe] })
class ProbeModule {}

describe('enableShutdownHooks on SIGTERM', () => {
  const realKill = process.kill;
  let t: TestApp | undefined;
  let listenersBefore = 0;
  let emitted = false;

  beforeAll(async () => {
    signalSeen = new Promise((resolve) => (onSignal = resolve));
    killed = new Promise((resolve) => (onKill = resolve));
    process.kill = ((...args: unknown[]) => {
      onKill(args);
      return true;
    }) as typeof process.kill;

    listenersBefore = process.listenerCount('SIGTERM');
    t = await bootstrap(ProbeModule, { configure: (app) => app.enableShutdownHooks() });
  });

  afterAll(async () => {
    if (emitted) {
      // The shutdown is still in flight: wait for its kill call before restoring process.kill,
      // or a late real kill would take down the bun test process. If it never comes, keep the stub.
      const done = await Promise.race([killed.then(() => true), Bun.sleep(5000).then(() => false)]);
      if (done) process.kill = realKill;
    } else {
      process.kill = realKill;
      await t?.close();
    }
  });

  it('runs onApplicationShutdown with the signal, closes the server, then re-sends the signal', async () => {
    // Node passes the signal name to the listener on real delivery; Nest reads it from there.
    emitted = true;
    process.emit('SIGTERM', 'SIGTERM');

    expect(await signalSeen).toBe('SIGTERM');
    expect(await killed).toEqual([process.pid, 'SIGTERM']);
    process.kill = realKill;
    await expect(fetch(t!.url + '/')).rejects.toThrow();
    expect(process.listenerCount('SIGTERM')).toBe(listenersBefore);
  });
});

// Ported from integration/hooks/e2e/enable-shutdown-hook.spec.ts (Nest v12.6.3, MIT). Each case runs the app in a
// child process that signals itself; the script is passed by absolute path (Bun.spawn ignores a runtime PATH).
const MAIN = join(import.meta.dir, 'official/enable-shutdown-hooks-main.ts');

function runMain(...args: string[]) {
  const result = Bun.spawnSync([process.execPath, MAIN, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 15000,
  });
  return { out: result.stdout.toString(), exitCode: result.exitCode };
}

describe('enableShutdownHooks in a child process', () => {
  it('calls the hooks for any shutdown signal when none are listed', () => {
    const calls = runMain('SIGHUP')
      .out.split('\n')
      .map((c) => c.trim());
    expect(calls[0]).toBe('beforeApplicationShutdown SIGHUP');
    expect(calls[1]).toBe('onApplicationShutdown SIGHUP');
  });

  it('calls the hooks for a specific shutdown signal', () => {
    const calls = runMain('SIGINT', 'SIGINT')
      .out.split('\n')
      .map((c) => c.trim());
    expect(calls[0]).toBe('beforeApplicationShutdown SIGINT');
    expect(calls[1]).toBe('onApplicationShutdown SIGINT');
  });

  it('ignores system signals which are not specified', () => {
    expect(runMain('SIGINT', 'SIGHUP').out.trim()).toBe('');
  });

  it('ignores system signals if enableShutdownHooks was not called', () => {
    expect(runMain('SIGINT', 'NONE').out.trim()).toBe('');
  });

  it('calls the hooks and exits cleanly with the useProcessExit option', () => {
    const { out, exitCode } = runMain('SIGHUP', 'SIGHUP', 'graceful');
    const calls = out.split('\n').map((c) => c.trim());
    expect(calls[0]).toBe('beforeApplicationShutdown SIGHUP');
    expect(calls[1]).toBe('onApplicationShutdown SIGHUP');
    expect(exitCode).toBe(0);
  });
});
