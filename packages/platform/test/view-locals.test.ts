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
