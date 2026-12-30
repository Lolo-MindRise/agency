# ADR 0002: Agent autonomy on their own branches

- Status: Accepted (2026-12-24), amended 2026-12-28 and 2026-12-29, with a note of 2026-12-30. **Not in effect yet:** it takes effect only once PR 2b-2 is merged **and** the GitHub App with a required review on `main` is in place (plan 0003 §6 (2)), while the conditions below hold.
- Date: 2026-12-21
- Decider: Manuel Cardoso
- Plan: `docs/plans/0002-phase-2.md` (revision 3)
- Replaces, once in effect: the CLAUDE.md rule "Ask before committing or pushing until the
  guard (phase 2) is in place". ADR-0001 is unchanged.

**Amended on 2026-12-28 (Manuel), after an independent review of PR #3:**

1. **When it takes effect.** It used to wait for PR 2b-2 and the repo-scoped token. That
   token can still merge a green PR into `main` through the API, because `main` requires no
   approval. So it now also waits for the GitHub App with a required review, which moves
   before PR 2b-2.
2. **Edits to `core/hooks/**`, `tests/guard/**` and `.github/workflows/**` do not ask.** The
   list below said they did, but the guard never had those asks, and they are not needed.
   Such an edit changes nothing until Manuel acts: the guard that runs is the installed
   copy, which only his `guard-sync` updates, and the workflows and tests that protect
   `main` are the ones he merges. The review of those files happens in the PR.

**Amended on 2026-12-29 (Manuel): when a frozen install passes without asking** (plan 0003, D22
and D29). It used to pass always. A bare frozen install (`pnpm install --frozen-lockfile`,
`pnpm ci`, `pnpm fetch` or `pnpm prune`) now passes only when all of these hold:

1. No supply-chain warning is waiting for Manuel's acknowledgement.
2. What it installs from matches GitHub's `main`, or a state that Manuel approved: the lockfile;
   the dependency fields and the install scripts (`preinstall`, `install`, `postinstall`,
   `prepare` and similar) of every manifest; pnpm's patches and pnpmfile; and every pnpm setting
   that is not on the guard's safe list.
3. Nothing else in the same call can change those files.

Anything else asks, and the prompt names what differs from `main`. If GitHub cannot be reached
and no approved state matches, it asks.

**What counts as approved** is exactly the content that a prompt described before an install,
once that install has run. It counts in every checkout of the project. Four limits:

- What the install itself changes is not approved. So the first frozen install after a new
  package asks once, and names the package.
- A frozen install changes none of these files. If they are different when it ends, nothing is
  approved and Manuel gets a warning.
- An approval is recorded only in the permission modes where a person answers the prompt
  (`default`, `acceptEdits` and `plan`), before and after the install. Never in
  `bypassPermissions`, `auto` or `dontAsk`, nor in a mode that the guard does not know.
- No approval is recorded when the prompt could not show every package that needs a look, when
  the guard could not read a file, or when the install failed or went to the background.

No hook event says who answered a prompt. A `PermissionRequest` hook could answer in Manuel's
place, so the policy tests fail if the project's settings have one.

**Note, 2026-12-30 (Manuel), after the second independent review:**

- **What the guard's shell analyser is for.** It gives early, clear answers: it stops a mistake before it runs and says
  why. It is not the security boundary, because text can always be written so that it does not see what will run. **The
  security boundary is the sandbox plus GitHub's rules** (the ruleset on `main`, with a required review that the App
  cannot replace; ADR-0003).
- **Frozen: the proof against GitHub's main and the install approvals** (the amendment of 2026-12-29). They get no new
  features. Their worth is reviewed after phase 3.
- **The guard now decides by a table of tools** (plan 0003, D30 to D32). Monitor is read like Bash. Remote agents,
  scheduling tools, every MCP tool and any tool that the table does not have ask. Starting Claude Code from an agent is
  denied.

## Context

ADR-0001 left open what agents may do without asking. The workflow it describes
(implementers in worktrees, the orchestrator merging into `integration/*`, one PR to
`main`) cannot run unattended if every commit and push needs Manuel.

Phase 2 puts five layers in front of the agents:

1. **The Bash sandbox (OS level):** where Bash commands may write, which home paths they may read, and which hosts they may reach.
2. **Permission rules:** the same paths for Claude Code's own file tools, which the sandbox does not cover.
3. **The guard (PreToolUse hook):** what commands mean. Who merges, pushes to `main`, installs packages, runs protected commands, creates worktrees, deletes untracked files.
4. **The post-check (PostToolUse hook, PR 2b):** detects after the fact what got through and stops the session.
5. **Branch protection on `main`:** a PR and the `verify` check are required, admins included; force pushes and deletion are not allowed.

Agents still use Manuel's GitHub account (ADR-0001), so GitHub cannot tell an agent's
merge from Manuel's. The guard is the control on merges until ADR-0003.

## Decision

### When this ADR is in effect

Only while all of these hold:

- PR 2a and PR 2b-2 are merged into `main` by Manuel.
- Agents push and open PRs as the GitHub App, and `main` requires one approving review (plan 0003 §6 (2), ADR-0003).
- The guard is enabled in `.claude/settings.json`, and the installed copy matches `core/hooks`.
- `/status` shows the sandbox running. `sandbox.failIfUnavailable` makes Claude Code refuse to start otherwise.
- No guard tripwire is set (PR 2b).

If any of them fails, the earlier rule applies again: ask before every commit and push.

### Agents may, without asking

- Create branches from the current branch: `feat|fix|chore|docs|test/<topic>` and `integration/<plan>`.
- Commit on any branch except `main`.
- Push to any branch except `main` and the other branches listed as protected in the guard config. No force.
- Open PRs into `main` or `integration/**`.
- Merge locally while on an `integration/**` branch, and push it.
- Run `gh pr merge` only when all of these hold:
  - the PR's base resolves to `integration/**`;
  - the merge is a command on its own, never chained;
  - it does not use `--auto`.
- Create worktrees with Claude Code's native isolation. `worktree.baseRef` is `"head"`, so worktrees branch from the current branch (R8).
- Run sandboxed Bash commands without a prompt (`sandbox.autoAllowBashIfSandboxed`).

### The guard asks; Manuel approves in the prompt

- Installing, removing or updating packages, and `pnpm dlx`/`npx`. The exception is a bare frozen install that meets the conditions of the 2026-12-29 amendment.
- Force pushes and deleting remote branches.
- Deleting or overwriting untracked or ignored files in the repo or its worktrees. The exceptions are files the agent created in this session, and regenerable paths.
- `git add -A`, `git add .` and `git add --all`. Agents stage named paths.
- Shell commands that touch a `.claude/` path inside a worktree. The Write, Edit, MultiEdit and NotebookEdit tools are denied there, and on Claude Code's other protected paths: see Known limits.
- Any command the guard cannot analyse.

Edits to `core/hooks/**`, `tests/guard/**` and `.github/workflows/**` do not ask: they take
effect only after Manuel's `guard-sync` and merge, so their review happens in the PR
(amended 2026-12-28).

### Always Manuel (denied to agents; Manuel does it himself)

- Anything that lands on `main`: pushes, merges, commits on `main`.
- Branch protection, rulesets, repository settings, secrets, variables, releases and tags.
- Approving PRs.
- Supply-chain exceptions: release-age exclusions, build-script approvals, registry or integrity overrides.
- `.claude/` settings, hooks, agents, skills and commands; the installed guard and its config.
- Protected commands, listed in the guard config: the guard sync and reset, and the migration rehearsal once it exists.
- Real data and secrets.
- Never merging a PR whose `guard-mutation` check is red. That workflow is path-filtered
  (it runs only when `core/hooks/**` or `tests/guard/**` change), and a path-filtered
  workflow cannot be a required check: on PRs it skips, it would never report and would
  block the merge. So branch protection does not enforce it; Manuel checks it before
  merging.

### Sandbox contract

- **Every agent Bash command runs sandboxed.** Agents never ask to run a command unsandboxed, and the settings make it impossible anyway:
  - `allowUnsandboxedCommands: false`;
  - a deny rule on `Bash(dangerouslyDisableSandbox:true)`;
  - no `excludedCommands`;
  - `failIfUnavailable: true`.
- **Unix sockets stay closed: `allowAllUnixSockets` and `allowUnixSockets` are never set.** On Linux and WSL2, allowing any Unix socket means allowing all of them, which opens the Docker socket and WSL interop.
- **The network allowlist lives in Manuel's user settings**, with `strictAllowlist`, because a repository's allowlist is ignored under it. It allows `registry.npmjs.org`, `github.com` and `api.github.com`; anything else is refused without a prompt.
- **Database integration tests run in CI (`verify`), where they are mandatory.** Inside the sandbox, agents run with `SKIP_DB_TESTS=1`, set in the repo settings, until phase 5 provides a Postgres that runs inside the sandbox.
- **Never start a new Claude Code session inside a worktree.** It would load that worktree's own `.claude/settings.json`, not the main checkout's.

### Blocks and unattended runs

- A guard deny or ask states the rule, the requirement and what to do instead.
- A block is never routed around (R2). When the sandbox, a permission rule or the guard blocks an action, the agent does not retry it with another tool, path or command, for example a Write or Edit after a shell write failed in the sandbox. It stops and asks Manuel.
- In an unattended run, an "ask" counts as a block. The agent records it under "Decisions for Manuel" in its PR or handoff and moves on.

## Consequences

- **Positive:** implementers and the orchestrator can work overnight on their own branches. Every action that reaches `main` or changes the agents' own limits still needs Manuel.
- **Negative:** more prompts in interactive sessions, from commands the guard cannot analyse and from staging everything at once. Local integration tests need Manuel, by running them unsandboxed with `!` or in his own terminal.
- **Negative:** this ADR depends on settings that sit partly outside the repo, in Manuel's user settings (the network allowlist and pnpm lock folders). A new machine needs them before the guard is "in place".

## Known limits

The full list is in plan 0002, sections 7 and 10. The largest:

- **The same GitHub account.** A program launched by an agent can use the token to merge a green PR into `main` through the API. The guard only sees command text. ADR-0003 closes this: a bot account opens every agent PR, and `main` requires one approving review.
- **What a launched program does is invisible to the guard.** The post-check only detects it after the fact.
- **The guard's script and inline-code check only searches the text.** It reads shell
  scripts, `node -e` / `python3 -c` code, script files and Makefiles, and asks when it finds
  a process-spawning call next to a protected command. A script that assembles the command
  at run time (string concatenation, decoding, reading it from a file or the network) gets
  through. The sandbox, which limits what it can write and reach, and branch protection on
  `main` are the backstop.
- **The GitHub token is readable inside the sandbox, and it is broad, until ADR-0003.**
  Pushing needs it. gh stores it in plain text in `~/.config/gh/hosts.yml` (there is no
  keyring on WSL). Its scopes are `repo`, over every repository Manuel can see (many
  of them unrelated to this project), and `gist` (gh's minimum, which cannot be removed). The guard
  asks on gh outside this repository, on `gh gist`, on any `gh api` call other than a
  GET on this repository, on HTTP clients other than gh that reach GitHub, and on any
  command that mentions `.config/gh` or `hosts.yml`. Those checks are text-only:
  obfuscation (building the path or URL at run time, encoding it, reading it from a
  file) gets through, and a launched program can read the token. ADR-0003 (a bot account
  with a fine-grained token limited to agency) closes this, and the roadmap puts it
  before PR 2b-2 (amended 2026-12-28).
- **The sandbox is the boundary for code execution on the filesystem, not for GitHub.**
  The guard lets test runners and package scripts in the repo run without asking, because
  their code runs sandboxed: `node --test` on repo paths, vitest, `pnpm -r` into the
  workspace's packages. But sandboxed code can reach github.com and read the gh token, so
  a modified test or script could call the GitHub API against other repositories without
  the guard seeing it. This already applied to vitest and the sandbox app tests; letting
  `node --test` through widens it. Edits to `"scripts"` in any `package.json` ask
  (`G-R2-script-edit`), but test files themselves are ordinary code. ADR-0003 (a bot
  account whose token reaches only agency) closes this, before PR 2b-2 (amended 2026-12-28).
- **A `.env` file created during a session may be readable at the OS level.** The sandbox's `**/.env` read-deny hides `.env` files that exist when the session starts: in the step 8 smoke test (2026-12-21) a recursive `grep` under `sandbox/` got "Permission denied" on `sandbox/.env`, and the `Read(**/.env)` rule also blocked `cat` and the Read tool with no prompt. A `.env` created later is untested and probably not covered, since the sandbox likely resolves its globs when the session starts.
  - **Note, 2026-12-30 (Manuel):** tested and closed (B3 in plan 0003). The sandbox hides a `.env` file created in the middle of a session, both in that session and after a restart (live smoke test, step 2b-2.8). The limit above no longer applies.
- **A guard ask on an edit tool loses its reason on Claude Code's protected paths.** Claude Code shows its own prompt for writes to `.claude/`, `.git/`, `.vscode/`, shell rc files and the other paths its permission-modes page lists. In the step 8 smoke test (2026-12-21, auto mode) that prompt took the place of the guard's ask: no `[settings]` label, no guard reason, and an option to allow every `.claude/` edit for the session. So the guard denies edit-tool writes to those paths (`G-R3-protected-edit`), and Manuel makes such changes himself. Shell commands keep the guard's ask, which reaches Manuel with its reason.

## Alternatives considered

- **Keep asking before every commit and push:** safe, but no unattended runs, which ADR-0001's workflow needs.
- **Let agents merge into `main` after a green CI:** rejected; direction and releases stay with Manuel.
- **A bot account now:** deferred to ADR-0003, to write after phase 2, so phase 2 keeps one moving part less.
- **Unix-socket access for the local database:** rejected. On Linux it cannot be limited to one socket.
