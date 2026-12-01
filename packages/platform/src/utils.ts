export const isNil = (v: unknown): v is null | undefined => v === null || v === undefined;
export const isObject = (v: unknown): v is object => !isNil(v) && typeof v === 'object';
export const isFunction = (v: unknown): v is Function => typeof v === 'function';
export const isString = (v: unknown): v is string => typeof v === 'string';

export const addLeadingSlash = (path?: string): string =>
  path ? (path.charAt(0) !== '/' ? `/${path}` : path) : '';

export const stripEndSlash = (path: string): string =>
  path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;

/** Express 5's "simple" query parser: repeated keys become arrays, no nesting. */
export function parseQuery(search: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  if (!search || search === '?') return out;
  const params = new URLSearchParams(search);
  for (const [key, value] of params) {
    const existing = Object.hasOwn(out, key) ? out[key] : undefined;
    if (existing === undefined) out[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else out[key] = [existing, value];
  }
  return out;
}

const CHARSET_TYPES = /^(text\/|application\/(json|javascript|xml|.*\+json|.*\+xml))/i;

/** Express adds `charset=utf-8` to text-like content types that lack one. */
export function normalizeContentType(value: string): string {
  if (/;\s*charset=/i.test(value)) return value;
  return CHARSET_TYPES.test(value) ? `${value}; charset=utf-8` : value;
}

const SHORT_TYPES: Record<string, string> = {
  html: 'text/html',
  htm: 'text/html',
  text: 'text/plain',
  txt: 'text/plain',
  json: 'application/json',
  js: 'application/javascript',
  css: 'text/css',
  xml: 'application/xml',
  bin: 'application/octet-stream',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  csv: 'text/csv',
};

/** `res.type('json')` → `application/json`; full types pass through. */
export function lookupType(type: string): string {
  if (type.includes('/')) return type;
  const ext = type.startsWith('.') ? type.slice(1) : type;
  return SHORT_TYPES[ext.toLowerCase()] ?? 'application/octet-stream';
}

export const STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  303: 'See Other',
  304: 'Not Modified',
  307: 'Temporary Redirect',
  308: 'Permanent Redirect',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  413: 'Payload Too Large',
  415: 'Unsupported Media Type',
  416: 'Range Not Satisfiable',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  501: 'Not Implemented',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
};

export const statusText = (code: number): string => STATUS_TEXT[code] ?? String(code);

/** Parse a byte-size string like `100kb`, `5mb`, or a number of bytes. */
export function parseBytes(value: number | string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value === 'number') return value;
  const m = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb|tb|pb)?$/i.exec(value.trim());
  if (!m) throw new TypeError(`Invalid byte size: ${value}`);
  const n = parseFloat(m[1]!);
  const unit = (m[2] ?? 'b').toLowerCase();
  const mult = 1024 ** ['b', 'kb', 'mb', 'gb', 'tb', 'pb'].indexOf(unit);
  return Math.floor(n * mult);
}

export function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}

const REDIRECT_TYPES = ['text/plain', 'text/html'];

/**
 * The type `res.redirect()` answers in for an Accept header, as Express's `res.format()`
 * with `text` and `html` (the `accepts` package): highest q, then the most specific range
 * (exact type, `type/*`, `*\/*`), then the order in the header, then the candidate order.
 * Undefined: neither. A range with a parameter other than q, or a q that is not > 0, never matches.
 */
export function negotiateRedirectType(accept: string | undefined): string | undefined {
  const entries = (accept === undefined ? '*/*' : accept).split(',').map((part, index) => {
    const [range = '', ...params] = part.trim().toLowerCase().split(';');
    let q = 1;
    let extra = false;
    for (const p of params) {
      const [key, value = ''] = p.split('=').map((x) => x.trim());
      if (key === 'q') {
        q = parseFloat(value);
        break;
      }
      extra = true;
    }
    return { range: range.trim(), q, extra, index };
  });
  const specificity = (range: string, type: string) =>
    range === type ? 6 : range === `${type.split('/')[0]}/*` ? 4 : range === '*/*' ? 0 : -1;
  return REDIRECT_TYPES.map((type, order) => {
    const hit = entries
      .map((e) => ({ ...e, s: e.extra ? -1 : specificity(e.range, type) }))
      .filter((e) => e.s >= 0 && e.q > 0)
      .sort((a, b) => b.s - a.s || b.q - a.q || a.index - b.index)[0];
    return { type, order, hit };
  })
    .filter((c) => c.hit)
    .sort(
      (a, b) =>
        b.hit!.q - a.hit!.q ||
        b.hit!.s - a.hit!.s ||
        a.hit!.index - b.hit!.index ||
        a.order - b.order,
    )[0]?.type;
}
