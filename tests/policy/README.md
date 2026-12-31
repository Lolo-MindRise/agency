# Policy tests

`pnpm test:policy`, also in CI's `verify`. They check what the guard cannot see from inside a call: that the
settings, the guard's config, the installed guard, the workflows, the dependencies and the supply-chain
settings are the ones that Manuel approved. Plan 0003, section 5.

| File | What it pins |
|---|---|
| `settings.test.ts` | `.claude/settings.json`: sandbox, network, permission rules, hooks, variables |
| `guard.test.ts` | `.claude/agency/guard.json`, and that the installed guard equals a fresh build |
| `extensions.test.ts` | `.mcp.json`, plugins, and what agents, skills and commands declare |
| `roles.test.ts` | the roles in `core/`: model, effort, tools and turn limit, and that the installed copies in `.claude/` equal them |
| `event-log.test.ts` | `ops/metrics/event-log.json`: which events, and that it logs names only and never blocks |
| `workflows.test.ts` | `.github/workflows/` and `CODEOWNERS` |
| `dependencies.test.ts` | every package, Action and image is in `docs/dependencies.md`, with its version |
| `supply-chain.test.ts` | every supply-chain setting is in `approved-exceptions.json` |

- **They never write under `.claude/`** and never run `guard-sync`: they build in a temporary folder.
- **Each check also runs on altered copies** that it must reject, so that a check that sees nothing fails.
- **A legitimate change:** Manuel edits the settings, and `baseline.json` or `approved-exceptions.json`
  changes in the same PR, listed under "Policy changes" in its description. A stricter deny list needs no
  change here. Never change the baseline only to make a test pass: ask Manuel.
- **Red after a change to a role, by design:** `roles: the installed copies equal core`, until Manuel has copied the files
  of `core/agents` and `core/skills` to `.claude/`.
