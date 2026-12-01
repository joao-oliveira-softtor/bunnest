// Copied from https://github.com/nestjs/nest/tree/v12.6.3/integration/send-files/src (MIT), merged into one module.
// Change: the README is read from packages/platform/README.md (resolved from this file), not process.cwd()/Readme.md.
import { Controller, Get, Injectable, Module, StreamableFile } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { createReadStream, readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { Observable, of } from 'rxjs';
import { Readable } from 'stream';

const README = fileURLToPath(new URL('../../README.md', import.meta.url));

export class NonFile {
  constructor(private readonly value: string) {}

  pipe() {
    return this.value;
  }
}

@Injectable()
export class AppService {
  // `randomBytes` has a max value of 2^31 -1. That's all this is
  private readonly MAX_BITES = Math.pow(2, 31) - 1;

  getReadStream(): StreamableFile {
    return new StreamableFile(createReadStream(README));
  }

  getBuffer(): StreamableFile {
    return new StreamableFile(readFileSync(README));
  }

  getNonFile(): NonFile {
    return new NonFile('Hello world');
  }

  getRxJSFile(): Observable<StreamableFile> {
    return of(this.getReadStream());
  }

  getFileWithHeaders(): StreamableFile {
    const file = readFileSync(README);
    return new StreamableFile(createReadStream(README), {
      type: 'text/markdown',
      disposition: 'attachment; filename="Readme.md"',
      length: file.byteLength,
    });
  }

  getFileThatDoesNotExist(): StreamableFile {
    return new StreamableFile(createReadStream('does-not-exist.txt'));
  }

  getFileThatDoesNotExistWithMalformedType(): StreamableFile {
    // e.g. a type built from a file name that has no extension
    return new StreamableFile(createReadStream('does-not-exist'), {
      type: 'image/',
    });
  }

  getFileThatFailsMidway(): StreamableFile {
    let reads = 0;
    const stream = new Readable({
      read() {
        if (reads++ === 0) {
          this.push('first chunk');
        } else {
          this.destroy(new Error('EIO: i/o error, read'));
        }
      },
    });
    return new StreamableFile(stream);
  }

  getSlowStream(): StreamableFile {
    const stream = new Readable();
    stream.push(Buffer.from(randomBytes(this.MAX_BITES)));
    // necessary for a `new Readable()`. Doesn't do anything
    stream._read = () => {};
    return new StreamableFile(stream);
  }
}

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get('file/stream')
  getFile(): StreamableFile {
    return this.appService.getReadStream();
  }

  @Get('file/buffer')
  getBuffer(): StreamableFile {
    return this.appService.getBuffer();
  }

  @Get('non-file/pipe-method')
  getNonFile(): NonFile {
    return this.appService.getNonFile();
  }

  @Get('file/rxjs/stream')
  getRxJSFile(): Observable<StreamableFile> {
    return this.appService.getRxJSFile();
  }

  @Get('file/with/headers')
  getFileWithHeaders(): StreamableFile {
    return this.appService.getFileWithHeaders();
  }

  @Get('file/not/exist')
  getNonExistantFile(): StreamableFile {
    return this.appService.getFileThatDoesNotExist();
  }

  @Get('file/not/exist/malformed-type')
  getNonExistantFileWithMalformedType(): StreamableFile {
    return this.appService.getFileThatDoesNotExistWithMalformedType();
  }

  @Get('file/fails/midway')
  getFileThatFailsMidway(): StreamableFile {
    return this.appService.getFileThatFailsMidway();
  }

  @Get('/file/slow')
  getSlowFile(): StreamableFile {
    return this.appService.getSlowStream();
  }
}

@Module({
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
