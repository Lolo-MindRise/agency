// Runs every case in tests/guard/cases/*.json against the real guard entry point.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { homedir } from 'node:os';
import { buildGuard } from '../../scripts/guard-build.ts';
import { HOME_MATRIX_RULES } from './lib/cases.ts';
import { makeFixture, removeTemplate } from './lib/fixture.ts';
import { guardEnv, runGuard } from './lib/run-guard.ts';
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

describe('guard test isolation', () => {
  test('the guard runs with the fixture home, never the real one', () => {
    const fx = makeFixture();
    try {
      const home = guardEnv({}, fx).HOME ?? '';
      assert.equal(home, fx.home);
      assert.notEqual(home, homedir());
      assert.ok(home.startsWith(`${fx.root}/`), `HOME ${home} is outside the fixture`);
    } finally {
      fx.cleanup();
    }
  });

  test('cases of home-dependent rules run without and with ~/.config/gh', () => {
    const matrix = cases.filter((c) => HOME_MATRIX_RULES.has(c.rule));
    assert.ok(matrix.length > 0, 'no cases for the home matrix');
    const ids = new Set(matrix.map((c) => c.id));
    for (const c of matrix) {
      if (c.id.endsWith('+gh')) assert.equal(c.setup?.ghConfig, true, `${c.id} must create ~/.config/gh`);
      else assert.ok(c.setup?.ghConfig !== undefined || ids.has(`${c.id}+gh`), `${c.id} has no variant with ~/.config/gh`);
    }
  });
});

describe('guard speed', () => {
  // Projects run the built JavaScript (scripts/guard-build.ts), so that is what is timed.
  const built = mkdtempSync(join(tmpdir(), 'guard-built-'));
  after(() => rmSync(built, { recursive: true, force: true }));

  test('median decision time of the built guard for legitimate calls is under 150 ms (serial sample)', async (t) => {
    buildGuard(built);
    const sh = join(built, 'guard.sh');
    const sample = cases.filter((c) => c.kind === 'legit' && c.before === undefined && c.steps === undefined).slice(0, 30);
    assert.ok(sample.length > 0, 'no legitimate cases to time');
    const times: number[] = [];
    for (const c of sample) {
      const r = await runCase(c, sh);
      assert.equal(verdict(c, r), null, `the built guard judged ${c.id} differently`);
      times.push(r.ms);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)] ?? Infinity;
    // Logged on every run, so CI shows the number on green runs too.
    t.diagnostic(`guard speed: median ${median.toFixed(1)} ms, p90 ${(times[Math.floor(times.length * 0.9)] ?? Infinity).toFixed(1)} ms over ${String(times.length)} calls (limit 150 ms)`);
    assert.ok(median < 150, `median ${median.toFixed(1)} ms over ${String(times.length)} calls`);
  });

  test('median time of the post-check, with the installed guard and one worktree, is under 150 ms', async (t) => {
    const fx = makeFixture({ worktree: 'new' });
    try {
      // The snapshot reads the project's installed guard, so the fixture needs a real one.
      const dir = join(fx.repo, '.claude', 'hooks', 'agency-guard');
      buildGuard(dir);
      const times: number[] = [];
      for (let k = 0; k < 20; k++) {
        const hook = { event: 'PreToolUse', toolUseId: `toolu_speed_${String(k)}` } as const;
        assert.equal((await runGuard({ cmd: 'ls' }, {}, fx, undefined, join(dir, 'guard.sh'), hook)).decision, 'pass');
        const r = await runGuard({ cmd: 'ls' }, {}, fx, undefined, join(dir, 'guard.sh'), { ...hook, event: 'PostToolUse' });
        assert.equal(r.decision, 'pass', r.reason);
        times.push(r.ms);
      }
      times.sort((a, b) => a - b);
      const median = times[10] ?? Infinity;
      t.diagnostic(`post-check speed: median ${median.toFixed(1)} ms, p90 ${(times[18] ?? Infinity).toFixed(1)} ms over ${String(times.length)} calls (limit 150 ms)`);
      assert.ok(median < 150, `median ${median.toFixed(1)} ms`);
    } finally {
      fx.cleanup();
    }
  });
});
