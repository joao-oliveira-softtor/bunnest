# @softtor/create-bunnest

`nest new`, but for the Bun runtime.

1.0 is in release candidate: until 1.0.0 is out, install with the `next` tag as shown (without it you get 0.5.0).

```bash
bunx @softtor/create-bunnest@next my-api                     # native Bun.serve() via @softtor/bunnest-platform
bunx @softtor/create-bunnest@next my-api --adapter express   # Express platform, same shape as nest new
```

Also works as `bun create @softtor/bunnest@next my-api` or `npx @softtor/create-bunnest@next my-api`.

New projects start on the Bun adapter. Earlier versions of the generator defaulted to Express; to get that project (same shape as `nest new`), pass `--adapter express`.

## What you get

- NestJS 12, native ESM, no build step (`bun --watch src/main.ts`)
- Zod validation through NestJS 12's `StandardSchemaValidationPipe` (no `class-validator`)
- `bun test` with a unit spec and an e2e spec
- TypeScript 7 for type-checking, oxlint, Prettier
- `bun run g resource users` proxies to the Nest CLI schematics, and the output type-checks as-is

By default, `src/main.ts` boots on `BunAdapter` from [`@softtor/bunnest-platform`](https://joao-oliveira-softtor.github.io/bunnest/): no Express, no `node:http`, and the e2e test runs against `Bun.serve()`. With `--adapter express` you get the Express project instead.

## Options

| Flag | Default | |
|---|---|---|
| `--adapter <bun\|express>` | prompt, or `bun` with `-y` or without a terminal | HTTP platform |
| `--name <pkg>` | directory name | `package.json` name |
| `--no-install` | | skip `bun install` |
| `--no-git` | | skip `git init` |
| `--yes` | | accept defaults, never prompt (`-y` only works via `bunx`; `bun create` rejects short flags) |
| `-f`, `--force` | | overwrite a non-empty directory |

## How it works

`templates/base` is the project as generated. The `bun` adapter (the default) copies `templates/bun-adapter` on top (a `main.ts` and an e2e test that use `BunAdapter`) and swaps `@nestjs/platform-express` for `@softtor/bunnest-platform` in `package.json`. Nothing is templated with placeholders, so the base template is a runnable project you can open and edit directly.
