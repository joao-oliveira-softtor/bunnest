import { HttpError, parseFailed } from './errors.js';
import { hasBody, headerOf, mime, typeMatches, type BunRequest } from './request.js';
import { PASSES, type RequestHandler } from './router.js';
import { addPair, loadQs, parseBytes, parseQuery } from './utils.js';

export type ParserType = 'json' | 'urlencoded' | 'text' | 'raw';

export interface BodyParserOptions {
  /** Max body size, e.g. `'100kb'` or bytes. Default `100kb` (Express parity). */
  limit?: number | string;
  /** Content types to parse; defaults depend on the parser. */
  type?: string | string[] | ((req: BunRequest) => boolean);
  /** Expose the unparsed bytes as `req.rawBody` (Nest's `rawBody: true`). */
  rawBody?: boolean;
  /** JSON only: accept only objects and arrays at the top level. Default `true`. */
  strict?: boolean;
  /**
   * Text and urlencoded: charset to use when the request has none. Default `utf-8`. For
   * urlencoded it must be `utf-8` or `iso-8859-1`. JSON always defaults to `utf-8`.
   */
  defaultCharset?: string;
  /**
   * Urlencoded only: a `utf8=` pair in the body (`%E2%9C%93` for utf-8, `%26%2310003%3B` for
   * iso-8859-1) picks the charset, and the pair is left out of the result.
   */
  charsetSentinel?: boolean;
  /** Urlencoded only, iso-8859-1 bodies: turn `&#N;` into the character with code `N`. */
  interpretNumericEntities?: boolean;
  /** Urlencoded only: max `&`-separated pairs; more answer `413`. Default `1000`. */
  parameterLimit?: number;
  /**
   * Urlencoded only: nest `a[b]=1` into `{ a: { b: '1' } }` with the optional `qs` package
   * (`bun add qs`), as Express' `extended` mode. Default `false`: flat, no `qs`.
   */
  extended?: boolean;
}

const DEFAULT_TYPES: Record<ParserType, string[]> = {
  json: ['application/json', '+json'],
  urlencoded: ['application/x-www-form-urlencoded'],
  text: ['text/plain'],
  raw: ['application/octet-stream'],
};

const DEFAULT_LIMIT = 100 * 1024;

interface ParserConfig {
  kind: ParserType;
  options: BodyParserOptions;
  limit: number;
  strict: boolean;
  defaultCharset: string;
  parameterLimit: number;
  qs: any;
}

function defaultCharsetOf(kind: ParserType, options: BodyParserOptions): string {
  const charset = kind === 'json' ? 'utf-8' : (options.defaultCharset?.toLowerCase() ?? 'utf-8');
  if (kind === 'urlencoded' && !isFormCharset(charset)) {
    throw new TypeError('option defaultCharset must be either utf-8 or iso-8859-1');
  }
  return charset;
}

function parameterLimitOf(kind: ParserType, options: BodyParserOptions): number {
  let parameterLimit = PARAMETER_LIMIT;
  if (kind === 'urlencoded' && options.parameterLimit !== undefined) {
    parameterLimit = options.parameterLimit;
    // Global isNaN/isFinite coerce, as body-parser does: '2' works, 'abc' throws
    if (isNaN(parameterLimit) || parameterLimit < 1)
      throw new TypeError('option parameterLimit must be a positive number');
    if (isFinite(parameterLimit)) parameterLimit |= 0;
  }
  return parameterLimit;
}

/** Rejected before the body is read, as body-parser does. */
function checkCharset(kind: ParserType, charset: string): void {
  const bad =
    kind === 'json'
      ? !charset.startsWith('utf-')
      : kind === 'urlencoded' && !isFormCharset(charset);
  if (bad) throw unsupportedCharset(charset);
}

async function parseRequest(c: ParserConfig, req: BunRequest, next: (err?: any) => void) {
  try {
    const charset = charsetOf(headerOf(req, 'content-type')) || c.defaultCharset;
    checkCharset(c.kind, charset);
    if (c.kind === 'json' && charset === 'utf-8' && !c.options.rawBody && isSized(req)) {
      req.body = parseJson(await readText(req, c.limit), c.strict);
      return next();
    }
    const bytes = await readBody(req, c.limit);
    if (c.options.rawBody) req.rawBody = Buffer.from(bytes);
    req.body = decode(c.kind, bytes, charset, c.strict, c.options, c.parameterLimit, c.qs);
    next();
  } catch (error) {
    next(error);
  }
}

const passes = (req: BunRequest): boolean => req.body !== undefined || !hasBody(req);

export function createBodyParser(
  kind: ParserType,
  options: BodyParserOptions = {},
  load?: (id: string) => any,
): RequestHandler {
  const config: ParserConfig = {
    kind,
    options,
    limit: parseBytes(options.limit, DEFAULT_LIMIT),
    strict: options.strict ?? true,
    defaultCharset: defaultCharsetOf(kind, options),
    parameterLimit: parameterLimitOf(kind, options),
    qs:
      kind === 'urlencoded' && options.extended
        ? loadQs("useBodyParser('urlencoded', { extended: true })", load)
        : undefined,
  };
  const matches = typeMatcher(options.type ?? DEFAULT_TYPES[kind]);
  // Plain function: early exits call next() without creating a promise.
  const parser: RequestHandler = (req, _res, next) => {
    if (passes(req) || req.bodyUsed || !matches(req)) return next();
    return parseRequest(config, req, next);
  };
  Object.defineProperty(parser, PASSES, { value: passes });
  Object.defineProperty(parser, 'name', { value: `${kind}Parser` });
  return parser;
}

function isFormCharset(charset: string): boolean {
  return charset === 'utf-8' || charset === 'iso-8859-1';
}

function unsupportedCharset(charset: string): HttpError {
  return new HttpError(
    415,
    `unsupported charset "${charset.toUpperCase()}"`,
    'charset.unsupported',
  );
}

const latin1 = (bytes: Uint8Array) =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');

/** Like iconv-lite (body-parser): the byte order mark, else the more likely of the two orders. */
function utf16Encoding(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return likelierUtf16Order(bytes);
}

function likelierUtf16Order(bytes: Uint8Array): string {
  let le = 0;
  let be = 0;
  for (let i = 0; i < Math.min(bytes.length - 1, 200); i += 2) {
    if (bytes[i] === 0 && bytes[i + 1] !== 0) be++;
    if (bytes[i] !== 0 && bytes[i + 1] === 0) le++;
  }
  return be > le ? 'utf-16be' : 'utf-16le';
}

// Never `fatal`: a bad byte becomes U+FFFD. latin1 is done by hand because TextDecoder maps
// iso-8859-1 to windows-1252.
function decodeText(bytes: Uint8Array, charset: string): string {
  switch (charset) {
    case 'iso-8859-1':
    case 'latin1':
    case 'us-ascii':
    case 'ascii':
      return latin1(bytes);
    case 'utf-16':
    case 'utf16':
      return new TextDecoder(utf16Encoding(bytes)).decode(bytes);
  }
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    throw unsupportedCharset(charset);
  }
}

function decode(
  kind: ParserType,
  bytes: Uint8Array,
  charset: string,
  strict: boolean,
  options: BodyParserOptions,
  parameterLimit: number,
  qs?: any,
): unknown {
  if (kind === 'raw') return Buffer.from(bytes);
  if (kind === 'urlencoded') return decodeForm(bytes, charset, options, parameterLimit, qs);
  const text = decodeText(bytes, charset);
  switch (kind) {
    case 'text':
      return text;
    case 'json':
      return parseJson(text, strict);
  }
}

function parseJson(text: string, strict: boolean): unknown {
  if (text.length === 0) return {};
  if (strict) {
    const code = text.charCodeAt(0);
    const first = code === 0x7b || code === 0x5b ? text[0] : text.trimStart()[0];
    if (first !== '{' && first !== '[') {
      throw parseFailed(
        new SyntaxError(
          `Unexpected token '${first ?? ''}', "${text.slice(0, 20)}" is not valid JSON`,
        ),
      );
    }
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw parseFailed(error);
  }
}

const tooLarge = () => new HttpError(413, 'request entity too large', 'entity.too.large');

/** The fast path of `readBody`: the body as text, with no copy of its bytes. */
async function readText(req: BunRequest, limit: number): Promise<string> {
  checkDeclaredLength(req, limit);
  const text = await req.native.text();
  // Content-Length understates it on a Request someone rebuilt; a UTF-16 unit is at most 3 bytes
  if (text.length * 3 > limit && Buffer.byteLength(text) > limit) throw tooLarge();
  return text;
}

/** Whether Bun's HTTP server enforces the declared `Content-Length`: not so for `adapter.fetch()`. */
function isSized(req: BunRequest): boolean {
  return req['server'] !== null && headerOf(req, 'content-length') !== undefined;
}

function checkDeclaredLength(req: BunRequest, limit: number): void {
  if (Number(headerOf(req, 'content-length')) > limit) throw tooLarge();
}

/**
 * Reads the body up to `limit` bytes. With a `Content-Length` we use Bun's
 * fast `arrayBuffer()` path; chunked bodies stream through a reader so we
 * can abort as soon as the limit is exceeded.
 */
export async function readBody(req: BunRequest, limit: number): Promise<Uint8Array> {
  if (headerOf(req, 'content-length') !== undefined) {
    checkDeclaredLength(req, limit);
    const buf = new Uint8Array(await req.native.arrayBuffer());
    if (buf.byteLength > limit) throw tooLarge();
    return buf;
  }
  const body = req.native.body;
  if (!body) return new Uint8Array(0);

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > limit) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function typeMatcher(
  type: string | string[] | ((req: BunRequest) => boolean),
): (req: BunRequest) => boolean {
  if (typeof type === 'function') return type;
  const types = Array.isArray(type) ? type : [type];
  return (req) => {
    const actual = mime(headerOf(req, 'content-type'));
    return !!actual && types.some((t) => typeMatches(actual, t));
  };
}

const PARAMETER = /;\s*([^\s=;]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/g;

/** The first `charset` parameter, lower case; a quoted value is one token. Empty counts as none. */
function charsetOf(contentType: string | undefined): string | undefined {
  if (!contentType?.includes(';')) return undefined;
  for (const [, name, value] of contentType.matchAll(PARAMETER)) {
    if (name!.toLowerCase() !== 'charset') continue;
    return value!
      .replace(/^"(.*)"$/, (_, v: string) => v.replace(/\\(.)/g, '$1'))
      .trim()
      .toLowerCase();
  }
}

const UTF8_SENTINEL = 'utf8=%E2%9C%93';
const ISO_SENTINEL = 'utf8=%26%2310003%3B';

const PARAMETER_LIMIT = 1000;

function checkParameterCount(bytes: Uint8Array, parameterLimit: number): void {
  // As body-parser: count '&' (0x26) before parsing, so the sentinel pair counts too
  let count = 1;
  for (let at = bytes.indexOf(0x26); at !== -1; at = bytes.indexOf(0x26, at + 1)) {
    if (++count > parameterLimit)
      throw new HttpError(413, 'too many parameters', 'parameters.too.many');
  }
}

/** Finds the `utf8=` pair: the charset it names (else `charset`) and the text without it. */
function takeSentinel(text: string, charset: string): [string, string] {
  const pairs = text.split('&');
  const at = pairs.findIndex((pair) => pair.startsWith('utf8='));
  if (at === -1) return [text, charset];
  if (pairs[at] === UTF8_SENTINEL) charset = 'utf-8';
  else if (pairs[at] === ISO_SENTINEL) charset = 'iso-8859-1';
  pairs.splice(at, 1);
  return [pairs.join('&'), charset];
}

const unescapeLatin1 = (part: string) =>
  part
    .replace(/\+/g, ' ')
    .replace(/%[0-9a-f]{2}/gi, (hex) => String.fromCharCode(parseInt(hex.slice(1), 16)));

// As qs: entities only in values
const numericEntities = (value: string) =>
  value.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));

function addLatin1Pair(
  out: Record<string, string | string[]>,
  pair: string,
  entities: boolean | undefined,
): void {
  const eq = pair.indexOf('=');
  const key = unescapeLatin1(eq === -1 ? pair : pair.slice(0, eq));
  let value = eq === -1 ? '' : unescapeLatin1(pair.slice(eq + 1));
  if (eq !== -1 && entities) value = numericEntities(value);
  addPair(out, key, value);
}

function parseLatin1Form(text: string, entities: boolean | undefined) {
  const out: Record<string, string | string[]> = {};
  for (const pair of text.split('&')) {
    if (pair) addLatin1Pair(out, pair, entities);
  }
  return out;
}

function decodeForm(
  bytes: Uint8Array,
  charset: string,
  options: BodyParserOptions,
  parameterLimit: number,
  qs?: any,
): unknown {
  checkParameterCount(bytes, parameterLimit);
  if (qs) return nestForm(qs, bytes, charset, options, parameterLimit);
  if (!options.charsetSentinel && charset === 'utf-8')
    return parseQuery(decodeText(bytes, charset));
  // The sentinel is ASCII, so it is found in the bytes read as latin1 whatever the charset
  let text = latin1(bytes);
  if (options.charsetSentinel) [text, charset] = takeSentinel(text, charset);
  if (charset === 'utf-8') return parseQuery(decodeText(Buffer.from(text, 'latin1'), charset));
  return parseLatin1Form(text, options.interpretNumericEntities);
}

/** body-parser's extended mode: `qs` with the same options, depth 32 and a 400 past it. */
function nestForm(
  qs: any,
  bytes: Uint8Array,
  charset: string,
  options: BodyParserOptions,
  parameterLimit: number,
): unknown {
  const text = charset === 'utf-8' ? decodeText(bytes, charset) : latin1(bytes);
  if (!text.length) return {};
  try {
    return qs.parse(text, {
      allowPrototypes: true,
      arrayLimit: Math.max(100, text.split('&').length),
      depth: 32,
      charsetSentinel: options.charsetSentinel,
      interpretNumericEntities: options.interpretNumericEntities,
      charset,
      parameterLimit,
      strictDepth: true,
    });
  } catch (error) {
    if (error instanceof RangeError)
      throw new HttpError(400, 'The input exceeded the depth', 'querystring.parse.rangeError');
    throw error;
  }
}
