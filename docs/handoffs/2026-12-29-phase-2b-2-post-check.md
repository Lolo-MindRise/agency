# Handoff: phase 2b-2, tripwire and post-check (2026-12-29)

Branch `feat/phase-2b-2`, committed and **not pushed**. Steps 2b-2.1 and 2b-2.2 are closed:
Manuel reviewed them twice, and the code of the second round (below) is what he asked for but has not
seen yet. Nothing is switched on: `.claude/settings.json`, `.claude/agency/guard.json` and the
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

**Second round, which closes 2b-2.1 and 2b-2.2** (decisions D22 to D26):

- While a supply-chain warning is open, every install asks and names its id (`G-N2-unacknowledged`).
- `settings*.json`, guard and hook changes between two sessions warn, unless GitHub's main has them.
- Confirmed with tests, no code needed: a branch's `remote` that is a URL, a path or an unknown name trips,
  and so does any `pushRemote`; GitHub is asked only when a protected file or a supply-chain setting
  changed (one exception: an agent's `guard-sync.ts --check`).

**Third round** (D27 to D29):

- `verifyDepsBeforeRun` is an N1 key: denied in edits, flags and variables; a change to it trips.
- `.git/config` changes between two sessions warn, except the ordinary lines of a `[branch]` section.
- **Not built: the check of a frozen install (H1, H3, D29).** "The guard asked and it ran" does not prove
  Manuel's approval, and other changes can slip into the state after an install. Plan 0003, section 12,
  has the reasons and three options; Manuel chooses. The amendment of ADR-0002 depends on it.

## What was verified

- **The new cases ran red first:** 47 cases of the corpus and 9 other tests failed on the old code. Five of
  the cases failed for a mistake in the case; they were corrected and ran red again. A gap found later
  (`guard.json` changed between two sessions) also got its case first. Second round: 16 cases and 1 other
  test ran red first. Third round: 9 cases and 1 other test.
- Lint and typecheck are clean. The whole guard suite passes with an empty HOME (1 todo: R6, known), and
  every file of it with the real HOME. Ops tests: 72 pass.
- Mutation, default and `--full`: 51 rules, 1,955 cases, no survivors, and both modes agree.
  `G-R1-gh-api-write` is caught only by the reason check: other rules already stop those calls.
- `post/github.ts` read `CLAUDE.md` of the real main from GitHub, with and without the objects here. That
  ran in the sandbox, so with its proxy option added to git.
- Time per call, median: 74 to 83 ms before a call and 65 to 73 ms after it, with 0 to 3 worktrees.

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

1. **D29, the check of a frozen install:** Manuel chooses what counts as approved, then it is built, tests
   first. H5 to H8 stay on the list for the second review.
2. **The policy tests (2b-2.4)**, then 2b-2.5.
3. **Switching it on (2b-2.7, Manuel).** guard-sync comes first: the guard installed today denies every
   call if `guard.json` has a key it does not know. Then `"exceptFirstArg": "--check"` in `guard.json`, the
   five hook entries and the D11 setting in `settings.json`, and a restart.
4. The live smoke test (2b-2.8): what Manuel and Claude see of each message, and the order of Esc and a
   running post-check. **D24 is decided there**, before phase 2 closes: a call that the guard asked about
   and that has no post event only warns for now.
5. ADR-0002 still says that a bare frozen install never asks. Manuel agreed to a dated amendment that says
   exactly when one passes; it is written together with D29.
6. Before the first pilot: a credential for the main check in private repositories (D25).
7. T4: a sleep of more than 70 minutes (runbook, part 6). A1b stays deferred.

## Next step

First D29, once Manuel has chosen (Pending, 1). Then the policy tests, step 2b-2.4, on this branch:

- Read plan 0003, section 5 (what they check, D14 style) and the row of 2b-2.4 in section 10.
- They cover six hook events: PreToolUse, PostToolUse, PostToolUseFailure, Interrupt, Stop and
  SubagentStop. `settings.json` has only the first until 2b-2.7, so announce to Manuel how the test
  treats that before writing it.
- `yaml` is a new dependency: installing it asks, and it needs its entry in `docs/dependencies.md`.
- Failing tests first, run red. Edit existing files with the Edit tool only.
- No push, and no change to `.claude/settings.json` or `guard.json`, until Manuel says so.
