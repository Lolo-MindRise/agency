# Handoff: phase 2b-2, tripwire and post-check (2026-12-29)

Branch `feat/phase-2b-2`, committed and **not pushed**. Steps 2b-2.1 and 2b-2.2 are built and wait for
Manuel's review. Nothing is switched on: `.claude/settings.json`, `.claude/agency/guard.json` and the
installed guard are unchanged. ADR-0002 is still not in effect.

## What changed

- **Tripwire:** every call checks it, for the whole project. While it is set, only reading passes.
- **`cli.ts`:** `status` (agents may run it), `reset` and `reset --session <id>` (only Manuel). The lock
  messages name these commands, and a test runs what they name.
- **Post-check** (`guard.sh post`) for PostToolUse, PostToolUseFailure and Interrupt: protected files,
  supply-chain settings in every checkout, created files (B1), background commands, and Agent as in D19.
- **The guard asks on git plumbing that writes** (`G-R2-git-plumbing`, D18).
- **`guard-sync --check`** passes for agents once `guard.json` has the new key `exceptFirstArg`, and only
  while the script is the version that GitHub's main has (D7).

What differs from the approved text, what still trips by design, and the time per call: plan 0003,
section 4, "As built".

## Changes after Manuel's review (same day)

- **`settings.local.json`:** whatever allows more trips, whoever wrote it, also between sessions
  (`G-PC-permissions`). The message names each rule and the reset command.
- **Calls without a post event:** a protected change since the start of any open call trips
  (`G-PC-unfinished`), except when the guard had asked about that call. `Stop` and `SubagentStop` are new
  events of `guard.sh post`.
- **Main cannot be forged:** the guard asks GitHub itself and checks the hash of every object down to the
  file (`post/github.ts`). Nothing in `.git`, the git settings or the environment counts.
- **Warnings stay in `cli.ts status` until `cli.ts ack <id>`.** Before this, `reset` cleared them, `status`
  showed only the last ten, and those for Claude were not listed.

## What was verified

- **The new cases ran red first:** 47 cases of the corpus and 9 other tests failed on the old code. Five of
  the cases failed for a mistake in the case; they were corrected and ran red again. A gap found later
  (`guard.json` changed between two sessions) also got its case first.
- Lint and typecheck are clean. The whole guard suite passes with an empty HOME (1 todo: R6, known), and
  every file of it with the real HOME. Ops tests: 72 pass.
- Mutation, default and `--full`: 50 rules, 1,932 cases, no survivors, and both modes agree.
  `G-R1-gh-api-write` is caught only by the reason check: other rules already stop those calls.
- `post/github.ts` read `CLAUDE.md` of the real main from GitHub, with and without the objects here. That
  ran in the sandbox, so with its proxy option added to git.
- Time per call, median: 77 to 86 ms before a call and 67 to 76 ms after it, with 0 to 3 worktrees.

## Ordinary actions that could trip by mistake

Each has a `legit` case in `tests/guard/cases/` (`pc.json`, `n2.json`, `fc.json`).

- **Agents:** two that overlap, with commits in two checkouts, with one post-check still running, or with
  one merging main while the other runs tests; an agent's worktree created or removed during a call.
- **git:** merge, pull and rebase from main, also offline; a merge that stops on a conflict; switch,
  restore, stash pop; a worktree added or removed.
- **Packages:** an approved install; an approved `packageManager` edit; a formatter; a package added or
  deleted; a `package.json` that is invalid for a moment.
- **Manuel:** narrowing `settings.local.json`; Esc; a refused call; pulling main during a call; setting an upstream;
  editing settings or running guard-sync between calls; answering a question later; a new session; reset.
- **Machine:** the sandbox's placeholders; a restart; a sleep of hours; git that fails; background servers.

## Pending

1. **Manuel's review** of the changes, and one choice: a call that the guard asked about and that has no
   post event warns today, because a refusal and a cut-off call look the same.
2. Then the policy tests (2b-2.4) and 2b-2.5.
3. **Switching it on (2b-2.7, Manuel).** guard-sync comes first: the guard installed today denies every
   call if `guard.json` has a key it does not know. Then `"exceptFirstArg": "--check"` in `guard.json`, the
   five hook entries and the D11 setting in `settings.json`, and a restart.
4. The live smoke test (2b-2.8): what Manuel and Claude see of each message, and the order of Esc and a
   running post-check.
5. T4: a sleep of more than 70 minutes (runbook, part 6). A1b stays deferred.

## Next step

Manuel reviews the branch and says what to change. No push until then.
