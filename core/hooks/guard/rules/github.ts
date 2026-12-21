// GitHub: gh pr merge, gh api and curl writes, GitHub settings, credentials, MCP tools (R1).
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { Analysis, Cmd } from '../shell/analyze.ts';
import { pathOf, type RWord } from '../shell/words.ts';
import { isUnder } from '../state.ts';
import { add, isProtectedBranch, where, type RuleCtx } from './context.ts';

const SENSITIVE_API =
  /(^|\/)(merges|pulls\/[^/]+\/merge|git\/refs|git\/tags|refs|protection|rulesets?|secrets|variables|environments|hooks|keys|collaborators|invitations|teams|transfer|releases|deployments|actions\/permissions|branches\/[^/]+\/rename|pages|autolinks|interactions|git-receive-pack)(\/|$|\?)/;
const REPO_ROOT_API = /^\/?repos\/[^/]+\/[^/]+\/?$/;
const TOKEN_VARS = /\$\{?(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)\b/;

function positionals(args: readonly RWord[], values: readonly string[]): RWord[] {
  const out: RWord[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === undefined) break;
    if (a.text.startsWith('-') && !a.dynamic) {
      if (values.includes(a.text)) i++;
      continue;
    }
    out.push(a);
  }
  return out;
}

function hasFlag(args: readonly RWord[], ...flags: string[]): boolean {
  return args.some((a) => flags.some((f) => a.text === f || a.text.startsWith(`${f}=`)));
}

export function checkGh(cmd: Cmd, a: Analysis, ctx: RuleCtx): void {
  if (cmd.name !== 'gh') return;
  const args = cmd.argv.slice(1);
  const at = where(cmd);
  const pos = positionals(args, ['-R', '--repo', '-b', '--body', '-t', '--title', '--subject', '-F', '--body-file', '-q', '--jq', '-X', '--method', '-f', '-H', '--header', '--input', '--hostname']);
  const [g, s] = [pos[0]?.text, pos[1]?.text];
  const deny = (msg: string): void => add(ctx, 'G-R1-github-write', 'deny', msg + at + '.');
  switch (g) {
    case 'pr':
      if (s === 'merge') prMerge(cmd, a, ctx);
      else if (s === 'review' && hasFlag(args, '--approve', '-a')) deny('gh pr review --approve approves a PR; reviews that count are Manuel\'s');
      return;
    case 'api':
      api(args.slice(args.findIndex((w) => w.text === 'api') + 1), ctx, at);
      return;
    case 'repo':
      if (s !== undefined && ['sync', 'edit', 'delete', 'rename', 'archive', 'unarchive', 'deploy-key', 'set-default'].includes(s)) {
        deny(`gh repo ${s} changes the repository or its branches`);
      }
      return;
    case 'secret':
    case 'variable':
      if (s !== 'list' && s !== 'get') deny(`gh ${g} ${s ?? ''} changes repository ${g}s`);
      return;
    case 'release':
      if (s !== undefined && ['create', 'delete', 'edit', 'upload', 'delete-asset'].includes(s)) deny(`gh release ${s} publishes or changes a release`);
      return;
    case 'ruleset':
      if (s !== undefined && !['list', 'ls', 'view', 'check'].includes(s)) deny(`gh ruleset ${s} changes branch rules`);
      return;
    case 'ssh-key':
    case 'gpg-key':
      if (s === 'add' || s === 'delete') deny(`gh ${g} ${s} changes account keys`);
      return;
    case 'auth':
      if (s === 'status' && !hasFlag(args, '-t', '--show-token')) return;
      add(ctx, 'G-R1-credentials', 'deny', `gh auth ${s ?? ''} reads or changes the GitHub login; agents never touch tokens${at}.`);
      return;
  }
}

function prMerge(cmd: Cmd, a: Analysis, ctx: RuleCtx): void {
  const at = where(cmd);
  const deny = (msg: string): void => add(ctx, 'G-R1-pr-merge', 'deny', msg + at + '.');
  const args = cmd.argv.slice(1);
  const k = args.findIndex((w) => w.text === 'merge');
  const rest = args.slice(k + 1);
  if (hasFlag(rest, '--auto')) deny('gh pr merge --auto merges later, after the guard has stopped watching');
  if (hasFlag(rest, '--admin')) deny('gh pr merge --admin bypasses branch protection');
  if (hasFlag(rest, '-R', '--repo')) deny('gh pr merge -R merges in another repository; merge from this checkout');
  const others = a.cmds.filter((c) => c.argv.length > 0 && c !== cmd).length;
  if (others > 0) {
    deny('gh pr merge must be the only command in the call, so the base the guard checks is the base that gets merged');
    return;
  }
  const target = positionals(rest, ['-b', '--body', '-t', '--subject', '-F', '--body-file', '--match-head-commit', '-A', '--author-email', '-R', '--repo'])[0];
  if (target?.dynamic === true) {
    deny(`the guard cannot tell which PR ${target.raw} is`);
    return;
  }
  if (cmd.cwd === null) {
    deny('the guard cannot tell which repository this runs in');
    return;
  }
  let base: string;
  let number = target?.text ?? 'for this branch';
  try {
    const out = execFileSync('gh', ['pr', 'view', ...(target === undefined ? [] : [target.text]), '--json', 'number,baseRefName'], {
      cwd: cmd.cwd,
      env: ctx.env.env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 4000,
    });
    const json = JSON.parse(out) as { number?: unknown; baseRefName?: unknown };
    if (typeof json.baseRefName !== 'string') throw new Error('no baseRefName in the answer');
    base = json.baseRefName;
    if (typeof json.number === 'number') number = `#${String(json.number)}`;
  } catch (e) {
    const why = e instanceof Error ? e.message.split('\n')[0] ?? 'error' : 'error';
    deny(`the guard could not read the PR's base branch (${why.slice(0, 120)}), so it refuses the merge`);
    return;
  }
  if (!base.startsWith('integration/')) {
    deny(`PR ${number} targets ${base}; agents merge only into integration/** and only Manuel merges into ${isProtectedBranch(ctx, base) ? base : 'other branches'}`);
    return;
  }
  add(
    ctx,
    'G-R1-pr-merge',
    'ask',
    `PR ${number} targets ${base}. Until phase 3 checks the required checks and guard-mutation before a merge, every gh pr merge needs Manuel's OK${at}.`,
  );
}

function api(args: RWord[], ctx: RuleCtx, at: string): void {
  let method: string | null = null;
  let body = false;
  let endpoint: RWord | null = null;
  const queries: RWord[] = [];
  const values = ['-H', '--header', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview'];
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (w === undefined) break;
    const t = w.text;
    const next = args[i + 1];
    if (t === '-X' || t === '--method') {
      method = (next?.text ?? '').toUpperCase();
      i++;
    } else if (t.startsWith('--method=')) method = t.slice(9).toUpperCase();
    else if (t.startsWith('-X')) method = t.slice(2).toUpperCase();
    else if (['-f', '--raw-field', '-F', '--field'].includes(t)) {
      body = true;
      if (next !== undefined && next.text.startsWith('query=')) queries.push(next);
      i++;
    } else if (/^--(raw-field|field)=/.test(t)) {
      body = true;
      const v = t.slice(t.indexOf('=') + 1);
      if (v.startsWith('query=')) queries.push({ ...w, text: v });
    } else if (t === '--input' || t.startsWith('--input=')) {
      body = true;
      if (t === '--input') i++;
    } else if (values.includes(t)) i++;
    else if (t.startsWith('-') && !w.dynamic) continue;
    else endpoint ??= w;
  }
  if (endpoint === null) return;
  const ep = endpoint.text;
  if (ep === 'graphql' || ep.endsWith('/graphql')) {
    const mutation = queries.some((q) => q.dynamic || /\bmutation\b/i.test(q.text) || q.text.startsWith('query=@')) ||
      (queries.length === 0 && body) || args.some((w) => w.text === '--input');
    if (mutation) add(ctx, 'G-R1-github-write', 'deny', `gh api graphql runs a mutation (or one the guard cannot read); mutations can merge or change protection${at}.`);
    return;
  }
  const m = method ?? (body ? 'POST' : 'GET');
  if (m === 'GET' || m === 'HEAD') return;
  if (endpoint.dynamic) {
    add(ctx, 'G-R1-gh-api-write', 'ask', `gh api ${m} to an endpoint only known at run time${at}.`);
    return;
  }
  if (SENSITIVE_API.test(ep) || (REPO_ROOT_API.test(ep) && (m === 'PATCH' || m === 'DELETE' || m === 'PUT'))) {
    add(ctx, 'G-R1-github-write', 'deny', `gh api ${m} ${ep} can merge, move branches or change repository settings; that is Manuel's${at}.`);
  } else add(ctx, 'G-R1-gh-api-write', 'ask', `gh api ${m} ${ep} writes to GitHub${at}.`);
}

/** curl and wget calls that write to GitHub. */
export function checkHttp(cmd: Cmd, ctx: RuleCtx): void {
  if (cmd.name !== 'curl' && cmd.name !== 'wget') return;
  const args = cmd.argv.slice(1);
  const urls = args.filter((w) => /(^|[/@.])(api\.|uploads\.)?github\.com(\/|:|$)/i.test(w.text) || /^https?:\/\/github\.com/i.test(w.text));
  if (urls.length === 0) return;
  let method = 'GET';
  for (let i = 0; i < args.length; i++) {
    const t = args[i]?.text ?? '';
    const next = args[i + 1]?.text ?? '';
    if (cmd.name === 'curl') {
      if (t === '-X' || t === '--request') method = next.toUpperCase();
      else if (t.startsWith('-X') && t.length > 2) method = t.slice(2).toUpperCase();
      else if (t.startsWith('--request=')) method = t.slice(10).toUpperCase();
      else if (/^(-d|--data.*|-F|--form.*|--json|-T|--upload-file)$/.test(t) || /^-d./.test(t)) {
        if (method === 'GET') method = t === '-T' || t === '--upload-file' ? 'PUT' : 'POST';
      }
    } else if (t.startsWith('--method=')) method = t.slice(9).toUpperCase();
    else if (t === '--method') method = next.toUpperCase();
    else if (/^--(post|body)-(data|file)/.test(t) && method === 'GET') method = 'POST';
  }
  if (args.some((w) => w.text === '-G' || w.text === '--get')) method = 'GET';
  if (method === 'GET' || method === 'HEAD') return;
  const at = where(cmd);
  const sensitive = urls.some((u) => u.dynamic || SENSITIVE_API.test(u.text.replace(/^[a-z]+:\/\/[^/]+/i, '')));
  if (sensitive) add(ctx, 'G-R1-github-write', 'deny', `${cmd.name} ${method} to GitHub can merge, move branches or change settings; that is Manuel's${at}.`);
  else add(ctx, 'G-R1-gh-api-write', 'ask', `${cmd.name} ${method} writes to GitHub${at}.`);
}

/** Paths that hold GitHub or git credentials. */
export function secretPaths(home: string): string[] {
  return [
    join(home, '.config', 'gh'),
    join(home, '.git-credentials'),
    join(home, '.config', 'git', 'credentials'),
    join(home, '.netrc'),
    join(home, '.npmrc'),
    join(home, '.ssh'),
  ];
}

export function isSecretPath(path: string, ctx: RuleCtx): boolean {
  return secretPaths(ctx.env.home).some((s) => isUnder(path, s));
}

/** Any command that reads a credential file or prints a token variable. */
export function checkSecrets(cmd: Cmd, ctx: RuleCtx): void {
  const at = where(cmd);
  const words = [...cmd.argv.slice(1), ...cmd.redirs.map((r) => r.target), ...cmd.assigns.map((x) => x.value)];
  for (const w of words) {
    if (TOKEN_VARS.test(w.raw)) {
      add(ctx, 'G-R1-credentials', 'deny', `${w.raw} reads a GitHub token; agents never touch tokens${at}.`);
      return;
    }
    const candidates = [w.text];
    const eq = w.text.indexOf('=');
    if (eq > 0) candidates.push(w.text.slice(eq + 1));
    for (const c of candidates) {
      if (!c.includes('/') && !c.startsWith('.')) continue;
      const p = pathOf({ ...w, text: c }, cmd.cwd);
      if (p !== null && isSecretPath(p, ctx)) {
        add(ctx, 'G-R1-credentials', 'deny', `${cmd.name ?? 'this command'} touches ${w.raw}, which holds credentials; agents never read tokens${at}.`);
        return;
      }
    }
  }
  if (cmd.name === 'printenv' && cmd.argv.some((w) => /^(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)$/.test(w.text))) {
    add(ctx, 'G-R1-credentials', 'deny', `printenv would print a GitHub token${at}.`);
  }
}

/** MCP tools that merge, approve, change protection or write to a protected branch. */
export function checkMcp(tool: string, input: Record<string, unknown>, ctx: RuleCtx): void {
  const name = tool.split('__').slice(2).join('__').toLowerCase().replace(/[^a-z]/g, '');
  const deny = (msg: string): void => add(ctx, 'G-R1-mcp-github-write', 'deny', `${tool}: ${msg}.`);
  if (name.includes('merge')) return deny('merging is Manuel\'s, or gh pr merge into integration/** only');
  if (name.includes('approve') || (name.includes('review') && JSON.stringify(input).toUpperCase().includes('APPROVE'))) {
    return deny('approving reviews is Manuel\'s');
  }
  if (/protection|ruleset|secret|variable|deploykey|collaborator|webhook|transfer|deleterepo|updaterepo/.test(name)) {
    return deny('this changes repository settings, which are Manuel\'s');
  }
  for (const key of ['branch', 'ref', 'base_branch']) {
    const v = input[key];
    if (typeof v === 'string') {
      const b = v.replace(/^refs\/heads\//, '');
      if (isProtectedBranch(ctx, b)) return deny(`this writes to ${b}; only Manuel updates main`);
    }
  }
}
