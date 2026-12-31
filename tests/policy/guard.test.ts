// The guard's own config, and the installed guard compared with a fresh build of core/hooks.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { CONFIG_PATH, loadConfig } from '../../core/hooks/guard/config.ts';
import { buildGuard } from '../../scripts/guard-build.ts';
import { compareTrees, INSTALL_DIR } from '../../scripts/guard-sync.ts';
import { BASELINE, noProblems, readJson, rejects, ROOT, same, stringList, without, type Json } from './lib/common.ts';

const B = BASELINE.guard;
const config = readJson(CONFIG_PATH);
const commands = (c: Json): Json[] => c.protectedCommands as Json[];
const isSync = (c: Json): boolean => c.path === B.guardSync.path;

/** Whether the guard accepts the config: one that it does not accept makes it deny every call. */
function accepted(c: Json): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'policy-config-'));
  try {
    mkdirSync(dirname(join(dir, CONFIG_PATH)), { recursive: true });
    writeFileSync(join(dir, CONFIG_PATH), JSON.stringify(c));
    const r = loadConfig(dir);
    return r.ok ? [] : [r.error];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const repository = (name: string) => (c: Json): string[] => (c.githubRepo === name ? [] : [`githubRepo must be ${name} (now: ${JSON.stringify(c.githubRepo)})`]);
const branches = (c: Json): string[] => without(B.protectedBranches, stringList(c.protectedBranches) ?? []).map((b) => `${b} is not protected`);
const protectedCommands = (c: Json): string[] => [
  ...B.protectedCommands.filter((want) => !commands(c).some((now) => same(now, want))).map((want) => `${JSON.stringify(want)} is not protected`),
  ...(commands(c).some(isSync) ? [] : ['guard-sync is not protected']),
];
/** Exactly this entry: with another exception, agents could install a guard. */
const sync = (c: Json): string[] => {
  const now = commands(c).filter(isSync);
  return same(now, [B.guardSync]) ? [] : [`the guard-sync entry must be ${JSON.stringify(B.guardSync)} (now: ${JSON.stringify(now)})`];
};
const regenerable = (c: Json): string[] => without(stringList(c.regenerablePaths) ?? ['(not a list)'], B.regenerablePaths).map((p) => `${p} can be deleted without asking, and is not in the baseline`);

describe('.claude/agency/guard.json', () => {
  test('guard.json: the guard accepts it', () => noProblems(accepted(config)));
  test('guard.json: names this repository', () => {
    noProblems(repository(B.githubRepo)(config));
    // On GitHub the name comes from outside the branch. A run there without it is not a pass.
    const real = process.env.GITHUB_REPOSITORY;
    if (process.env.GITHUB_ACTIONS === 'true' || real !== undefined) noProblems(repository(real ?? '(GITHUB_REPOSITORY is not set)')(config));
  });
  test('guard.json: main is protected', () => noProblems(branches(config)));
  test('guard.json: guard-sync and reset are protected', () => noProblems(protectedCommands(config)));
  test('guard.json: guard-sync is protected except --check', () => noProblems(sync(config)));
  test('guard.json: no other regenerable path', () => noProblems(regenerable(config)));
});

describe('the installed guard', () => {
  // It imports only the build and the comparison, builds in a temporary folder and writes nothing
  // to .claude (Manuel, 2026-12-30). guard-sync.ts itself is a protected command.
  test('installed guard equals a fresh build', () => {
    const dir = mkdtempSync(join(tmpdir(), 'policy-guard-'));
    try {
      const fresh = join(dir, 'agency-guard');
      buildGuard(fresh);
      noProblems(compareTrees(fresh, join(ROOT, INSTALL_DIR)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the comparison sees a changed, a missing and an extra file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'policy-trees-'));
    const tree = (name: string, files: Record<string, string>): string => {
      for (const [rel, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, name, rel)), { recursive: true });
        writeFileSync(join(dir, name, rel), text);
      }
      return join(dir, name);
    };
    try {
      const good = tree('good', { 'guard.sh': 'a', 'guard/main.js': 'b' });
      noProblems(compareTrees(good, tree('same', { 'guard.sh': 'a', 'guard/main.js': 'b' })));
      assert.deepEqual(compareTrees(good, tree('bad', { 'guard.sh': 'x', 'guard/more.js': 'b' })), ['missing: guard/main.js', 'extra: guard/more.js', 'differs: guard.sh']);
      assert.equal(compareTrees(good, join(dir, 'none')).length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the checks on guard.json reject', () => {
  const final = structuredClone(config);
  final.protectedCommands = commands(final).map((c) => (isSync(c) ? structuredClone(B.guardSync) : c));

  test('a config that unprotects something', () => {
    rejects(accepted, final, { 'an unknown key': (c) => void (c.extra = true), 'no branches': (c) => void (c.protectedBranches = []) });
    rejects(repository(B.githubRepo), final, { 'another repository': (c) => void (c.githubRepo = 'someone/agency') });
    rejects(branches, final, { 'main not protected': (c) => void (c.protectedBranches = ['release']) });
    rejects(protectedCommands, final, {
      'no guard-sync': (c) => void (c.protectedCommands = commands(c).filter((x) => !isSync(x))),
      'no reset': (c) => void (c.protectedCommands = commands(c).filter(isSync)),
    });
    rejects(sync, final, {
      'no exception': (c) => void delete commands(c).find(isSync)?.exceptFirstArg,
      'another exception': (c) => void Object.assign(commands(c).find(isSync) ?? {}, { exceptFirstArg: '.' }),
      'two entries': (c) => void commands(c).push({ kind: 'node-script', path: 'scripts/guard-sync.ts', firstArg: 'x' }),
    });
    rejects(regenerable, final, { 'another path': (c) => void (c.regenerablePaths as string[]).push('docs') });
    const stricter = structuredClone(final);
    (stricter.protectedBranches as string[]).push('release');
    commands(stricter).push({ kind: 'package-script', package: 'sandbox', script: 'db:rehearse' });
    for (const check of [accepted, branches, protectedCommands, sync]) noProblems(check(stricter));
  });
});
