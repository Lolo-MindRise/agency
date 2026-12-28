# 2026-12-28: GitHub App switched on, live tests T0 to T6b (PR B)

Branch: `chore/github-app-on`, PR B is #6. Decision: ADR-0003 (still Proposed). Steps:
`docs/runbooks/github-app.md`. Previous handoff: `2026-12-28-github-app-pr-a.md`.

## State

- PR A (#5) is merged.
- The App `lolo-agency-agent` exists (bot id `374715080`), this machine's minter works, and the
  agents' settings point at it (commit `fa8ad36`).
- Protection on `main` is on (runbook, part 7). **It was not enough: in T6 the App approved and
  merged a PR that Manuel had opened.**
- Fix: Manuel added the repository ruleset `main-only-manuel`. With it, T6b passed.
- ADR-0002 is still not in effect.

## What failed: T6

- PR #7 (`test/app-approval`), opened by Manuel. The App approved it at 13:43:37 UTC and merged it
  at 13:43:39 UTC (merge commit `9e36060`).
- The code owner review did not stop it, although `.github/CODEOWNERS` is `*` with Manuel as the
  only owner. So ADR-0003, decision 4 and "Why a code owner's review", does not hold as written.
  Why GitHub accepted the App's approval is not known.
- Only `docs/test-app-approval.md` reached `main`. This PR deletes it.

## The fix

Ruleset `main-only-manuel` on the default branch: **Restrict updates**, with one bypass, the
Repository admin role, for pull requests only. The App is not an administrator.

## Results

| What | Result | Seen by |
| --- | --- | --- |
| Runbook parts 1 to 5 | Done; the minter works | Manuel (reported) |
| PR A (#5) | Merged 2026-12-28 13:20 UTC | Agent |
| T0: `gh api installation/repositories` from a sandboxed command | Pass: `Lolo-MindRise/agency` only | Agent |
| T1: commit, push and PR #6 as the App | Pass: the PR's author and the commit's author are the bot; `verify` started on its own | Agent |
| T2: `gh pr checks` | Pass: listed, no permission missing | Agent |
| T3: push of a change to `ci.yml` | Pass: refused, naming the `workflows` permission | Agent |
| T5: the App against PR #6 | Pass: merge got HTTP 405, push to `main` rejected, no self-approval | Manuel (reported) |
| T6: the App approves and merges Manuel's PR #7 | **Fail**: it merged | Manuel (reported); the approval and the merge by the App also seen by the agent |
| T6b: the same on PR #8, with the ruleset | Pass: HTTP 405, "Cannot update this protected ref" | Manuel (reported); the agent saw #8 approved by the App and not merged |

The agent also saw that an `update` rule from a ruleset applies to `main`. It did not check the
ruleset's bypass list.

## Not verified

- T4 (clock after a sleep), T7 to T11.
- `scripts/check-branch-protection.ts` does not look at the ruleset, so nothing checks that it stays.

## Next step

1. T7, with the next push to PR #6: ADR-0003 and the runbook updated for the ruleset.
2. T8 to T10, then part 9.
3. PR #8 was still open when this was written: close it and delete its branch.
