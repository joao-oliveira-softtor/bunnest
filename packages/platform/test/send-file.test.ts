import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  Catch,
  Controller,
  Get,
  ImATeapotException,
  Module,
  Param,
  Res,
  UseFilters,
} from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrap, type TestApp } from './helpers.js';

let DIR: string;

@Catch(ImATeapotException)
class TeapotFilter implements ExceptionFilter {
  catch(_e: unknown, host: ArgumentsHost) {
    host.switchToHttp().getResponse().sendFile(join(DIR, 'missing.txt'));
  }
}

@Catch(ImATeapotException)
class NoNextFilter implements ExceptionFilter {
  catch(_e: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    delete (http.getRequest() as any).next;
    const name = http.getRequest().url.includes('dir') ? 'folder' : 'missing.txt';
    http.getResponse().sendFile(join(DIR, name));
  }
}

@Controller()
class FilesController {
  @Get('no-next-missing')
  @UseFilters(NoNextFilter)
  noNextMissing() {
    throw new ImATeapotException();
  }
  @Get('no-next-dir')
  @UseFilters(NoNextFilter)
  noNextDir() {
    throw new ImATeapotException();
  }
  @Get('files/:name')
  files(@Param('name') name: string, @Res() res: any) {
    res.sendFile(join(DIR, name));
  }
  @Get('norange/:name')
  noRange(@Param('name') name: string, @Res() res: any) {
    res.sendFile(join(DIR, name), { acceptRanges: false });
  }
  @Get('rooted/:name')
  rooted(@Param('name') name: string, @Res() res: any) {
    res.sendFile(name, { root: DIR });
  }
  @Get('files-or-gone/:name')
  gone(@Param('name') name: string, @Res() res: any) {
    res.sendFile(join(DIR, name), (err?: Error) => {
      if (err) res.status(410).send('gone');
    });
  }
  @Get('files-416/:name')
  r416(@Param('name') name: string, @Res() res: any) {
    res.sendFile(join(DIR, name), (err?: any) => {
      if (err) res.status(err.status).send(String(err.status));
    });
  }
  @Get('deny/:name')
  deny(@Param('name') name: string, @Res() res: any) {
    res.sendFile(name, { root: DIR, dotfiles: 'deny' });
  }
  @Get('etag-own/:name')
  etagOwn(@Param('name') name: string, @Res() res: any) {
    res.sendFile(join(DIR, name), { headers: { ETag: '"meu"' } });
  }
  @Get('download/:name')
  download(@Param('name') name: string, @Res() res: any) {
    res.download(join(DIR, name));
  }
  @Get('download-as/:name')
  downloadAs(@Param('name') name: string, @Res() res: any) {
    res.download(join(DIR, name), 'relatório.txt');
  }
  @Get('teapot')
  @UseFilters(TeapotFilter)
  teapot() {
    throw new ImATeapotException();
  }
}

@Module({ controllers: [FilesController] })
class FilesModule {}

describe('res.sendFile / res.download', () => {
  let t: TestApp;
  beforeAll(async () => {
    const base = await mkdtemp(join(tmpdir(), 'bunnest-sendfile-'));
    DIR = join(base, 'dir');
    await mkdir(join(DIR, 'folder'), { recursive: true });
    await writeFile(join(DIR, 'hello.txt'), 'hello from a file');
    await writeFile(join(DIR, '.env'), 'X=1');
    await writeFile(join(base, 'secret.txt'), 'secret');
    t = await bootstrap(FilesModule);
  });
  afterAll(() => t.close());

  it('sends the file with the Express headers', async () => {
    const r = await t.fetch('/files/hello.txt');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(r.headers.get('content-length')).toBe('17');
    expect(r.headers.get('accept-ranges')).toBe('bytes');
    expect(r.headers.get('last-modified')).not.toBeNull();
    expect(r.headers.get('etag')).not.toBeNull();
    expect(r.headers.get('cache-control')).toBe('public, max-age=0');
    expect(await r.text()).toBe('hello from a file');
    expect(await (await t.fetch('/rooted/hello.txt')).text()).toBe('hello from a file');
  });

  it('serves ranges and conditional requests', async () => {
    const first = await t.fetch('/files/hello.txt', { headers: { range: 'bytes=0-4' } });
    expect(first.status).toBe(206);
    expect(await first.text()).toBe('hello');
    const suffix = await t.fetch('/files/hello.txt', { headers: { range: 'bytes=-4' } });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get('content-range')).toBe('bytes 13-16/17');
    expect(await suffix.text()).toBe('file');
    const multi = await t.fetch('/files/hello.txt', { headers: { range: 'bytes=0-1,4-5' } });
    expect(multi.status).toBe(200);
    expect(await multi.text()).toBe('hello from a file');
    const stale = await t.fetch('/files/hello.txt', {
      headers: { range: 'bytes=0-4', 'if-range': '"velho"' },
    });
    expect(stale.status).toBe(200);
    expect(await stale.text()).toBe('hello from a file');
    const etag = (await t.fetch('/files/hello.txt')).headers.get('etag')!;
    expect((await t.fetch('/files/hello.txt', { headers: { 'if-none-match': etag } })).status).toBe(
      304,
    );
    const ok = await t.fetch('/files/hello.txt', {
      headers: { range: 'bytes=0-4', 'if-range': etag },
    });
    expect(ok.status).toBe(206);
  });

  it('answers 416 with Content-Range, or hands the error to the callback', async () => {
    const r = await t.fetch('/files/hello.txt', { headers: { range: 'bytes=50-' } });
    expect(r.status).toBe(416);
    expect(r.headers.get('content-range')).toBe('bytes */17');
    const c = await t.fetch('/files-416/hello.txt', { headers: { range: 'bytes=50-' } });
    expect(c.status).toBe(416);
    expect(await c.text()).toBe('416');
  });

  it('maps missing files, directories and callback errors', async () => {
    const missing = await t.json('/files/missing.txt');
    expect(missing.status).toBe(404);
    expect(missing.body.statusCode).toBe(404);
    expect(JSON.stringify(missing.body)).not.toContain(DIR);
    const dir = await t.json('/files/folder');
    expect(dir.status).toBe(404);
    expect(dir.body).toEqual({
      message: 'Cannot GET /files/folder',
      error: 'Not Found',
      statusCode: 404,
    });
    const gone = await t.fetch('/files-or-gone/missing.txt');
    expect(gone.status).toBe(410);
    expect(await gone.text()).toBe('gone');
  });

  it('blocks path traversal, dotfiles and NUL bytes', async () => {
    const up = await t.fetch('/rooted/..%2Fsecret.txt');
    expect(up.status).toBe(403);
    expect(await up.text()).not.toContain('secret');
    expect((await t.fetch('/rooted/.env')).status).toBe(404);
    expect((await t.fetch('/deny/.env')).status).toBe(403);
    expect((await t.fetch('/rooted/a%00b')).status).toBe(400);
  });

  it('keeps a user ETag and uses it for 304', async () => {
    const r = await t.fetch('/etag-own/hello.txt');
    expect(r.headers.get('etag')).toBe('"meu"');
    const c = await t.fetch('/etag-own/hello.txt', { headers: { 'if-none-match': '"meu"' } });
    expect(c.status).toBe(304);
  });

  it('download sets Content-Disposition', async () => {
    const r = await t.fetch('/download/hello.txt');
    expect(r.headers.get('content-disposition')).toBe('attachment; filename="hello.txt"');
    const u = await t.fetch('/download-as/hello.txt');
    expect(u.headers.get('content-disposition')).toBe(
      `attachment; filename="relat?rio.txt"; filename*=UTF-8''relat%C3%B3rio.txt`,
    );
  });

  it('does not hang when called from an exception filter without a callback', async () => {
    const r = await t.fetch('/teapot');
    expect(r.status).toBe(404);
  });

  it('answers itself when the request has no next', async () => {
    expect((await t.fetch('/no-next-missing')).status).toBe(404);
    expect((await t.fetch('/no-next-dir')).status).toBe(404);
  });

  // In-process, so Bun.serve's own Range handling cannot be what answers.
  it('applies ranges itself, without Bun.serve', async () => {
    const get = (path: string, headers: Record<string, string>) =>
      t.adapter.fetch(new Request(`http://localhost${path}`, { headers }));
    const r = await get('/files/hello.txt', { range: 'bytes=6-9' });
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe('bytes 6-9/17');
    expect(await r.text()).toBe('from');
    expect((await get('/files/hello.txt', { range: 'bytes=50-' })).status).toBe(416);
  });
});

// Real port: only Bun.serve slices a Bun.file body for a Range request.
describe('res.sendFile acceptRanges over a real port', () => {
  let t: TestApp;
  let content: string;
  beforeAll(async () => {
    const base = await mkdtemp(join(tmpdir(), 'bunnest-sendfile-range-'));
    DIR = join(base, 'dir');
    await mkdir(DIR, { recursive: true });
    content = 'hello from a file';
    await writeFile(join(DIR, 'hello.txt'), content);
    t = await bootstrap(FilesModule);
  });
  afterAll(() => t.close());

  it('acceptRanges: false answers a Range request with the whole file and 200', async () => {
    const r = await t.fetch('/norange/hello.txt', { headers: { range: 'bytes=0-3' } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-range')).toBeNull();
    expect(r.headers.get('accept-ranges')).toBeNull();
    expect(await r.text()).toBe(content);
  });

  it('acceptRanges: false without Range keeps Content-Length', async () => {
    const r = await t.fetch('/norange/hello.txt');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-length')).toBe(String(content.length));
    expect(await r.text()).toBe(content);
  });

  it('acceptRanges: false on HEAD with Range keeps Content-Length and no body', async () => {
    const r = await t.fetch('/norange/hello.txt', {
      method: 'HEAD',
      headers: { range: 'bytes=0-3' },
    });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-length')).toBe(String(content.length));
    expect(await r.text()).toBe('');
  });

  it('default options: Bun does not slice the range the adapter already cut', async () => {
    const r = await t.fetch('/files/hello.txt', { headers: { range: 'bytes=2-5' } });
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe(`bytes 2-5/${content.length}`);
    expect(await r.text()).toBe(content.slice(2, 6));
  });
});
