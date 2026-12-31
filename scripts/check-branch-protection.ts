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
import { evaluate, type Protection, type Ruleset } from './doctor/protection.ts';

export { evaluate, type Protection, type Row, type Ruleset } from './doctor/protection.ts';

const BRANCH = 'main';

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
