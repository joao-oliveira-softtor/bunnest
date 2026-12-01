import { Controller, Get, Module, Render, Res } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrap, type TestApp } from './helpers.js';

@Controller()
class PageController {
  @Get('page')
  @Render('page')
  page() {
    return { title: 'T' };
  }
  @Get('override')
  @Render('page')
  override() {
    return { site: 'X', title: 'T' };
  }
  @Get('plain')
  @Render('plain')
  plain() {
    return { title: 'T' };
  }
  @Get('manual')
  manual(@Res() res: any) {
    return res.render('page', { title: 'R' });
  }
}
@Module({ controllers: [PageController] })
class PageModule {}

let views: string;
beforeAll(async () => {
  views = await mkdtemp(join(tmpdir(), 'bunnest-locals-'));
  await writeFile(join(views, 'plain.tpl'), 'unused');
  await writeFile(
    join(views, 'page.ejs'),
    "<%= site %>|<%= typeof user !== 'undefined' ? user : '-' %>|<%= title %>",
  );
});

describe('app.setLocal and res.locals', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootstrap(PageModule, {
      configure: (app) => {
        app.setBaseViewsDir(views);
        app.setViewEngine('ejs');
        app.setLocal('site', 'S');
        app.use((req: any, res: any, next: () => void) => {
          if (req.query.u) res.locals.user = 'u';
          next();
        });
      },
    });
  });
  afterAll(() => t.close());

  it('merges app locals, res.locals and handler data for @Render', async () => {
    expect(await (await t.fetch('/page?u=1')).text()).toBe('S|u|T');
    expect(await (await t.fetch('/page')).text()).toBe('S|-|T');
  });
  it('lets handler data win over app locals', async () => {
    expect(await (await t.fetch('/override')).text()).toBe('X|-|T');
  });
  it('applies the same merge to res.render()', async () => {
    expect(await (await t.fetch('/manual')).text()).toBe('S|-|R');
  });
});

describe('app.set, engine, enable and disable', () => {
  const run = async (configure: (app: any) => void, path = '/plain') => {
    const t = await bootstrap(PageModule, { configure });
    try {
      const r = await t.fetch(path);
      return { status: r.status, text: await r.text(), headers: r.headers };
    } finally {
      await t.close();
    }
  };
  const tpl = (_p: string, o: any, cb: (e: unknown, h?: string) => void) =>
    cb(null, 'custom:' + o.title);

  it('app.set("views") and app.set("view engine") render @Render', async () => {
    const r = await run((app) => {
      app.set('views', views);
      app.set('view engine', 'ejs');
      app.setLocal('site', 'S');
    }, '/page');
    expect(r.text).toBe('S|-|T');
  });
  it('registers a callback engine in either order', async () => {
    const a = await run((app) => {
      app.set('views', views);
      app.set('view engine', 'tpl');
      app.engine('.tpl', tpl);
    });
    expect(a.text).toBe('custom:T');
    const b = await run((app) => {
      app.set('views', views);
      app.engine('tpl', tpl);
      app.set('view engine', 'tpl');
    });
    expect(b.text).toBe('custom:T');
  });
  it('turns an engine callback error into a 500', async () => {
    const r = await run((app) => {
      app.set('views', views);
      app.engine('tpl', (_p: string, _o: object, cb: (e: unknown) => void) => cb(new Error('x')));
      app.set('view engine', 'tpl');
    });
    expect(r.status).toBe(500);
  });
  it('disable("x-powered-by") does not throw and sends no X-Powered-By', async () => {
    const r = await run((app) => {
      app.disable('x-powered-by');
      app.set('views', views);
      app.set('view engine', 'tpl');
      app.engine('tpl', tpl);
    });
    expect(r.status).toBe(200);
    expect(r.headers.get('x-powered-by')).toBeNull();
  });
  it('app.set(key) reads back the value', async () => {
    const t = await bootstrap(PageModule, { configure: (app) => app.set('views', views) });
    try {
      expect(t.app.set('views')).toBe(views);
      expect(t.app.enable('foo')).toBeDefined();
      expect(t.app.set('foo')).toBe(true);
      expect(t.app.disable('foo').set('foo')).toBe(false);
    } finally {
      await t.close();
    }
  });
});
