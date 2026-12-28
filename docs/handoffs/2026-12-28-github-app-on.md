# 2026-12-28: GitHub App set up and switched on (PR B)

Branch: `chore/github-app-on`. Decision: ADR-0003 (still Proposed). Steps:
`docs/runbooks/github-app.md`. Previous handoff: `2026-12-28-github-app-pr-a.md`.

## State

- PR A (#5) is merged.
- The App `lolo-agency-agent` exists (bot id `374715080`), this machine's minter works, and the
  agents' settings point at it (commit `fa8ad36`).
- **`main` still requires no approval** as far as this session knows: part 7 of the runbook is next.
  ADR-0002 is still not in effect.

## Results

| What | Result | Seen by |
| --- | --- | --- |
| Runbook parts 1 to 5 | Done; the minter works | Manuel (reported) |
| PR A (#5) | Merged 2026-12-28 13:20 UTC | Agent |
| T0: `gh api installation/repositories` from a sandboxed command | `Lolo-MindRise/agency` only | Agent |

So a sandboxed command can read `/run/agency-gh`, the first item left open by the previous handoff.

## Not verified

- T1 to T3 (this PR): results to be added.
- T4 (clock after a sleep) and T5 to T11 (protection on).

## Next step

1. T1 to T3 on PR B.
2. Manuel: part 7 (protection), then T5 to T9 (part 8), T10, and part 9.
