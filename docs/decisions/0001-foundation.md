# ADR 0001: Foundation of the agency system

- Status: Accepted
- Date: 2026-12-14
- Decider: Manuel Cardoso

## Context

A previous autonomous system (orchestrator, implementer and reviewer subagents, guard
hook, integration branches) was built inside `personal-os`. It worked (plan 0002: seven
tasks, none blocked, no human needed overnight) but was not designed as a reusable
product and its result in `personal-os` was not good enough.

The new system must build three kinds of project to a professional standard, and adopt
existing ones:

| Profile | First pilot |
| --- | --- |
| Web SEO (landings, product sites) | Company website |
| Product (apps, SaaS, agentic systems) | A new company product, complete, built from scratch |
| Personal app | `personal-os`, rebuilt from scratch |
| Adoption of an existing repo | An existing client CRM |

Security has priority over every other quality dimension.

## Decision

### 1. Architecture: one writer per task, roles as skills, isolated review ("option D")

- **Roles are skills, not agents.** Architecture, security, design, accessibility,
  performance, SEO and product knowledge live in versioned `SKILL.md` files that the
  agent doing the work loads on demand.
- **One writer per task.** Each task is vertical (UI, API, data and tests together) and
  has exactly one implementer, in its own worktree. Independent tasks run in parallel.
- **Separate agents only where a clean context adds value:** product critic, reviewer,
  security reviewer, and cheap helpers that run tests, read logs or search docs and
  return a short summary.
- **Agent teams (peer messaging) are not part of the core.** They are experimental, cost
  about 7x a normal session and the evidence does not support them for coding.

Evidence behind this choice (summarised; full analysis in Manuel's research doc):
at equal cost a single agent matches or beats one that delegates to subagents
(UIUC, 2026); two agents splitting features in one repo succeed 30% less often than
one agent doing both (CooperBench, 2026); in sequential tasks every multi-agent
variant degraded performance by 39-70% (Google Research and MIT, 2026); isolated
reviewers do find real bugs (Cognition, 2026).

### 2. Components

| Component | Kind | Initial model, effort | Writes code |
| --- | --- | --- | --- |
| Orchestrator | Main session | Sonnet, medium | No (merges into `integration/*` only) |
| Product critic | Isolated subagent | Opus, high | No |
| Planner | Session with role skills | Opus, high | No |
| Implementer | Subagent with worktree | Opus, high | Yes, one task |
| Helpers | Cheap subagents | Haiku or Sonnet, low | No |
| Reviewer | Isolated subagent | Opus, high | No |
| Security reviewer | Isolated subagent (high-risk tasks) | Opus, high | No |

Models and efforts are a starting point, to be measured in phase 3. The writer's model
is not downgraded to save tokens.

### 3. Workflow

Idea (Manuel) -> product critic report -> Manuel replies -> plan with threat model,
vertical tasks and acceptance criteria -> **Manuel approves the plan** -> orchestrator
creates `integration/<plan>` and one worktree per task -> implementer writes tests from
the criteria, then code -> CI gates -> isolated review (max 3 rounds) -> merge into the
integration branch -> one PR to `main` with manual checks and "Decisions for Manuel" ->
**Manuel merges** -> handoff.

The system decides technical matters and minor product matters (UX details, scope
inside an approved plan) and records every such decision. Direction stays with Manuel.

### 4. Quality: deterministic gates first

Tools decide quality; model review complements them. Candidate tools (each needs an
entry in `docs/dependencies.md` before it is added): Semgrep, gitleaks, OSV-Scanner,
OWASP ZAP baseline, TypeScript strict and ESLint, the stack's test runner and
Playwright, axe-core, Lighthouse CI, Playwright screenshots. Gates are enabled per
profile.

### 5. The system tests itself

A sandbox app in this repo carries a catalogue of deliberately seeded faults (security,
code, design, performance, SEO, product). A phase closes only when the system detects
100% of the faults in its category.

### 6. Repository and stack

- **Repository:** `github.com/Lolo-MindRise/agency`, **public**. Public repos get branch
  protection on GitHub Free. The system holds no secrets and no client code.
- **Default stack for projects and for the sandbox app:** TypeScript (strict), Next.js,
  PostgreSQL, Node.js LTS, pnpm workspaces. Projects may override it in their own ADR.
- **Distribution:** an installer copies a pinned version of `core/` into the target
  project's `.claude/`; updates arrive as PRs. No plugin distribution.

### 7. Layout (target)

```
agency/
  core/agents/      core/skills/<area>/<skill>/SKILL.md
  core/hooks/       core/settings/
  profiles/         ci/            templates/
  install/          sandbox/       tests/
  docs/decisions/   docs/handoffs/ docs/dependencies.md  docs/roadmap.md
```

## Consequences

- Positive: less coordination machinery, predictable token use (what multiplies are the
  readers, not the writers), role knowledge reusable across projects.
- Negative: plan quality depends on one planning session; mitigated by the isolated
  product critic and, if needed later, a second critic.
- **Known limit:** agents currently use Manuel's GitHub account, so branch protection
  cannot tell an agent's merge from Manuel's. Until a separate bot account exists, the
  guard (phase 2) is what blocks `gh pr merge` and pushes to `main`.
- The repo is public: seeded secrets must be obviously fake and must not match real
  provider formats, or GitHub push protection will (correctly) reject them.

## Alternatives considered

- **One agent per role, talking to each other (agent teams):** rejected for cost,
  experimental status and evidence against parallel writers.
- **Hybrid (team designs, per-layer subagents build):** rejected; per-layer splitting of
  one feature is the case where coordination fails most.
- **Single agent for everything:** cheapest, but no overnight parallelism and its own
  context degrades in long sessions.
- **Private repo in the company organisation:** no branch protection on GitHub Free.

## Open items

- ADR-0002 (phase 2): what agents may do without asking on their own branches.
- Gate thresholds (initial proposal: Lighthouse SEO >= 90, zero high or critical
  security findings, LCP <= 2.5 s, CLS <= 0.1).
- First module of the product pilot (its data core).
- Model and effort per role, after measuring phase 3.
