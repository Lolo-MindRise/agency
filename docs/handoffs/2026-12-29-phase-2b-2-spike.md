# 2026-12-29: ADR-0003 accepted, spike 2b-2.0 done

Branch: `docs/phase-2b-2-spike`, from `main` at `bb9ef0c`, renamed to `feat/phase-2b-2` once these
documents were committed. Plan: `docs/plans/0003-phase-2b.md`, section 4. Previous handoff:
`2026-12-28-github-app-on.md`.

## State

- **ADR-0003 is Accepted**, with T4 (waking from sleep) as an open item. A failure there only delays
  pushes and opens nothing.
- **Cold boot:** on 2026-12-29 at 08:22 the minter produced a token by itself (seen by Manuel).
- **The old scoped token is retired:** Manuel deleted it and `~/.config/gh-agency`.
- **Spike 2b-2.0 is done.** The answers to a to g, how certain each one is, and what follows for the
  design are in plan 0003, section 4.
- **D16 to D21 are approved** (plan 0003, section 4), with two changes by Manuel:
  - **D16:** another agent's post-check may simply still be running. Only one past its own timeout
    counts as hung.
  - **D18:** a supply-chain change that matches `origin/main` passes; one that only matches `HEAD` warns
    Manuel; anything else trips. The guard must ask on git plumbing.
- ADR-0002 is still not in effect: it waits for PR 2b-2.

## What the spike changes most

- A hook's answer does not reliably stop Claude: not after a failed command, not the parent of a
  subagent, and never past the next prompt. **The tripwire has to do it.**
- Esc fires no post event, and a command that times out goes on in the background. Both would leave a
  call unchecked in the design as approved (D16).
- Denies hold in bypass mode, and the project settings can disable that mode (D11 confirmed).
- `!` commands fire no hooks.
- The post-check costs about 38 to 43 ms with 0 to 3 worktrees; the budget is 150 ms.

## How it was run

- Manuel ran a throwaway script in his own terminal: 20 `claude -p` sessions and one typed by hand, in
  copies of a fresh clone in `/tmp`. The script is not in the repository.
- Manuel saw both `!` commands print their text, the one the hook denies included, and Esc interrupt the
  third command. The agent read everything else from the results and the raw hook records.
- **The raw results are in `/tmp/agency-spike-2b2-9SEcn1`, which is in memory:** a restart of WSL deletes
  them.

## Not verified

- Background subagents, an "ask" in an interactive bypass session, switching to bypass mode inside a
  session, and snapshot reads from disk. The plan lists what the live smoke test (2b-2.8) has to cover.
- T4: a sleep of more than 70 minutes (runbook, part 6).

## Next step

Steps 2b-2.1 and 2b-2.2 on `feat/phase-2b-2`, corpus and failing tests first: the tripwire, `cli.ts` and
the post-check. The policy tests (2b-2.4) come after Manuel's review.

A1b stays deferred (plan 0003, section 11).
