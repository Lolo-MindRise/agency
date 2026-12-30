# Handoff: phase 2b-2, smoke test results and D24 (2026-12-30)

Branch `feat/phase-2b-2`, local commits only: **not pushed, no PR**. It follows
[`2026-12-30-phase-2b-2-before-enabling.md`](2026-12-30-phase-2b-2-before-enabling.md). Manuel enabled the guard
(step 2b-2.7, `d82bcf5`) and the live smoke test (2b-2.8) passed. **The changes below are not installed yet:**
`.claude/` is untouched, so they take effect with Manuel's next guard-sync. ADR-0002 is still not in effect.

## What changed

- **Smoke test results** in plan 0003, section 4, and in the runbook. B3 is closed.
- **D24:** a call that the guard asked about, with no end event and a protected change, trips. In the main session
  `Interrupt` with `reason=permission_denied` marks it as refused, so it does not. In a subagent it trips too.
- **Open calls** are closed once their turn has ended and they were compared. `status` no longer counts them, and
  nothing compares with them. Their snapshots stay one day, for a post event that comes late.
- **The lock and tripwire messages** say that only the Read, Grep and Glob tools work, and no command, not even `ls`.
- **`cli.ts install <id>`** passes without a question under the same condition as `status`: the file is the one on
  GitHub's main. Main has no `cli.ts` yet, so both still ask until PR 2b-2 is merged.
- **H19 (Medium) and H20 (Low)** are new in plan 0003, section 12. H19 is why `node --test <file>` asks and its
  folder does not. The proposal to run folders instead was rejected, and the older handoff says so now.
- **`tests/smoke/change.ts idle`**, for step 28: a call that runs for a minute and changes nothing.

## Decisions taken while building, for Manuel to check

- **A refusal counts only when it can mean one call:** the only open call of the main agent in that prompt, and one
  that the guard had asked about. The event names no call. With two open, both are compared.
- **An `Interrupt` no longer closes the calls of subagents.** They have the same prompt but go on. Before, a change
  by a subagent's call could be missed.
- **`reset` closes the open calls of a Claude Code that is gone.** Otherwise they could trip on Manuel's next change.
- **One existing case was removed from `n2.json`:** it expected the old answer of D24, a warning. `pc.json` has the
  same situation with the new answer, a trip.

## Verified

- **Failing cases first:** 22 of the new cases and tests were red before the code.
- Lint and typecheck clean. Guard suite: 2,338 tests, 2,337 pass, 0 fail, R6 still the one known todo. App tests 40
  pass (6 skipped without a database), ops 72 pass.
- **Policy tests: 66 of 67.** `installed guard equals a fresh build` is red until the next guard-sync, because
  `core/hooks` changed and the installed copy did not.
- **Mutation, 52 rules on 2,214 cases:** no survivors in either mode (2,049 and 115,128 mutant case runs), and the two
  modes agree. `G-R1-gh-api-write` is caught only by the reason check, as before. Run as three parallel parts:
  about 2 minutes for the default mode and 23 for `--full`.
- **Speed:** 75 ms before a call and 72 ms after it (median, limit 150).

## Not verified

- **The changes in Claude Code itself:** that is the short list below.
- **Which event TaskStop gives.** If it gives none, the stopped call stays open until its session closes, and a
  protected change before that trips.
- **What happens to a parallel call when another one fails.** In the smoke test they ran one after the other.
- `cli.ts status` and `install <id>` without a question against the real GitHub: only after the merge.

## Notes

- **The message names Grep and Glob, but a session may not have them.** The session that built this had Read only.
- ADR-0002's known limits still say that a `.env` created during a session is untested. B3 closed that. An accepted ADR
  is only changed with Manuel's approval, so it is not touched.

## Next step

1. Manuel: review, then guard-sync with every session closed, and `pnpm test:policy` (67 of 67).
2. Manuel: the short list in [`smoke-test-2b.md`](../runbooks/smoke-test-2b.md), part 13: steps 1 to 6, 17 and 18, 22,
   28, 31, 33, 34 and 35, then the cleanup.
3. Commit the installed guard, then PR 2b-2 (step 2b-2.9). Manuel pushes, because the branch changes `ci.yml`.
4. Decide H19, and whether ADR-0002 gets a dated note on B3.
