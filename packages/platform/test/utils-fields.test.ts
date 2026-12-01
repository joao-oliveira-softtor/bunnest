import { describe, expect, it } from 'bun:test';
import {
  addLeadingSlash,
  isFunction,
  loadQs,
  lookupType,
  negotiateRedirectType as negotiate,
  parseBytes,
  stripEndSlash,
} from '../src/utils.js';

// Pure helpers, called directly: no request exposes a single operator of them on its own.
describe('utils helpers', () => {
  it('isFunction tells functions from other values', () => {
    expect(isFunction(() => 1)).toBe(true);
    expect(isFunction('fn')).toBe(false);
  });

  it('addLeadingSlash prefixes only a path that lacks one', () => {
    expect(addLeadingSlash('a')).toBe('/a');
    expect(addLeadingSlash('/a')).toBe('/a');
    expect(addLeadingSlash('')).toBe('');
  });

  it('stripEndSlash drops one trailing slash and nothing else', () => {
    expect(stripEndSlash('/a/')).toBe('/a');
    expect(stripEndSlash('/a')).toBe('/a');
  });

  it('lookupType accepts a leading dot', () => {
    expect(lookupType('.json')).toBe('application/json');
    expect(lookupType('JSON')).toBe('application/json');
    expect(lookupType('nope')).toBe('application/octet-stream');
  });

  it('parseBytes reads numbers, units and rejects garbage', () => {
    expect(parseBytes(123, 1)).toBe(123);
    expect(parseBytes('2kb', 1)).toBe(2048);
    expect(parseBytes('1.5mb', 1)).toBe(1572864);
    expect(parseBytes(undefined, 7)).toBe(7);
    expect(() => parseBytes('abc', 1)).toThrow('Invalid byte size: abc');
  });
});

describe('negotiateRedirectType', () => {
  const cases: [string | undefined, string | undefined][] = [
    [undefined, 'text/plain'],
    ['*/*', 'text/plain'],
    ['image/png', undefined],
    ['image/*', undefined],
    ['text/foo', undefined],
    ['text/html', 'text/html'],
    ['TEXT/HTML', 'text/html'],
    ['text/*', 'text/plain'],
    ['foo, text/html', 'text/html'],
    // parameters: a part without "=" is ignored, "=x" is a parameter with an empty name
    ['text/html;foo', 'text/html'],
    ['text/html;=x', undefined],
    ['text/html;level=1', undefined],
    ['text/html;x=a', undefined],
    ['text/html;x=*', 'text/html'],
    ['text/html;x=', 'text/html'],
    // quality
    ['text/html;q=0', undefined],
    ['text/plain;q=0.5, text/html', 'text/html'],
    ['text/plain, text/html;q=0.5', 'text/plain'],
    // specificity beats the order of the header
    ['text/*, text/html', 'text/html'],
    ['text/*, text/plain', 'text/plain'],
    // a parameter makes a range more specific, so its lower q applies
    ['text/plain;q=0.8, text/html, text/html;x=*;q=0.5', 'text/plain'],
    // same specificity: the later, lower q does not replace; a more specific range does
    ['text/plain;q=0.8, text/html, text/html;q=0.5', 'text/html'],
    ['text/plain;q=0.8, text/*, text/html;q=0.5', 'text/plain'],
    // header order, then the later of two equal ranges
    ['text/html, text/plain', 'text/html'],
    ['text/plain, text/html', 'text/plain'],
    ['text/html, text/plain, text/html', 'text/plain'],
  ];
  it.each(cases)('Accept %p -> %p', (accept, expected) => {
    expect(negotiate(accept)).toBe(expected);
  });
});

describe('loadQs', () => {
  const thrown = (fn: () => unknown): unknown => {
    try {
      fn();
    } catch (e) {
      return e;
    }
    return 'no throw';
  };

  it('returns what the loader returns', () => {
    expect(loadQs('x', () => 'qs')).toBe('qs');
  });

  it.each(['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND'])('explains a missing qs (%s)', (code) => {
    const cause = Object.assign(new Error('gone'), { code });
    const error = thrown(() =>
      loadQs('extended', () => {
        throw cause;
      }),
    ) as Error;
    expect(error.message).toBe('extended needs the "qs" package: bun add qs');
    expect(error.cause).toBe(cause);
  });

  it.each([new Error('boom'), null, undefined])('rethrows any other error as is (%p)', (cause) => {
    const error = thrown(() =>
      loadQs('x', () => {
        throw cause;
      }),
    );
    expect(error).toBe(cause === undefined ? undefined : cause);
  });
});
