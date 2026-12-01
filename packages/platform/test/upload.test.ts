import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FileInterceptor, MulterModule } from '../src/index.js';
import { loadMulter } from '../src/multer/multer/multer.utils.js';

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
