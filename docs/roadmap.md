# Roadmap

No dates: the real pace is measured in phase 1. Each phase starts with its ADR (when it
makes a decision) and ends with a handoff. Once phase 3 closes, phases 5 to 7 may
overlap. No pilot runs unattended overnight before phase 4 closes.

| Phase | Deliverables | Exit test | Claude Code effort |
| --- | --- | --- | --- |
| 1. Foundations | Repo, CLAUDE.md, ADR-0001, dependency policy, base CI, sandbox app, seeded-fault catalogue format | CI green on a PR; catalogue validated by a test | Medium |
| 2. Guard | Guard rewritten; inherited requirements as tests; branch protection | Blocks every attack in the guard test suite | High |
| 3. Core flow | Orchestrator, planner, product critic, implementer, reviewer, templates | A small plan end to end, with Manuel present | High |
| 4. Security | Five security skills, threat-model template, security gates | Detects every seeded security fault | Max |
| 5. Code and tests | Architecture, testing and data-migration skills; type and test gates; a Postgres that runs inside the Bash sandbox, so agents can run integration tests (plan 0002 §10) | Every acceptance criterion has a test | High |
| 6. Design | Design-system, visual-craft, accessibility and i18n skills; axe and visual regression | Zero serious accessibility issues; visual review approved | High |
| 7. Performance and SEO | Web and server performance, technical SEO and landing skills; Lighthouse CI | Sandbox landing passes Lighthouse CI | High |
| 8. Product and delivery | Product critic skill, deploy and observability, profiles, installer, adoption mode | Rejects the seeded weak idea; installs into an empty repo | High |

## Pilots

**ADR-0003 comes before the first pilot on a real repository.** A GitHub bot account with
a fine-grained token limited to agency opens every agent PR, and `main` requires one
approving review. Each pilot then grants that token its own repository only. Until then
the token agents can read is Manuel's own, with `repo` scope over every repository he
can see (ADR-0002, known limits).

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
