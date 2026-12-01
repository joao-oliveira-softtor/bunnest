import {
  type Type,
  BadRequestException,
  Body,
  type CallHandler,
  Controller,
  type ExecutionContext,
  FileTypeValidator,
  MaxFileSizeValidator,
  Module,
  type NestInterceptor,
  ParseFilePipe,
  ParseIntPipe,
  Post,
  RequestTimeoutException,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import multer from 'multer';
import { throwError, timeout } from 'rxjs';

/** The part of the upload API that @nestjs/platform-express and this package share. */
export interface UploadApi {
  FileInterceptor(field: string, options?: any): Type<NestInterceptor>;
  FilesInterceptor(field: string, maxCount?: number, options?: any): Type<NestInterceptor>;
  FileFieldsInterceptor(
    fields: { name: string; maxCount?: number }[],
    options?: any,
  ): Type<NestInterceptor>;
  AnyFilesInterceptor(options?: any): Type<NestInterceptor>;
  NoFilesInterceptor(options?: any): Type<NestInterceptor>;
  OptionsModule: { register(options: any): any };
}

/** Everything about a stored file that is comparable across runs. */
export function describeFile(file: any) {
  if (!file) {
    return file;
  }
  return {
    keys: Object.keys(file),
    fieldname: file.fieldname,
    originalname: file.originalname,
    encoding: file.encoding,
    mimetype: file.mimetype,
    size: file.size,
    content: file.buffer?.toString('latin1'),
    onDisk: file.path ? file.path === `${file.destination}/${file.filename}` : undefined,
  };
}

const describeFiles = (files: any): any =>
  Array.isArray(files)
    ? files.map(describeFile)
    : files &&
      Object.fromEntries(Object.entries(files).map(([key, value]) => [key, describeFiles(value)]));

/** Where the `engine-disk` route stores its files. */
export const engineDir = (uploadDir: string) => `${uploadDir}-engine`;

function describeUpload(file: any, body: any) {
  const hash = createHash('sha256').update(file.buffer).digest('hex');
  return { hash, size: file.size, originalname: file.originalname, body };
}

/**
 * Answers with a 408 when the route has not answered within a second, as a
 * timeout interceptor bound globally would.
 */
class TimeoutInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) {
    return next.handle().pipe(
      timeout({
        first: 1000,
        with: () => throwError(() => new RequestTimeoutException()),
      }),
    );
  }
}

/**
 * One controller, written once against `UploadApi`. The Express and the
 * Bun application differ only in which implementation is passed in,
 * which is the claim under test: switching adapters only changes the import.
 */
export function createUploadModule(api: UploadApi, uploadDir: string, moduleOptions?: object) {
  @Controller()
  class UploadController {
    @Post('single')
    @UseInterceptors(api.FileInterceptor('avatar'))
    single(@UploadedFile() file: any, @Body() body: any, @UploadedFiles() files: any) {
      return { file: describeFile(file), body, files: typeof files };
    }

    @Post('validated')
    @UseInterceptors(api.FileInterceptor('avatar'))
    validated(
      @UploadedFile(
        new ParseFilePipe({
          validators: [
            new MaxFileSizeValidator({ maxSize: 100 }),
            new FileTypeValidator({ fileType: 'image/png' }),
          ],
        }),
      )
      file: any,
    ) {
      return { file: describeFile(file) };
    }

    @Post('many')
    @UseInterceptors(api.FilesInterceptor('docs', 2))
    many(@UploadedFiles() files: any, @Body() body: any, @UploadedFile() file: any) {
      return { files: describeFiles(files), body, file: typeof file };
    }

    @Post('fields')
    @UseInterceptors(
      api.FileFieldsInterceptor([
        { name: 'avatar', maxCount: 1 },
        { name: 'background', maxCount: 2 },
      ]),
    )
    fields(@UploadedFiles() files: any) {
      return { files: describeFiles(files) };
    }

    @Post('any')
    @UseInterceptors(api.AnyFilesInterceptor())
    any(@UploadedFiles() files: any) {
      return { files: describeFiles(files) };
    }

    @Post('none')
    @UseInterceptors(api.NoFilesInterceptor())
    none(@Body() body: any, @UploadedFile() file: any, @UploadedFiles() files: any) {
      return { body, file: typeof file, files: typeof files };
    }

    @Post('limited')
    @UseInterceptors(api.AnyFilesInterceptor({ limits: { fileSize: 4, files: 2, fields: 2 } }))
    limited(@UploadedFiles() files: any) {
      return { files: describeFiles(files) };
    }

    @Post('text-limits')
    @UseInterceptors(api.NoFilesInterceptor({ limits: { fieldSize: 3, fieldNameSize: 5 } }))
    textLimits(@Body() body: any) {
      return { body };
    }

    @Post('name-limits')
    @UseInterceptors(
      api.NoFilesInterceptor({
        limits: {
          fieldNameSize: 12,
          fieldNestingDepth: 2,
          fieldArrayIndexLimit: 2,
        },
      }),
    )
    nameLimits(@Body() body: any) {
      return { body };
    }

    @Post('parts')
    @UseInterceptors(api.AnyFilesInterceptor({ limits: { parts: 2 } }))
    parts(@Body() body: any) {
      return { body };
    }

    @Post('filtered')
    @UseInterceptors(
      api.AnyFilesInterceptor({
        fileFilter: (_req: any, file: any, cb: (err: Error | null, accept: boolean) => void) =>
          file.mimetype === 'text/plain'
            ? cb(null, true)
            : file.originalname === 'evil.exe'
              ? cb(new BadRequestException('No executables'), false)
              : cb(null, false),
      }),
    )
    filtered(@UploadedFiles() files: any) {
      return { files: describeFiles(files) };
    }

    // A filter that throws (or rejects) instead of calling back with the
    // error, e.g. on a file name it cannot decode.
    @Post('filter-throws')
    @UseInterceptors(
      api.AnyFilesInterceptor({
        fileFilter: (_req: any, file: any, cb: any) => {
          if (file.originalname === 'async.txt') {
            return Promise.reject(new BadRequestException('Rejected'));
          }
          cb(null, decodeURIComponent(file.originalname) !== '');
        },
      }),
    )
    filterThrows(@UploadedFiles() files: any) {
      return { files: describeFiles(files) };
    }

    @Post('disk')
    @UseInterceptors(
      api.FilesInterceptor('docs', 5, {
        dest: uploadDir,
        limits: { fileSize: 10 },
      }),
    )
    disk(@UploadedFiles() files: any) {
      return { files: describeFiles(files) };
    }

    // The timeout answers while the upload is still arriving.
    @Post('disk-timeout')
    @UseInterceptors(TimeoutInterceptor, api.FilesInterceptor('docs', 5, { dest: uploadDir }))
    diskTimeout(@UploadedFiles() files: any) {
      return { files: describeFiles(files) };
    }

    // A pipe rejects the request after the files were stored, so the route
    // handler never sees them.
    @Post('disk-validated')
    @UseInterceptors(api.FilesInterceptor('docs', 5, { dest: uploadDir }))
    diskValidated(@UploadedFiles() files: any, @Body('count', ParseIntPipe) count: number) {
      return { files: describeFiles(files), count };
    }

    // ParseFilePipe rejects a file that was already stored on disk.
    @Post('disk-parse-file')
    @UseInterceptors(api.FileInterceptor('doc', { dest: uploadDir }))
    diskParseFile(
      @UploadedFile(
        new ParseFilePipe({ validators: [new FileTypeValidator({ fileType: 'image/png' })] }),
      )
      file: any,
    ) {
      return { file: describeFile(file) };
    }

    // A third-party storage engine: multer's own disk storage.
    @Post('engine-disk')
    @UseInterceptors(
      api.FileInterceptor('doc', {
        storage: multer.diskStorage({ destination: engineDir(uploadDir) }),
      }),
    )
    engineDisk(@UploadedFile() file: any) {
      return { file: describeFile(file) };
    }

    // A storage engine that fails: the destination does not exist.
    @Post('unwritable')
    @UseInterceptors(
      api.FileInterceptor('doc', {
        storage: multer.diskStorage({
          destination: (_req, _file, cb) => cb(null, `${engineDir(uploadDir)}/missing`),
        }),
      }),
    )
    unwritable() {}

    // Module-level defaults (MulterModule / MultipartModule.register)
    // merged with a route-level `limits.files`.
    @Post('defaults')
    @UseInterceptors(api.AnyFilesInterceptor({ limits: { files: 1 } }))
    defaults(@UploadedFiles() files: any) {
      return { files: describeFiles(files) };
    }

    // The hash of a buffered upload.
    @Post('hash')
    @UseInterceptors(api.FileInterceptor('upload', { limits: { fileSize: 64 * 1024 } }))
    hash(@UploadedFile() file: any, @Body() body: any) {
      return describeUpload(file, body);
    }

    // A limit small enough to be exceeded by the chunk that carries the
    // start of the file.
    @Post('hash-small')
    @UseInterceptors(api.FileInterceptor('upload', { limits: { fileSize: 4 } }))
    hashSmall(@UploadedFile() file: any, @Body() body: any) {
      return describeUpload(file, body);
    }
  }

  @Module({
    imports: moduleOptions ? [api.OptionsModule.register(moduleOptions)] : [],
    controllers: [UploadController],
  })
  class UploadModule {}
  return UploadModule;
}
