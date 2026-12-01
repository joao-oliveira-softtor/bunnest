import {
  InternalServerErrorException,
  VERSION_NEUTRAL,
  VersioningType,
  type VersioningOptions,
} from '@nestjs/common';
import type { VersionValue } from '@nestjs/common/internal';
import type { BunRequest } from './request.js';
import type { BunResponse } from './response.js';
import type { NextFunction } from './router.js';
import { isString, isNil } from './utils.js';

type Handler = (req: BunRequest, res: BunResponse, next: NextFunction) => unknown;

/** Same logic as the Express adapter: wrap the handler so non-matching versions fall through. */
export function applyVersionFilter(
  handler: Function,
  version: VersionValue,
  versioningOptions: VersioningOptions,
): Handler {
  const callNext = (_req: BunRequest, _res: BunResponse, next?: NextFunction) => {
    if (!next)
      throw new InternalServerErrorException('HTTP adapter does not support filtering on version');
    return next();
  };
  const run = (req: BunRequest, res: BunResponse, next: NextFunction) => handler(req, res, next);

  if (version === VERSION_NEUTRAL || versioningOptions.type === VersioningType.URI) {
    return run;
  }

  if (versioningOptions.type === VersioningType.CUSTOM) {
    return (req, res, next) => {
      const extracted = versioningOptions.extractor(req);
      if (Array.isArray(version)) {
        if (Array.isArray(extracted) && version.some((v) => extracted.includes(v as string)))
          return run(req, res, next);
        if (isString(extracted) && (version as string[]).includes(extracted))
          return run(req, res, next);
      } else if (isString(version)) {
        if (Array.isArray(extracted) && extracted.includes(version)) return run(req, res, next);
        if (isString(extracted) && version === extracted) return run(req, res, next);
      }
      return callNext(req, res, next);
    };
  }

  if (versioningOptions.type === VersioningType.MEDIA_TYPE) {
    return (req, res, next) => {
      const headerVersion = getMediaTypeVersion(req.headers['accept'], versioningOptions.key);
      if (headerVersion === undefined) {
        if (Array.isArray(version) && version.includes(VERSION_NEUTRAL)) return run(req, res, next);
      } else {
        if (Array.isArray(version) && version.includes(headerVersion as string))
          return run(req, res, next);
        if (isString(version) && version === headerVersion) return run(req, res, next);
      }
      return callNext(req, res, next);
    };
  }

  if (versioningOptions.type === VersioningType.HEADER) {
    return (req, res, next) => {
      const headerVersion = req.headers[versioningOptions.header.toLowerCase()];
      if (isNil(headerVersion)) {
        if (Array.isArray(version) && version.includes(VERSION_NEUTRAL)) return run(req, res, next);
      } else {
        if (Array.isArray(version) && version.includes(headerVersion)) return run(req, res, next);
        if (isString(version) && version === headerVersion) return run(req, res, next);
      }
      return callNext(req, res, next);
    };
  }

  throw new Error('Unsupported versioning options');
}

/** Splits a header value at `separator` outside quoted strings (`@nestjs/platform-express` 12.6.3). */
function splitOutsideQuotes(value: string, separator: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let isQuoted = false;
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    // A quoted-pair consumes the next character, including an escaped quote.
    if (isQuoted && character === '\\') index++;
    else if (character === '"') isQuoted = !isQuoted;
    else if (character === separator && !isQuoted) {
      parts.push(value.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}

/**
 * Version carried by an `Accept` header (`2` for `application/json;v=2` with the `v=` key), as Express reads it:
 * any parameter of any media range, first match wins, quoted values unescaped.
 */
function getMediaTypeVersion(accept: string | undefined, key: string): string | undefined {
  for (const mediaRange of accept === undefined ? [] : splitOutsideQuotes(accept, ',')) {
    const [, ...parameters] = splitOutsideQuotes(mediaRange, ';');
    for (const parameter of parameters) {
      const trimmed = parameter.trim();
      if (!trimmed.startsWith(key)) continue;
      const version = trimmed.slice(key.length);
      if (version.startsWith('"') && version.endsWith('"'))
        return version.slice(1, -1).replace(/\\([\s\S])/g, '$1');
      return version;
    }
  }
  return undefined;
}
