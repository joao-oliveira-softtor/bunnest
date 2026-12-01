import type { NestInterceptor, Type } from '@nestjs/common';
import type { MulterField, MulterOptions } from '../interfaces/multer-options.interface.js';
import { createUploadInterceptor } from '../multer/multer.utils.js';

/**
 * @param uploadFields
 * @param localOptions
 * @publicApi
 */
export function FileFieldsInterceptor(
  uploadFields: MulterField[],
  localOptions?: MulterOptions,
): Type<NestInterceptor> {
  return createUploadInterceptor(localOptions, (multer) => multer.fields(uploadFields));
}
