import 'reflect-metadata';
import { afterEach, describe, expect, it } from 'bun:test';
import {
  type ArgumentsHost,
  type CanActivate,
  Catch,
  type DynamicModule,
  type ExecutionContext,
  Injectable,
  Module,
  NotFoundException,
  ParseIntPipe,
  Scope,
  UnauthorizedException,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { APP_FILTER, NestFactory } from '@nestjs/core';
import {
  Args,
  ArgsType,
  Field,
  GqlExecutionContext,
  type GqlExceptionFilter,
  type GqlOptionsFactory,
  GraphQLModule,
  ID,
  InputType,
  Int,
  Mutation,
  ObjectType,
  Query,
  Resolver,
} from '@nestjs/graphql';
import type { ApolloDriverConfig } from '@nestjs/apollo';
import { BunAdapter } from '@softtor/bunnest-platform';
import { Type } from 'class-transformer';
import { Length, Max, MaxLength, Min } from 'class-validator';
import { join } from 'node:path';
import { BunApolloDriver } from '../src/apollo.js';

// Ports of nestjs/nest v12.6.3 integration/graphql-code-first and graphql-schema-first e2e specs.
// Differences from the official files: BunApolloDriver and BunAdapter instead of ApolloDriver and
// Express; requests go through adapter.fetch, not a TCP listener, instead of supertest. Dropped
// fixtures: the Subscription resolvers and PubSub (graphql-ws is not supported), DateScalar (no
// asserted query uses it) and DataInterceptor (an identity tap).

// ---- code-first fixtures (integration/graphql-code-first/src) ----

@ObjectType()
class Recipe {
  @Field(() => ID) id!: string;
  @Field() title!: string;
  @Field({ nullable: true }) description?: string;
  @Field() creationDate!: Date;
  @Field(() => [String]) ingredients!: string[];
}

@InputType()
class NewRecipeInput {
  @Field()
  @MaxLength(30)
  title!: string;

  @Field({ nullable: true })
  @Length(30, 255)
  description?: string;

  @Type(() => String)
  @Field(() => [String])
  ingredients!: string[];
}

@ArgsType()
class RecipesArgs {
  @Field(() => Int)
  @Min(0)
  skip = 0;

  @Field(() => Int)
  @Min(1)
  @Max(50)
  take = 25;
}

@Injectable()
class RecipesService {
  async create(_data: NewRecipeInput): Promise<Recipe> {
    return { id: 3 } as any;
  }
  async findOneById(_id: string): Promise<Recipe> {
    return {} as any;
  }
  async findAll(_args: RecipesArgs): Promise<Recipe[]> {
    return [] as Recipe[];
  }
  async remove(_id: string): Promise<boolean> {
    return true;
  }
}

@Injectable()
class AuthGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const gqlContext = GqlExecutionContext.create(context);
    if (gqlContext) {
      throw new UnauthorizedException();
    }
    return true;
  }
}

@Catch(UnauthorizedException)
class UnauthorizedFilter implements GqlExceptionFilter {
  catch(_exception: any, _host: ArgumentsHost) {
    return new Error('Unauthorized error');
  }
}

@Resolver(() => Recipe)
class RecipesResolver {
  constructor(private readonly recipesService: RecipesService) {}

  @UseGuards(AuthGuard)
  @Query(() => Recipe)
  async recipe(@Args('id') id: string): Promise<Recipe> {
    const recipe = await this.recipesService.findOneById(id);
    if (!recipe) {
      throw new NotFoundException(id);
    }
    return recipe;
  }

  @Query(() => [Recipe])
  recipes(@Args() recipesArgs: RecipesArgs): Promise<Recipe[]> {
    return this.recipesService.findAll(recipesArgs);
  }

  @Mutation(() => Recipe)
  async addRecipe(@Args('newRecipeData') newRecipeData: NewRecipeInput): Promise<Recipe> {
    return this.recipesService.create(newRecipeData);
  }

  @Mutation(() => Boolean)
  async removeRecipe(@Args('id') id: string) {
    return this.recipesService.remove(id);
  }
}

@Module({
  providers: [
    RecipesResolver,
    RecipesService,
    { provide: APP_FILTER, useClass: UnauthorizedFilter },
  ],
})
class RecipesModule {}

@Module({
  imports: [
    RecipesModule,
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: BunApolloDriver,
      includeStacktraceInErrorResponses: false,
      autoSchemaFile: true,
    }),
  ],
})
class CodeFirstModule {}

// ---- schema-first fixtures (integration/graphql-schema-first/src) ----

interface Cat {
  readonly id: number;
  readonly name: string;
  readonly age: number;
}

@Injectable()
class CatsService {
  private readonly cats: Cat[] = [{ id: 1, name: 'Cat', age: 5 }];
  create(cat: Cat): Cat {
    this.cats.push(cat);
    return cat;
  }
  findAll(): Cat[] {
    return this.cats;
  }
  findOneById(id: number): Cat {
    return this.cats.find((cat) => cat.id === id)!;
  }
}

@Injectable({ scope: Scope.REQUEST })
class CatsRequestScopedService {
  static COUNTER = 0;
  private readonly cats: Cat[] = [{ id: 1, name: 'Cat', age: 5 }];
  constructor() {
    CatsRequestScopedService.COUNTER++;
  }
  create(cat: Cat): Cat {
    this.cats.push(cat);
    return cat;
  }
  findAll(): Cat[] {
    return this.cats;
  }
  findOneById(id: number): Cat {
    return this.cats.find((cat) => cat.id === id)!;
  }
}

@Injectable()
class CatsGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    GqlExecutionContext.create(context);
    return true;
  }
}

@Resolver('Cat')
class CatsResolvers {
  constructor(private readonly catsService: CatsService) {}

  @Query()
  @UseGuards(CatsGuard)
  async getCats() {
    return this.catsService.findAll();
  }

  @Query('cat')
  async findOneById(@Args('id', ParseIntPipe) id: number): Promise<Cat> {
    return this.catsService.findOneById(id);
  }

  @Mutation('createCat')
  async create(@Args() args: Cat): Promise<Cat> {
    return this.catsService.create(args);
  }
}

@Module({ providers: [CatsService, CatsResolvers] })
class CatsModule {
  static enableRequestScope(): DynamicModule {
    return {
      module: CatsModule,
      providers: [
        { provide: CatsService, useClass: CatsRequestScopedService, scope: Scope.REQUEST },
      ],
    };
  }
}

const typePaths = [join(import.meta.dirname, 'fixtures', '*.graphql')];

@Module({
  imports: [
    CatsModule,
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: BunApolloDriver,
      includeStacktraceInErrorResponses: true,
      typePaths,
    }),
  ],
})
class SchemaFirstModule {}

@Module({
  imports: [
    CatsModule,
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: BunApolloDriver,
      useFactory: async () => ({ typePaths }),
    }),
  ],
})
class AsyncApplicationModule {}

class ClassConfigService implements GqlOptionsFactory {
  createGqlOptions(): ApolloDriverConfig {
    return { typePaths };
  }
}

@Module({
  imports: [
    CatsModule,
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: BunApolloDriver,
      useClass: ClassConfigService,
    }),
  ],
})
class AsyncClassApplicationModule {}

@Injectable()
class ConfigService implements GqlOptionsFactory {
  createGqlOptions(): ApolloDriverConfig {
    return { typePaths };
  }
}

@Module({ providers: [ConfigService], exports: [ConfigService] })
class ConfigModule {}

@Module({
  imports: [
    CatsModule,
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: BunApolloDriver,
      imports: [ConfigModule],
      useExisting: ConfigService,
    }),
  ],
})
class AsyncExistingApplicationModule {}

// ---- helpers ----

type App = Awaited<ReturnType<typeof NestFactory.create>>;
let app: App;

afterEach(async () => {
  await app?.close();
});

async function boot(module: new () => unknown, pipes = false) {
  app = await NestFactory.create(module as any, new BunAdapter(), { logger: false });
  if (pipes) app.useGlobalPipes(new ValidationPipe());
  await app.init();
}

async function gql(query: string) {
  const res = await (app.getHttpAdapter() as BunAdapter).fetch(
    new Request('http://localhost/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operationName: null, variables: {}, query }),
    }),
  );
  return { status: res.status, body: await res.json() };
}

const getCats = '{\n  getCats {\n    id\n  }\n}\n';
const getCatsResult = { data: { getCats: [{ id: 1 }] } };

// ---- specs ----

describe('GraphQL - Code-first', () => {
  it('should return query result', async () => {
    await boot(CodeFirstModule);
    const res = await gql('{\n  recipes {\n    id\n  }\n}\n');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { recipes: [] } });
  });
});

describe('GraphQL - Guards', () => {
  it('should throw an error', async () => {
    await boot(CodeFirstModule);
    const res = await gql('{\n  recipe(id: "3") {\n    id\n  }\n}\n');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: null,
      errors: [
        {
          message: 'Unauthorized error',
          locations: [{ line: 2, column: 3 }],
          path: ['recipe'],
          extensions: { code: 'INTERNAL_SERVER_ERROR' },
        },
      ],
    });
  });
});

describe('GraphQL Pipes', () => {
  it('should throw an error', async () => {
    await boot(CodeFirstModule, true);
    const res = await gql(
      'mutation {\n  addRecipe(newRecipeData: {title: "test", ingredients: []}) {\n    id\n  }\n}\n',
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: null,
      errors: [
        {
          extensions: {
            code: 'BAD_REQUEST',
            originalError: {
              error: 'Bad Request',
              message: ['description must be longer than or equal to 30 characters'],
              statusCode: 400,
            },
          },
          locations: [{ column: 3, line: 2 }],
          message: 'Bad Request Exception',
          path: ['addRecipe'],
        },
      ],
    });
  });
});

describe('GraphQL', () => {
  it('should return query result', async () => {
    await boot(SchemaFirstModule);
    const res = await gql(getCats);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(getCatsResult);
  });
});

describe('GraphQL request scoped', () => {
  it('should create resolver for each incoming request', async () => {
    @Module({
      imports: [
        CatsModule.enableRequestScope(),
        GraphQLModule.forRoot({ driver: BunApolloDriver, typePaths }),
      ],
    })
    class RequestScopedModule {}
    await boot(RequestScopedModule);
    for (let i = 0; i < 3; i++) {
      const res = await gql(getCats);
      expect(res.status).toBe(200);
      expect(res.body).toEqual(getCatsResult);
    }
    expect(CatsRequestScopedService.COUNTER).toEqual(3);
  });
});

describe('GraphQL (async configuration)', () => {
  it('should return query result', async () => {
    await boot(AsyncApplicationModule);
    const res = await gql(getCats);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(getCatsResult);
  });
});

describe('GraphQL (async class)', () => {
  it('should return query result', async () => {
    await boot(AsyncClassApplicationModule);
    const res = await gql(getCats);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(getCatsResult);
  });
});

describe('GraphQL (async existing)', () => {
  it('should return query result', async () => {
    await boot(AsyncExistingApplicationModule);
    const res = await gql(getCats);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(getCatsResult);
  });
});
