import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { Controller, Get, Module, Render, Res } from '@nestjs/common';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ViewEngineOption } from '../src/index.js';
import { bootstrap, type TestApp } from './helpers.js';

@Controller()
class PageController {
  @Get()
  @Render('index')
  index() {
    return { name: 'Tom' };
  }
  @Get('missing')
  @Render('nope')
  missing() {
    return {};
  }
}
@Module({ controllers: [PageController] })
class PageModule {}

let views: string;
beforeAll(async () => {
  views = await mkdtemp(join(tmpdir(), 'bunnest-views-'));
  await writeFile(join(views, 'index.ejs'), '<h1>Hello <%= name %></h1>');
  await writeFile(join(views, 'index.hbs'), '<h1>Hello {{name}}</h1>');
  await writeFile(join(views, 'index.pug'), 'h1 Hello #{name}');
  await writeFile(join(views, 'index.txt'), 'Hello NAME');
});

const custom: ViewEngineOption = {
  extension: 'txt',
  async render(file, data) {
    return (await Bun.file(file).text()).replace('NAME', (data as { name: string }).name);
  },
};

for (const [label, engine] of [
  ['ejs', 'ejs'],
  ['hbs', 'hbs'],
  ['pug', 'pug'],
  ['custom render()', custom],
] as const) {
  describe(`view engine: ${label}`, () => {
    let t: TestApp;
    beforeAll(async () => {
      t = await bootstrap(PageModule, {
        configure: (app) => {
          app.setBaseViewsDir(views);
          app.setViewEngine(engine);
        },
      });
    });
    afterAll(() => t.close());

    it('renders @Render() templates as HTML', async () => {
      const r = await t.fetch('/');
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(await r.text()).toBe(label === 'custom render()' ? 'Hello Tom' : '<h1>Hello Tom</h1>');
    });

    it('answers 500 when the view does not exist', async () => {
      expect((await t.fetch('/missing')).status).toBe(500);
    });
  });
}

describe('app.engine() lookup like Express', () => {
  const tpl: Parameters<TestApp['adapter']['engine']>[1] = (file, data, cb) => {
    Bun.file(file)
      .text()
      .then((s) => cb(null, `tpl:${s.replace('NAME', (data as { name: string }).name)}`), cb);
  };
  beforeAll(async () => {
    await writeFile(join(views, 'index.tpl'), 'Hello NAME');
    await writeFile(join(views, 'only.tpl'), 'Only NAME');
  });

  @Controller()
  class TplController {
    @Get('dot')
    @Render('index')
    dot() {
      return { name: 'Tom' };
    }
    @Get('ext')
    @Render('index.tpl')
    ext() {
      return { name: 'Tom' };
    }
  }
  @Module({ controllers: [TplController] })
  class TplModule {}

  it('finds an engine registered as "tpl" for view engine ".tpl"', async () => {
    const t = await bootstrap(TplModule, {
      configure: (app) => {
        app.setBaseViewsDir(views);
        app.engine('tpl', tpl);
        app.set('view engine', '.tpl');
      },
    });
    try {
      expect(await (await t.fetch('/dot')).text()).toBe('tpl:Hello Tom');
    } finally {
      await t.close();
    }
  });

  it('uses the engine of the view name extension, not the default engine', async () => {
    const t = await bootstrap(TplModule, {
      configure: (app) => {
        app.setBaseViewsDir(views);
        app.engine('.tpl', tpl);
        app.set('view engine', 'ejs');
      },
    });
    try {
      expect(await (await t.fetch('/ext')).text()).toBe('tpl:Hello Tom');
    } finally {
      await t.close();
    }
  });

  it('renders a view with an extension when only app.engine() is set', async () => {
    const t = await bootstrap(TplModule, {
      configure: (app) => {
        app.setBaseViewsDir(views);
        app.engine('tpl', tpl);
      },
    });
    try {
      expect(await (await t.fetch('/ext')).text()).toBe('tpl:Hello Tom');
      expect((await t.fetch('/dot')).status).toBe(500);
    } finally {
      await t.close();
    }
  });
});

describe('render() without a callback', () => {
  @Controller()
  class DirectController {
    @Get()
    index(@Res() res: { render(view: string, data: object): void }) {
      res.render('nothere', {});
    }
  }
  @Module({ controllers: [DirectController] })
  class DirectModule {}

  it('answers 500 when the view is missing, instead of hanging', async () => {
    const t = await bootstrap(DirectModule, {
      configure: (app) => {
        app.setBaseViewsDir(views);
        app.setViewEngine('ejs');
      },
    });
    try {
      const r = await t.fetch('/', { signal: AbortSignal.timeout(1000) });
      expect(r.status).toBe(500);
    } finally {
      await t.close();
    }
  });
});
