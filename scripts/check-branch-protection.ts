// Read-only check of branch protection on main. It only sends GET requests through
// `gh api` and never changes anything; changing protection is Manuel's (ADR-0002).
//
//   node scripts/check-branch-protection.ts [owner/repo]
//
// Exits 1 when a required setting is missing. Settings that are expected to change
// later (the approving review count, which ADR-0003 raises to 1) are reported only.
import { execFileSync } from 'node:child_process';

interface Protection {
  required_status_checks?: { strict?: boolean; contexts?: string[] } | null;
  required_pull_request_reviews?: { required_approving_review_count?: number; dismiss_stale_reviews?: boolean } | null;
  enforce_admins?: { enabled?: boolean } | null;
  allow_force_pushes?: { enabled?: boolean } | null;
  allow_deletions?: { enabled?: boolean } | null;
  required_linear_history?: { enabled?: boolean } | null;
}

const BRANCH = 'main';
const REQUIRED_CHECKS = ['verify'];

function get(path: string): unknown {
  const out = execFileSync('gh', ['api', '--method', 'GET', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out) as unknown;
}

function repoName(arg: string | undefined): string {
  if (arg !== undefined) return arg;
  return execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { encoding: 'utf8' }).trim();
}

function main(): number {
  const repo = repoName(process.argv[2]);
  let p: Protection;
  try {
    p = get(`repos/${repo}/branches/${BRANCH}/protection`) as Protection;
  } catch (e) {
    const msg = e instanceof Error ? e.message.split('\n')[0] : String(e);
    process.stdout.write(`FAIL  ${repo}: cannot read protection for ${BRANCH} (${msg ?? ''})\n`);
    return 1;
  }
  const rulesets = get(`repos/${repo}/rulesets`) as unknown[];
  const checks = p.required_status_checks?.contexts ?? [];
  const rows: [boolean | null, string][] = [
    [p.required_pull_request_reviews != null, 'changes to main go through a pull request'],
    [REQUIRED_CHECKS.every((c) => checks.includes(c)), `required status checks include ${REQUIRED_CHECKS.join(', ')} (now: ${checks.join(', ') || 'none'})`],
    [p.required_status_checks?.strict === true, 'branches must be up to date before merging'],
    [p.enforce_admins?.enabled === true, 'the rules apply to admins too'],
    [p.allow_force_pushes?.enabled !== true, 'force pushes are blocked'],
    [p.allow_deletions?.enabled !== true, 'deleting main is blocked'],
    [null, `approving reviews required: ${String(p.required_pull_request_reviews?.required_approving_review_count ?? 0)} (ADR-0003 raises this to 1 once agent PRs come from a bot account)`],
    [null, `rulesets on the repository: ${String(rulesets.length)}`],
    [null, 'guard-mutation is path-filtered, so it is not a required check; Manuel never merges with it red (ADR-0002)'],
  ];
  process.stdout.write(`Branch protection for ${repo} ${BRANCH}:\n`);
  for (const [ok, text] of rows) process.stdout.write(`${ok === null ? 'INFO' : ok ? 'ok  ' : 'FAIL'}  ${text}\n`);
  return rows.some(([ok]) => ok === false) ? 1 : 0;
}

process.exitCode = main();
