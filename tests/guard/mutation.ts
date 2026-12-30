// Mutation check for the guard corpus: for each rule, runs the corpus against a copy of
// the guard with that rule switched off, and counts the cases that fail. A rule whose
// removal leaves the corpus green is untested and needs new cases.
//
// The guard is built once (scripts/guard-build.ts) and every mutant runs that built
// JavaScript, the form projects run.
//
// Case selection (default mode). Switching a rule off only removes that rule's
// findings, so it can only change a case on which the rule fired. A baseline run traces,
// for every hook call of every case (`before` calls and steps included), the rules that
// produced a finding. A rule counts as fired on a case when:
//   - it produced a finding in any call of the case;
//   - the guard threw in any call (it fails closed, so every rule counts);
//   - a call left no trace and named no rule (every rule counts).
// Each mutant then runs only the cases its rule fired on.
//
// --full runs every case for every rule, and fails if a case that fails under a mutant
// was not in that rule's selection: the default mode would have missed it.
//
// Two counts per rule:
//   failing   cases that fail as the corpus judges them (decision and rule named);
//   decision  cases whose decision itself changes: the call would get through or be
//             downgraded. A rule with failing > 0 but decision = 0 is caught only
//             because its reason names it; other rules already block those calls.
//
// Run: node tests/guard/mutation.ts [--full] [rule ...]
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RULES } from '../../core/hooks/guard/rules/registry.ts';
import { buildGuard } from '../../scripts/guard-build.ts';
import { removeTemplate } from './lib/fixture.ts';
import { GUARD_SH } from './lib/run-guard.ts';
import type { Result } from './lib/run-guard.ts';
import { decisionOk, loadCases, runCaseCalls, verdict } from './lib/verdict.ts';

const CONCURRENCY = Math.min(8, Math.max(2, availableParallelism()));
const TRACE = 'GUARD-MUTATION-TRACE ';
const ALL = '*';

/** A hooks folder: the real wrapper plus the given main.js. Returns the wrapper path. */
function hooksDir(dir: string, mainJs: string): string {
  const hooks = join(dir, 'hooks');
  mkdirSync(join(hooks, 'guard'), { recursive: true });
  writeFileSync(join(hooks, 'package.json'), '{ "type": "module" }\n');
  cpSync(GUARD_SH, join(hooks, 'guard.sh'));
  writeFileSync(join(hooks, 'guard', 'main.js'), mainJs);
  return join(hooks, 'guard.sh');
}

/** The baseline guard: the built guard unchanged, plus a trace of the rules that fired. */
function makeTracer(dir: string, guardJs: string): string {
  return hooksDir(
    dir,
    `import { readFileSync } from 'node:fs';
import { respond } from ${JSON.stringify(guardJs)};
let answer;
try {
  answer = respond(process.argv[2], readFileSync(0, 'utf8'), process.env);
} catch (e) {
  process.stderr.write(${JSON.stringify(TRACE)} + JSON.stringify({ threw: true }) + '\\n');
  throw e;
}
process.stderr.write(${JSON.stringify(TRACE)} + JSON.stringify({ rules: [...new Set(answer.findings.map((f) => f.rule))] }) + '\\n');
if (answer.out !== '') process.stdout.write(answer.out + '\\n');
`,
  );
}

/** The built guard with one rule left out. */
function makeMutant(dir: string, rule: string, builtDir: string, guardJs: string): string {
  if (rule === 'G-FC-wrapper') {
    // The wrapper rule is the wrapper itself: replace it with one that does not fail closed.
    const sh = join(dir, 'hooks', 'guard.sh');
    mkdirSync(join(dir, 'hooks'), { recursive: true });
    writeFileSync(sh, `#!/bin/sh\nmode=$1\n[ "$mode" = turn-end ] && mode=post\nnode ${JSON.stringify(join(builtDir, 'guard', 'main.js'))} "$mode"\n`);
    return sh;
  }
  return hooksDir(dir, `import { main } from ${JSON.stringify(guardJs)};\nmain(process.argv[2], { disabled: new Set([${JSON.stringify(rule)}]) });\n`);
}

/** The rules that fired in one call, or ALL when the call threw or left no trace. */
function firedIn(r: Result): string[] {
  const traced = r.stderr
    .split('\n')
    .filter((l) => l.startsWith(TRACE))
    .map((l) => JSON.parse(l.slice(TRACE.length)) as { rules?: string[]; threw?: boolean });
  if (traced.some((t) => t.threw === true)) return [ALL];
  const named = [...`${r.stdout}\n${r.stderr}`.matchAll(/\[guard (G-[A-Za-z0-9-]+) \//g)].map((m) => m[1] ?? '');
  if (traced.length === 0) return named.length > 0 ? named : [ALL];
  return [...traced.flatMap((t) => t.rules ?? []), ...named];
}

async function pool<T>(items: readonly T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const item = items[next++];
        if (item !== undefined) await fn(item);
      }
    }),
  );
}

interface Outcome {
  rule: string;
  own: number;
  ran: number;
  selected: number;
  failing: string[];
  decision: string[];
  /** --full only: failing cases outside the rule's selection. */
  missed: string[];
}

function seconds(start: number): string {
  return `${((performance.now() - start) / 1000).toFixed(1)} s`;
}

async function run(): Promise<number> {
  const started = performance.now();
  const argv = process.argv.slice(2);
  const full = argv.includes('--full');
  const only = argv.filter((a) => a !== '--full');
  const unknown = only.filter((id) => !RULES.some((r) => r.id === id));
  if (unknown.length > 0) {
    process.stderr.write(`unknown rule(s): ${unknown.join(', ')}\n`);
    return 1;
  }
  const cases = loadCases();
  const rules = RULES.filter((r) => only.length === 0 || only.includes(r.id));
  const root = mkdtempSync(join(tmpdir(), 'guard-mutation-'));
  const results: Outcome[] = [];
  try {
    const builtDir = join(root, 'built');
    buildGuard(builtDir);
    const guardJs = pathToFileURL(join(builtDir, 'guard', 'guard.js')).href;

    // Baseline: the unchanged guard must pass the corpus; record what fired where.
    const tracer = makeTracer(join(root, 'baseline'), guardJs);
    const fired = new Map<string, Set<string>>();
    const broken: string[] = [];
    await pool(cases, CONCURRENCY, async (c) => {
      const calls = await runCaseCalls(c, tracer);
      fired.set(c.id, new Set(calls.flatMap(firedIn)));
      const last = calls.at(-1);
      const wrong = last === undefined ? 'no result' : verdict(c, last);
      if (wrong !== null) broken.push(wrong);
    });
    if (broken.length > 0) {
      process.stdout.write(`The unchanged guard fails ${String(broken.length)} case(s); fix the corpus first:\n${broken.join('\n')}\n`);
      return 1;
    }
    process.stdout.write(`Baseline: ${String(cases.length)} cases green in ${seconds(started)} (${full ? 'full' : 'selected'} mode)\n`);

    for (const r of rules) {
      const selected = cases.filter((c) => {
        const f = fired.get(c.id);
        return f !== undefined && (f.has(r.id) || f.has(ALL));
      });
      const torun = full ? cases : selected;
      const inSelection = new Set(selected.map((c) => c.id));
      const sh = makeMutant(join(root, r.id), r.id, builtDir, guardJs);
      const o: Outcome = {
        rule: r.id,
        own: cases.filter((c) => c.rule === r.id).length,
        ran: torun.length,
        selected: selected.length,
        failing: [],
        decision: [],
        missed: [],
      };
      await pool(torun, CONCURRENCY, async (c) => {
        const last = (await runCaseCalls(c, sh)).at(-1);
        if (last === undefined) throw new Error(`${c.id}: no result`);
        const failed = verdict(c, last) !== null;
        if (failed) o.failing.push(c.id);
        if (!decisionOk(c, last)) o.decision.push(c.id);
        if (failed && !inSelection.has(c.id)) o.missed.push(c.id);
      });
      results.push(o);
      const mark = o.failing.length === 0 ? 'SURVIVED' : 'killed';
      const extra = full ? `  selection ${String(o.selected)}${o.missed.length > 0 ? `  MISSED ${o.missed.join(', ')}` : ''}` : '';
      process.stdout.write(
        `${r.id.padEnd(28)} ${mark.padEnd(9)} failing ${String(o.failing.length).padStart(3)}  decision ${String(o.decision.length).padStart(3)}  ran ${String(o.ran).padStart(3)}/${String(cases.length)}  (own cases ${String(o.own)})${extra}\n`,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    removeTemplate();
  }
  const survivors = results.filter((o) => o.failing.length === 0);
  const reasonOnly = results.filter((o) => o.failing.length > 0 && o.decision.length === 0);
  const missed = results.filter((o) => o.missed.length > 0);
  const runs = results.reduce((n, o) => n + o.ran, 0);
  process.stdout.write(`\n${String(results.length)} rules, ${String(cases.length)} cases, ${String(runs)} mutant case runs, ${seconds(started)}.\n`);
  process.stdout.write(`Survivors (untested): ${survivors.map((o) => o.rule).join(', ') || 'none'}\n`);
  process.stdout.write(`Caught only by the reason check: ${reasonOnly.map((o) => o.rule).join(', ') || 'none'}\n`);
  if (full) {
    process.stdout.write(`Full and selected modes disagree on: ${missed.map((o) => `${o.rule} (${o.missed.join(', ')})`).join('; ') || 'nothing'}\n`);
  }
  return survivors.length === 0 && missed.length === 0 ? 0 : 1;
}

process.exitCode = await run();
