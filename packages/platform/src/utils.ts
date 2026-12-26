export const isNil = (v: unknown): v is null | undefined => v === null || v === undefined;
export const isObject = (v: unknown): v is object => !isNil(v) && typeof v === 'object';
export const isFunction = (v: unknown): v is Function => typeof v === 'function';
export const isString = (v: unknown): v is string => typeof v === 'string';

export const addLeadingSlash = (path?: string): string =>
  path ? (path.charAt(0) !== '/' ? `/${path}` : path) : '';

export const stripEndSlash = (path: string): string =>
  path.endsWith('/') ? path.slice(0, -1) : path;

/** Express 5's "simple" query parser: repeated keys become arrays, no nesting. */
export function parseQuery(search: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  if (!search || search === '?') return out;
  // Nothing to decode: split by hand, which costs a fraction of URLSearchParams.
  if (PLAIN_QUERY.test(search)) {
    for (const pair of (search[0] === '?' ? search.slice(1) : search).split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      if (eq === -1) addPair(out, pair, '');
      else addPair(out, pair.slice(0, eq), pair.slice(eq + 1));
    }
    return out;
  }
  for (const [key, value] of new URLSearchParams(search)) addPair(out, key, value);
  return out;
}

/** No percent-escape, no `+`, ASCII only. */
const PLAIN_QUERY = /^[\x20-\x24\x26-\x2a\x2c-\x7e]*$/;

export function addPair(out: Record<string, string | string[]>, key: string, value: string): void {
  const existing = Object.hasOwn(out, key) ? out[key] : undefined;
  if (existing === undefined) out[key] = value;
  else if (Array.isArray(existing)) existing.push(value);
  else out[key] = [existing, value];
}

const CHARSET_TYPES = /^(text\/|application\/(json|javascript|xml|.*\+json|.*\+xml))/i;

const MEMO_ENTRIES = 256;
const MEMO_KEY_LENGTH = 100;

/** Remembers results for the few short strings an app keeps using. Bounded: a key may be user input. */
export function memoize<T>(compute: (key: string) => T): (key: string) => T {
  const cache = new Map<string, T>();
  return (key) => {
    let value = cache.get(key);
    if (value === undefined) {
      value = compute(key);
      if (cache.size < MEMO_ENTRIES && key.length <= MEMO_KEY_LENGTH) cache.set(key, value);
    }
    return value;
  };
}

/** Express adds `charset=utf-8` to text-like content types that lack one. */
export const normalizeContentType = memoize((value: string): string => {
  if (/;\s*charset=/i.test(value)) return value;
  return CHARSET_TYPES.test(value) ? `${value}; charset=utf-8` : value;
});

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

interface AcceptSpec {
  type: string;
  subtype: string;
  params: Record<string, string>;
  q: number;
  o: number;
}

// Transcribed from negotiator (lib/mediaType.js, Copyright 2012 Isaac Z. Schlueter, 2014 Federico
// Romero, 2014-2015 Douglas Christopher Wilson; MIT) for the two types a redirect note can take.
// shortcut: entries are split on every comma and an entry that does not parse is skipped, where
// negotiator reads quoted parameter values whole and throws; upgrade if quoted commas matter.
function parseAccept(accept: string): AcceptSpec[] {
  const specs: AcceptSpec[] = [];
  accept.split(',').forEach((entry, index) => {
    const [rawRange = '', ...parts] = entry.trim().split(';');
    const range = rawRange.trim();
    const slash = range.indexOf('/');
    if (slash === -1) return;
    const params: Record<string, string> = {};
    for (const part of parts) {
      const eq = part.indexOf('=');
      if (eq === -1) continue;
      params[part.slice(0, eq).trim().toLowerCase()] = part
        .slice(eq + 1)
        .trim()
        .replace(/^"(.*)"$/, '$1');
    }
    const q = params.q ? parseFloat(params.q) : 1;
    delete params.q;
    specs.push({
      type: range.slice(0, slash),
      subtype: range.slice(slash + 1),
      params,
      q,
      o: index,
    });
  });
  return specs;
}

function specify(type: string, spec: AcceptSpec, i: number) {
  const [t = '', sub = ''] = type.split('/');
  let s = 0;
  if (spec.type.toLowerCase() === t) s |= 4;
  else if (spec.type !== '*') return null;
  if (spec.subtype.toLowerCase() === sub) s |= 2;
  else if (spec.subtype !== '*') return null;
  const keys = Object.keys(spec.params);
  // the candidates have no parameters, so only a "*" value or an empty one matches
  if (keys.length > 0) {
    if (keys.every((k) => spec.params[k] === '*' || (spec.params[k] || '') === '')) s |= 1;
    else return null;
  }
  return { i, o: spec.o, q: spec.q, s };
}

/**
 * The type `res.redirect()` answers in for an Accept header: what Express's `res.format()` with
 * `text` and `html` picks through `accepts`. Undefined when neither is acceptable.
 */
export function negotiateRedirectType(accept: string | undefined): string | undefined {
  const accepts = parseAccept(accept || '*/*');
  const priorities = REDIRECT_TYPES.map((type, index) => bestSpec(type, index, accepts));
  const best = priorities
    .filter((p) => p.q > 0)
    .sort((a, b) => b.q - a.q || b.s - a.s || a.o - b.o || a.i - b.i)[0];
  return best && REDIRECT_TYPES[best.i];
}

/** The highest-priority `accepts` spec for one type, or the unacceptable default (q 0). */
function bestSpec(type: string, index: number, accepts: ReturnType<typeof parseAccept>) {
  let priority = { i: index, o: -1, q: 0, s: 0 };
  for (const a of accepts) {
    const spec = specify(type, a, index);
    if (spec && (priority.s - spec.s || priority.q - spec.q || priority.o - spec.o) < 0) {
      priority = spec;
    }
  }
  return priority;
}

/** Loads an optional package; a missing one fails with `message`, any other error is rethrown. */
export function loadOptional(pkg: string, message: string, load: (id: string) => any): any {
  try {
    return load(pkg);
  } catch (error: any) {
    if (
      error?.code === 'MODULE_NOT_FOUND' ||
      error?.code === 'ERR_MODULE_NOT_FOUND' ||
      // `bun build` replaces a require() it could not resolve with a throw that has no code
      error?.message === `Cannot require module ${pkg}`
    ) {
      throw new Error(message, { cause: error });
    }
    throw error;
  }
}

// The literal require() lets `bun build --compile` put qs in the executable; inside try/catch, a
// missing qs is not a build error.
function requireQs(): any {
  try {
    return require('qs');
    // oxlint-disable-next-line no-useless-catch
  } catch (error) {
    throw error;
  }
}

/** Loads the optional `qs` package; a missing one fails with the install command. */
export function loadQs(feature: string, load: (id: string) => any = requireQs): any {
  return loadOptional('qs', `${feature} needs the "qs" package: bun add qs`, load);
}
