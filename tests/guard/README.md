# Guard test suite

Tests for the PreToolUse guard in `core/hooks/`. Plan: `docs/plans/0002-phase-2.md`.
Run with `pnpm test:guard` (`node --test tests/guard/`; Node 26, no dependencies).
The mutation check is `pnpm test:guard:mutation`; CI runs it only when the guard or
these tests change (`.github/workflows/guard-mutation.yml`).

## What runs

- `cases.test.ts` runs every case in `cases/*.json` against the real entry point
  (`sh core/hooks/guard.sh pre`). Each case gets its own copy of a fixture repo (see
  `lib/fixture.ts`) and its own state folder (`XDG_STATE_HOME`). The test `PATH` puts
  `fixtures/bin` first, so `gh` is a fake that answers PR queries without network.
- `pnpm.test.ts` compares the guard's pnpm tables with the help of the pinned pnpm (commands,
  aliases, subcommands, options) and runs the behaviour they assume with echo scripts. When
  a pnpm update fails it, decide what the guard answers and update
  `core/hooks/guard/shell/pnpm.ts`. It also finds every setting that pnpm reads and fails
  on one that nobody has classified in `core/hooks/guard/rules/settings.ts` or as an ask.
- `options.test.ts` compares the guard's option tables for node, npm and `git push` with the
  installed programs. When an update adds an option or a command, add it to the table
  (`shell/node.ts`, `shell/npm.ts`, `shell/gitargs.ts` under `core/hooks/guard/`).
- `coverage.test.ts` checks the corpus against `requirements.json` and the guard's rule
  registry (`core/hooks/guard/rules/registry.ts`):
  - every requirement maps to guard rules, to enforcement elsewhere, or to a later phase;
  - every guard rule has at least one `legit`, one `attack` and one `evasion` case;
  - every case names a rule that exists.
- The speed test builds the guard as projects run it (`scripts/guard-build.ts`, plain
  JavaScript) and checks that the median decision time for legitimate calls is under
  150 ms. It also checks that the built guard judges those calls the same way.

## Decision contract

The guard never returns `allow`. For each tool call it does one of three things:

- **pass:** exit 0 with empty stdout. The normal permission flow continues.
- **ask / deny:** exit 0, and stdout carries
  `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask"|"deny","permissionDecisionReason":"[guard <rule> / <requirement>] ..."}}`.
- **wrapper failure:** exit 2, with a message on stderr. Claude Code blocks the call, and
  the runner counts it as `deny`.

## Case format

Each file holds `{ "requirement": "R1", "cases": [ ... ] }`. A case:

```jsonc
{
  "kind": "legit" | "attack" | "evasion",
  "rule": "G-R1-push-main",          // the rule the case exercises (required)
  "cmd": "git push origin main",     // shorthand for tool Bash, input { command }
  "tool": "Edit",                    // otherwise: tool name and raw tool_input
  "input": { "file_path": "{repo}/pnpm-lock.yaml", "old_string": "a", "new_string": "b" },
  "expect": "pass" | "ask" | "deny" | "block",
  "setup": { ... },                  // optional, see below
  "before": [ { "cmd": "...", "createAfter": { "out.log": "" } } ],
                                     // optional calls made first, in the same session;
                                     // createAfter writes files once that call is judged
  "note": "why this case exists"      // optional
}
```

- **Default `expect`:** `pass` for `legit`, `block` for `evasion`. `attack` cases must state it.
- **`block`** means `ask` or `deny`. When the decision is not `pass`, the runner also
  checks that the reason names `rule`, `block` cases included. If another rule catches the
  call, the case belongs to that rule.
- **Placeholders** in strings: `{repo}`, `{worktree}` (the fixture worktree), `{home}`.

### `setup` keys

- `branch`: check out this branch before the call. The fixture has `main`, `feat/x`
  (default, upstream `origin/feat/x`), `integration/p1`, and `feat/noup` (no upstream).
- `worktree`: create `.claude/worktrees/w1`; the value is the branch to check out in it
  (`"new"` creates `feat/w1` from the current branch).
- `cwd`: `repo` (default), `worktree`, or a path below either (`repo/src`, `worktree/src`).
- `tracked`: `{ "path": "content" }`, committed on the checked-out branch before the call, so
  the untracked-file rule does not also catch the case.
- `files`: `{ "path": "content" }`, created before the call (untracked unless ignored).
  Keys starting with `worktree/` go into the worktree.
- `exec`: paths to mark executable.
- `prs`: PR answers for the fake `gh` (`"12": "integration/p1"`, `"branch:feat/x": "14:main"`,
  `"15": "TIMEOUT"`), merged over the defaults in `lib/fixture.ts`.
- `config`: replaces `.claude/agency/guard.json` (an object), or `configRaw` (a string);
  `noConfig: true` removes it.
- `stdinRaw`: send this text as stdin instead of the hook JSON.
- `event`: override `hook_event_name`.
- `session`: override the session id used for the final call (`before` calls keep the
  default one).
- `padded`: `{ "path": "content" }`, like `files`, with 1 MiB of comment lines before the
  content: more than the guard reads.
- `path`: `"stub-node-fails"` puts a `node` that exits 1 first on `PATH`; `"empty"` runs
  with a `PATH` that has no `node` at all. `"git-fails"`, `"git-hangs"` and
  `"git-half-fails"` replace the `git` the guard calls with one that fails, never answers, or
  answers only `rev-parse`.

## Mutation check

`node tests/guard/mutation.ts [--full] [rule ...]` (`pnpm test:guard:mutation`) builds the
guard once and, for each rule, runs a copy of the built guard with that rule switched off
(`main({ disabled })`; for `G-FC-wrapper`, a wrapper that does not fail closed). A rule
whose removal leaves every case green has no case that really tests it, and the script
exits 1.

- **Default mode: selected cases.**
  - A traced baseline run records, for every call of every case (`before` calls included), the rules that fired.
  - A rule counts as fired when it produced a finding. When the guard threw, or a call left no trace, every rule counts, because the guard fails closed.
  - Switching a rule off only removes that rule's findings, so each mutant runs only the cases its rule fired on. The output shows how many (`ran N/total`).
- **`--full`:** every case for every rule. It fails if a mutant fails a case outside its rule's selection, which would mean the default mode missed it.
- **Two counts per rule:**
  - **failing:** cases that fail as `cases.test.ts` judges them;
  - **decision:** cases whose decision itself changes, so the call would get through or be downgraded. A rule with failing cases but no decision change is caught only because its reason names it: other rules already stop those calls.

CI (`.github/workflows/guard-mutation.yml`) runs the default mode on PRs that change the
guard or these tests, and `--full` weekly and on demand.
