# Handoff: phase 2b-2, last block before enabling (2026-12-30)

Branch `feat/phase-2b-2`, local commits only: **not pushed, no PR**. It follows
[`2026-12-30-phase-2b-2-policy-tests.md`](2026-12-30-phase-2b-2-policy-tests.md). Nothing is switched on:
`.claude/settings.json`, `.claude/agency/guard.json` and the installed guard are unchanged. ADR-0002 is still
not in effect.

## What changed

- **H16:** `.claude` folders and `.mcp.json` below the root are covered in every checkout by the guard, the
  post-check and the check between sessions. They are compared whole, skills and agents too. No change to
  `settings.json` or the policy baseline: on Linux the sandbox ignores `**/` at the start of a path.
- **`cli.ts status`:** the new guard asked on it. It now passes for that exact command, from `core/` and from the
  installed copy, while the file is the one on GitHub's main. **Main has no `cli.ts` yet, so until PR 2b-2 is
  merged it still asks.** `cli.ts install <id>` also asks, and stays that way until Manuel decides.
- **pnpm's lock folders:** a user `systemd-tmpfiles` entry, in the new
  [`machine-setup.md`](../runbooks/machine-setup.md), which replaces the setup list of the phase 2a handoff.
- **CLAUDE.md:** commands in plain, literal form; test output to a literal path in the scratchpad.
- **Smoke test 2b-2.8:** [`smoke-test-2b.md`](../runbooks/smoke-test-2b.md), 53 steps, with its scripts in
  `tests/smoke/`. `log-hooks.json` there is only used when it is passed with `--settings`.
- **H17 and H18** are open in plan 0003, section 12: phase 3 decides who may edit skills and agents.

## Prompts on harmless commands today

07:40 to 08:58 UTC, by the guard that is installed now: 25 questions and one denial. A call can count in more
than one row. Nothing was loosened.

| Calls | Command | Why it asked | Proposal |
|---|---|---|---|
| 11 | `node --test tests/guard/cases.test.ts` and `post.test.ts`, named one by one | Their text names the token folders (`G-R1-gh-token-path`) | Run the folder with a name filter, `node --test --test-name-pattern "..." tests/guard/`, or `pnpm test:guard`: neither asks. If that is not enough, Manuel can decide later that a test file equal to main's passes |
| 6 | The same, with test files that start programs | `G-R2-opaque` | The same |
| 6 (and the denial) | Output to `$TMPDIR/...`, or `cp` to it | The guard cannot tell which file it overwrites (`G-N3-untracked`) | The new CLAUDE.md rule: a literal path |
| 3 | Scripts in the scratchpad that start programs | `G-R2-opaque` | Keep: the guard cannot see what they run |
| 2 | A text search for `/run/agency-gh` | The command names the token folder | Keep: a search that names it can also print it. Search for another word of the line |
| 2 | `cli.ts status` | It names `GH_CONFIG_DIR` | Done, from the merge on |
| 1 | `curl` to the npm registry in a loop with a variable | The address is only known when it runs (`G-R1-github-http`) | The new CLAUDE.md rule |

Rightly asked, so not in the table: `pnpm add` (2), a change to the `scripts` of `package.json` (1), a probe that
wrote to `.claude/agents` (1).

## Verified

- **Failing cases first:** 35 of the new cases and tests were red before the code.
- Lint and typecheck clean. Guard suite: 2,310 tests, 2,309 pass, 0 fail, R6 still the one known todo. App tests
  40 pass (6 skipped without a database), ops 72 pass. Policy tests: 59 of 67, and the eight that stay red until
  step 2b-2.7.
- **Mutation, 52 rules on 2,187 cases:** no survivors in either mode, and the two modes agree.
  `G-R1-gh-api-write` is caught only by the reason check, as before.
- **The two activation files, in a scratch clone:** they are exactly what the plan says; with them and a fresh
  build of the guard the policy tests are 67 of 67, and every new hook answers. The rollback works in all five
  situations.
- **pnpm applies `minimumReleaseAge` to a lockfile changed by hand** (12.30.1, tried with the real registry and
  with a made-up one): the frozen install refuses.
- **Speed:** 78 ms before a call and 74 ms after it (median, limit 150).

## Not verified

- **The tmpfiles entry:** only with `systemd-tmpfiles --dry-run`, which names the two right folders. The sandbox
  cannot enable a unit or restart the computer.
- **The smoke list in Claude Code itself.** The guard's answers in it were tried in a scratch clone, without
  GitHub: the three install prompts of part 8 rest on the automatic tests, which use a made-up GitHub.
- Whether hooks passed with `--settings` add to the project's: the documentation says so for settings files in
  general. Step 6 checks it.
- H18, read in the documentation only.

## Notes

- The scratchpad is in memory: **a shutdown deletes the two activation files.** They are the current files plus
  the changes of plan 0003, step 2b-2.7, which stay in the plan.
- While the smoke test runs, Manuel runs `cli.ts status` himself.

## Next step

1. Manuel: the tmpfiles entry (`machine-setup.md`, part 3).
2. Manuel: step 2b-2.7 (plan 0003), then the smoke test. If something fails: the rollback in the plan.
3. With its results: decide D24 and `cli.ts install`, record B3, commit the three enabled files, then PR 2b-2.
