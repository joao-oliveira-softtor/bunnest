import { afterEach, describe, expect, it } from 'bun:test';
import { Body, Controller, Module, Post } from '@nestjs/common';
import { createBodyParser, type BodyParserOptions, type ParserType } from '../src/body-parser.js';
import { bootstrap, type TestApp } from './helpers.js';

// Ported from nestjs/nest integration/http-adapters/e2e/body-parsers.spec.ts (Express variant).
@Controller()
class EchoController {
  @Post('echo')
  echo(@Body() body: unknown) {
    return typeof body === 'string' ? body : JSON.stringify(body ?? null);
  }
}
@Module({ controllers: [EchoController] })
class BodyParsersModule {}

describe('body charsets', () => {
  let t: TestApp;
  afterEach(() => t.close());

  const post = (contentType: string, body: string | Uint8Array) =>
    t.fetch('/echo', {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: body as BodyInit,
    });
  const text = async (contentType: string, body: string | Uint8Array) =>
    (await post(contentType, body)).text();
  const latin1 = (s: string) => Buffer.from(s, 'latin1');
  const useParser = (type: ParserType, options?: BodyParserOptions) =>
    bootstrap(BodyParsersModule, {
      app: { bodyParser: false },
      configure: (app) => app.useBodyParser(type, options),
    });

  describe('charsets', () => {
    const boot = async () => {
      t = await bootstrap(BodyParsersModule, { configure: (app) => app.useBodyParser('text') });
    };

    it('should read the charset of a Content-Type with a trailing ";"', async () => {
      await boot();
      expect(
        await text('application/x-www-form-urlencoded; charset=iso-8859-1;', latin1('a=café')),
      ).toBe('{"a":"café"}');
      expect(await text('text/plain; charset=iso-8859-1;', latin1('café'))).toBe('café');
    });

    it('should take the first of two charset parameters', async () => {
      await boot();
      expect(await text('text/plain; charset=iso-8859-1; charset=utf-8', latin1('café'))).toBe(
        'café',
      );
    });

    it.each([
      'text/plain; CHARSET=ISO-8859-1',
      'text/plain; charset = iso-8859-1',
      'text/plain;charset="iso-8859-1"',
    ])(
      'should read the upper-case, spaced or quoted charset parameter (%s)',
      async (contentType) => {
        await boot();
        expect(await text(contentType, latin1('café'))).toBe('café');
      },
    );

    it('should match the media type case-insensitively', async () => {
      await boot();
      expect(await text('Application/JSON', '{"a":1}')).toBe('{"a":1}');
    });

    it('should read JSON in any utf-* charset', async () => {
      await boot();
      expect(
        await text('application/json; charset=utf-16le', Buffer.from('{"a":"é"}', 'utf16le')),
      ).toBe('{"a":"é"}');
    });

    it('should pick the byte order of "utf-16" from the byte order mark, or else the content', async () => {
      await boot();
      const ct = 'text/plain; charset=utf-16';
      expect(await text(ct, Buffer.from([0xfe, 0xff, 0, 0x68, 0, 0x69]))).toBe('hi');
      expect(await text(ct, Buffer.from([0, 0x68, 0, 0x69]))).toBe('hi');
    });

    it.each([
      ['application/json; charset=iso-8859-1', 'ISO-8859-1'],
      ['application/x-www-form-urlencoded; charset=utf-16', 'UTF-16'],
      ['text/plain; charset=x-unknown', 'X-UNKNOWN'],
    ])('should answer an unsupported charset (%s) with 415', async (contentType, charset) => {
      await boot();
      const res = await post(contentType, 'a=1');
      expect(res.status).toBe(415);
      expect(await res.json()).toMatchObject({
        statusCode: 415,
        message: `unsupported charset "${charset}"`,
      });
    });

    it('should read a JSON body with an invalid UTF-8 byte as U+FFFD', async () => {
      await boot();
      const bytes = Buffer.concat([Buffer.from('{"a":"x'), Buffer.from([0xff]), Buffer.from('"}')]);
      expect(await text('application/json', bytes)).toBe('{"a":"x�"}');
    });

    it('should use the default charset for an empty charset parameter', async () => {
      await boot();
      expect(await text('text/plain; charset=', 'café')).toBe('café');
    });

    it('should not read a "charset=" inside the quoted value of another parameter', async () => {
      await boot();
      expect(await text('text/plain; foo="x;charset=iso-8859-1"', 'café')).toBe('café');
    });

    it('should read 0x80 in iso-8859-1 as U+0080, not as windows-1252', async () => {
      await boot();
      expect(await text('text/plain; charset=iso-8859-1', Buffer.from([0x80]))).toBe('\u0080');
    });

    it('should answer 413 before 415 for a text body over the limit', async () => {
      t = await bootstrap(BodyParsersModule, {
        app: { bodyParser: false },
        configure: (app) => app.useBodyParser('text', { limit: 2 }),
      });
      expect((await post('text/plain; charset=x-unknown', 'abcdef')).status).toBe(413);
    });
  });

  it('should answer 413 and 415 with exactly {statusCode, message}', async () => {
    t = await useParser('json', { limit: 10 });
    expect(await (await post('application/json', '{"a":"xxxxxxxxxx"}')).json()).toEqual({
      statusCode: 413,
      message: 'request entity too large',
    });
    expect(await (await post('application/json; charset=iso-8859-1', 'a=1')).json()).toEqual({
      statusCode: 415,
      message: 'unsupported charset "ISO-8859-1"',
    });
  });

  describe('limits', () => {
    it.each([Infinity, '1tb', '2PB'])('should accept the limit %s', async (limit) => {
      t = await useParser('json', { limit });
      const res = await post('application/json', JSON.stringify({ data: 'x'.repeat(200 * 1024) }));
      expect(res.status).toBe(201);
    });

    it('should answer a body over the limit with 413', async () => {
      t = await useParser('json', { limit: 10 });
      const res = await post('application/json', '{"a":"xxxxxxxxxx"}');
      expect(res.status).toBe(413);
      expect(await res.json()).toMatchObject({
        statusCode: 413,
        message: 'request entity too large',
      });
    });
  });

  describe('urlencoded charset options', () => {
    const form = 'application/x-www-form-urlencoded';

    it('should decode a body without a charset with defaultCharset', async () => {
      t = await useParser('urlencoded', { defaultCharset: 'iso-8859-1' });
      expect(await text(form, latin1('a=café&b=caf%E9'))).toBe('{"a":"café","b":"café"}');
    });

    it('should pick the charset from a "utf8" sentinel with charsetSentinel', async () => {
      t = await useParser('urlencoded', { defaultCharset: 'iso-8859-1', charsetSentinel: true });
      expect(await text(form, 'utf8=%E2%9C%93&a=caf%C3%A9')).toBe('{"a":"café"}');
    });

    it('should pick iso-8859-1 from the other sentinel, and drop the pair', async () => {
      t = await useParser('urlencoded', { charsetSentinel: true });
      expect(await text(form, 'utf8=%26%2310003%3B&a=caf%E9&a=%2B+x')).toBe('{"a":["café","+ x"]}');
    });

    it('should decode numeric entities with interpretNumericEntities', async () => {
      t = await useParser('urlencoded', {
        defaultCharset: 'iso-8859-1',
        interpretNumericEntities: true,
      });
      expect(await text(form, 'a=%26%239786%3B')).toBe('{"a":"☺"}');
    });

    it('should decode numeric entities in a value with an empty key', async () => {
      t = await useParser('urlencoded', {
        defaultCharset: 'iso-8859-1',
        interpretNumericEntities: true,
      });
      expect(await text(form, '=%26%239786%3B')).toBe('{"":"☺"}');
    });

    it('should keep numeric entities without interpretNumericEntities', async () => {
      t = await useParser('urlencoded', { defaultCharset: 'iso-8859-1' });
      expect(await text(form, 'a=%26%239786%3B')).toBe('{"a":"&#9786;"}');
    });

    it('should read keys named like Object.prototype members as plain keys', async () => {
      t = await useParser('urlencoded', { defaultCharset: 'iso-8859-1' });
      const body = 'constructor=x&toString=y';
      const expected = '{"constructor":"x","toString":"y"}';
      expect(await (await post(form, body)).text()).toBe(expected);
      expect(await (await post(`${form}; charset=utf-8`, body)).text()).toBe(expected);
    });

    describe('parameter limit', () => {
      const pairs = (n: number) => Array.from({ length: n }, (_, i) => `k${i}=v`).join('&');

      it('answers 413 above 1000 pairs, as body-parser', async () => {
        t = await useParser('urlencoded');
        const res = await post(form, pairs(1001));
        expect(res.status).toBe(413);
        expect(await res.json()).toEqual({ statusCode: 413, message: 'too many parameters' });
      });

      it('accepts exactly 1000 pairs', async () => {
        t = await useParser('urlencoded');
        expect((await post(form, pairs(1000))).status).toBe(201);
      });

      it('counts before the charset sentinel is removed', async () => {
        t = await useParser('urlencoded', { charsetSentinel: true });
        expect((await post(form, pairs(1001))).status).toBe(413);
      });
    });

    it('keeps a pair without "=" as a key with an empty value (iso-8859-1)', async () => {
      t = await useParser('urlencoded', { defaultCharset: 'iso-8859-1' });
      expect(await text(form, 'flag&a=1')).toBe('{"flag":"","a":"1"}');
    });

    it('keeps every pair when charsetSentinel finds no "utf8" pair', async () => {
      t = await useParser('urlencoded', { charsetSentinel: true });
      expect(await text(form, 'a=1&b=2')).toBe('{"a":"1","b":"2"}');
    });

    it('accepts a parameterLimit of 1 and answers 413 above it', async () => {
      expect(() => createBodyParser('urlencoded', { parameterLimit: 1 })).not.toThrow();
      t = await useParser('urlencoded', { parameterLimit: 1 });
      expect((await post(form, 'a=1')).status).toBe(201);
      expect((await post(form, 'a=1&b=2')).status).toBe(413);
    });

    it('extended mode reads a utf-8 body as utf-8', async () => {
      t = await useParser('urlencoded', { extended: true });
      expect(await text(form, 'a[b]=café')).toBe('{"a":{"b":"café"}}');
    });
  });

  describe('option defaults and edges', () => {
    it('does not parse anything when type is the empty string', async () => {
      t = await useParser('json', { type: '' });
      expect(await text('application/json', '{"a":1}')).toBe('null');
    });

    it('accepts a top-level scalar with strict: false', async () => {
      t = await useParser('json', { strict: false });
      expect(await text('application/json', '123')).toBe('123');
    });

    it('does not fall back to utf-8 for an empty defaultCharset', async () => {
      t = await useParser('text', { defaultCharset: '' });
      expect((await post('text/plain', 'abc')).status).toBe(415);
    });

    it('quotes the first 20 characters of a rejected strict JSON body', async () => {
      t = await useParser('json');
      const res = await post('application/json', 'xyz'.repeat(10));
      expect(res.status).toBe(400);
      expect((await res.json()).message).toContain(`"${'xyz'.repeat(10).slice(0, 20)}"`);
    });
  });

  describe('utf-16 without a charset hint', () => {
    const boot = async () => {
      t = await useParser('text');
    };
    const utf16 = async (bytes: number[]) =>
      text('text/plain; charset=utf-16', Uint8Array.from(bytes));

    it.each([
      ['a little-endian byte order mark', [0xff, 0xfe, 0x00, 0x61], '愀'],
      ['a big-endian byte order mark', [0xfe, 0xff, 0x61, 0x00], '愀'],
      ['a first byte of ff that is no mark, read as big-endian', [0xff, 0x41, 0x00, 0x42], 'ａB'],
      [
        'a second byte of ff that is no mark, read as little-endian',
        [0x41, 0xff, 0x42, 0x00],
        'ａB',
      ],
      ['no zero byte at all, a tie read as little-endian', [0x41, 0x42, 0x43, 0x44], '䉁䑃'],
      ['an odd length ending in zero, read as little-endian', [0x41, 0x42, 0x00], '䉁�'],
      [
        'more little-endian-looking pairs only by the last one',
        [0x41, 0x42, 0x43, 0x44, 0x45, 0x00],
        '䉁䑃E',
      ],
      ['zero pairs ahead of one big-endian pair', [0, 0, 0, 0, 0, 0x41], '\0\0A'],
      [
        'little-endian pairs that outnumber a big-endian-looking one',
        [0x41, 0x00, 0x42, 0x00, 0x43, 0x00, 0x00, 0x01],
        'ABCĀ',
      ],
      ['a pair of two zero bytes, no sign of big-endian', [0, 0, 0, 0, 0x41, 0], '\0\0A'],
      ['a lone big-endian pair of 0001', [0x00, 0x01], '\u0001'],
      [
        'little-endian pairs with a big-endian pair between them, read by their own bytes',
        [0x41, 0x00, 0x00, 0x41, 0x41, 0x00],
        'A䄀A',
      ],
      [
        'a mix where the zero before the pair decides, read as big-endian',
        [0x41, 0x00, 0x00, 0x61, 0x00, 0x62],
        '䄀ab',
      ],
    ])('detects the order from %s', async (_name, bytes, expected) => {
      await boot();
      expect(await utf16(bytes)).toBe(expected);
    });
  });

  describe('chunked bodies', () => {
    const chunked = (...parts: string[]) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
          controller.close();
        },
      });
    const send = (contentType: string, body: ReadableStream<Uint8Array>) =>
      t.fetch('/echo', {
        method: 'POST',
        headers: { 'content-type': contentType },
        body,
        duplex: 'half',
      } as RequestInit);

    it('joins several chunks, byte for byte', async () => {
      t = await useParser('text');
      expect(await (await send('text/plain', chunked('ab', 'cd', 'ef'))).text()).toBe('abcdef');
    });

    it('reads a single chunk', async () => {
      t = await useParser('text');
      expect(await (await send('text/plain', chunked('abc'))).text()).toBe('abc');
    });

    it('reads a stream with no chunk as an empty body', async () => {
      t = await useParser('text');
      expect(await (await send('text/plain', chunked())).text()).toBe('');
    });

    it('hands an empty buffer to a raw parser for a stream with no chunk', async () => {
      t = await useParser('raw');
      // In-process, so no Content-Length is declared and the body is read as a stream.
      const res = await t.adapter.fetch(
        new Request('http://localhost/echo', {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream' },
          body: chunked(),
          duplex: 'half',
        } as RequestInit),
      );
      expect(res.status).toBe(201);
      expect(await res.text()).toBe('{"type":"Buffer","data":[]}');
    });

    it('accepts a chunked body of exactly the limit and refuses one byte more', async () => {
      t = await useParser('text', { limit: 4 });
      expect(await (await send('text/plain', chunked('ab', 'cd'))).text()).toBe('abcd');
      expect((await send('text/plain', chunked('ab', 'cde'))).status).toBe(413);
    });

    it('accepts a declared body of exactly the limit and refuses one byte more', async () => {
      t = await useParser('text', { limit: 4 });
      expect(await text('text/plain', 'abcd')).toBe('abcd');
      expect((await post('text/plain', 'abcde')).status).toBe(413);
    });

    it('stops reading a chunked body as soon as it is over the limit', async () => {
      t = await useParser('text', { limit: 4 });
      let sent = 0;
      const endless = new ReadableStream<Uint8Array>({
        pull(controller) {
          sent++;
          controller.enqueue(new TextEncoder().encode('xxxxxxxx'));
        },
        cancel() {
          sent = -1;
        },
      });
      const res = await send('text/plain', endless);
      expect(res.status).toBe(413);
      expect(sent).toBe(-1);
    });
  });

  describe('urlencoded option validation', () => {
    it('should reject a defaultCharset other than utf-8 or iso-8859-1', async () => {
      t = await bootstrap(BodyParsersModule); // only so that afterEach has an app to close
      expect(() => createBodyParser('urlencoded', { defaultCharset: 'utf-16' })).toThrow(
        new TypeError('option defaultCharset must be either utf-8 or iso-8859-1'),
      );
    });
  });
});
