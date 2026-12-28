# 2026-12-28: GitHub App switched on, live tests (PR B)

Branch: `chore/github-app-on`, PR B is #6. Decision: ADR-0003 (still Proposed). Steps:
`docs/runbooks/github-app.md`. Previous handoff: `2026-12-28-github-app-pr-a.md`.

## State

- PR A (#5) and PR B (#6) are merged. This file is updated from `docs/github-app-closing`.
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
  only owner. Manuel was also the PR's author, so could not approve it, and the App's approval was
  enough. ADR-0003 is corrected ("Why a ruleset: test T6").
- Only `docs/test-app-approval.md` reached `main`. PR #6 deleted it.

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
| T5b: the App merges PR #6 after Manuel's approval | Pass: refused by the ruleset. Both queued `merge-async` requests ended as `failed` | Manuel (reported); the agent saw #6 approved by Manuel and still open |
| T7: a new push (`08875e6`) after Manuel's approval | Pass: the approval was dismissed at 14:07:16 UTC and `reviewDecision` went from `APPROVED` to `REVIEW_REQUIRED` | Agent |
| T8, first half: Manuel pushes last (`3399717`) and approves that commit at 14:17:35 UTC | Pass: with the approval in place and `verify` green, `reviewDecision` stayed `REVIEW_REQUIRED` and the PR `BLOCKED` | Agent |
| T8, second half: the agent pushes again (`4751429`), Manuel approves at 14:23:34 UTC | Pass: `reviewDecision` was `APPROVED` and Manuel merged PR #6 at 14:24:46 UTC (merge commit `8101bd8`). `gh pr merge` needed `--admin` because of the ruleset | Agent; `--admin` reported by Manuel |
| `gh pr merge 9 --merge --admin` by Manuel, without an approval | Refused: "Waiting on code owner review"; #9 stayed open. `--admin` bypasses the ruleset only, not the branch protection | Manuel (reported); the agent saw #9 open and without reviews |
| T9: the base of PR #10 changes from `integration/test` to `main` after an approval | Pass: Manuel approved at 14:35:15 UTC; the App changed the base at 14:35:30 and the approval was dismissed in the same second. The App's merge got HTTP 405 | Agent (timeline); the 405 reported by Manuel |
| T10: a push after more than 70 minutes in the same session | Pass: the push that brought this line. The session's first commit, `e704844`, is from 13:32:06 UTC; this push came after 14:46 UTC | Agent |

On T9: PR #10 also has an approval from 14:37:27 UTC. It was given with `main` already as the base, so it
proves nothing. #10 is closed, not merged, and both test branches are deleted on GitHub.

## Changes after the tests (the push for T7)

- ADR-0003: the ruleset is part of the decision; T6 explained; "only organizations can restrict who
  merges" corrected. Still Proposed.
- Runbook: the ruleset (part 7), T5b, T6b, T7 to T9 read from `reviewDecision`, emergency exits, undo.
- `scripts/check-branch-protection.ts` fails unless an active ruleset restricts updates on the default
  branch with Repository admin, for pull requests only, as its only bypass. It also fails if GitHub
  hides the bypass list, as it does from the App's token.

## Not verified

- **T4 (clock after a sleep) is pending. ADR-0003 stays Proposed until its result is recorded.**
- The bypass list of `main-only-manuel`, and the new script against it: only an administrator's login
  can read it.

## Next step

1. Manuel, if not done yet: `node scripts/check-branch-protection.ts Lolo-MindRise/agency` on `main`.
   Expect eleven `ok` lines, one `INFO`, no `FAIL`.
2. T4: a sleep of more than 70 minutes (runbook, part 6).
3. Record it and set ADR-0003 to Accepted. Then the rest of part 9: the old token is deleted.
