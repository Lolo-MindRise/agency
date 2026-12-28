# 2026-12-28: GitHub App, PR A (code and runbook, nothing switched on)

Branch: `feat/github-app`, from `main` at `bbd0d2e`. Not pushed. Decision: ADR-0003 (Proposed).
Steps: `docs/runbooks/github-app.md`. Previous handoff: `2026-12-28-phase-2b-1b.md`.

## State

- The token minter, its systemd units, the runbook, the guard changes and CODEOWNERS are done.
- **Nothing is in use.** There is no App yet, `main` still requires no approval, and agents still use
  the scoped token. ADR-0002 is still not in effect.
- **The installed guard does not have these changes** until Manuel runs guard-sync (runbook, part 1).

## What changed

| Area | Change |
| --- | --- |
| Guard | `/run/agency-gh` counts as a token folder and `/etc/agency-app` as credentials; `merge-async` and approvals through `gh api` or curl are denied; messages no longer say the token reaches every repository |
| `ops/github-app/` | `mint.sh`, `agency-gh.service`, `agency-gh.timer` |
| `scripts/check-branch-protection.ts` | Fails unless all four review settings are on. **It fails today, by design,** until part 7 of the runbook |
| `tests/ops/` | New; runs in `pnpm test`, so in `verify`, without a workflow change |

Differences from the approved plan:

- **The timer runs every 5 minutes, not 20.** If WSL wakes with its clock behind, `OnCalendar`
  sees no missed run, so the interval is the longest a token can stay expired.
- **The JWT uses GitHub's time,** because GitHub refuses one dated in the past.

## Results

Run on 2026-12-28 on the final code, locally, with the sandbox on:

- `pnpm lint` and `pnpm typecheck`: clean.
- Guard suite, with the real HOME and with an empty one: 1714 tests each, 1713 pass, 0 fail, 1 todo
  (R6). With the new cases added and the guard not yet changed, 53 tests failed (one of them is
  the suite that contains the others).
- Mutation, default mode: 40 rules, 1455 mutant case runs, no survivors.
- Mutation, `--full`: 65720 mutant case runs, no survivors, and it agrees with the default mode.
- `tests/ops`: 56 tests pass. Eight copies of `mint.sh`, each broken on purpose (tracing on, GitHub's
  answer printed, the token as an argument, no rename, no permission check, local clock, leftovers
  kept, writing into a folder), all fail them.

## Not verified

- **Whether sandboxed commands can read `/run/agency-gh`:** T0, the first live test.
- **The units on real systemd.** `systemd-analyze verify` cannot run inside the sandbox; part 4 of the
  runbook runs it. A hardening option may not work in WSL.
- **gh 2.46 with the files the minter writes:** checked against gh's source only. Part 4 tries it.
- **How WSL's clock behaves after a sleep:** T4.
- **What GitHub's docs leave open:** whether an App's approval counts (T6), what a "reviewable" push is
  (T8), and whether an approval survives a change of base branch (T9).

## Next step

1. Manuel: runbook, part 1 (guard-sync, push, PR A), then parts 2 to 5.
2. T0 first, in the new session.
3. PR B: the live tests, ADR-0003 accepted, the old token deleted. Then PR 2b-2.
