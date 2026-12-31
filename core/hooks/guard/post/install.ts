// What `pnpm install` would install from (plan 0003, D29): the lockfile, the dependency
// fields and install scripts of every manifest, pnpm's settings, and the patches and other
// files that those name. The guard compares it with GitHub's main and with what Manuel has
// approved, and says how it differs.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DEP_FIELDS, npmrcLines, SUPPLY_CHAIN_FIELDS } from '../rules/edits.ts';
import { includedFiles, installLines, normKey, WORKSPACE_FILES } from '../rules/settings.ts';
import { workspaceDirs } from '../shell/pm.ts';
import { diffLocks, named, pairs, parseLock, split, type LockDiff, type Named } from './lockfile.ts';
import { hash } from './snapshot.ts';

/** Raise it when the format changes: an approval of another version matches nothing. */
const VERSION = 1;
const LOCKFILE = 'pnpm-lock.yaml';
/** Files that pnpm loads or that give a package an install script, compared whole. */
const WHOLE_FILES = ['.pnpmfile.cjs', '.pnpmfile.mjs', 'package.yaml', 'package.json5', 'binding.gyp'];
/** The scripts of the project's own packages that an install runs, in its order; the last ones only by npm. */
const LIFECYCLE = [
  'pnpm:devPreinstall', 'preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare',
  'predependencies', 'dependencies', 'postdependencies',
];
const LOADED = /\.(patch|diff|[cm]?[jt]s|json5?|ya?ml|sh|pem|crt)$/;

type Kind = 'dependencies' | 'scripts' | 'settings' | 'files';

interface Item extends Named {
  kind: Kind;
  /** The value can be a token: only its name is ever shown. */
  secret?: true;
}

interface Part {
  /** What the comparison goes by, as a hash. */
  print: string;
  /** The whole file, to see at once that it is the same. */
  raw: string;
  items: Item[];
  /** The text of a lockfile. */
  lock?: string;
  /** Why the guard cannot say what this file means. */
  unclear?: string;
}

export interface InstallState {
  /** By path from the top of the checkout. A file that is not there has no part. */
  parts: Record<string, Part>;
  /** Why nothing can match this state or approve it: pnpm would not read the files compared here. */
  blocked: string | null;
  print: string;
}

/** Reads a file by its path from the top of the checkout; null when it is not there. */
export type Read = (rel: string) => Buffer | null;

/** The files that a state is about. They are those of the checkout, also when main is read. */
export interface Places {
  dirs: string[];
  locks: string[];
  settings: string[];
  loaded: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const under = (path: string, dir: string): boolean => path === dir || path.startsWith(dir + sep);
const key = (k: string): string => (/^[@\w./-]+$/.test(k) ? k : JSON.stringify(k));

function leaves(v: unknown, path: string, kind: Kind, out: Item[]): void {
  if (Array.isArray(v) && v.length > 0) for (const x of v as unknown[]) leaves(x, `${path} › []`, kind, out);
  else if (isRecord(v) && Object.keys(v).length > 0) for (const k of Object.keys(v).sort()) leaves(v[k], `${path} › ${key(k)}`, kind, out);
  else out.push({ kind, name: path, value: typeof v === 'string' ? v : JSON.stringify(v) });
}

/** The scripts that an install runs, and those of the same package that they name, directly or not. */
function installScripts(scripts: Readonly<Record<string, unknown>>): string[] {
  const out = LIFECYCLE.filter((n) => Object.hasOwn(scripts, n));
  for (const name of out) {
    const words = new Set(String(scripts[name]).split(/[^\w:./-]+/));
    for (const n of Object.keys(scripts)) if (words.has(n)) for (const s of [`pre${n}`, n, `post${n}`]) if (Object.hasOwn(scripts, s) && !out.includes(s)) out.push(s);
  }
  return out;
}

/** The dependency fields and install scripts of a package.json; null when it is not valid. */
function manifestItems(text: string): Item[] | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(v)) return null;
  const items: Item[] = [];
  for (const f of [...DEP_FIELDS, ...SUPPLY_CHAIN_FIELDS]) if (v[f] !== undefined) leaves(v[f], f, 'dependencies', items);
  if (isRecord(v.scripts)) for (const s of installScripts(v.scripts)) leaves(v.scripts[s], `scripts › ${key(s)}`, 'scripts', items);
  else if (v.scripts !== undefined) leaves(v.scripts, 'scripts', 'scripts', items);
  return items;
}

function part(bytes: Buffer, items: Item[] | null, why = 'cannot be read'): Part {
  const raw = hash(bytes);
  // Bytes that are not text could mean something else to pnpm than what the guard would show.
  if (items === null || bytes.toString('utf8').includes('\uFFFD')) return { print: raw, raw, items: items ?? [], unclear: why };
  return { print: hash(JSON.stringify(items.map((i) => [i.name, i.value]).sort())), raw, items };
}

/** The state of the places, as `read` gives them. */
export function stateOf(read: Read, places: Places): InstallState {
  const parts: Record<string, Part> = {};
  let blocked: string | null = null;
  const redirects = (file: string, names: readonly string[]): void => {
    if (names.some((n) => normKey(n) === 'lockfiledir')) blocked ??= `${file} sets lockfileDir, so pnpm uses a lockfile that the guard does not look at`;
  };
  const text = (b: Buffer): string => b.toString('utf8');
  for (const file of places.locks) {
    const b = read(file);
    if (b === null) continue;
    const problem = parseLock(text(b)).problem;
    const p = part(b, [], 'is not text');
    const why = p.unclear ?? (problem === null ? undefined : `is not in the form that pnpm writes (${problem})`);
    parts[file] = { ...p, print: p.raw, lock: text(b), ...(why === undefined ? {} : { unclear: why }) };
  }
  for (const dir of places.dirs) {
    const at = (f: string): string => (dir === '' ? f : `${dir}/${f}`);
    const manifest = read(at('package.json'));
    if (manifest !== null) {
      const p = part(manifest, manifestItems(text(manifest)), 'is not valid JSON');
      parts[at('package.json')] = p;
      redirects(at('package.json'), p.items.map((i) => i.name.split(' › ').at(-1) ?? ''));
    }
    const rc = read(at('.npmrc'));
    if (rc !== null) {
      const lines = npmrcLines(text(rc)).map((l) => ({ name: l.slice(0, l.indexOf('=')), value: l }));
      parts[at('.npmrc')] = part(rc, lines.map((l) => ({ kind: 'settings', secret: true, ...l })), 'is not text');
      redirects(at('.npmrc'), lines.map((l) => l.name));
    }
  }
  for (const file of places.settings) {
    const b = read(file);
    if (b === null) continue;
    const lines = installLines(text(b));
    parts[file] = part(b, lines.map((l) => ({ kind: 'settings', ...named(l.line.replace(/: +> /g, ' › ')) })), 'is not text');
    redirects(file, lines.map((l) => l.key));
  }
  for (const file of places.loaded) {
    const b = parts[file] === undefined ? read(file) : null;
    if (b !== null) parts[file] = part(b, [{ kind: 'files', name: '', value: hash(b) }]);
  }
  // A part with nothing in it is the same as no file: a settings file that only has safe settings.
  for (const [file, p] of Object.entries(parts)) if (p.items.length === 0 && p.lock === undefined && p.unclear === undefined) parts[file] = { ...p, print: '' };
  const prints = Object.entries(parts).filter(([, p]) => p.print !== '').map(([f, p]) => [f, p.print]).sort();
  return { parts, blocked, print: hash(JSON.stringify([VERSION, blocked, prints])) };
}

/** The files in a state that count, each with its print. */
export function printsOf(state: InstallState): Record<string, string> {
  return Object.fromEntries(Object.entries(state.parts).filter(([, p]) => p.print !== '').map(([f, p]) => [f, p.print]));
}

export interface Checkout {
  places: Places;
  state: InstallState;
  /** The files as they were read for the state. */
  read: Read;
}

/**
 * What an install in `root` would use, in the checkout at `top`. `also` is the folder the
 * command runs in, which pnpm installs even when the workspace does not name it. Every file
 * is read once, so what is compared, shown and approved is the same.
 */
export function readCheckout(top: string, root: string, also: string): Checkout {
  const cache = new Map<string, Buffer | null>();
  const read: Read = (rel) => {
    let b = cache.get(rel);
    if (b === undefined) {
      try {
        b = readFileSync(join(top, rel));
      } catch {
        b = null;
      }
      cache.set(rel, b);
    }
    return b;
  };
  const text = (rel: string): string => read(rel)?.toString('utf8') ?? '';
  const rel = (path: string): string => relative(top, path).split(sep).join('/');
  const rootLock = rel(join(root, LOCKFILE));
  const dirs = new Set([root, also, ...workspaceDirs(root)]);
  for (const d of parseLock(text(rootLock)).importers) dirs.add(resolve(root, d));
  const inside = [...dirs].filter((d) => under(d, top)).sort();

  const locks = new Set([rootLock]);
  for (const d of inside) {
    let names: string[] = [];
    try {
      names = readdirSync(d);
    } catch {
      // the workspace names a folder that is not there
    }
    // Also the lockfile of a branch (gitBranchLockfile) or of one package (sharedWorkspaceLockfile).
    for (const n of names) if (/^pnpm-lock(\..+)?\.yaml$/.test(n)) locks.add(rel(join(d, n)));
  }
  const settings = WORKSPACE_FILES.map((f) => join(root, f));
  for (let i = 0; i < settings.length && i < 50; i++) {
    const path = settings[i] ?? '';
    for (const f of includedFiles(text(rel(path)), dirname(path))) if (!settings.includes(f)) settings.push(f);
  }
  const loaded = new Set(inside.flatMap((d) => WHOLE_FILES.map((f) => rel(join(d, f)))));
  const places: Places = { dirs: inside.map(rel), locks: [...locks], settings: settings.map(rel), loaded: [] };
  // The files that settings and lockfiles name: patches, a pnpmfile with another name, a certificate.
  const first = stateOf(read, places);
  for (const [file, p] of Object.entries(first.parts)) {
    const values = p.lock === undefined ? p.items.filter((i) => i.kind !== 'scripts').map((i) => i.value) : p.lock.split('\n').filter((l) => l.includes('.patch'));
    for (const word of values.flatMap((v) => v.split(/[\s'"=,{}[\]]+/))) {
      if (!LOADED.test(word)) continue;
      for (const base of [dirname(join(top, file)), root]) {
        const path = isAbsolute(word) ? word : resolve(base, word);
        if (under(path, top)) loaded.add(rel(path));
      }
    }
  }
  places.loaded = [...loaded].sort();
  return { places, state: stateOf(read, places), read };
}

// --- how two states differ ---

export interface Difference extends LockDiff {
  dependencies: string[];
  scripts: string[];
  settings: string[];
  files: string[];
  /** Files of which the guard cannot say everything. */
  unclear: string[];
}

/** One line of text, and no user name or password in a URL. */
function tidy(s: string): string {
  return s.replace(/[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/:\/\/[^/\s@]+@/g, '://***@');
}

/** How `now` differs from `main`, or null when an install would do the same with both. */
export function compareStates(main: InstallState, now: InstallState): Difference | null {
  const d: Difference = {
    changed: [], elsewhere: [], added: [], removed: [], versions: [], other: [], related: [], dependencies: [], scripts: [], settings: [], files: [], unclear: [],
  };
  let same = now.blocked === null;
  if (now.blocked !== null) d.unclear.push(now.blocked);
  for (const file of [...new Set([...Object.keys(main.parts), ...Object.keys(now.parts)])].sort()) {
    const a = main.parts[file];
    const b = now.parts[file];
    if (a?.raw === b?.raw || (a?.print ?? '') === (b?.print ?? '')) continue;
    same = false;
    for (const [p, where] of [[b, ''], [a, ' on main']] as const) if (p?.unclear !== undefined) d.unclear.push(`${file}${where} ${p.unclear}`);
    if (a?.lock !== undefined || b?.lock !== undefined) {
      const l = diffLocks(parseLock(a?.lock ?? ''), parseLock(b?.lock ?? ''));
      const prefix = file === LOCKFILE ? '' : `${file}: `;
      let found = 0;
      for (const k of Object.keys(l) as (keyof LockDiff)[]) {
        found += l[k].length;
        for (const x of l[k]) d[k].push(prefix + x);
      }
      if (found === 0) d.other.push(`${file}: the same entries in another order or layout`);
      continue;
    }
    const { gone, fresh } = split(a?.items ?? [], b?.items ?? [], (i) => `${i.name}\0${i.value}`);
    for (const kind of ['dependencies', 'scripts', 'settings', 'files'] as const) {
      const of = (list: Item[], secret: boolean): Item[] => list.filter((i) => i.kind === kind && (i.secret === true) === secret);
      if (kind === 'files') {
        const [g, f] = [of(gone, false).length, of(fresh, false).length];
        if (g + f > 0) d.files.push(`${file} (${g === 0 ? 'new' : f === 0 ? 'gone' : 'other content'})`);
        continue;
      }
      d[kind].push(...pairs(of(gone, false), of(fresh, false)).map((t) => `${file} › ${t}`));
      d[kind].push(...pairs(of(gone, true), of(fresh, true), () => '(a value that is not shown)').map((t) => `${file} › ${t}`));
    }
  }
  return same ? null : (Object.fromEntries(Object.entries(d).map(([k, list]) => [k, (list as string[]).map(tidy)])) as unknown as Difference);
}

// --- the difference as text ---

interface Section {
  title: string;
  items: string[];
  /** Shown first, and never counted instead of listed. */
  marked?: true;
  /** Gets its room in a prompt before the lists of packages. */
  early?: true;
  /** Only counted in a prompt: the sections above say the same. */
  counted?: true;
}

function sections(d: Difference): Section[] {
  const all: Section[] = [
    { title: '!!! CHECK FIRST: the same version, but another integrity, source or URL', items: d.changed, marked: true },
    { title: '!!! CHECK FIRST: new, and not simply a version from the registry', items: d.elsewhere, marked: true },
    { title: '!!! The guard cannot say all that differs', items: d.unclear, marked: true },
    { title: 'Packages added', items: d.added },
    { title: 'Packages removed', items: d.removed },
    { title: 'Packages with another version', items: d.versions },
    { title: 'Scripts that the install runs', items: d.scripts, early: true },
    { title: 'pnpm settings', items: d.settings, early: true },
    { title: 'Patches and other files that the install loads', items: d.files, early: true },
    { title: 'Dependencies and versions in package.json files', items: d.dependencies },
    { title: 'Other lines of the lockfile', items: d.other },
    { title: 'Lines of the lockfile about the packages above', items: d.related, counted: true },
  ];
  return all.filter((s) => s.items.length > 0);
}

const entry = (i: string): string => `  - ${i}\n`;

/** Everything, for the command that prints it. */
export function fullText(d: Difference): string {
  return sections(d).map((s) => `${s.title} (${String(s.items.length)})\n${s.items.map(entry).join('')}`).join('');
}

/** Claude Code cuts the text of a hook at 10,000 characters: this and the rest of the answer stay below. */
const MARKED_MAX = 5000;
const REST_MAX = 2200;
const ITEM_MAX = 300;

/**
 * For a prompt: every marked item, and of the other sections those that fit; the rest as a
 * count. `complete` is false when not even the marked ones fit.
 */
export function shortText(d: Difference): { text: string; complete: boolean } {
  let text = '';
  let left = MARKED_MAX;
  let missing = 0;
  const all = sections(d);
  for (const s of all.filter((x) => x.marked === true)) {
    text += `${s.title} (${String(s.items.length)})\n`;
    for (const line of s.items.map(entry)) {
      if (line.length > left) missing++;
      else {
        left -= line.length;
        text += line;
      }
    }
  }
  if (missing > 0) text += `!!! ${String(missing)} MORE of these do not fit here. Look at the whole list before you answer.\n`;
  const others = all.filter((x) => x.marked !== true);
  const lists = new Map<Section, string>();
  let rest = REST_MAX;
  // What the install runs or obeys gets its room first, so that no list of packages can push it out.
  for (const s of [...others.filter((x) => x.early === true), ...others.filter((x) => x.early !== true)]) {
    const list = s.items.map((i) => entry(i.length > ITEM_MAX ? `${i.slice(0, ITEM_MAX)}… (${String(i.length)} characters)` : i)).join('');
    if (s.counted === true || list.length > rest) continue;
    rest -= list.length;
    lists.set(s, list);
  }
  for (const s of others) {
    const list = lists.get(s);
    const count = String(s.items.length);
    text += list === undefined ? `${s.title}: ${count}, not listed here\n` : `${s.title} (${count})\n${list}`;
  }
  return { text, complete: missing === 0 };
}
