# Handoff: phase 2, PR 2b-2 (2026-12-30)

Branch `feat/phase-2b-2`, the PR into `main`. It follows
[`2026-12-30-phase-2b-2-review-fixes.md`](2026-12-30-phase-2b-2-review-fixes.md). No guard code changed in this
session, and `.claude/` is untouched.

## Where phase 2 stands

| Criterion (plan 0003, section 11) | State |
|---|---|
| a. The GitHub App works, and an unapproved merge into `main` fails | Tested on 2026-12-28 (`2026-12-28-github-app-on.md`, T5 and T6b) |
| b. Post-check and tripwire pass the live smoke test, D24 decided, both install tests done | Passed on 2026-12-30 (plan 0003, section 4) |
| c. A second independent review finds no way to the four targets | **Met** on 2026-12-30, on the repeat (section 11) |
| d. Lesser findings listed with severity | Section 12, H1 to H28 |

Phase 2 closes when Manuel merges the PR. ADR-0002 takes effect with that merge.

## What changed in this session

- `tests/policy/baseline.json`: the 16 credential paths that Manuel added to `settings.json`, as `denyRead` and as
  `Read(...)` denies.
- Plan 0003: the verdict, the results of part 14, and H22 to H28. Roadmap: H28 before parallel or unattended runs.
- ADR-0002: the status line says that it takes effect with the merge.
- Runbook: the results of part 14.

## Verified

- Removing any one of the 118 baseline paths (`denyRead` and deny rules) is reported: a throwaway script in the
  scratchpad, calling the policy checks on altered copies. Today `settings.json` and the baseline hold the same lists.
- The results of lint, typecheck and the three test suites are in the PR body.

## Not verified

- The smoke results are as Manuel reported them. Part 14 also lists steps 1, 2, 5, 6, 11, 17, 18, 22, 30, 31 and 34
  to repeat, and 50, 51 and 53 to clean up: no result was reported for those.
- H27 was read in the code, not tried.

## For Manuel

- H28 is listed as Medium. That severity was proposed by the agent, not decided.
- After the merge: the two commands at the end of part 14 of the runbook, which should not ask.

## Open elsewhere

- ADR-0003: T4 (the clock after a sleep) has no recorded result here.

## Next step

Phase 3 starts with its plan (`docs/roadmap.md`, "Phase 3: to settle in its plan").
