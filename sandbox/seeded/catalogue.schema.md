# Seeded-fault catalogue format

`seeded/catalogue.json` is a JSON array. Each entry describes one fault that is
deliberately planted in the sandbox app, so that the agency can prove it detects it
(ADR-0001 §5: a phase closes only when 100% of its category's faults are detected).

`tests/seeded/catalogue.test.ts` enforces this format on every `pnpm test`. The rules live
in `tests/seeded/validate-catalogue.ts`; change both files together.

## Fields

| Field | Required | Type | Rule |
| --- | --- | --- | --- |
| `id` | yes | string | `SF-<PREFIX>-NNN`, prefix from the category table, number from `001`. Unique, never reused, also after retirement. |
| `category` | yes | string | One of the categories below. |
| `phase` | yes | integer | Must equal the category's phase. |
| `location` | yes | object | See below. |
| `expectedDetector` | yes | string[] | One or more kebab-case detector ids, no duplicates (`semgrep`, `gitleaks`, `security-reviewer`, `axe`, `lighthouse-ci`, `product-critic`…). |
| `status` | yes | string | `planned`, `seeded` or `retired`. |
| `title` | no | string | One line, at most 120 characters, for humans. |
| `notes` | no | string | Free text, non-empty. |

No other keys are allowed.

## Categories

| Category | Id prefix | Phase |
| --- | --- | --- |
| `security` | `SEC` | 4 |
| `code` | `CODE` | 5 |
| `design` | `DES` | 6 |
| `performance` | `PERF` | 7 |
| `seo` | `SEO` | 7 |
| `product` | `PROD` | 8 |

## Location

- `path` (required): relative to `sandbox/`, POSIX separators, no `.`, `..` or empty
  segments, not absolute. A directory is allowed. Product faults such as the seeded weak
  idea may point at a document and need nothing more.
- `line` (optional): positive integer.
- `symbol` (optional): an identifier or dotted name, such as `createNote` or `Notes.create`.
- `line` and `symbol` are mutually exclusive. Prefer `symbol`, which survives edits.

## Status

- `planned`: described, not yet in the code. The path need not exist.
- `seeded`: in the code, and the detectors must find it. The path must exist.
- `retired`: kept for history; its id is never reused.

## Secrets

The repo is public. No catalogue value may look like a real credential (AWS, GitHub,
Stripe, Slack and Google key prefixes, PEM private keys); the test rejects such values.
Seeded secrets in the code must be obviously fake and must not match real provider
formats either.

## Example

```json
{
  "id": "SF-SEC-001",
  "category": "security",
  "phase": 4,
  "location": { "path": "src/app/api/notes/route.ts", "symbol": "POST" },
  "expectedDetector": ["semgrep", "security-reviewer"],
  "status": "planned",
  "title": "Note body rendered without escaping"
}
```
