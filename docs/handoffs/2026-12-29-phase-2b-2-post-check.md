# Handoff: phase 2b-2, tripwire and post-check (2026-12-29)

Branch `feat/phase-2b-2`, committed and **not pushed**. Steps 2b-2.1 and 2b-2.2 are closed.
Manuel decided each round below after a report; he has not reviewed the code of the fourth yet. Nothing is switched on: `.claude/settings.json`, `.claude/agency/guard.json` and the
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

**Third round** (D27, D28):

- `verifyDepsBeforeRun` is an N1 key: denied in edits, flags and variables; a change to it trips.
- `.git/config` changes between two sessions warn, except the ordinary lines of a `[branch]` section.

**Fourth round: the check of an install** (H1 and H3, D29 as option A with four conditions,
`G-N2-unverified-install`):

- A frozen install passes only if what it installs from matches GitHub's main or a state Manuel approved.
  Otherwise it asks and names what differs, first any package with the same version and another integrity,
  source or URL. `cli.ts install <id>` prints the whole list.
- Approved is the state that a prompt described, once that install ran, in a permission mode where a
  person answers. A frozen install that ends with other content approves nothing and warns.
- ADR-0002 has the dated amendment. Plan 0003, section 4 ("As built") has the details, and section 12 the
  new entries H9 to H14.

## What was verified

- **The new cases ran red first:** 47 cases of the corpus and 9 other tests failed on the old code. Five of
  the cases failed for a mistake in the case; they were corrected and ran red again. A gap found later
  (`guard.json` changed between two sessions) also got its case first. Second round: 16 cases and 1 other
  test ran red first. Third round: 9 cases and 1 other test. Fourth round: 46 of its first 52 cases (the
  other 6 are installs that passed before too) and 11 tests of the prompt. Gaps found later, one case and
  two tests, also ran red before the fix.
- Lint and typecheck are clean. The whole guard suite passes with an empty HOME (1 todo: R6, known), and
  every file of it with the real HOME. Ops tests: 72 pass.
- Mutation, default and `--full`: 52 rules, 2,025 cases, no survivors, and both modes agree.
  `G-R1-gh-api-write` is caught only by the reason check: other rules already stop those calls.
- `post/github.ts` read `CLAUDE.md` of the real main from GitHub, with and without the objects here. That
  ran in the sandbox, so with its proxy option added to git.
- Time per call, median: 76 to 86 ms before a call and 67 to 77 ms after it, with 0 to 3 worktrees. An
  install also asks GitHub (0.5 to 1.1 s).
- **Not tested:** a real `pnpm install` behind the new check (installing asks, so the tests make its
  effects), and whether pnpm applies the release age to a lockfile that a program changed.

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

1. **The policy tests (2b-2.4)**, then 2b-2.5. They also fail on a `PermissionRequest` hook in the project
   settings (D29).
2. The hardening list, plan 0003, section 12: H5 to H14 stay for the second review. H9 is decided before a
   project has a lifecycle script that starts a file.
3. **Switching it on (2b-2.7, Manuel).** guard-sync comes first: the guard installed today denies every
   call if `guard.json` has a key it does not know. Then `"exceptFirstArg": "--check"` in `guard.json`, the
   five hook entries and the D11 setting in `settings.json`, and a restart.
4. The live smoke test (2b-2.8): what Manuel and Claude see of each message, and the order of Esc and a
   running post-check. **D24 is decided there**, before phase 2 closes: a call that the guard asked about
   and that has no post event only warns for now. Also there: whether the prompt of an install reaches
   Manuel whole (it stays under 9,500 characters, because Claude Code cuts at 10,000).
5. Before the first pilot: a credential for the main check in private repositories (D25). Without one, every
   install there asks, and nothing can be approved.
6. T4: a sleep of more than 70 minutes (runbook, part 6). A1b stays deferred.

## Next step

Once Manuel has reviewed D29: the policy tests, step 2b-2.4, on this branch:

- Read plan 0003, section 5 (what they check, D14 style) and the row of 2b-2.4 in section 10.
- They cover six hook events: PreToolUse, PostToolUse, PostToolUseFailure, Interrupt, Stop and
  SubagentStop. `settings.json` has only the first until 2b-2.7, so announce to Manuel how the test
  treats that before writing it.
- `yaml` is a new dependency: installing it asks, and it needs its entry in `docs/dependencies.md`.
- Failing tests first, run red. Edit existing files with the Edit tool only.
- No push, and no change to `.claude/settings.json` or `guard.json`, until Manuel says so.
