import 'reflect-metadata';
import {
  All,
  Controller,
  Get,
  type MiddlewareConsumer,
  Module,
  type NestModule,
  Param,
  Req,
  Version,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { RouterModule } from '@nestjs/core';

/** Sets `X-Middleware: ran`, to tell which requests a middleware saw. */
export function markMiddleware(_req: unknown, res: any, next: () => void) {
  (res.raw ?? res).setHeader('X-Middleware', 'ran');
  next();
}

// ---- fall-through

// Each controller has a literal route for version 2 and a less specific
// ":id" route for other versions: a request for "/<prefix>/me" in another
// version skips the literal route and falls through to ":id".

@Controller('items')
export class VersionedController {
  @Get('me')
  @Version('2')
  me() {
    return 'me v2';
  }

  @Get(':id')
  @Version('1')
  byId(@Param('id') id: string) {
    return `id v1 ${id}`;
  }
}

@Controller('neutral')
export class NeutralController {
  @Get('me')
  @Version('2')
  me() {
    return 'me v2';
  }

  @Get(':id')
  @Version(VERSION_NEUTRAL)
  byId(@Param('id') id: string) {
    return `id neutral ${id}`;
  }
}

@Controller('many')
export class ManyVersionsController {
  @Get('me')
  @Version('2')
  me() {
    return 'me v2';
  }

  @Get(':id')
  @Version(['1', '3'])
  byId(@Param('id') id: string) {
    return `id v1|v3 ${id}`;
  }
}

@Controller('any')
export class AllMethodsController {
  @Get('me')
  @Version('2')
  me() {
    return 'me v2';
  }

  @All(':id')
  @Version('1')
  byId(@Param('id') id: string) {
    return `all v1 ${id}`;
  }
}

@Module({
  controllers: [
    VersionedController,
    NeutralController,
    ManyVersionsController,
    AllMethodsController,
  ],
})
export class FallThroughModule {}

@Controller({ path: 'tenants', host: ':tenant.example.com' })
export class TenantController {
  @Get('me')
  me() {
    return 'tenant me';
  }
}

@Controller('tenants')
export class AnyHostController {
  @Get(':id')
  byId(@Param('id') id: string) {
    return `any host ${id}`;
  }
}

@Module({ controllers: [TenantController, AnyHostController] })
export class HostFallThroughModule {}

// ---- route-params

// Two versions of one route name their parameter differently: both routes
// match "/users/<id>", and each handler must see only its own parameter.

@Controller({ path: 'users', version: '1' })
export class UsersV1Controller {
  @Get(':id')
  find(@Param() params: Record<string, string>) {
    return params;
  }
}

@Controller({ path: 'users', version: '2' })
export class UsersV2Controller {
  @Get(':userId')
  find(@Param() params: Record<string, string>) {
    return params;
  }
}

@Controller({ path: 'reports', version: '1' })
export class ReportsV1Controller {
  @Get(':name.:ext')
  find(@Param() params: Record<string, string>) {
    const response: Record<string, string> = { version: '1', ...params };
    return response;
  }
}

@Controller({ path: 'reports', version: '2' })
export class ReportsV2Controller {
  @Get(':name{.:locale}.:ext')
  find(@Param() params: Record<string, string>) {
    const response: Record<string, string> = { version: '2', ...params };
    return response;
  }
}

@Module({
  controllers: [UsersV1Controller, UsersV2Controller, ReportsV1Controller, ReportsV2Controller],
})
export class RouteParamsModule {}

// ---- request-route

const describeRoute = (req: any) => ({
  path: req.route?.path,
  methods: req.route?.methods,
});

@Controller('cats')
export class RequestRouteController {
  @Get(':id')
  findOne(@Req() req: any) {
    return describeRoute(req);
  }

  @All('any/:id')
  any(@Req() req: any) {
    return describeRoute(req);
  }
}

@Module({ controllers: [RequestRouteController] })
export class RequestRouteModule {}

// ---- wildcards

@Controller('admin')
export class AdminController {
  @Get()
  index() {
    return 'admin index';
  }

  // The legacy form, converted to "{*path}"
  @Get('*')
  catchAll() {
    return 'admin catch-all';
  }
}

@Controller('named')
export class NamedWildcardController {
  @Get('{*path}')
  catchAll(@Param('path') path: string[] | undefined) {
    return { path: path ?? null };
  }
}

@Controller('optional')
export class OptionalParamController {
  @Get('{:id}')
  byId(@Param('id') id: string | undefined) {
    return { id: id ?? null };
  }
}

@Controller()
export class ShapesController {
  @Get('docs{/}')
  docs() {
    return 'docs';
  }

  @Get('files{.json}')
  files() {
    return 'files';
  }

  @Get('users{/:id}/posts')
  posts(@Param() params: Record<string, string>) {
    return params;
  }

  @Get('wild/*splat')
  splat(@Param('splat') splat: string[]) {
    return splat;
  }
}

@Module({
  controllers: [
    AdminController,
    NamedWildcardController,
    OptionalParamController,
    ShapesController,
  ],
})
export class WildcardsModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(markMiddleware)
      .forRoutes(AdminController, NamedWildcardController, OptionalParamController);
  }
}

@Controller()
export class RootCatchAllController {
  @Get('*')
  catchAll() {
    return 'catch-all';
  }
}

@Module({ controllers: [RootCatchAllController] })
export class RootCatchAllModule {}

// Served at "/" and "/<locale>": nothing comes before the optional group
@Controller('{/:locale}')
export class LocaleController {
  @Get()
  index(@Param('locale') locale: string | undefined) {
    return { locale: locale ?? null };
  }
}

@Module({ controllers: [LocaleController] })
export class RootOptionalGroupModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(markMiddleware).forRoutes(LocaleController);
  }
}

@Controller('cats')
export class OptionalGroupCatsController {
  @Get()
  index(@Param('lang') lang: string | undefined) {
    return { lang: lang ?? null };
  }
}

@Module({ controllers: [OptionalGroupCatsController] })
export class OptionalGroupCatsModule {}

@Controller('dogs')
export class OptionalGroupDogsController {
  @Get()
  index(@Param('lang') lang: string | undefined) {
    return { lang: lang ?? null };
  }
}

@Module({ controllers: [OptionalGroupDogsController] })
export class OptionalGroupDogsModule {}

// The optional group is the path of a RouterModule route, not of a controller
@Module({
  imports: [
    OptionalGroupCatsModule,
    OptionalGroupDogsModule,
    RouterModule.register([
      { path: '{/:lang}', module: OptionalGroupCatsModule },
      {
        path: 'v1',
        children: [{ path: '{/:lang}', module: OptionalGroupDogsModule }],
      },
    ]),
  ],
})
export class RouterModuleOptionalGroupModule {}

// ---- trailing-slash

// The catch-all comes first, so that Express (registration order) gives it
// every path, while Fastify and Node pick the most specific route
@Controller('files')
export class FilesController {
  // The legacy form, converted to "{*path}" where supported
  @Get('*')
  catchAll() {
    return 'catch-all';
  }

  @Get('public')
  public() {
    return 'public';
  }

  @Get(':id')
  byId() {
    return 'by id';
  }
}

@Module({ controllers: [FilesController] })
export class TrailingSlashModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(markMiddleware).exclude('files/public').forRoutes(FilesController);
  }
}
