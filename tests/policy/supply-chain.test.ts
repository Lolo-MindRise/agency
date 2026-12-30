// N1: every supply-chain setting of the workspace is in approved-exceptions.json, with its value and
// the reason, and nothing there is out of use. The lists of settings are the guard's own.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { describe, test } from 'node:test';
import { parse } from 'yaml';
import { npmrcLines, SUPPLY_CHAIN_FIELDS, VERSION_FIELDS } from '../../core/hooks/guard/rules/edits.ts';
import { includedFiles, installLines, SAFE_SETTINGS, WORKSPACE_FILES } from '../../core/hooks/guard/rules/settings.ts';
import { workspaceDirs } from '../../core/hooks/guard/shell/pm.ts';
import { isRecord, noProblems, readJson, ROOT, same, type Json } from './lib/common.ts';

interface Entry {
  file: string;
  key: string;
  value: unknown;
}

/** Files that count whole: code that pnpm runs, and settings of another form or another tool. */
const WHOLE = ['.pnpmfile.cjs', '.pnpmfile.mjs', 'package.yaml', 'package.json5', '.yarnrc', '.yarnrc.yml', 'bunfig.toml', '.bunfig.toml'];

/** What the workspace sets now. Throws on a file that cannot be read: that is not a pass. */
function collect(root: string): Entry[] {
  const out: Entry[] = [];
  const read = (dir: string, name: string): string | null => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : null);
  for (const dir of workspaceDirs(root)) {
    const file = (name: string): string => join(relative(root, dir), name);
    const manifest = read(dir, 'package.json');
    if (manifest !== null) {
      const fields = JSON.parse(manifest) as Json;
      for (const key of [...SUPPLY_CHAIN_FIELDS, ...VERSION_FIELDS]) if (fields[key] !== undefined) out.push({ file: file('package.json'), key, value: fields[key] });
    }
    for (const line of npmrcLines(read(dir, '.npmrc') ?? '')) {
      // The value can be a secret, so the message does not show it.
      out.push({ file: file('.npmrc'), key: line.slice(0, line.indexOf('=')), value: `sha256 ${createHash('sha256').update(line).digest('hex')}` });
    }
    for (const name of WHOLE) {
      const text = read(dir, name);
      if (text !== null && text !== '') out.push({ file: file(name), key: 'the file', value: `sha256 ${createHash('sha256').update(text).digest('hex')}` });
    }
  }
  const settings = WORKSPACE_FILES.map((f) => join(root, f));
  for (let i = 0; i < settings.length && i < 50; i++) {
    const path = settings[i] ?? '';
    if (!existsSync(path)) continue;
    const text = readFileSync(path, 'utf8');
    const values = (parse(text, { merge: true }) ?? {}) as unknown;
    if (!isRecord(values)) throw new Error(`${path} is not a list of settings`);
    const keys = Object.keys(values).filter((k) => !SAFE_SETTINGS.has(k));
    for (const key of keys) out.push({ file: relative(root, path), key, value: values[key] });
    // The guard reads this file as text. If it sees other settings than a YAML parser, one of the two is wrong.
    const seen = [...new Set(installLines(text).map((l) => l.key))].sort();
    if (!same(seen, [...keys].sort())) throw new Error(`the guard reads ${JSON.stringify(seen)} in ${path}, and a YAML parser ${JSON.stringify(keys)}`);
    for (const f of includedFiles(text, dirname(path))) if (!settings.includes(f)) settings.push(f);
  }
  return out;
}

function approvedList(doc: Json): { entries: Entry[]; problems: string[] } {
  const list = Array.isArray(doc.exceptions) ? (doc.exceptions as unknown[]) : null;
  if (list === null || !same(Object.keys(doc), ['exceptions'])) return { entries: [], problems: ['approved-exceptions.json must hold only the list "exceptions"'] };
  const entries: Entry[] = [];
  const problems: string[] = [];
  for (const e of list) {
    const ok = isRecord(e) && same(Object.keys(e).sort(), ['decision', 'file', 'key', 'reason', 'value']) &&
      [e.file, e.key, e.reason, e.decision].every((x) => typeof x === 'string' && x.trim() !== '');
    if (ok) entries.push({ file: e.file as string, key: e.key as string, value: e.value });
    else problems.push(`an exception needs file, key, value, reason and decision: ${JSON.stringify(e)}`);
  }
  return { entries, problems };
}

function compare(now: readonly Entry[], doc: Json): string[] {
  const { entries, problems } = approvedList(doc);
  const where = (e: Entry): string => `${e.file} › ${e.key}`;
  return [
    ...problems,
    ...now.filter((n) => !entries.some((a) => same(a, n))).map((n) => `${where(n)}: ${JSON.stringify(n.value)} is not in approved-exceptions.json`),
    ...entries.filter((a) => !now.some((n) => same(a, n))).map((a) => `${where(a)}: ${JSON.stringify(a.value)} is approved, and nothing uses it`),
    ...entries.filter((a, i) => entries.findIndex((b) => where(b) === where(a)) !== i).map((a) => `${where(a)} is approved twice`),
  ];
}

/** pnpm's default is to install before every script (D35). Approving another value is not enough. */
function installsBeforeScripts(text: string): string[] {
  const values = parse(text) as unknown;
  const now = isRecord(values) ? values.verifyDepsBeforeRun : undefined;
  return now === 'error' ? [] : [`pnpm-workspace.yaml: verifyDepsBeforeRun must be error (now: ${JSON.stringify(now) ?? 'not set'}), or pnpm installs before a script and the guard does not ask`];
}

const approved = readJson('approved-exceptions.json');

describe('approved-exceptions.json', () => {
  test('supply chain: every setting is approved, and every approval is in use', () => noProblems(compare(collect(ROOT), approved)));

  test('supply chain: pnpm never installs before a script', () => noProblems(installsBeforeScripts(readFileSync(join(ROOT, 'pnpm-workspace.yaml'), 'utf8'))));

  test('the check rejects any other value of verifyDepsBeforeRun', () => {
    noProblems(installsBeforeScripts('packages: []\nverifyDepsBeforeRun: error\n'));
    for (const v of ['install', 'false', 'warn', 'prompt', 'true', '[error]', '']) assert.notDeepEqual(installsBeforeScripts(`verifyDepsBeforeRun: ${v}\n`), [], v);
    for (const text of ['packages: []\n', '', '# verifyDepsBeforeRun: error\n', 'x:\n  verifyDepsBeforeRun: error\n', 'verify-deps-before-run: error\n']) assert.notDeepEqual(installsBeforeScripts(text), [], text);
  });

  test('the check rejects what is not approved', () => {
    const now = collect(ROOT);
    assert.ok(now.length > 0);
    const [first, ...rest] = approved.exceptions as Json[];
    for (const doc of [
      { exceptions: rest }, { exceptions: [first, first, ...rest] }, { exceptions: [{ ...first, value: 'other' }, ...rest] }, { exceptions: [{ ...first, reason: '' }, ...rest] },
      { exceptions: [...rest, first, { file: 'x', key: 'y', value: 1, reason: 'z', decision: 'w' }] }, {}, { exceptions: approved.exceptions, more: 1 },
    ]) assert.notDeepEqual(compare(now, doc as Json), [], JSON.stringify(doc));
  });

  test('the check finds settings in every file that holds them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'policy-supply-'));
    const write = (rel: string, text: string): void => {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    };
    try {
      write('pnpm-workspace.yaml', 'packages:\n  - app\nminimumReleaseAgeExclude: [left-pad]\n"allowBuilds":\n  x: true\ninclude: ./more.yaml\n');
      write('more.yaml', 'registries:\n  default: https://example.invalid\n');
      write('package.json', '{ "name": "x", "packageManager": "pnpm@1.0.0", "dependencies": { "a": "1.0.0" } }');
      write('app/package.json', '{ "name": "app", "pnpm": { "overrides": { "a": "2.0.0" } } }');
      write('app/.npmrc', '# note\nregistry=https://example.invalid\nsave-exact=true\n');
      write('app/.pnpmfile.cjs', 'module.exports = {};\n');
      assert.deepEqual(collect(dir).map((e) => `${e.file} ${e.key}`), [
        'package.json packageManager', 'app/package.json pnpm', 'app/.npmrc registry', 'app/.pnpmfile.cjs the file',
        'pnpm-workspace.yaml minimumReleaseAgeExclude', 'pnpm-workspace.yaml allowBuilds', 'pnpm-workspace.yaml include', 'more.yaml registries',
      ]);
      assert.doesNotMatch(JSON.stringify(collect(dir).find((e) => e.key === 'registry')), /example/, 'no value of .npmrc is shown');
      write('pnpm-workspace.yaml', 'packages: [\n');
      assert.throws(() => collect(dir), 'a file that is not valid YAML');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
