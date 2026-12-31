# ADR 0003: A GitHub App as the agents' identity

- Status: Accepted (2026-12-29), with one open item: test T4, see "Open item" below. The other live
  tests of `docs/runbooks/github-app.md`, parts 6 and 8, are done; T6 failed and led to the ruleset.
- Date: 2026-12-28
- Decider: Manuel Cardoso
- Replaces: the scoped token of plan 0003, section 6 (1), and the "bot account with a fine-grained
  token" that ADR-0002 expected from this ADR. That token is retired: by 2026-12-29 Manuel had deleted
  it and `~/.config/gh-agency`.

## Context

Agents act on GitHub as Manuel. `main` requires no approval, so a program that reads the token
can merge any green PR through the API, and GitHub cannot tell it from Manuel. ADR-0002 takes
effect only once this is closed (and PR 2b-2 is merged).

## Decision

**Agents act on GitHub only as a private GitHub App, and nothing reaches `main` without
Manuel's approval.**

1. **Permissions:** Contents and Pull requests (write); Actions, Checks and Metadata (read).
   Only on `agency`. Not Workflows, not Administration.
2. **Tokens:** a systemd timer mints an installation token (one hour) every 5 minutes and writes it to
   `/run/agency-gh`, which gh reads through `GH_CONFIG_DIR`. The script, `ops/github-app/mint.sh`,
   checks that each token has exactly those permissions and that repository.
3. **Private key:** one per machine, in `/etc/agency-app`, readable only by root. The minter runs as
   its own user, from a root-owned copy that Manuel installs. Agents can propose a change to the
   script; it does nothing until he installs it.
4. **Only Manuel updates `main`:** the repository ruleset `main-only-manuel` restricts updates,
   deletions and force pushes on the default branch. Its only bypass is the Repository admin role,
   for pull requests only. The App is not an administrator, so it cannot merge, approved or not.
5. **Protection on `main`:** one approving review, stale approvals dismissed, the last push
   approved by someone else, a code owner's review (`.github/CODEOWNERS`: Manuel), and the
   existing rules, administrators included. These make every merge wait for a review of its last
   version; they do not stop the App on their own (T6).
6. **Working rule:** the App opens every PR and makes the last push. Manuel commits, approves and
   merges. The runbook lists the deadlocks and the way out of each.
7. **Identity:** the PR's author and pusher come from the token; the commits' author is set through
   `GIT_AUTHOR_*` and `GIT_COMMITTER_*` in the settings `env`.

### Why a ruleset: test T6

The first version of this ADR relied on the code owner's review: the App can write reviews, but only
Manuel is a code owner, so its approval would never be enough. **That was wrong.** On 2026-12-28, with
the four review settings on, the App approved PR #7 and merged it two seconds later.

Manuel was both the author of that PR and the only code owner. An author cannot approve their own PR,
so nobody was left who could give the code owner's review, and GitHub did not hold the PR for it: the
App's approval was enough.

The ruleset does not depend on who approves:

| Test | Situation | Merge by the App |
| --- | --- | --- |
| T6 | Manuel's PR, approved by the App, no ruleset | **Merged** |
| T6b | The same, with the ruleset (PR #8) | HTTP 405, "Cannot update this protected ref" |
| T5b | The App's PR, approved by Manuel, with the ruleset (PR #6) | Refused by the ruleset |

`scripts/check-branch-protection.ts` fails if the ruleset is missing, inactive or has another bypass.

### Why a systemd timer

| Option | Long sessions | Who can read the key |
| --- | --- | --- |
| SessionStart hook | No: runs once, and a token lasts an hour | Every program of Manuel's |
| PreToolUse hook | Yes, but slows each call | Every program of Manuel's |
| git credential helper | Yes | Sandboxed commands: git runs it inside the sandbox |
| **systemd timer** | Yes, whatever Claude Code does | **Only root** |

- **The wall clock, not a monotonic timer:** those pause while the computer sleeps. `OnCalendar` with
  `Persistent=true` catches up.
- **Every 5 minutes, not every 20:** when WSL wakes with its clock behind, no run looks missed.
  The interval is then the longest a token can stay expired.
- **GitHub's own time in the JWT**, for the same reason: GitHub refuses a JWT from the past.
- **After a cold boot it starts by itself:** on 2026-12-29 at 08:22 it minted a token with nobody
  starting it (seen by Manuel).

## Open item: T4, waking from sleep

Not tested yet: how soon a new token arrives when the computer wakes after more than 70 minutes
asleep (runbook, part 6). The cold boot does not answer it, because the clock can be wrong after a
sleep.

It does not hold back the acceptance: **a failure there only delays pushes and opens nothing.** The
token on disk has expired, so pushes and gh calls fail until the next run, and nothing falls back to
Manuel's login. The rules on `main` do not depend on this machine. The result goes in a handoff.

## Consequences

- **Positive:** GitHub itself refuses any merge into `main` by the App. The token reaches one repository and
  dies within the hour. A machine can be revoked alone.
- **Negative:** each machine needs a one-off setup with sudo. Manuel cannot approve PRs he opens or
  pushes to last. Agents cannot change workflows or re-run CI.
- A machine without the minter can work but not push: it fails closed, provided nothing else
  there offers GitHub Manuel's own login (runbook, part 10).

## Known limits

- **The App's approval still counts as a review.** On a PR that Manuel opened, GitHub can show
  "Approved" when only the App approved it. Check who approved.
- **Everything rests on the ruleset.** While it is off, the App can merge a PR as in T6, or one that
  Manuel has approved.
- **Any program that uses Manuel's own login has the bypass**: it acts as the administrator.
- **Sandboxed code can read the current token.** For up to an hour it can push to or delete any other
  branch, edit PRs, and create tags and releases in `agency`.
- **A commit's author can be forged.** Trust the PR's author and pusher.
- **An agent can weaken the tests that `verify` runs** on its own branch. The review is the control.
- **Manuel's user is in the `docker` group, which amounts to root.** Sandboxed commands cannot reach
  Docker's socket; an unsandboxed program of his could reach the key through it. To be
  decided again before unattended night runs.
- **Root, or Windows, on the machine reaches the key.**

## Alternatives considered

- **A bot account:** a fine-grained token does not work for a collaborator (plan 0003, section 1), and a
  classic one reaches too much.
- **Moving the repository to an organization:** the branch restrictions of classic protection exist only
  there. Not needed: a repository ruleset restricts who updates `main` in a personal repository too.
- **Hiding the token from the sandbox** (Claude Code's credential masking): needs an experimental
  setting, and the docs do not say whether it covers `git push` or a token that changes. Not
  tried in spike 2b-2.0, because it needs the real token (plan 0003, D21).
