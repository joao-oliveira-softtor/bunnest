---
title: File upload
description: Receive multipart uploads with FileInterceptor and multer, the same way as on Express, or read them with req.native.formData().
---

`FileInterceptor`, `FilesInterceptor`, `FileFieldsInterceptor`, `AnyFilesInterceptor`, `NoFilesInterceptor` and `MulterModule` are exported by `@softtor/bunnest-platform`. Behavior and error messages match `@nestjs/platform-express` 12.6.3, so migrating means changing the import.

## Install

`multer` is an optional peer dependency, loaded only when a route with an interceptor is created:

```bash
bun add multer
bun add -d @types/multer   # for the Express.Multer.File type
```

Without it, the app fails at startup with `FileInterceptor needs the "multer" package: bun add multer`.

## Usage

```ts
import { Controller, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@softtor/bunnest-platform';

@Controller('files')
export class FilesController {
  @Post()
  @UseInterceptors(FileInterceptor('file'))
  upload(@UploadedFile() file: Express.Multer.File) {
    return { name: file.originalname, size: file.size };
  }
}
```

The other interceptors take the same arguments as in Nest (`FilesInterceptor('files', 10)`, `FileFieldsInterceptor([...])`).

## Options

Pass multer options per interceptor, or for the whole module:

```ts
MulterModule.register({ dest: './uploads' });

MulterModule.registerAsync({
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({ dest: config.get('UPLOAD_DIR') }),
});
```

To write to disk with your own names, use multer's `diskStorage`:

```ts
import { diskStorage } from 'multer';

FileInterceptor('file', { storage: diskStorage({ destination: './uploads' }) });
```

## Limits

- `limits.fileSize` caps each file. Without it, the memory storage keeps the whole file in memory, as on Express.
- Nest 12.6 defaults, inherited: `parts` 1000, `fieldNestingDepth` 32, `fieldArrayIndexLimit` 1000.
- Bun rejects bodies above `serve.maxRequestBodySize` (128 MiB by default) with `413` before multer runs. Slow uploads can hit `serve.idleTimeout`. Raise both when needed:

```ts
new BunAdapter({ serve: { maxRequestBodySize: 512 * 1024 * 1024, idleTimeout: 255 } });
```

See [Configuration](../configuration/).

A cut upload (a `Content-Length` larger than what arrives, or a chunked body that never ends) can leave a partial file behind with `diskStorage`. Express with multer does the same. Clean the destination folder, or write to a temporary folder that you sweep on a schedule.

## Without multer

`req.native.formData()` is faster and needs no interceptor, but it reads everything into memory. Turn the body parser off or leave the body unread, as in [Body parsing](../body-parsing/#turning-parsing-off).
