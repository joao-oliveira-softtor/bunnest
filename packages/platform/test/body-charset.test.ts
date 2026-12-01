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

    it('should reject a defaultCharset other than utf-8 or iso-8859-1', async () => {
      t = await bootstrap(BodyParsersModule); // only so that afterEach has an app to close
      expect(() => createBodyParser('urlencoded', { defaultCharset: 'utf-16' })).toThrow(
        new TypeError('option defaultCharset must be either utf-8 or iso-8859-1'),
      );
    });
  });
});
