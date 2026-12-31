// Protected commands from guard.json (R4): node scripts and package scripts that only
// Manuel runs, however they are reached.
import { readFileSync } from 'node:fs';
import { join, normalize, relative } from 'node:path';
import type { Git } from '../git.ts';
import { worktreesOf } from '../post/snapshot.ts';
import { LIST_ID } from '../post/store.ts';
import { analyzeBash, type Analysis, type Cmd } from '../shell/analyze.ts';
import { sourcesOf } from '../shell/effects.ts';
import { RUNNER_VALUES } from '../shell/node.ts';
import { workspacePackages } from '../shell/pm.ts';
import { exact, pathOf, type RWord } from '../shell/words.ts';
import type { GuardConfig } from '../config.ts';
import { add, where, type RuleCtx } from './context.ts';

interface ProtectedScript {
  path: string;
  firstArg: string | undefined;
  exceptFirstArg?: string | undefined;
  label: string;
}

/** The guard's own cli, installed and from source. guard.json need not name it. */
const CLIS = [join('.claude', 'hooks', 'agency-guard', 'guard', 'cli.js'), join('core', 'hooks', 'guard', 'cli.ts')];
/** What only Manuel does with it: clear the tripwire, and acknowledge a warning. */
const CLI_COMMANDS = ['reset', 'ack'];
const RUNNING_CLI = join(import.meta.dirname, '..', import.meta.filename.endsWith('.ts') ? 'cli.ts' : 'cli.js');

interface Protected {
  scripts: ProtectedScript[];
  packageScripts: { dir: string; name: string; script: string }[];
}

const RUNNERS = new Set(['node', 'nodejs', 'tsx', 'ts-node', 'ts-node-esm', 'esno', 'vite-node', 'bun', 'deno']);

export function protectedSet(config: GuardConfig, projectDir: string, home: string, git: Git): Protected {
  const scripts: ProtectedScript[] = [];
  const packageScripts: Protected['packageScripts'] = [];
  // The copy in a worktree does the same: the guard's state is the project's, not the checkout's.
  const roots = [projectDir, ...worktreesOf(projectDir)];
  for (const firstArg of CLI_COMMANDS) {
    for (const root of roots) for (const cli of CLIS) scripts.push({ path: join(root, cli), firstArg, label: `${cli} ${firstArg}` });
    scripts.push({ path: RUNNING_CLI, firstArg, label: `the guard's cli ${firstArg}` });
  }
  for (const c of config.protectedCommands) {
    if (c.kind === 'node-script') {
      const label = c.path + (c.firstArg === undefined ? '' : ` ${c.firstArg}`);
      for (const root of roots) scripts.push({ path: normalize(join(root, c.path)), firstArg: c.firstArg, exceptFirstArg: c.exceptFirstArg, label });
      continue;
    }
    const pkg = workspacePackages(projectDir).find((p) => p.name === c.package);
    if (pkg === undefined) continue;
    packageScripts.push({ dir: pkg.dir, name: c.package, script: c.script });
    const body = pkg.scripts[c.script];
    if (body === undefined) continue;
    // The command behind the package script is protected too.
    const inner = analyzeBash(body, pkg.dir, home, projectDir, git, []);
    for (const cmd of inner.cmds) {
      const s = scriptOf(cmd);
      if (s !== null && s.path !== null) scripts.push({ path: s.path, firstArg: undefined, label: `${c.package} script ${c.script}` });
    }
  }
  return { scripts, packageScripts };
}

const allowedBy = (p: ProtectedScript, first: RWord | undefined): boolean =>
  p.exceptFirstArg !== undefined && first !== undefined && exact(first) && first.text === p.exceptFirstArg;

/**
 * True for the commands of D7 whose text would ask, while the file is the one Manuel merged:
 * a protected script called in the way guard.json allows (guard-sync.ts --check, which starts other
 * programs), and exactly `node <the guard's cli> status` or `install <id>`. They change nothing, and
 * the cli names the agents' token variable only because status compares its value.
 */
export function isAllowedScript(path: string | null, args: readonly RWord[], options: readonly RWord[], prot: Protected, ctx: RuleCtx): boolean {
  if (path === null) return false;
  const [first, id] = args;
  const looks = args.every(exact) && (first?.text === 'status' ? args.length === 1 : first?.text === 'install' && args.length === 2 && LIST_ID.test(id?.text ?? ''));
  const cli = looks && options.length === 0 && CLIS.some((c) => path === join(ctx.env.projectDir, c));
  if (!cli && !prot.scripts.some((p) => p.path === path && allowedBy(p, first))) return false;
  let text: Buffer;
  try {
    text = readFileSync(path);
  } catch {
    return false;
  }
  for (const b of ctx.config.protectedBranches) {
    if (/[*?]/.test(b)) continue;
    for (const blob of ctx.github.versions(b, relative(ctx.env.projectDir, path))) if (blob?.equals(text) === true) return true;
  }
  return false;
}

/** The script file a runner command executes, with the arguments after it. */
export function scriptOf(cmd: Cmd): { path: string | null; word: RWord; args: RWord[] } | null {
  const head = cmd.argv[0];
  if (head === undefined || cmd.name === null) return null;
  if (!RUNNERS.has(cmd.name)) {
    if (!head.text.includes('/')) return null;
    return { path: pathOf(head, cmd.cwd), word: head, args: cmd.argv.slice(1) };
  }
  let args = cmd.argv.slice(1);
  if ((cmd.name === 'deno' || cmd.name === 'bun') && args[0]?.text === 'run') args = args.slice(1);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === undefined) break;
    if (a.text === '--') {
      const w = args[i + 1];
      return w === undefined ? null : { path: pathOf(w, cmd.cwd), word: w, args: args.slice(i + 2) };
    }
    if (['-e', '--eval', '-p', '--print'].includes(a.text)) return null;
    if (a.text.startsWith('-') && !a.dynamic) {
      if (RUNNER_VALUES.includes(a.text)) i++;
      continue;
    }
    return { path: pathOf(a, cmd.cwd), word: a, args: args.slice(i + 1) };
  }
  return null;
}

export function checkProtected(cmd: Cmd, prot: Protected, ctx: RuleCtx): void {
  const at = where(cmd);
  const s = scriptOf(cmd);
  if (s !== null) {
    for (const p of prot.scripts) {
      const same = s.path === p.path;
      const maybe = !same && s.word.dynamic && s.path !== null && new RegExp(`^${s.path.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`).test(p.path);
      if (!same && !maybe) continue;
      if (p.firstArg !== undefined && !s.args.some((w) => w.text === p.firstArg || w.dynamic)) continue;
      if (same && allowedBy(p, s.args[0])) continue;
      add(ctx, 'G-R4-protected-command', 'deny', `${p.label} is a protected command that only Manuel runs (R4)${at}.`);
    }
  }
  for (const src of sourcesOf(cmd)) {
    const path = pathOf(src, cmd.cwd);
    if (path !== null && prot.scripts.some((p) => p.path === path)) {
      add(ctx, 'G-R4-protected-command', 'ask', `${cmd.name ?? ''} copies the protected script ${src.raw}; running a copy would get around R4${at}.`);
    }
  }
}

export function checkPackageRuns(a: Analysis, prot: Protected, ctx: RuleCtx): void {
  for (const run of a.pkgRuns) {
    const hit = prot.packageScripts.find((p) => p.dir === run.dir && p.script === run.script);
    if (hit !== undefined) add(ctx, 'G-R4-protected-command', 'deny', `the ${hit.name} script "${hit.script}" is a protected command that only Manuel runs (R4).`);
  }
}
