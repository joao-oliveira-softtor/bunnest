import type { Stats } from 'node:fs';
import { basename } from 'node:path';
import type { BunRequest } from './request.js';
import type { BunResponse } from './response.js';

export interface SendOptions {
  etag?: boolean;
  lastModified?: boolean;
  acceptRanges?: boolean;
  /** `Cache-Control` is sent when `maxAge` is set, unless this is `false`. */
  cacheControl?: boolean;
  /** `Cache-Control: max-age` in **milliseconds** (Express parity) or a string like `1d`. */
  maxAge?: number | string;
  immutable?: boolean;
}

/**
 * Headers, 304/206/416 and the body for a file that was already found.
 * User headers must be set before; each header here is only set when absent.
 * Returns `false` (nothing sent) when the `Range` cannot be satisfied.
 */
export function sendStat(
  req: BunRequest,
  res: BunResponse,
  path: string,
  info: Stats,
  options: SendOptions,
): boolean {
  const file = Bun.file(path);
  const setIfAbsent = (name: string, value: string) => {
    if (!res.hasHeader(name)) res.setHeader(name, value);
  };
  const maxAge = toSeconds(options.maxAge);
  if (options.acceptRanges !== false) setIfAbsent('Accept-Ranges', 'bytes');
  if (options.cacheControl !== false && maxAge !== undefined) {
    setIfAbsent(
      'Cache-Control',
      `public, max-age=${maxAge}${options.immutable ? ', immutable' : ''}`,
    );
  }
  if (options.lastModified !== false)
    setIfAbsent('Last-Modified', new Date(info.mtimeMs).toUTCString());
  if (options.etag !== false) {
    setIfAbsent('ETag', `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`);
  }
  if (!res.hasHeader('Content-Type') && file.type) {
    res.setHeader('Content-Type', file.type.replace(';charset=', '; charset='));
  }

  const etag = res.getHeader('ETag') as string | undefined;
  const lastModified = res.getHeader('Last-Modified') as string | undefined;
  // Infinity: without a Last-Modified header, If-Modified-Since never matches.
  const modifiedMs = lastModified ? Date.parse(lastModified) : Infinity;
  if (isFresh(req.headers, etag, modifiedMs)) {
    res.removeHeader('Content-Length');
    res.removeHeader('Content-Type');
    res.status(304).end();
    return true;
  }

  const range = options.acceptRanges !== false ? req.headers.range : undefined;
  if (
    range &&
    /^ *bytes=/.test(range) &&
    rangeIsFresh(req.headers['if-range'], etag, lastModified)
  ) {
    const parsed = parseRange(info.size, range);
    if (parsed === 'unsatisfiable') {
      res.setHeader('Content-Range', `bytes */${info.size}`);
      res.removeHeader('Content-Type');
      res.removeHeader('Content-Length');
      return false;
    }
    if (parsed) {
      const [start, end] = parsed;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${info.size}`);
      res.removeHeader('Content-Length');
      res.sendBunFile(file.slice(start, end + 1));
      return true;
    }
  }
  res.sendBunFile(file, options.acceptRanges === false && !!req.headers.range);
  return true;
}

/** `If-Range` as in `send`: an entity tag must match, a date must not be older than Last-Modified. */
function rangeIsFresh(
  ifRange: string | undefined,
  etag: string | undefined,
  lastModified: string | undefined,
): boolean {
  if (!ifRange) return true;
  if (ifRange.includes('"')) return !!etag && ifRange.includes(etag);
  return !!lastModified && Date.parse(lastModified) <= Date.parse(ifRange);
}

/** One valid range, `'unsatisfiable'`, or `undefined` (malformed or several: send the whole file). */
// shortcut: several ranges are not served as multipart, upgrade if a client needs it.
function parseRange(size: number, header: string): [number, number] | 'unsatisfiable' | undefined {
  const m = /^\s*bytes=\s*(\d*)\s*-\s*(\d*)\s*$/.exec(header);
  if (!m || (!m[1] && !m[2])) return undefined;
  let start: number;
  let end: number;
  if (!m[1]) {
    start = Math.max(size - Number(m[2]), 0);
    end = size - 1;
    if (Number(m[2]) === 0) return 'unsatisfiable';
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (m[2] && Number(m[2]) < start) return undefined;
  }
  return start >= size ? 'unsatisfiable' : [start, end];
}

/** `Content-Disposition: attachment` as the `content-disposition` package builds it. */
export function contentDisposition(filename: string): string {
  const name = basename(filename);
  const quote = (v: string) => v.replace(/(["\\])/g, '\\$1');
  if (!/[^\x20-\x7e]/.test(name)) return `attachment; filename="${quote(name)}"`;
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${quote(name.replace(/[^\x20-\x7e]/g, '?'))}"; filename*=UTF-8''${encoded}`;
}

export function toSeconds(maxAge: number | string | undefined): number | undefined {
  if (maxAge === undefined) return undefined;
  if (typeof maxAge === 'number') return Math.floor(maxAge / 1000);
  const m = /^(\d+)\s*(ms|s|m|h|d|w|y)?$/i.exec(maxAge.trim());
  if (!m) throw new TypeError(`Invalid maxAge: ${maxAge}`);
  const n = Number(m[1]);
  const unit = (m[2] ?? 'ms').toLowerCase();
  const seconds = {
    ms: n / 1000,
    s: n,
    m: n * 60,
    h: n * 3600,
    d: n * 86400,
    w: n * 604800,
    y: n * 31557600,
  }[unit]!;
  return Math.floor(seconds);
}

export function isFresh(
  headers: Record<string, string>,
  etag: string | undefined,
  mtimeMs: number,
): boolean {
  const noneMatch = headers['if-none-match'];
  if (noneMatch && etag) {
    return noneMatch.split(',').some((t) => t.trim() === etag || t.trim() === '*');
  }
  const since = headers['if-modified-since'];
  if (since) {
    const t = Date.parse(since);
    return !Number.isNaN(t) && Math.floor(mtimeMs / 1000) * 1000 <= t;
  }
  return false;
}
