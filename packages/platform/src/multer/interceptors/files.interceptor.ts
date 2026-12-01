import type { NestInterceptor, Type } from '@nestjs/common';
import type { MulterOptions } from '../interfaces/multer-options.interface.js';
import { createUploadInterceptor } from '../multer/multer.utils.js';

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
  return createUploadInterceptor(localOptions, (multer) => multer.array(fieldName, maxCount));
}
