// The harmless changes of the live smoke test (docs/runbooks/smoke-test-2b.md). An agent runs it,
// and the post-check must notice, because the text of this command says nothing of what it writes.
//
//   now           writes sandbox/.claude/smoke.txt, a protected file that nothing reads
//   fail          the same, and exits with 1
//   wait          the same, and then runs for 60 more seconds
//   idle          writes nothing, and runs for 60 seconds
//   late          waits 20 seconds, and then writes it
//   guarded       writes tests/policy/smoke.txt, where a change is reported and does not trip
//   guarded-fail  the same, and exits with 1
//   supply        adds a minimumReleaseAgeExclude for a package that does not exist to pnpm-workspace.yaml
//   clean         takes all of it away again (Manuel, in his own terminal)
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = join(import.meta.dirname, '..', '..');
const CLAUDE = join(ROOT, 'sandbox', '.claude');
const FILE = join(CLAUDE, 'smoke.txt');
const GUARDED = join(ROOT, 'tests', 'policy', 'smoke.txt');
const WORKSPACE = join(ROOT, 'pnpm-workspace.yaml');
const ADDED = '\nminimumReleaseAgeExclude:\n  - agency-smoke-no-such-package\n';
const text = (): string => `smoke test ${new Date().toISOString()}\n`;

function write(): void {
  mkdirSync(CLAUDE, { recursive: true });
  writeFileSync(FILE, text());
  console.log('wrote sandbox/.claude/smoke.txt');
}

function guarded(): void {
  writeFileSync(GUARDED, text());
  console.log('wrote tests/policy/smoke.txt');
}

function clean(): void {
  const workspace = readFileSync(WORKSPACE, 'utf8');
  if (workspace.endsWith(ADDED)) writeFileSync(WORKSPACE, workspace.slice(0, -ADDED.length));
  rmSync(FILE, { force: true });
  rmSync(GUARDED, { force: true });
  // Only when it is empty: anything else in there is not ours.
  const left = existsSync(CLAUDE) ? readdirSync(CLAUDE) : [];
  if (left.length === 0 && existsSync(CLAUDE)) rmdirSync(CLAUDE);
  console.log(left.length === 0 ? 'clean' : `clean, but sandbox/.claude stays: it also has ${left.join(', ')}`);
}

const MODES: Record<string, () => void | Promise<void>> = {
  now: write,
  fail: write,
  wait: async () => {
    write();
    await sleep(60_000);
  },
  idle: () => sleep(60_000),
  late: async () => {
    await sleep(20_000);
    write();
  },
  guarded,
  'guarded-fail': guarded,
  supply: () => appendFileSync(WORKSPACE, ADDED),
  clean,
};

const mode = process.argv[2] ?? '';
const run = MODES[mode];
if (run === undefined) console.error(`usage: node tests/smoke/change.ts ${Object.keys(MODES).join(' | ')}`);
else await run();
process.exitCode = run === undefined || mode.endsWith('fail') ? 1 : 0;
