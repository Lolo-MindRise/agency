// Read-only check of branch protection on main. It only sends GET requests through
// `gh api` and never changes anything; changing protection is Manuel's (ADR-0002).
//
//   node scripts/check-branch-protection.ts [owner/repo]
//
// Reading protection needs the Administration permission, which the agents' GitHub App does
// not have (ADR-0003): Manuel runs this in his own terminal, with his own gh login.
//
// Exits 1 when a required setting is missing or cannot be read. Since ADR-0003, that includes
// the four review settings and the ruleset that lets only Manuel update main.
import { execFileSync } from 'node:child_process';

export interface Protection {
  required_status_checks?: { strict?: boolean; contexts?: string[] } | null;
  required_pull_request_reviews?: {
    required_approving_review_count?: number;
    dismiss_stale_reviews?: boolean;
    require_code_owner_reviews?: boolean;
    require_last_push_approval?: boolean;
  } | null;
  enforce_admins?: { enabled?: boolean } | null;
  allow_force_pushes?: { enabled?: boolean } | null;
  allow_deletions?: { enabled?: boolean } | null;
}

export interface Ruleset {
  name: string;
  target?: string;
  enforcement: string;
  conditions?: { ref_name?: { include?: string[]; exclude?: string[] } } | null;
  rules?: { type: string }[];
  /** GitHub leaves this out when the token may not edit the ruleset. */
  bypass_actors?: { actor_id: number | null; actor_type: string; bypass_mode: string }[] | null;
}

/** [true: ok, false: missing, null: information only] and what it is about. */
export type Row = [boolean | null, string];

const BRANCH = 'main';
const REQUIRED_CHECKS = ['verify'];
/** GitHub's fixed id for the Repository admin role. */
const ADMIN_ROLE = 5;

/** Whether the ruleset is in force and stops updates to the default branch. */
function restrictsUpdates(r: Ruleset): boolean {
  const refs = r.conditions?.ref_name;
  return (
    r.enforcement === 'active' &&
    r.target === 'branch' &&
    (refs?.include ?? []).some((ref) => ref === '~DEFAULT_BRANCH' || ref === '~ALL') &&
    (refs?.exclude ?? []).length === 0 &&
    (r.rules ?? []).some((rule) => rule.type === 'update')
  );
}

/** What is wrong with the ruleset's bypass list, or null. */
function bypassProblem(r: Ruleset): string | null {
  const actors = r.bypass_actors;
  if (actors == null) return 'GitHub hides bypass_actors from this token, so who can bypass it is unknown; run this with the gh login of an administrator';
  const [only] = actors;
  const ok = actors.length === 1 && only?.actor_type === 'RepositoryRole' && only.actor_id === ADMIN_ROLE && only.bypass_mode === 'pull_request';
  if (ok) return null;
  const now = actors.map((a) => `${a.actor_type} ${String(a.actor_id)} (${a.bypass_mode})`).join(', ');
  return `its only bypass must be Repository admin, for pull requests only (now: ${now || 'none'})`;
}

/** One good ruleset is enough: any other can only add restrictions. */
function rulesetRow(rulesets: Ruleset[]): Row {
  const found = rulesets.filter(restrictsUpdates).map((r) => ({ name: r.name, problem: bypassProblem(r) }));
  const good = found.find((f) => f.problem === null);
  if (good) return [true, `only an administrator can update main, through a pull request (ruleset ${good.name})`];
  if (found.length === 0) return [false, 'no active ruleset restricts updates to the default branch: the App could merge'];
  return [false, found.map((f) => `ruleset ${f.name}: ${f.problem ?? ''}`).join('; ')];
}

export function evaluate(p: Protection, rulesets: Ruleset[]): Row[] {
  const checks = p.required_status_checks?.contexts ?? [];
  const reviews = p.required_pull_request_reviews;
  const count = reviews?.required_approving_review_count ?? 0;
  return [
    [reviews != null, 'changes to main go through a pull request'],
    [REQUIRED_CHECKS.every((c) => checks.includes(c)), `required status checks include ${REQUIRED_CHECKS.join(', ')} (now: ${checks.join(', ') || 'none'})`],
    [p.required_status_checks?.strict === true, 'branches must be up to date before merging'],
    [p.enforce_admins?.enabled === true, 'the rules apply to admins too'],
    [p.allow_force_pushes?.enabled !== true, 'force pushes are blocked'],
    [p.allow_deletions?.enabled !== true, 'deleting main is blocked'],
    [count >= 1, `at least 1 approving review is required (now: ${String(count)})`],
    [reviews?.dismiss_stale_reviews === true, 'new commits dismiss earlier approvals'],
    [reviews?.require_code_owner_reviews === true, 'a code owner must approve (.github/CODEOWNERS: Manuel)'],
    [reviews?.require_last_push_approval === true, 'the last push must be approved by someone else'],
    rulesetRow(rulesets),
    [null, 'guard-mutation is path-filtered, so it is not a required check; Manuel never merges with it red (ADR-0002)'],
  ];
}

function get(path: string): unknown {
  const out = execFileSync('gh', ['api', '--method', 'GET', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out) as unknown;
}

function repoName(arg: string | undefined): string {
  if (arg !== undefined) return arg;
  return execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { encoding: 'utf8' }).trim();
}

/** The list has no rules, conditions or bypass actors, so each ruleset is read on its own. */
function getRulesets(repo: string): Ruleset[] {
  const list = get(`repos/${repo}/rulesets?per_page=100`) as { id: number }[];
  return list.map(({ id }) => get(`repos/${repo}/rulesets/${String(id)}`) as Ruleset);
}

function main(): number {
  const repo = repoName(process.argv[2]);
  let p: Protection;
  let rulesets: Ruleset[];
  let what = 'protection';
  try {
    p = get(`repos/${repo}/branches/${BRANCH}/protection`) as Protection;
    what = 'rulesets';
    rulesets = getRulesets(repo);
  } catch (e) {
    const msg = e instanceof Error ? e.message.split('\n')[0] : String(e);
    process.stdout.write(`FAIL  ${repo}: cannot read ${what} for ${BRANCH} (${msg ?? ''})\n`);
    return 1;
  }
  const rows = evaluate(p, rulesets);
  process.stdout.write(`Branch protection for ${repo} ${BRANCH}:\n`);
  for (const [ok, text] of rows) process.stdout.write(`${ok === null ? 'INFO' : ok ? 'ok  ' : 'FAIL'}  ${text}\n`);
  return rows.some(([ok]) => ok === false) ? 1 : 0;
}

if (import.meta.main) process.exitCode = main();
