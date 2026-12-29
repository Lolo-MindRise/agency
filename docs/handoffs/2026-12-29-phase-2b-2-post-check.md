# Handoff: phase 2b-2, tripwire and post-check (2026-12-29)

Branch `feat/phase-2b-2`, pushed at the close of the day **as a backup only: there is no PR**. Steps
2b-2.1 and 2b-2.2 are closed, and the check of an install (D29) is built. Manuel decided each round below
after a report, and approved the install prompt, the ADR-0002 amendment and the choices of the fourth.
Nothing is switched on: `.claude/settings.json`, `.claude/agency/guard.json` and the installed guard are
unchanged. ADR-0002 is still not in effect.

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

### The prompt of an install

The exact output of the built guard, with made-up packages. Manuel approved it.

```
[guard G-N2-unverified-install / N2] pnpm install installs something that is not on GitHub's main and that Manuel has not approved. What differs from main:
!!! CHECK FIRST: the same version, but another integrity, source or URL (1)
  - nanoid 5.1.6: integrity sha512-fakeMain5555== → sha512-fakeOther9999==
Packages added (1)
  - zod 4.1.0
Packages with another version (1)
  - pg 8.23.1 → 8.24.0
Scripts that the install runs (1)
  - package.json › scripts › postinstall: (none) → node scripts/setup.mjs
Dependencies and versions in package.json files (2)
  - package.json › dependencies › pg: 8.23.1 → 8.24.0
  - package.json › dependencies › zod: (none) → 4.1.0
The whole list (this only prints it): `node .claude/hooks/agency-guard/guard/cli.js install 839d768719`
If you allow it and it runs, exactly this content counts as approved, in every checkout of the project.
```

## Decisions of the day (D16 to D29)

In short; the full text is in plan 0003, section 4 (D16 to D21) and section 9 (D22 to D29).

| # | Decision |
|---|---|
| D16 | Esc (`Interrupt`) compares the open calls at once. Only a post-check past its own timeout counts as hung |
| D17 | Changes to workflows, policy tests and the like warn, never trip |
| D18 | A supply-chain setting that matches GitHub's main passes; one that only matches `HEAD` warns. The guard asks on git plumbing that writes |
| D19 | No snapshot comparison around the Agent tool; it only looks at the tripwire |
| D20 | Supply-chain settings in the worktrees are checked too |
| D21 | Hiding the App's token from the sandbox is left out; decided before unattended night runs |
| D22 | While a supply-chain warning is not acknowledged, every install asks |
| D23 | Settings, guard and hook changes between two sessions warn, unless they match GitHub's main |
| D24 | A call that the guard asked about and that has no post event warns for now. **Still to decide, in 2b-2.8** |
| D25 | Private repositories need a credential to ask for main, before the first pilot |
| D26 | The `Stop` and `SubagentStop` entries are part of 2b-2.7 |
| D27 | `verifyDepsBeforeRun` is an N1 key |
| D28 | `.git/config` changes between two sessions warn |
| D29 | A frozen install passes only if it matches GitHub's main or a state Manuel approved: option A, with four conditions |

## Hardening list, still open

H1 to H4 are built. These are not; the second review judges them. Full text: plan 0003, section 12.

| # | Gap | Severity |
|---|---|---|
| H5 | In a worktree, protected files that match its own `HEAD` warn instead of tripping | Low |
| H6 | Off Linux the guard cannot tell whether a Claude Code process is gone | Low |
| H7 | A program that a script starts can run an install, and the guard sees only the script | Medium |
| H8 | A git older than 2.32 still applies the home folder's settings to the question to GitHub | Low |
| H9 | Files that install scripts start are not compared, only the script text | Medium: decide before a project has such a script |
| H10 | A parallel process can swap the lockfile during an install and put it back unseen | Medium |
| H11 | A frozen install in the background is not checked when it ends | Low |
| H12 | pnpm's settings outside the project are not compared | Low |
| H13 | A hook in Manuel's user settings, a mod or a host program could answer a prompt for him | Low |
| H14 | No command withdraws an approval of an install | Low |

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
  effects), and whether pnpm applies `minimumReleaseAge` to a lockfile changed by hand. Both are now
  required in the smoke test (2b-2.8), before phase 2 closes.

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
2. The hardening list above: H5 to H14 stay for the second review.
3. **Switching it on (2b-2.7, Manuel).** guard-sync comes first: the guard installed today denies every
   call if `guard.json` has a key it does not know. Then `"exceptFirstArg": "--check"` in `guard.json`, the
   five hook entries and the D11 setting in `settings.json`, and a restart.
4. The live smoke test (2b-2.8): what Manuel and Claude see of each message, and the order of Esc and a
   running post-check. **D24 is decided there**, before phase 2 closes: a call that the guard asked about
   and that has no post event only warns for now. Also there: whether the prompt of an install reaches
   Manuel whole (it stays under 9,500 characters, because Claude Code cuts at 10,000). **Two more tests are
   required there before phase 2 closes:** a real `pnpm install` behind the new check (add a new package,
   then the frozen install that asks once, then one that passes); and whether pnpm applies
   `minimumReleaseAge` to a lockfile changed by hand.
5. Before the first pilot: a credential for the main check in private repositories (D25). Without one, every
   install there asks, and nothing can be approved.
6. T4: a sleep of more than 70 minutes (runbook, part 6). A1b stays deferred.

## Next step

**In a new session, on this branch: the policy tests, step 2b-2.4.**

- Read plan 0003, section 5 (what they check, D14 style) and the row of 2b-2.4 in section 10.
- They cover six hook events: PreToolUse, PostToolUse, PostToolUseFailure, Interrupt, Stop and
  SubagentStop. `settings.json` has only the first until 2b-2.7, so announce to Manuel how the test
  treats that before writing it.
- `yaml` is a new dependency: installing it asks, and it needs its entry in `docs/dependencies.md`.
- Failing tests first, run red. Edit existing files with the Edit tool only.
- No further push, no PR, and no change to `.claude/settings.json` or `guard.json`, until Manuel says so.
