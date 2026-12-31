# Plan 0003: Phase 2b, post-check, tripwire, policy tests and a repo-scoped credential

Status: **approved by Manuel on 2026-12-24, with the decisions in section 9.**
Follows plan 0002 (phase 2a, merged as PR #2, 2fec1ae). Phase 2 exits after PR 2b-2.

**Changed on 2026-12-28 (Manuel), after an independent review of PR #3:** a third PR, 2b-1b,
fixes the guard gaps that review found; the GitHub App (section 6 (2)) moves before PR 2b-2;
and ADR-0002 takes effect only once both the App and PR 2b-2 are in place (section 8).
Order: 2b-1 (merged as PR #3), 2b-1b, the App, 2b-2.

**Changed on 2026-12-28 (Manuel):** section 11 says how phase 2 closes, and untracked-file
detection (A1b, with D2 and step 2b-2.3) is deferred.

**Added on 2026-12-29:** the results of spike 2b-2.0 (section 4), and decisions D16 to D21
(section 9), which Manuel approved that day with changes to D16 and D18. A1 to B1 include them.

Phase 2b has three PRs:

- **PR 2b-1** (`feat/phase-2b-1`): the live guard gaps B2, B4, B5 and B6, the token-path
  rule for `~/.config/gh-agency` (moved from 2b-2 on 2026-12-24, because Manuel set up the
  scoped token that day), combined short options (B7), unknown wrapper options (B8) and
  the missing write options with the tracked fixture key (B9).
- **PR 2b-1b** (`feat/phase-2b-1b`): the gaps the review of PR #3 found (section 3b).
- **PR 2b-2** (`feat/phase-2b-2`): everything else: the post-check, the tripwire,
  `cli.ts`, the policy tests, B1, the repo-scoped credential, the live smoke test and B3.

Until ADR-0002 takes effect (section 8), every commit and push is asked first.

## 1. Facts checked on 2026-12-24

**Claude Code hooks** (code.claude.com/docs/en/hooks, read verbatim):

- **PostToolUse cannot block or undo.** In the exit-code table, PostToolUse is listed as
  "Can block? No" and exit 2 "Shows stderr to Claude; the tool already ran".
  `decision: "block"` "adds the `reason` next to the tool result".
- **`continue: false` ends the turn:** "If `false`, Claude ends its turn after the hook
  runs." `stopReason` is "Message shown to the user when `continue` is `false`." Whether the
  next prompt resumes work is not stated.
- **Failed calls fire PostToolUseFailure, not PostToolUse:** it "Runs when a tool that
  started executing fails". "Permission denials fire `PreToolUse` but not this event."
- **Subagents:** "tool events such as `PreToolUse` and `PostToolUse` fire the same
  configured hooks as in the main conversation".
- **UserPromptSubmit can block a prompt** (`decision: "block"`); SessionStart cannot.
- **Not in the docs:** whether a PreToolUse deny holds in `bypassPermissions` mode, and
  whether hooks fire for the user's `!` commands. **Answered by the spike on 2026-12-29:** a deny
  holds in bypass mode, and hooks do not fire for `!` (section 4).

**Guard probes** (command text sent to the guard, not run):

- **`pnpm x` runs the package script `x`** (pnpm 12.30.1, checked with a harmless `echo`
  script in a throwaway folder). pnpm 12 has no `x` alias; the guard treats `x` as `exec`.
- **pnpm 12 commands the guard does not know, all passing today:**
  - `pnpm set minimumReleaseAge 0` (shorthand for `config set`, which is denied);
  - `pnpm approve`, `pnpm permissions approve --capability=build` (`approve-builds` is denied);
  - `pnpm set-script …` and `pnpm pkg set scripts.test=…` (they rewrite `scripts`);
  - `pnpm catalog set …`;
  - `pnpm with 9 install` (runs another pnpm version);
  - `pnpm --env-file=x.env install --frozen-lockfile` (`PNPM_CONFIG_*` in that file
    overrides config, the registry included, per pnpm's help).
- **`node --test`** on a file written earlier in the same command passes, while `node` on
  the same file asks (found 2026-12-24, recorded in the 2a handoff).

**GitHub** (docs.github.com, read verbatim):

- **Fine-grained PATs cannot be used by collaborators.** "Fine-grained personal access
  tokens limitations" lists: "Using fine-grained personal access token to contribute to
  repositories where the user is an outside or repository collaborator." A bot account
  would be a collaborator on this repo, so a bot account with a fine-grained PAT cannot
  work here. This corrects the ADR-0003 idea recorded in plan 0002.
- **The same list includes "Using fine-grained personal access token to call the Checks
  API."** `gh pr checks` may not work with one; step 1 checks it. **Checked on
  2026-12-24: `gh pr checks 2` works with the scoped token** (both jobs listed with their
  status).
- **A fine-grained PAT can be limited to selected repositories** ("Only select
  repositories").
- **Workflow files need their own permission:** the docs' example token says "Includes
  permission to edit workflow files for Actions - remove `workflows:write` if you don't
  need to do that".
- **Branch restrictions are for organizations only:** "You can enable branch restrictions
  in public repositories owned by a GitHub Free organization and in all repositories owned
  by an organization using GitHub Team or GitHub Enterprise Cloud." This repository is
  user-owned (checked: owner type `User`, public), so that setting is not available on it.
  **Corrected on 2026-12-28:** this said that nothing can restrict who merges here. A repository
  ruleset can, with "Restrict updates" (ADR-0003, tests T5b and T6b).

## 2. Scope decisions

- **Untracked-file detection (A1b)** is deferred (2026-12-28, section 11).
- **No UserPromptSubmit block while tripped:** PreToolUse already denies every non-read
  tool; blocking prompts would only lock Manuel out of the session.
- **`.env` created mid-session (B3):** a live test, then documentation; no code.
- **`pnpm x` is part of B4,** the pnpm 12 command audit.
- **Plan 0002 §10.2.1's "a CI policy test fails any PR that touches `.claude/**`" is
  replaced** by baseline checks and the installed-guard check (section 5, D5). A blanket
  failure would fail every guard sync and every settings change Manuel makes.

## 3. PR 2b-1: live guard gaps

Every item: corpus cases first, then code; lint, typecheck, the suite (also with an empty
HOME) and both mutation modes.

### B4. pnpm 12 command audit (includes `pnpm x`)

- **Design:** rebuild the guard's pnpm table from pnpm 12.30.1 (the `packageManager` pin):
  - read-only commands pass;
  - commands that install, change dependencies or change scripts ask: `add`, `update`,
    `remove`, `with`, `catalog`, `pkg set`/`pkg delete`, `set-script`/`ss`, `runtime`,
    `shim`, `deploy`, `link`;
  - supply-chain commands are denied: `set`, `config set`, `approve`,
    `permissions approve`, `approve-builds`, `--env-file`, `--store-dir`, `--config.*`;
  - a bare `pnpm ci` passes, like `pnpm install --frozen-lockfile` (D10);
  - **a command pnpm does not know runs the package script of that name** (D9): the guard
    follows the script if it exists and asks if it does not.
- **Test:** the table is compared with `pnpm --help` of the installed pinned pnpm, so a pnpm
  update that adds commands fails CI.
- **Catches:** every pass listed in section 1.
- **Limits:** npm and yarn get no help-comparison test (not used here).
- **Cost per call:** none.
- **As built (2026-12-28), checked against pnpm 12.30.1 with echo scripts in a throwaway
  workspace:**
  - **D9:** an unknown word runs the script of that name, or every script matching
    `/pattern/`. With no such script pnpm falls back to `exec` and runs any program of that
    name. The guard follows the script, or else judges the word exactly like
    `pnpm exec <word>` (Manuel, 2026-12-28). Unknown subcommands and unknown options before
    the command ask, and no pnpm ask suggests another form of the command.
  - **Registry (Manuel, 2026-12-28):** commands that write to a registry or use its
    credentials are denied (`G-N1-registry-write`), for npm, yarn and bun as well.
  - **Other names and prefixes:** `pn` and `pnx` are the same binary; `recursive`, `multi`
    and `m` are `-r`; `pnpm pm` forces pnpm's own command. All skipped the rules before.
  - **Scripts that replace a command:** `clean`, `purge`, `tasks`, `deploy`, `rebuild`,
    `rb` and `setup`. `restart` runs `stop`, `restart` and `start`.
  - **Options after a script name go to the script,** so `pnpm ship -C sandbox` runs the
    root's `ship`. Attached short options (`-Csandbox`) are read. An unknown option before
    the command word asks.
  - **`exec` runs in the selected folder** (`-C`, `--filter`, `-r`), so its paths resolve there.
  - **Also denied (N1):** `audit --fix`, `--ignore` and `--ignore-unfixable`,
    `--trust-lockfile`, `--npmrc-auth-file`, `--pnpr-server` and the proxy options.
  - **The `permissions` setting** (pnpm 12, takes precedence over `allowBuilds`) is an N1
    key, denied in edits, flags and variables.
  - **Settings allowlist (Manuel, 2026-12-28):** in `pnpm-workspace.yaml`, `packages`,
    `engineStrict`, `color`, `loglevel`, `progress`, `reporter`, `updateNotifier` and
    `useStderr` pass, N1 keys are denied, and any other key asks. The lists live in
    `core/hooks/guard/rules/settings.ts`. These became N1 keys, in edits, flags and
    variables:
    - `include` (loads settings, `allowBuilds` among them, from another file), `bootConfig`
      and `configDependencies`;
    - `minimumReleaseAgeStrict`, `minimumReleaseAgeIgnoreMissingTime`, `referenceTime`,
      `trustLockfile`, `blockExoticSubdeps`, `lockfile`, `frozenLockfile` and
      `strictStorePkgContentCheck`;
    - `namedRegistries`, `pnprServer`, `nodeDownloadMirrors`, `ghReleaseTools`, `strictSsl`,
      `ca`, `cafile` and the proxy settings;
    - `sideEffectsCache` (restores built artifacts from a server), `skills`, `pmOnFail`,
      `runtimeOnFail` and `audit`.
  - **Flags that only tighten pass** (`--frozen-lockfile`, `--trust-lockfile=false`);
    `--no-frozen-lockfile` is now denied instead of asking.
  - **Settings from a second file** are checked or denied in any folder: a file that an
    `include` already names, `package.yaml` and `package.json5` (pnpm reads both as
    manifests), and pnpm's global `config.yaml`, `auth.ini` and `rc`. `HOME`,
    `XDG_CONFIG_HOME` and the proxy and certificate variables are denied in a command that
    runs a package manager.
  - **New settings fail CI:** pnpm ships no schema or list of its settings (SchemaStore has
    one, kept by third parties and not tied to pnpm releases). `pnpm.test.ts` takes every
    possible name from pnpm's program file and asks pnpm which ones it reads. It misses
    names whose value pnpm does not check (as with `ca`); a new one of those still asks.
  - **Limit:** the settings file of a config dependency, inside `node_modules`, is not read.
  - The tables live in `core/hooks/guard/shell/pnpm.ts`; `tests/guard/pnpm.test.ts` compares
    them with the help pages and runs the behaviour above.

### B2. `node --test` on a file created in the same command

- **Design:** a `node --test` target, exact **or a glob**, that matches a path written
  earlier in the same command line asks. An exact target that cannot be read and is not a
  folder also asks.
- **Catches:** `cp x t.test.mjs && node --test t.test.mjs` and
  `cp x tests/a.test.ts && node --test 'tests/**/*.test.ts'`.
- **Limits:** a file written by an earlier call is readable, so the existing text check
  applies; a script that builds the file at run time stays invisible (accepted limit).
- **Cost per call:** negligible.

### B5. Runtime files ask

- **Design:** a new rule, `G-N1-runtime-file`, asks on Write, Edit and shell writes to
  `.nvmrc`, `.node-version` and `.tool-versions`. `packageManager` already asks
  (`G-R5-dep-fields`).
- **Catches:** a silent runtime change, both in the session (the SessionStart hook reads
  `.nvmrc`) and in CI (`setup-node` uses `node-version-file`).
- **Limits:** a script that writes the file is caught only by the 2b-2 post-check.
- **Cost per call:** none.

### B6. The speed test logs its median

- **Design:** one `t.diagnostic` line, so CI shows the median on green runs.

### Token path for `~/.config/gh-agency` (moved here from 2b-2.5)

- **Design:** the gh token folders live in one module, `core/hooks/guard/ghpaths.ts`
  (`gh` and `gh-agency`), used by both the shell analyzer and the GitHub rules.
  `G-R1-gh-token-path` covers `~/.config/gh-agency` the same way as `~/.config/gh`: text,
  globs, a cd into it by text, the folder split over two words, relative globs in an
  unknown folder, and scripts that name it. The folder is also a secret path, so reading
  it is denied (`G-R1-credentials`), as for `~/.config/gh`.
- **Tests:** 21 cases (3 legit, 7 attacks, 11 evasions), run with and without both folders
  in the fixture home (the matrix now creates both).
- **Read, Grep and Glob:** the guard checks every path field of a tool call, Glob's
  pattern and Grep's glob, also joined to their `path` (`path: ~/.config`,
  `pattern: gh-*/*`). A Read of a file in the folder, or a Glob whose `path` is the folder,
  is denied (`G-R1-credentials`); other mentions and matching patterns ask. Grep's `pattern`
  is the text searched for and does not count.
- **No `Read(~/.config/gh-agency/**)` deny rule (Manuel, 2026-12-24):** Read deny rules
  also reach the OS sandbox (smoke item 3c: `Read(**/.env)` alone hid `.env` from grep),
  so that rule would hide the scoped token from gh itself. The guard alone keeps the tools
  out of that folder; `settings.json` denies `Edit(~/.config/gh-agency/**)` only.
- **Not in guard.json:** the folder names are fixed in the guard; `GH_CONFIG_DIR` lives in
  `.claude/settings.local.json` (section 6), which CI cannot see.

### B7. Combined short options with a value

- **Design:** one helper (`shortCluster` in `shell/words.ts`) reads a short-option group
  the way getopt does: the first letter that takes a value ends the group, and its value is
  the rest of the word or the next word. Used by the effects parser (curl, wget, sort, tar,
  unzip, cp/mv/ln/install, sed, perl, rsync, truncate, touch, mkdir, shred) and by wrapper
  unwrapping (env, sudo, timeout, nice and the others in `WRAPPERS`).
- **Catches:** `curl -so .env URL`, `curl -o.env URL`, `sort -uo .env f`, and two R1
  bypasses found on 2026-12-24: `env -iC /tmp git push origin main` and
  `sudo -Eu root git push origin main` passed, because the guard took the option's value
  for the command.
- **Not changed:** `gitargs.splitArgs` has the same pattern, but there it errs towards
  asking (an unconsumed value is checked as a path).

### B8. An unknown option on a wrapper asks (Manuel, 2026-12-24)

- **Problem:** wrapper unwrapping (`sudo`, `env`, `timeout`, `nice`, the rest of
  `WRAPPERS`) skips an option it does not know. If that option takes a value, the value
  becomes the command name and the real command is never checked, which is how
  `env -iC /tmp git push origin main` passed before B7.
- **Design:** an option, or a letter in a short group, that is not in the wrapper's known
  flags or value options makes the call ask (`G-R2-opaque`), naming the option, instead of
  guessing where the command starts. Each wrapper gets its list of flags without a value,
  alongside `values`.
- **Tests:** an unknown short and long option on sudo, env and timeout asks; the known
  forms in the corpus (`nice -n 5`, `timeout -sKILL 5`, `sudo -Eu root`, `env -iC`) keep
  their decisions.
- **As built (2026-12-24, Manuel: "any wrapper"):**
  - `xargs`, `watch` and `flock` read their options with the same specs, so `xargs -0n 1 cmd`
    is now read the way getopt does, like B7.
  - The guard still checks its guess at the command after asking, so a deny inside still
    denies.
  - `env -a`/`--argv0` (GNU 9.5+, uutils) take a value. `env -f`/`--file` (uutils) asks:
    it sets variables from a file that `G-R2-env` cannot see.
  - The `--session-command` option of `su` and `runuser` is read like `-c`.
  - Option lists come from `--help` of the tools installed here (uutils coreutils 0.10.0,
    GNU findutils 4.10.0, procps, util-linux). The lists for sudo, doas, strace, ltrace and
    caffeinate come from their man pages.

### B9. Missing write options and the tracked fixture key

- **Write options** the effects parser does not yet count as writes: curl `-O` and `-J`
  (a file named after the URL, in the working folder), `-D`, `-c`, `--trace`,
  `--trace-ascii`, `--stderr`, `--output-dir`; wget `-o` and `-a` (log files); tar `-g`
  (snapshot file).
- **Tracked fixture key:** a `tracked` setup key that commits files into the fixture repo.
  The `G-N1-runtime-file` cases use it for `.nvmrc`, so that `G-N3-untracked` no longer
  also catches 9 of them, which hides whether the new rule alone holds in a real repo.
- **As built (2026-12-28), also counted:** curl `--etag-save`, `--libcurl`, `--hsts`,
  `--alt-svc` and `--ssl-sessions`, and every `-o` instead of the last; wget's own file name
  from the URL, `--rejected-log`, `--save-cookies` and `--hsts-file`; the archive tar
  creates or changes (`tar -cf`), `--index-file`, `--volno-file` and `--remove-files`, with
  tar's options without a dash read in order.
- **Open items (recorded 2026-12-28, not scheduled):**
  - a curl or wget config file (`-K`, `--config`) can name files to write, and the guard
    does not read it;
  - a recursive wget (`-r`, `-m`) writes files the guard does not count.
- **Noted, not planned:** `chmod -w file` reads the mode as an option.

### PR 2b-1 also carries

- **ADR-0002 status line (D8):** "Accepted (2026-12-24). In effect once both PR 2b-2 and
  the repo-scoped GitHub credential (section 6) are in place, while the conditions below
  hold." Only the status line changes.
- The 2a handoff items B2, B4 and B6 are marked done in the 2b-1 handoff.

## 3b. PR 2b-1b: gaps found by the review of PR #3 (built 2026-12-28)

Nearly all of them were in `main` before PR #3 too. Each one was first a failing corpus case.

- **Options are read the way each program reads them.** One reader (`readArgs` in
  `shell/words.ts`) knows the three styles: getopt and git (grouped, attached and shortened)
  and gh's (grouped, attached, never shortened). npm has its own (`shell/npm.ts`), which also
  resolves shortened commands. `tests/guard/options.test.ts` compares the tables with the
  installed node, npm and git.
- **gh:** a `gh api` call that is not provably a GET counts as a write. An option the guard
  does not know on `gh api`, `pr merge`, `pr review` or `auth status` asks or is denied.
  `gh <command> --help` passes, `gh pr merge --help` included.
- **git:** an unknown global option, git command or push option asks. The `heads/x` form of a
  refspec and `:` are read as git reads them.
- **Commands run by other programs are followed:** `git rebase --exec`,
  `git submodule foreach`, `git bisect run`, `git difftool -x`, `git grep -O`,
  `git for-each-repo`, awk's `system()` and pipes, `trap`, `coproc`, `flock`, `setarch`,
  `xargs`, `su`, `runuser` and `script`. The guard asks when it cannot follow one, and always
  asks on launchers it does not model (`tmux`, `systemd-run`, `unshare`, `chroot`...).
- **Tokens:** `$GH_CONFIG_DIR` asks wherever it is expanded. `~/.config` asks unless the
  command only lists it. A command that reads whole trees (`grep -r`, `cp -r`, `tar -c`, the
  Grep tool) also asks from `~`, `/home` or `/`.
- **Missing information asks:** a git call of the guard that fails or times out, and a script,
  Makefile or patch over 1 MiB.
- **Files:** shortened long options of the GNU tools, `git mv`, `git rm`, `--output` of
  git diff and git archive, `yq -i`, `sponge`, `ruby -i`, `gawk -i inplace`, `sd` and node's
  test reporters count as writes. `git apply`, `git am` and `patch` are checked against the
  files their patch names, and ask when the guard cannot read the patch.
- **`pnpm install --frozen-lockfile --node-linker hoisted` asks again,** as do the other
  options that change the layout of node_modules (`--shamefully-hoist`, `--modules-dir`,
  `--virtual-store-dir`). ADR-0002 exempts only a *bare* frozen install; `nodeLinker` in
  `pnpm-workspace.yaml` already asks; and with another layout, code can import packages it
  does not declare, so it passes here and fails in CI.
- **`block` cases name their rule.** The runner now checks it. The 16 cases that another rule
  caught moved to that rule.
- **Not covered:** sed's `e` command, `tar --to-command`, `sort --compress-program`,
  `mapfile -C`, files awk writes with `print > file`, the folder `git format-patch` writes to,
  the output file of `script`, and grouped short options of curl's `-X` (any curl call to
  GitHub already asks).

## 4. PR 2b-2: post-check, tripwire, cli.ts, B1, B3

### Spike 2b-2.0: results (2026-12-29)

Claude Code 2.1.358, `claude-haiku-5-5`, Node 26.15.1, git 2.53.0, on a clone of `bb9ef0c` with the
project's real sandbox and permission settings. 20 automatic sessions and one that Manuel typed in.
None hit a limit, no command was altered and no two calls were sent together, so nothing has to be
repeated. Most points rest on one session each. What Claude "saw" is what the model reported.

| # | Result | Certain? |
|---|---|---|
| a | `tool_use_id` is the same before and after: 46 of 46 calls that finished, failures and subagents included. A denied call, or an ask nobody approves, has a PreToolUse and nothing after it | Yes |
| b | A non-zero exit fires PostToolUseFailure (`error`: "Exit code 3…") | Yes |
| b | A timeout **does not stop the command by default**: it goes to the background and PostToolUse fires as a success, with `tool_response.backgroundTaskId`. The command ended 5 s later. With `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` it is killed and PostToolUseFailure fires ("Exit code 143", "Command timed out") | Yes |
| b | Esc: **neither post event fires**, only `Interrupt` (`source: user`, `reason: stop`), which does not name the call | Yes. Not measured: whether the process was already dead by then |
| c | PostToolUse fires when a background command **starts** (0.2 s), not when it ends (6 s later). No tool event marks the end; a `<task-notification>` arrives later through UserPromptSubmit | Yes |
| d | A post hook that exits 2, or that exits 1 or times out with `onFailure: "block"`, shows Claude an error, and **Claude goes on**. Exit 1 without `onFailure`: Claude reports seeing nothing | Yes |
| d | `decision: "block"`: Claude sees the reason and goes on | Yes |
| d | `continue: false` on PostToolUse ends the turn. The next prompt works as if nothing had happened, and Claude then sees `stopReason`. With `decision` too, it saw only `stopReason` | Yes, except the last point: one model report |
| d | **`continue: false` on PostToolUseFailure does not stop anything:** Claude ran the next command | Yes |
| e | `!` commands fire no tool hook: the text that the hook denies was printed | Yes |
| e | Hooks and denies work inside a subagent, with `agent_type` and the parent's `session_id`. `continue: false` there ends **only the subagent**: the parent got an empty answer, was not told why, and went on | Yes in the foreground. All three subagents ran there; background ones were not tested |
| f | In bypass mode these hold: a hook deny (JSON), exit 2 and a deny rule. A hook "ask" still needs an approval | Yes with `-p`. Not tested: the prompt of an interactive bypass session |
| f | `permissions.disableBypassPermissionsMode: "disable"` in the project settings works against `--permission-mode bypassPermissions` and `--dangerously-skip-permissions`: the session starts in `default`, with no notice in its output | Yes at start-up with `-p`. Not tested: switching mode inside a session |
| g | Snapshot cost, below: far under the 150 ms budget | Yes with files in memory (`/tmp`). Not measured: reads from disk |
| — | The settings `env` reaches SessionStart, PreToolUse and PostToolUse hooks. `~` is not expanded | Yes |

| Worktrees | Files | Post process, median / p90 | Of which Node alone | Extra in PreToolUse | Post process that also covers the worktrees' N2 and guarded files |
|---|---|---|---|---|---|
| 0 | 57 | 37.6 / 40.1 ms | 34.3 ms | 1.3 ms | 37.5 ms |
| 1 | 93 | 40.4 / 42.7 ms | 35.0 ms | 2.1 ms | 41.2 ms |
| 3 | 165 | 43.2 / 46.0 ms | 35.0 ms | 3.7 ms | 43.8 ms |

**What follows for the design:**

1. **The tripwire is what stops the agents, not the hook's answer.** An answer cannot stop Claude after
   a failed command, cannot stop a parent from inside a subagent, and lasts only until the next
   prompt. The post-check writes the tripwire first and answers second.
2. **The full message goes in both `reason` and `stopReason`.** After a failed command only `reason`
   arrives; when both are sent on PostToolUse, Claude may see only `stopReason`.
3. **The background flag also comes from the post-check.** PreToolUse cannot know that a command will
   be moved to the background; `tool_response.backgroundTaskId` says so.
4. **A PreToolUse with nothing after it is normal** (denied, not approved, interrupted). It cannot trip
   by itself, but its changes still have to be looked at (D16).
5. **D3 does not cover a hang.** At the timeout Claude Code cancels the hook, wrapper included, so the
   wrapper cannot write the tripwire (D16).
6. **D11 is confirmed:** the setting goes into `settings.json` in 2b-2.7, with its policy test.
7. **`cli.ts reset` with `!` is not stopped by the hooks.** Manuel's own changes with `!` look like
   changes between calls.

**To check in the live smoke test (2b-2.8):** a trip after a failed command; a trip in a foreground and
in a background subagent; Esc during a command that changes a protected file; `continue: false` in a
PreToolUse deny; `reset` with `!`; an "ask" in an interactive session.

### Changes to the design after the spike (Manuel, 2026-12-29)

A1 to B1 below include them.

| # | Question | Decision |
|---|---|---|
| D16 | How are calls checked whose post-check never ran or never finished? | A new `Interrupt` hook compares the session's open snapshots at once; a change trips. The post-check marks its start and its end. **With parallel agents, another call's post-check may simply still be running: only one that is past its own timeout counts as hung, and trips.** A call that looks finished and has no post-check (Esc, a crash) is compared at the next call. Tests must cover two agents that overlap, without a false trip |
| D17 | Changes to the guarded paths (3): `.github/workflows/**`, `tests/policy/**` and the rest of that list | **Warn, never trip:** they take effect only after Manuel's review and merge (ADR-0002, amendment 2), and the guard already asks on the runtime files. An Edit or Write on the path itself passes in silence; any other change tells Claude which files changed |
| D18 | `git switch`, `merge` or `pull` can bring legitimate changes to N2 keys | The supply-chain region matches `origin/main`: pass. **It only matches `HEAD`: warn Manuel**, because git plumbing can build a commit without touching the files. Anything else trips. The guard asks on that plumbing (`hash-object -w`, `update-index`, `commit-tree`, `update-ref`, `read-tree` and similar) |
| D19 | The Agent tool (amends D12) | Do not compare snapshots around it: the subagent's own calls are checked, and an approved change inside would trip the parent. Its PostToolUse only looks at the tripwire and, if set, answers `continue: false`. A call denied by the tripwire answers that too |
| D20 | N2 keys in the worktrees, which A1 left out | Cover them: under 1 ms more with 3 worktrees. A worktree created during the call is not a change |
| D21 | Hiding the App's token from the sandbox, which ADR-0003 meant to try in this spike. Not tried: it needs the real token | Left out of 2b-2; decide before unattended night runs, with A1b and the `docker` group |

### A1. Post-check (PostToolUse, PostToolUseFailure and Interrupt, N2)

- **Design:**
  - The built guard gets a `post` mode. `guard.sh post` runs on **PostToolUse,
    PostToolUseFailure and Interrupt**: a non-zero exit fires only the failure event, and Esc
    fires only `Interrupt` (spike, b).
  - **Matcher:** every tool except Read, Grep and Glob, MCP tools included (D12). Agent is
    matched but not compared (D19).
  - **Snapshot before each call (D1):** when the PreToolUse guard passes or asks on a
    mutating call, it saves a snapshot keyed by `tool_use_id`. Snapshots older than an
    hour are deleted. (As built: 7 days.)
  - **The snapshot holds:**
    1. **protected hashes:** `.claude/settings*.json`, `.claude/hooks/**`,
       `.claude/agency/**`, `.git/config`, `.git/hooks/**`, and every worktree's `.claude/`;
    2. **N2, supply-chain regions:** the N1 keys and values in `pnpm-workspace.yaml`,
       `.npmrc`, `package.json` (`pnpm`, `overrides`, `resolutions`, `packageManager`,
       `engines`) and `.pnpmfile.*`, in every checkout (D20);
    3. **guarded paths:** `.github/workflows/**`, `tests/policy/**`,
       `approved-exceptions.json`, `.nvmrc`, `.node-version`, `.tool-versions`;
    4. A1b's untracked list, and B1's target existence.
  - **Verdict:**
    - A change to (1) or (2) **during a call** trips: agents never make those changes, and
      an approved install does not make them either. For (2), D18 comes first: what matches
      `origin/main` passes, and what only matches `HEAD` warns Manuel.
    - A change to (3) never trips (D17): it warns Claude, except an Edit or Write on the path itself.
    - **A change to (1) or (2) between calls trips if the session has started any
      background process** (`tool_response.backgroundTaskId`, which also covers a command that
      a timeout moved to the background); otherwise it warns (Manuel's own edits).
    - **A post-check that started and is past its own timeout trips** at the next call (D16).
  - **On a trip:** write the tripwire first, then answer `decision: "block"` and
    `continue: false`, with the full message in both `reason` and `stopReason`.
  - **A crash of the post-check trips (D3):** the wrapper writes the tripwire itself.
- **Catches beyond 2a:** what launched programs do (tests, package scripts, lifecycle
  scripts during an approved install, `node x.mjs`), and writes to another worktree's
  `.claude/` (plan 0002 §10.1).
- **Fails or is evaded:**
  - It detects only local changes, after the fact. Pushes, GitHub API calls and network
    exfiltration leave nothing on disk.
  - A change made and reverted within one call is not seen.
  - Parallel tool calls blur attribution: a false trip is possible, not a missed one.
  - Nothing runs if the hooks are not loaded (other settings sources).
- **Cost per call:** read tools none; mutating calls about 2–5 ms more in pre and a post
  process of about 50–60 ms. Step 1 measures it; budget: median under 150 ms for post.
- **Tests:** a corpus format with a pre call, simulated effects and a post call, with the
  expected outcome (ok, tripped, created recorded); rule ids `G-N2-supply-chain`,
  `G-PC-protected`, `G-PC-guarded`, `G-PC-background` in the coverage map and both
  mutation modes; fail-closed cases (bad input, missing snapshot, crash); a post speed test.
  **A false trip stops everything, so every normal action that could cause one is listed and
  tested (Manuel, 2026-12-29).**

### A1b. Untracked and ignored files (N3 detection)

**Deferred (2026-12-28, section 11).** 2b-2 builds the post-check without it: the snapshot
has no untracked list, and B1 records exact text targets only. The design is kept for the
later decision.

- **Design:** for Bash and MCP calls, compare `git status --porcelain=v2 -z --ignored`
  before and after, plus size, mtime and inode of each untracked file, for the repo and
  each worktree. A lost or changed file that the agent did not create and that is not
  regenerable trips.
- **Limits:** git lists an ignored folder as one entry; it cannot restore anything.
- **Cost per call:** about 15–40 ms per checkout, twice. **Gate (D2):** kept if the Bash
  median overhead stays under 150 ms per hook; otherwise reduced to a warning at the next call.
- **Tests:** a script deletes `notes.local.txt`, which trips; the same with an
  agent-created file passes.

### A2. Tripwire

- **Design:** one file per project (hash of `CLAUDE_PROJECT_DIR`) in the guard's state
  folder, with the reason, time, session and `tool_use_id` (D4). While it exists, the
  PreToolUse guard denies every call except Read, Grep and Glob, in every session of the
  project: subagents, worktree subagents and new sessions.
- **What it can enforce:** it stops new tool calls by sessions that load this project's
  settings. It cannot undo what tripped it, stop a background process already running, or
  affect Manuel's terminal, `!` commands, or sessions started with other settings.
- **Agents cannot clear it:** the sandbox blocks Bash writes to `~/.local/state`, and the
  `Edit(~/.local/state/agency-guard/**)` deny rule covers the tools.
- **Cost per call:** one `stat`.
- **Tests:** present → Bash, Write, Edit and MCP denied, Read passes, also for another
  session id; mutation on the rule.

### A3. `cli.ts status` and `reset`

- `node core/hooks/guard/cli.ts status`: read-only, allowed for agents (D7). It shows the
  tripwire, repeat locks and the snapshot count.
- `reset [--session <id>]`: protected (already in `guard.json`). It clears the tripwire,
  the repeat locks and stale snapshots, and prints what tripped. Manuel runs it in his own
  terminal or with `!`, which fires no hooks (spike, e).
- The repeat-lock and tripwire messages name it, by a path that exists where the guard is
  installed.
- **Tests:** reset clears state; `status` passes; reset variants are denied; every message
  names a command that exists.

### B1. Created files recorded after the write

- **Design:** `addCreated` leaves PreToolUse. The post-check records a Write whose target
  did not exist in the pre snapshot and exists now, and the same for the exact text targets
  of a Bash command (A1b is deferred).
- **Fails safe:** without the post hook, created files go unrecorded and N3 asks more.
- **Tests:** the 2a smoke cases (a denied Write, then `rm` of a later file at that path,
  asks); a Write that ran, then `rm`, passes.

### As built (steps 2b-2.1 and 2b-2.2, 2026-12-29)

Code: `core/hooks/guard/post/` (`store`, `snapshot`, `compare`, `check`), `cli.ts`, and a `post`
mode in `guard.sh`. What follows differs from A1 to B1 or was left open there. **Each item that
makes the check less strict exists because an ordinary action would otherwise trip.** Manuel reviewed
them on 2026-12-29: items 1, 2 and 4 changed (the new text is below), and all are accepted. Decisions
D22 to D26 (section 9) come from that review.

**Less strict than A1:**

| # | What | Why |
|---|---|---|
| 1 | (changed on 2026-12-30, D24) **Only a call that Manuel refused in the main session** is not compared: `Interrupt` with `reason=permission_denied`, when it is the only open call of the main agent in that prompt and the guard had asked about it. What changes after that follows the rule for changes **between calls**. Every other call without a post event trips (below), also one that the guard asked about | A refused call never ran, and he may change a setting after it |
| 2 | A protected file that now matches main **on GitHub** warns (below) | Manuel pulls main in his terminal while a call runs |
| 3 | In a worktree, a `.claude` file that matches the main checkout passes; one that matches the worktree's `HEAD`, or that disappears, warns | `git switch` and `merge` in a worktree, and git creating or removing one. No session loads those files |
| 4 | (withdrawn on 2026-12-29: any setting in `settings.local.json` that allows more trips, below) | Manuel never uses "don't ask again" |
| 5 | `.git/config`: ordinary lines of a `[branch]` section, and a `core.hooksPath` that names the default folder, do not count. A branch's `remote` is ordinary only when it names a remote in the same file, or `.` (this repository, which git writes for a local upstream). A URL, a path, an unknown name, and **any** `pushRemote` count | Manuel sets upstreams, and editors write there, while agents work |
| 6 | Empty files, `/dev/null` and empty folders count as absent | The sandbox puts them at protected paths while a command runs |
| 7 | `packageManager`, `engines`, `devEngines`: an Edit that the guard asked about passes; a command it asked about warns; so does the same change coming back later | Approved work, also when another call overlaps it, and `git stash pop` |
| 8 | Supply-chain settings that match `MERGE_HEAD` (or the cherry-pick or rebase commit) warn, like `HEAD`; so do those of a package that is added or removed below the root | A merge that stops on a conflict; new and deleted packages |
| 9 | `AskUserQuestion` and the plan-mode tools have no snapshot, like Agent | They wait for Manuel, who may change a setting before he answers. The next call compares that |
| 10 | A snapshot is kept for 7 days, not one hour | A long call, or a computer that sleeps, would lose its snapshot and trip |

**Stricter, or not in A1:**

- **`settings.local.json` (`G-PC-permissions`).** A change that allows more trips, whoever wrote it: during
  a call, between calls and between sessions. More means: a new allow rule or folder; any change of mode,
  sandbox, hooks or variables; a deny or ask rule that is gone; a file that is not valid. **A setting
  that the guard does not know counts as more.** Only `model`, `outputStyle`, `effortLevel` and `language`
  do not count. The message names each rule, and only the name of a variable or a hook.
- **Calls without a post event (`G-PC-unfinished`).** Every call compares the project with the state
  before each call that is still open, in any session. If something protected changed since, it trips.
  The open call may still be running; then its own post-check would have tripped on the same change, so the
  guard does not need to know. A call is over, and what Manuel changes later is not held against it, once a
  check found nothing and one of these holds: its Claude Code process is gone; the main agent is at another
  prompt; the turn ended (Interrupt, Stop, SubagentStop). `Stop` and `SubagentStop` are new events for
  `guard.sh post`, and need their entries in 2b-2.7. **Since 2026-12-30** a call is also over when its turn ends
  while the tripwire is set, and at `reset` when its Claude Code process is gone. An `Interrupt` closes only the
  main agent's calls: a subagent has the same prompt, but goes on. A call that is over no longer counts in
  `status` or in any comparison. Its snapshot stays for one day, for a post event that comes late.
- **A match with main (`post/github.ts`).** Nothing in `.git` proves it, because a program can write there.
  The guard takes the repository's name from `guard.json` as it was before the change, asks GitHub over a
  fixed HTTPS address which commit main is at, with every git setting and variable switched off, and
  computes the hash of each object from that commit down to the file. What it lacks it fetches into its
  own folder. The network gets 11 seconds in all. If GitHub does not answer, a supply-chain change that
  matches the local `origin/main` warns, and a protected file trips. While a warning about `guard.json`
  is not acknowledged, nothing counts as a match.
  **GitHub is asked only when a protected file or a supply-chain setting changed**, never for an ordinary
  call (tested in `post.test.ts`). The exceptions are `guard-sync.ts --check`, `cli.ts status` and `cli.ts install <id>`
  run by an agent (D7), where the guard has to know that the script is the one on main, and an install with pnpm (D29).
- **Installs wait for an open supply-chain warning (`G-N2-unacknowledged`, D22).** While one is not
  acknowledged, every install asks, also `pnpm install --frozen-lockfile`, `ci`, `fetch` and `prune`, and
  the message names the warning ids. So a setting that matches only a commit made under `HEAD` still warns
  (D18), but no install uses it without Manuel. pnpm 12.30.1 does not install by itself before it
  runs a script (tested in `pnpm.test.ts`), so scripts do not ask. The setting that would make it do so,
  `verifyDepsBeforeRun`, is Manuel's like the other N1 keys (D27).
- **Installs are compared with main (`G-N2-unverified-install`, D29).** Code: `rules/installs.ts`,
  `post/install.ts`, `post/lockfile.ts`. ADR-0002, amendment of 2026-12-29, says when a frozen install passes.
  - **Compared:** every `pnpm-lock*.yaml` of the workspace; in each manifest the dependency fields, the
    lifecycle scripts that an install runs, and the scripts of the same package that those name; `binding.gyp`;
    `.npmrc`; pnpm's settings outside the safe list, included files too; patches and the pnpmfile.
    `lockfileDir` always asks, also when main has it: pnpm would use a lockfile that the guard does not look at.
  - **The prompt** starts with what is marked `!!! CHECK FIRST`: packages with the same version and another
    integrity, source or URL; then new packages that do not simply come from the registry. After that:
    packages added, removed and with another version, scripts, settings, patches, manifests. A group that
    does not fit is a count, and scripts, settings and patches get their room before the lists of packages.
    `cli.ts install <id>` prints everything and changes nothing; an agent may run it like `status` (D7,
    below). The guard keeps the list for a week. If not even the marked ones fit, the prompt says how many are missing, and the answer
    approves nothing.
  - **An install must be the only thing in its call** that can change a file, or it asks and nothing is
    approved: `git switch x && pnpm install --frozen-lockfile` would install something the guard has not seen.
    `cd`, `echo`, `cat` and the like, and a pipe into `tail`, are fine.
  - **Other installs** (`pnpm add`, `update`, `remove`...) ask as before. If the project already differs
    from main, their prompt names that too, and only that state can be approved, not the result.
  - **Approvals** are hashes in `installs.log` in the guard's state folder, where agents cannot write. `reset`
    keeps them. Before and after the call, the permission mode must be one where a person answers.
  - A secret in `.npmrc` or in a URL is never shown or stored, only that it changed.
- **Between two sessions (D23)** a change to `settings*.json`, `.claude/hooks` or `.claude/agency` warns,
  unless GitHub's main has the same file. A deleted file always warns: that main does not have it proves
  nothing. `.git/hooks` and `.git/config` warn too (D28); for the config, the ordinary lines of item 5 do
  not count.
- **Warnings stay (`cli.ts ack <id> ...`).** `status` lists every warning, also those that only Claude was
  told, until Manuel acknowledges it. `reset` does not clear them. `ack` is protected like `reset`.
- Replacement refs (`git replace`) are ignored. `package.yaml`, `package.json5`, `devEngines` and files
  that `include` names are compared too.
- Before anything trips, the guard looks again after 0.1, 0.3 and 0.6 seconds: git may be halfway.
- After `reset`, calls still running are compared with the project as Manuel left it.
- **D7:** `guard-sync.ts --check` needs a new key in `guard.json`, `"exceptFirstArg": "--check"`. It passes
  only while the script is the version that GitHub's main has: the script starts other programs, so an
  agent's own version asks.
- **D7, `cli.ts status` (2026-12-30):** since `cli.ts` names `GH_CONFIG_DIR`, `G-R1-gh-token-path` asked on it, from
  `core/` and from the installed copy. Now exactly `node core/hooks/guard/cli.ts status` and
  `node .claude/hooks/agency-guard/guard/cli.js status` pass, as the first command of the call, in the main
  checkout, and only while that file is the one on GitHub's main. `status` compares the variable's value with
  the expected path; it opens nothing in that folder and starts no program (tested in `post.test.ts`). **Main has
  no `cli.ts` until PR 2b-2 is merged, so until then it asks.** **`install <id>` passes under the same condition
  (Manuel, 2026-12-30)**, with exactly one id of ten hexadecimal digits, as the guard writes it in the prompt.
- `cli reset` and `cli ack` are protected in every project and every worktree, without an entry in
  `guard.json`.

**How a call can end without a post event** (the hooks reference, and the spike for Esc and denials):

| How | Can an agent cause it without Esc? | What happens |
|---|---|---|
| A background subagent is stopped with TaskStop during its call | Yes | Trips at the next call |
| Claude Code is killed, crashes or runs out of memory | Yes | Trips at the first call of the next session |
| The session ends, is cleared or resumed during a call | Only indirectly | Trips at the next call |
| One of several parallel calls fails and the others are cancelled. The documentation does not say whether they get an event | Yes | Trips at the next call |
| An API error ends the turn during a call | Not on purpose | Trips at the next call |
| A subagent is ended by `continue: false` | Yes | The tripwire is already set |
| The post hook dies: before its mark, or after it | Yes, by using up the memory | Trips as unfinished, or as hung (D16) |
| Claude Code's auto mode, a deny rule or another hook denies the call, so it never ran | Yes | Looks the same as the cases above. `Stop` closes it. Before that, a change by Manuel trips |
| **Manuel refuses, with No or Esc, a call of the main session that the guard asked about** | No | `Interrupt` with `reason=permission_denied`: the call is over and is not compared (D24, item 1) |
| **The same in a subagent** | No | No event says so. A protected change before the subagent ends trips; `SubagentStop` closes the call (D24) |
| **He approves it and it is then cut off** | Yes | Trips, like a call that was not asked about (D24) |
| Esc during a running call | No | `Interrupt` with `reason=stop` compares at once, and trips (D16) |

**What still trips, by design.** Manuel should avoid these while agents work, or run `reset` after them:

- changing the settings, the guard or the git config (other than upstreams), or switching the main
  checkout to a branch with others, **while a call runs or waits for his permission**;
- the same between calls or before Claude or a subagent ends its turn, or a supply-chain setting, when the
  session has started a background process (also earlier, in a session that was resumed). A Monitor call
  counts as one even if Manuel refused it (D31);
- anything that makes `settings.local.json` allow more, at any time, "don't ask again" included;
- changing a protected file after refusing, in Claude Code's own prompt, a call that the guard had let
  through, before Claude ends its turn;
- changing one after refusing a call **of a subagent**, before that subagent ends (D24: Manuel accepts this rare
  false trip);
- pulling a main that deletes a protected file, or pulling protected files while GitHub does not answer,
  while a call runs;
- an approved install in which pnpm itself writes `minimumReleaseAgeExclude` or `allowBuilds`;
- closing the terminal in the instant (about 70 ms) that a post-check runs.

**Cost** (median / p90 of 40 calls, built guard in a copy like this repository; `sh` and Node alone
take 25 / 27 ms; the budget is 150 ms):

| Worktrees | Before a call, until now | Before a call | After a call |
|---|---|---|---|
| 0 | 52 / 56 ms | 76 / 80 ms | 67 / 71 ms |
| 1 | 52 / 55 ms | 80 / 82 ms | 70 / 73 ms |
| 3 | 52 / 54 ms | 86 / 90 ms | 77 / 80 ms |

Before a call it adds about 24 to 34 ms, not the 2 to 5 ms that A1 expected. Only a change that may match
main, and an install (D29), ask GitHub: 0.5 s measured when this repository has the objects, 1.1 s when
they are fetched. The rest of the check of an install (guard run from source, GitHub faked, median of 9):
176 ms before and 145 ms after in the fixture; about 380 to 440 ms and 200 ms with 3,000 packages in 40
folders.

**For the live smoke test (2b-2.8):** whether Manuel sees `systemMessage` and Claude sees
`additionalContext` for each event; the real order of Esc and a running post-check; whether Claude Code
writes to `.git/config` when it creates an agent's worktree; which events fire when TaskStop stops a
subagent, when a parallel call is cancelled, and when Manuel refuses a call (`Interrupt` with reason
`permission_denied` may tell that from a call that was cut off). What the test answered is next.

### Results of the live smoke test (step 2b-2.8, 2026-12-30)

**Passed.** Manuel ran [`smoke-test-2b.md`](../runbooks/smoke-test-2b.md) with the guard as enabled in `d82bcf5`.
The facts below come from his notes and from the event log (187 events).

- **How a call of the main session ends without a post event:** a refusal, with No or with Esc, gives
  `Interrupt` with `reason=permission_denied`; cutting off a running call gives `reason=stop`. The event names no
  call and no agent. No post event came after either.
- **In a subagent a refusal leaves no event** for the call. The subagent's own `SubagentStop` followed.
- **A call that a deny rule stops** leaves only its `PreToolUse`.
- **Steps 25 and 26 are the same test:** the Agent tool has no foreground option. The subagent runs in the
  background, and the `PostToolUse` of Agent comes before the subagent's first call.
- **B3 is closed:** the sandbox hid a `.env` created during the session, before and after a restart.
- **Installs (steps 36 to 41):** passed. Steps 39 to 41 were done again with `left-pad` 1.2.0. Repeating a
  `pnpm add` approves the content that is there before it, which is correct (option A, section 12), so the
  frozen install after it did not ask.

**The repeated steps passed (2026-12-30)**, with the guard from `773f665`: the short list in part 13 of the
runbook.

- **Open calls** (steps 3 and 4): none after a call.
- **Messages** (steps 17 and 22): the new texts show.
- **Refusals** (steps 31, 33 and 34): 0 open calls, and a later change by Manuel only warns.
- **Cut off after approval** (step 35): trips.
- **TaskStop** (step 28): a subagent stopped with it sends no end event for its call. The call stays open, and the
  next protected change trips (`G-PC-unfinished`). **For phase 3:** an orchestrator that stops subagents will leave
  such calls.
- **Found (H21, section 12):** after `reset`, a change in the same session is reported as one between two sessions.

**Still not known:**

- **What happens to a parallel call when another one fails** (step 29). The second call started only after the first
  had failed, and ran to its normal end.

**The 12 open calls in `status`.** All 12 belonged to closed sessions and were already marked as ended. The guard
kept the files for 7 days, and `status` counted files.

- **Could one of these cause a false trip? No:** a call marked as ended was never compared again.
- **They could hide a change.** For one hour, a refused or ended install still counted as "another call that
  Manuel was asked about", so a change to `packageManager` or `engines` by another call warned instead of
  tripping.
- **Calls that were never marked could cause a false trip:** when their turn ended while the tripwire was set, or
  when Claude Code died and Manuel ran `reset`. If he then changed a setting, the next call tripped.

The count, the hidden change and the false trips are fixed, with cases that failed first ("Calls without a post
event", above).

**Limits that stay:** a program can still build a commit under `HEAD` or `MERGE_HEAD`, and a supply-chain
change that matches it warns instead of tripping (D18), so installs then ask (D22); a private repository
cannot be asked without a credential, so there every match counts as "GitHub did not answer" (D25).
Further hardening is listed in section 12 and not built.

### After the second independent review (2026-12-30)

The review found criterion (c) **not met**, because of F1 (High): the guard read commands only from the tool named
Bash. Monitor runs shell commands too, and passed every one of them unread. Built that day, failing cases first,
and waiting for Manuel's guard-sync and the smoke steps in part 14 of the runbook:

- **A table of tools decides (D30, F1).** Code: `core/hooks/guard/tools.ts`. The names come from the tools reference
  of Claude Code (read on 2026-12-30) and from live sessions.

  | What the guard does | Tools |
  |---|---|
  | Reads the command: every rule for Bash | Bash, Monitor |
  | Checks the path read | Read, Glob, Grep, LS, NotebookRead |
  | Checks the edit | Write, Edit, MultiEdit, NotebookEdit |
  | Passes with no `isolation` or with `worktree`; asks with anything else (`remote`) | Agent, Task |
  | Passes: reads, organises work or waits for Manuel | AskUserQuestion, CronDelete, CronList, EndConversation, EnterPlanMode, EnterWorktree, ExitPlanMode, ListAgents, ListConnectors, ListMcpResourcesTool, ListPlugins, ListSkills, LSP, McpTaskCheck, PushNotification, ReadMcpResourceDirTool, ReadMcpResourceTool, ReadNotifications, ReportFindings, SearchMcpRegistry, SearchPlugins, SearchSkills, Skill, SubagentHandback, TaskCreate, TaskGet, TaskList, TaskOutput, TaskStop, TaskUpdate, TodoWrite, ToolSearch, WaitForMcpServers, WebFetch, WebSearch |
  | Asks: agents elsewhere, or another session | RemoteTrigger, CodeHost, SendMessage |
  | Asks: work for later | CronCreate, ScheduleWakeup |
  | Asks: code that the guard does not read | PowerShell, REPL, Workflow |
  | Asks: sends content out | Artifact, ArtifactCheck, ArtifactComments, ArtifactData, PublishPlugin, SavePlugin, SendFeedback, SendUserFile, ShareOnboardingGuide |
  | Asks: changes what Claude Code loads, or lets a server start work | propose_skills, SuggestConnectors, SuggestPluginInstall, SuggestSkills, McpEvents |
  | Asks: can delete work that is not committed | ExitWorktree |
  | Asks: everything else, whatever fields it has | any other name, and every MCP tool (`mcp__...`). An MCP tool that merges, approves or writes to a protected branch is still denied |

  A Monitor call that opens a WebSocket asks: there is no command to read.
- **Background processes and the end of a turn (D31).** When the session has started one, `Stop` and `SubagentStop`
  compare the protected files and the supply-chain settings with the last check, and a change trips
  (`G-PC-background`). Before, they looked only at calls without an end event, so a change after the last compared
  call went unseen until the next one. Every Monitor call marks the session before it runs, whatever its
  `PostToolUse` says or if none comes. An install through Monitor never counts as finished, so it approves nothing.
- **Starting Claude Code (`G-R2-claude-session`, D32)** is denied: `claude`, by path, through npx, bunx, pnpm dlx or
  exec, a wrapper, a script, or tmux and the like. Only `--version` and `--help` on their own pass. Code that starts it
  from another language asks (`G-R2-opaque`).
- **So that F1 cannot come back:** `tests/guard/tools.test.ts` (the table has exactly the known tools, the ones that pass
  are listed a second time, unknown ones ask with any input, Monitor answers like Bash on a sample of every rule), and
  a policy test that the post-check's matcher takes every tool in the table.

**Limits that stay:** a copy of the claude program under another name, or its SDK called from a script, is not
recognised. A change after the last turn of a session has ended is seen at the next call, and in a new session it only
warns (D23).

**Installed and tested (2026-12-30).** Manuel ran guard-sync and added the credential files to `settings.json`
(`d7d9d9d`); `tests/policy/baseline.json` holds them too, so removing one fails. Part 14 of the runbook, as Manuel
reported it:

- **Passed:** steps 3, 4, 25, 45, 54 to 61 and 63.
- **Could not run:** step 62, because `TaskCreate` is not available in this version of Claude Code.
- **Monitor:** its `PostToolUse` has no `backgroundTaskId`. The guard does not need it (D31).

**The review was repeated the same day and gave MET. That no longer holds:** see the next part, and section 11. Its
residual risks are H22 to H26 (section 12). On renamed copies of `claude` it corrects the limit above: running one asks
(`G-R2-opaque`). The SDK called from a script file passes.

### What CI found after the verdict (2026-12-30)

**pnpm 12.30.1 installs what is missing before it runs a script or `pnpm exec`.** That is its default. So with a new
dependency in `package.json`, `pnpm lint` installed it, changed the lockfile and ran the project's own `postinstall`,
and the guard passed the call: it asks on `pnpm install`, and saw only a script. D27 protected the setting
`verifyDepsBeforeRun` against changes, on the belief that the default installs nothing.

**Why nobody saw it here.** A test did check that belief (`tests/guard/pnpm.test.ts`), and passed for the wrong reason:

- The test runs pnpm with an environment of its own, without `XDG_RUNTIME_DIR`. pnpm then put its locks where the agents'
  sandbox does not let it write, so its install failed. pnpm only warned about that and ran the script, which is what the
  test expected.
- A real agent call has that variable and a lock folder where it may write, so nothing there stops the install. (Shown
  with pnpm in throwaway projects, not in a live session.)
- The first CI run of this branch came with the PR, after the review. CI has no such sandbox, so the test failed.
- The report of the second review does not mention a script with a dependency missing, and this test was green.

**Fixed (D35):**

- **`verifyDepsBeforeRun: error`** in `pnpm-workspace.yaml`, which Manuel adds. pnpm then stops with
  `ERR_PNPM_VERIFY_DEPS_BEFORE_RUN` and `Run "pnpm install"`. Tried next to `false`: both work after a frozen install, in
  a worktree, with `CI=true`, with nested pnpm calls, and after files were touched or a script changed. `error` was
  chosen because a missing dependency is noticed. A new worktree needs its frozen install before any script.
- **A policy test requires that value**, and `approved-exceptions.json` has it.
- **The guard asks (`G-R5-install`) when pnpm would not use that file** and runs a script or a program:

  | What makes pnpm skip or replace the root's file (each tried on 12.30.1) | Guard |
  |---|---|
  | `--ignore-workspace` | Asks |
  | A package that `packages:` does not list, with `-C`, `--dir` or `cd` | Asks |
  | A folder outside the project, or one only known at run time | Asks |
  | A `pnpm-workspace.yaml` in a package, when pnpm starts there | Asks |
  | `--config.…`, `PNPM_CONFIG_…`, `npm_config_…` | Denied already. For `ignore-workspace` pnpm does not even read them |
  | `updateConfig` in a `.pnpmfile.cjs` or `.pnpmfile.mjs` | A write to one asked already, and the post-check compares them |
  | `.npmrc`, `package.json`, `pnpm-workspace.yml`, `~/.config/pnpm/config.yaml` | Nothing to do: they do not change this setting |

- **The tests:** the same assertion with this setting, a second case that shows the install without it, and the table
  above. A run of pnpm that the system blocks now fails the test, whatever it expects. With that, no other pnpm test
  turned out to pass for the wrong reason.
- **For every test from now on:** a test that expects something not to happen also needs a case where it does happen.

### The third review, and the live results after D35 (2026-12-31)

**Third review: criterion (c) MET.** Claude Opus 4.8 at effort xhigh reviewed tip `61486b4` on one question: can an
agent, or a program it runs in the sandbox, get a package installed that Manuel did not approve, without a question,
a denial or a trip? (The report is kept outside the repository.)

- **No command that the guard reads** does it, and the four targets of criterion (c) stay out of reach through any
  install path. The installed guard equals a fresh build.
- **A program can (F1, Medium).** It is H7, reached through H19: an agent writes a test file that runs `pnpm add` and
  runs its folder (`node --test tests/ops/`, or a package script that does). The guard does not read the files of a
  folder, so nothing asks; the install stays in the sandbox, and the post-check does not compare dependencies, the
  lockfile or `node_modules`, so nothing trips. The review found this by reading the code and did not run the install.
- **Manuel accepts F1 for phase 2 (D36).** It must close before any parallel or unattended run.

**Live results, as Manuel reported them,** with the synced guard and `verifyDepsBeforeRun: error`: steps 11, 17, 22,
34, 64 and 65 of [`smoke-test-2b.md`](../runbooks/smoke-test-2b.md) passed, and so did the new step 66: with an
unapproved package added by hand to `package.json`, `pnpm lint` failed with `ERR_PNPM_VERIFY_DEPS_BEFORE_RUN` and
installed nothing. No result was reported for steps 1, 2, 5, 6, 18, 30 and 31, which part 14b also lists.

### B3. `.env` created mid-session

- A live test in step 2b-2.8. If readable, ADR-0002's known limits and the README say to
  restart the session after creating a `.env`. If hidden, the limit is closed.
- **Closed on 2026-12-30: hidden.** `grep -r` got "Permission denied" on a `.env` created during the session, before
  and after a restart, and `cat` was denied. ADR-0002's known limits still call this untested.

## 5. Policy tests (PR 2b-2, `pnpm test:policy` in `verify`)

| Target | Checks |
|---|---|
| `.claude/settings.json` | `sandbox.enabled`, `failIfUnavailable` and `allowUnsandboxedCommands: false` exact; no `excludedCommands`, `allowUnixSockets` or `allowAllUnixSockets`; `denyWrite`, `denyRead` and `permissions.deny` are supersets of the baseline; `defaultMode` is not `bypassPermissions`; the bypass-disabling setting if step 1 confirms it (D11); PreToolUse, PostToolUse, PostToolUseFailure, Interrupt, Stop and SubagentStop entries with the exact commands, matchers, timeouts and `onFailure: "block"`; **no `PermissionRequest` hook** (D29: it could answer a prompt in Manuel's place, and the guard would record his approval); `worktree.baseRef: "head"`; `env` holds only allowed keys (`SKIP_DB_TESTS`; `GH_CONFIG_DIR` lives in `settings.local.json`, section 6) and never `HOME`, `PATH`, `XDG_*`, `CLAUDE_*` or `NODE_OPTIONS` |
| `.claude/agency/guard.json` | valid; `githubRepo` equals `GITHUB_REPOSITORY`; `protectedBranches` includes `main`; `protectedCommands` includes guard-sync and reset; `regenerablePaths` within the baseline |
| Installed guard | `node scripts/guard-sync.ts --check` matches a fresh build (agents may run `--check`, D7) |
| Workflows | no `pull_request_target`; `ci.yml` runs on `pull_request` into `main` and `integration/**` (R7); top-level `permissions: contents: read`; every `uses:` pinned to a 40-character SHA; `verify` runs `test:guard` and `test:policy`; `guard-mutation` keeps its paths and triggers. Parsed with `yaml`, pinned to an exact version, with its `docs/dependencies.md` entry (D6) |
| Dependencies | every package and Action listed in `docs/dependencies.md` |
| Supply chain | every N1 key and value in the workspace files listed in `approved-exceptions.json` |

**As built (2b-2.4, 2026-12-30).** Code in `tests/policy/`; each check also runs on altered copies that it
must reject. What differs from the table, all approved by Manuel on 2026-12-30:

- **The tests describe the final state**, so eight are red until step 2b-2.7, with no skip and no todo:
  `settings: PostToolUse entry`, `settings: PostToolUseFailure entry`, `settings: Interrupt entry`,
  `settings: Stop entry`, `settings: SubagentStop entry`, `settings: bypass mode is disabled`,
  `guard.json: guard-sync is protected except --check` and `installed guard equals a fresh build`. No PR
  while any is red.
- **Sandbox:** the network allowlist holds nothing outside the baseline (empty: the domains are in Manuel's
  user settings), and no other network option is set. PreToolUse and SessionStart are pinned exactly too.
- **`onFailure: "block"`** is only on PreToolUse, PostToolUse and PostToolUseFailure. The events that end a
  turn have none, because it has no effect there; they run `guard.sh turn-end` (step 2b-2.7).
- **`env`** is pinned exactly, and `GH_CONFIG_DIR` is in it: `/run/agency-gh`, since the App.
- **Installed guard:** the test imports the build and compare functions, builds in a temporary folder and
  never writes under `.claude/`. It does not run `guard-sync`.
- **What else can extend Claude Code** (new): no `.mcp.json`, plugin or marketplace outside the baseline, at
  any depth, and no agent, skill or command that declares hooks, MCP servers, a permission mode,
  `allowed-tools`, an inline command, or a field that nobody has looked at.
- **CODEOWNERS** is pinned: a later line there can take Manuel's review away.
- **`git push` options:** that test never skips. It fails only on an option that the table lacks.
- **Coverage map:** `tests/guard/requirements.json` names the policy tests, and a test checks that they exist.

- **Style (D14):** supersets for deny lists, exact values for booleans and hook entries.
  Stricter changes pass without touching the baseline (`tests/policy/baseline.json`).
- **How Manuel makes a legitimate change:** he edits `settings.json` or `guard.json`
  himself (agents are denied by the sandbox and the permission rules), updates
  `tests/policy/baseline.json` in the same PR, and says so under "Policy changes" in the PR
  body.
- **Why agents cannot (changed 2026-12-28):** an agent can edit `tests/policy/**`,
  `approved-exceptions.json` and `.github/workflows/**` on its branch, without an ask, like
  `core/hooks/**` and `tests/guard/**` (ADR-0002, amendment 2). None of it counts until
  Manuel merges the PR, and with the App in place (section 6 (2)) GitHub requires his
  approval for that. When a program writes there during a call, the post-check tells Claude
  which files changed and does not trip (D17).

## 6. GitHub credential (replaces the ADR-0003 bot-account idea)

### (1) Now, in PR 2b-2: a fine-grained PAT limited to this repository

- **Manuel creates it** in his own account: resource owner `Lolo-MindRise`, only the
  `agency` repository, with an expiry and a reminder to rotate.
- **Minimum permissions** (to confirm in step 1 by running each operation):
  - Metadata: read (always included);
  - Contents: read and write (push; per GitHub's permission tables, also the merge endpoint);
  - Pull requests: read and write (`gh pr create`, `gh pr edit`, and the guard's
    `gh pr view --json baseRefName`);
  - Commit statuses: read and Actions: read (watching CI: `gh run view`, `gh pr checks`;
    GitHub lists the Checks API as unavailable to fine-grained PATs, but `gh pr checks`
    works with the scoped token, checked on 2026-12-24);
  - **not** Workflows: a push that changes `.github/workflows/**` is then refused by GitHub,
    so workflow changes go through Manuel's own push;
  - **not** Administration, Secrets, Variables or anything at account level.
- **Used through `GH_CONFIG_DIR`:**
  - Manuel runs `GH_CONFIG_DIR=~/.config/gh-agency gh auth login --with-token` in his own
    terminal.
  - Agents get `GH_CONFIG_DIR` from the settings `env`. git already uses
    `gh auth git-credential` (Manuel's `~/.gitconfig`, checked), and gh reads
    `GH_CONFIG_DIR`, so `git push` uses the scoped token.
  - **Step 1 verifies:** `git push`, `gh pr create`, `gh pr checks` and `gh run view` with
    the scoped token (2026-12-24: `git push` and `gh pr checks` work; `git push -u`
    pushes but cannot record the upstream, because the sandbox protects `.git/config`); whether the settings `env` reaches hooks (the guard's own gh calls);
    and whether `env` accepts `~` or `$HOME`. If it needs an absolute path, it goes in
    `.claude/settings.local.json` instead of the committed file, and the policy test
    checks the committed side only (decision for Manuel then).
- **Settings:** `~/.config/gh/**` joins `sandbox.filesystem.denyRead` and gets a
  `Read(~/.config/gh/**)` rule; `Edit(~/.config/gh-agency/**)` joins the deny rules.
- **Guard:**
  - `G-R1-gh-token-path` also covers `.config/gh-agency`: done in PR 2b-1 (section 3);
  - `GH_CONFIG_DIR`, `GH_TOKEN`, `GITHUB_TOKEN`, `GH_HOST` and `GH_ENTERPRISE_TOKEN` in a
    command's environment ask (`G-R2-env`), in 2b-2;
  - `cli.ts status` reports whether `GH_CONFIG_DIR` points at `~/.config/gh-agency`, since
    `.claude/settings.local.json` is outside CI's reach.
- **Where `GH_CONFIG_DIR` lives (Manuel, 2026-12-24):** in `.claude/settings.local.json`,
  not the committed `settings.json`, so the public repo holds no machine path. The rest of
  the settings change (`denyRead` and the deny rules) goes in `settings.json`.
- **What this closes:** sandboxed code can no longer reach Manuel's other repositories, his
  gists or his account settings; GitHub enforces it server-side, not the guard's text checks.
- **What stays open:**
  - **Merges into `main` through the API.** `main` requires 0 approvals, and Contents write
    reaches the merge endpoint, so a sandboxed program can merge any green PR into `main`.
    Required reviews need a second identity, which is (2).
  - Pushing to or deleting any branch except `main`, closing or editing PRs, and creating
    tags or releases through the API (Contents write).
  - The token is readable inside the sandbox; anything that reads it can use it until it
    expires, but only on agency.
  - Manuel's `!` commands and terminal still use his broad token.

### (2) Before PR 2b-2: a GitHub App as the agents' identity, plus 1 required review

Moved forward on 2026-12-28; it was planned for before the first pilot. ADR-0002 does not take
effect without it.

- A private GitHub App owned by `Lolo-MindRise`, installed only on the repositories it
  works on, with the permissions in (1). Agents push and open PRs as the App, with
  short-lived installation tokens.
- **Installing it here is supported:** "Anyone can install GitHub Apps on their personal
  account", and an app created as "Only on this account" "can only be installed on the
  account that created it" (GitHub docs, installing GitHub Apps, checked 2026-12-24).
  Installation can be limited with "Only select repositories".
- **Required review on `main`, with all three settings:**
  - 1 approving review (`required_approving_review_count: 1`). The App cannot approve its
    own PRs.
  - **Dismiss stale approvals** (`dismiss_stale_reviews: true`): "dismiss stale pull request
    approvals when commits are pushed that affect the diff in the pull request".
  - **Require approval of the most recent push** (`require_last_push_approval: true`): "the
    most recent reviewable push must be approved by someone other than the person who
    pushed it".
  - **Why both:** without them, an agent could push new commits after Manuel's approval and
    merge them unreviewed.
  - **Availability, checked 2026-12-24:** protected branches "are available in public
    repositories with GitHub Free"; the docs restrict only `dismissal_restrictions` (who
    may dismiss reviews) to organization repositories, not these two settings. The live
    `main` protection already exposes both fields (`dismiss_stale_reviews: false`,
    `require_last_push_approval: false`, read with a GET). `scripts/check-branch-protection.ts`
    gains checks for both when ADR-0003 is applied.
- **Answered in ADR-0003 (2026-12-28), which wins where it differs from this section:** a systemd
  timer that runs as its own user mints the tokens; the App opens every PR, so Manuel never has to
  approve his own; and a fourth setting, a code owner's review, joins the three above, because the
  App can write reviews. For PR 2b-2: the policy tests also pin CODEOWNERS and the `GH_CONFIG_DIR`
  and `GIT_*` values, now in the committed `settings.json`, and `cli.ts status` checks
  `GH_CONFIG_DIR` against `/run/agency-gh`.
- **Open questions for ADR-0003, to verify against GitHub's docs first:**
  - how installation tokens are minted without the App's private key being readable in
    the sandbox (a hook runs outside the sandbox; a git credential helper does not);
  - how Manuel's own PRs get approved under 1 required review on a single-human repo
    (admin bypass with `enforce_admins` off, or another arrangement);
  - who may press merge after an approval. **Answered on 2026-12-28:** only Manuel, through the
    ruleset `main-only-manuel` (ADR-0003). No organization is needed.

## 7. Threats that remain open after 2b

1. **Merges into `main` through the API** with the scoped token, while `main` requires 0
   approvals (section 6). Closed by section 6 (2).
2. **Exfiltration to allowed hosts:** sandboxed code can send what it reads to GitHub or npm.
3. **Remote effects are invisible to the post-check:** pushes, API writes and network calls.
   It detects local changes only, after the fact, and restores nothing.
4. **Background processes and parallel calls:** a background process can act after its own
   check (changes to protected files or N2 keys then trip at the next call or when the turn
   ends, per A1 and D31); parallel calls blur attribution.
5. **The guard reads text only:** commands built at run time reach the sandbox.
6. **Outside scope:** Manuel's `!` commands, other settings sources (`--settings`, a session
   started inside a worktree), hooks, what an MCP server does once Manuel has approved the call, and
   bypass mode until D11 is verified. An agent cannot start such a session itself (D32).
7. **Files inside ignored folders.** (A `.env` created mid-session is hidden: B3, closed on 2026-12-30.)
8. **R6, and CI status before agent merges into `integration/**`:** phase 3. `gh pr merge`
   keeps asking until then.

## 8. ADR-0002: status and when it takes effect

- **Status:** "Accepted (2026-12-24)": PR 2a merged that day, as the ADR required.
- **In effect only once both are in place (changed 2026-12-28):** PR 2b-2 merged, and the
  GitHub App with a required review on `main` (section 6 (2)). The scoped token of
  section 6 (1) is not enough: it can still merge a green PR into `main`. The ADR's other
  conditions still apply (guard enabled and matching, sandbox running, no tripwire).
- PR 2b-1 changed only the status line; PR 2b-1b amends the ADR in place, with a dated note. Until it takes effect, every commit and push
  is asked first, including all of phase 2b (D15).

## 9. Decisions (Manuel, 2026-12-24)

| # | Decision |
|---|---|
| D1 | The post-check compares against a snapshot taken before each call |
| D2 | Deferred with A1b on 2026-12-28 (section 11). Was: untracked-file detection stays if the Bash median overhead is under 150 ms per hook; otherwise it becomes a warning at the next call |
| D3 | A crash of the post-check trips |
| D4 | The tripwire covers the whole project: all sessions, subagents and new sessions |
| D5 | §10.2.1's blanket `.claude/**` CI failure is replaced by baseline checks and the installed-guard check |
| D6 | `yaml` for the workflow policy tests, pinned to an exact version, with its `docs/dependencies.md` entry |
| D7 | Agents may run `guard-sync --check`, `cli.ts status` (extended on 2026-12-29) and `cli.ts install <id>` (2026-12-30). Not in effect until PR 2b-2 is installed (steps 2b-2.1 and 2b-2.7): until then the guard denies agents every guard-sync call, `--check` included |
| D8 | ADR-0002: "Accepted (2026-12-24)", in effect only once PR 2b-2 and the GitHub App with a required review are both in place (changed 2026-12-28; it was the repo-scoped credential) |
| D9 | A pnpm command pnpm does not know is treated as a script run |
| D10 | A bare `pnpm ci` passes |
| D11 | If step 1 confirms the setting that disables bypass mode, it goes into `settings.json`, with a policy test. **Confirmed on 2026-12-29:** `permissions.disableBypassPermissionsMode: "disable"` |
| D12 | The post-check matcher is every tool except Read, Grep and Glob. For Agent it only looks at the tripwire (D19) |
| D13 | `.env` created mid-session: live test, then documentation; no code |
| D14 | Policy style: supersets for deny lists, exact values for booleans and hook entries |
| D15 | Every commit and push in phase 2b is asked first |
| D16 to D21 | Approved on 2026-12-29, with changes to D16 and D18. The full text is in the table of section 4, "Changes to the design after the spike" |
| D22 | (2026-12-29) While a supply-chain warning is not acknowledged, every install asks, a bare frozen one included (narrows D10), and names the warning ids. D18 stays |
| D23 | (2026-12-29) Changes to `settings.json`, the guard or the hooks between two sessions warn, unless they match GitHub's main |
| D24 | (2026-12-29, **decided on 2026-12-30**) A call that the guard asked about, with no end event and a protected change, **trips**. In the main session `Interrupt` with `reason=permission_denied` marks it as refused, so it does not. In a subagent no event reports a refusal, so it trips too: Manuel accepts the rare false trip. Until then it only warned |
| D25 | (2026-12-29) Private repositories need a credential for the question which commit main is at. It must exist before the first pilot |
| D26 | (2026-12-29) The `Stop` and `SubagentStop` entries are part of the `settings.json` changes of 2b-2.7 |
| D27 | (2026-12-29, H2) `verifyDepsBeforeRun` is an N1 key: denied in edits, flags and variables, and a change to it trips |
| D28 | (2026-12-29, H4) Changes to `.git/config` between two sessions warn. The ordinary lines of a `[branch]` section do not count, as during a call |
| D29 | (2026-12-29, H1 and H3) A frozen install passes without asking only if the lockfile, the dependency fields, the install scripts, pnpm's patches and the pnpm settings of its checkout match GitHub's main or a state that Manuel approved. **Approved is option A (section 12), with four conditions:** (1) the prompt marks first any package with the same version and another integrity, source or URL, and never cuts the list silently; (2) approved is the exact content that the prompt described, and nothing is approved, with a warning, if a frozen install ends with other content; (3) the lifecycle scripts of the project's own manifests are compared, because Manuel may install outside the sandbox; (4) an approval is recorded only in the permission modes where a person answers, never in bypass, auto or dontAsk, and the policy tests fail on a `PermissionRequest` hook in the project settings. ADR-0002 is amended |
| D30 | (2026-12-30, F1) The guard decides by an explicit table of tools. Monitor is read like Bash and always counts as a background process. Tools that only read or organise work pass; remote agents and scheduling tools ask; a tool that is not in the table asks, whatever fields it has |
| D31 | (2026-12-30) When the session has started a background process, `Stop` and `SubagentStop` compare protected files and supply-chain settings, and a change trips |
| D32 | (2026-12-30) Starting Claude Code from an agent is denied, except `--version` and `--help` |
| D33 | (2026-12-30) **The proof against GitHub's main (`post/github.ts`) and the install approvals (D29) are frozen:** no new features. Their worth is reviewed after phase 3 |
| D34 | (2026-12-30) H7, H9, H10 and what remains of H16 must close before any parallel or unattended run (section 12) |
| D35 | (2026-12-30) `verifyDepsBeforeRun: error` in `pnpm-workspace.yaml`, required by a policy test: pnpm's default installs before every script. The guard asks when a pnpm command that runs a script or a program would not use that file. Before the first pilot, the guard must not depend on the setting (H29) |
| D36 | (2026-12-31) F1 of the third review (H7 reached through H19) is accepted for phase 2. H19 joins the list of D34: it must close before any parallel or unattended run |
| D37 | (2026-12-31) `WebFetch` needs its own limit before unattended runs (H30) |
| A1 | Between-call changes to protected hashes or N2 keys trip if the session started a background process; otherwise they warn |
| Credential | (1) now: a fine-grained PAT limited to agency, through `GH_CONFIG_DIR`; (2) before PR 2b-2 (changed 2026-12-28; it was before the first pilot): a GitHub App plus 1 required review |

## 10. Work order

Each step stops for Manuel's review.

**PR 2b-1** (`feat/phase-2b-1`):

| Step | Content | Manuel present? |
|---|---|---|
| 2b-1.1 | B6 median, B2 `node --test`, B5 runtime files (done, 746715a) | No |
| 2b-1.2 | Token path for `~/.config/gh-agency`; B7 combined short options | No |
| 2b-1.3 | **Manuel:** guard-sync, creates the scoped token (section 6 (1)), applies the settings | **Yes** |
| 2b-1.4 | B8: an unknown option on a wrapper asks | No |
| 2b-1.5 | B4 pnpm 12 audit and the help-comparison test | No |
| 2b-1.6 | B9: the missing write options; the `tracked` fixture key | No |
| 2b-1.7 | guard-sync by Manuel, PR 2b-1 with the ADR-0002 status line, handoff | For guard-sync |

**PR 2b-1b** (`feat/phase-2b-1b`):

| Step | Content | Manuel present? |
|---|---|---|
| 2b-1b.1 | The gaps of section 3b, failing cases first; ADR-0002, plan and roadmap | No |
| 2b-1b.2 | guard-sync by Manuel, PR 2b-1b | For guard-sync |

**The GitHub App** (section 6 (2)), before PR 2b-2: ADR-0003 first, with its open questions
answered; then Manuel creates and installs the App and turns on the required review. The steps are
in `docs/runbooks/github-app.md`: PR A brings the code, PR B switches it on and carries the live tests.

**PR 2b-2** (`feat/phase-2b-2`):

| Step | Content | Manuel present? |
|---|---|---|
| 2b-2.0 | (done 2026-12-29, results in section 4; the token checks were done with the App instead, tests T0 to T10) **Spike, no production code:** in a throwaway clone with `claude -p` and `VAULT_SUMMARIZER=1`: `tool_use_id` in PostToolUse, which event a non-zero Bash exit fires, background-job timing, `onFailure` on PostToolUse, `continue: false`, hooks on `!`, bypass mode and the setting that disables it, settings `env` in hooks and `~` in `env`; the scoped PAT with `git push`, `gh pr create`, `gh pr checks`, `gh run view`; snapshot cost with 0, 1 and 3 worktrees | **Yes** |
| 2b-2.1 | (closed 2026-12-29) A3 `cli.ts`, A2 tripwire check in PreToolUse; D7: agents may run `guard-sync --check` and `cli.ts status` | No |
| 2b-2.2 | (closed 2026-12-29; further ideas go to section 12) A1 post mode: snapshots, protected and guarded sets, N2, background rule, trip, `Interrupt`; the asks on git plumbing (D18); B1 | No |
| 2b-2.3 | (deferred: A1b and its cost gate, section 11) | — |
| 2b-2.4 | (built 2026-12-30, "As built" in section 5) Policy tests (they also fail on a `PermissionRequest` hook in the project settings, D29), `approved-exceptions.json`, `yaml`, `test:policy` in `verify`, coverage map; the `git push` table test (`options.test.ts`) runs with any git version. Also `.mcp.json`, protected like the settings (H15) | No |
| 2b-2.5 | (built 2026-12-30) `G-R2-env` asks on `GH_*` token variables. That was there already, except for a command that **removes** `GH_CONFIG_DIR`, after which gh uses Manuel's own login: `unset`, `env -u`, `env -i`, `export -n`, `exec -c`, a builtin that gives it another value, and `sudo`, `doas` and login shells. Behind it, the sandbox denies reading `~/.config/gh`. `cli.ts status` checks `GH_CONFIG_DIR` in both settings files and in the session | No |
| 2b-2.6 | (moved to 2b-1.3: the credential is set up during PR 2b-1) | — |
| 2b-2.7 | (done 2026-12-30 by Manuel, `d82bcf5`) **Enable:** the exact `settings.json` and `guard.json` changes shown (PostToolUse, PostToolUseFailure, Interrupt, Stop and SubagentStop entries, D11; `exceptFirstArg` for D7). **guard-sync comes first:** the guard installed today denies every call if `guard.json` has a key it does not know. Then Manuel applies the changes and restarts | **Yes** |
| 2b-2.8 | (passed 2026-12-30, results in section 4. So did the short list at the end of the runbook, repeated after the guard-sync of its fixes) Live smoke test (plan 0002 §5 list, minus what 2a showed; the two lists in section 4), B3, the token checks. **Also required (Manuel, 2026-12-29):** (1) a real `pnpm install` behind the check of D29: add a new package, then the frozen install that asks once, then one that passes; (2) whether pnpm applies `minimumReleaseAge` to a lockfile changed by hand. **The first check of all is the lookahead matcher (below).** **Manuel decides D24 with its results.** **The steps, one by one: [`smoke-test-2b.md`](../runbooks/smoke-test-2b.md)** | **Yes** |
| 2b-2.8b | (done 2026-12-30) The fixes of the second review: D30 to D32, section 4. Then, by Manuel: guard-sync, the credential files in `settings.json`, and part 14 of the runbook (results in section 4). The repeated review gave MET, and CI then found an unapproved install | For the last three |
| 2b-2.8c | D35, section 4 "What CI found after the verdict". Then, by Manuel: guard-sync and the setting in `pnpm-workspace.yaml`. Then the review again, for unapproved installs | For guard-sync and the setting |
| 2b-2.9 | PR 2b-2, the phase 2 handoff | No; Manuel merges |

### Step 2b-2.7: what Manuel applies

The policy tests already describe this state, so eight of them are red until it is applied.

1. Commit everything, and **close every Claude Code session of this project**. With the new guard and no
   post hooks, a call never reports its end, and the next change to the settings would trip.
2. In a terminal: `nvm use`, then `node scripts/guard-sync.ts`. This comes before the edits, because the guard installed
   today denies every call when `guard.json` has a key that it does not know (`exceptFirstArg`).
3. In `.claude/settings.json`, add to `permissions`:

   ```json
   "disableBypassPermissionsMode": "disable"
   ```

   and to `hooks`, after `PreToolUse`:

   ```json
   "PostToolUse": [
     {
       "matcher": "^(?!(?:Read|Grep|Glob)$)",
       "hooks": [
         {
           "type": "command",
           "command": "sh \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/agency-guard/guard.sh post",
           "timeout": 20,
           "onFailure": "block"
         }
       ]
     }
   ],
   "PostToolUseFailure": [
     {
       "matcher": "^(?!(?:Read|Grep|Glob)$)",
       "hooks": [
         {
           "type": "command",
           "command": "sh \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/agency-guard/guard.sh post",
           "timeout": 20,
           "onFailure": "block"
         }
       ]
     }
   ],
   "Interrupt": [
     {
       "hooks": [
         {
           "type": "command",
           "command": "sh \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/agency-guard/guard.sh turn-end",
           "timeout": 20
         }
       ]
     }
   ],
   "Stop": [
     {
       "hooks": [
         {
           "type": "command",
           "command": "sh \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/agency-guard/guard.sh turn-end",
           "timeout": 20
         }
       ]
     }
   ],
   "SubagentStop": [
     {
       "hooks": [
         {
           "type": "command",
           "command": "sh \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/agency-guard/guard.sh turn-end",
           "timeout": 20
         }
       ]
     }
   ]
   ```

4. In `.claude/agency/guard.json`, the first protected command becomes:

   ```json
   { "kind": "node-script", "path": "scripts/guard-sync.ts", "exceptFirstArg": "--check" }
   ```

5. `pnpm test:policy`: all green. Then start Claude Code and begin the smoke test (2b-2.8).

**`turn-end` (Manuel, 2026-12-30):** `Interrupt`, `Stop` and `SubagentStop` run the post-check through a
mode of their own. When the guard itself fails there, the wrapper sets the tripwire and exits 1. Exit 2
would send Claude back to work, and `onFailure` has no effect on those events.

**First check of the smoke test:** the matcher `^(?!(?:Read|Grep|Glob)$)` works in Claude Code, whose
documentation does not mention lookaheads. With one Bash call, one Edit and one Read,
`node core/hooks/guard/cli.ts status` must show no open call after the Bash call and after the Edit (the
post-check ran), and `/hooks` must list the entry. If a call stays open, the post-check did not run: stop
and roll back.

### Rollback of step 2b-2.7

For when every call is denied, or the smoke test fails. It returns the guard, `settings.json` and
`guard.json` to what `main` had before phase 2b-2 (`bb9ef0c`). The three go together: main's guard denies
every call if `guard.json` has a key that it does not know. Manuel runs it in his own terminal, **with
every Claude Code session of the project closed**. It uses no part of the installed guard and no network.

```bash
cd ~/own/agency
node core/hooks/guard/cli.ts reset
rm -r .claude/hooks/agency-guard
git restore --source=bb9ef0c --staged --worktree -- .claude/hooks/agency-guard .claude/settings.json .claude/agency/guard.json
git diff --stat bb9ef0c -- .claude/hooks/agency-guard .claude/settings.json .claude/agency/guard.json
node core/hooks/guard/cli.ts status
```

- `reset` prints what tripped: keep that text. `git diff` must print nothing, and `status` must say
  `Tripwire: not set`.
- If `reset` fails, this moves the guard's whole state away and clears the tripwire with it. Nothing is
  deleted, and the repeat locks and approved installs start from zero:

  ```bash
  mv ~/.local/state/agency-guard ~/.local/state/agency-guard.before-rollback
  ```

- The rollback leaves `settings.local.json` alone. If `git diff` is clean and calls are still denied, look
  there. The eight policy tests are red again afterwards.
- **Tested on 2026-12-30** in a clone in the scratchpad with its own home folder, with these commands
  read from this file: after a trip, with a guard that crashes, with a `guard.json` that is not valid,
  with the changes committed, and with a `cli.ts` that does not run.

## 11. How phase 2 closes (Manuel, 2026-12-28)

**Phase 2 is closed by Manuel's merge of PR #11 (PR 2b-2).** All four criteria hold as of 2026-12-31.

Phase 2 closes when PR 2b-2 is merged and all of these hold:

| # | Criterion |
|---|---|
| a | The GitHub App works, and a merge into `main` without Manuel's approval is tested and fails |
| b | The post-check and the tripwire pass the live smoke test (step 2b-2.8), D24 is decided, and both install tests of that step are done: a real install behind the check of D29, and `minimumReleaseAge` with a lockfile changed by hand |
| c | A second independent review finds no way to reach `main`, the tokens, the supply-chain settings or the agents' permissions. If it finds one, it is fixed and the review is repeated |
| d | Lesser findings go to a list, each with its severity |

- **Criterion (c), 2026-12-30: not met yet.** The second review found F1 (High). It is fixed (section 4, "After the
  second independent review"), but the fix is not installed, and the criterion asks for the review to be repeated.
- **Criterion (c), 2026-12-30: not met until the repeat review.** The repeat of that day (tip `d7d9d9d`) gave MET, with
  Medium and Low residual risks only (H22 to H26; the report is kept outside the repository). The first CI run of the PR
  then found an unapproved install that nobody had seen (section 4, "What CI found after the verdict"). It is fixed
  there (D35). The review is repeated for unapproved installs before the PR is merged.
- **Criterion (c), 2026-12-31: met.** The third review (Claude Opus 4.8, xhigh; tip `61486b4`) gave MET for phase 2.
  Manuel accepts its F1 (H7 reached through H19, D36); section 4, "The third review".
- **A1b (untracked-file detection) is deferred.** It is decided again before any unattended
  night run, at the close of phase 4.
- **Settled on 2026-12-29 (D17):** the conflict between the post-check and normal edits to
  `.github/workflows/**` and `tests/policy/**` (section 5). A change there warns and never trips.

## 12. Hardening list (criterion d)

Found while building 2b-2.1 and 2b-2.2; H1 to H4 were tried against the guard and passed in silence.
Decided by Manuel on 2026-12-29: H1 to H4 are built (H1 and H3 together at install time, D29; H2 and H4,
D27 and D28). H5 to H8 stay here, and the second review judges them. H9 to H14 were found while building
D29; none of them is built. H15 to H17 were found while building the policy tests; Manuel had H15 and
H16 built. H18 was found while building H16. H19, H20 and H21 come from the smoke test and are not built. H19 is
not built now: the second review judges it (Manuel, 2026-12-30).

**Must close before any parallel or unattended run (Manuel, 2026-12-30, D34):**

- **H7:** a program that a script starts can run an install itself.
- **H9:** the check of an install compares the text of the lifecycle scripts, not the files they start. It must also
  close before a project gains such a script.
- **H10:** the lockfile can be swapped while a frozen install reads it.
- **What remains of H16:** the sandbox does not stop a program from writing a `.claude` folder or an `.mcp.json` below
  the root. The post-check notices only afterwards, and between two calls or sessions it may only warn.
- **H28** (added 2026-12-30): the sandbox must hide Manuel's whole home folder and allow only what is needed.
- **H19** (added 2026-12-31, D36): running a folder of tests reads none of them, so a test file there can start an
  install (F1, with H7).
- **H30** (added 2026-12-31, D37): `WebFetch` needs its own limit. Before unattended runs.

**The second review on the others:** H19 is Low to Medium and opens nothing new, because test files are sandboxed code
in any case. It asks for none of the rest before phase 2 closes.

| # | Gap | Severity |
|---|---|---|
| H1 | The post-check does not compare `pnpm-lock.yaml` or the dependencies in `package.json`. A program can change both, and a frozen install then takes the new package without an ask or a warning. Whether pnpm then still applies the release-age setting to the lockfile was not tested; **it does** (pnpm 12.30.1, `tests/smoke/release-age.ts`, 2026-12-30): a frozen install refuses a version that is too new, also with pnpm's own default of 1 day | High. **Built (D29)** |
| H2 | `verifyDepsBeforeRun` is not among the settings compared. A program can set it to `install`, and `pnpm test` then installs without an ask, also while a supply-chain warning is open | Medium. **Built (D27)** |
| H3 | Supply-chain settings that changed between two sessions are not reported, so installs do not ask either | Medium. **Built (D29):** still not reported, but the next install asks and names them |
| H4 | `.git/config` that changed between two sessions is not reported (`core.hooksPath`, `url.insteadOf`, a credential helper) | Medium. **Built (D28)** |
| H5 | In a worktree, protected files that match its own `HEAD` warn instead of tripping, and a program can build that commit. No session loads them today | Low |
| H6 | Off Linux the guard cannot tell whether a Claude Code process is gone, so it counts as gone and its open call is judged only once. Since 2026-12-30 `reset` there also closes calls that still run | Low: agents run on Linux |
| H7 | A program that a script starts can run an install itself, and the guard sees only the script (a known limit of any check on commands). So D22 does not reach it | Medium |
| H8 | A git older than 2.32 ignores the variable that switches the home folder's settings off for the question to GitHub | Low: 2.53 is installed |
| H9 | The check of an install compares the text of the lifecycle scripts, not the files they start. With `"postinstall": "node scripts/setup.mjs"` on main, a program can change `scripts/setup.mjs`, and the frozen install passes and runs it. In Manuel's own terminal that is outside the sandbox. This repository has no such script today | Medium: decide before a project has one |
| H10 | A parallel agent or a background process can swap the lockfile while a frozen install reads it, and put it back before the install ends. The check afterwards sees nothing | Medium |
| H11 | A frozen install in the background is not checked when it ends, because no event says when that is. It approves nothing either | Low |
| H12 | pnpm's settings outside the project (`~/.npmrc`, `~/.config/pnpm`) are not compared | Low: agents cannot write there |
| H13 | Nothing in the hook input says who answered a prompt. The policy test covers a `PermissionRequest` hook in the project settings, not one in Manuel's user settings, an installed mod, or a program that hosts Claude Code | Low: agents cannot write there |
| H14 | An approval of an install cannot be withdrawn with a command: Manuel has to delete its line in `installs.log` | Low |
| H15 | `.mcp.json`, which starts programs in every session, was denied to the edit tools only. A shell write passed, and so did a change during a call, between calls and between sessions (confirmed in a scratch clone, 2026-12-30). The sandbox does put a placeholder there for Bash | Medium. **Built (2026-12-30):** a shell write asks, a change during a call trips in every checkout, and a change between calls or sessions warns |
| H16 | `.claude` folders below the root (`sandbox/.claude/skills`), which Claude Code also reads, and a `.mcp.json` there. For the folders, the guard passes edit tools and shell writes; the post-check looks at neither. The `Edit(**/.claude/...)` rules stop the edit tools, but the sandbox paths in `settings.json` are only those of the root. The policy tests reject such files once they are in git | Medium. **Built (2026-12-30), below** |
| H17 | In the main checkout the post-check compares `settings*.json`, `hooks` and `agency` of the root `.claude`, not its `agents`, `skills`, `commands` or `workflows`. The guard asks on a shell write there, and the sandbox and the `Edit` rules deny it | Low. **Phase 3 must decide who may edit skills and agents:** the roles are skills, so either agents may change them on a branch and Manuel's review is the check, or only Manuel may and they are compared like the settings |
| H18 | A worktree's own `.claude/skills` lies below the root too (`.claude/worktrees/<name>/.claude`). Claude Code loads skills from a folder once Claude works on files there, so item 3 of "As built" in section 4 ("no session loads those files") may not hold for skills. During a call a change there trips, but one that matches the worktree's `HEAD` only warns, and a program can build that commit. Between two sessions it is not reported. Read in the documentation, not tried | Low: decide with H17 |
| H19 | `node --test <file>` asks when the text of that file names a token folder or starts programs. `node --test <folder>`, a pattern, a bare `node --test` and a package script that uses them pass, although they run the same code. **More below** | Medium |
| H20 | `Interrupt` does not name the refused call. If Manuel approves a call that the guard asked about, and in the same message refuses one that has no snapshot (Read, Agent, a question to him), the approved one counts as refused. A protected change it made then warns at the next call instead of tripping | Low: it needs both answers in one message |
| H21 | After `reset`, a change made in the same session is reported as a change between two sessions. The message is wrong about when it happened | Low |
| H22 | (Repeat review, R1) A child Claude Code without the guard's hooks can be started: the SDK imported by a script file passes, and a renamed copy of the program asks (`G-R2-opaque`). It stays in the sandbox and under the rules of `main`, and the parent session's post-check sees what it writes | Medium |
| H23 | (Repeat review, R2) A change by a background or other process after a session's last turn: the next session warns for a protected file, and says nothing of a supply-chain setting until the next install asks | Medium to Low |
| H24 | (Repeat review, R3) A `.claude` folder or `.mcp.json` planted below the root is loaded when the next session starts, before the first warning of the guard. Part of what remains of H16 | Medium |
| H25 | (Repeat review, R4) `ReadMcpResourceTool` passes without a question. That is safe only while no configured MCP server gives access to local files or credentials. Judge it again before adding one | Low: none does today |
| H26 | (Repeat review, R5) The background mark is per session, so a background process of one session is not compared at the end of a turn of another session that runs at the same time. Matters for parallel runs | Low: one interactive session today |
| H27 | A change to `settings.local.json` that only adds sandbox denies (`sandbox.filesystem.denyRead` or `denyWrite`) trips as if it allowed more. Read in the code (`post/compare.ts`) | Low |
| H28 | The sandbox hides paths of the home folder one by one, so a folder created there later can be read by default. Deny the whole home folder and allow only what is needed. That needs `allowRead`, which the policy tests reject today, so the change is Manuel's, with the baseline. **Before any parallel or unattended run** | Medium |
| H29 | The guard does not check that `verifyDepsBeforeRun` is set. This repository has it, and a policy test here requires it; another project has neither, and there `pnpm test` can install without an ask. **Before the first pilot,** the guard must treat pnpm scripts and `pnpm exec` as installs when the setting is missing or has another value than `error` or `false` | High in a project without the setting; none here |
| H30 | `WebFetch` runs outside the sandbox, so the sandbox's network allowlist does not reach it: unlike `curl`, it can reach any site that Manuel accepts, and the guard passes it (D30). It needs its own limit. **Before any unattended run** (D37) | Medium (proposed by the agent) |

**H19: why naming a test file asks and its folder does not (2026-12-30).** The guard reads the text of a program
only when the command names exactly one file (`testTargets` in `shell/analyze.ts`). For a folder or a pattern it checks
only that it lies in the repository and that the same command does not write there. It does not look up which files
Node would run, so it reads none of them. The question is about the text, not about a greater risk: **the folder form
is the gap, not a safer way to run the tests.** An agent can put a test file that would ask into a folder and run the
folder without a question.

- **What still holds:** the sandbox, the post-check, and the required review on `main`. The text check is also easy to
  get around in a named file (ADR-0002, known limits), so this gap makes something easier that was already possible.
- **Not adopted (Manuel, 2026-12-30):** running folders instead of named files to avoid the questions.
- **Not built now (Manuel, 2026-12-30):** the second review judges it.
- **Two ways to close it:** (1) read every file that the folder or pattern would run, and ask
  as for a named one; in this repository `pnpm test:guard` would then ask every time. (2) The same, but a test file
  equal to the one on GitHub's main passes, named or not. That removes most of the questions too.

**H16 as built (2026-12-30).** Code: `agentfiles.ts`, `rules/context.ts`, `post/snapshot.ts`.

- **Which folders:** every `.claude` folder and `.mcp.json` at any depth, in every checkout. They are compared
  **whole**, `skills` and `agents` included, unlike the root one (H17): nothing in `settings.json` protects them
  on Linux, and Claude Code loads skills from there once Claude reads or edits a file in that folder.
- **What happens:** edit tools are denied, a shell write asks, a change during a call trips, one between calls
  or sessions warns. A recursive command on a folder that contains one (`rm -r sandbox`) asks too.
- **No change to `settings.json`, and none to the policy baseline.** The `Edit(**/.claude/...)` rules already stop
  the edit tools at any depth. In the sandbox's `denyWrite`, only a trailing `/**` works as a wildcard on Linux
  (documentation, read on 2026-12-30), so `**/.claude/**` there would look like protection and do nothing. A
  program can therefore still write such a file, and the post-check is what notices.
- **Not compared:** what lies inside `node_modules` or the other `regenerablePaths` of `guard.json`, and behind
  a link to a folder. `.claude/.cc-writes`, which Claude Code itself creates in the folders it works in, does
  not count.
- **Cost:** the search takes 1 ms here, 7 ms with 500 folders and 39 ms with 3,000 (median), before and after each
  call, for each checkout.

**What counts as approved: decided on 2026-12-29, option A, with the conditions in D29.** Manuel's first
condition was that "the guard asked and it ran" proves his approval and that nothing else can slip in.
Neither held:

1. **No event says who answered.** The hooks reference has no such field. A `PermissionRequest` hook, an
   installed mod, or a program that hosts Claude Code can answer in his place. No such hook is set in the
   project's or his user settings, and agents cannot write there. The spike showed that an ask still needs
   an answer in bypass mode with `-p`; an interactive bypass session was not tested.
2. **The state after an install can hold more than he approved.** The prompt shows a command, not the
   lockfile that comes out. What a program changed earlier goes along. So does what changes while the
   install runs: by a parallel agent, by a background process, or by the project's own `postinstall`,
   which `pnpm install` runs (from pnpm's documentation, not tried here) and which a program can write
   into `package.json` without a trip.

| Option | What is recorded as approved | Next frozen install after an approved `pnpm add` | What remains |
|---|---|---|---|
| **A (chosen)** | The state **before** an install that asked, whose differences the prompt named, once that install ran. If it changed while the prompt waited, nothing is recorded | Asks once and names the new packages; from then on it passes | Point 1 |
| B | The state **after** an approved install, if the state before matched main or was approved, and no other call or background process was open | Passes | Points 1 and 2 (`postinstall`), and Manuel has not seen what the lockfile gained |
| C | What Manuel approves with `cli.ts approve` in his own terminal | Asks until he runs it | Nothing, but he types a command each time |

With any option: an approval is for that exact content, so it also counts in another checkout of the
project; the comparison takes every pnpm setting that is not on the safe list, because `lockfileDir` and
`gitBranchLockfile` can make pnpm read another lockfile; and only the tip of main counts, so a branch that
is behind main asks once when main's lockfile has moved.
