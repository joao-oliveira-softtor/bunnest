import type { NestInterceptor, Type } from '@nestjs/common';
import type { MulterOptions } from '../interfaces/multer-options.interface.js';
import { createUploadInterceptor } from '../multer/multer.utils.js';

/**
 * @param fieldName
 * @param localOptions
 *
 * @publicApi
 */
export function FileInterceptor(
  fieldName: string,
  localOptions?: MulterOptions,
): Type<NestInterceptor> {
  return createUploadInterceptor(localOptions, (multer) => multer.single(fieldName));
}
