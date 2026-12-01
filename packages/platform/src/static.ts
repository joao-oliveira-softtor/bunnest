import type { Stats } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { RequestHandler } from './router.js';
import { sendStat, toSeconds } from './send.js';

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

/** Serves a directory with `Bun.file()`; a small `serve-static` for the Bun adapter. */
export function serveStatic(root: string, options: StaticOptions = {}): RequestHandler {
  const rootDir = resolve(root);
  const prefix = normalizePrefix(options.prefix);
  const index = options.index === undefined ? 'index.html' : options.index;
  const fallthrough = options.fallthrough ?? true;
  const redirect = options.redirect ?? true;
  const useEtag = options.etag ?? true;
  const useLastModified = options.lastModified ?? true;
  const dotfiles = options.dotfiles ?? 'ignore';
  toSeconds(options.maxAge); // reject an invalid maxAge when mounting, not on the first request

  return async function staticHandler(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();

    let pathname = req.path;
    if (prefix) {
      if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return next();
      pathname = pathname.slice(prefix.length) || '/';
    }

    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return fallthrough ? next() : res.status(400).type('txt').send('Bad Request');
    }
    if (decoded.includes('\0'))
      return fallthrough ? next() : res.status(400).type('txt').send('Bad Request');

    const segments = decoded.split('/');
    if (dotfiles !== 'allow' && segments.some((s) => s.length > 1 && s.startsWith('.'))) {
      if (dotfiles === 'deny') return res.status(403).type('txt').send('Forbidden');
      return next();
    }

    // Separate from sendFile's checks: static falls through with next(); sendFile raises errors and checks the absolute path.
    let filePath = normalize(join(rootDir, decoded));
    if (filePath !== rootDir && !filePath.startsWith(rootDir + sep)) return next();

    let info = await statSafe(filePath);
    if (!info && !extname(filePath) && !decoded.endsWith('/')) {
      for (const ext of options.extensions ?? []) {
        const candidate = `${filePath}.${ext}`;
        const found = await statSafe(candidate);
        if (found && !found.isDirectory()) {
          filePath = candidate;
          info = found;
          break;
        }
      }
    }
    if (info?.isDirectory()) {
      if (!index) return next();
      if (redirect && !req.path.endsWith('/')) {
        return res.redirect(
          301,
          `${req.path.replace(/^\/{2,}/, '/')}/${req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''}`,
        );
      }
      filePath = join(filePath, index);
      info = await statSafe(filePath);
    }
    if (!info || !info.isFile()) {
      return fallthrough ? next() : res.status(404).type('txt').send('Not Found');
    }

    options.setHeaders?.(res, filePath, info);
    const sent = sendStat(req, res, filePath, info, {
      etag: useEtag,
      lastModified: useLastModified,
      acceptRanges: options.acceptRanges,
      maxAge: options.maxAge,
      immutable: options.immutable,
    });
    if (!sent) res.status(416).end();
  };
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
