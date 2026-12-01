import {
  Inject,
  mixin,
  Optional,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
  type Type,
} from '@nestjs/common';
import { MULTER_MODULE_OPTIONS } from '../files.constants.js';
import type { MulterModuleOptions } from '../interfaces/files-upload-module.interface.js';
import type { MulterOptions } from '../interfaces/multer-options.interface.js';
import {
  applyDefaultLimits,
  loadMulter,
  mergeMulterOptions,
  rejectPrototypePoisoning,
  removeFilesOnPipeRejection,
  runMulter,
} from '../multer/multer.utils.js';

/**
 *
 * @param fieldName
 * @param maxCount
 * @param localOptions
 *
 * @publicApi
 */
export function FilesInterceptor(
  fieldName: string,
  maxCount?: number,
  localOptions?: MulterOptions,
): Type<NestInterceptor> {
  class MixinInterceptor implements NestInterceptor {
    protected multer: any;

    constructor(@Optional() @Inject(MULTER_MODULE_OPTIONS) options: MulterModuleOptions = {}) {
      this.multer = loadMulter()(applyDefaultLimits(mergeMulterOptions(options, localOptions)));
    }

    async intercept(context: ExecutionContext, next: CallHandler) {
      const ctx = context.switchToHttp();
      await runMulter(this.multer.array(fieldName, maxCount), ctx.getRequest(), ctx.getResponse());
      await rejectPrototypePoisoning(this.multer.storage, ctx.getRequest());
      return next
        .handle()
        .pipe(removeFilesOnPipeRejection(this.multer.storage, ctx.getRequest(), ctx.getResponse()));
    }
  }
  const Interceptor = mixin(MixinInterceptor);
  return Interceptor;
}
