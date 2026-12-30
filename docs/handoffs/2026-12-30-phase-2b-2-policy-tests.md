# Handoff: phase 2b-2, policy tests and GH_CONFIG_DIR (2026-12-30)

Branch `feat/phase-2b-2`, local commits only: **not pushed, no PR**. Steps 2b-2.4 and 2b-2.5 are built.
Nothing is switched on: `.claude/settings.json`, `.claude/agency/guard.json` and the installed guard are
unchanged. ADR-0002 is still not in effect.

## What changed

- **`guard.sh turn-end`** for `Interrupt`, `Stop` and `SubagentStop`: if the guard fails there, the wrapper
  sets the tripwire and exits 1. Exit 2 would send Claude back to work.
- **Removing `GH_CONFIG_DIR` asks** (`G-R2-env`). Without it, gh uses Manuel's own login. This gap was found
  while adding the cases of 2b-2.5, which was expected to pass from the start. The sandbox already denies
  reading `~/.config/gh`, so no settings change is needed for it.
- **`cli.ts status`** says whether the agents' gh uses `/run/agency-gh`, also in Manuel's own terminal.
- **`.mcp.json` is protected like the settings** (H15): shell writes ask, a change during a call trips in every
  checkout, a change between calls or sessions warns.
- **Policy tests** (`tests/policy/`, `pnpm test:policy`, in CI's `verify`), with `baseline.json` and
  `approved-exceptions.json`. New dev dependency: `yaml` 2.9.1.
- **The `git push` option test never skips**, and the coverage map names the policy tests. R3's entry about a
  policy test that fails on any change to `.claude/` is gone: D5 had replaced it.

## Red on purpose until step 2b-2.7

`settings: PostToolUse entry`, `settings: PostToolUseFailure entry`, `settings: Interrupt entry`,
`settings: Stop entry`, `settings: SubagentStop entry`, `settings: bypass mode is disabled`,
`guard.json: guard-sync is protected except --check`, `installed guard equals a fresh build`.
CI is red on this branch until then, and no PR is opened before.

## Verified

- Lint and typecheck clean; guard suite, ops and sandbox tests green (R6 is still the one known todo); policy
  tests: 59 of 67 green, and the eight above red. Mutation: no survivors.
- **Step 2b-2.7 rehearsed in a scratch clone:** with the settings and `guard.json` of the plan only the last
  test of the list stays red, and with a fresh build all 67 are green.
- **Rollback rehearsed** with the commands as they are in the plan, in five situations (plan 0003, "Rollback
  of step 2b-2.7").

## Not verified

- The lookahead matcher in Claude Code itself: it is the first check of the smoke test.
- The `git push` options of the git in CI: the runner has a newer git than this machine, and the test has not
  run there yet. It can fail on an option that the table lacks; add it to `PUSH_SPEC` then.
- What Claude Code shows after Esc when `Interrupt` trips.

## Notes

- **pnpm needs two lock folders in `/run/user/1000`**, which every restart empties and the sandbox cannot
  create. After a restart, before an install by an agent, Manuel runs
  `mkdir -p -m 700 /run/user/1000/pnpm-store-operation-locks-1000 /run/user/1000/pnpm-dir-locks-1000`.
- Agents never unset or change `GH_CONFIG_DIR` in a command that really runs, not even to check its state.
- The App has no Workflows permission: Manuel pushes the commit that changes `ci.yml`.

## Next step

1. Manuel reviews the commits and decides on H16 and H17 (plan 0003, section 12).
2. Step 2b-2.7 with Manuel, as written in the plan, then the smoke test (2b-2.8).
