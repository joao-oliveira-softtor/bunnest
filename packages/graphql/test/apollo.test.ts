import 'reflect-metadata';
import { describe, expect, it } from 'bun:test';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { GraphQLModule, Query, Resolver } from '@nestjs/graphql';
import type { ApolloDriverConfig } from '@nestjs/apollo';
import { BunAdapter } from '@softtor/bunnest-platform';
import { BunApolloDriver } from '../src/apollo.js';

@Resolver()
class HelloResolver {
  @Query(() => String)
  hello() {
    return 'world';
  }
}

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: BunApolloDriver,
      autoSchemaFile: true,
      path: '/graphql',
    }),
  ],
  providers: [HelloResolver],
})
class ApolloModule {}

async function run(query: string) {
  const app = await NestFactory.create(ApolloModule, new BunAdapter(), { logger: false });
  await app.init();
  try {
    const res = await (app.getHttpAdapter() as BunAdapter).fetch(
      new Request('http://localhost/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query }),
      }),
    );
    return { status: res.status, body: (await res.json()) as any };
  } finally {
    await app.close();
  }
}

describe('BunApolloDriver', () => {
  it('answers a query', async () => {
    const r = await run('{ hello }');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ data: { hello: 'world' } });
  });

  it('reports an unknown field', async () => {
    const r = await run('{ nope }');
    expect(r.body.errors[0].message).toContain('nope');
  });
});
