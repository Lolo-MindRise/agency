# Handoff: phase 2b-2, the repeated smoke steps (2026-12-30)

Branch `feat/phase-2b-2`, local commits only: **not pushed, no PR**. It follows
[`2026-12-30-phase-2b-2-smoke-and-d24.md`](2026-12-30-phase-2b-2-smoke-and-d24.md). Docs only.

## What changed

- **The short list of the smoke test passed** with the guard from `773f665`: plan 0003, section 4, and the runbook.
  The installed guard was committed in `2a247b4`.
- **TaskStop sends no end event** for the call of the subagent that it stops. The call stays open, and the next
  protected change trips (`G-PC-unfinished`). **For phase 3:** an orchestrator that stops subagents will leave such
  calls.
- **H19 is not built now** (Manuel): the second review judges it.
- **H21 (Low)** is new in plan 0003, section 12: after `reset`, a change in the same session is reported as one
  between two sessions.
- **ADR-0002** has a dated note: B3 is closed.

## Verified

- The smoke results are Manuel's report. This session ran no tests and changed no code.

## Next step

PR 2b-2 (step 2b-2.9), with the phase 2 handoff. Manuel pushes, because the branch changes `ci.yml`.
