// Installs the built guard into a project's .claude/hooks/agency-guard/.
//
//   node scripts/guard-sync.ts [projectDir]          build and install
//   node scripts/guard-sync.ts --check [projectDir]  compare the installed guard with a
//                                                    fresh build; exit 1 if they differ
//
// projectDir defaults to this repository. The script is a protected command (R4): the
// guard denies it to agents, and the sandbox denies writes to .claude/hooks/**, so
// Manuel runs it himself with `!`.
//
// It refuses to install when:
//   - the guard sources (core/hooks, the build script, the TypeScript config) have
//     uncommitted changes, so the installed guard always matches a commit;
//   - the project's .claude/agency/guard.json is missing or invalid, because the guard
//     would then deny every call.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { loadConfig } from '../core/hooks/guard/config.ts';
import { buildGuard } from './guard-build.ts';

const ROOT = join(import.meta.dirname, '..');
const SOURCES = ['core/hooks', 'scripts/guard-build.ts', 'tsconfig.base.json', 'package.json', 'pnpm-lock.yaml'];

export const INSTALL_DIR = join('.claude', 'hooks', 'agency-guard');

/** Every file under dir, as sorted relative paths. */
export function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p));
    }
  };
  walk(dir);
  return out.sort();
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** Differences between two built trees; empty when they are byte for byte the same. */
export function compareTrees(expected: string, actual: string): string[] {
  if (!existsSync(actual)) return [`${actual} does not exist`];
  const a = listFiles(expected);
  const b = listFiles(actual);
  const diffs: string[] = [];
  for (const f of a) if (!b.includes(f)) diffs.push(`missing: ${f}`);
  for (const f of b) if (!a.includes(f)) diffs.push(`extra: ${f}`);
  for (const f of a) {
    if (b.includes(f) && sha256(join(expected, f)) !== sha256(join(actual, f))) diffs.push(`differs: ${f}`);
  }
  return diffs;
}

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function fail(message: string): never {
  process.stderr.write(`guard-sync: ${message}\n`);
  process.exit(1);
}

function main(argv: string[]): void {
  const check = argv.includes('--check');
  const rest = argv.filter((a) => a !== '--check');
  if (rest.length > 1 || rest.some((a) => a.startsWith('-'))) fail('usage: node scripts/guard-sync.ts [--check] [projectDir]');
  const project = resolve(rest[0] ?? ROOT);
  const target = join(project, INSTALL_DIR);
  const scratch = mkdtempSync(join(tmpdir(), 'guard-sync-'));
  try {
    const fresh = join(scratch, 'agency-guard');
    buildGuard(fresh);
    if (check) {
      const diffs = compareTrees(fresh, target);
      if (diffs.length > 0) fail(`the installed guard in ${target} is not a fresh build:\n  ${diffs.join('\n  ')}`);
      process.stdout.write(`guard-sync: ${target} matches a fresh build (${String(listFiles(fresh).length)} files)\n`);
      return;
    }
    const dirty = git('status', '--porcelain', '--', ...SOURCES);
    if (dirty !== '') fail(`the guard sources have uncommitted changes; commit them first:\n${dirty}`);
    const config = loadConfig(project);
    if (!config.ok) fail(`${join(project, '.claude', 'agency', 'guard.json')}: ${config.error}`);
    // Put the new tree next to the old one, then swap with renames, so a hook call
    // never sees a half-written guard. A call during the swap finds no guard and is
    // blocked (the hook fails closed).
    const staged = `${target}.new-${String(process.pid)}`;
    const old = `${target}.old-${String(process.pid)}`;
    buildGuard(staged);
    if (existsSync(target)) renameSync(target, old);
    renameSync(staged, target);
    rmSync(old, { recursive: true, force: true });
    const files = listFiles(target);
    process.stdout.write(`guard-sync: installed the guard from ${git('rev-parse', '--short', 'HEAD')} into ${target}\n`);
    for (const f of files) process.stdout.write(`  ${sha256(join(target, f)).slice(0, 12)}  ${f}\n`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) main(process.argv.slice(2));
