import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const PLATFORM = join(import.meta.dir, '..');
const REQUIRED = [
  '@nestjs/common',
  '@nestjs/core',
  'cors',
  'path-to-regexp',
  'proxy-addr',
  'reflect-metadata',
  'rxjs',
];
const OPTIONAL = ['ejs', 'handlebars', 'multer', 'pug', 'qs'];
// Optional packages of Nest itself, which these apps do not use
const EXTERNAL = [
  '@nestjs/microservices',
  '@nestjs/microservices/*',
  '@nestjs/platform-express',
  '@nestjs/websockets',
  '@nestjs/websockets/*',
  'class-transformer',
  'class-validator',
];

let root: string;
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'bunnest-compile-')));
  await mkdir(join(root, 'views'));
  await writeFile(join(root, 'views/index.ejs'), '<h1>Hello <%= name %></h1>');
  await writeFile(join(root, 'views/index.hbs'), '<h1>Hello {{name}}</h1>');
  await writeFile(join(root, 'views/index.pug'), 'h1 Hello #{name}');
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** Compiles `entry` in a project that has only `packages` installed, then deletes the project. */
async function compile(entry: string, packages: string[], flags: string[]): Promise<string> {
  const project = await mkdtemp(join(root, 'project-'));
  await cp(join(PLATFORM, 'src'), join(project, 'src'), { recursive: true });
  await cp(join(PLATFORM, 'test/compile', entry), join(project, 'test/compile', entry));
  await writeFile(join(project, 'package.json'), '{ "type": "module" }');
  await cp(join(PLATFORM, '../../tsconfig.base.json'), join(project, 'tsconfig.json'));
  for (const name of packages) {
    const link = join(project, 'node_modules', name);
    await mkdir(dirname(link), { recursive: true });
    await symlink(await realpath(join(PLATFORM, 'node_modules', name)), link, 'junction');
  }
  const outfile = `${project}.exe`;
  const build = Bun.spawn(
    [
      process.execPath,
      'build',
      '--compile',
      ...flags,
      ...EXTERNAL.map((name) => `--external=${name}`),
      `./test/compile/${entry}`,
      `--outfile=${outfile}`,
    ],
    { cwd: project, stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(build.stdout).text(),
    new Response(build.stderr).text(),
    build.exited,
  ]);
  if (code !== 0) throw new Error(`bun build failed:\n${stdout}${stderr}`);
  await rm(project, { recursive: true });
  return outfile;
}

const modes: [string, string[]][] = [['bun build --compile', []]];
// Ahead-of-time compilation (`bun compile`) arrived in Bun 1.5
if (Bun.semver.satisfies(Bun.version, '>=1.5.0')) modes.push(['bun compile', ['--aot']]);

describe.each(modes)('an executable from %s', (_, flags) => {
  it('includes multer, qs and the view engines', async () => {
    const executable = await compile('app.ts', [...REQUIRED, ...OPTIONAL], flags);
    for (const engine of ['ejs', 'hbs', 'pug']) {
      const server = Bun.spawn([executable], {
        cwd: root,
        env: { ...process.env, VIEWS_DIR: join(root, 'views'), VIEW_ENGINE: engine },
        stdout: 'pipe',
        stderr: 'inherit',
      });
      try {
        const { value } = await server.stdout.getReader().read();
        const url = new TextDecoder().decode(value).trim();
        const view = await fetch(`${url}/view`);
        expect(await view.text()).toContain('<h1>Hello Tom</h1>');
        if (engine !== 'ejs') continue;

        expect(await (await fetch(`${url}/hello`)).json()).toEqual({ hello: 'compiled' });
        expect(await (await fetch(`${url}/query?a[b]=1`)).json()).toEqual({ a: { b: '1' } });
        const body = new FormData();
        body.set('file', new Blob(['12345']), 'a.txt');
        const upload = await fetch(`${url}/upload`, { method: 'POST', body });
        expect(await upload.json()).toEqual({ size: 5 });
      } finally {
        server.kill();
        await server.exited;
      }
    }
  }, 180_000);

  it('builds without the optional packages and says what to install', async () => {
    const executable = await compile('missing.ts', REQUIRED, flags);
    const run = Bun.spawn([executable], { cwd: root, stdout: 'pipe', stderr: 'inherit' });
    expect(await new Response(run.stdout).json()).toEqual({
      body: { hello: 'compiled' },
      multer: expect.stringContaining('bun add multer'),
      qs: expect.stringContaining('bun add qs'),
    });
  }, 180_000);
});
