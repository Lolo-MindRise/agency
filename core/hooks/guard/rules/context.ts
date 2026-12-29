// What every rule receives, and small helpers shared between rules.
import { existsSync } from 'node:fs';
import { dirname, relative, sep } from 'node:path';
import { globToRegExp, matchesBranch, type GuardConfig } from '../config.ts';
import type { Git } from '../git.ts';
import type { GitHub } from '../post/github.ts';
import type { InstallRun } from '../post/store.ts';
import type { Cmd } from '../shell/analyze.ts';
import { isUnder, type SessionState } from '../state.ts';
import type { Decision, Finding, GuardEnv } from '../types.ts';

export interface RuleCtx {
  env: GuardEnv;
  config: GuardConfig;
  git: Git;
  github: GitHub;
  state: SessionState;
  /** Supply-chain warnings that Manuel has not acknowledged, and the command that runs the guard's cli. */
  supplyWarnings: readonly string[];
  cli: string;
  /** The folder the tool call runs in (the hook's cwd). */
  cwd: string;
  /** The states of an install that Manuel approved, and the lists behind the prompts (D29). */
  installs: { approved(print: string): boolean; keepList(text: string): string };
  /** The permission mode is one where a person answers what the guard asks. */
  person: boolean;
  /** Set when the call installs: what to look at when it has ended. */
  install: InstallRun | null;
  out: Finding[];
}

export function add(ctx: RuleCtx, rule: string, decision: Decision, message: string): void {
  ctx.out.push({ rule, decision, message });
}

export function where(cmd: Cmd): string {
  return cmd.via === '' ? '' : ` (reached through ${cmd.via.replace(/ → $/, '')})`;
}

export function isProtectedBranch(ctx: RuleCtx, branch: string): boolean {
  return matchesBranch(branch, ctx.config.protectedBranches);
}

export interface BranchInfo {
  root: string | null;
  /** False when an earlier command on the line may have switched branches. */
  known: boolean;
  /** The checked-out branch, or null when HEAD is detached or there is no repository. */
  branch: string | null;
}

export function branchAt(cmd: Cmd, cwd: string | null, ctx: RuleCtx): BranchInfo {
  if (cwd === null) return { root: null, known: false, branch: null };
  const root = ctx.git.toplevel(cwd);
  if (root === null) return { root: null, known: true, branch: null };
  if (cmd.branchChanged.has(root) || cmd.branchChanged.has('?')) return { root, known: false, branch: null };
  return { root, known: true, branch: ctx.git.headBranch(root) };
}

/** Every checkout of the project: the main folder and its worktrees. */
export function checkoutRoots(ctx: RuleCtx): string[] {
  return ctx.git.worktreeRoots(ctx.env.projectDir);
}

export function inProject(path: string, ctx: RuleCtx): boolean {
  return checkoutRoots(ctx).some((r) => isUnder(path, r));
}

/** True when a path (or, for recursive writes, something below it) is in a .claude folder. */
export function claudeHit(path: string, recursive: boolean, ctx: RuleCtx): boolean {
  const proj = ctx.env.projectDir;
  const roots = checkoutRoots(ctx);
  const wtPrefix = `${proj}${sep}.claude${sep}worktrees${sep}`;
  let rest: string;
  let isWorktreeRoot = false;
  if (path.startsWith(wtPrefix)) {
    const after = path.slice(wtPrefix.length);
    const slash = after.indexOf(sep);
    rest = slash < 0 ? '' : after.slice(slash);
    isWorktreeRoot = slash < 0;
  } else {
    const root = roots.filter((r) => isUnder(path, r)).sort((a, b) => b.length - a.length)[0];
    if (root === undefined) {
      return recursive && roots.some((r) => isUnder(r, path));
    }
    rest = path.slice(root.length);
    isWorktreeRoot = rest === '';
  }
  if (rest === `${sep}.claude` || rest.startsWith(`${sep}.claude${sep}`)) return true;
  if (!recursive) return false;
  return isWorktreeRoot || path === `${proj}${sep}.claude` || path === `${proj}${sep}.claude${sep}worktrees` || roots.some((r) => isUnder(r, path));
}

/** True for paths config.regenerablePaths names (node_modules, dist, ...). */
export function isRegenerable(path: string, ctx: RuleCtx): boolean {
  const root = checkoutRoots(ctx).filter((r) => isUnder(path, r)).sort((a, b) => b.length - a.length)[0];
  if (root === undefined) return false;
  const rel = relative(root, path);
  if (rel === '') return false;
  const segs = rel.split(sep);
  return ctx.config.regenerablePaths.some((p) => {
    if (p.includes('/')) return rel === p || rel.startsWith(`${p}/`);
    const re = globToRegExp(p);
    return segs.some((s) => re.test(s));
  });
}

export function nearestExisting(path: string): string {
  let p = path;
  while (!existsSync(p) && dirname(p) !== p) p = dirname(p);
  return p;
}
