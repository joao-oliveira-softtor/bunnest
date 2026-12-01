import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Module } from '@nestjs/common';
import { bootstrap, type TestApp } from './helpers.js';

let openGate!: () => void;
const gate = new Promise<void>((resolve) => (openGate = resolve));

@Controller()
class C {
  @Get('response')
  response() {
    return new Response('hello', {
      headers: { 'content-type': 'text/x-custom', 'content-length': '5' },
    });
  }
  @Get('text')
  text() {
    return new Response('hello', { headers: { 'content-type': 'text/x-custom' } });
  }
  @Get('generator')
  async *generator() {
    yield 'first';
    await gate;
    yield 'second';
  }
}
@Module({ controllers: [C] })
class M {}

describe('handlers returning a Response or a generator', () => {
  let t: TestApp;
  beforeAll(async () => (t = await bootstrap(M)));
  afterAll(() => t.close());

  it('answers HEAD with the headers of the Response and no body', async () => {
    const res = await t.fetch('/response', { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe('5');
    expect(await res.text()).toBe('');
  });

  it('adds the charset to a text Content-Type like Express res.set', async () => {
    const res = await t.fetch('/text');
    expect(res.headers.get('content-type')).toBe('text/x-custom; charset=utf-8');
  });

  it('delivers the first chunk of a generator before it finishes', async () => {
    const res = await t.fetch('/generator');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const first = await reader.read();
    expect(decoder.decode(first.value)).toBe('first');
    openGate();
    const second = await reader.read();
    expect(decoder.decode(second.value)).toBe('second');
  });
});
