import {
  BadRequestException,
  HttpException,
  Inject,
  mixin,
  Optional,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
  type Type,
} from '@nestjs/common';
import { isFunction, isNil, isPlainObject } from '@nestjs/common/internal';
import * as coreInternal from '@nestjs/core/internal';
import { catchError, throwError, type MonoTypeOperatorFunction } from 'rxjs';
import { finished } from 'node:stream';
import {
  DEFAULT_FIELD_NAME_LIMITS,
  DEFAULT_PARTS_LIMIT,
  multerExceptions,
  busboyExceptions,
} from './multer.constants.js';
import { MULTER_MODULE_OPTIONS } from '../files.constants.js';
import type { MulterModuleOptions } from '../interfaces/files-upload-module.interface.js';
import type { MulterOptions } from '../interfaces/multer-options.interface.js';
import { loadOptional } from '../../utils.js';
/**
 * Set on a request whose pipes rejected it, by the router of
 * `@nestjs/core` (see `markRejectedByPipes()` there). Read through the
 * registered symbol rather than an import, so this package still loads with
 * a version of `@nestjs/core` that does not set it.
 */
const REJECTED_BY_PIPES = Symbol.for('nestjs:rejected-by-pipes');
function isRejectedByPipes(req: any): boolean {
  if (req?.[REJECTED_BY_PIPES] === true) {
    return true;
  }
  // `@nestjs/core` 12.2.0 keeps the record to itself, so ask its helper too.
  // Read off the namespace, since a named import fails with an older core.
  const core = coreInternal as { isRejectedByPipes?: (req: any) => boolean };
  return core.isRejectedByPipes?.(req) === true;
}
/**
 * Merges module-level (global) multer options with interceptor-level (local)
 * options. `limits` is merged key-by-key rather than replaced outright, so
 * that a route overriding e.g. `limits.fileSize` doesn't silently drop other
 * global limits (such as `limits.files`) it never intended to touch.
 *
 * `limits` may also be a function of the request (multer >= 2.4.0), which
 * can't be merged key-by-key. In that case (or when only one side defines
 * `limits`) the local value wins outright, matching the pre-merge behaviour.
 *
 * A local option or limit set to `null` or `undefined` (e.g. an optional
 * configuration value that is not set) keeps the global value, as if it were
 * not set: to lift a global limit, a route sets it to `Infinity`.
 */
export function mergeMulterOptions(
  options: MulterModuleOptions = {},
  localOptions: MulterOptions = {},
): MulterModuleOptions {
  const merged: MulterModuleOptions = {
    ...options,
    ...withoutNil(localOptions),
  };
  if (isPlainObject(options.limits) && isPlainObject(localOptions.limits)) {
    merged.limits = { ...options.limits, ...withoutNil(localOptions.limits) };
  }
  // `dest` and `storage` both say where files go, and multer prefers
  // `storage`, so a global storage engine would shadow a local `dest`.
  if (localOptions.dest && !localOptions.storage) {
    delete merged.storage;
  }
  return merged;
}
function withoutNil<T extends object>(options: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(options).filter(([, value]) => !isNil(value)),
  ) as Partial<T>;
}
/**
 * Sets the field name limits multer leaves at `Infinity` to
 * `DEFAULT_FIELD_NAME_LIMITS`, and `parts` to `DEFAULT_PARTS_LIMIT`,
 * wherever they are not set. multer only checks a limit that is present in
 * `limits`, so the defaults are added to the object, or to the object a
 * function-valued `limits` returns.
 *
 * `fileFilter` is wrapped as well (see `passErrorToCallback()`).
 */
export function applyDefaultLimits<T extends MulterOptions>(options: T): T {
  const { limits, fileFilter } = options;
  return {
    ...options,
    ...(isFunction(fileFilter) && {
      fileFilter: passErrorToCallback(fileFilter),
    }),
    limits:
      typeof limits === 'function'
        ? (req: any) => withDefaultLimits(limits(req))
        : withDefaultLimits(limits),
  };
}
/**
 * multer calls `fileFilter` from an event of the multipart parser, where
 * nothing catches what it throws: the error would not fail the request but
 * end the process, as would the rejection of an async filter. Either is
 * handed to the filter's callback instead, so that multer fails the request
 * with it, as with `callback(error)`. Once the filter has called back, an
 * error is no longer its decision on the file (multer runs the storage
 * engine from that callback), and is left as it is.
 */
function passErrorToCallback(fileFilter: any) {
  return (req: any, file: any, callback: any) => {
    let calledBack = false;
    const callbackOnce = (error: any, acceptFile?: boolean) => {
      if (!calledBack) {
        calledBack = true;
        callback(error, acceptFile);
      }
    };
    const fail = (error: any) => {
      if (calledBack) {
        throw error;
      }
      // multer takes a falsy error for none.
      callbackOnce(error || new Error(`fileFilter failed: ${String(error)}`), false);
    };
    let result: any;
    try {
      result = fileFilter(req, file, callbackOnce);
    } catch (error) {
      return fail(error);
    }
    if (isFunction(result?.then)) {
      result.then(undefined, fail);
    }
  };
}
function resolveLimit(value: number | null | undefined, defaultValue: number) {
  return value == null || isNaN(value) ? defaultValue : value;
}
function withDefaultLimits(limits: any) {
  return {
    ...limits,
    fieldNestingDepth: resolveLimit(
      limits?.fieldNestingDepth,
      DEFAULT_FIELD_NAME_LIMITS.fieldNestingDepth,
    ),
    fieldArrayIndexLimit: resolveLimit(
      limits?.fieldArrayIndexLimit,
      DEFAULT_FIELD_NAME_LIMITS.fieldArrayIndexLimit,
    ),
    parts: resolveLimit(limits?.parts, DEFAULT_PARTS_LIMIT),
  };
}
/**
 * Runs a multer middleware (e.g. `multer.single()`) over the request, and
 * settles once multer has parsed the body, with multer's error mapped by
 * `transformException()`.
 *
 * The request is destroyed if the response is sent while multer is still
 * receiving the body, e.g. by an interceptor bound earlier that timed out:
 * the route handler would then never run, and nothing would remove what
 * multer goes on to store. multer stops for a destroyed request, and removes
 * the files it stored for it.
 *
 * Once multer is done, the gaps in the arrays of its body are closed (see
 * `closeArrayGaps()`).
 */
type MulterMiddleware = (req: any, res: any, next: (err?: any) => void) => void;

export async function runMulter(middleware: MulterMiddleware, req: any, res: any): Promise<void> {
  let isReceiving = true;
  const stopWatching = onResponseFinished(res, () => {
    if (isReceiving) {
      destroyIncompleteRequest(req);
    }
  });
  try {
    await new Promise<void>((resolve, reject) =>
      middleware(req, res, (err) => (err ? reject(transformException(err)) : resolve())),
    );
  } finally {
    isReceiving = false;
    stopWatching();
  }
  // multer gives a multipart request a body without a prototype, and leaves
  // any other body alone.
  const body = req?.body;
  if (isPrototypeLessObject(body)) {
    closeArrayGaps(body);
  }
}
function destroyIncompleteRequest(req: any): void {
  if (!req?.complete && typeof req?.destroy === 'function') {
    req.destroy();
  }
}
function isPrototypeLessObject(body: unknown): body is object {
  return typeof body === 'object' && body !== null && !Object.getPrototypeOf(body);
}
/**
 * Closes the gaps in the arrays of a multipart body once it is parsed, as
 * `qs` does for a urlencoded body. A field name picks the index its value is
 * stored at (`tags[1000]`), which leaves the indexes before it empty: the
 * array is longer than the number of values sent, and what copies it skips
 * the empty slots (class-transformer does, for `ValidationPipe`), so the
 * array that was validated would not be the one the route handler gets.
 * The order of the values is kept.
 */
export function closeArrayGaps(store: object): void {
  // Not recursive, as `fieldNestingDepth` may be lifted.
  const pending: any[] = [store];
  while (pending.length > 0) {
    const container = pending.pop();
    // The values rather than the indexes up to `length`, so that the work
    // depends on the number of values: `fieldArrayIndexLimit` may be lifted.
    const values = Object.values(container);
    if (Array.isArray(container) && values.length < container.length) {
      values.forEach((value, index) => (container[index] = value));
      container.length = values.length;
    }
    for (const value of values) {
      if (typeof value === 'object' && value !== null) {
        pending.push(value);
      }
    }
  }
}
/**
 * Fails a multipart request whose field names put a `__proto__` key, or a
 * `constructor.prototype` path, in `req.body` (e.g. `__proto__[x]` or
 * `constructor[prototype][x]`), as the NodeAdapter's JSON and urlencoded
 * parsers do by default: a route handler that copies such a body onto
 * another object (`Object.assign()`, a deep merge) would change that
 * object's prototype. multer has no hook to refuse a field name before it
 * appends it, so the body is checked once multer is done, and the files
 * multer stored for the request are removed first.
 */
export async function rejectPrototypePoisoning(storage: any, req: any): Promise<void> {
  const body = req?.body;
  // multer gives a multipart request a body without a prototype, and leaves
  // any other body (checked by its own parser) alone.
  if (!isPrototypeLessObject(body) || !hasPrototypeKey(body)) {
    return;
  }
  await removeStoredFiles(storage, req);
  throw new BadRequestException(multerExceptions.INVALID_FIELD_NAME);
}
/**
 * Whether the store holds a `__proto__` key, or a `constructor` one whose
 * value has a `prototype` key, at any depth: the two shapes that set a
 * prototype when the body is copied onto another object, as
 * `Object.assign()` copies an own `__proto__` key through the setter of
 * `Object.prototype`. The same shapes fail for platform-node, which scans
 * with `secure-json-parse`.
 */
function hasPrototypeKey(store: object): boolean {
  // Not recursive, as `fieldNestingDepth` may be lifted.
  const pending: any[] = [store];
  while (pending.length > 0) {
    const container = pending.pop();
    if (hasProtoKey(container) || hasConstructorPrototypeKey(container)) {
      return true;
    }
    // The values rather than the indexes up to `length`, so that the work
    // depends on the number of values: `fieldArrayIndexLimit` may be lifted.
    for (const value of Object.values(container)) {
      if (typeof value === 'object' && value !== null) {
        pending.push(value);
      }
    }
  }
  return false;
}
function hasProtoKey(container: object): boolean {
  return Object.prototype.hasOwnProperty.call(container, '__proto__');
}
function hasConstructorPrototypeKey(container: any): boolean {
  return (
    Object.prototype.hasOwnProperty.call(container, 'constructor') &&
    typeof container.constructor === 'object' &&
    container.constructor !== null &&
    Object.prototype.hasOwnProperty.call(container.constructor, 'prototype')
  );
}
function removeStoredFiles(storage: any, req: any) {
  return Promise.all(
    storedFiles(req).map(
      (file) =>
        new Promise<void>((resolve) => {
          try {
            storage._removeFile(req, file, () => resolve());
          } catch {
            // The request fails anyway.
            resolve();
          }
        }),
    ),
  ).then(() => undefined);
}
function onResponseFinished(res: any, callback: () => void) {
  // A stand-in for a response (e.g. in a unit test) is not watched.
  if (typeof res?.on !== 'function') {
    return () => undefined;
  }
  try {
    return finished(res, callback);
  } catch {
    return () => undefined;
  }
}
/**
 * Removes the files multer stored for `req` when the route's pipes reject
 * the request (e.g. `ParseFilePipe`): the route handler never sees them, and
 * nothing else would remove them. They are removed once the response has
 * been sent, as an exception filter may still use (or remove) them, or once
 * the connection of the request has closed: the response of a pipelined
 * request that waits behind others may never report that itself.
 */
export function removeFilesOnPipeRejection<T>(
  storage: any,
  req: any,
  res: any,
): MonoTypeOperatorFunction<T> {
  return catchError((err) => {
    if (isRejectedByPipes(req)) {
      // shortcut: Bun.serve has no pipelining, so finished(res) sees every close; revisit if the adapter ever queues responses on one connection.
      finished(res, () => {
        for (const file of storedFiles(req)) {
          try {
            storage._removeFile(req, file, () => undefined);
          } catch {
            // The request has failed already.
          }
        }
      });
    }
    return throwError(() => err);
  });
}
function storedFiles(req: any): any[] {
  const { file, files } = req;
  if (file) {
    return [file];
  }
  return Array.isArray(files) ? files : Object.values(files ?? {}).flat();
}
// Multer may add in a 'field' property to the error
// https://github.com/expressjs/multer/blob/aa42bea6ac7d0cb8fcb279b15a7278cda805dc63/lib/multer-error.js#L19
export function transformException(error: (Error & { field?: string; code?: string }) | undefined) {
  if (!error || error instanceof HttpException) {
    return error;
  }
  // Multer identifies its errors by `code`, while the messages may change
  // between releases (e.g. "Unexpected field" became "Unexpected file field")
  const exception = isMulterExceptionCode(error.code)
    ? multerExceptions[error.code]
    : error.message;
  // Keep the original error as the cause, so that an exception filter can
  // read its code and field
  const options = { cause: error };
  return (
    mapKnownException(exception, error, options) ??
    mapUnsupportedContentType(error, options) ??
    error
  );
}
const BAD_REQUEST_EXCEPTIONS = new Set<string | undefined>([
  multerExceptions.LIMIT_FILE_COUNT,
  multerExceptions.LIMIT_FIELD_KEY,
  multerExceptions.LIMIT_FIELD_VALUE,
  multerExceptions.LIMIT_FIELD_COUNT,
  multerExceptions.LIMIT_FIELD_NESTING,
  multerExceptions.LIMIT_FIELD_ARRAY_INDEX,
  multerExceptions.INVALID_FIELD_NAME,
  multerExceptions.LIMIT_UNEXPECTED_FILE,
  multerExceptions.LIMIT_PART_COUNT,
  multerExceptions.MISSING_FIELD_NAME,
]);
const MULTIPART_EXCEPTIONS = new Set<string | undefined>([
  busboyExceptions.MULTIPART_MALFORMED_PART_HEADER,
  busboyExceptions.MULTIPART_UNEXPECTED_END_OF_FORM,
  busboyExceptions.MULTIPART_UNEXPECTED_END_OF_FILE,
]);
function mapKnownException(
  exception: string | undefined,
  error: Error & { field?: string },
  options: { cause: Error },
) {
  if (exception === multerExceptions.LIMIT_FILE_SIZE) {
    return new PayloadTooLargeException(error.message, options);
  }
  if (BAD_REQUEST_EXCEPTIONS.has(exception)) {
    const message = error.field ? `${error.message} - ${error.field}` : error.message;
    return new BadRequestException(message, options);
  }
  if (exception === busboyExceptions.MULTIPART_BOUNDARY_NOT_FOUND) {
    return new BadRequestException(error.message, options);
  }
  if (MULTIPART_EXCEPTIONS.has(exception)) {
    return new BadRequestException(`Multipart: ${error.message}`, options);
  }
  return undefined;
}
// multer accepts any `multipart/*` request, but busboy only parses
// `multipart/form-data`. The client's content type is left out of the
// response.
function mapUnsupportedContentType(error: Error, options: { cause: Error }) {
  if (error.message?.startsWith(busboyExceptions.UNSUPPORTED_CONTENT_TYPE)) {
    return new UnsupportedMediaTypeException(busboyExceptions.UNSUPPORTED_CONTENT_TYPE, options);
  }
  return undefined;
}
function isMulterExceptionCode(code: unknown): code is keyof typeof multerExceptions {
  return typeof code === 'string' && Object.hasOwn(multerExceptions, code);
}

// The literal require() lets `bun build --compile` put multer in the executable; inside try/catch,
// a missing multer is not a build error.
function requireMulter(): any {
  try {
    return require('multer');
    // oxlint-disable-next-line no-useless-catch
  } catch (error) {
    throw error;
  }
}

/**
 * Loads `multer` when an interceptor is built, not when the package is
 * imported, so an app that never uploads files does not need it installed.
 */
export function loadMulter(load: (id: string) => any = requireMulter): any {
  return loadOptional(
    'multer',
    'The file upload interceptors (FileInterceptor, FilesInterceptor, FileFieldsInterceptor, AnyFilesInterceptor, NoFilesInterceptor) need the optional peer dependency multer: bun add multer',
    load,
  );
}

/**
 * Builds an upload interceptor class: `pick` chooses the multer middleware
 * (`single()`, `array()`, ...). Each call returns a new class, as Nest tells
 * interceptors apart by class.
 */
export function createUploadInterceptor(
  localOptions: MulterOptions | undefined,
  pick: (multer: any) => MulterMiddleware,
): Type<NestInterceptor> {
  class MixinInterceptor implements NestInterceptor {
    protected multer: any;

    constructor(@Optional() @Inject(MULTER_MODULE_OPTIONS) options: MulterModuleOptions = {}) {
      this.multer = loadMulter()(applyDefaultLimits(mergeMulterOptions(options, localOptions)));
    }

    async intercept(context: ExecutionContext, next: CallHandler) {
      const ctx = context.switchToHttp();
      await runMulter(pick(this.multer), ctx.getRequest(), ctx.getResponse());
      await rejectPrototypePoisoning(this.multer.storage, ctx.getRequest());
      return next
        .handle()
        .pipe(removeFilesOnPipeRejection(this.multer.storage, ctx.getRequest(), ctx.getResponse()));
    }
  }
  return mixin(MixinInterceptor);
}
