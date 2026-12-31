# Dependencies

Every package, tool, GitHub Action or external service enters this repo with an entry
here, in the same PR that adds it. No entry, no merge.

For each one: what it is, why it is needed, the alternatives considered, its licence,
and whether it runs in CI, in the sandbox app or in installed projects.

Prefer, in order: what the platform already provides, a small script in this repo,
a widely used and maintained package. Pin versions; GitHub Actions are pinned to a
commit SHA.

## Runtime and tooling

| Name | Version | Used in | Why | Alternatives | Licence |
| --- | --- | --- | --- | --- | --- |
| Node.js | 26.15.1 | CI, sandbox | Runtime; Active LTS until ~2029-04. Pinned in `.nvmrc` and `engines` | Node 24 (maintenance LTS, shorter life); Bun, Deno (off-stack per ADR-0001) | MIT |
| pnpm | 12.30.1 | CI, sandbox | Workspace package manager per ADR-0001; strict `node_modules`, release-age and build-script policies. Pinned in `packageManager` | npm workspaces, Yarn | MIT |
| next | 16.5.3 | sandbox | App framework per ADR-0001 (page and API route) | React Router, Astro, plain Node HTTP | MIT |
| react, react-dom | 19.3.1 | sandbox | Required peers of Next | none (fixed by Next) | MIT |
| pg | 8.23.1 | sandbox | PostgreSQL client; parameterised queries, no ORM yet | postgres (porsager); Drizzle, Prisma (ORMs deferred to phase 5) | MIT |
| typescript | 6.0.3 | CI, sandbox | Strict typecheck per CLAUDE.md. 7.x is blocked: typescript-eslint supports `<6.1` | TypeScript 7, once typescript-eslint supports it | Apache-2.0 |
| eslint | 9.39.5 | CI, sandbox | Lint gate per ADR-0001 §4. 10.x is blocked; see "Known risks" | Biome, oxlint (no Next rule set) | MIT |
| eslint-config-next | 16.5.3 | CI, sandbox | Official Next rules, including typescript-eslint, react-hooks and jsx-a11y | Hand-assembled typescript-eslint config | MIT |
| vitest | 5.1.2 | CI, sandbox | Unit, integration and catalogue tests; native TypeScript and ESM | Jest with ts-jest, `node:test` (weaker TypeScript and ESM ergonomics) | MIT |
| vite | 8.4.4 | CI, sandbox | Required peer of Vitest 5, pinned explicitly. 8.4.5 rejected: under pnpm's minimum release age on 2026-12-21 | none (fixed by Vitest) | MIT |
| @types/node | 26.6.12 | root, sandbox | Node types matching the pinned runtime. At the root it types the guard (`core/`) and its tests (`tests/guard/`); same pin as sandbox, so the lockfile adds no new package | none | MIT |
| @types/react | 19.3.4 | sandbox | React types | none | MIT |
| @types/react-dom | 19.3.0 | sandbox | React DOM types | none | MIT |
| @types/pg | 8.23.1 | sandbox | pg types | none | MIT |
| yaml | 2.9.1 | CI, local tests (root, dev only) | Parses the workflows and pnpm-workspace.yaml in the policy tests (plan 0003, D6); Node has no YAML parser. No dependencies, no install scripts | js-yaml (already in the tree through ESLint, but not ours to rely on; brings argparse); text search (misses other spellings of the same YAML) | ISC |
| PostgreSQL (`postgres:19-alpine`) | 19, digest `sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8` | CI service, local compose | Database per ADR-0001 | Testcontainers (another dependency), SQLite (off-stack) | PostgreSQL Licence |

Considered and not added: `tsx`, to run TypeScript scripts. Node 26's built-in type stripping
does the job (`node scripts/migrate.ts`), with `erasableSyntaxOnly` enforcing compatible syntax.

No dependency runs install scripts; pnpm's build-script allow list is empty.

## GitHub Actions

| Action | Pinned SHA | Why | Licence |
| --- | --- | --- | --- |
| actions/checkout v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` | Check out the PR, with `persist-credentials: false` | MIT |
| actions/setup-node v7.2.0 | `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` | Install Node from `.nvmrc`; pnpm store cache | MIT |
| pnpm/action-setup v6.1.1 | `73e46992e05b19abd31f2f3c20e0e7370d762115` | Install pnpm from `packageManager` (Corepack left Node 25+). `v6.1.1` is an annotated tag: this is the commit it points to, not the tag object `9bbca1e…` | MIT |

Each SHA was checked against its tag with `git ls-remote` on 2026-12-21 (output in the
phase 1 PR). Dependabot or Renovate, to keep them current, is out of scope for phase 1.

## GitHub App token minter (ADR-0003)

Used by `ops/github-app/mint.sh` on each machine where agents push, and by its tests in CI.
All of them already come with Ubuntu; nothing is installed for this. They are not pinned:
the system's own updates keep them patched.

| Name | Version checked | Why | Alternatives | Licence |
| --- | --- | --- | --- | --- |
| GitHub App `lolo-agency-agent` | external service | The agents' identity on GitHub, limited to this repository | A bot account (cannot use a fine-grained token as a collaborator); the fine-grained token of plan 0003 (acts as Manuel) | GitHub's terms |
| bash | system | Runs the script. The minter runs as its own user, so it must not depend on Node, which lives in Manuel's home folder | Node, Python | GPL-3.0 |
| openssl | 3.5.5 | Signs the JWT with the App's key | a JWT library | Apache-2.0 |
| curl | 8.18.0 (needs 7.84 for `%header{}`) | Calls the GitHub API; reads the credential from standard input, never from an argument | wget (no equivalent) | curl |
| jq | 1.8.1 | Reads and checks GitHub's answers. Also picks the few fields that the event log keeps (`ops/metrics/event-log.json`, ADR-0004) | `sed`, which cannot check JSON | MIT |
| systemd | 259 | Runs the script on a timer, keeps the key from everyone but root | cron (no key hand-over, no catch-up after a sleep) | LGPL-2.1 |

## Package store

Decided 2026-12-21 (plan 0002 §10.8).

- **What:** `pnpm-workspace.yaml` sets these, so the main checkout and its worktrees share one store that no other repository on the machine uses:
  - `storeDir: ${HOME}/.local/share/pnpm-agency/store`
  - `cacheDir: ${HOME}/.cache/pnpm-agency`
  - `verifyStoreIntegrity: true`
- **Why:** the Bash sandbox must let agents write the store. With the shared default store (`~/.local/share/pnpm/store`) and cache, a sandboxed agent could plant files that installs in other repositories would then use. Now the sandbox's `allowWrite` lists only the two `pnpm-agency` folders.
- **Integrity checks:** `verifyStoreIntegrity` is set explicitly, because a workspace file can turn it off. The guard denies changes to `storeDir`, `cacheDir` and `verifyStoreIntegrity` (N1 supply-chain keys).
- **Checked with pnpm 12.30.1:**
  - both keys are read from `pnpm-workspace.yaml`;
  - `${HOME}` is expanded, but a leading `~` is not;
  - in CI, `pnpm store path` follows the setting, so the setup-node pnpm cache keeps working.
- **Cost:** the first install downloads every package again into the new store.

## Known risks

### ESLint 9.39.5 is deprecated upstream

- **What:** pnpm reports `eslint@9.39.5` as deprecated ("This version is no longer
  supported"). ESLint 9 no longer receives fixes; 9.39.5 is its last release.
- **Why we stay on 9:** `eslint-config-next` 16.5.3 pulls in `eslint-plugin-react`,
  `eslint-plugin-import` and `eslint-plugin-jsx-a11y`, which support only ESLint 9.
  ESLint 10 would break the lint gate. ESLint runs only in CI and locally as a dev
  tool; it never ships in the sandbox app or in installed projects.
- **Trigger to revisit:** when all three of those plugins declare support for ESLint 10
  (their `peerDependencies` include `^10`), move to ESLint 10 in its own PR.
