// Package managers: their command lines and the workspace packages a command reaches.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { parsePnpm, type Selection } from './pnpm.ts';
import type { RWord } from './words.ts';

/** Other names of the same program: pnpm installs pn and pnx next to pnpm and pnpx. */
const ALIASES: Readonly<Record<string, string>> = { yarnpkg: 'yarn', pn: 'pnpm', pnx: 'pnpx' };

export const PM_NAMES: ReadonlySet<string> = new Set([
  'pnpm', 'npm', 'yarn', 'bun', 'npx', 'pnpx', 'bunx', 'corepack', ...Object.keys(ALIASES),
]);

/** The package manager a command name runs (pn → pnpm). */
export function pmOf(name: string): string {
  return Object.hasOwn(ALIASES, name) ? (ALIASES[name] ?? name) : name;
}

/** npm, yarn, bun and the runners; pnpm has its own parser (pnpm.ts). */
const VALUE_OPTIONS: Record<string, readonly string[]> = {
  npm: [
    '--prefix', '-w', '--workspace', '--registry', '--userconfig', '--globalconfig', '--cache', '--loglevel',
    '--tag', '--otp', '--access', '--before', '--omit', '--include', '--install-strategy', '--script-shell',
    '--node-options', '--package', '-L', '--location',
  ],
  yarn: ['--cwd', '--registry', '--modules-folder', '--cache-folder', '--network-timeout', '--mutex'],
  bun: ['--cwd', '--filter', '-F', '--registry', '--config', '-c', '--backend', '--cache-dir', '--preload', '-r'],
  npx: ['--package', '-p', '--registry'],
  pnpx: ['--package'],
  bunx: ['--package', '-p'],
  corepack: [],
};

export interface PmInv {
  pm: string;
  /** All option words, anywhere on the line (values included after their flag). */
  options: RWord[];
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
  const values = VALUE_OPTIONS[pm] ?? [];
  const inv: PmInv = {
    pm, options: [], positional: [], sub: null, subIndex: args.length, filters: [], dir: null,
    recursive: false, workspaceRoot: false, includeRoot: false,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === undefined) break;
    const t = a.text;
    if (t === '--') {
      inv.positional.push(...args.slice(i + 1));
      break;
    }
    if (t.startsWith('-') && t.length > 1 && !a.dynamic) {
      inv.options.push(a);
      let value: RWord | null = null;
      let flag = t;
      const eq = t.indexOf('=');
      if (t.startsWith('--') && eq > 0) {
        flag = t.slice(0, eq);
        value = { ...a, text: t.slice(eq + 1) };
      } else if (values.includes(t)) {
        value = args[i + 1] ?? null;
        if (value !== null) inv.options.push(value);
        i++;
      }
      if ((flag === '--filter' || flag === '-F' || flag === '--filter-prod') && value !== null) inv.filters.push(value);
      if ((flag === '--dir' || flag === '-C' || flag === '--prefix' || flag === '--cwd') && value !== null) inv.dir = value;
      if (pm === 'npm' && (flag === '-w' || flag === '--workspace') && value !== null) inv.filters.push(value);
      if (flag === '-r' || flag === '--recursive' || flag === '--workspaces' || flag === '-ws') inv.recursive = true;
      continue;
    }
    if (inv.sub === null) {
      inv.sub = a;
      inv.subIndex = i;
    }
    inv.positional.push(a);
  }
  return inv;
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

function workspaceRoot(start: string): string | null {
  for (let d = start; ; d = dirname(d)) {
    if (existsSync(join(d, 'pnpm-workspace.yaml'))) return d;
    if (dirname(d) === d) return null;
  }
}

function workspacePatterns(root: string): string[] {
  const out: string[] = [];
  try {
    const text = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8');
    let inPackages = false;
    for (const line of text.split('\n')) {
      if (/^packages\s*:/.test(line)) {
        inPackages = true;
        continue;
      }
      if (inPackages) {
        const m = /^\s+-\s*["']?([^"'#]+?)["']?\s*(#.*)?$/.exec(line);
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
  return dirs.filter((d) => existsSync(join(d, 'package.json')));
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
