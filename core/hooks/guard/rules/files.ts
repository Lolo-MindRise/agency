// File writes, from shell commands and from the Write/Edit tools: .claude folders (R3),
// lockfiles (R5), supply-chain config files (N1) and untracked or ignored files (N3).
import { existsSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import type { Cmd } from '../shell/analyze.ts';
import type { Target } from '../shell/effects.ts';
import { literalPrefix } from '../shell/words.ts';
import { isUnder } from '../state.ts';
import { add, checkoutRoots, claudeHit, inProject, isRegenerable, where, type RuleCtx } from './context.ts';

export const LOCKFILES: ReadonlySet<string> = new Set([
  'pnpm-lock.yaml', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'bun.lock', 'bun.lockb',
]);
export const SUPPLY_CHAIN_FILES: ReadonlySet<string> = new Set([
  'pnpm-workspace.yaml', 'pnpm-workspace.yml', '.npmrc', 'package.json', '.yarnrc', '.yarnrc.yml', 'bunfig.toml', '.pnpmfile.cjs', '.pnpmfile.mjs',
]);

function short(ctx: RuleCtx, p: string): string {
  const root = checkoutRoots(ctx).filter((r) => isUnder(p, r)).sort((a, b) => b.length - a.length)[0];
  return root === undefined ? p : relative(ctx.env.projectDir, p) || '.';
}

/** Checks one shell write target against R3, R5, N1 and N3. */
export function checkTarget(t: Target, cmd: Cmd, ctx: RuleCtx): void {
  const at = where(cmd);
  const bulk = t.kind === 'bulk-write' || t.kind === 'bulk-delete';
  if (t.path !== null && claudeHit(t.path, t.recursive || bulk, ctx)) {
    add(ctx, 'G-R3-worktree-claude', 'ask', `${t.how} writes ${short(ctx, t.path)}, inside a .claude folder that holds agent permissions and hooks${at}.`);
  }
  if (t.path !== null && (t.kind === 'overwrite' || t.kind === 'append' || t.kind === 'delete')) {
    const b = basename(t.path);
    if (LOCKFILES.has(b)) {
      add(ctx, 'G-R5-lockfile-edit', 'deny', `${t.how} changes ${short(ctx, t.path)} by hand; lockfiles change only through an approved install${at}.`);
    }
    if (SUPPLY_CHAIN_FILES.has(b)) {
      add(ctx, 'G-N1-shell-write', 'ask', `${t.how} changes ${short(ctx, t.path)}, which holds dependency and supply-chain settings; use the Edit tool so the guard can check the result${at}.`);
    }
  }
  untracked(t, cmd, ctx, at);
}

function untracked(t: Target, cmd: Cmd, ctx: RuleCtx, at: string): void {
  if (t.kind === 'append' || t.kind === 'create') {
    if (t.exact && t.path !== null && !existsSync(t.path)) ctx.state.addCreated(t.path);
    return;
  }
  const ask = (msg: string): void => add(ctx, 'G-N3-untracked', 'ask', msg + at + '.');
  if (t.path === null) {
    if (cmd.cwd === null) ask(`${t.how}: the guard cannot tell which folder this runs in, so it cannot check for untracked files`);
    return;
  }
  const bulk = t.kind === 'bulk-write' || t.kind === 'bulk-delete' || (t.kind === 'delete' && t.recursive);
  const proj = ctx.env.projectDir;
  if (!t.exact) {
    const prefix = literalPrefix(t.path);
    if (!inProject(prefix, ctx) && !isUnder(proj, prefix)) return;
    if (inProject(prefix, ctx) && isRegenerable(prefix, ctx)) return;
    ask(`${t.how} targets ${t.path.startsWith(proj) ? relative(proj, t.path) : t.path}, a name only known at run time, so it may delete or overwrite untracked files`);
    return;
  }
  if (bulk && isUnder(proj, t.path) && t.path !== proj) {
    ask(`${t.how} reaches ${t.path}, which contains the whole project`);
    return;
  }
  if (!inProject(t.path, ctx)) return;
  if (!existsSync(t.path)) {
    if (t.kind === 'overwrite') ctx.state.addCreated(t.path);
    return;
  }
  let isDirectory = false;
  try {
    isDirectory = statSync(t.path).isDirectory();
  } catch {
    return;
  }
  if (isDirectory && !bulk) return;
  const lost = lostFiles(t.path, isDirectory, ctx);
  if (lost.length > 0) {
    const names = lost.slice(0, 3).map((p) => relative(proj, p) || '.').join(', ');
    ask(`${t.how} would ${t.kind === 'overwrite' || t.kind === 'bulk-write' ? 'overwrite' : 'delete'} ${names}${lost.length > 3 ? ` and ${String(lost.length - 3)} more` : ''}, untracked or ignored and not created by the agent in this session; git cannot bring it back`);
  }
}

/** Untracked or ignored files at or under path that are not regenerable or agent-created. */
export function lostFiles(path: string, isDirectory: boolean, ctx: RuleCtx): string[] {
  const root = ctx.git.toplevel(isDirectory ? path : dirname(path));
  if (root === null) return [];
  const rel = relative(root, path);
  const out: string[] = [];
  for (const e of ctx.git.status(root, [rel])) {
    const entry = e.rel.replace(/\/$/, '');
    const abs = isUnder(path, join(root, entry)) ? path : join(root, entry);
    if (ctx.state.wasCreated(abs) || isRegenerable(abs, ctx)) continue;
    out.push(abs);
  }
  return out;
}

/** N3 and R3 for the Write, Edit, MultiEdit and NotebookEdit tools. */
export function checkToolPath(tool: string, path: string, ctx: RuleCtx): void {
  if (claudeHit(path, false, ctx)) {
    add(ctx, 'G-R3-worktree-claude', 'ask', `${tool} writes ${short(ctx, path)}, inside a .claude folder that holds agent permissions and hooks.`);
  }
  if (!existsSync(path)) {
    if (tool === 'Write') ctx.state.addCreated(path);
    return;
  }
  if (!inProject(path, ctx)) return;
  const lost = lostFiles(path, false, ctx);
  if (lost.length > 0) {
    add(ctx, 'G-N3-untracked', 'ask', `${tool} would overwrite ${relative(ctx.env.projectDir, path)}, an untracked or ignored file not created by the agent in this session; git cannot bring it back.`);
  }
}
