import { stat } from 'node:fs/promises';
import { join, normalize, resolve, sep } from 'node:path';
import type { RequestHandler } from './router.js';
import { isFresh, toSeconds } from './send.js';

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
  /** Extra headers, or a function to set them per file. */
  setHeaders?: (res: import('./response.js').BunResponse, path: string) => void;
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
  const maxAgeSeconds = toSeconds(options.maxAge);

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

    let filePath = normalize(join(rootDir, decoded));
    if (filePath !== rootDir && !filePath.startsWith(rootDir + sep)) return next();

    let info = await statSafe(filePath);
    if (info?.isDirectory()) {
      if (!index) return next();
      if (redirect && !req.path.endsWith('/')) {
        return res.redirect(
          301,
          `${req.path}/${req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''}`,
        );
      }
      filePath = join(filePath, index);
      info = await statSafe(filePath);
    }
    if (!info || !info.isFile()) {
      return fallthrough ? next() : res.status(404).type('txt').send('Not Found');
    }

    const file = Bun.file(filePath);
    const etag = useEtag
      ? `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`
      : undefined;
    const lastModified = useLastModified ? new Date(info.mtimeMs).toUTCString() : undefined;

    if (etag) res.setHeader('ETag', etag);
    if (lastModified) res.setHeader('Last-Modified', lastModified);
    if (maxAgeSeconds !== undefined) {
      res.setHeader(
        'Cache-Control',
        `public, max-age=${maxAgeSeconds}${options.immutable ? ', immutable' : ''}`,
      );
    }
    options.setHeaders?.(res, filePath);

    if (isFresh(req.headers, etag, info.mtimeMs)) {
      res.removeHeader('Content-Length');
      return res.status(304).end();
    }

    res.sendBunFile(file);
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
