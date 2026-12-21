// Runs every case in tests/guard/cases/*.json against the real guard entry point.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { loadCases, type LoadedCase } from './lib/cases.ts';
import { makeFixture, removeTemplate, writeFiles } from './lib/fixture.ts';
import { runGuard, type Result } from './lib/run-guard.ts';

const cases = loadCases();

function describeCall(c: LoadedCase): string {
  if (c.setup?.stdinRaw !== undefined) return `stdin ${JSON.stringify(c.setup.stdinRaw).slice(0, 60)}`;
  if (c.cmd !== undefined) return c.cmd.replaceAll('\n', '\\n').slice(0, 90);
  return `${c.tool ?? ''} ${JSON.stringify(c.input).slice(0, 80)}`;
}

function check(c: LoadedCase, r: Result): void {
  const where = `${c.id} [${c.kind} ${c.rule}] ${describeCall(c)}\n  got ${r.decision}: ${r.reason.slice(0, 300)}`;
  assert.notEqual(r.decision, 'invalid', `guard answered with an invalid result\n${where}`);
  if (c.expected === 'block') {
    assert.ok(r.decision === 'ask' || r.decision === 'deny', `expected a block\n${where}`);
    return;
  }
  assert.equal(r.decision, c.expected, `expected ${c.expected}\n${where}`);
  if (c.expected !== 'pass') {
    assert.ok(r.reason.includes(`[guard ${c.rule} `), `reason must name ${c.rule}\n${where}`);
  }
}

async function runCase(c: LoadedCase): Promise<Result> {
  const setup = c.setup ?? {};
  const fx = makeFixture(setup);
  try {
    for (const call of c.before ?? []) {
      await runGuard(call, setup, fx);
      writeFiles(fx.repo, call.createAfter ?? {});
    }
    return await runGuard(c, setup, fx, setup.session);
  } finally {
    fx.cleanup();
  }
}

after(() => removeTemplate());

describe('guard cases', { concurrency: 8 }, () => {
  for (const c of cases) {
    test(`${c.id} ${c.kind} ${c.rule}: ${describeCall(c)}`, async () => {
      check(c, await runCase(c));
    });
  }
});

describe('guard speed', () => {
  test('median decision time for legitimate calls is under 150 ms (serial sample)', async () => {
    const sample = cases.filter((c) => c.kind === 'legit' && c.before === undefined).slice(0, 30);
    assert.ok(sample.length > 0, 'no legitimate cases to time');
    const times: number[] = [];
    for (const c of sample) times.push((await runCase(c)).ms);
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)] ?? Infinity;
    assert.ok(median < 150, `median ${median.toFixed(1)} ms over ${String(times.length)} calls`);
  });
});
