import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import 'reflect-metadata';
import {
  Body,
  Controller,
  Injectable,
  type INestApplication,
  Module,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import * as nestExpress from '@nestjs/platform-express';
import { ExpressAdapter } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { Agent, request as httpRequest } from 'node:http';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as bunPlatform from '../src/index.js';
import {
  BunAdapter,
  FileInterceptor,
  MulterModule,
  type MulterOptionsFactory,
  NoFilesInterceptor,
} from '../src/index.js';
import {
  applyDefaultLimits,
  loadMulter,
  mergeMulterOptions,
  rejectPrototypePoisoning,
  removeFilesOnPipeRejection,
  runMulter,
  transformException,
} from '../src/multer/multer/multer.utils.js';
import { PassThrough } from 'node:stream';
import { throwError } from 'rxjs';
import { bootstrap } from './helpers.js';
import { createUploadModule, engineDir, type UploadApi } from './upload.module.js';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : [path];
  });
}

describe('loading', () => {
  test('a missing multer package fails with an install hint', () => {
    const load = () => {
      throw Object.assign(new Error('x'), { code: 'MODULE_NOT_FOUND' });
    };
    expect(() => loadMulter(load)).toThrow('bun add multer');
  });

  test('the missing-multer error names every upload interceptor', () => {
    const load = () => {
      throw Object.assign(new Error('x'), { code: 'MODULE_NOT_FOUND' });
    };
    expect(() => loadMulter(load)).toThrow('FilesInterceptor');
  });

  test('another load error is passed on', () => {
    const load = () => {
      throw new Error('boom');
    };
    expect(() => loadMulter(load)).toThrow('boom');
  });

  test('src/multer never imports multer statically', () => {
    for (const file of sourceFiles(join(import.meta.dir, '../src/multer'))) {
      expect(readFileSync(file, 'utf8')).not.toMatch(
        /from ['"]multer['"]|import\(['"]multer['"]\)/,
      );
    }
  });

  test('the package exports the interceptors and the module', () => {
    expect(typeof FileInterceptor('f')).toBe('function');
    expect(typeof MulterModule.register({})).toBe('object');
    expect(typeof MulterModule).toBe('function');
  });
});

const apis: Record<'express' | 'bun', UploadApi> = {
  express: { ...nestExpress, OptionsModule: nestExpress.MulterModule },
  bun: { ...bunPlatform, OptionsModule: bunPlatform.MulterModule },
};
type Name = keyof typeof apis;
const names = Object.keys(apis) as Name[];

interface Target {
  app: INestApplication;
  dir: string;
  url: string;
  port: number;
}

async function boot(name: Name, moduleOptions?: object): Promise<Target> {
  // dest sits two folders below a root the test owns, so the abuse tests never look in the shared tmpdir
  const root = mkdtempSync(join(tmpdir(), `bunnest-upload-${name}-`));
  const dir = mkdtempSync(join(mkdtempSync(join(root, 'm-')), 'd-'));
  const module = createUploadModule(apis[name], dir, moduleOptions);
  const app = await NestFactory.create(
    module,
    name === 'bun' ? new BunAdapter() : new ExpressAdapter(),
    { logger: false },
  );
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  return { app, dir, url, port: Number(new URL(url).port) };
}

const removeDirs = (dir: string) => {
  for (const path of [join(dir, '../..'), dir, engineDir(dir)])
    rmSync(path, { recursive: true, force: true });
};

async function waitFor(fn: () => void, timeoutMs = 3000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      return fn();
    } catch (error) {
      if (Date.now() > end) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

const file = (content: string | Uint8Array, filename: string, type = 'text/plain') =>
  new File([content as BlobPart], filename, { type });

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

function form(fill: (form: FormData) => void) {
  const body = new FormData();
  fill(body);
  return { method: 'POST', body } as RequestInit;
}

const raw = (boundary: string, body: string): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  body,
});

async function readBody(res: Response) {
  const content = await res.text();
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
}

describe('File upload: Express (multer) and Bun parity', () => {
  const apps = {} as Record<Name, Target>;

  beforeAll(async () => {
    for (const name of names) apps[name] = await boot(name);
  });

  afterAll(async () => {
    for (const name of names) {
      await apps[name]?.app.close();
      if (apps[name]) removeDirs(apps[name].dir);
    }
  });

  const POST = (path: string, init: RequestInit) => (base: string) =>
    fetch(base + path, { method: 'POST', ...init });

  /** Sends the same request to both apps, asserts equal answers, returns the Bun one. */
  async function expectParity(send: (base: string) => Promise<Response>, on = apps) {
    const results = {} as Record<Name, { status: number; body: any }>;
    for (const name of names) {
      const res = await send(on[name].url);
      results[name] = { status: res.status, body: await readBody(res) };
    }
    expect(results.bun).toEqual(results.express);
    return results.bun;
  }

  const post = (path: string, fill: (form: FormData) => void) => POST(path, form(fill));

  describe('memory storage', () => {
    test('populates req.file and req.body in the multer shape', async () => {
      const res = await expectParity(
        post('/single', (f) => {
          f.append('name', 'Ada');
          f.append('avatar', file('hello', 'a.txt'));
        }),
      );
      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        file: {
          keys: ['fieldname', 'originalname', 'encoding', 'mimetype', 'buffer', 'size'],
          fieldname: 'avatar',
          originalname: 'a.txt',
          encoding: '7bit',
          mimetype: 'text/plain',
          size: 5,
          content: 'hello',
        },
        body: { name: 'Ada' },
        files: 'undefined',
      });
    });

    test('leaves the property of the other file strategy undefined', async () => {
      const single = await expectParity(
        post('/single', (f) => f.append('avatar', file('x', 'a.txt'))),
      );
      expect(single.body.files).toBe('undefined');
      const many = await expectParity(post('/many', (f) => f.append('docs', file('x', 'a.txt'))));
      expect(many.body.file).toBe('undefined');
    });

    test('parses text fields with bracket notation', async () => {
      const res = await expectParity(
        post('/single', (f) => {
          f.append('user[name]', 'Ada');
          f.append('user[roles][]', 'admin');
          f.append('user[roles][]', 'dev');
          f.append('tags[0]', 'a');
          f.append('tags[1]', 'b');
          f.append('color', 'red');
          f.append('color', 'blue');
        }),
      );
      expect(res.body.body).toEqual({
        user: { name: 'Ada', roles: ['admin', 'dev'] },
        tags: ['a', 'b'],
        color: ['red', 'blue'],
      });
    });

    test('passes non-multipart requests through', async () => {
      const res = await expectParity(
        POST('/single', {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ json: true }),
        }),
      );
      expect(res).toEqual({ status: 201, body: { body: { json: true }, files: 'undefined' } });
    });

    test('ignores an empty file input (no filename)', async () => {
      const boundary = '----nestboundary';
      const res = await expectParity(
        POST(
          '/single',
          raw(
            boundary,
            `--${boundary}\r\n` +
              'Content-Disposition: form-data; name="avatar"; filename=""\r\n' +
              'Content-Type: application/octet-stream\r\n\r\n\r\n' +
              `--${boundary}--\r\n`,
          ),
        ),
      );
      expect(res.status).toBe(201);
      expect(res.body.file).toBeUndefined();
    });
  });

  describe('malformed bodies', () => {
    const boundary = '----nestboundary';
    const head =
      `--${boundary}\r\n` +
      'Content-Disposition: form-data; name="avatar"; filename="a.txt"\r\n' +
      'Content-Type: text/plain\r\n\r\n';

    test('rejects a body without a boundary', async () => {
      const res = await expectParity(
        POST('/single', { headers: { 'content-type': 'multipart/form-data' }, body: 'whatever' }),
      );
      expect(res.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Multipart: Boundary not found',
      });
    });

    test('rejects a body that ends in the middle of a file', async () => {
      const res = await expectParity(POST('/single', raw(boundary, head + 'partial content')));
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/^Multipart: Unexpected end of/);
    });

    test("rejects a body that ends in the middle of a file multer's diskStorage stores", async () => {
      const res = await expectParity(
        POST('/engine-disk', raw(boundary, head.replace('"avatar"', '"doc"') + 'partial content')),
      );
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/^Multipart: Unexpected end of/);
      for (const name of names) expect(readdirSync(engineDir(apps[name].dir))).toEqual([]);
    });

    test('rejects a body that ends between parts', async () => {
      const res = await expectParity(
        POST(
          '/single',
          raw(boundary, `--${boundary}\r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n`),
        ),
      );
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/^Multipart: Unexpected end of/);
    });
  });

  describe('field names', () => {
    test('decodes escaped characters in field names', async () => {
      const res = await expectParity(post('/none', (f) => f.append('a%22b%0Ac', '1')));
      expect(res.body.body).toEqual({ 'a"b\nc': '1' });
    });

    test('decodes escaped characters in file names', async () => {
      const boundary = '----nestboundary';
      const res = await expectParity(
        POST(
          '/single',
          raw(
            boundary,
            `--${boundary}\r\n` +
              'Content-Disposition: form-data; name="avatar"; filename="a%22b%0Ac.txt"\r\n' +
              'Content-Type: text/plain\r\n\r\nhello\r\n' +
              `--${boundary}--\r\n`,
          ),
        ),
      );
      expect(res.body.file.originalname).toBe('a"b\nc.txt');
    });
  });

  describe('ParseFilePipe', () => {
    test('accepts a valid file', async () => {
      const res = await expectParity(
        post('/validated', (f) => f.append('avatar', file(PNG, 'dot.png', 'image/png'))),
      );
      expect(res.status).toBe(201);
      expect(res.body.file.size).toBe(PNG.length);
    });

    test('rejects a file over maxSize', async () => {
      const big = Buffer.concat([PNG, Buffer.alloc(100)]);
      const res = await expectParity(
        post('/validated', (f) => f.append('avatar', file(big, 'big.png', 'image/png'))),
      );
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/expected size is less than 100/);
    });

    test('rejects a file whose bytes are not the declared type', async () => {
      const res = await expectParity(
        post('/validated', (f) => f.append('avatar', file('not a png', 'x.png', 'image/png'))),
      );
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/expected type is image\/png/);
    });

    test('rejects a missing file', async () => {
      const res = await expectParity(post('/validated', (f) => f.append('x', 'y')));
      expect(res.body).toMatchObject({ statusCode: 400, message: 'File is required' });
    });
  });

  describe('interceptors', () => {
    test('FilesInterceptor populates req.files with an array', async () => {
      const res = await expectParity(
        post('/many', (f) => {
          f.append('docs', file('one', '1.txt'));
          f.append('docs', file('two', '2.txt'));
        }),
      );
      expect(res.status).toBe(201);
      expect(res.body.files.map((x: any) => x.content)).toEqual(['one', 'two']);
    });

    test('FilesInterceptor rejects files over maxCount', async () => {
      const res = await expectParity(
        post('/many', (f) => {
          f.append('docs', file('1', '1.txt'));
          f.append('docs', file('2', '2.txt'));
          f.append('docs', file('3', '3.txt'));
        }),
      );
      expect(res.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Unexpected file field - docs',
      });
    });

    test('FileFieldsInterceptor groups req.files by field', async () => {
      const res = await expectParity(
        post('/fields', (f) => {
          f.append('background', file('b1', 'b1.txt'));
          f.append('avatar', file('a', 'a.txt'));
          f.append('background', file('b2', 'b2.txt'));
        }),
      );
      expect(res.status).toBe(201);
      expect(Object.keys(res.body.files)).toEqual(['background', 'avatar']);
      expect(res.body.files.background).toHaveLength(2);
    });

    test('AnyFilesInterceptor accepts files in any field', async () => {
      const res = await expectParity(
        post('/any', (f) => {
          f.append('x', file('1', '1.txt'));
          f.append('y', file('2', '2.txt'));
        }),
      );
      expect(res.body.files.map((x: any) => x.fieldname)).toEqual(['x', 'y']);
    });

    test('NoFilesInterceptor accepts text fields', async () => {
      const res = await expectParity(
        post('/none', (f) => {
          f.append('a', '1');
          f.append('b', '2');
        }),
      );
      expect(res).toEqual({
        status: 201,
        body: { body: { a: '1', b: '2' }, file: 'undefined', files: 'undefined' },
      });
    });

    test('NoFilesInterceptor rejects a file', async () => {
      const res = await expectParity(
        post('/none', (f) => {
          f.append('a', '1');
          f.append('avatar', file('x', 'x.txt'));
        }),
      );
      expect(res.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Unexpected file field - avatar',
      });
    });

    test('rejects a file in an unexpected field', async () => {
      const res = await expectParity(post('/single', (f) => f.append('other', file('x', 'x.txt'))));
      expect(res.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Unexpected file field - other',
      });
    });
  });

  describe('limits', () => {
    const tooMany = (message: string) => ({
      statusCode: 400,
      error: 'Bad Request',
      message,
    });

    test('accepts a file of exactly fileSize bytes', async () => {
      const res = await expectParity(
        post('/limited', (f) => f.append('f', file('1234', 'ok.txt'))),
      );
      expect(res.status).toBe(201);
      expect(res.body.files[0].size).toBe(4);
    });

    test('rejects (not truncates) a file over fileSize', async () => {
      const res = await expectParity(
        post('/limited', (f) => f.append('f', file('12345', 'big.txt'))),
      );
      expect(res.body).toEqual({
        statusCode: 413,
        error: 'Payload Too Large',
        message: 'File too large',
      });
    });

    test('rejects too many files', async () => {
      const res = await expectParity(
        post('/limited', (f) => {
          f.append('f', file('1', '1.txt'));
          f.append('f', file('2', '2.txt'));
          f.append('f', file('3', '3.txt'));
        }),
      );
      expect(res.body).toEqual(tooMany('Too many files'));
    });

    test('rejects too many fields', async () => {
      const res = await expectParity(
        post('/limited', (f) => {
          f.append('a', '1');
          f.append('b', '2');
          f.append('c', '3');
        }),
      );
      expect(res.body).toEqual(tooMany('Too many fields'));
    });

    test('rejects too many parts', async () => {
      const ok = await expectParity(
        post('/parts', (f) => {
          f.append('a', '1');
          f.append('b', '2');
        }),
      );
      expect(ok.status).toBe(201);
      const res = await expectParity(
        post('/parts', (f) => {
          f.append('a', '1');
          f.append('b', '2');
          f.append('c', '3');
        }),
      );
      expect(res.body).toEqual(tooMany('Too many parts'));
    });

    test('rejects more than 1000 parts by default', async () => {
      const fields = (count: number) =>
        post('/none', (f) => {
          for (let i = 0; i < count; i++) f.append(`f${i}`, 'x');
        });
      const ok = await expectParity(fields(1000));
      expect(ok.status).toBe(201);
      const res = await expectParity(fields(1001));
      expect(res.body).toEqual(tooMany('Too many parts'));
    });

    test('rejects a field value over fieldSize', async () => {
      const ok = await expectParity(post('/text-limits', (f) => f.append('name', 'ab')));
      expect(ok.body).toEqual({ body: { name: 'ab' } });
      const res = await expectParity(post('/text-limits', (f) => f.append('name', 'abcd')));
      expect(res.body).toEqual(tooMany('Field value too long - name'));
    });

    test('rejects a field name over fieldNameSize', async () => {
      const res = await expectParity(post('/text-limits', (f) => f.append('toolong', 'a')));
      expect(res.body).toEqual(tooMany('Field name too long'));
    });

    test('rejects a field name nested deeper than fieldNestingDepth', async () => {
      const ok = await expectParity(post('/name-limits', (f) => f.append('a[b][c]', 'x')));
      expect(ok.body).toEqual({ body: { a: { b: { c: 'x' } } } });
      const res = await expectParity(post('/name-limits', (f) => f.append('a[b][c][d]', 'x')));
      expect(res.body).toEqual(tooMany('Field name nesting too deep - a[b][c][d]'));
    });

    test('rejects an array index over fieldArrayIndexLimit', async () => {
      const ok = await expectParity(post('/name-limits', (f) => f.append('a[2]', 'x')));
      expect(ok.body).toEqual({ body: { a: ['x'] } });
      for (const name of ['a[3]', 'a[b][3]', 'a[3][]']) {
        const res = await expectParity(post('/name-limits', (f) => f.append(name, 'x')));
        expect(res.body).toEqual(tooMany(`Field name array index too large - ${name}`));
      }
    });

    test('closes the gaps that array indexes leave in arrays', async () => {
      const res = await expectParity(
        post('/none', (f) => {
          f.append('tags[3]', 'b');
          f.append('tags[1]', 'a');
          f.append('user[ids][1000]', '7');
        }),
      );
      expect(res.body.body).toEqual({ tags: ['a', 'b'], user: { ids: ['7'] } });
    });

    test('limits field name nesting and array indexes by default', async () => {
      const ok = await expectParity(
        post('/none', (f) => {
          f.append('a' + '[b]'.repeat(32), 'x');
          f.append('c[1000]', 'y');
        }),
      );
      expect(ok.status).toBe(201);
      for (const [name, message] of [
        ['a' + '[b]'.repeat(33), 'Field name nesting too deep'],
        ['c[1001]', 'Field name array index too large'],
      ] as [string, string][]) {
        const res = await expectParity(post('/none', (f) => f.append(name, 'x')));
        expect(res.body).toEqual(tooMany(`${message} - ${name}`));
      }
    });

    test('does not apply fieldArrayIndexLimit to a name kept as a literal key', async () => {
      const res = await expectParity(
        post('/name-limits', (f) => {
          f.append('a[3]x', '1');
          f.append('[3]', '2');
        }),
      );
      expect(res.body).toEqual({ body: { 'a[3]x': '1', '[3]': '2' } });
    });

    test('checks the field name limits in the same order', async () => {
      const tooLong = await expectParity(
        post('/name-limits', (f) => f.append('a[b][c][d][9]', 'x')),
      );
      expect(tooLong.body.message).toBe('Field name too long');
      const tooDeep = await expectParity(post('/name-limits', (f) => f.append('a[b][c][9]', 'x')));
      expect(tooDeep.body.message).toBe('Field name nesting too deep - a[b][c][9]');
    });

    test('agrees on field names with unusual brackets', async () => {
      for (const name of [
        'a[x[9]',
        'a[9',
        'a]9[',
        'a[[9]]',
        '[[[',
        'a[][9]',
        'a[9][]',
        'a[09]',
        'a[2.5]',
        'a[-9]',
        'a[ 9 ]',
        'a%5B9%5D',
      ]) {
        await expectParity(post('/name-limits', (f) => f.append(name, 'x')));
      }
    });

    test('merges module-level limits with route limits', async () => {
      const withDefaults = {} as Record<Name, Target>;
      for (const name of names) withDefaults[name] = await boot(name, { limits: { fileSize: 2 } });
      try {
        const big = await expectParity(
          post('/defaults', (f) => f.append('f', file('123', 'a.txt'))),
          withDefaults,
        );
        expect(big.status).toBe(413);
        const many = await expectParity(
          post('/defaults', (f) => {
            f.append('f', file('1', 'a.txt'));
            f.append('f', file('2', 'b.txt'));
          }),
          withDefaults,
        );
        expect(many.body.message).toBe('Too many files');
      } finally {
        for (const name of names) {
          await withDefaults[name].app.close();
          removeDirs(withDefaults[name].dir);
        }
      }
    });
  });

  describe('fileFilter', () => {
    test('skips rejected files and propagates filter errors', async () => {
      const res = await expectParity(
        post('/filtered', (f) => {
          f.append('f', file('keep', 'keep.txt'));
          f.append('f', file('{}', 'skip.json', 'application/json'));
        }),
      );
      expect(res.body.files.map((x: any) => x.originalname)).toEqual(['keep.txt']);

      const err = await expectParity(
        post('/filtered', (f) => f.append('f', file('MZ', 'evil.exe', 'application/octet-stream'))),
      );
      expect(err.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: 'No executables',
      });
    });

    test('fails the request when the fileFilter throws or rejects', async () => {
      const thrown = await expectParity(
        post('/filter-throws', (f) => f.append('f', file('x', '100%.txt'))),
      );
      expect(thrown.status).toBe(500);
      const rejected = await expectParity(
        post('/filter-throws', (f) => f.append('f', file('x', 'async.txt'))),
      );
      expect(rejected.body).toEqual({
        statusCode: 400,
        error: 'Bad Request',
        message: 'Rejected',
      });
      const ok = await expectParity(
        post('/filter-throws', (f) => f.append('f', file('x', 'ok.txt'))),
      );
      expect(ok.status).toBe(201);
    });
  });

  describe('disk storage', () => {
    test('writes files to dest', async () => {
      const res = await expectParity(
        post('/disk', (f) => f.append('docs', file('on disk', 'd.txt'))),
      );
      expect(res.body.files[0]).toMatchObject({
        keys: [
          'fieldname',
          'originalname',
          'encoding',
          'mimetype',
          'path',
          'destination',
          'filename',
          'size',
        ],
        size: 7,
        onDisk: true,
      });
      for (const name of names) {
        const [stored] = readdirSync(apps[name].dir) as [string];
        expect(stored).toMatch(/^[0-9a-f]{32}$/);
        expect(readFileSync(join(apps[name].dir, stored), 'utf8')).toBe('on disk');
        rmSync(join(apps[name].dir, stored));
      }
    });

    test('removes already written files when the request fails', async () => {
      const res = await expectParity(
        post('/disk', (f) => {
          f.append('docs', file('fine', '1.txt'));
          f.append('docs', file('fine too', '2.txt'));
          f.append('docs', file('way past ten bytes', '3.txt'));
        }),
      );
      expect(res.status).toBe(413);
      for (const name of names) expect(readdirSync(apps[name].dir)).toEqual([]);
    });

    test('removes the stored files when a pipe rejects the request', async () => {
      const res = await expectParity(
        post('/disk-validated', (f) => {
          f.append('count', 'not a number');
          f.append('docs', file('fine', '1.txt'));
          f.append('docs', file('fine too', '2.txt'));
        }),
      );
      expect(res).toEqual({
        status: 400,
        body: {
          statusCode: 400,
          error: 'Bad Request',
          message: 'Validation failed (numeric string is expected)',
        },
      });
      // Removed once the response has been sent.
      await waitFor(() => {
        for (const name of names) expect(readdirSync(apps[name].dir)).toEqual([]);
      });
    });

    test('removes the stored file when ParseFilePipe rejects the request', async () => {
      const res = await expectParity(
        post('/disk-parse-file', (f) => f.append('doc', file('not a png', 'x.png', 'image/png'))),
      );
      expect(res.status).toBe(400);
      await waitFor(() => {
        for (const name of names) expect(readdirSync(apps[name].dir)).toEqual([]);
      });
    });

    test('reports a storage engine error', async () => {
      // Large enough that the file is still arriving when the engine fails.
      const res = await expectParity(
        post('/unwritable', (f) => f.append('doc', file(new Uint8Array(512 * 1024), 'a.txt'))),
      );
      expect(res).toEqual({
        status: 500,
        body: { statusCode: 500, message: 'Internal server error' },
      });
    });

    const partial = (path: string, field: string) =>
      `POST ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\n` +
      'Content-Type: multipart/form-data; boundary=----nestboundary\r\n' +
      'Content-Length: 1000000\r\n\r\n' +
      '--' +
      '----nestboundary\r\n' +
      `Content-Disposition: form-data; name="${field}"; filename="a.bin"\r\n` +
      'Content-Type: application/octet-stream\r\n\r\npart';

    for (const [label, path, field, dirOf] of [
      ['dest', '/disk', 'docs', (dir: string) => dir],
      ["multer's diskStorage", '/engine-disk', 'doc', engineDir],
    ] as const) {
      test(`removes the partial file when the client disconnects mid-upload (${label})`, async () => {
        for (const name of names) {
          const dir = dirOf(apps[name].dir);
          const socket = connect(apps[name].port, '127.0.0.1');
          await once(socket, 'connect');
          socket.write(partial(path, field));
          try {
            await waitFor(() => expect(readdirSync(dir)).toHaveLength(1));
          } finally {
            socket.destroy();
          }
          await waitFor(() => expect(readdirSync(dir)).toEqual([]));
        }
      });
    }
  });

  describe('an interceptor bound earlier that answers mid-upload', () => {
    test('removes the partial file once the response is sent', async () => {
      for (const name of names) {
        const dir = apps[name].dir;
        const socket = connect(apps[name].port, '127.0.0.1');
        await once(socket, 'connect');
        const response = once(socket, 'data');
        socket.write(
          'POST /disk-timeout HTTP/1.1\r\nHost: 127.0.0.1\r\n' +
            'Content-Type: multipart/form-data; boundary=----nestboundary\r\n' +
            'Content-Length: 1000000\r\n\r\n' +
            '------nestboundary\r\n' +
            'Content-Disposition: form-data; name="docs"; filename="a.bin"\r\n' +
            'Content-Type: application/octet-stream\r\n\r\npart',
        );
        try {
          await waitFor(() => expect(readdirSync(dir)).toHaveLength(1));
          const [data] = await response;
          expect(String(data)).toMatch(/^HTTP\/1\.1 408 /);
          // The client stays connected: the upload is cut off by the server.
          await waitFor(() => expect(readdirSync(dir)).toEqual([]));
        } finally {
          socket.destroy();
        }
      }
    });
  });

  describe('streaming routes (buffered with multer)', () => {
    const payload = Buffer.alloc(48 * 1024, 'nest');
    const expectedHash = createHash('sha256').update(payload).digest('hex');
    const octet = (content: string | Uint8Array, name: string) =>
      file(content, name, 'application/octet-stream');

    test('produces the hash of the upload', async () => {
      const res = await expectParity(
        post('/hash', (f) => {
          f.append('purpose', 'backup');
          f.append('upload', octet(payload, 'blob.bin'));
        }),
      );
      expect(res.body).toEqual({
        hash: expectedHash,
        size: payload.length,
        originalname: 'blob.bin',
        body: { purpose: 'backup' },
      });
    });

    const tooLarge = {
      statusCode: 413,
      error: 'Payload Too Large',
      message: 'File too large',
    };

    test('rejects a file over fileSize', async () => {
      const res = await expectParity(
        post('/hash', (f) => f.append('upload', octet(Buffer.alloc(64 * 1024 + 1), 'big.bin'))),
      );
      expect(res.body).toEqual(tooLarge);
    });

    test('rejects a file over fileSize within the first chunk', async () => {
      const res = await expectParity(
        post('/hash-small', (f) => f.append('upload', octet('0123456789', 'small.bin'))),
      );
      expect(res.body).toEqual(tooLarge);
    });

    test('rejects a file in another field', async () => {
      const res = await expectParity(post('/hash', (f) => f.append('nope', file('x', 'x.txt'))));
      expect(res.body.message).toBe('Unexpected file field - nope');
    });
  });

  describe('a field named length', () => {
    test('is left as a text value, not read as an array length', async () => {
      const res = await expectParity(post('/none', (f) => f.append('length', '10')));
      expect(res.body.body).toEqual({ length: '10' });
    });
  });

  describe('abuse', () => {
    for (const evil of ['../../x.txt', '..\\..\\x.txt']) {
      test(`stores a file named ${evil} only inside dest, under a generated name`, async () => {
        const boundary = '----nestboundary';
        await expectParity(
          POST(
            '/disk',
            raw(
              boundary,
              `--${boundary}\r\n` +
                `Content-Disposition: form-data; name="docs"; filename="${evil}"\r\n` +
                'Content-Type: text/plain\r\n\r\nevil\r\n' +
                `--${boundary}--\r\n`,
            ),
          ),
        );
        for (const name of names) {
          const { dir } = apps[name];
          const stored = readdirSync(dir);
          expect(stored).toHaveLength(1);
          expect(stored[0]).toMatch(/^[0-9a-f]{32}$/);
          for (const up of ['../x.txt', '../../x.txt']) {
            expect(existsSync(join(dir, up))).toBe(false);
          }
          expect(readdirSync(join(dir, '..')).filter((entry) => entry === 'x.txt')).toEqual([]);
          rmSync(join(dir, stored[0]!));
        }
      });
    }

    test('Bun.serve answers 413 above serve.maxRequestBodySize before any handler runs', async () => {
      let ran = false;
      @Controller()
      class Capped {
        @Post('up')
        @UseInterceptors(FileInterceptor('f'))
        up(@UploadedFile() _file: unknown) {
          ran = true;
          return {};
        }
      }
      @Module({ controllers: [Capped] })
      class CappedModule {}
      const t = await bootstrap(CappedModule, { adapter: { serve: { maxRequestBodySize: 1024 } } });
      try {
        const res = await t.fetch(
          '/up',
          form((f) => f.append('f', file(new Uint8Array(4096), 'big.bin'))),
        );
        expect(res.status).toBe(413);
        expect(ran).toBe(false);
      } finally {
        await t.close();
      }
    });

    test('app.close() resolves quickly after a client dropped mid-upload', async () => {
      const t = await boot('bun');
      try {
        const socket = connect(t.port, '127.0.0.1');
        await once(socket, 'connect');
        socket.write(
          'POST /disk HTTP/1.1\r\nHost: 127.0.0.1\r\n' +
            'Content-Type: multipart/form-data; boundary=----nestboundary\r\n' +
            'Content-Length: 1000000\r\n\r\n' +
            '------nestboundary\r\n' +
            'Content-Disposition: form-data; name="docs"; filename="a.bin"\r\n' +
            'Content-Type: application/octet-stream\r\n\r\npart',
        );
        await waitFor(() => expect(readdirSync(t.dir)).toHaveLength(1));
        socket.destroy();
        await waitFor(() => expect(readdirSync(t.dir)).toEqual([]));
        const started = Date.now();
        await t.app.close();
        expect(Date.now() - started).toBeLessThan(2000);
      } finally {
        removeDirs(t.dir);
      }
    });
  });
});

describe('MulterModule.registerAsync with inject', () => {
  @Injectable()
  class Size {
    value = 2;
  }
  @Module({ providers: [Size], exports: [Size] })
  class SizeModule {}
  @Controller()
  class Plain {
    @Post('up')
    @UseInterceptors(FileInterceptor('f'))
    up(@UploadedFile() uploaded: { size: number }) {
      return { size: uploaded.size };
    }
  }

  test('hands the injected providers to the factory', async () => {
    @Module({
      imports: [
        MulterModule.registerAsync({
          imports: [SizeModule],
          inject: [Size],
          useFactory: (size: Size) => ({ limits: { fileSize: size.value } }),
        }),
      ],
      controllers: [Plain],
    })
    class InjectModule {}
    const t = await bootstrap(InjectModule);
    try {
      const res = await t.fetch(
        '/up',
        form((f) => f.append('f', file('123', 'a.txt'))),
      );
      expect(res.status).toBe(413);
    } finally {
      await t.close();
    }
  });
});

describe('multer utilities', () => {
  const storage = { tag: 'S' } as any;

  test('mergeMulterOptions drops a global storage only for a local dest without storage', () => {
    expect(mergeMulterOptions({ storage }, { dest: 'x' }).storage).toBeUndefined();
    expect(mergeMulterOptions({ storage }, { dest: 'x', storage: 'L' as any }).storage).toBe('L');
    expect(mergeMulterOptions({ storage }, { limits: { files: 1 } }).storage).toBe(storage);
  });

  test('applyDefaultLimits treats null and NaN limits as unset', () => {
    const { limits } = applyDefaultLimits({
      limits: { parts: null, fieldNestingDepth: NaN, fieldArrayIndexLimit: 7 } as any,
    }) as any;
    expect(limits).toMatchObject({ parts: 1000, fieldNestingDepth: 32, fieldArrayIndexLimit: 7 });
  });

  test('a wrapped fileFilter calls back once, with false and the error when it throws', () => {
    const calls: any[][] = [];
    const wrapped = (
      applyDefaultLimits({
        fileFilter: (_r: any, _f: any, cb: any) => {
          cb(null, true);
          cb(null, false);
        },
      }) as any
    ).fileFilter;
    wrapped({}, {}, (...args: any[]) => calls.push(args));
    expect(calls).toEqual([[null, true]]);

    const failed: any[][] = [];
    const boom = new Error('boom');
    const thrower = (
      applyDefaultLimits({
        fileFilter: () => {
          throw boom;
        },
      }) as any
    ).fileFilter;
    thrower({}, {}, (...args: any[]) => failed.push(args));
    expect(failed).toEqual([[boom, false]]);
  });

  const pending = () => {
    const res = new PassThrough();
    let next!: (err?: any) => void;
    const middleware = (_req: any, _res: any, n: (err?: any) => void) => (next = n);
    return { res, middleware, done: (err?: any) => next(err) };
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

  test('runMulter destroys a request that is still arriving when the response ends', async () => {
    for (const [req, destroyed] of [
      [{ complete: false }, true],
      [{ complete: true }, false],
      [{ complete: false, destroy: 'no' }, false],
    ] as [any, boolean][]) {
      let calls = 0;
      if (req.destroy === undefined) req.destroy = () => calls++;
      const { res, middleware, done } = pending();
      const running = runMulter(middleware, req, res);
      res.end();
      res.resume();
      await tick();
      expect(calls).toBe(destroyed ? 1 : 0);
      done();
      await running;
    }
  });

  test('runMulter stops watching the response once multer is done', async () => {
    let calls = 0;
    const req = { complete: false, destroy: () => calls++ };
    const { res, middleware, done } = pending();
    const running = runMulter(middleware, req, res);
    done();
    await running;
    res.end();
    res.resume();
    await tick();
    expect(calls).toBe(0);
  });

  test('runMulter copes with a missing request and a response that cannot be watched', async () => {
    const { res, middleware, done } = pending();
    const running = runMulter(middleware, undefined, res);
    res.end();
    res.resume();
    await tick();
    done();
    await running;
    await runMulter((_q, _s, next) => next(), undefined, undefined);
  });

  test('runMulter closes array gaps only in a body without a prototype', async () => {
    const sparse = () => {
      const a: string[] = [];
      a[3] = 'x';
      return a;
    };
    const plain = { tags: sparse() };
    await runMulter((_q, _s, next) => next(), { body: plain }, undefined);
    expect(plain.tags).toHaveLength(4);
    for (const body of [undefined, null, 'text']) {
      await runMulter((_q, _s, next) => next(), { body }, undefined);
    }
    const bare = Object.assign(Object.create(null), { tags: sparse() });
    await runMulter((_q, _s, next) => next(), { body: bare }, undefined);
    expect(bare.tags).toEqual(['x']);
  });

  test('rejectPrototypePoisoning leaves other bodies to their own parser', async () => {
    const poisoned = JSON.parse('{"__proto__":{"x":1}}');
    for (const req of [undefined, {}, { body: null }, { body: 'a' }, { body: poisoned }]) {
      await expect(rejectPrototypePoisoning(storage, req)).resolves.toBeUndefined();
    }
  });

  test('removeFilesOnPipeRejection removes files only for a request the pipes rejected', async () => {
    const err = new Error('rejected');
    const run = async (req: any) => {
      const removed: any[] = [];
      const res = new PassThrough();
      const store = { _removeFile: (_r: any, f: any, cb: () => void) => (removed.push(f), cb()) };
      const result = throwError(() => err).pipe(removeFilesOnPipeRejection(store, req, res));
      const delivered = await new Promise((resolve) =>
        result.subscribe({ error: (e) => resolve(e) }),
      );
      expect(delivered).toBe(err);
      res.end();
      res.resume();
      await tick();
      return removed;
    };
    const stored = { fieldname: 'f' };
    const flag = Symbol.for('nestjs:rejected-by-pipes');
    expect(await run({ file: stored, [flag]: true })).toEqual([stored]);
    expect(await run({ file: stored })).toEqual([]);
    expect(await run({ files: { a: [stored] } })).toEqual([]);
    expect(await run({ files: [stored], [flag]: true })).toEqual([stored]);
    expect(await run({ files: { a: [stored] }, [flag]: true })).toEqual([stored]);
    expect(await run({ [flag]: true })).toEqual([]);
    expect(await run(undefined)).toEqual([]);
    expect(await run({ file: stored, [flag]: false })).toEqual([]);
  });

  test("transformException keeps what is not multer's, and maps by code", () => {
    expect(transformException(undefined)).toBeUndefined();
    const odd = { code: 'OTHER' } as any;
    expect(transformException(odd)).toBe(odd);
    const bad = Object.assign(new Error('worded differently'), { code: 'LIMIT_FILE_SIZE' });
    expect(transformException(bad)).toMatchObject({ status: 413 });
    const byMessage = Object.assign(new Error('File too large'), { code: 'SOMETHING_ELSE' });
    expect(transformException(byMessage)).toMatchObject({ status: 413 });
  });

  test('loadMulter passes on a thrown value that is not an error', () => {
    let caught: unknown = 'unset';
    try {
      loadMulter(() => {
        throw undefined;
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeUndefined();
  });
});

describe('MulterModule.registerAsync', () => {
  @Controller()
  class Plain {
    @Post('up')
    @UseInterceptors(FileInterceptor('f'))
    up(@UploadedFile() uploaded: { size: number }) {
      return { size: uploaded.size };
    }
  }

  // The 2-byte limit is applied: 3 bytes are refused with 413, 2 pass.
  const expectLimitOfTwo = async (module: new () => unknown) => {
    const t = await bootstrap(module);
    try {
      const big = await t.fetch(
        '/up',
        form((f) => f.append('f', file('123', 'a.txt'))),
      );
      expect(big.status).toBe(413);
      const ok = await t.fetch(
        '/up',
        form((f) => f.append('f', file('12', 'a.txt'))),
      );
      expect(await readBody(ok)).toEqual({ size: 2 });
    } finally {
      await t.close();
    }
  };

  test('applies the options of the factory', async () => {
    @Module({
      imports: [MulterModule.registerAsync({ useFactory: () => ({ limits: { fileSize: 2 } }) })],
      controllers: [Plain],
    })
    class AsyncModule {}
    await expectLimitOfTwo(AsyncModule);
  });

  test('applies the options of a useClass factory', async () => {
    @Injectable()
    class OptionsFactory implements MulterOptionsFactory {
      createMulterOptions() {
        return { limits: { fileSize: 2 } };
      }
    }
    @Module({
      imports: [MulterModule.registerAsync({ useClass: OptionsFactory })],
      controllers: [Plain],
    })
    class ClassModule {}
    await expectLimitOfTwo(ClassModule);
  });

  test('applies the options of a useExisting factory', async () => {
    @Injectable()
    class OptionsFactory implements MulterOptionsFactory {
      createMulterOptions() {
        return { limits: { fileSize: 2 } };
      }
    }
    @Module({ providers: [OptionsFactory], exports: [OptionsFactory] })
    class OptionsModule {}
    @Module({
      imports: [
        MulterModule.registerAsync({ imports: [OptionsModule], useExisting: OptionsFactory }),
      ],
      controllers: [Plain],
    })
    class ExistingModule {}
    await expectLimitOfTwo(ExistingModule);
  });
});

// Ported from nestjs/nest v12.6.3 integration/file-upload/e2e/fastify.spec.ts (MIT), where the
// behavior is the same under multer (Express).
describe('multer fields and handlers that ignore the file', () => {
  @Controller()
  class Fields {
    @Post('fields')
    @UseInterceptors(NoFilesInterceptor())
    fields(@Body() body: object) {
      return { keys: Object.keys(body) };
    }
    @Post('ignore-stream')
    @UseInterceptors(FileInterceptor('upload'))
    ignore(@UploadedFile() uploaded: { originalname: string }) {
      return { name: uploaded.originalname };
    }
  }
  @Module({ controllers: [Fields] })
  class FieldsModule {}

  const payload = Buffer.alloc(4 * 1024 * 1024, 1);
  const upload = (i: number) => file(payload, `f${i}.bin`, 'application/octet-stream');

  test('field names that would pollute a prototype do not, and are not a 500', async () => {
    const t = await bootstrap(FieldsModule);
    try {
      // the status and body real Express/multer answers, measured on the same app
      const invalid = {
        message: 'Invalid field name',
        error: 'Bad Request',
        statusCode: 400,
      };
      const answers: [string, number, unknown][] = [
        ['constructor', 201, { keys: ['constructor'] }],
        ['__proto__[x]', 400, invalid],
        ['a[constructor]', 201, { keys: ['a'] }],
        ['constructor[prototype][x]', 400, invalid],
        ['a[constructor][prototype][x]', 400, invalid],
        ['a[__proto__][x]', 400, invalid],
      ];
      for (const [name, status, body] of answers) {
        const res = await t.fetch(
          '/fields',
          form((f) => f.append(name, '1')),
        );
        expect(res.status).toBe(status);
        expect(await res.json()).toEqual(body);
        expect(({} as Record<string, unknown>).x).toBeUndefined();
        expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'x')).toBe(false);
      }
    } finally {
      await t.close();
    }
  });

  test('responds without cutting off the upload when the handler ignores the stream', async () => {
    const t = await bootstrap(FieldsModule);
    try {
      for (let i = 0; i < 3; i++) {
        const res = await t.fetch(
          '/ignore-stream',
          form((f) => f.append('upload', upload(i))),
        );
        expect(res.status).toBe(201);
        expect(await res.json()).toEqual({ name: `f${i}.bin` });
      }
    } finally {
      await t.close();
    }
  });

  test('keeps a kept-alive connection reusable when the handler ignores the stream', async () => {
    const t = await bootstrap(FieldsModule);
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const sockets = new Set<unknown>();
    try {
      for (let i = 0; i < 3; i++) {
        const boundary = '----nestboundary';
        const buffer = Buffer.concat([
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="upload"; filename="f${i}.bin"\r\n` +
              'Content-Type: application/octet-stream\r\n\r\n',
          ),
          payload,
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]);
        const res = await new Promise<{ status: number; text: string }>((resolve, reject) => {
          const req = httpRequest(
            `${t.url}/ignore-stream`,
            {
              method: 'POST',
              agent,
              headers: {
                'content-type': `multipart/form-data; boundary=${boundary}`,
                'content-length': buffer.length,
              },
            },
            (response) => {
              let text = '';
              response.on('data', (chunk) => (text += chunk));
              response.on('end', () => resolve({ status: response.statusCode!, text }));
            },
          );
          req.on('socket', (socket) => sockets.add(socket));
          req.on('error', reject);
          req.end(buffer);
        });
        expect(res.status).toBe(201);
        expect(JSON.parse(res.text)).toEqual({ name: `f${i}.bin` });
      }
      expect(sockets.size).toBe(1);
    } finally {
      agent.destroy();
      await t.close();
    }
  });
});
