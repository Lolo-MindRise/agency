# Handoff: phase 2b-2, the fixes of the second independent review (2026-12-30)

Branch `feat/phase-2b-2`, local commits only: **not pushed, no PR**. It follows
[`2026-12-30-phase-2b-2-short-list.md`](2026-12-30-phase-2b-2-short-list.md). `.claude/` is untouched, so **nothing
below is active until Manuel runs guard-sync**.

The review found criterion (c) **not met** because of F1: the guard read shell commands only from the tool named Bash, and
Monitor runs them too.

## What changed

Failing cases first. Details and the full table: plan 0003, section 4, "After the second independent review".

- **A table of tools decides (D30):** `core/hooks/guard/tools.ts`. Monitor is read like Bash and always counts as a
  background process. A tool that is not in the table asks, whatever fields it has. New rule: `G-R2-tool`.
- **Background processes (D31):** when the session has started one, `Stop` and `SubagentStop` compare protected files
  and supply-chain settings, and a change trips (`G-PC-background`).
- **Starting Claude Code from an agent is denied (D32),** except `--version` and `--help`: `G-R2-claude-session`.
- **So that F1 cannot come back:** `tests/guard/tools.test.ts`, and a policy test that the post-check's matcher takes every
  tool in the table.
- **Recorded:** H7, H9, H10 and what remains of H16 must close before parallel or unattended runs (D34); the proof
  against GitHub's main and the install approvals are frozen (D33); a dated note in ADR-0002; what phase 3 must settle,
  in the roadmap (a model's safeguards, no silent change of model).

## For Manuel to check

1. **Every MCP tool asks,** reading ones too, because none is in the table. MCP writes to GitHub that were denied still are.
2. **These ask as well:** SendMessage, Workflow, ExitWorktree, the tools that publish or send files, and those that
   suggest plugins, skills or connectors. CronDelete and CronList pass.
3. **A Monitor call that Manuel refuses** still marks the session as having a background process. A protected change that
   he makes later in that session then trips instead of warning.
4. **tmux, screen and the like** are denied when they name claude.

## Proposed for `.claude/settings.json` (Manuel applies it)

`~/.claude/.credentials.json` is hidden already, from Bash and from the Read tool. These usual places are not. In
`sandbox.filesystem.denyRead`:

```json
"~/.claude.json",
"~/.git-credentials",
"~/.config/git/credentials",
"~/.kube/**",
"~/.pgpass",
"~/.pypirc",
"~/.cargo/credentials.toml",
"~/.vault-token",
"~/.okta/**",
"~/.terraform.d/credentials.tfrc.json",
"~/.terraformrc"
```

And in `permissions.deny`, the same paths as `Read(...)`, for example `"Read(~/.claude.json)"`. Claude Code's own list
hides the last four from Bash, but not from the Read tool. The session's report has a few more paths that belong only to
Manuel's machine. The policy tests accept a longer list than their baseline.

## Verified

- Lint and typecheck: clean.
- Guard suite: 2,545 of 2,546, no failures; the other one is the known todo (R6). Medians: 81 ms before a call, 77 ms
  after (limit 150).
- App tests: 40 pass, 6 skipped (they need a database). Ops tests: 72 of 72.
- Mutation, both modes: 54 rules, 2,308 cases, no survivors, and the two modes agree. The full mode ran as three
  parts, by rule names.
- **Policy: 66 of 67.** `installed guard equals a fresh build` fails until guard-sync, because `core/hooks` changed.

## Not verified

- **How Monitor looks in a real hook call.** The documentation does not give the `tool_name`, the fields or whether a
  `PostToolUse` comes. If the name is another one, the guard asks: safe, but step 54 of the runbook fails.
- The proposed settings were not tried. Only names were listed; no credential file was opened.

## Limits that stay

- A copy of the claude program under another name, or its SDK called from a script, is not recognised.
- A change after the last turn of a session has ended is seen at the next call, and in a new session it only warns.

## Next step

1. Manuel closes every session, runs guard-sync, applies the settings, and commits both. Then `pnpm test:policy` must give
   67 of 67.
2. The smoke steps in part 14 of [`smoke-test-2b.md`](../runbooks/smoke-test-2b.md).
3. Criterion (c) asks for the review to be repeated. Then PR 2b-2 (step 2b-2.9), with the phase 2 handoff. Manuel pushes,
   because the branch changes `ci.yml`.
