// Package managers: their command lines and the workspace packages a command reaches.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { npmCommand, npxCommandAt, readNpm } from './npm.ts';
import { parsePnpm, type Selection } from './pnpm.ts';
import { lit, readArgs, type OptSpec, type ReadOpt, type RWord } from './words.ts';

/** Other names of the same program: pnpm installs pn and pnx next to pnpm and pnpx. */
const ALIASES: Readonly<Record<string, string>> = { yarnpkg: 'yarn', pn: 'pnpm', pnx: 'pnpx' };

export const PM_NAMES: ReadonlySet<string> = new Set([
  'pnpm', 'npm', 'yarn', 'bun', 'npx', 'pnpx', 'bunx', 'corepack', ...Object.keys(ALIASES),
]);

/** The package manager a command name runs (pn → pnpm). */
export function pmOf(name: string): string {
  return Object.hasOwn(ALIASES, name) ? (ALIASES[name] ?? name) : name;
}

/**
 * The options yarn, bun and corepack read before their command word and before a script
 * name (npm and pnpm have their own parsers, npm.ts and pnpm.ts). An option that is not
 * here asks: its value would be read as the command.
 */
const SPECS: Record<string, OptSpec> = {
  yarn: {
    values: [
      '--cwd', '--registry', '--modules-folder', '--preferred-cache-folder', '--cache-folder', '--network-concurrency',
      '--network-timeout', '--mutex', '--proxy', '--https-proxy', '--use-yarnrc', '--global-folder', '--link-folder', '--otp',
      '--tag', '--access', '--require',
    ],
    optional: ['--emoji', '--production', '--prod', '--scripts-prepend-node-path', '--inspect', '--inspect-brk'],
    flags: [
      '-v', '--version', '-h', '--help', '--no-default-rc', '--verbose', '--offline', '--prefer-offline', '--enable-pnp',
      '--pnp', '--disable-pnp', '--strict-semver', '--json', '--ignore-scripts', '--har', '--ignore-platform',
      '--ignore-engines', '--ignore-optional', '--force', '--skip-integrity-check', '--check-files', '--no-bin-links',
      '--link-duplicates', '--flat', '--no-lockfile', '--pure-lockfile', '--frozen-lockfile', '--immutable',
      '--update-checksums', '--no-node-version-check', '--focus', '-s', '--silent', '--no-progress', '--non-interactive',
      '--no-emoji', '-T', '--top-level', '-B', '--binaries-only', '-q', '--quiet',
    ],
  },
  bun: {
    values: [
      '--cwd', '--filter', '-F', '--registry', '-c', '--config', '--backend', '--cache-dir', '-r', '--preload', '--require',
      '--import', '-e', '--eval', '-p', '--print', '--port', '--env-file', '--tsconfig-override', '-d', '--define', '-l',
      '--loader', '--conditions', '--main-fields', '--shell', '--elide-lines',
    ],
    optional: ['--inspect', '--inspect-wait', '--inspect-brk', '--install'],
    flags: [
      '-v', '--version', '--revision', '-h', '--help', '--watch', '--hot', '--smol', '-b', '--bun', '--silent', '--if-present',
      '--no-install', '-i', '--no-clear-screen', '--no-deprecation', '--prefer-offline', '--prefer-latest', '--workspaces',
      '--parallel', '--sequential', '--no-exit-on-error',
    ],
  },
  bunx: { values: ['--package', '-p'], flags: ['--bun', '--silent', '--verbose', '--no-install', '--version', '--help', '-h'] },
  corepack: { values: [], flags: ['-h', '--help', '-v', '--version'] },
};

/** Commands whose next word is a script, a program or a workspace: options before it matter too. */
const TAKES_WORD: ReadonlySet<string> = new Set(['run', 'run-script', 'exec', 'x', 'dlx', 'workspace', 'workspaces', 'node']);

export interface PmInv {
  pm: string;
  /** The command the word stands for (npm publis is publish), or null. */
  command: string | null;
  /** The package manager's options, wherever they are on the line. */
  opts: ReadOpt[];
  /** An option the guard does not know, at a place where it could hide the next word. */
  unknown: RWord | null;
  /** For run, exec and the like: the script or program and every word after it. */
  inner: RWord[];
  positional: RWord[];
  sub: RWord | null;
  /** Index of the subcommand in the argument list, or args.length. */
  subIndex: number;
  filters: RWord[];
  dir: RWord | null;
  recursive: boolean;
  workspaceRoot: boolean;
  /** --include-workspace-root: a recursive run also covers the root. */
  includeRoot: boolean;
}

export function parsePm(name: string, args: readonly RWord[]): PmInv {
  const pm = pmOf(name);
  if (pm === 'pnpm') return parsePnpm(args);
  if (pm === 'pnpx') return parsePnpm([lit('dlx'), ...args]);
  const inv: PmInv = {
    pm, command: null, opts: [], unknown: null, inner: [], positional: [], sub: null, subIndex: args.length, filters: [], dir: null,
    recursive: false, workspaceRoot: false, includeRoot: false,
  };
  if (pm === 'npm') npmLine(inv, args);
  else if (pm === 'npx') {
    const at = npxCommandAt(args);
    const own = readNpm(args.slice(0, at));
    inv.opts = own.opts;
    inv.unknown = own.unknown[0]?.word ?? null;
    inv.positional = [...own.positional, ...args.slice(args[at]?.text === '--' ? at + 1 : at)];
  } else otherLine(inv, args, SPECS[pm] ?? { values: [], flags: [] });
  for (const { key, value } of inv.opts) {
    if (value !== null && ['--filter', '-F', '--workspace'].includes(key)) inv.filters.push(value);
    if (value !== null && ['--prefix', '--cwd'].includes(key)) inv.dir = value;
    if (key === '--workspaces' && value?.text !== 'false') inv.recursive = true;
  }
  return inv;
}

function npmLine(inv: PmInv, args: readonly RWord[]): void {
  const line = readNpm(args);
  inv.opts = line.opts;
  inv.positional = line.positional;
  inv.sub = line.positional[0] ?? null;
  inv.subIndex = line.at[0] ?? args.length;
  inv.command = inv.sub === null || inv.sub.dynamic ? null : npmCommand(inv.sub.text);
  const second = line.at[1] ?? args.length;
  if (inv.command === 'run' || inv.command === 'exec') {
    // The words npm itself would drop are kept: more to check, never less.
    const words = args.slice(second);
    const dd = words.findIndex((w) => w.text === '--');
    inv.inner = dd < 0 ? words : [...words.slice(0, dd), ...words.slice(dd + 1)];
  }
  const end = inv.inner.length > 0 ? second : inv.subIndex;
  inv.unknown = line.unknown.find((u) => u.at < end)?.word ?? null;
}

function otherLine(inv: PmInv, args: readonly RWord[], spec: OptSpec): void {
  const before = readArgs(args, spec, 'pflag', true);
  inv.opts = before.opts;
  inv.unknown = before.unknown;
  inv.sub = before.positional[0] ?? null;
  inv.subIndex = before.at[0] ?? args.length;
  if (inv.sub === null) return;
  inv.command = inv.sub.dynamic ? null : inv.sub.text;
  const rest = args.slice(inv.subIndex + 1);
  const after = readArgs(rest, spec, 'pflag');
  inv.opts = [...inv.opts, ...after.opts];
  inv.positional = [inv.sub, ...after.positional];
  if (inv.command === null || !TAKES_WORD.has(inv.command)) return;
  const inner = readArgs(rest, spec, 'pflag', true);
  inv.inner = inner.positional;
  inv.unknown ??= inner.unknown;
}

export interface Pkg {
  dir: string;
  name: string | null;
  scripts: Record<string, string>;
  json: Record<string, unknown> | null;
}

const pkgCache = new Map<string, Pkg | null>();

export function readPkg(dir: string): Pkg | null {
  const cached = pkgCache.get(dir);
  if (cached !== undefined) return cached;
  let pkg: Pkg | null = null;
  try {
    const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as unknown;
    if (typeof json === 'object' && json !== null && !Array.isArray(json)) {
      const o = json as Record<string, unknown>;
      const scripts: Record<string, string> = {};
      if (typeof o.scripts === 'object' && o.scripts !== null) {
        for (const [k, v] of Object.entries(o.scripts)) if (typeof v === 'string') scripts[k] = v;
      }
      pkg = { dir, name: typeof o.name === 'string' ? o.name : null, scripts, json: o };
    }
  } catch {
    pkg = null;
  }
  pkgCache.set(dir, pkg);
  return pkg;
}

export function nearestPkgDir(start: string): string | null {
  for (let d = start; ; d = dirname(d)) {
    if (existsSync(join(d, 'package.json'))) return d;
    if (dirname(d) === d) return null;
  }
}

/** The workspace patterns npm, yarn and bun read from package.json. */
function packageWorkspaces(dir: string): string[] {
  const field = existsSync(join(dir, 'package.json')) ? readPkg(dir)?.json?.workspaces : undefined;
  const list: unknown = Array.isArray(field) ? field : typeof field === 'object' && field !== null ? (field as { packages?: unknown }).packages : undefined;
  return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : [];
}

function workspaceRoot(start: string): string | null {
  for (let d = start; ; d = dirname(d)) {
    if (existsSync(join(d, 'pnpm-workspace.yaml')) || packageWorkspaces(d).length > 0) return d;
    if (dirname(d) === d) return null;
  }
}

function workspacePatterns(root: string): string[] {
  const out: string[] = packageWorkspaces(root);
  try {
    const text = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');
    let inPackages = false;
    for (const line of text.split('\n')) {
      if (/^packages\s*:/.test(line)) {
        inPackages = true;
        continue;
      }
      if (inPackages) {
        // YAML lets the list start in the same column as its key.
        const m = /^\s*-\s*["']?([^"'#]+?)["']?\s*(#.*)?$/.exec(line);
        if (m !== null && m[1] !== undefined) out.push(m[1]);
        else if (/^\S/.test(line)) inPackages = false;
      }
    }
  } catch {
    // no workspace file
  }
  return out;
}

function expand(root: string, pattern: string): string[] {
  return expandAll(root, pattern).filter((d) => existsSync(join(d, 'package.json')));
}

/** Every folder a workspace pattern names, with or without a package.json that can be read. */
export function workspaceDirs(root: string): string[] {
  return [...new Set([root, ...workspacePatterns(root).flatMap((p) => expandAll(root, p))])];
}

/** Whether a folder is the workspace's root or a package that it lists and does not leave out again. */
export function inWorkspace(root: string, dir: string): boolean {
  if (dir === root) return true;
  const out = workspacePatterns(root).filter((p) => p.startsWith('!')).flatMap((p) => expandAll(root, p.slice(1)));
  return !out.includes(dir) && workspaceDirs(root).includes(dir);
}

function expandAll(root: string, pattern: string): string[] {
  if (pattern.startsWith('!')) return [];
  const segs = pattern.replace(/\/+$/, '').split('/');
  let dirs = [root];
  for (const seg of segs) {
    const next: string[] = [];
    for (const d of dirs) {
      if (seg === '**') next.push(d, ...subdirs(d, 3));
      else if (seg.includes('*')) {
        const re = new RegExp(`^${seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`);
        next.push(...subdirs(d, 0).filter((s) => re.test(basename(s))));
      } else next.push(join(d, seg));
    }
    dirs = next;
  }
  return dirs;
}

function subdirs(dir: string, depth: number): string[] {
  const out: string[] = [];
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e === 'node_modules' || e.startsWith('.')) continue;
    const p = join(dir, e);
    try {
      if (!statSync(p).isDirectory()) continue;
    } catch {
      continue;
    }
    out.push(p);
    if (depth > 0) out.push(...subdirs(p, depth - 1));
  }
  return out;
}

/**
 * True unless pnpm leaves the workspace root out of recursive runs. pnpm includes it only
 * when includeWorkspaceRoot (pnpm-workspace.yaml) or include-workspace-root (.npmrc) is
 * true; a settings file that exists but cannot be read counts as including it.
 */
function rootInRecursive(root: string): boolean {
  const read = (file: string): string | null => {
    const p = join(root, file);
    if (!existsSync(p)) return '';
    try {
      return readFileSync(p, 'utf8');
    } catch {
      return null;
    }
  };
  const yaml = read('pnpm-workspace.yaml');
  const npmrc = read('.npmrc');
  if (yaml === null || npmrc === null) return true;
  return /^includeWorkspaceRoot\s*:\s*["']?true/m.test(yaml) || /^\s*include-workspace-root\s*=\s*["']?true/m.test(npmrc);
}

/** The workspace's packages. With withRoot false, the root is left out as pnpm -r does. */
export function workspacePackages(start: string, withRoot = true): Pkg[] {
  const ws = workspaceRoot(start);
  const root = ws ?? nearestPkgDir(start);
  if (root === null) return [];
  const dirs = new Set<string>(withRoot || ws === null || rootInRecursive(root) ? [root] : []);
  for (const p of workspacePatterns(root)) for (const d of expand(root, p)) dirs.add(d);
  return [...dirs].map(readPkg).filter((p): p is Pkg => p !== null);
}

/** The packages a command runs in: its filters, -C/--dir, -r, or the nearest package. */
export function selectPackages(inv: Selection, cwd: string | null): Pkg[] | null {
  if (cwd === null && (inv.dir === null || !isAbsolute(inv.dir.text))) return null;
  if (inv.dir?.dynamic === true) return null;
  const base = inv.dir === null ? (cwd ?? '/') : resolve(cwd ?? '/', inv.dir.text);
  if (inv.filters.length > 0 || inv.recursive) {
    // A filter can still name the root (its name or "."); a bare -r follows pnpm's default.
    if (inv.filters.length === 0) return workspacePackages(base, inv.includeRoot);
    const all = workspacePackages(base);
    const picked = new Set<Pkg>();
    for (const f of inv.filters) {
      // foo... and ...foo also select dependencies and dependents, which are not worked out here.
      if (f.dynamic || f.text.includes('...')) return all;
      const t = f.text.replace(/^!/, '').replace(/^\{(.*)\}$/, '$1');
      const byPath = t.startsWith('.') || t.startsWith('/');
      const re = new RegExp(`^${t.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`);
      const matches = all.filter((p) => (byPath ? p.dir === resolve(base, t) : p.name !== null && re.test(p.name)));
      if (matches.length === 0 || f.text.startsWith('!')) return all;
      for (const m of matches) picked.add(m);
    }
    return [...picked];
  }
  if (inv.workspaceRoot) {
    const root = workspaceRoot(base);
    const pkg = root === null ? null : readPkg(root);
    return pkg === null ? [] : [pkg];
  }
  const near = nearestPkgDir(base);
  const pkg = near === null ? null : readPkg(near);
  return pkg === null ? [] : [pkg];
}
