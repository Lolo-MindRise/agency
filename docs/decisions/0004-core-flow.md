# ADR 0004: The core flow, one task at a time

- Status: Proposed (2026-12-31). Accepted when Manuel merges the PR that brings it.
- Date: 2026-12-31
- Decider: Manuel Cardoso
- Plan: `docs/plans/0004-phase-3.md` (facts, slices, and decisions D38 to D55)
- Changes ADR-0001 for part 3a of phase 3 only: section 2 (models) and section 3 (workflow). The rest stands.

## Context

ADR-0001 describes the roles and the workflow, and leaves models and efforts to be measured in phase 3. ADR-0002 lets
agents work on their own branches. Three things were still open: how a task moves from a request to a PR, who may change
the roles themselves, and what happens when a model's safeguards stop an agent. By default, Claude Code then changes the
model by itself.

Parallel agents must wait: plan 0004, section 10, lists what has to close first.

## Decision

1. **One task at a time, with Manuel present.** One branch and one PR into `main` per task, in the main checkout. No
   worktrees or integration branches until parallel work starts.
2. **One writer per task, and an isolated reviewer that changes nothing.** The orchestrator is the main session. It
   writes the brief and the record, runs the gates itself, and never writes the task's code. At most 3 rounds (R6), each
   with new agents. No reviewer reads a writer's handover: they go into the record only after the last review.
3. **Two writers.** `implementer` for normal tasks, `implementer-light`, on a smaller model, for docs and low-risk ones.
   The brief proposes the writer.
4. **Manuel decides four things:** the brief with its writer, questions of direction, what is open after round 3, and
   the merge.
5. **Model and effort are fixed in each role's file,** with the full model id. A policy test pins them.

   | Role | Model | Effort |
   | --- | --- | --- |
   | Orchestrator | `claude-opus-5-6` | high |
   | Implementer | `claude-opus-5-6` | high |
   | Implementer-light | `claude-sonnet-5-6` | medium |
   | Reviewer | `claude-opus-5-6` | high |
   | Security reviewer (from 3a-2) | `claude-opus-4-8` | xhigh |

6. **The model never changes silently.** `switchModelsOnFlag` is `false`. When safeguards stop an agent, the orchestrator
   records it and stops; Manuel chooses. A stopped security review waits for him, and there is no PR without it.
7. **Agents write the roles in `core/`; only Manuel installs them** in `.claude/agents` and `.claude/skills`, where Claude
   Code loads them. It is the pattern of the guard. A policy test fails while the two differ.
8. **What must survive a restart is in the task record,** `docs/tasks/NNNN-<topic>.md`, committed and pushed at every
   step. While a task is open, its record counts as the handoff. An agent that was cut off is never continued.
9. **Each task is measured:** prompts to Manuel, time, cost and rework. An event log that Manuel loads with `--settings`
   writes names only, never a text, a path or a command.
10. **High risk** means that a task changes the guard, settings, hooks, roles, credentials, CI, installs, login or
    personal data, or produces code that Manuel runs outside the sandbox. Such a task needs a security review.

## Consequences

- **Positive:** Manuel is asked at known moments. A task can go on after a shutdown, or on another computer. No role can
  change its own limits.
- **Negative:** new agents in every round read the code again. A change to a role needs Manuel's hands, and its PR is red
  until he has installed it.
- **Until 3a-2, high-risk tasks do not use this flow,** because there is no security reviewer yet. **The machine doctor is
  the one named exception in 3a-1:** it goes through the normal flow, and before Manuel runs it, it gets a separate
  security review in its own session (Opus 4.8, xhigh), with its result in the record.

## Known limits

- The post-check does not compare `.claude/agents` and `.claude/skills` in the main checkout yet (H17). The sandbox, the
  `Edit` rules and the guard stop agents from writing there.
- The rules for the orchestrator are instructions, not locks: it could pass another model, or start a fourth round. The
  record and the event log show it. The guard asks about the model from 3a-2 on. R6 keeps its open test until then.
- The reviewer has Bash, so it can write in the repository. The orchestrator checks that nothing changed.
- Until the last review, the handovers exist only in Claude Code's transcripts on that computer. A reviewer is never given
  their path, but nothing locks them. On another computer they are lost.
- How a subagent ends when safeguards stop it was read in the documentation, not seen.

## Alternatives considered

- **Continuing the same writer with `SendMessage`:** cheaper per round, but the guard asks each time, and a restart loses
  it. Looked at again with the first numbers.
- **Worktrees from the start:** they protect nothing with one writer, and they bring open gaps (H5, H18).
- **Agents that edit `.claude/` on a branch:** rejected. Claude Code reads agent files again within seconds, so the change
  would act before anybody reviews it.
- **Letting Claude Code change the model:** rejected by Manuel. He must know which model judged his code.
