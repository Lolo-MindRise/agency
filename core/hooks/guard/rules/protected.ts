// Protected commands from guard.json (R4): node scripts and package scripts that only
// Manuel runs, however they are reached.
import { join, normalize } from 'node:path';
import type { Git } from '../git.ts';
import { analyzeBash, type Analysis, type Cmd } from '../shell/analyze.ts';
import { sourcesOf } from '../shell/effects.ts';
import { workspacePackages } from '../shell/pm.ts';
import { pathOf, type RWord } from '../shell/words.ts';
import type { GuardConfig } from '../config.ts';
import { add, where, type RuleCtx } from './context.ts';

interface ProtectedScript {
  path: string;
  firstArg: string | undefined;
  label: string;
}

interface Protected {
  scripts: ProtectedScript[];
  packageScripts: { dir: string; name: string; script: string }[];
}

const RUNNERS = new Set(['node', 'nodejs', 'tsx', 'ts-node', 'ts-node-esm', 'esno', 'vite-node', 'bun', 'deno']);
const NODE_VALUES = ['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions', '--input-type', '--env-file', '--title', '--tsconfig'];

export function protectedSet(config: GuardConfig, projectDir: string, home: string, git: Git): Protected {
  const scripts: ProtectedScript[] = [];
  const packageScripts: Protected['packageScripts'] = [];
  for (const c of config.protectedCommands) {
    if (c.kind === 'node-script') {
      scripts.push({ path: normalize(join(projectDir, c.path)), firstArg: c.firstArg, label: c.path + (c.firstArg === undefined ? '' : ` ${c.firstArg}`) });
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

/** The script file a runner command executes, with the arguments after it. */
function scriptOf(cmd: Cmd): { path: string | null; word: RWord; args: RWord[] } | null {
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
      if (NODE_VALUES.includes(a.text)) i++;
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
