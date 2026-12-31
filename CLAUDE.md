# agency

Reusable autonomous development system: agents, skills, guard, quality gates and
templates that install into any project. This repository is the single source of
truth; projects receive a pinned copy through the installer.

## Read first, every session

1. The latest file in `docs/handoffs/`, and the record of an open task in `docs/tasks/`, if there is one.
2. `docs/decisions/0001-foundation.md` (architecture and stack) and `docs/decisions/0004-core-flow.md`
   (how a task goes from a request to a PR).
3. `docs/roadmap.md` (current phase and its exit test).

## Rules

- **Only Manuel merges into `main`.** Work on a branch and open a PR. Never push to
  `main`, never run `gh pr merge` against `main`, never change branch protection.
- **Commits, pushes, PRs and merges follow ADR-0002** (`docs/decisions/0002-agent-autonomy.md`),
  but only while it is in effect: guard enabled, sandbox running, no tripwire. Until then,
  or whenever one of those fails, ask before every commit and push.
- **Bash runs sandboxed.** Never ask to run a command outside the sandbox and never try
  to; if the sandbox blocks something, stop and report it. Never start a new Claude Code
  session inside a worktree.
- **Never work around a block.** When the sandbox, a permission rule or the guard blocks
  an action, do not retry it with another tool, path or command (for example the Edit or
  Write tool after a shell write failed in the sandbox). Stop and ask Manuel.
- **Edit files with the Edit and Write tools.** Every change to source, tests or docs in this
  repository goes through them, never through a script or a shell command (`sed`, `python`, a
  redirect), however small.
- **Stage named paths.** Use `git add <paths>`, not `git add -A`, `.` or `--all`.
- **No dependency without justification.** Every new package or tool gets an entry in
  `docs/dependencies.md` (what, why, alternatives, licence) in the same PR. Installing
  or removing packages always asks.
- **Announce deviations before implementing.** If the plan, an ADR or this file does not
  fit the task, stop and say so; do not work around it.
- **Never touch real data or secrets.** This repo is public. Seeded faults use clearly
  fake values that cannot match a real provider's secret format.
- **Never edit `.claude/settings*.json` or hooks** unless the task explicitly says so and
  Manuel approved it.
- **Roles live in `core/agents/` and `core/skills/`.** Agents change them there, on a branch of their
  own. Only Manuel copies them to `.claude/agents/` and `.claude/skills/`, where they take effect.
- **Never change model silently.** When a model's safeguards stop an agent, say which one and where,
  and wait for Manuel. A review that was stopped is not done, never "no findings".
- **Close every session with a handoff** in `docs/handoffs/YYYY-MM-DD-<topic>.md`:
  what changed, what was verified and how, what is pending, next step. While a task is open, its
  record in `docs/tasks/`, committed and pushed, is the handoff.

## Conventions

- English for code, commits, docs and comments. Catalan for UI strings only in Andorran
  B2B products (not in this repo).
- Run commands in their plain, literal form, one per call (`pnpm lint`, then
  `pnpm typecheck`): no shell functions, loops, variables or `$(...)` in what runs. The
  guard cannot read those, so it asks or denies.
- Test output that goes to a file goes to a literal path in the scratchpad, written out in
  full, not to `$TMPDIR`.
- Commits: Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `test:`).
- Branches: `feat/<topic>`, `fix/<topic>`, `chore/<topic>`, `docs/<topic>`.
- TypeScript in strict mode. No `any` without a comment explaining why.
- Decisions go in `docs/decisions/NNNN-<title>.md`; never rewrite an accepted ADR, add a
  new one that supersedes it.
- `gh` on this machine is old: GitHub rejects the classic Projects field it requests by
  default. Use `gh pr view` with `--json <fields>`, and do not use `gh pr edit` until gh
  is updated (Manuel updates it; agents do not).
- Push with the branch named explicitly and without `-u`
  (`git push origin feat/<topic>`): the sandbox protects `.git/config`, so git cannot
  record the upstream. Manuel sets the upstream from his own terminal.
