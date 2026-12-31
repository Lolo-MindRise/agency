# Handoff: phase 2, PR 2b-2 (2026-12-30)

Branch `feat/phase-2b-2`, PR #11 into `main`. **Do not merge it yet.** It follows
[`2026-12-30-phase-2b-2-review-fixes.md`](2026-12-30-phase-2b-2-review-fixes.md). `.claude/` is untouched: the
installed guard is older than `core/hooks` until Manuel runs guard-sync.

## Where phase 2 stands

| Criterion (plan 0003, section 11) | State |
|---|---|
| a. The GitHub App works, and an unapproved merge into `main` fails | Tested on 2026-12-28 (`2026-12-28-github-app-on.md`, T5 and T6b) |
| b. Post-check and tripwire pass the live smoke test, D24 decided, both install tests done | Passed on 2026-12-30 (plan 0003, section 4). The guard changed after that: part 14b of the runbook |
| c. A second independent review finds no way to the four targets | **Not met until the repeat review.** The repeat gave MET, and CI then found an unapproved install |
| d. Lesser findings listed with severity | Section 12, H1 to H29 |

Phase 2 closes when (c) is met and Manuel merges the PR. ADR-0002 takes effect with that merge.

## What happened

The first CI run of the PR failed in one test. pnpm by default installs what is missing before it runs a script or
`pnpm exec`, and the guard passed those calls. Here the test was green because the sandbox made pnpm's install fail.
Plan 0003, section 4, "What CI found after the verdict", has the whole story.

## What changed in this session

- `tests/policy/baseline.json`: the 16 credential paths that Manuel added to `settings.json`.
- **D35, the guard:** it asks (`G-R5-install`) when pnpm runs a script or a program without the settings of the root's
  `pnpm-workspace.yaml` (`core/hooks/guard/rules/packages.ts`, `skipsSettings`).
- **D35, the setting:** `approved-exceptions.json` has `verifyDepsBeforeRun: error`, and a policy test requires it.
  Manuel adds the line itself.
- **Tests:** 31 new cases in `r5.json`, `n1.json` and `n2.json`; `pnpm.test.ts` gives pnpm a
  lock folder it can write to, shows the install with and without the setting, and fails when the system blocks pnpm.
- Docs: plan 0003 (verdict, section 4, D35, H22 to H29), roadmap, ADR-0002's status line, runbook (part 14 results, 14b).

## Verified

- The new cases failed before the fix where the guard had to ask (16 of 16), and pass after it.
- `pnpm lint` and `pnpm typecheck`: clean. The app's tests pass (the database ones are skipped here).
- `pnpm test:guard`: 2,579 of 2,580, no failures; the other one is the known todo (R6).
- `pnpm test:ops`: 72 of 72. `pnpm test:policy`: 66 of 69, the three below.
- Mutation, default mode: all 54 rules caught, no survivors.
- Mutation, full mode (three parts, by rule names): all 54 rules caught, no survivors, and both modes agree.
- `error` next to `false`, and each row of the table in plan 0003, section 4: probes in the scratchpad, with pnpm 12.30.1
  in throwaway projects.
- Removing any one of the 118 baseline paths is reported (throwaway script, before the guard fix).

## Red until Manuel's steps below, and why

| Test (`pnpm test:policy`) | Goes green with |
|---|---|
| `installed guard equals a fresh build` | Step 2, guard-sync |
| `supply chain: pnpm never installs before a script` | Step 3, the setting |
| `supply chain: every setting is approved, and every approval is in use` | Step 3, the setting |

CI's `verify` is red for the same three.

## Not verified

- `verifyDepsBeforeRun: error` in this repository and in real CI. It was tried in throwaway projects, `CI=true` included.
- The smoke results are as Manuel reported them. He repeated steps 17, 18, 22, 31, 33, 34 and 35 that day and they
  passed, but before the last guard change (in part 13). After it, he repeated only step 34's kind of refusal, and only
  through `CronCreate`. For steps 1, 2, 5, 6, 11 and 30, which part 14 also lists, no result was reported after the last
  guard change. The cleanup (50, 51 and 53) is done.
- H27 was read in the code, not tried.

## Next steps, by Manuel

1. Close every Claude Code session. In your own terminal, in this repository: `nvm use`
2. `node scripts/guard-sync.ts`
3. In `pnpm-workspace.yaml`, right after the line `engineStrict: true`, add these two lines, with no indentation:

   ```yaml
   # pnpm's default installs what is missing before it runs a script. With error it stops and says so.
   verifyDepsBeforeRun: error
   ```

4. `pnpm install --frozen-lockfile`, then `pnpm test:policy` (69 of 69) and `pnpm test:guard` (2,579 of 2,580; the other
   one is the known todo, R6).
5. `git add pnpm-workspace.yaml .claude/hooks/agency-guard`, then `git status`: nothing else may be staged. Commit:
   `git commit -m "chore: sync the installed guard and set verifyDepsBeforeRun"`
6. `git push origin feat/phase-2b-2`. Then CI: `verify` and `guard-mutation` must both be green.
7. Repeat the independent review, for unapproved installs: section 4 ("What CI found after the verdict") says what
   changed. Record the verdict in section 11 and in the PR body.
8. Part 14b of `docs/runbooks/smoke-test-2b.md`.
9. Merge only if 6, 7 and 8 are good. Then the two commands at the end of part 14, which should not ask.

## For Manuel to decide

- H28 is listed as Medium, and H29 as High in a project without the setting. The agent proposed both.
- ADR-0003: T4 (the clock after a sleep) has no recorded result here.

After the merge, phase 3 starts with its plan (`docs/roadmap.md`, "Phase 3: to settle in its plan").
