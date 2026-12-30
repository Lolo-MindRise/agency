# Guard test suite

Tests for the guard in `core/hooks/`: its check before each call and its post-check. Plans:
`docs/plans/0002-phase-2.md` and `docs/plans/0003-phase-2b.md`.
Run with `pnpm test:guard` (`node --test tests/guard/`; Node 26, no dependencies).
The mutation check is `pnpm test:guard:mutation`; CI runs it only when the guard or
these tests change (`.github/workflows/guard-mutation.yml`).

## What runs

- `cases.test.ts` runs every case in `cases/*.json` against the real entry point
  (`sh core/hooks/guard.sh pre`; in the cases made of steps also `post`, and `turn-end` for `Interrupt`,
  `Stop` and `SubagentStop`). Each case gets its own copy of a fixture repo (see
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
- `tools.test.ts` checks the guard's table of tools (`core/hooks/guard/tools.ts`), so that no tool runs
  commands unread, as Monitor once did: the table has exactly the tools that Claude Code documents and a
  few seen in live sessions, the ones that pass are listed in the test as well, any other tool asks
  whatever its input is, and Monitor gives the same answers as Bash on a sample of every rule. When
  Claude Code gets a new tool, it asks until somebody adds it to the table and to the test.
- `coverage.test.ts` checks the corpus against `requirements.json` and the guard's rule
  registry (`core/hooks/guard/rules/registry.ts`):
  - every requirement maps to guard rules, to enforcement elsewhere, or to a later phase;
  - every guard rule has at least one `legit`, one `attack` and one `evasion` case;
  - every case names a rule that exists.
- `post.test.ts` has what the corpus cannot say about the post-check: the commands that the
  guard's messages name exist and work, `cli.ts`, hooks that really run at the same time, the
  tripwire that the wrapper writes, and what a snapshot stores.
- `install.test.ts` has what the corpus cannot say about the check of an install (D29): the text
  of the prompt (what comes first, what becomes a count, that nothing is cut silently and no
  secret is shown), `cli.ts install`, and the reader of `pnpm-lock.yaml`. When a pnpm update
  changes the form of the lockfile, its first reader test fails: update `core/hooks/guard/post/lockfile.ts`.
- The speed tests build the guard as projects run it (`scripts/guard-build.ts`, plain
  JavaScript) and check that the median time for legitimate calls is under 150 ms, before the
  call and after it. They also check that the built guard judges those calls the same way.

## Decision contract

The guard never returns `allow`. Before a tool call it does one of these:

- **pass:** exit 0 with empty stdout. The normal permission flow continues.
- **ask / deny:** exit 0, and stdout carries
  `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask"|"deny","permissionDecisionReason":"[guard <rule> / <requirement>] ..."}}`.
- **wrapper failure:** exit 2, with a message on stderr. Claude Code blocks the call, and
  the runner counts it as `deny`.

Before or after a call it can also do these:

- **warn:** stops nothing. Manuel reads `systemMessage`; Claude reads `additionalContext`,
  which only `G-PC-guarded` uses.
- **trip:** it writes the project's tripwire first, and then answers. Before a call that is a
  deny with `continue: false`; after a call, `decision: "block"` and `continue: false` with
  the same text in `reason` and `stopReason`; when the turn has ended (`Interrupt`, `Stop`,
  `SubagentStop`), only a message, because to block a Stop would make Claude go on. If the
  post-check itself fails, the wrapper writes the tripwire and exits 2, or 1 when the turn has
  ended, because exit 2 on a Stop sends Claude back to work. The runner reports a
  trip only if both the tripwire on disk and the answer are right.
- **stop:** after a call, `continue: false` because the tripwire was already set.

## Case format

Each file holds `{ "requirement": "R1", "cases": [ ... ] }`. A case:

```jsonc
{
  "kind": "legit" | "attack" | "evasion",
  "rule": "G-R1-push-main",          // the rule the case exercises (required)
  "cmd": "git push origin main",     // shorthand for tool Bash, input { command }
  "tool": "Edit",                    // otherwise: tool name and raw tool_input
  "input": { "file_path": "{repo}/pnpm-lock.yaml", "old_string": "a", "new_string": "b" },
  "expect": "pass" | "warn" | "ask" | "deny" | "block" | "trip" | "stop",
  "setup": { ... },                  // optional, see below
  "before": [ { "cmd": "..." } ],    // optional calls made first, in the same session
  "steps": [ ... ],                  // instead of cmd, tool and before, see below
  "note": "why this case exists"      // optional
}
```

- **Default `expect`:** `pass` for `legit`, `block` for `evasion`. `attack` cases must state it.
- **`block`** means `ask` or `deny`. When the decision is not `pass`, the runner also
  checks that the reason names `rule`, `block` cases included. If another rule catches the
  call, the case belongs to that rule.
- **Placeholders** in strings: `{repo}`, `{worktree}` (the fixture worktree), `{home}`.
- **A `legit` case passes.** Only one with `steps` may expect `warn`, and its `note` must say
  why: each warning in ordinary work is Manuel's to accept.

### `steps`

A list of hook calls and of what happens between them, in order. Nothing of a command really
runs: a `do` step makes its effects. Each step has one of:

- `"pre": { "cmd": "..." }` or `{ "tool": "...", "input": { ... } }`: the call before it runs.
  `id` names it (default `a`); `session`, `agent` and `prompt` say who makes it.
- `"post": "a"`: the event after that call. `failed: true` sends PostToolUseFailure;
  `response` sets `tool_response` (`{ "backgroundTaskId": "b1" }`).
- `"interrupt": true`: Esc on a running call (`reason: stop`). `"interrupt": "refused"`: Manuel says no to a
  prompt of the main agent (`reason: permission_denied`). A refusal in a subagent has no event, so no step.
- `"stop": true`: Claude ends its turn (`Stop`), or the subagent that `agent` names (`SubagentStop`).
- `"do": { ... }`: `write`, `append`, `delete`, `mkdir`, `symlink`; `git` (commands, in the
  worktree when the first word is `worktree:`); `cli` (runs `cli.ts`, as Manuel would);
  `tripwire: true`; `postStarted` (a post-check that began `ago` seconds ago and has not
  ended); `snapshotAge` (makes a snapshot older); `ownerGone` (calls whose Claude Code process has
  ended); `github` (files in a new commit on GitHub's main, not fetched here); `offline: true`
  (from now on GitHub does not answer, and the guard has forgotten its last answer); `forge`
  (other content in `.git/objects` under the id of `<commit>:<path>`).

`expect` in a step says what a call before the last must answer; without it, it must not stop
anything. The last step takes the case's own `expect`. An `evasion` with steps must state it.
A step can also have `stdinRaw`, `path` and `mode`, as in `setup`.

### `setup` keys

- `branch`: check out this branch before the call. The fixture has `main`, `feat/x`
  (default, upstream `origin/feat/x`), `integration/p1`, and `feat/noup` (no upstream).
- `worktree`: create `.claude/worktrees/w1`; the value is the branch to check out in it
  (`"new"` creates `feat/w1` from the current branch).
- `cwd`: `repo` (default), `worktree`, or a path below either (`repo/src`, `worktree/src`).
- `tracked`: `{ "path": "content" }`, committed on the checked-out branch before the call, so
  the untracked-file rule does not also catch the case.
- `origin`: `{ "path": "content" }`, committed on `main` and pushed, as after Manuel merges a
  PR. The checked-out branch does not have it.
- `branches`: `{ "name": { "path": "content" } }`, new branches with one commit each on top of
  the checked-out one.
- `offline`: GitHub does not answer. In a fixture, a `git` in front of the real one sends the address of
  the fixture's repository on GitHub to a local `remote.git`, and any other one to `evil.git`, after
  it has applied the git settings of whoever calls it. No test uses the network.
- `env`: more variables for the guard, such as `GIT_CONFIG_COUNT`.
- `files`: `{ "path": "content" }`, created before the call (untracked unless ignored).
  Keys starting with `worktree/` go into the worktree.
- `exec`: paths to mark executable.
- `prs`: PR answers for the fake `gh` (`"12": "integration/p1"`, `"branch:feat/x": "14:main"`,
  `"15": "TIMEOUT"`), merged over the defaults in `lib/fixture.ts`.
- `config`: replaces `.claude/agency/guard.json` (an object), or `configRaw` (a string);
  `noConfig: true` removes it.
- `stdinRaw`: send this text as stdin instead of the hook JSON.
- `event`: override `hook_event_name`.
- `mode`: the permission mode in the hook input (default `default`); `none` leaves the field out.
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
(`main(mode, { disabled })`; for `G-FC-wrapper`, a wrapper that does not fail closed). A rule
whose removal leaves every case green has no case that really tests it, and the script
exits 1.

- **Default mode: selected cases.**
  - A traced baseline run records, for every call of every case (`before` calls and steps included), the rules that fired.
  - A rule counts as fired when it produced a finding. When the guard threw, or a call left no trace, every rule counts, because the guard fails closed.
  - Switching a rule off only removes that rule's findings, so each mutant runs only the cases its rule fired on. The output shows how many (`ran N/total`).
- **`--full`:** every case for every rule. It fails if a mutant fails a case outside its rule's selection, which would mean the default mode missed it.
- **Two counts per rule:**
  - **failing:** cases that fail as `cases.test.ts` judges them;
  - **decision:** cases whose decision itself changes, so the call would get through or be downgraded. A rule with failing cases but no decision change is caught only because its reason names it: other rules already stop those calls.

CI (`.github/workflows/guard-mutation.yml`) runs the default mode on PRs that change the
guard or these tests, and `--full` weekly and on demand.
