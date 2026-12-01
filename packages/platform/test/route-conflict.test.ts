import { afterEach, describe, expect, it } from 'bun:test';
import {
  Controller,
  Get,
  Module,
  Param,
  Version,
  VersioningType,
  type NestApplicationOptions,
  type RouteConflictPolicyLevel,
  type Type,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { RouteConflictException } from '@nestjs/core/errors/exceptions/route-conflict.exception.js';
import { BunAdapter, type NestBunApplication } from '../src/index.js';

// Fixtures ported from nestjs/nest v12.6.3 integration/route-conflict/src.
@Controller('users')
class UsersController {
  @Get(':userId')
  byId(@Param('userId') userId: string) {
    return { handler: 'byId', userId };
  }
  @Get('me')
  me() {
    return { handler: 'me' };
  }
}
@Controller({ path: 'users' })
class UserImagesController {
  @Get('images')
  images() {
    return { handler: 'images' };
  }
  @Get('images/:imageId')
  imageById(@Param('imageId') imageId: string) {
    return { handler: 'imageById', imageId };
  }
}
@Module({ controllers: [UsersController, UserImagesController] })
class MultiUserModule {}

@Controller()
class DuplicateAController {
  @Get('users/me')
  me() {
    return { from: 'A' };
  }
}
@Controller()
class DuplicateBController {
  @Get('users/me')
  me() {
    return { from: 'B' };
  }
}
@Module({ controllers: [DuplicateAController, DuplicateBController] })
class DuplicateModule {}

@Controller('accounts')
class AccountsController {
  @Get(':id')
  byId(@Param('id') id: string) {
    return { handler: 'byId', id };
  }
  @Get(':username')
  byUsername(@Param('username') username: string) {
    return { handler: 'byUsername', username };
  }
}
@Module({ controllers: [AccountsController] })
class SameShapeModule {}

@Controller({ host: ['a.example.com', 'a.example.com'] })
class RepeatedHostController {
  @Get('users/me')
  me() {
    return { from: 'repeated' };
  }
}
@Controller({ host: ['a.example.com', 'b.example.com'] })
class TwoHostsController {
  @Get('users/me')
  me() {
    return { from: 'two-hosts' };
  }
}
@Module({ controllers: [RepeatedHostController, TwoHostsController] })
class HostListModule {}

@Controller({ path: 'users', version: '1' })
class UsersMeController {
  @Get('me')
  me() {
    return { handler: 'me' };
  }
}
@Controller({ path: 'users' })
class UsersWildcardController {
  @Get('profile')
  profile() {
    return { handler: 'profile' };
  }
  @Version('1')
  @Get('*')
  catchAll() {
    return { handler: 'catchAll' };
  }
}
@Module({ controllers: [UsersMeController, UsersWildcardController] })
class VersionedWildcardModule {}

@Controller({ path: 'users', host: ':tenant.example.com' })
class TenantController {
  @Get()
  findAll() {
    return { from: 'tenant' };
  }
}
@Controller({ path: 'users', host: 'admin.example.com' })
class AdminController {
  @Get()
  findAll() {
    return { from: 'admin' };
  }
}
@Module({ controllers: [TenantController, AdminController] })
class HostPatternModule {}

@Controller('users')
class LowerUsersController {
  @Get()
  lower() {
    return { handler: 'lower' };
  }
}
@Controller('Users')
class UpperUsersController {
  @Get()
  upper() {
    return { handler: 'upper' };
  }
}
@Controller('orders')
class LowerOrdersController {
  @Get(':id')
  byId(@Param('id') id: string) {
    return { handler: 'byId', id };
  }
}
@Controller('Orders')
class UpperOrdersController {
  @Get('pending')
  pending() {
    return { handler: 'pending' };
  }
}
@Module({
  controllers: [
    LowerUsersController,
    UpperUsersController,
    LowerOrdersController,
    UpperOrdersController,
  ],
})
class PathCaseModule {}

@Controller('encoded')
class UpperHexController {
  @Get('%2F')
  upperHex() {
    return { handler: 'upperHex' };
  }
}
@Controller('encoded')
class LowerHexController {
  @Get('%2f')
  lowerHex() {
    return { handler: 'lowerHex' };
  }
}
@Module({ controllers: [UpperHexController, LowerHexController] })
class PercentEncodedModule {}

@Controller('files')
class WildcardController {
  @Get('*path')
  catchAll() {
    return { handler: 'catchAll' };
  }
  @Get(':fileId')
  byId(@Param('fileId') fileId: string) {
    return { handler: 'byId', fileId };
  }
  @Get('readme')
  readme() {
    return { handler: 'readme' };
  }
}
@Module({ controllers: [WildcardController] })
class WildcardModule {}

@Controller()
class OptionalGroupController {
  @Get('users{/:userId}')
  find(@Param('userId') userId?: string) {
    return { handler: 'find', userId };
  }
  @Get('users/:userId')
  byId(@Param('userId') userId: string) {
    return { handler: 'byId', userId };
  }
}
@Controller('releases')
class MixedSegmentController {
  @Get('v:version')
  byVersion(@Param('version') version: string) {
    return { handler: 'byVersion', version };
  }
  @Get('v1')
  v1() {
    return { handler: 'v1' };
  }
}
@Controller('files')
class FileNameController {
  @Get(':name.:ext')
  byName(@Param('name') name: string, @Param('ext') ext: string) {
    return { handler: 'byName', name, ext };
  }
  @Get('readme')
  readme() {
    return { handler: 'readme' };
  }
}

/** The spec's `Test.createTestingModule({ controllers: [c] })`. */
const only = (c: Type<unknown>): Type<unknown> => {
  // oxlint-disable-next-line typescript/no-extraneous-class -- a bare module to hold the controller
  class M {}
  Module({ controllers: [c] })(M);
  return M;
};

interface Built {
  app: NestBunApplication;
  warnings: string[];
}
let built: NestBunApplication | undefined;

afterEach(async () => {
  await built?.close();
  built = undefined;
});

/** The spec's `buildApp`: the app is created with a warning-capturing logger, not yet initialised. */
async function buildApp(module: Type<unknown>, options: NestApplicationOptions = {}) {
  const warnings: string[] = [];
  const app = await NestFactory.create<NestBunApplication>(module, new BunAdapter(), {
    ...options,
    logger: false,
  });
  app.useLogger({
    log: () => {},
    warn: (message: unknown) => warnings.push(String(message)),
    error: () => {},
    debug: () => {},
    verbose: () => {},
    fatal: () => {},
  });
  return { app, warnings } as Built;
}

/** The spec's `listenOnLoopback`: build, then listen on an ephemeral port. */
async function start(module: Type<unknown>, options: NestApplicationOptions = {}) {
  const b = await buildApp(module, options);
  built = b.app;
  await b.app.listen(0);
  const url = await b.app.getUrl();
  const get = async (path: string, init?: RequestInit) => {
    const res = await fetch(url + path, init);
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* keep text */
    }
    return { status: res.status, body };
  };
  return { ...b, url, get };
}

interface MultiUserCase {
  description: string;
  duplicate?: RouteConflictPolicyLevel;
  shadow?: RouteConflictPolicyLevel;
  expectsBoot: boolean;
  expectedWarnings: number;
}

// `GET /users/:userId` is registered first and shadows `GET /users/me` and `GET /users/images`.
const SHADOW_PAIRS_IN_MULTI_USER = 2;

const MULTI_USER_CASES: MultiUserCase[] = [
  {
    description: 'unset policy leaves the silent shadow in place',
    expectsBoot: true,
    expectedWarnings: 0,
  },
  {
    description: 'duplicate=off, shadow=off is silent',
    duplicate: 'off',
    shadow: 'off',
    expectsBoot: true,
    expectedWarnings: 0,
  },
  {
    description: 'duplicate=off, shadow=warn logs one warning per shadow pair',
    duplicate: 'off',
    shadow: 'warn',
    expectsBoot: true,
    expectedWarnings: SHADOW_PAIRS_IN_MULTI_USER,
  },
  {
    description: 'duplicate=off, shadow=error aborts bootstrap',
    duplicate: 'off',
    shadow: 'error',
    expectsBoot: false,
    expectedWarnings: 0,
  },
  {
    description: 'duplicate=warn, shadow=off has nothing to warn about',
    duplicate: 'warn',
    shadow: 'off',
    expectsBoot: true,
    expectedWarnings: 0,
  },
  {
    description: 'duplicate=warn, shadow=warn warns only on shadow pairs',
    duplicate: 'warn',
    shadow: 'warn',
    expectsBoot: true,
    expectedWarnings: SHADOW_PAIRS_IN_MULTI_USER,
  },
  {
    description: 'duplicate=error, shadow=off boots because no duplicates exist',
    duplicate: 'error',
    shadow: 'off',
    expectsBoot: true,
    expectedWarnings: 0,
  },
  {
    description: 'duplicate=error, shadow=warn boots and warns on shadows only',
    duplicate: 'error',
    shadow: 'warn',
    expectsBoot: true,
    expectedWarnings: SHADOW_PAIRS_IN_MULTI_USER,
  },
  {
    description: 'duplicate=error, shadow=error aborts bootstrap',
    duplicate: 'error',
    shadow: 'error',
    expectsBoot: false,
    expectedWarnings: 0,
  },
];

describe('Route conflict policy (declaration strategy)', () => {
  describe('multi-user fixture (cross-controller shadow)', () => {
    for (const testCase of MULTI_USER_CASES) {
      it(testCase.description, async () => {
        const conflictPolicy =
          testCase.duplicate === undefined && testCase.shadow === undefined
            ? undefined
            : { duplicate: testCase.duplicate, shadow: testCase.shadow };
        const b = await buildApp(MultiUserModule, { routeConflictPolicy: conflictPolicy });
        if (testCase.expectsBoot) {
          await b.app.init();
          built = b.app;
          expect(b.warnings).toHaveLength(testCase.expectedWarnings);
        } else {
          await expect(b.app.init()).rejects.toThrow();
        }
      });
    }

    it('with no policy, `/users/me` is silently routed to `:userId`', async () => {
      const t = await start(MultiUserModule);
      expect(await t.get('/users/me')).toEqual({
        status: 200,
        body: { handler: 'byId', userId: 'me' },
      });
      expect(await t.get('/users/images')).toEqual({
        status: 200,
        body: { handler: 'byId', userId: 'images' },
      });
    });

    it('with shadow=warn, the warning message names both endpoints', async () => {
      const t = await start(MultiUserModule, { routeConflictPolicy: { shadow: 'warn' } });
      const joined = t.warnings.join('\n');
      expect(joined).toContain('/users/me');
      expect(joined).toContain('/users/images');
      expect(joined).toContain('/users/:userId');
    });
  });

  describe('duplicate fixture', () => {
    it('with duplicate=off, both controllers boot and the first one wins', async () => {
      const t = await start(DuplicateModule, { routeConflictPolicy: { duplicate: 'off' } });
      expect(await t.get('/users/me')).toEqual({ status: 200, body: { from: 'A' } });
      expect(t.warnings).toHaveLength(0);
    });

    it('with duplicate=warn, a single warning is emitted', async () => {
      const t = await start(DuplicateModule, { routeConflictPolicy: { duplicate: 'warn' } });
      expect(t.warnings).toHaveLength(1);
      expect(t.warnings[0]).toContain('/users/me');
    });

    it('with duplicate=error, bootstrap is aborted', async () => {
      const b = await buildApp(DuplicateModule, { routeConflictPolicy: { duplicate: 'error' } });
      await expect(b.app.init()).rejects.toThrow();
    });

    it('with no policy, the first duplicate wins', async () => {
      const t = await start(DuplicateModule);
      expect(await t.get('/users/me')).toEqual({ status: 200, body: { from: 'A' } });
    });

    it('with only shadow=error, the duplicate-only fixture still boots', async () => {
      const t = await start(DuplicateModule, { routeConflictPolicy: { shadow: 'error' } });
      expect(t.warnings).toHaveLength(0);
    });
  });

  describe('host pattern fixture', () => {
    it('with no policy, `admin.example.com` is silently routed to `:tenant.example.com`', async () => {
      const t = await start(HostPatternModule);
      expect(await t.get('/users', { headers: { Host: 'admin.example.com' } })).toEqual({
        status: 200,
        body: { from: 'tenant' },
      });
    });

    it('with shadow=warn, the shadowed host-bound route is reported', async () => {
      const t = await start(HostPatternModule, { routeConflictPolicy: { shadow: 'warn' } });
      expect(t.warnings).toHaveLength(1);
      expect(t.warnings[0]).toContain('AdminController#findAll');
      expect(t.warnings[0]).toContain('TenantController#findAll');
    });

    it('with shadow=error, bootstrap is aborted', async () => {
      const b = await buildApp(HostPatternModule, { routeConflictPolicy: { shadow: 'error' } });
      await expect(b.app.init()).rejects.toThrow();
    });
  });

  describe('same-shape fixture', () => {
    it('with shadow=error, bootstrap is aborted with the aggregated RouteConflictException', async () => {
      const b = await buildApp(SameShapeModule, { routeConflictPolicy: { shadow: 'error' } });
      await expect(b.app.init()).rejects.toBeInstanceOf(RouteConflictException);
    });

    it('with shadow=warn, one warning is emitted and the first route wins', async () => {
      const t = await start(SameShapeModule, { routeConflictPolicy: { shadow: 'warn' } });
      expect(t.warnings).toHaveLength(1);
      expect(t.warnings[0]).toContain('/accounts/:username');
      expect(await t.get('/accounts/alice')).toEqual({
        status: 200,
        body: { handler: 'byId', id: 'alice' },
      });
    });
  });

  describe('host-list fixture', () => {
    for (const routeConflictPolicy of [{ duplicate: 'off' }, { duplicate: 'error' }] as const) {
      it(`keeps a route whose host list only partly matches a repeated one (${JSON.stringify(routeConflictPolicy)})`, async () => {
        const t = await start(HostListModule, { routeConflictPolicy });
        expect(await t.get('/users/me', { headers: { Host: 'a.example.com' } })).toEqual({
          status: 200,
          body: { from: 'repeated' },
        });
        expect(await t.get('/users/me', { headers: { Host: 'b.example.com' } })).toEqual({
          status: 200,
          body: { from: 'two-hosts' },
        });
      });
    }
  });

  describe('path case fixture', () => {
    it('with duplicate=warn, shadow=warn, warns of the duplicate and of the shadow, as Express matches paths in any case', async () => {
      const t = await start(PathCaseModule, {
        routeConflictPolicy: { duplicate: 'warn', shadow: 'warn' },
      });
      expect(t.warnings).toEqual([
        'Duplicate route: GET /users is registered by both LowerUsersController#lower and UpperUsersController#upper.',
        'Route GET /Orders/pending (UpperOrdersController#pending) is shadowed by GET /orders/:id (LowerOrdersController#byId). The first-registered route will match all matching requests on order-sensitive adapters.',
      ]);
      expect(await t.get('/Users')).toEqual({ status: 200, body: { handler: 'lower' } });
      expect(await t.get('/Orders/pending')).toEqual({
        status: 200,
        body: { handler: 'byId', id: 'pending' },
      });
    });

    it('with duplicate=error, aborts bootstrap for paths that differ by case only', async () => {
      const b = await buildApp(PathCaseModule, {
        routeConflictPolicy: { duplicate: 'error', shadow: 'off' },
      });
      await expect(b.app.init()).rejects.toThrow(
        'Duplicate route: GET /users is registered by both LowerUsersController#lower and UpperUsersController#upper.',
      );
    });
  });

  describe('percent-encoded fixture', () => {
    it('with duplicate=warn, reports percent-encoded text that differs by the case of its hex digits', async () => {
      const t = await start(PercentEncodedModule, { routeConflictPolicy: { duplicate: 'warn' } });
      expect(t.warnings).toEqual([
        'Duplicate route: GET /encoded/%2F is registered by both UpperHexController#upperHex and LowerHexController#lowerHex.',
      ]);
      expect(await t.get('/encoded/%2f')).toEqual({ status: 200, body: { handler: 'upperHex' } });
    });
  });
});

describe('Route resolution strategy: specificity', () => {
  describe('with the multi-user fixture', () => {
    const boot = () => start(MultiUserModule, { routeResolutionStrategy: 'specificity' });

    it('routes `/users/me` to the static handler, not `:userId`', async () => {
      expect(await (await boot()).get('/users/me')).toEqual({
        status: 200,
        body: { handler: 'me' },
      });
    });

    it('routes `/users/images` to the images handler, not `:userId`', async () => {
      expect(await (await boot()).get('/users/images')).toEqual({
        status: 200,
        body: { handler: 'images' },
      });
    });

    it('routes `/users/images/42` to the imageById handler', async () => {
      expect(await (await boot()).get('/users/images/42')).toEqual({
        status: 200,
        body: { handler: 'imageById', imageId: '42' },
      });
    });

    it('routes `/users/abc` to the byId handler with the userId param', async () => {
      expect(await (await boot()).get('/users/abc')).toEqual({
        status: 200,
        body: { handler: 'byId', userId: 'abc' },
      });
    });

    it('routes `/users/123` to the byId handler with the userId param', async () => {
      expect(await (await boot()).get('/users/123')).toEqual({
        status: 200,
        body: { handler: 'byId', userId: '123' },
      });
    });

    it('returns 404 for the controller root `/users` (no handler declared there)', async () => {
      expect((await (await boot()).get('/users')).status).toBe(404);
    });

    it('returns 404 for paths deeper than any declared route', async () => {
      expect((await (await boot()).get('/users/me/details')).status).toBe(404);
    });

    it('returns 404 for an unrelated path with the same prefix shape', async () => {
      expect((await (await boot()).get('/admin/me')).status).toBe(404);
    });

    it('returns 404 for the root path', async () => {
      expect((await (await boot()).get('/')).status).toBe(404);
    });

    it('returns 404 for a known path on the wrong HTTP method', async () => {
      expect((await (await boot()).get('/users/me', { method: 'POST' })).status).toBe(404);
    });
  });

  describe('combined with routeConflictPolicy', () => {
    it('boots without error when shadow=error and specificity ordering resolves all shadows', async () => {
      const b = await buildApp(MultiUserModule, {
        routeResolutionStrategy: 'specificity',
        routeConflictPolicy: { shadow: 'error' },
      });
      built = b.app;
      await expect(b.app.init()).resolves.toBeDefined(); // Bun: `.resolves.not.toThrow()` fails on a resolved object
    });

    it('routes correctly when both options are active together', async () => {
      const t = await start(MultiUserModule, {
        routeResolutionStrategy: 'specificity',
        routeConflictPolicy: { shadow: 'warn' },
      });
      expect(await t.get('/users/me')).toEqual({ status: 200, body: { handler: 'me' } });
      expect(await t.get('/users/42')).toEqual({
        status: 200,
        body: { handler: 'byId', userId: '42' },
      });
    });
  });
});

describe('Route conflicts in path-to-regexp syntax', () => {
  describe('a route with an optional group declared first', () => {
    it('serves the requests of the route after it', async () => {
      const t = await start(only(OptionalGroupController));
      expect((await t.get('/users/5')).body).toEqual({ handler: 'find', userId: '5' });
    });

    it('is reported as shadowing that route', async () => {
      const t = await start(only(OptionalGroupController), {
        routeConflictPolicy: { shadow: 'warn' },
      });
      expect(t.warnings).toHaveLength(1);
      expect(t.warnings[0]).toContain('/users/:userId');
      expect(t.warnings[0]).toContain('/users{/:userId}');
    });
  });

  describe('a segment mixing text and a param declared first', () => {
    it('serves the requests of a literal route after it', async () => {
      const t = await start(only(MixedSegmentController));
      expect((await t.get('/releases/v1')).body).toEqual({ handler: 'byVersion', version: '1' });
    });

    it('is reported as shadowing that route', async () => {
      const t = await start(only(MixedSegmentController), {
        routeConflictPolicy: { shadow: 'warn' },
      });
      expect(t.warnings).toHaveLength(1);
      expect(t.warnings[0]).toContain('/releases/v1');
      expect(t.warnings[0]).toContain('/releases/v:version');
    });

    it('is registered after that route with the specificity strategy', async () => {
      const t = await start(only(MixedSegmentController), {
        routeResolutionStrategy: 'specificity',
      });
      expect((await t.get('/releases/v1')).body).toEqual({ handler: 'v1' });
      expect((await t.get('/releases/v2')).body).toEqual({ handler: 'byVersion', version: '2' });
    });
  });

  describe('a segment mixing params that a literal route cannot match', () => {
    it('lets the application start with shadow=error', async () => {
      const t = await start(only(FileNameController), { routeConflictPolicy: { shadow: 'error' } });
      expect((await t.get('/files/readme')).body).toEqual({ handler: 'readme' });
      expect((await t.get('/files/notes.txt')).body).toEqual({
        handler: 'byName',
        name: 'notes',
        ext: 'txt',
      });
    });
  });
});

// WildcardModule: GET /files/*path, GET /files/:fileId, GET /files/readme, in that order.
// Every unique pair overlaps, so the detector reports 3 shadow pairs.
const WILDCARD_SHADOW_PAIRS = 3;

describe('Route conflict policy with wildcards (declaration strategy)', () => {
  it('with no policy, the wildcard silently swallows every request', async () => {
    const t = await start(WildcardModule);
    expect(await t.get('/files/readme')).toEqual({ status: 200, body: { handler: 'catchAll' } });
    expect(await t.get('/files/42')).toEqual({ status: 200, body: { handler: 'catchAll' } });
    expect(t.warnings).toHaveLength(0);
  });

  it('with shadow=warn, emits one warning per overlapping pair', async () => {
    const t = await start(WildcardModule, { routeConflictPolicy: { shadow: 'warn' } });
    expect(t.warnings).toHaveLength(WILDCARD_SHADOW_PAIRS);
  });

  it('with shadow=warn, the warnings name the wildcard, param and literal routes', async () => {
    const t = await start(WildcardModule, { routeConflictPolicy: { shadow: 'warn' } });
    const joined = t.warnings.join('\n');
    expect(joined).toContain('/files/*path');
    expect(joined).toContain('/files/:fileId');
    expect(joined).toContain('/files/readme');
  });

  it('with shadow=error, bootstrap is aborted', async () => {
    const b = await buildApp(WildcardModule, { routeConflictPolicy: { shadow: 'error' } });
    await expect(b.app.init()).rejects.toThrow();
  });

  it('with duplicate=error alone, bootstrap succeeds (no duplicates exist)', async () => {
    const t = await start(WildcardModule, { routeConflictPolicy: { duplicate: 'error' } });
    expect(t.warnings).toHaveLength(0);
  });
});

describe('Route resolution strategy with wildcards: specificity', () => {
  const boot = () => start(WildcardModule, { routeResolutionStrategy: 'specificity' });

  it('routes `/files/readme` to the literal handler (literal beats param and wildcard)', async () => {
    expect(await (await boot()).get('/files/readme')).toEqual({
      status: 200,
      body: { handler: 'readme' },
    });
  });

  it('routes `/files/42` to the param handler (param beats wildcard)', async () => {
    expect(await (await boot()).get('/files/42')).toEqual({
      status: 200,
      body: { handler: 'byId', fileId: '42' },
    });
  });

  it('routes `/files/some/nested/path` to the wildcard handler (only wildcard matches multi-segment)', async () => {
    expect(await (await boot()).get('/files/some/nested/path')).toEqual({
      status: 200,
      body: { handler: 'catchAll' },
    });
  });

  it('routes unknown single-segment paths to the param handler, not the wildcard', async () => {
    expect(await (await boot()).get('/files/anything-here')).toEqual({
      status: 200,
      body: { handler: 'byId', fileId: 'anything-here' },
    });
  });

  it('returns 404 for the controller root `/files` (wildcard requires at least one extra segment)', async () => {
    expect((await (await boot()).get('/files')).status).toBe(404);
  });

  it('returns 404 for paths outside the controller prefix', async () => {
    expect((await (await boot()).get('/other/path')).status).toBe(404);
  });

  it('returns 404 for the root path', async () => {
    expect((await (await boot()).get('/')).status).toBe(404);
  });

  it('returns 404 for a known path on the wrong HTTP method', async () => {
    expect((await (await boot()).get('/files/readme', { method: 'POST' })).status).toBe(404);
  });
});

describe('Route conflict policy (URI versioning + wildcard)', () => {
  async function startVersioned(options: NestApplicationOptions = {}) {
    const b = await buildApp(VersionedWildcardModule, options);
    b.app.enableVersioning({ type: VersioningType.URI });
    built = b.app;
    await b.app.listen(0);
    const url = await b.app.getUrl();
    return async (path: string) => {
      const res = await fetch(url + path);
      const text = await res.text();
      return { status: res.status, body: res.status === 200 ? JSON.parse(text) : text };
    };
  }

  describe('runtime routing under URI versioning', () => {
    it('routes GET /v1/users/me to the literal handler (UsersMeController)', async () => {
      const get = await startVersioned();
      expect(await get('/v1/users/me')).toEqual({ status: 200, body: { handler: 'me' } });
    });

    it('routes GET /v1/users/anything to the versioned wildcard handler', async () => {
      const get = await startVersioned();
      expect(await get('/v1/users/anything')).toEqual({
        status: 200,
        body: { handler: 'catchAll' },
      });
    });

    it('routes GET /v1/users/a/b/c to the wildcard (absorbs multi-segment tail)', async () => {
      const get = await startVersioned();
      expect(await get('/v1/users/a/b/c')).toEqual({ status: 200, body: { handler: 'catchAll' } });
    });

    it('routes GET /v1/users/ to the wildcard as well', async () => {
      const get = await startVersioned();
      expect(await get('/v1/users/')).toEqual({ status: 200, body: { handler: 'catchAll' } });
    });

    it('does not route the bare GET /v1/users to the wildcard, as Express does not', async () => {
      const get = await startVersioned();
      expect((await get('/v1/users')).status).toBe(404);
    });

    it('routes the unversioned handler outside the /v1 prefix', async () => {
      const get = await startVersioned();
      expect(await get('/users/profile')).toEqual({ status: 200, body: { handler: 'profile' } });
    });
  });

  it('still routes correctly through the deferred-registration path when a conflict policy is set', async () => {
    const get = await startVersioned({ routeConflictPolicy: { duplicate: 'error' } });
    expect(await get('/v1/users/me')).toEqual({ status: 200, body: { handler: 'me' } });
    expect(await get('/v1/users/anything')).toEqual({ status: 200, body: { handler: 'catchAll' } });
  });
});
