// Ported from the NestJS v12.6.3 integration suite (http-adapters/e2e/views.spec.ts, express blocks; MIT).
import { afterEach, describe, expect, it } from 'bun:test';
import { bootstrap, type TestApp } from './helpers.js';
import { partialsEngine, VIEWS_DIR, ViewsModule } from './official/views/views.module.js';
import { request } from './supertest.js';

const setupEngine = (app: any) => {
  app.engine('tpl', partialsEngine.__express);
  app.setBaseViewsDir(VIEWS_DIR);
  app.setViewEngine('tpl');
};

// @Render() through an Express-style engine, which reads the views directory from the settings
describe('@Render() (express engine)', () => {
  let t: TestApp;

  afterEach(() => t.close());

  const boot = async () => {
    t = await bootstrap(ViewsModule, {
      configure: (app: any) => {
        app.use((req: unknown, res: { locals: any }, next: (err?: unknown) => void) => {
          res.locals.user = 'Kamil';
          // The data the handler returns wins
          res.locals.message = 'Bye';
          next();
        });
        setupEngine(app);
      },
    });
  };

  it('should render the view, with the partials the engine finds through the views directory', async () => {
    await boot();
    const res = await request(t).get('/page');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.text).toBe('<h1>Hello</h1><footer>2026</footer>');
  });

  it('should pass res.locals to the view, under the data the handler returns', async () => {
    await boot();
    const res = await request(t).get('/locals');

    expect(res.status).toBe(200);
    expect(res.text).toBe('<p>Hello Kamil</p>');
  });

  it('should fall back to the index file of a directory named like the view', async () => {
    await boot();
    const res = await request(t).get('/section');

    expect(res.status).toBe(200);
    expect(res.text).toBe('<h1>Hello section</h1>');
  });

  it('should fall back to <view>/index when the view is named with its extension', async () => {
    await boot();
    const res = await request(t).get('/section-ext');

    expect(res.status).toBe(200);
    expect(res.text).toBe('<h1>Hello section</h1>');
  });

  it('should render a view that decodes the data it is given', async () => {
    await boot();
    const res = await request(t).get('/decode?next=%252Fhome');

    expect(res.status).toBe(200);
    expect(res.text).toBe('<a href="/home">Continue</a>\n');
  });

  it('should answer a view that fails with a URIError as a server error', async () => {
    await boot();
    const res = await request(t).get('/decode?next=%25');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ statusCode: 500, message: 'Internal server error' });
  });

  it('should still answer a path param it cannot decode with 400', async () => {
    await boot();
    const res = await request(t).get('/pages/%E0%A4%A');

    expect(res.status).toBe(400);
    expect(res.body).toEqual(expect.objectContaining({ statusCode: 400, error: 'Bad Request' }));
  });
});

// app.setLocal() sets the application-wide locals (Express' app.locals)
describe('app.setLocal() (express engine)', () => {
  let t: TestApp;

  afterEach(() => t.close());

  const boot = async (middleware?: (req: unknown, res: any, next: () => void) => void) => {
    t = await bootstrap(ViewsModule, {
      configure: (app: any) => {
        // Before the engine is set, as in the docs
        app.setLocal('user', 'Kamil');
        if (middleware) app.use(middleware);
        setupEngine(app);
      },
    });
  };

  it('should pass the value to every view', async () => {
    await boot();
    const res = await request(t).get('/locals');

    expect(res.status).toBe(200);
    expect(res.text).toBe('<p>Hello Kamil</p>');
  });

  it('should let res.locals win over it', async () => {
    await boot((req, res, next) => {
      res.locals.user = 'Mysliwiec';
      next();
    });
    const res = await request(t).get('/locals');

    expect(res.text).toBe('<p>Hello Mysliwiec</p>');
  });
});
