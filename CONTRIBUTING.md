# Contributing

Thanks for helping out. Bug reports, compatibility findings, docs fixes and pull requests are all welcome.

## Reporting a bug or an incompatibility

[Open an issue](https://github.com/joao-oliveira-softtor/bunnest/issues) with:

- your Bun, NestJS and `@softtor/bunnest-platform` versions
- the smallest controller or module that reproduces it
- what you expected, and what happened instead (if it behaves differently on `@nestjs/platform-express`, say so: matching Express is the goal)

Check the [compatibility table](https://joao-oliveira-softtor.github.io/bunnest/docs/compatibility/) and the [roadmap](https://joao-oliveira-softtor.github.io/bunnest/docs/roadmap/) first; some gaps are known and planned.

## Setup

Requires Bun ≥ 1.4 (`bun upgrade`).

```bash
git clone https://github.com/<you>/bunnest.git
cd bunnest
bun install         # also installs the git hooks
bun run build       # first: the example type-checks against the adapter's emitted declarations
```

## Where things live

```
packages/platform   the adapter (src/) and its integration tests (test/)
packages/ws         @softtor/bunnest-ws: WebSocket gateways on the HTTP port
packages/socket.io  @softtor/bunnest-socket.io: Socket.IO gateways on the HTTP port
packages/graphql    @softtor/bunnest-graphql: GraphQL drivers (Apollo, Yoga) mounted on the adapter
packages/create     the generator; templates/base is the starter it copies
examples/basic      minimal app: REST + Zod validation + SSE
bench/              same app on express / fastify / node / bun adapters
apps/www            landing page + docs (Astro + Starlight); pages are in src/content/docs/docs/
```

## Making a change

1. Branch off `main`.
2. Make the change, with a test:
   - Adapter behavior gets an integration test in `packages/platform/test` that boots a real Nest app on `BunAdapter` and asserts what a client would observe. `swagger.test.ts` is a good one to copy.
   - Generator changes get a test in `packages/create/test`.
3. Update the docs in `apps/www/src/content/docs/docs/` if users will notice the change. A new ✅ row in the compatibility table goes in both `compatibility.md` and `packages/platform/README.md`, and needs a test behind it.
4. Run the checks CI runs:

   ```bash
   bun run build
   bun run lint
   bun run format:check   # bun run format fixes it
   bun run typecheck
   bun run test
   ```

Useful while working:

```bash
bun test packages/platform/test/routing.test.ts   # one test file
cd examples/basic && bun dev                      # http://localhost:3000/cats
bun run --filter '@softtor/bunnest-www' dev               # docs site
```

## Tests that need services

Some ported NestJS integration tests need a real broker or database. They live in `packages/platform/test/services` and skip themselves (with the variable to set in the test title) when their address is not in the environment, so `bun run test` never needs Docker.

```bash
bun run test:services:up     # starts the containers in packages/platform/test/services/docker-compose.yml and waits until healthy
bun run test:services        # runs them with the addresses in services.env
bun run test:services:down   # stops them and removes their volumes
```

Docker with Compose is required. The containers bind `127.0.0.1` only, on these ports, which must be free: Redis 56379, NATS 54222, MQTT 51883, RabbitMQ 55672, MongoDB 57017, MySQL 53306, Kafka 59092.

## Dependencies

- Keep `@softtor/bunnest-platform`'s runtime dependencies minimal; talk to us in an issue before adding one.
- Pin dev dependencies to exact versions (`bun add -d -E <pkg>`) and commit `bun.lock`. CI installs with `--frozen-lockfile`.

## Commit messages

Commits follow [Conventional Commits](https://www.conventionalcommits.org), checked by a git hook:

```
type(scope): summary
```

- **type**: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`, `chore`, `revert`, `style`
- **scope** (optional): `platform`, `create`, `ws`, `socket.io`, `graphql`, `www`, `bench`

```
fix(platform): honor bodyLimit on urlencoded bodies
test(platform): cover @nestjs/throttler
docs: explain trustProxy
```

A second hook lints and formats the files you staged.

## Pull requests

- Keep a pull request to one change, and give it a Conventional Commits title: it becomes the commit on `main` when we squash-merge.
- Say what the change does and how you tested it.
- On your first pull request, CI does not start until a maintainer approves the run, so the checks may be missing for a while. That is expected.
- A failure only on Bun `canary` is usually upstream and will not block your change.

By contributing you agree that your work is licensed under the [MIT License](./LICENSE).

## Releasing (maintainers)

A version with a hyphen (`1.0.0-rc.1`) is published with the `next` dist-tag and as a GitHub pre-release; when the final release goes out, remove the release-candidate note from the README and from `getting-started`, and the `@next` from every install command (`git grep -n '@next' -- README.md packages/*/README.md apps/www/src`).

`main` is protected, so a release goes through a pull request and the tag sits on the squash commit:

```bash
git checkout main && git pull
git checkout -b chore/release-X.Y.Z
RELEASE_BRANCH=chore/release-X.Y.Z bun run release <patch|minor|major|X.Y.Z>   # --dry-run previews
# answer "N" to the push prompt, then:
git tag -d vX.Y.Z
git push origin chore/release-X.Y.Z          # PR "chore(release): vX.Y.Z", squash-merge
git checkout main && git pull
git tag vX.Y.Z && git push origin vX.Y.Z     # publishes to npm
```

The script bumps every public package (`@softtor/bunnest-platform`, `@softtor/bunnest-ws`, `@softtor/bunnest-socket.io`, `@softtor/bunnest-graphql` and `@softtor/create-bunnest`) to the same version, points the generator's `PLATFORM_VERSION` at it, runs the build and tests, commits and tags. The pushed tag triggers `release.yml`, which refuses a tag that does not match `packages/platform/package.json` or is not on `main`, then publishes what is not on npm yet (in the order `platform`, `ws`, `socket.io`, `graphql`, `create`) and creates the GitHub release.

`release.yml` has two jobs: `pack` installs, builds, tests and packs (`scripts/publish.ts pack`) with no credentials, and `publish` uploads those tarballs (`scripts/publish.ts publish`) without installing or running any dependency code, so it is the only job that can authenticate to npm.

Publishing uses npm trusted publishing: each package on npmjs.com trusts `release.yml` in the `npm` environment, and the `publish` job proves it with a short-lived GitHub OIDC token, so no npm secret is needed and each version published this way gets a provenance attestation (one published with the fallback token does not). A new trust configuration expires if nothing is published within 2 days, so create it on release day, logged in to npm with 2FA (npm ≥ 11.15):

```bash
npm trust github <package> --file release.yml --repo joao-oliveira-softtor/bunnest --env npm --allow-publish -y
npm trust list <package>                     # must show the repo, release.yml, env npm and publish allowed
```

Until every package has it, `NPM_TOKEN` (an `@softtor` scope token in the `npm` environment, which only admits `v*` tags) is the fallback. A new package must exist on npm before it can be trusted: publish its first version by hand, with 2FA, or through the fallback token while it exists, and add its folder to `PUBLISH_ORDER` in `scripts/release-target.ts`.

The first publish of a brand-new package (`@softtor/bunnest-graphql`) needs its trusted publishing set up first, or the `NPM_TOKEN` fallback while it is not.
