# Handoff 2026-12-14: bootstrap

## State

- Repo created by Manuel as `Lolo-MindRise/agency` (public) with the initial docs:
  `CLAUDE.md`, `README.md`, ADR-0001, `docs/roadmap.md`, `docs/dependencies.md`.
- Branch protection on `main`: PR required, no force pushes, no deletions.
- No code, no CI, no dependencies yet.

## Phase 1 remaining work

1. Base CI on GitHub Actions: runs on PRs to `main` and to `integration/**`; for now
   lint, typecheck and tests of the sandbox app.
2. Sandbox app: minimal Next.js + TypeScript strict + PostgreSQL app in `sandbox/`
   (pnpm workspace), with one page, one API route and one table, and its own tests.
3. Seeded-fault catalogue format: one machine-readable entry per fault (id, category,
   phase, location, expected detector) plus a test that validates the catalogue.
   Faults themselves are added by the phase that must detect them.

## Exit test for phase 1

A PR to `main` with CI green, and the catalogue validation test passing.

## Next step

Claude Code, plan mode, prompt "Phase 1 plan" from Manuel's notes.
