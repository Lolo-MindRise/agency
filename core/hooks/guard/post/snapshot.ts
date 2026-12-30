// The state of a project that the post-check compares: protected files (R3), guarded files
// (D17) and the supply-chain settings of every checkout (N2). It only reads files and never
// runs git, because it is collected twice per call.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { agentFilesBelow, CLAUDE_DIR, CLAUDE_OWN, regenerable } from '../agentfiles.ts';
import { loadConfig } from '../config.ts';
import { npmrcLines, SUPPLY_CHAIN_FIELDS, VERSION_FIELDS } from '../rules/edits.ts';
import { includedFiles, supplyChainLines, WORKSPACE_FILES } from '../rules/settings.ts';
import { workspaceDirs } from '../shell/pm.ts';

/** Raise it when the format changes: a state of another version is not compared. */
const VERSION = 2;

export type SupplyKind = 'yaml' | 'npmrc' | 'manifest' | 'whole';

export interface Supply {
  kind: SupplyKind;
  /** One `setting<TAB>hash` per supply-chain setting. Values can hold tokens, so only hashes are kept. */
  entries: string[];
  /** The manifest cannot be parsed: 'kept' has the entries it had before, 'unknown' has none. */
  broken?: 'kept' | 'unknown';
}

/** Where main is: the repository and the plain protected branches that guard.json names. */
export interface Upstream {
  repo: string;
  branches: string[];
}

export interface ProjectState {
  v: number;
  /** Null when guard.json cannot be read. */
  upstream: Upstream | null;
  /** The main checkout first, then the worktrees. */
  roots: string[];
  /** path -> fingerprint, for the files that nothing but Manuel changes. */
  protected: Record<string, string>;
  guarded: Record<string, string>;
  supply: Record<string, Supply>;
  /** Each settings.local.json as entries like those of Supply; null when it is not valid. */
  local: Record<string, string[] | null>;
}

export const LOCAL_SETTINGS = 'settings.local.json';
const RUNTIME = ['.nvmrc', '.node-version', '.tool-versions'];
const GUARDED_DIRS = [join('.github', 'workflows'), join('tests', 'policy')];
const GUARDED_FILES = ['approved-exceptions.json', ...RUNTIME];
const WHOLE_FILES = ['.pnpmfile.cjs', '.pnpmfile.mjs', 'package.yaml', 'package.json5'];
const HASH_LIMIT = 8 * 1024 * 1024;

export function hash(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex').slice(0, 32);
}

function read(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/** A checkout still in place: a folder with its own .git. */
export function isCheckout(dir: string): boolean {
  try {
    lstatSync(join(dir, '.git'));
    return true;
  } catch {
    return false;
  }
}

/** The .git folder that every checkout of the project shares. */
export function commonGitDir(projectDir: string): string {
  const dotGit = join(projectDir, '.git');
  const link = /^gitdir:\s*(.+)$/m.exec(read(dotGit) ?? '')?.[1];
  if (link === undefined) return dotGit;
  const own = resolve(projectDir, link.trim());
  const common = read(join(own, 'commondir'));
  return common === null ? own : resolve(own, common.trim());
}

/** The project's worktrees, as git lists them in .git/worktrees. */
export function worktreesOf(projectDir: string): string[] {
  const base = join(commonGitDir(projectDir), 'worktrees');
  const out: string[] = [];
  for (const name of list(base)) {
    const link = read(join(base, name, 'gitdir'));
    if (link === null) continue;
    const root = dirname(resolve(base, name, link.trim()));
    if (root !== projectDir && isCheckout(root)) out.push(root);
  }
  return out;
}

/**
 * What a file is, in a short text; null for what counts as absent. The sandbox puts empty
 * files, /dev/null and empty folders at protected paths while a command runs.
 */
function fingerprint(path: string): string | null {
  try {
    const st = statSync(path);
    if (!st.isFile() || st.size === 0) return null;
    const mode = (st.mode & 0o111) === 0 ? '-' : 'x';
    if (st.size > HASH_LIMIT) return `f:${mode}:size ${String(st.size)} ${String(st.mtimeMs)}`;
    return `f:${mode}:${hash(readFileSync(path))}`;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? '';
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : `unreadable ${code}`;
  }
}

/** The fingerprint of a file with this content, as git keeps it. */
export function sameContent(print: string, content: Buffer): boolean {
  return /^f:[-x]:/.test(print) && print.slice(4) === hash(content);
}

/** Adds every file at or below path. A link counts both as itself and as what it leads to. */
function walk(path: string, out: Record<string, string>, skip?: ReadonlySet<string>, seen: readonly string[] = []): void {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return;
  }
  let dir = st.isDirectory();
  if (st.isSymbolicLink()) {
    let real = '';
    try {
      real = realpathSync(path);
      dir = statSync(real).isDirectory();
    } catch {
      // leads nowhere
    }
    out[path] = `link ${readlinkSync(path)} ${fingerprint(path) ?? ''}`;
    if (!dir || seen.includes(real)) return;
    seen = [...seen, real];
  } else if (!dir) {
    const f = fingerprint(path);
    if (f !== null) out[path] = f;
    return;
  }
  for (const name of list(path)) if (skip?.has(name) !== true) walk(join(path, name), out, undefined, seen);
}

/**
 * .git/config without the lines that only say where a branch comes from. Manuel sets
 * upstreams, and editors note things there, while agents work. A remote that is not one of
 * the file's own could send a push elsewhere, so that line stays. A core.hooksPath that
 * names the hooks folder git uses anyway (hooksDir) changes nothing either: tools that create
 * worktrees may write it.
 */
export function gitConfigCore(text: string, hooksDir = ''): string {
  const lines = text.split('\n');
  const remotes = new Set(['.', ...lines.map((l) => /^\s*\[remote "([\w.-]+)"\]\s*$/.exec(l)?.[1])]);
  const out: string[] = [];
  let branch: string | null = null;
  let continued = false;
  for (const line of lines) {
    const wasContinued = continued;
    continued = /(^|[^\\])(\\\\)*\\$/.test(line);
    if (!wasContinued && !continued) {
      if (/^\s*([#;].*)?$/.test(line)) continue;
      if (hooksDir !== '' && /^\s*hookspath\s*=\s*(.*?)\s*$/i.exec(line)?.[1] === hooksDir) continue;
      const header = /^\s*\[branch "([^"\\]+)"\]\s*$/.exec(line);
      if (header !== null) {
        branch = header[1] ?? '';
        continue;
      }
      if (branch !== null) {
        const remote = /^\s*remote\s*=\s*([\w.-]+)\s*$/i.exec(line);
        if (remote !== null && remotes.has(remote[1])) continue;
        if (/^\s*merge\s*=\s*refs\/heads\/[^\s"\\#;]+\s*$/i.test(line)) continue;
        if (/^\s*rebase\s*=\s*(true|false|merges)\s*$/i.test(line)) continue;
        if (/^\s*(description|(vscode|github|gh|gk)-[\w-]+)\s*=/i.test(line)) continue;
      }
    }
    if (/^\s*\[/.test(line)) branch = null;
    out.push(branch === null ? line.trim() : `[branch ${branch}] ${line.trim()}`);
  }
  return out.join('\n');
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** JSON with the keys in order, so that only a change of content changes it. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (isRecord(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

const entry = (key: string, value: string): string => `${key.replaceAll('\t', ' ').slice(0, 200)}\t${hash(value)}`;

/**
 * The settings in a settings.local.json, each with a text that names it: a permission rule in
 * full, and only the name of a variable or a hook, whose value can be a secret. A hook event
 * is one setting, because its parts mean something only together. Null when it is not valid.
 */
export function localLines(text: string): { entry: string; label: string }[] | null {
  let v: unknown;
  try {
    v = JSON.parse(text.trim() === '' ? '{}' : text);
  } catch {
    return null;
  }
  if (!isRecord(v)) return null;
  const out: { entry: string; label: string }[] = [];
  const add = (key: string, value: unknown): void => {
    const shown = key.startsWith('permissions.') && typeof value === 'string' ? ` ${JSON.stringify(value).slice(0, 200)}` : '';
    out.push({ entry: entry(key, stable(value)), label: key.slice(0, 200) + shown });
  };
  for (const [k, value] of Object.entries(v)) {
    if (!['permissions', 'env', 'hooks', 'sandbox'].includes(k) || !isRecord(value)) {
      add(k, value);
      continue;
    }
    for (const [name, x] of Object.entries(value)) {
      if (k === 'permissions' && Array.isArray(x)) for (const rule of x as unknown[]) add(`${k}.${name}`, rule);
      else add(`${k}.${name}`, x);
    }
  }
  return out;
}

/** The setting an entry belongs to, for messages. */
export function settingOf(e: string): string {
  return e.slice(0, e.indexOf('\t'));
}

/** Every value in a manifest field with the path that leads to it, so that two overrides are two entries. */
function leaves(v: unknown, path: string, out: string[]): void {
  if (Array.isArray(v) && v.length > 0) for (const x of v as unknown[]) leaves(x, `${path}[]`, out);
  else if (isRecord(v) && Object.keys(v).length > 0) for (const k of Object.keys(v)) leaves(v[k], `${path}.${k}`, out);
  else out.push(entry(path, stable(v)));
}

function manifest(text: string): string[] | null {
  if (text.trim() === '') return [];
  try {
    const v = JSON.parse(text) as unknown;
    if (!isRecord(v)) return null;
    const out: string[] = [];
    for (const f of [...SUPPLY_CHAIN_FIELDS, ...VERSION_FIELDS]) if (v[f] !== undefined) leaves(v[f], f, out);
    return out;
  } catch {
    return null;
  }
}

/** Both versions of a file that a merge left with conflict markers; otherwise the file. */
function sides(text: string): string[] {
  if (!/^<{7}( |$)/m.test(text)) return [text];
  const ours: string[] = [];
  const theirs: string[] = [];
  let at: 'both' | 'ours' | 'base' | 'theirs' = 'both';
  for (const line of text.split('\n')) {
    if (/^<{7}( |$)/.test(line)) at = 'ours';
    else if (at !== 'both' && /^\|{7}( |$)/.test(line)) at = 'base';
    else if (at !== 'both' && /^={7}$/.test(line)) at = 'theirs';
    else if (at !== 'both' && /^>{7}( |$)/.test(line)) at = 'both';
    else {
      if (at === 'both' || at === 'ours') ours.push(line);
      if (at === 'both' || at === 'theirs') theirs.push(line);
    }
  }
  return [ours.join('\n'), theirs.join('\n')];
}

/** The supply-chain entries of a file's text, or null when a manifest cannot be parsed. */
export function entriesOf(kind: SupplyKind, text: string): string[] | null {
  if (kind === 'whole') return text === '' ? [] : [entry('the file', text)];
  const all = sides(text).map((side) => {
    if (kind === 'manifest') return manifest(side);
    if (kind === 'yaml') return supplyChainLines(side).map((l) => entry(l.key, l.line));
    return npmrcLines(side).map((l) => entry(l.slice(0, Math.max(0, l.indexOf('='))), l));
  });
  const [ours, theirs] = all;
  if (ours === undefined || ours === null || theirs === null) return null;
  return [...ours, ...(theirs ?? []).filter((e) => !ours.includes(e))].sort();
}

function addSupply(path: string, kind: SupplyKind, state: ProjectState, before: ProjectState | null): void {
  const text = read(path);
  if (text === null || (text === '' && kind === 'whole')) return;
  const entries = entriesOf(kind, text);
  if (entries !== null) {
    state.supply[path] = { kind, entries };
    return;
  }
  // An edit can leave a manifest invalid for a moment. What it held then counts until it can be read.
  const known = before?.supply[path];
  state.supply[path] = known === undefined || known.broken === 'unknown'
    ? { kind, entries: [], broken: 'unknown' }
    : { kind, entries: known.entries, broken: 'kept' };
}

function addCheckout(root: string, main: boolean, state: ProjectState, before: ProjectState | null, patterns: readonly string[]): void {
  const claude = join(root, CLAUDE_DIR);
  if (main) {
    for (const f of list(claude)) if (/^settings.*\.json$/.test(f)) walk(join(claude, f), state.protected);
    for (const d of ['hooks', 'agency']) walk(join(claude, d), state.protected);
  } else walk(claude, state.protected, CLAUDE_OWN);
  // Below the root everything counts, skills and agents too: the sandbox does not protect those folders.
  const skip = regenerable(patterns, root);
  const others = new Set(state.roots);
  const below = agentFilesBelow(root, false, (p) => others.has(p) || skip(p));
  for (const path of below) walk(path, state.protected, CLAUDE_OWN);
  for (const local of [claude, ...below].map((d) => join(d, LOCAL_SETTINGS))) {
    if (state.protected[local] === undefined) continue;
    const text = read(local);
    state.local[local] = text === null ? null : (localLines(text)?.map((l) => l.entry).sort() ?? null);
  }
  for (const d of GUARDED_DIRS) walk(join(root, d), state.guarded);
  for (const f of GUARDED_FILES) walk(join(root, f), state.guarded);
  for (const dir of workspaceDirs(root)) {
    addSupply(join(dir, 'package.json'), 'manifest', state, before);
    addSupply(join(dir, '.npmrc'), 'npmrc', state, before);
    for (const f of WHOLE_FILES) addSupply(join(dir, f), 'whole', state, before);
  }
  const settings = WORKSPACE_FILES.map((f) => join(root, f));
  for (let i = 0; i < settings.length && i < 50; i++) {
    const path = settings[i] ?? '';
    const text = read(path);
    if (text === null) continue;
    addSupply(path, 'yaml', state, before);
    for (const f of includedFiles(text, dirname(path))) if (!settings.includes(f)) settings.push(f);
  }
}

/** Reads the project's state. `before` is an earlier one, for what cannot be read or listed now. */
export function collect(projectDir: string, before: ProjectState | null = null): ProjectState {
  const worktrees = new Set(worktreesOf(projectDir));
  // A worktree that git no longer lists but that is still there is still compared.
  for (const r of before?.roots.slice(1) ?? []) if (isCheckout(r)) worktrees.add(r);
  const loaded = loadConfig(projectDir);
  const upstream = loaded.ok ? { repo: loaded.config.githubRepo, branches: loaded.config.protectedBranches.filter((b) => !/[*?]/.test(b)) } : null;
  const state: ProjectState = { v: VERSION, upstream, roots: [projectDir, ...[...worktrees].sort()], protected: {}, guarded: {}, supply: {}, local: {} };
  const git = commonGitDir(projectDir);
  for (const f of ['config', 'config.worktree']) {
    const text = read(join(git, f));
    if (text !== null && text !== '') state.protected[join(git, f)] = `config ${hash(gitConfigCore(text, join(git, 'hooks')))}`;
  }
  const hooks: Record<string, string> = {};
  walk(join(git, 'hooks'), hooks);
  // git never runs its samples.
  for (const [p, f] of Object.entries(hooks)) if (!basename(p).endsWith('.sample')) state.protected[p] = f;
  // An install must never look like a change of agent files, whatever guard.json says.
  const patterns = ['node_modules', ...(loaded.ok ? loaded.config.regenerablePaths : [])];
  state.roots.forEach((r, i) => addCheckout(r, i === 0, state, before, patterns));
  return state;
}

/** A stored state, if it can be compared with one collected now. */
export function usable(state: ProjectState | null): ProjectState | null {
  return state?.v === VERSION ? state : null;
}
