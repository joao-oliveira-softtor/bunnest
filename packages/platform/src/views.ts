import { join, resolve, extname } from 'node:path';

export interface ViewEngine {
  /** Render the template file at `file` with `data` to an HTML string. */
  render(file: string, data: object): string | Promise<string>;
  /** File extension appended when the view name has none, e.g. `ejs`. */
  extension?: string;
}

export type ViewEngineOption = 'ejs' | 'hbs' | 'handlebars' | 'pug' | ViewEngine;

export type EngineCallback = (
  path: string,
  options: object,
  cb: (err: unknown, html?: string) => void,
) => void;

export class ViewRenderer {
  private engine: ViewEngine | string | null = null;
  private readonly engines = new Map<string, ViewEngine>();
  private dirs: string[] = [resolve('views')];
  /** The `views` setting as given, which Express hands to engines as `options.settings.views`. */
  private viewsSetting: string | string[] = resolve('views');

  setEngine(engine: ViewEngineOption | string): void {
    this.engine = engine;
  }

  /** Express-style `app.engine(ext, (path, options, callback) => ...)`. */
  registerEngine(ext: string, fn: EngineCallback): void {
    const extension = ext.replace(/^\./, '');
    this.engines.set(extension, {
      extension,
      render: (file, data) =>
        new Promise((ok, fail) =>
          fn(file, { settings: { views: this.viewsSetting }, ...data }, (e, html) =>
            e ? fail(e) : ok(html ?? ''),
          ),
        ),
    });
  }

  setDirs(dirs: string | string[]): void {
    this.viewsSetting = dirs;
    this.dirs = (Array.isArray(dirs) ? dirs : [dirs]).map((d) => resolve(d));
  }

  get configured(): boolean {
    return this.engine !== null || this.engines.size > 0;
  }

  private defaultEngine(): ViewEngine {
    if (!this.engine) throw new Error('No view engine configured. Call app.setViewEngine() first.');
    if (typeof this.engine !== 'string') return this.engine;
    const name = this.engine.replace(/^\./, '');
    return this.engines.get(name) ?? builtin(name as 'ejs');
  }

  async render(view: string, data: object): Promise<string> {
    // Express: the view's own extension picks the engine, else the default engine applies.
    const engine = this.engines.get(extname(view).slice(1)) ?? this.defaultEngine();
    const ext = engine.extension;
    const name = ext && !extname(view) ? `${view}.${ext}` : view;
    for (const dir of this.dirs) {
      // Express: `<view>.<ext>`, else `<view>/index.<ext>`
      for (const file of [
        join(dir, name),
        join(
          dir,
          view.slice(0, view.length - extname(view).length),
          `index${ext ? `.${ext}` : extname(view)}`,
        ),
      ]) {
        if (await Bun.file(file).exists()) return engine.render(file, data);
      }
    }
    throw new Error(`View "${view}" not found in ${this.dirs.join(', ')}`);
  }
}

function builtin(name: 'ejs' | 'hbs' | 'handlebars' | 'pug'): ViewEngine {
  switch (name) {
    default:
      throw new Error(
        `Unknown view engine "${name}". Pass an object with a render() method for custom engines.`,
      );
    case 'ejs':
      return {
        extension: 'ejs',
        async render(file, data) {
          // @ts-ignore optional package
          const ejs = interop(await import('ejs').catch(notInstalled('ejs')));
          return ejs.renderFile(file, data, { async: true });
        },
      };
    case 'hbs':
    case 'handlebars':
      return {
        extension: 'hbs',
        async render(file, data) {
          // @ts-ignore optional package
          const hbs = interop(await import('handlebars').catch(notInstalled('handlebars')));
          return hbs.compile(await Bun.file(file).text())(data);
        },
      };
    case 'pug':
      return {
        extension: 'pug',
        async render(file, data) {
          // @ts-ignore optional package
          const pug = interop(await import('pug').catch(notInstalled('pug')));
          return pug.renderFile(file, data as Record<string, unknown>);
        },
      };
  }
}

// The engines are imported by literal name so that `bun build --compile` puts the installed ones in
// the executable; the .catch() keeps a missing one from being a build error.
const interop = (mod: any): any => mod.default ?? mod;

function notInstalled(pkg: string): () => never {
  return () => {
    throw new Error(`View engine "${pkg}" is not installed. Run: bun add ${pkg}`);
  };
}
