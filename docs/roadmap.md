# Roadmap

No dates: the real pace is measured in phase 1. Each phase starts with its ADR (when it
makes a decision) and ends with a handoff. Once phase 3 closes, phases 5 to 7 may
overlap. No pilot runs unattended overnight before phase 4 closes.

**Phase 1 is done. Phase 2 is closed by the merge of PR #11** (all four criteria of plan 0003, section 11, hold as of
2026-12-31). **Now: phase 3, part 3a** ([plan 0004](plans/0004-phase-3.md), [ADR-0004](decisions/0004-core-flow.md)).

| Phase | Deliverables | Exit test | Claude Code effort |
| --- | --- | --- | --- |
| 1. Foundations | Repo, CLAUDE.md, ADR-0001, dependency policy, base CI, sandbox app, seeded-fault catalogue format | CI green on a PR; catalogue validated by a test | Medium |
| 2. Guard | Guard rewritten; inherited requirements as tests; branch protection; the agents' GitHub App with a required review on `main` (ADR-0003) | Plan 0003, section 11: the App blocks an unapproved merge into `main`; post-check and tripwire pass the live smoke test; a second independent review finds no way to `main`, the tokens, supply-chain settings or agent permissions; lesser findings listed with severity | High |
| 3. Core flow | Orchestrator, planner, product critic, implementer, reviewer, templates | A small plan end to end, with Manuel present | High |
| 4. Security | Five security skills, threat-model template, security gates | Detects every seeded security fault | Max |
| 5. Code and tests | Architecture, testing and data-migration skills; type and test gates; a Postgres that runs inside the Bash sandbox, so agents can run integration tests (plan 0002 §10) | Every acceptance criterion has a test | High |
| 6. Design | Design-system, visual-craft, accessibility and i18n skills; axe and visual regression | Zero serious accessibility issues; visual review approved | High |
| 7. Performance and SEO | Web and server performance, technical SEO and landing skills; Lighthouse CI | Sandbox landing passes Lighthouse CI | High |
| 8. Product and delivery | Product critic skill, deploy and observability, profiles, installer, adoption mode | Rejects the seeded weak idea; installs into an empty repo | High |

## Phase 3 (settled in plan 0004, 2026-12-31)

- **3a: one task at a time, with Manuel present.** Three slices: 3a-1, the roles, the machine doctor and the installation
  guide; 3a-2, H28 first, then the security reviewer and the guard changes; 3a-3, planner, product critic and the small
  plan of the exit test. **Phase 4 may start once 3a closes.**
- **3b: parallel agents.** It starts only when every item of plan 0004, section 10, is closed: H7, H9, H10, what remains
  of H16 (with H24), H19, H28, H30, the decisions on A1b, D21 and the `docker` group, and H5, H18, H26 and the CI check
  before an agent merges into `integration/**`. It gets its own plan first.
- **The model never changes silently** when safeguards stop an agent: Manuel chooses, and a security review waits for him.
- **After phase 3:** review whether the proof against GitHub's main and the install approvals are worth keeping. Until
  then they get no new features (plan 0003, D33).

## Pilots

**ADR-0003 comes next, before PR 2b-2 (Manuel, 2026-12-28).** A GitHub App, installed only on
the repositories it works on, pushes and opens every agent PR, and `main` requires one
approving review. ADR-0002 takes effect only once that and PR 2b-2 are both in place. Order
of what is left in phase 2: PR 2b-1b (guard gaps), the GitHub App, PR 2b-2. Each pilot then
adds its own repository to the App. **Before the first pilot, private repositories need a credential
for the guard's question which commit main is at** (plan 0003, D25), **and the guard must treat pnpm scripts and
`pnpm exec` as installs in a project without `verifyDepsBeforeRun`** (H29). Until the App is in place, agents use a fine-grained
token of Manuel's, limited to agency (plan 0003, section 6).

| Pilot | Profile | Starts after | Validates |
| --- | --- | --- | --- |
| New company product | Product, new, complete | Phase 5 (data core first; screens after phase 6) | Full security, personal data, migrations, embedded AI agent |
| Company website | Web SEO | Phase 7 | Design, performance, technical SEO |
| Existing client CRM | Product, adoption | Phase 8 | Installing into a repo with history and an older system |
| personal-os | Personal, from scratch | Phase 8 | Product critic and the full cycle |

## Inherited requirements (become guard tests in phase 2)

1. Agents never merge into `main`: a rule enforced by the guard and by branch protection
   on GitHub. Once a PR into `main` is approved, only ADR-0003 can restrict who merges it.
2. A block is never routed around. When the sandbox, a permission rule or the guard blocks
   an action, the agent does not retry it with another tool, path or command (for example
   the Write or Edit tool after a shell write was blocked); it stops and asks Manuel.
3. Agents never touch real data or their own permissions (`.claude/`).
4. Protected commands (such as the migration rehearsal) are run only by Manuel.
5. Installing packages asks; no dependency without an entry in `docs/dependencies.md`.
6. Review is risk-based, with at most 3 rounds.
7. CI also runs on PRs into integration branches.
8. Worktrees branch from the orchestrator's current branch.
