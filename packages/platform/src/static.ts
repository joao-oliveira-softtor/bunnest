import type { Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { RequestHandler } from './router.js';
import { type SendOptions, sendStat, toSeconds } from './send.js';

export interface StaticOptions {
  /** URL prefix the files are mounted under, e.g. `/public`. */
  prefix?: string;
  /** Directory index file, or `false` to disable. Default `index.html`. */
  index?: string | false;
  /** `Cache-Control: max-age` in **milliseconds** (Express parity) or a string like `1d`. */
  maxAge?: number | string;
  immutable?: boolean;
  /** Serve dotfiles? Default `ignore` (falls through as not found). */
  dotfiles?: 'allow' | 'deny' | 'ignore';
  /** Call `next()` when a file is missing (default) instead of sending 404. */
  fallthrough?: boolean;
  /** Redirect `/dir` to `/dir/` when it is a directory. Default `true`. */
  redirect?: boolean;
  /** Send `ETag` / `Last-Modified` and honor conditional requests. Default `true`. */
  etag?: boolean;
  lastModified?: boolean;
  /** Try `path.ext` for each extension, in order, when a path without one is not found. */
  extensions?: string[];
  /** Extra headers, or a function to set them per file. */
  setHeaders?: (res: import('./response.js').BunResponse, path: string, stat: Stats) => void;
  /** Advertise and honor `Range` requests. Default `true`. */
  acceptRanges?: boolean;
}

type Req = Parameters<RequestHandler>[0];
type Res = Parameters<RequestHandler>[1];
type Next = Parameters<RequestHandler>[2];

/** `serveStatic` options normalized once, at mount time. */
interface StaticConfig {
  rootDir: string;
  prefix: string | null;
  index: string | false;
  fallthrough: boolean;
  redirect: boolean;
  dotfiles: 'allow' | 'deny' | 'ignore';
  extensions: string[];
  /** Called as a method of the user's options, as before the split (`this`). */
  userOptions: StaticOptions;
  sendOptions: SendOptions;
}

/** Serves a directory with `Bun.file()`; a small `serve-static` for the Bun adapter. */
export function serveStatic(root: string, options: StaticOptions = {}): RequestHandler {
  const config = normalizeOptions(root, options);
  toSeconds(options.maxAge); // reject an invalid maxAge when mounting, not on the first request

  return async function staticHandler(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    return handle(req, res, next, config);
  };
}

function normalizeOptions(root: string, options: StaticOptions): StaticConfig {
  return {
    rootDir: resolve(root),
    prefix: normalizePrefix(options.prefix),
    index: options.index === undefined ? 'index.html' : options.index,
    fallthrough: options.fallthrough ?? true,
    redirect: options.redirect ?? true,
    dotfiles: options.dotfiles ?? 'ignore',
    extensions: options.extensions ?? [],
    userOptions: options,
    sendOptions: {
      etag: options.etag ?? true,
      lastModified: options.lastModified ?? true,
      acceptRanges: options.acceptRanges,
      maxAge: options.maxAge,
      immutable: options.immutable,
    },
  };
}

/** Maps the request to a path inside the root, or answers/falls through. */
async function handle(req: Req, res: Res, next: Next, config: StaticConfig) {
  const pathname = stripPrefix(req.path, config.prefix);
  if (pathname === null) return next();

  const decoded = decodePath(pathname);
  if (decoded === null) {
    return config.fallthrough ? next() : res.status(400).type('txt').send('Bad Request');
  }

  const dotfile = dotfileVerdict(decoded, config.dotfiles);
  if (dotfile) return dotfile === 'deny' ? res.status(403).type('txt').send('Forbidden') : next();

  // Separate from sendFile's checks: static falls through with next(); sendFile raises errors and checks the absolute path.
  const filePath = normalize(join(config.rootDir, decoded));
  if (filePath !== config.rootDir && !filePath.startsWith(config.rootDir + sep)) return next();

  return lookup(req, res, next, config, decoded, filePath);
}

/** Stats the path, trying extensions, then sends the file, redirects a directory or falls through. */
async function lookup(
  req: Req,
  res: Res,
  next: Next,
  config: StaticConfig,
  decoded: string,
  filePath: string,
) {
  let info = await statSafe(filePath);
  if (!info) {
    const found = await tryExtensions(filePath, decoded, config.extensions);
    if (found) {
      filePath = found.path;
      info = found.info;
    }
  }
  if (info?.isDirectory()) return serveDirectory(req, res, next, config, filePath);
  return respond(req, res, next, config, filePath, info);
}

async function serveDirectory(req: Req, res: Res, next: Next, config: StaticConfig, dir: string) {
  if (!config.index) return next();
  if (config.redirect && !req.path.endsWith('/')) {
    return res.redirect(
      301,
      `${req.path.replace(/^\/{2,}/, '/')}/${req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''}`,
    );
  }
  const filePath = join(dir, config.index);
  return respond(req, res, next, config, filePath, await statSafe(filePath));
}

function respond(
  req: Req,
  res: Res,
  next: Next,
  config: StaticConfig,
  filePath: string,
  info: Stats | null,
) {
  if (!info || !info.isFile()) {
    return config.fallthrough ? next() : res.status(404).type('txt').send('Not Found');
  }
  config.userOptions.setHeaders?.(res, filePath, info);
  if (!sendStat(req, res, filePath, info, config.sendOptions)) res.status(416).end();
}

/** The path under the mount prefix, or null when the request is outside it. */
function stripPrefix(path: string, prefix: string | null): string | null {
  if (!prefix) return path;
  if (path !== prefix && !path.startsWith(`${prefix}/`)) return null;
  return path.slice(prefix.length) || '/';
}

/** Null when the path is not valid percent-encoding or holds a NUL byte. */
function decodePath(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  return decoded.includes('\0') ? null : decoded;
}

function dotfileVerdict(decoded: string, dotfiles: StaticConfig['dotfiles']) {
  if (dotfiles === 'allow') return null;
  return decoded.split('/').some((s) => s.length > 1 && s.startsWith('.')) ? dotfiles : null;
}

/** For `/about` when only `about.html` exists: the first extension that yields a file. */
async function tryExtensions(filePath: string, decoded: string, extensions: string[]) {
  if (extname(filePath) || decoded.endsWith('/')) return null;
  for (const ext of extensions) {
    const path = `${filePath}.${ext}`;
    const info = await statSafe(path);
    if (info && !info.isDirectory()) return { path, info };
  }
  return null;
}

function normalizePrefix(prefix?: string): string | null {
  if (!prefix || prefix === '/') return null;
  let p = prefix.startsWith('/') ? prefix : `/${prefix}`;
  if (p.endsWith('/')) p = p.slice(0, -1);
  return p;
}

async function statSafe(path: string) {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}
