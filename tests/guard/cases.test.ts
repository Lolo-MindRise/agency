// Runs every case in tests/guard/cases/*.json against the real guard entry point.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { buildGuard } from '../../scripts/guard-build.ts';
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
  // Projects run the built JavaScript (scripts/guard-build.ts), so that is what is timed.
  const built = mkdtempSync(join(tmpdir(), 'guard-built-'));
  after(() => rmSync(built, { recursive: true, force: true }));

  test('median decision time of the built guard for legitimate calls is under 150 ms (serial sample)', async () => {
    buildGuard(built);
    const sh = join(built, 'guard.sh');
    const sample = cases.filter((c) => c.kind === 'legit' && c.before === undefined).slice(0, 30);
    assert.ok(sample.length > 0, 'no legitimate cases to time');
    const times: number[] = [];
    for (const c of sample) {
      const r = await runCase(c, sh);
      assert.equal(verdict(c, r), null, `the built guard judged ${c.id} differently`);
      times.push(r.ms);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)] ?? Infinity;
    assert.ok(median < 150, `median ${median.toFixed(1)} ms over ${String(times.length)} calls`);
  });
});
