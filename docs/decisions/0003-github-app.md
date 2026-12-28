# ADR 0003: A GitHub App as the agents' identity

- Status: Proposed. Accepted only after the live tests in `docs/runbooks/github-app.md`, parts 6 and 8, pass.
- Date: 2026-12-28
- Decider: Manuel Cardoso
- Replaces, once accepted: the scoped token of plan 0003, section 6 (1), and the "bot account
  with a fine-grained token" that ADR-0002 expected from this ADR.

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
4. **Protection on `main`:** one approving review, stale approvals dismissed, the last push
   approved by someone else, **a code owner's review** (`.github/CODEOWNERS`: Manuel), and the
   existing rules, administrators included.
5. **Working rule:** the App opens every PR and makes the last push. Manuel commits, approves and
   merges. The runbook lists the deadlocks and the way out of each.
6. **Identity:** the PR's author and pusher come from the token; the commits' author is set through
   `GIT_AUTHOR_*` and `GIT_COMMITTER_*` in the settings `env`.

### Why a code owner's review

The App can write reviews. Plan 0003's three settings let any account with write access approve, and
GitHub's docs do not say whether an App counts. If it does, the App could approve a PR that Manuel
opened and merge it. Only Manuel is a code owner, so its approval is never enough.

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

## Consequences

- **Positive:** GitHub itself refuses an unapproved merge. The token reaches one repository and
  dies within the hour. A machine can be revoked alone.
- **Negative:** each machine needs a one-off setup with sudo. Manuel cannot approve PRs he opens or
  pushes to last. Agents cannot change workflows or re-run CI.
- A machine without the minter can work but not push: it fails closed, provided nothing else
  there offers GitHub Manuel's own login (runbook, part 10).

## Known limits

- **Once Manuel approves a PR, the App can merge it.** Only organizations can restrict who merges.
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
- **Moving the repository to an organization:** it would allow restricting who merges. Not needed for
  this decision; possible later.
- **Hiding the token from the sandbox** (Claude Code's credential masking): needs an experimental
  setting, and the docs do not say whether it covers `git push` or a token that changes. To try in
  spike 2b-2.0.
