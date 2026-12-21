// Mutation check for the guard corpus: for each rule, runs the whole corpus against a
// copy of the guard with that rule switched off, and counts the cases that fail.
// A rule whose removal leaves the corpus green is untested and needs new cases.
//
// Two counts per rule:
//   failing   cases that fail as the corpus judges them (decision and rule named);
//   decision  cases whose decision itself changes: the call would get through or be
//             downgraded. A rule with failing > 0 but decision = 0 is caught only
//             because its reason names it; other rules already block those calls.
//
// Run: node tests/guard/mutation.ts [rule ...]
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RULES } from '../../core/hooks/guard/rules/registry.ts';
import { removeTemplate } from './lib/fixture.ts';
import { GUARD_SH, REPO_ROOT } from './lib/run-guard.ts';
import { decisionOk, loadCases, runCase, verdict, type LoadedCase } from './lib/verdict.ts';

const CONCURRENCY = Math.min(8, Math.max(2, availableParallelism()));
const GUARD_TS = pathToFileURL(join(REPO_ROOT, 'core', 'hooks', 'guard', 'guard.ts')).href;

/** A wrapper and entry point that run the real guard with one rule left out. */
function makeMutant(dir: string, rule: string): string {
  const hooks = join(dir, 'hooks');
  mkdirSync(join(hooks, 'guard'), { recursive: true });
  writeFileSync(join(hooks, 'package.json'), '{ "type": "module" }\n');
  if (rule === 'G-FC-wrapper') {
    // The wrapper rule is the wrapper itself: replace it with one that does not fail closed.
    writeFileSync(join(hooks, 'guard.sh'), `#!/bin/sh\nnode ${JSON.stringify(join(REPO_ROOT, 'core', 'hooks', 'guard', 'main.ts'))} "$@"\n`);
    return join(hooks, 'guard.sh');
  }
  cpSync(GUARD_SH, join(hooks, 'guard.sh'));
  writeFileSync(
    join(hooks, 'guard', 'main.js'),
    `import { main } from ${JSON.stringify(GUARD_TS)};\nmain({ disabled: new Set([${JSON.stringify(rule)}]) });\n`,
  );
  return join(hooks, 'guard.sh');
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
  failing: string[];
  decision: string[];
}

async function mutate(rule: string, cases: readonly LoadedCase[], root: string): Promise<Outcome> {
  const dir = join(root, rule);
  const sh = makeMutant(dir, rule);
  const out: Outcome = { rule, own: cases.filter((c) => c.rule === rule).length, failing: [], decision: [] };
  await pool(cases, CONCURRENCY, async (c) => {
    const r = await runCase(c, sh);
    if (verdict(c, r) !== null) out.failing.push(c.id);
    if (!decisionOk(c, r)) out.decision.push(c.id);
  });
  return out;
}

async function run(): Promise<number> {
  const cases = loadCases();
  const only = process.argv.slice(2);
  const rules = RULES.filter((r) => only.length === 0 || only.includes(r.id));
  const root = mkdtempSync(join(tmpdir(), 'guard-mutation-'));
  const results: Outcome[] = [];
  try {
    for (const r of rules) {
      const o = await mutate(r.id, cases, root);
      results.push(o);
      const mark = o.failing.length === 0 ? 'SURVIVED' : 'killed';
      process.stdout.write(
        `${r.id.padEnd(28)} ${mark.padEnd(9)} failing ${String(o.failing.length).padStart(3)}  decision ${String(o.decision.length).padStart(3)}  (own cases ${String(o.own)})\n`,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    removeTemplate();
  }
  const survivors = results.filter((o) => o.failing.length === 0);
  const reasonOnly = results.filter((o) => o.failing.length > 0 && o.decision.length === 0);
  process.stdout.write(`\n${String(results.length)} rules, ${String(cases.length)} cases each run.\n`);
  process.stdout.write(`Survivors (untested): ${survivors.map((o) => o.rule).join(', ') || 'none'}\n`);
  process.stdout.write(`Caught only by the reason check: ${reasonOnly.map((o) => o.rule).join(', ') || 'none'}\n`);
  return survivors.length === 0 ? 0 : 1;
}

process.exitCode = await run();
