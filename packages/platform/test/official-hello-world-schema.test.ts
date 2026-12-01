// Ported from the NestJS v12.6.3 integration suite (hello-world e2e: schema-in-pipes.spec.ts and
// standard-schema-serializer.spec.ts; MIT), https://github.com/nestjs/nest/tree/v12.6.3/integration/hello-world.
// `@standard-schema/spec` is not installed here (type-only import upstream), so the minimal type is declared below.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  Body,
  Controller,
  createParamDecorator,
  Get,
  Injectable,
  Module,
  Param,
  Post,
  Query,
  SerializeOptions,
  StandardSchemaSerializerInterceptor,
  UseInterceptors,
  type ArgumentMetadata,
  type ExecutionContext,
  type PipeTransform,
} from '@nestjs/common';
import { APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { bootstrap, type TestApp } from './helpers.js';
import { request } from './supertest.js';

interface StandardSchemaV1 {
  '~standard': { version: 1; vendor: string; validate: (value: unknown) => unknown };
}

describe('Schema propagation to pipes', () => {
  const testSchema: StandardSchemaV1 = {
    '~standard': { version: 1, vendor: 'test', validate: (value: unknown) => ({ value }) },
  };

  /** Captures the ArgumentMetadata it receives, so the test can verify that `schema` is propagated. */
  @Injectable()
  class SchemaCaptorPipe implements PipeTransform {
    static lastMetadata: ArgumentMetadata | undefined;

    transform(value: any, metadata: ArgumentMetadata) {
      SchemaCaptorPipe.lastMetadata = metadata;
      return value;
    }
  }

  const CustomParam = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
    return ctx.switchToHttp().getRequest().query;
  });

  const CustomData = createParamDecorator((data: unknown) => data ?? null);

  @Controller('schema-test')
  class SchemaTestController {
    @Post('body')
    bodyWithSchema(@Body({ schema: testSchema, pipes: [SchemaCaptorPipe] } as any) body: any) {
      return { received: body };
    }

    @Get('query')
    queryWithSchema(@Query({ schema: testSchema, pipes: [SchemaCaptorPipe] } as any) query: any) {
      return { received: query };
    }

    @Get('param/:id')
    paramWithSchema(
      @Param('id', { schema: testSchema, pipes: [SchemaCaptorPipe] } as any) id: string,
    ) {
      return { received: id };
    }

    @Get('custom')
    customWithSchema(@CustomParam({ schema: testSchema, pipes: [SchemaCaptorPipe] }) value: any) {
      return { received: value };
    }

    @Get('custom-schema-data')
    customWithSchemaData(@CustomData({ schema: 'public', region: 'eu' }) value: unknown) {
      return { received: value };
    }

    @Get('custom-pipes-data')
    customWithPipesData(@CustomData({ pipes: ['stage1', 'stage2'], region: 'eu' }) value: unknown) {
      return { received: value };
    }

    @Post('body-property')
    bodyPropertyWithSchema(
      @Body('name', { schema: testSchema, pipes: [SchemaCaptorPipe] } as any) name: string,
    ) {
      return { received: name };
    }
  }

  @Module({ controllers: [SchemaTestController], providers: [SchemaCaptorPipe] })
  class SchemaTestModule {}

  let t: TestApp;

  beforeAll(async () => {
    t = await bootstrap(SchemaTestModule);
  });

  beforeEach(() => {
    SchemaCaptorPipe.lastMetadata = undefined;
  });

  afterAll(() => t.close());

  it('should pass schema to pipe via @Body(options)', async () => {
    await request(t).post('/schema-test/body').send({ name: 'test' }).expect(201);

    expect(SchemaCaptorPipe.lastMetadata).toBeDefined();
    expect(SchemaCaptorPipe.lastMetadata!.schema).toBe(testSchema as any);
    expect(SchemaCaptorPipe.lastMetadata!.type).toBe('body');
  });

  it('should pass schema to pipe via @Query(options)', async () => {
    await request(t).get('/schema-test/query?user=john').expect(200);

    expect(SchemaCaptorPipe.lastMetadata).toBeDefined();
    expect(SchemaCaptorPipe.lastMetadata!.schema).toBe(testSchema as any);
    expect(SchemaCaptorPipe.lastMetadata!.type).toBe('query');
  });

  it('should pass schema to pipe via @Param(property, options)', async () => {
    await request(t).get('/schema-test/param/42').expect(200).expect({ received: '42' });

    expect(SchemaCaptorPipe.lastMetadata).toBeDefined();
    expect(SchemaCaptorPipe.lastMetadata!.schema).toBe(testSchema as any);
    expect(SchemaCaptorPipe.lastMetadata!.type).toBe('param');
    expect(SchemaCaptorPipe.lastMetadata!.data).toBe('id');
  });

  it('should pass schema to pipe via createParamDecorator(options)', async () => {
    await request(t).get('/schema-test/custom?key=val').expect(200);

    expect(SchemaCaptorPipe.lastMetadata).toBeDefined();
    expect(SchemaCaptorPipe.lastMetadata!.schema).toBe(testSchema as any);
    expect(SchemaCaptorPipe.lastMetadata!.type).toBe('custom');
  });

  it('should pass custom data with a schema property to the factory', async () => {
    await request(t)
      .get('/schema-test/custom-schema-data')
      .expect(200)
      .expect({ received: { schema: 'public', region: 'eu' } });
  });

  it('should pass custom data with a pipes property to the factory', async () => {
    await request(t)
      .get('/schema-test/custom-pipes-data')
      .expect(200)
      .expect({ received: { pipes: ['stage1', 'stage2'], region: 'eu' } });
  });

  it('should pass schema to pipe via @Body(property, options)', async () => {
    await request(t)
      .post('/schema-test/body-property')
      .send({ name: 'Alice' })
      .expect(201)
      .expect({ received: 'Alice' });

    expect(SchemaCaptorPipe.lastMetadata).toBeDefined();
    expect(SchemaCaptorPipe.lastMetadata!.schema).toBe(testSchema as any);
    expect(SchemaCaptorPipe.lastMetadata!.type).toBe('body');
    expect(SchemaCaptorPipe.lastMetadata!.data).toBe('name');
  });
});

describe('StandardSchemaSerializerInterceptor (integration)', () => {
  /** Strips `password` (a "safe user" DTO). */
  const safeUserSchema: StandardSchemaV1 = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (value: unknown) => {
        const { password: _password, ...safe } = value as Record<string, unknown>;
        return { value: safe };
      },
    },
  };

  /** Adds `serialized: true` (asserts the schema ran). */
  const flagSchema: StandardSchemaV1 = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (value: unknown) => ({ value: { ...(value as any), serialized: true } }),
    },
  };

  const failingSchema: StandardSchemaV1 = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: () => ({ issues: [{ message: 'not allowed' }] }),
    },
  };

  /** Async schema: the interceptor must await the promise. */
  const asyncSchema: StandardSchemaV1 = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: async (value: unknown) => ({ value: { ...(value as any), async: true } }),
    },
  };

  @Controller('serializer')
  @UseInterceptors(StandardSchemaSerializerInterceptor)
  class SerializerTestController {
    @Get('user')
    @SerializeOptions({ schema: safeUserSchema } as any)
    getUser() {
      return { id: 1, name: 'Alice', password: 'secret123' };
    }

    @Get('users')
    @SerializeOptions({ schema: safeUserSchema } as any)
    getUsers() {
      return [
        { id: 1, name: 'Alice', password: 'pw1' },
        { id: 2, name: 'Bob', password: 'pw2' },
      ];
    }

    @Get('flagged')
    @SerializeOptions({ schema: flagSchema } as any)
    getFlagged() {
      return { id: 1 };
    }

    @Get('no-schema')
    getNoSchema() {
      return { id: 1, secret: 'visible' };
    }

    @Get('failing')
    @SerializeOptions({ schema: failingSchema } as any)
    getFailing() {
      return { id: 1 };
    }

    @Get('async')
    @SerializeOptions({ schema: asyncSchema } as any)
    getAsync() {
      return { id: 1 };
    }

    @Get('primitive')
    @SerializeOptions({ schema: failingSchema } as any)
    getPrimitive() {
      return 'plain string';
    }
  }

  /** Schema on the class: every route inherits it. */
  @Controller('class-level')
  @UseInterceptors(StandardSchemaSerializerInterceptor)
  @SerializeOptions({ schema: safeUserSchema } as any)
  class ClassLevelSerializerController {
    @Get('user')
    getUser() {
      return { id: 1, name: 'Carol', password: 'secret' };
    }

    @Get('override')
    @SerializeOptions({ schema: flagSchema } as any)
    getOverride() {
      return { id: 1, name: 'Carol', password: 'secret' };
    }
  }

  /** Global interceptor with a default schema. */
  @Controller('global')
  class GlobalSerializerController {
    @Get('default')
    getDefault() {
      return { id: 1, name: 'Dave', password: 'global-secret' };
    }

    @Get('override')
    @SerializeOptions({ schema: flagSchema } as any)
    getOverride() {
      return { id: 1 };
    }
  }

  @Module({ controllers: [SerializerTestController, ClassLevelSerializerController] })
  class SerializerTestModule {}

  @Module({
    controllers: [GlobalSerializerController],
    providers: [
      {
        provide: APP_INTERCEPTOR,
        useFactory: (reflector: Reflector) =>
          new StandardSchemaSerializerInterceptor(reflector, { schema: safeUserSchema } as any),
        inject: [Reflector],
      },
    ],
  })
  class GlobalSerializerTestModule {}

  let t: TestApp;

  afterEach(() => t.close());

  describe('handler-level @SerializeOptions', () => {
    beforeEach(async () => {
      t = await bootstrap(SerializerTestModule);
    });

    it('should strip fields via schema on a single object', () =>
      request(t)
        .get('/serializer/user')
        .expect(200)
        .expect(({ body }) => {
          expect(body).toEqual({ id: 1, name: 'Alice' });
          expect(body).not.toHaveProperty('password');
        }));

    it('should apply schema to each item in an array response', () =>
      request(t)
        .get('/serializer/users')
        .expect(200)
        .expect(({ body }) => {
          expect(body).toEqual([
            { id: 1, name: 'Alice' },
            { id: 2, name: 'Bob' },
          ]);
          body.forEach((item: any) => expect(item).not.toHaveProperty('password'));
        }));

    it('should augment response through the schema', () =>
      request(t).get('/serializer/flagged').expect(200).expect({ id: 1, serialized: true }));

    it('should return response unchanged when no schema is set', () =>
      request(t).get('/serializer/no-schema').expect(200).expect({ id: 1, secret: 'visible' }));

    it('should return 500 when schema validation fails', () =>
      request(t).get('/serializer/failing').expect(500));

    it('should handle async schemas', () =>
      request(t).get('/serializer/async').expect(200).expect({ id: 1, async: true }));

    it('should pass primitive values through even when a schema is set', () =>
      request(t)
        .get('/serializer/primitive')
        .expect(200)
        .expect(({ text }) => {
          expect(text).toBe('plain string');
        }));
  });

  describe('class-level @SerializeOptions', () => {
    beforeEach(async () => {
      t = await bootstrap(SerializerTestModule);
    });

    it('should apply class-level schema to all routes', () =>
      request(t)
        .get('/class-level/user')
        .expect(200)
        .expect(({ body }) => {
          expect(body).toEqual({ id: 1, name: 'Carol' });
          expect(body).not.toHaveProperty('password');
        }));

    it('should allow handler-level schema to override class-level', () =>
      request(t)
        .get('/class-level/override')
        .expect(200)
        .expect(({ body }) => {
          // flagSchema adds `serialized: true` but does NOT strip password
          expect(body).toHaveProperty('serialized', true);
          expect(body).toHaveProperty('password', 'secret');
        }));
  });

  describe('global interceptor with default schema', () => {
    beforeEach(async () => {
      t = await bootstrap(GlobalSerializerTestModule);
    });

    it('should apply the default schema globally', () =>
      request(t)
        .get('/global/default')
        .expect(200)
        .expect(({ body }) => {
          expect(body).toEqual({ id: 1, name: 'Dave' });
          expect(body).not.toHaveProperty('password');
        }));

    it('should let @SerializeOptions override the global default', () =>
      request(t).get('/global/override').expect(200).expect({ id: 1, serialized: true }));
  });
});
