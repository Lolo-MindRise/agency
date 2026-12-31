# Handoff: phase 2 closes with PR #11 (2026-12-31)

It follows [`2026-12-30-phase-2-close.md`](2026-12-30-phase-2-close.md). **Phase 2 is closed by Manuel's merge of PR #11**
(`feat/phase-2b-2` into `main`). ADR-0002 takes effect with that merge.

## Where phase 2 stands

| Criterion (plan 0003, section 11) | State |
|---|---|
| a. The GitHub App works, and an unapproved merge into `main` fails | Tested on 2026-12-28 (`2026-12-28-github-app-on.md`, T5 and T6b) |
| b. Post-check and tripwire pass the live smoke test, D24 decided, both install tests done | Passed on 2026-12-30. After the last guard change, part 14b: see "Verified" |
| c. A second independent review finds no way to the four targets | **Met** (third review, Claude Opus 4.8, xhigh, tip `61486b4`). F1 accepted for phase 2 (D36) |
| d. Lesser findings listed with severity | Plan 0003, section 12, H1 to H30 |

## What changed in this session

Docs only: plan 0003 (the third review, the live results, D36, D37, H30), the roadmap, step 66 of the smoke runbook,
this handoff and the PR body. No code, tests or settings.

## Verified

- **By Manuel, live** (as he reported them), with the synced guard and `verifyDepsBeforeRun: error`: steps 11, 17, 22,
  34, 64, 65 and 66 passed.
- **CI on `61486b4`**, the last commit with code: `verify` and `guard-mutation` green.
- **By the third review:** `pnpm test:guard` 2,579 of 2,580 (the other is the known todo, R6), `pnpm test:policy`
  69 of 69.

## Not verified

- No result was reported for steps 1, 2, 5, 6, 18, 30 and 31 of part 14b, nor for the cleanup after it (50, 51, 53).
- F1 was found by reading the code; the install through a test folder was not run.
- H27 was read in the code, not tried.

## Must close before any parallel or unattended run

This is the whole list. The details are in plan 0003, section 12.

| Item | What closes it |
|---|---|
| H7 | A program that a script starts can run an install itself (F1, with H19) |
| H9 | The check of an install compares the text of the lifecycle scripts, not the files they start. Also before a project gains such a script |
| H10 | The lockfile can be swapped while a frozen install reads it |
| H16, what remains (with H24) | A program can write a `.claude` folder or an `.mcp.json` below the root, and it can load before the first warning |
| H19 | Running a folder of tests reads none of the files in it |
| H28 | Hide the whole home folder from the sandbox and allow only what is needed |
| H30 | A limit of its own for `WebFetch`, which runs outside the sandbox (before unattended runs) |
| A1b, D21, the `docker` group | To decide again before unattended night runs: untracked-file detection, hiding the App's token from the sandbox, and Manuel's `docker` group (ADR-0003, known limits) |

Not on the list, but to look at for parallel runs: H26 (the background mark is per session). The roadmap also says that
no pilot runs unattended overnight before phase 4 closes.

**Before the first pilot** (a different list): H29, a credential for private repositories (D25), and adding the pilot's
repository to the App.

## What phase 3 starts with

1. After the merge, by Manuel: ask Claude to run `node core/hooks/guard/cli.ts status` and `cli.ts install <id>`;
   neither should ask (end of part 14b).
2. A branch from the merged `main`, and **the phase 3 plan**, before any code. Exit test: a small plan end to end, with
   Manuel present.
3. The plan settles (roadmap, "Phase 3: to settle in its plan"):
   - what the orchestrator does when a model's safeguards stop an agent: it never switches model silently;
   - that an orchestrator which stops subagents leaves calls without an end event, and the next protected change trips;
   - whether it needs `SendMessage`, `Workflow` or an MCP tool, which all ask, and an ask is a block when unattended;
   - who may edit skills and agents (H17, H18);
   - R6, and the CI status before agents merge into `integration/**` (plan 0003, section 7).

## Open for Manuel

- Severities that the agent proposed: H28 (Medium), H29 (High without the setting) and H30 (Medium).
- ADR-0003: T4 (the clock after a sleep) has no recorded result.
