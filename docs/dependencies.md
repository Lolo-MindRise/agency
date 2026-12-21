# Dependencies

Every package, tool, GitHub Action or external service enters this repo with an entry
here, in the same PR that adds it. No entry, no merge.

For each one: what it is, why it is needed, the alternatives considered, its licence,
and whether it runs in CI, in the sandbox app or in installed projects.

Prefer, in order: what the platform already provides, a small script in this repo,
a widely used and maintained package. Pin versions; GitHub Actions are pinned to a
commit SHA.

## Runtime and tooling

| Name | Version | Used in | Why | Alternatives | Licence |
| --- | --- | --- | --- | --- | --- |
| _(none yet)_ | | | | | |

## GitHub Actions

| Action | Pinned SHA | Why | Licence |
| --- | --- | --- | --- |
| _(none yet)_ | | | |

## Known risks

### ESLint 9.39.5 is deprecated upstream

- **What:** pnpm reports `eslint@9.39.5` as deprecated ("This version is no longer
  supported"). ESLint 9 no longer receives fixes; 9.39.5 is its last release.
- **Why we stay on 9:** `eslint-config-next` 16.5.3 pulls in `eslint-plugin-react`,
  `eslint-plugin-import` and `eslint-plugin-jsx-a11y`, which support only ESLint 9.
  ESLint 10 would break the lint gate. ESLint runs only in CI and locally as a dev
  tool; it never ships in the sandbox app or in installed projects.
- **Trigger to revisit:** when all three of those plugins declare support for ESLint 10
  (their `peerDependencies` include `^10`), move to ESLint 10 in its own PR.
