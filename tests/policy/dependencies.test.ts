// R5: every package, GitHub Action and container image is in docs/dependencies.md, with the version
// that the repository really uses.
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, test } from 'node:test';
import { workspaceDirs } from '../../core/hooks/guard/shell/pm.ts';
import { noProblems, readJson, readText, rejects, ROOT, type Json } from './lib/common.ts';

const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

interface Used {
  /** name -> every version asked for. */
  packages: Record<string, string[]>;
  /** `owner/repo` -> every ref. */
  actions: Record<string, string[]>;
  images: string[];
}
interface Input {
  used: Used;
  doc: string;
}

function collectUsed(): Used {
  const packages: Record<string, string[]> = {
    'Node.js': [readText('.nvmrc').trim()],
    pnpm: [String(readJson('package.json').packageManager).replace(/^pnpm@/, '')],
  };
  for (const dir of workspaceDirs(ROOT)) {
    const rel = join(relative(ROOT, dir), 'package.json');
    if (!existsSync(join(ROOT, rel))) continue;
    const manifest = readJson(rel);
    for (const f of FIELDS) for (const [name, version] of Object.entries((manifest[f] ?? {}) as Json)) (packages[name] ??= []).push(String(version));
  }
  const actions: Record<string, string[]> = {};
  const images: string[] = [];
  const texts = [
    ...readdirSync(join(ROOT, '.github', 'workflows')).map((f) => readText(join('.github', 'workflows', f))),
    ...workspaceDirs(ROOT).map((d) => join(relative(ROOT, d), 'docker-compose.yml')).filter((f) => existsSync(join(ROOT, f))).map(readText),
  ];
  for (const text of texts) {
    for (const m of text.matchAll(/^\s*(?:-\s+)?uses:\s*["']?([^\s@"']+)@([^\s"']+)/gm)) (actions[m[1] ?? ''] ??= []).push(m[2] ?? '');
    for (const m of text.matchAll(/^\s*image:\s*["']?([^\s"']+)/gm)) images.push(m[1] ?? '');
  }
  return { packages, actions, images };
}

/** The rows of every table under a heading, as lists of cells. */
function rows(doc: string, heading: string): string[][] {
  const section = doc.split(/^## /m).find((s) => s.startsWith(`${heading}\n`)) ?? '';
  return section.split('\n').filter((l) => l.startsWith('|')).slice(2).map((l) => l.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim()));
}

function documented({ used, doc }: Input): string[] {
  const out: string[] = [];
  const tools = rows(doc, 'Runtime and tooling').flatMap(([names = '', version = '']) => names.split(', ').map((name) => ({ name, version })));
  for (const [name, versions] of Object.entries(used.packages)) {
    const row = tools.find((t) => t.name === name);
    if (row === undefined) out.push(`${name} has no entry in docs/dependencies.md`);
    for (const v of new Set(versions)) {
      if (!/^\d+\.\d+\.\d+$/.test(v)) out.push(`${name}: ${v} is not an exact version`);
      if (row !== undefined && row.version !== v) out.push(`${name}: the repository uses ${v}, and docs/dependencies.md says ${row.version}`);
    }
  }
  for (const { name } of tools) if (used.packages[name] === undefined && !name.startsWith('PostgreSQL')) out.push(`${name} is in docs/dependencies.md, and nothing uses it`);
  const actions = rows(doc, 'GitHub Actions').map(([name = '', sha = '']) => ({ name: name.split(' ')[0] ?? '', sha: sha.replaceAll('`', '') }));
  for (const [name, refs] of Object.entries(used.actions)) {
    const row = actions.find((a) => a.name === name);
    if (row === undefined) out.push(`the Action ${name} has no entry in docs/dependencies.md`);
    else for (const ref of new Set(refs)) if (ref !== row.sha) out.push(`the Action ${name} is at ${ref}, and docs/dependencies.md says ${row.sha}`);
  }
  for (const image of new Set(used.images)) {
    const [name = '', digest] = image.split('@');
    if (digest === undefined) out.push(`the image ${image} has no digest`);
    else if (!doc.includes(`\`${name}\``) || !doc.includes(digest)) out.push(`the image ${image} is not in docs/dependencies.md`);
  }
  return out;
}

describe('docs/dependencies.md', () => {
  const input: Input = { used: collectUsed(), doc: readText('docs/dependencies.md') };

  test('dependencies: every package, Action and image is documented, with its version', () => noProblems(documented(input)));

  test('dependencies: the test finds what the repository uses', () => {
    assert.ok(Object.keys(input.used.packages).length > 10 && input.used.packages.next !== undefined);
    assert.ok(Object.keys(input.used.actions).length >= 3);
    assert.ok(input.used.images.length >= 2);
  });

  test('the check rejects what is not documented', () => rejects(documented, input, {
    'a new package': (i) => void (i.used.packages['left-pad'] = ['1.0.0']),
    'another version': (i) => void (i.used.packages.pg = ['8.24.0']),
    'two versions': (i) => void i.used.packages.typescript?.push('5.0.0'),
    'a range': (i) => void (i.used.packages.pg = ['^8.23.1']),
    'an entry that nothing uses': (i) => void delete i.used.packages.pg,
    'a new Action': (i) => void (i.used.actions['someone/action'] = ['0'.repeat(40)]),
    'another commit of an Action': (i) => void (i.used.actions['actions/checkout'] = ['0'.repeat(40)]),
    'an image without a digest': (i) => void i.used.images.push('redis:8'),
    'another image': (i) => void i.used.images.push(`redis:8@sha256:${'0'.repeat(64)}`),
    'no document': (i) => void (i.doc = ''),
  }));
});
