// Package-manager settings (N1): which ones agents may change, and which files hold them.
//
// pnpm-workspace.yaml is checked against an allowlist: SAFE_SETTINGS pass, SUPPLY_CHAIN_KEYS
// are denied, and any other key asks, so a setting that a new pnpm adds never passes silently.
// tests/guard/pnpm.test.ts compares these lists with the pinned pnpm.
import { readFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';

/** Supply-chain settings, lower-cased without dashes or underscores. */
export const SUPPLY_CHAIN_KEYS: ReadonlySet<string> = new Set([
  'registry', 'registries', 'minimumreleaseage', 'minimumreleaseageexclude', 'onlybuiltdependencies',
  'onlybuiltdependenciesfile', 'neverbuiltdependencies', 'ignoredbuiltdependencies', 'allowbuilds', 'allowbuild',
  'permissions', 'dangerouslyallowallbuilds', 'overrides', 'patcheddependencies', 'packageextensions', 'trustpolicy',
  'trustpolicyexclude', 'trustpolicyignoreafter', 'strictdepbuilds', 'verifystoreintegrity', 'ignorescripts',
  'unsafeperm', 'scriptshell', 'nodeoptions', 'userconfig', 'globalconfig', 'pnpmfile', 'globalpnpmfile',
  'ignorepnpmfile', 'allowedunsafebuilds', 'storedir', 'cachedir',
  // Settings loaded from another file or package.
  'include', 'bootconfig', 'configdependencies',
  // Checks on versions and on the lockfile.
  'minimumreleaseagestrict', 'minimumreleaseageignoremissingtime', 'referencetime', 'trustlockfile', 'blockexoticsubdeps',
  'lockfile', 'frozenlockfile', 'strictstorepkgcontentcheck', 'audit',
  // Without it (pnpm's default) every script installs first, and the guard sees only the script (D35).
  'verifydepsbeforerun',
  // Where packages, tools and built files come from, and how the connection is checked.
  'namedregistries', 'pnprserver', 'nodedownloadmirrors', 'ghreleasetools', 'sideeffectscache', 'strictssl', 'ca', 'cafile',
  'httpsproxy', 'httpproxy', 'proxy', 'noproxy',
  // Instructions for agents, and the versions of pnpm and Node that run.
  'skills', 'pmonfail', 'runtimeonfail',
]);

/** pnpm-workspace.yaml settings that agents may change, spelled exactly as pnpm reads them. */
export const SAFE_SETTINGS: ReadonlySet<string> = new Set([
  'packages', 'engineStrict', 'color', 'loglevel', 'progress', 'reporter', 'updateNotifier', 'useStderr',
]);

export function normKey(k: string): string {
  return k.toLowerCase().replace(/[-_]/g, '');
}

export function isSupplyChainKey(k: string): boolean {
  const n = normKey(k);
  return SUPPLY_CHAIN_KEYS.has(n) || n.endsWith(':registry');
}

const YAML_KEY = /(?:^|[\s{,])["']?([A-Za-z0-9_@.:/-]+)["']?\s*:(?=\s|$|[{["'&*])/g;
const TOP_KEY = /^(?:"([^"\\]*)"|'([^']*)'|([A-Za-z0-9_@./-]+))\s*:(?=\s|$)/;
/** Their nested keys are package names, not settings. */
const NAME_MAPS: ReadonlySet<string | null> = new Set(['catalog', 'catalogs']);

interface Block {
  /** The top-level key, or null when the guard cannot read one. */
  key: string | null;
  lines: string[];
}

/** The file's top-level entries, without blank lines and comments. */
function topBlocks(text: string): Block[] {
  const out: Block[] = [];
  // Every character that some YAML reader takes as the end of a line.
  for (const line of text.replace(/^\uFEFF/, '').split(/\r\n|[\n\r\u0085\u2028\u2029]/)) {
    if (/^\s*(#|$)/.test(line)) continue;
    const last = out.at(-1);
    if (last === undefined && /^---\s*$/.test(line)) continue;
    if (last !== undefined && /^(\s|-(\s|$))/.test(line)) {
      last.lines.push(line);
      continue;
    }
    const m = TOP_KEY.exec(line);
    out.push({ key: m === null ? null : (m[1] ?? m[2] ?? m[3] ?? null), lines: [line] });
  }
  return out;
}

const indentOf = (l: string): number => l.length - l.trimStart().length;

/** The lines of every entry, at any depth, whose key is a supply-chain setting, with those nested under it. */
function supplyChainGroups(blocks: Block[]): string[][] {
  const out: string[][] = [];
  for (const { key, lines } of blocks) {
    if (NAME_MAPS.has(key)) continue;
    lines.forEach((line, i) => {
      const merge = /(^|[\s{,])<<\s*:/.test(line);
      if (!merge && ![...line.matchAll(YAML_KEY)].some((m) => isSupplyChainKey(m[1] ?? ''))) return;
      const indent = indentOf(line);
      const group = [line];
      for (const l of lines.slice(i + 1)) {
        if (indentOf(l) < indent || (indentOf(l) === indent && !l.trimStart().startsWith('-'))) break;
        group.push(l);
      }
      out.push(group);
    });
  }
  return out;
}

function supplyChainEntries(blocks: Block[]): string[] {
  return supplyChainGroups(blocks).map((g) => g.map((l) => l.trim()).join('\n'));
}

/** The line without a comment at its end. */
function withoutComment(line: string): string {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i] ?? '';
    if (quote !== '') {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
    } else if ((c === '"' || c === "'") && (i === 0 || /[\s,:[{]/.test(line[i - 1] ?? ''))) quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1] ?? ''))) return line.slice(0, i);
  }
  return line;
}

/** One spelling for a scalar with and without quotes, unless the quotes change what it means ("false"). */
function scalar(text: string): string {
  const t = text.trim();
  const m = /^"([^"\\]*)"$|^'((?:[^']|'')*)'$/.exec(t);
  if (m === null) return t.replace(/\s+/g, ' ');
  const inner = m[1] ?? (m[2] ?? '').replaceAll("''", "'");
  const plain = /^[A-Za-z0-9_./^~<=][\w@./ <>=^~*+|-]*$/.test(inner) && inner === inner.trim() &&
    !/^(true|false|null|yes|no|on|off|y|n|~)$/i.test(inner) && Number.isNaN(Number(inner));
  return plain ? inner : JSON.stringify(inner);
}

/** A YAML line without its layout: indentation, comments and quotes that change nothing. */
function normalLine(line: string): string {
  let rest = withoutComment(line).trim();
  let dashes = '';
  while (/^-(\s|$)/.test(rest)) {
    dashes += '- ';
    rest = rest.slice(1).trim();
  }
  const m = /^("[^"\\]*"|'[^']*'|[^\s"'[{][^:]*(?::[^\s:][^:]*)*)\s*:(?:\s+(.*))?$/.exec(rest);
  return dashes + (m === null ? scalar(rest) : `${scalar(m[1] ?? '')}: ${scalar(m[2] ?? '')}`);
}

export interface SettingLine {
  /** The setting it belongs to. */
  key: string;
  /** The line, after the lines it is nested under. */
  line: string;
}

/**
 * The supply-chain part of a pnpm settings file, line by line, so that two versions can be
 * compared without their layout. It includes every entry the guard cannot read, and every
 * anchor when the file refers to one: its value can reach any setting.
 */
export function supplyChainLines(text: string): SettingLine[] {
  const blocks = topBlocks(text);
  const whole = wholeBlock(text);
  return nestedLines([...blocks.filter(whole).map((b) => b.lines), ...supplyChainGroups(blocks.filter((b) => !whole(b)))]);
}

/** Every setting in the file that is not on the safe list, in the same form: what an install could do otherwise. */
export function installLines(text: string): SettingLine[] {
  const whole = wholeBlock(text);
  return nestedLines(topBlocks(text).filter((b) => whole(b) || !SAFE_SETTINGS.has(b.key ?? '')).map((b) => b.lines));
}

/** Which entries count whole: those the guard cannot read, and those with an anchor that the file refers to. */
function wholeBlock(text: string): (b: Block) => boolean {
  const refers = /(^|[\s:,[{-])(\*[\w-]|<<\s*:)/m.test(text);
  return (b) => b.key === null || (refers && b.lines.some((l) => /(^|[\s:,[{-])&[\w-]/.test(l)));
}

function nestedLines(groups: readonly string[][]): SettingLine[] {
  return groups.flatMap((lines) => {
    const key = normalLine(lines[0] ?? '').replace(/: .*$|:\s*$/, '');
    const above: { indent: number; item: boolean; text: string }[] = [];
    return lines.map((l) => {
      const indent = indentOf(l);
      const item = /^-(\s|$)/.test(l.trimStart());
      // A list may start in the same column as its key.
      for (let top = above.at(-1); top !== undefined && (top.indent > indent || (top.indent === indent && (!item || top.item))); top = above.at(-1)) above.pop();
      above.push({ indent, item, text: normalLine(l) });
      return { key, line: above.map((a) => a.text).join(' > ') };
    });
  });
}

/** The items that are in one list and not in the other, counting repeats. */
export function difference(a: readonly string[], b: readonly string[]): string[] {
  const left = [...a];
  const extra = b.filter((x) => {
    const i = left.indexOf(x);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
  return [...left, ...extra];
}

export type SettingsChange = { act: 'pass' | 'deny' } | { act: 'ask'; keys: string[] };

/** Compares two versions of a pnpm settings file. */
export function settingsChange(old: string, next: string): SettingsChange {
  const before = topBlocks(old);
  const after = topBlocks(next);
  if (difference(supplyChainEntries(before), supplyChainEntries(after)).length > 0) return { act: 'deny' };
  const unsafe = (blocks: Block[]): string[] =>
    blocks.filter((b) => b.key === null || !SAFE_SETTINGS.has(b.key)).map((b) => JSON.stringify([b.key, ...b.lines]));
  const keys = difference(unsafe(before), unsafe(after)).map((s) => (JSON.parse(s) as (string | null)[])[0] ?? 'an entry the guard cannot read');
  return keys.length === 0 ? { act: 'pass' } : { act: 'ask', keys: [...new Set(keys)] };
}

export const WORKSPACE_FILES: readonly string[] = ['pnpm-workspace.yaml', 'pnpm-workspace.yml'];

/** pnpm's own settings for every project: config.yaml, auth.ini and the older rc. */
export function isPnpmGlobalFile(path: string): boolean {
  return ['config.yaml', 'auth.ini', 'rc'].includes(basename(path)) && /\/(\.config|Preferences)\/pnpm$/.test(dirname(path));
}

/** The files that `include` in a pnpm settings file names. */
export function includedFiles(text: string, dir: string): string[] {
  const include = topBlocks(text).filter((b) => b.key === null || b.key === 'include').flatMap((b) => b.lines).join('\n');
  return [...include.matchAll(/"(\.\.?\/[^"]+)"|'(\.\.?\/[^']+)'|(\.\.?\/[^\s"',:{}[\]]+)/g)].map((m) => resolve(dir, m[1] ?? m[2] ?? m[3] ?? ''));
}

/** True when `include` in a pnpm-workspace.yaml above the file, or in one of the roots, names it. */
export function isIncludedSettings(path: string, roots: readonly string[]): boolean {
  if (!['.yaml', '.yml'].includes(extname(path))) return false;
  const dirs = new Set(roots);
  let above = dirname(path);
  while (above !== dirname(above)) {
    dirs.add(above);
    above = dirname(above);
  }
  for (const dir of dirs) {
    for (const f of WORKSPACE_FILES) {
      let text: string;
      try {
        text = readFileSync(join(dir, f), 'utf8');
      } catch {
        continue;
      }
      if (includedFiles(text, dir).includes(path)) return true;
    }
  }
  return false;
}

/** True for pnpm-workspace.yaml and every other file that pnpm reads the same settings from. */
export function isPnpmSettingsFile(path: string, roots: readonly string[]): boolean {
  return WORKSPACE_FILES.includes(basename(path)) || isIncludedSettings(path, roots);
}
