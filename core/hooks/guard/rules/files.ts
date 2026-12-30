// File writes, from shell commands and from the Write/Edit tools: .claude folders (R3),
// lockfiles (R5), supply-chain config and runtime files (N1) and untracked or ignored
// files (N3).
import { existsSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import type { Cmd } from '../shell/analyze.ts';
import type { Target } from '../shell/effects.ts';
import { literalPrefix } from '../shell/words.ts';
import { isUnder } from '../state.ts';
import { add, checkoutRoots, claudeHit, inProject, isRegenerable, where, type RuleCtx } from './context.ts';
import { isPnpmGlobalFile, isPnpmSettingsFile } from './settings.ts';

export const LOCKFILES: ReadonlySet<string> = new Set([
  'pnpm-lock.yaml', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'bun.lock', 'bun.lockb',
]);
const SUPPLY_CHAIN_FILES: ReadonlySet<string> = new Set([
  '.npmrc', 'package.json', 'package.yaml', 'package.json5', '.yarnrc', '.yarnrc.yml', 'bunfig.toml', '.pnpmfile.cjs', '.pnpmfile.mjs',
]);

/** Files with dependency or supply-chain settings, in any folder. */
export function isSupplyChainFile(path: string, ctx: RuleCtx): boolean {
  return SUPPLY_CHAIN_FILES.has(basename(path)) || isPnpmGlobalFile(path) || isPnpmSettingsFile(path, checkoutRoots(ctx));
}

/**
 * Files that pick the Node version: the SessionStart hook and CI's setup-node read .nvmrc.
 * Creating, changing or deleting one changes the runtime, so every write asks.
 */
export const RUNTIME_FILES: ReadonlySet<string> = new Set(['.nvmrc', '.node-version', '.tool-versions']);

function runtimeFile(path: string, how: string, ctx: RuleCtx, at: string): void {
  if (!RUNTIME_FILES.has(basename(path)) || !inProject(path, ctx)) return;
  add(ctx, 'G-N1-runtime-file', 'ask', `${how} writes ${short(ctx, path)}, which picks the Node version for sessions and CI. This change needs Manuel: do not retry it with another tool or command${at}.`);
}

/** Starts programs in every session that reads it, so it counts as an agent setting (R3). */
export const MCP_FILE = '.mcp.json';

// Claude Code's own protected paths (permission-modes docs, "Protected directories" and
// "Protected files"). An edit-tool write there gets Claude Code's built-in prompt, which
// takes the place of the guard's ask and hides its reason, so the guard denies instead.
// .claude folders are matched by claudeHit, which leaves worktree contents out.
const PROTECTED_DIRS: ReadonlySet<string> = new Set(['.git', '.vscode', '.idea', '.husky', '.cargo', '.devcontainer', '.yarn', '.mvn']);
const PROTECTED_FILES: ReadonlySet<string> = new Set([
  '.gitconfig', '.gitmodules',
  '.bashrc', '.bash_profile', '.bash_login', '.bash_aliases', '.bash_logout',
  '.zshrc', '.zprofile', '.zshenv', '.zlogin', '.zlogout', '.profile', '.envrc',
  '.npmrc', '.yarnrc', '.yarnrc.yml', '.pnp.cjs', '.pnp.loader.mjs', '.pnpmfile.cjs', 'bunfig.toml', '.bunfig.toml',
  '.bazelrc', '.bazelversion', '.bazeliskrc',
  '.pre-commit-config.yaml', 'lefthook.yml', 'lefthook.yaml', '.lefthook.yml', '.lefthook.yaml',
  'gradle-wrapper.properties', 'maven-wrapper.properties',
  '.devcontainer.json', '.ripgreprc', 'pyrightconfig.json', MCP_FILE, '.claude.json',
]);

/** Why Claude Code protects this path, or null when it does not. */
function protectedByClaudeCode(path: string, ctx: RuleCtx): string | null {
  if (claudeHit(path, false, ctx)) return 'a .claude folder, which holds agent permissions and hooks';
  // Every segment, the last included: a worktree's .git is a file that points git elsewhere.
  const segs = path.split(sep);
  const dir = segs.find((s) => PROTECTED_DIRS.has(s));
  if (dir !== undefined) return `a ${dir} folder`;
  if (segs.some((s, i) => s === '.config' && segs[i + 1] === 'git')) return 'the .config/git folder';
  if (PROTECTED_FILES.has(basename(path))) return `${basename(path)}, a file Claude Code protects`;
  return null;
}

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
  if (t.path !== null && basename(t.path) === MCP_FILE && inProject(t.path, ctx)) {
    add(ctx, 'G-R3-worktree-claude', 'ask', `${t.how} writes ${short(ctx, t.path)}, which names programs that Claude Code starts as MCP servers${at}.`);
  }
  if (t.path !== null && (t.kind === 'overwrite' || t.kind === 'append' || t.kind === 'delete')) {
    const b = basename(t.path);
    if (LOCKFILES.has(b)) {
      add(ctx, 'G-R5-lockfile-edit', 'deny', `${t.how} changes ${short(ctx, t.path)} by hand; lockfiles change only through an approved install${at}.`);
    }
    if (isSupplyChainFile(t.path, ctx)) {
      add(ctx, 'G-N1-shell-write', 'ask', `${t.how} changes ${short(ctx, t.path)}, which holds dependency and supply-chain settings. This change needs Manuel: do not retry it with another tool or command${at}.`);
    }
  }
  if (t.path !== null && !bulk) runtimeFile(t.path, t.how, ctx, at);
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
    ask(`${t.how}: the guard cannot look at ${relative(proj, t.path)}, so it cannot check for untracked files`);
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
  const why = protectedByClaudeCode(path, ctx);
  if (why !== null) {
    add(
      ctx,
      'G-R3-protected-edit',
      'deny',
      `${tool} writes ${short(ctx, path)}, inside ${why}. Claude Code's own prompt for protected paths would hide the guard's reason, so edit tools are denied there: ask Manuel.`,
    );
  }
  runtimeFile(path, tool, ctx, '');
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
