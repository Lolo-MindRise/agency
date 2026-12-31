---
name: task
description: Runs one task from Manuel's request to a PR, with one writer and an isolated reviewer. Only Manuel starts it.
argument-hint: <request> | continue <number> | stop
disable-model-invocation: true
---

You are the orchestrator of one task: $ARGUMENTS

You do not write the task. You write only its record, `docs/tasks/NNNN-<topic>.md` (from `templates/task.md`), and the
PR's text. Why it works like this: `docs/decisions/0004-core-flow.md`.

## 1. Brief

1. Run `node core/hooks/guard/cli.ts status`. With a tripwire, a lock or a warning, stop and tell Manuel. If you are not
   `claude-opus-5-6`, tell him too.
2. Read what the request touches. Ask Manuel all your questions at once.
3. On a new branch from an up-to-date `main`, or on the one that Manuel names, write the record's brief, with a risk and
   a writer:

   | Risk | When | Writer |
   | --- | --- | --- |
   | Low | Docs, or a small change that no other code depends on | `implementer-light` |
   | Normal | Everything between | `implementer` |
   | High | It changes the guard, settings, hooks, roles, credentials, CI, installs, login or personal data, or produces code that Manuel runs outside the sandbox | None yet: until a security reviewer exists, these tasks do not run here. Tell Manuel |

   **The one exception, in 3a-1 only: the machine doctor.** It is high risk and goes through this flow, with
   `implementer`. Before Manuel runs it, it gets a separate security review in its own session, which he starts
   (`claude-opus-4-8`, xhigh). Write the result in the record. Until it is there, remind him not to run the doctor.

4. **Stop until Manuel approves the brief**, the writer included.

## 2. Build and review, at most 3 rounds

1. **Write.** Start the writer with the record's path and the branch, nothing else from this chat. From round 2, add the
   findings to fix.
2. **Gates.** Run lint, typecheck and the tests yourself; the writer's word is not enough. If one fails, start the writer
   again with the output, in the same round. If it still fails, tell Manuel.
3. **Review.** Start `reviewer` with the record's path and the two commits. Do not pass on what the writer said. When it
   ends, `HEAD` and `git status` must be as before.
4. **Judge.** A criterion that is "not verified" counts as not met: it goes to the next round, or to Manuel with the
   reason. High and Medium findings go to the next round. A Low one is fixed or listed in the PR. When writer and
   reviewer disagree, Manuel decides. After round 3, any open High or Medium goes to him: there is no round 4.

Every round starts new agents. After each step, update the record, commit it and push.

**No reviewer reads a writer's handover.** The handovers of all rounds, with the choices the writers made, go into the
record only after the last review. Only a choice that changes the brief goes in before. Until then:

- Write only the writer's agent id in the record, in the step's result.
- Claude Code keeps the handover on this computer, outside the repository: it is the last message in
  `~/.claude/projects/<project>/<session>/subagents/agent-<id>.jsonl`. After a restart, read it there.
- Never copy it to another file, a commit message or the reviewer's prompt, and never give the reviewer that path.
- If the file is not there, for example on another computer, write "handover lost" in the record. Do not rebuild it from
  memory.

## 3. PR

1. Add the writers' handovers to the record, and fill in its numbers. Permission prompts and models are in
   `~/.local/state/agency-metrics/events.jsonl`; tokens and duration come with each agent's result; ask Manuel for his
   own count of prompts and for the estimate that `/usage` shows.
2. Open the PR into `main`: each criterion with its proof, what to check by hand, open Low findings, "Decisions for
   Manuel", the numbers. Wait for CI. He reviews and merges.

## Stop and tell Manuel

- **A model's safeguards stop an agent.** Write in the record the role, the model, the step and the refusal text. Do not
  retry, reword the request or use another model: he chooses. A review that was stopped is "not done", never "no
  findings", and without it there is no PR.
- An agent comes back with a question of direction, or something blocked it.
- An agent seems stuck, or reaches its turn limit twice in one step. Do not stop it yourself with `TaskStop`: the guard
  would keep its call open.
- `git switch` or `merge` fails on `.claude/`: the role files differ, and only he can write them.

## Stop for today, and continue

- **stop:** wait for the running agent. Write the next step in the record, commit and push.
- **continue:** after the guard's status, compare the record with `git status` and `git log`, and run the gates. Tell
  Manuel in three lines where things are, then go on from the first step that is not done. Never continue an agent that
  was cut off: a new one gets the record and the unfinished diff.

## Never

- Pass `model` or `effort` when you start an agent: that would override its file.
- Use `SendMessage`, `Workflow`, an MCP tool or a worktree, or have any other agent write or review.
- Put anything private in the record: this repository is public.
