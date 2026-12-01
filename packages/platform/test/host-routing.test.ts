import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, HostParam, Module } from '@nestjs/common';
import { bootstrap, type TestApp } from './helpers.js';

@Controller({ host: ':tenant.example.com', path: 'whoami' })
class WhoamiController {
  @Get()
  whoami(@HostParam('tenant') tenant: string) {
    return tenant;
  }
}
@Module({ controllers: [WhoamiController] })
class WhoamiModule {}

describe('host-based routing', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(WhoamiModule);
  });
  afterAll(() => t.close());

  it('matches the host param with and without a port in the Host header', async () => {
    const plain = await t.fetch('/whoami', { headers: { Host: 'acme.example.com' } });
    expect(plain.status).toBe(200);
    expect(await plain.text()).toBe('acme');

    const withPort = await t.fetch('/whoami', { headers: { Host: 'acme.example.com:3000' } });
    expect(withPort.status).toBe(200);
    expect(await withPort.text()).toBe('acme');
  });

  it('returns 404 when the host does not match the pattern', async () => {
    const r = await t.fetch('/whoami', { headers: { Host: 'other.test' } });
    expect(r.status).toBe(404);
  });
});
