# bunnest

NestJS on the Bun runtime. A Bun workspace monorepo that publishes five npm packages:

- `@softtor/bunnest-platform` (`packages/platform`): a NestJS HTTP adapter built on `Bun.serve()`, with no Express and no `node:http`.
- `@softtor/bunnest-ws` (`packages/ws`): WebSocket gateways (`BunWsAdapter`) on the platform's upgrade hook, sharing the HTTP port.
- `@softtor/bunnest-socket.io` (`packages/socket.io`): Socket.IO gateways (`BunIoAdapter`) through `@socket.io/bun-engine`, on the same upgrade hook and HTTP port.
- `@softtor/bunnest-graphql` (`packages/graphql`): GraphQL drivers (`BunYogaDriver`, `BunApolloDriver`) for `@nestjs/graphql`, imported from `/yoga` and `/apollo`.
- `@softtor/create-bunnest` (`packages/create`): the project generator behind `bunx @softtor/create-bunnest my-api`.

Docs site: https://joao-oliveira-softtor.github.io/bunnest/ (source in `apps/www`).

## Commands

Run from the repo root. Requires Bun ≥ 1.4. Use `bun`, never `npm`/`yarn`/`pnpm`.

```bash
bun install            # also installs the git hooks
bun run build          # all five packages + docs site
bun run lint           # oxlint; warnings fail
bun run format         # prettier --write (format:check to verify)
bun run typecheck      # all five packages + examples/basic
bun run test           # every package's suites plus scripts/ (needs build first)
bun test packages/platform/test/routing.test.ts   # one file
bun test -t "name"                                # one test by name
```

Run `bun run build` before `bun run typecheck`: `examples/basic` type-checks against the adapter's emitted declarations in `packages/platform/dist`.

CI (`.github/workflows/ci.yml`) runs build, lint, format:check, typecheck, test, then boots `examples/basic`, on ubuntu + macOS × Bun `latest` + `canary`. Run the same sequence before saying a change is done.

`release.yml` only runs on a `v*` tag, so PR CI never exercises it: lint workflow changes with actionlint (`docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:1.7.7 -no-color .github/workflows/release.yml`).

Other:

```bash
cd examples/basic && bun dev              # http://localhost:3000/cats
bun run --filter '@softtor/bunnest-www' dev       # docs site
bun run --filter '@softtor/bunnest-bench' bench   # ~1 minute benchmark, prints a markdown table; publish numbers only from one run on bare metal with `oha` (under WSL the fetch loader caps near raw Bun.serve and runs vary ~20%)
bun run release patch --dry-run           # preview a release
bun run scripts/publish.ts --dry-run      # pack the five packages as release.yml would and list each tarball
```

## Layout

```
packages/platform/src    the adapter
packages/platform/test   integration tests against real Nest apps
packages/ws              @softtor/bunnest-ws: BunWsAdapter (src) and its integration tests (test)
packages/socket.io       @softtor/bunnest-socket.io: BunIoAdapter (src) and its integration tests (test)
packages/graphql         @softtor/bunnest-graphql: BunYogaDriver (src/yoga.ts), BunApolloDriver (src/apollo.ts) and their tests (test)
packages/create/src      generator CLI (index.ts) and scaffolding logic (scaffold.ts)
packages/create/templates/base          the generated project, runnable as-is
packages/create/templates/bun-adapter   files copied on top for --adapter bun
examples/basic           minimal app: REST + Zod validation + SSE
bench/                   same app on express / fastify / node / bun adapters
apps/www                 Astro + Starlight; docs pages in src/content/docs/docs/
scripts/                 publish.ts (used by release.yml), release.ts (bun run release)
```

## How the adapter works

`BunAdapter` (`adapter.ts`) extends Nest's `AbstractHttpAdapter`. For each `Bun.serve` request:

- `request.ts`: `BunRequest`, a Node `Readable` with Express-shaped fields (`query`, `headers`, `ip`, ...) computed lazily.
- `response.ts`: `BunResponse`, a Node `Writable` that resolves into a Web `Response`. `end()` with no prior `write()` takes a buffered fast path; anything else becomes a `ReadableStream`. Nest's SSE and `StreamableFile` pipe into it unchanged.
- `router.ts`: an Express-style layer stack on `path-to-regexp` v8. Registration order matters, first match wins, `next(err)` jumps to the next 4-arity handler.
- `server.ts`: wraps `Bun.serve()` in a `node:http`-like server object (listen, close, events) that Nest expects.
- `body-parser.ts`, `static.ts`, `views.ts`, `version-filter.ts`: body parsing and limits, static assets, view engines, versioning.

The goal is behavior identical to `@nestjs/platform-express` (Express 5) unless documented in `apps/www/src/content/docs/docs/differences-from-express.md`. When unsure what the adapter should do, match Express.

`adapter.fetch(new Request(...))` runs a request through the full Nest pipeline in-process; tests use it instead of supertest and ports.

## Conventions

- **Tests.** Adapter behavior gets an integration test in `packages/platform/test` that boots a real Nest app on `BunAdapter` and asserts what a client observes (helpers in `test/helpers.ts`; `swagger.test.ts` is the pattern for ecosystem packages). Generator changes get a test in `packages/create/test`. Build Nest WebSocket adapters in tests from `app.getHttpServer()`, not `app`: a new workspace package can add another `@nestjs/core` copy to the isolated linker, and `AbstractWsAdapter`'s `instanceof NestApplication` then fails. To fake a CLI in a test, pass its absolute path into the code under test (as `publish(dir, npm)` does): `Bun.spawn` ignores a `process.env.PATH` changed at runtime, so a PATH shim runs the real binary.
- **Compatibility table.** Every ✅ row has a test behind it. A new row goes in both `apps/www/src/content/docs/docs/compatibility.md` and `packages/platform/README.md`.
- **Docs.** User-visible changes update the pages in `apps/www/src/content/docs/docs/`. The root `README.md` is for users; contributor material goes in `CONTRIBUTING.md`.
- **Dependencies.** Keep the adapter's runtime dependencies minimal (currently `cors`, `path-to-regexp`, `proxy-addr`); `multer` and `qs` are optional peer dependencies, loaded only when used (`FileInterceptor`, `app.set('query parser', 'extended')`), with an error that says what to install. `@softtor/bunnest-socket.io` adds `@socket.io/bun-engine` (0.x), pinned exactly: bump it deliberately. Pin dev dependencies exactly (`bun add -d -E`) and commit `bun.lock`; CI installs with `--frozen-lockfile`. NestJS is pinned in `packages/platform`, `packages/ws`, `packages/socket.io`, `packages/graphql`, `examples/basic`, `bench` and `packages/create/templates`: bump them together.
- **Code style.** ESM with `.js` import extensions, Prettier (`.prettierrc`: single quotes, trailing commas, width 100), oxlint (`.oxlintrc.json`). Markdown is not formatted by Prettier. `packages/create/templates` has its own lint and Prettier config and is excluded from the root lint.
- **TypeScript.** Decorators need `experimentalDecorators`; keep a `tsconfig.json` at the root, since Bun resolves it from the working directory.
- **Templates.** `templates/base` contains no placeholders; it must stay a runnable project. `PLATFORM_VERSION` in `packages/create/src/scaffold.ts` is the adapter range generated projects depend on (the release script updates it when `@softtor/create-bunnest` is released). The generator test installs the adapter packed from `packages/platform` (`bun pm pack`), never the version on npm, so run `bun run build` before it.

## Git workflow

- All changes land through pull requests, never direct pushes to `main`: release notes are generated from merged PRs.
- Branch off `main`, open a PR, squash-merge. `main` is protected (PR required, checks `test (ubuntu-latest, latest)` and `test (macos-latest, latest)`).
- Commits and PR titles follow Conventional Commits: `type(scope): summary`, with scope one of `platform`, `create`, `ws`, `socket.io`, `graphql`, `www`, `bench` when it applies. Example: `fix(platform): honor bodyLimit on urlencoded bodies`. A `commit-msg` hook (commitlint) enforces it; a `pre-commit` hook lints and formats staged files.
- PRs from first-time fork contributors show no checks until a maintainer approves the workflow run.

## Releasing

`main` is protected, so a release goes through a branch and a PR, and the tag sits on the squash commit (steps in `CONTRIBUTING.md`, "Releasing"). `RELEASE_BRANCH=chore/release-X.Y.Z bun run release <patch|minor|major|x.y.z>` bumps every public package to the same version, builds, tests, commits `chore(release): vX.Y.Z` and tags; answer N to its push prompt. The pushed `v*` tag triggers `release.yml`, which checks the tag against `packages/platform/package.json` and `main`, publishes to npm and creates a GitHub release. Its `pack` job builds, tests and packs (`scripts/publish.ts pack`) without credentials; its `publish` job runs no dependency code and uploads with `npm publish` (`scripts/publish.ts publish`) through npm trusted publishing (OIDC), with `NPM_TOKEN` in the `npm` environment (only `v*` tags) as fallback until every package is trusted; setup and the 2-day expiry of a new trust are in `CONTRIBUTING.md`. Pushing a `v*` tag publishes, so never push one without being asked.

A new public package needs a `README.md`, its filter in the root `test`/`typecheck`/`build` scripts and a slot in `PUBLISH_ORDER` (`scripts/release-target.ts`).
