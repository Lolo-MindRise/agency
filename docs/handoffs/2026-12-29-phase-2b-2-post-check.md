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
  while the script is the version on `origin/main` (D7).

What differs from the approved text, what still trips by design, and the time per call: plan 0003,
section 4, "As built".

## What was verified

- Lint and typecheck are clean.
- Guard suite with an empty HOME: 1,968 tests, 1,967 pass, 0 fail, 1 todo (R6, known). With the real HOME:
  the corpus and the other guard tests pass. Ops tests: 72 pass.
- Mutation, default and `--full`: 48 rules, 1,881 cases, no survivors, and both modes agree.
  `G-R1-gh-api-write` is caught only by the reason check: other rules already stop those calls.
- **The corpus was written before the code but never run red:** it could not load without the new
  modules. That each rule is tested rests on the mutation check.
- Time per call, median: 70 to 81 ms before a call and 62 to 73 ms after it, with 0 to 3 worktrees.

## Ordinary actions that could trip by mistake

Each has a `legit` case in `tests/guard/cases/` (`pc.json`, `n2.json`, `fc.json`).

- **Agents:** two that overlap, with commits in two checkouts, with one post-check still running, or with
  one merging main while the other runs tests; an agent's worktree created or removed during a call.
- **git:** merge, pull and rebase from main, also offline; a merge that stops on a conflict; switch,
  restore, stash pop; a worktree added or removed.
- **Packages:** an approved install; an approved `packageManager` edit; a formatter; a package added or
  deleted; a `package.json` that is invalid for a moment.
- **Manuel:** "don't ask again"; Esc; a refused call; pulling main during a call; setting an upstream;
  editing settings or running guard-sync between calls; answering a question later; a new session; reset.
- **Machine:** the sandbox's placeholders; a restart; a sleep of hours; git that fails; background servers.

## Pending

1. **Manuel's review**, above all the ten looser points in "As built" and the legitimate cases that warn.
2. Then the policy tests (2b-2.4) and 2b-2.5.
3. **Switching it on (2b-2.7, Manuel).** guard-sync comes first: the guard installed today denies every
   call if `guard.json` has a key it does not know. Then `"exceptFirstArg": "--check"` in `guard.json`, the
   three hook entries and the D11 setting in `settings.json`, and a restart.
4. The live smoke test (2b-2.8): what Manuel and Claude see of each message, and the order of Esc and a
   running post-check.
5. T4: a sleep of more than 70 minutes (runbook, part 6). A1b stays deferred.

## Next step

Manuel reviews the branch and says what to change. No push until then.
