import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller, Get, Module, Res } from '@nestjs/common';
import compression from 'compression';
import { bootstrap, type TestApp } from './helpers.js';

interface StreamingResponse {
  type(contentType: string): void;
  write(chunk: string): boolean;
  end(): void;
}

@Controller()
class TextController {
  @Get('big')
  big() {
    return 'x'.repeat(2048);
  }

  @Get('small')
  small() {
    return 'hello';
  }

  @Get('stream')
  stream(@Res() res: StreamingResponse) {
    res.type('text/plain');
    res.write('a'.repeat(1024));
    res.write('b'.repeat(1024));
    res.end();
  }
}
@Module({ controllers: [TextController] })
class TextModule {}

const gzipped = async (res: Response) => Bun.gunzipSync(new Uint8Array(await res.arrayBuffer()));
const gzipHeaders = { 'accept-encoding': 'gzip' };
// Bun's fetch decompresses by default; `decompress` is Bun-only and missing from RequestInit.
const raw = (init: RequestInit = {}) => ({ ...init, decompress: false }) as RequestInit;

describe('compression', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(TextModule, { configure: (app) => app.use(compression()) });
  });
  afterAll(() => t.close());

  it('gzips a body over the 1 KB threshold when the client accepts gzip', async () => {
    const res = await t.fetch('/big', raw({ headers: gzipHeaders }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-encoding')).toBe('gzip');
    expect(new TextDecoder().decode(await gzipped(res))).toBe('x'.repeat(2048));
  });

  it('leaves a body under the threshold uncompressed', async () => {
    const res = await t.fetch('/small', raw({ headers: gzipHeaders }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-encoding')).toBeNull();
    expect(await res.text()).toBe('hello');
  });

  it('does not compress when the client sends no accept-encoding', async () => {
    const res = await t.fetch('/big', raw());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-encoding')).toBeNull();
    expect(await res.text()).toBe('x'.repeat(2048));
  });

  it('gzips a streamed body written in chunks with res.write and res.end', async () => {
    const res = await t.fetch('/stream', raw({ headers: gzipHeaders }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-encoding')).toBe('gzip');
    expect(new TextDecoder().decode(await gzipped(res))).toBe('a'.repeat(1024) + 'b'.repeat(1024));
  });
});

describe('compression with sendFile', () => {
  const content = 'f'.repeat(4096);
  let t: TestApp;
  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bunnest-compression-file-'));
    await writeFile(join(dir, 'big.txt'), content);
    @Controller()
    class FileController {
      @Get('file')
      file(@Res() res: { sendFile(p: string): void }) {
        res.sendFile(join(dir, 'big.txt'));
      }
    }
    @Module({ controllers: [FileController] })
    class FileModule {}
    t = await bootstrap(FileModule, { configure: (app) => app.use(compression()) });
  });
  afterAll(() => t.close());

  it('gzips a sent file over the threshold', async () => {
    const res = await t.fetch('/file', raw({ headers: gzipHeaders }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-encoding')).toBe('gzip');
    expect(new TextDecoder().decode(await gzipped(res))).toBe(content);
  });
});
