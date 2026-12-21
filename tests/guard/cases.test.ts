// Runs every case in tests/guard/cases/*.json against the real guard entry point.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { removeTemplate } from './lib/fixture.ts';
import { describeCall, loadCases, runCase, verdict } from './lib/verdict.ts';

const cases = loadCases();

after(() => removeTemplate());

describe('guard cases', { concurrency: 8 }, () => {
  for (const c of cases) {
    test(`${c.id} ${c.kind} ${c.rule}: ${describeCall(c)}`, async () => {
      const wrong = verdict(c, await runCase(c));
      assert.equal(wrong, null, wrong ?? '');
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
