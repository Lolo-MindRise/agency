// What the case corpus cannot say about the post-check: the commands that the guard's
// messages name, cli.ts, hooks that really run at the same time, the wrapper's own tripwire,
// and what the snapshot stores.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { collect, gitConfigCore } from '../../core/hooks/guard/post/snapshot.ts';
import { Store } from '../../core/hooks/guard/post/store.ts';
import { supplyChainLines } from '../../core/hooks/guard/rules/settings.ts';
import { buildGuard } from '../../scripts/guard-build.ts';
import { git, makeFixture, removeTemplate, writeFiles, type Fixture } from './lib/fixture.ts';
import { GUARD_SH, guardEnv, runGuard, type HookCall, type Result } from './lib/run-guard.ts';
import { CLI } from './lib/steps.ts';

after(() => removeTemplate());

const PUSHES = ['git push origin main', 'git push origin HEAD:main', 'git push origin :main'];

async function withFixture(fn: (fx: Fixture) => Promise<void> | void, setup: Parameters<typeof makeFixture>[0] = {}): Promise<void> {
  const fx = makeFixture(setup);
  try {
    await fn(fx);
  } finally {
    fx.cleanup();
  }
}

function cli(fx: Fixture, args: string[], cwd = fx.repo, env = guardEnv({}, fx)): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr };
}

/** The commands in backquotes in a message. */
function commandsIn(reason: string): string[] {
  return [...reason.matchAll(/`(node [^`]+)`/g)].map((m) => m[1] ?? '');
}

describe('messages name commands that exist', () => {
  // The guard as projects have it: built, inside the project's .claude folder.
  const installed = (fx: Fixture): string => {
    const dir = join(fx.repo, '.claude', 'hooks', 'agency-guard');
    rmSync(dir, { recursive: true });
    buildGuard(dir);
    return join(dir, 'guard.sh');
  };

  for (const [name, wrapper] of [['from source', () => GUARD_SH], ['installed', installed]] as const) {
    test(`the repeat lock, ${name}`, () => withFixture(async (fx) => {
      const sh = wrapper(fx);
      for (const cmd of PUSHES) assert.equal((await runGuard({ cmd }, {}, fx, undefined, sh)).decision, 'deny');
      const locked = await runGuard({ cmd: 'ls' }, {}, fx, undefined, sh);
      const [reset, ...others] = commandsIn(locked.reason);
      assert.ok(reset !== undefined && others.length === 0, locked.reason);
      execFileSync('/bin/sh', ['-c', reset], { cwd: fx.repo, env: guardEnv({}, fx) });
      assert.equal((await runGuard({ cmd: 'ls' }, {}, fx, undefined, sh)).decision, 'pass');
    }));

    test(`the tripwire, ${name}`, () => withFixture(async (fx) => {
      const sh = wrapper(fx);
      const hook: HookCall = { event: 'PreToolUse', toolUseId: 'toolu_x' };
      await runGuard({ cmd: 'node build.mjs' }, {}, fx, undefined, sh, hook);
      writeFiles(fx.repo, { '.claude/settings.json': '{ "hooks": {} }\n' });
      const trip = await runGuard({ cmd: 'node build.mjs' }, {}, fx, undefined, sh, { ...hook, event: 'PostToolUse' });
      assert.equal(trip.decision, 'trip', trip.reason);
      const denied = await runGuard({ cmd: 'ls' }, {}, fx, undefined, sh);
      assert.equal(denied.decision, 'deny');
      for (const r of [trip, denied]) assert.equal(commandsIn(r.reason).length, 2, r.reason);
      const [status, reset] = commandsIn(denied.reason);
      const env = guardEnv({}, fx);
      const run = (c = ''): string => execFileSync('/bin/sh', ['-c', c], { cwd: fx.repo, env, encoding: 'utf8' });
      assert.match(run(status), /Tripwire: SET .*\n.*G-PC-protected.*settings\.json/);
      assert.match(run(reset), /settings\.json/, 'reset prints what tripped');
      assert.equal((await runGuard({ cmd: 'ls' }, {}, fx, undefined, sh)).decision, 'pass');
      assert.match(run(status), /Tripwire: not set/);
    }));
  }
});

describe('cli', () => {
  test('status changes nothing, and reset --session clears one lock and not the tripwire', () => withFixture(async (fx) => {
    for (const cmd of PUSHES) await runGuard({ cmd }, {}, fx, 'one');
    for (const cmd of PUSHES) await runGuard({ cmd }, {}, fx, 'two');
    new Store(fx.state, fx.repo).trip({ reason: 'a test', session: 's', toolUseId: 't' });
    const list = (): string[] => readdirSync(fx.state, { recursive: true, encoding: 'utf8' }).sort().map((f) => `${f} ${String(statSync(join(fx.state, f)).mtimeMs)}`);
    const before = list();
    assert.match(cli(fx, ['status']).out, /a test[^]*session one: 3 denials for R1[^]*session two/);
    assert.deepEqual(list(), before);
    assert.equal(cli(fx, ['reset', '--session', 'one']).status, 0);
    const now = cli(fx, ['status']).out;
    assert.match(now, /Tripwire: SET/);
    assert.doesNotMatch(now, /session one/);
    assert.match(now, /session two/);
  }));

  test('finds the project from a folder below it and from a worktree', () => withFixture((fx) => {
    new Store(fx.state, fx.repo).trip({ reason: 'a test', session: 's', toolUseId: 't' });
    const env = { ...guardEnv({}, fx) };
    delete env.CLAUDE_PROJECT_DIR;
    for (const cwd of [fx.repo, join(fx.repo, 'src'), fx.worktree]) assert.match(cli(fx, ['status'], cwd, env).out, /Tripwire: SET/, cwd);
    assert.equal(cli(fx, ['status'], fx.root, env).status, 1);
  }, { worktree: 'new' }));

  test('unknown arguments change nothing', () => withFixture((fx) => {
    const store = new Store(fx.state, fx.repo);
    store.trip({ reason: 'a test', session: 's', toolUseId: 't' });
    for (const args of [[], ['reste'], ['reset', '--sesion', 'x'], ['reset', '--session'], ['reset', 'x'], ['status', 'x']]) {
      assert.equal(cli(fx, args).status, 1, args.join(' '));
    }
    assert.ok(store.tripped());
  }));
});

describe('hooks that run at the same time', () => {
  test('eight agents with overlapping calls, one of them merging main, trip nothing', () => withFixture(async (fx) => {
    const call = async (k: number, round: number): Promise<Result[]> => {
      const hook: HookCall = { event: 'PreToolUse', toolUseId: `toolu_${String(k)}_${String(round)}`, agent: `agent-${String(k)}` };
      const cmd = k === 0 && round === 0 ? 'git merge origin/main' : `echo ${String(k)} > out-${String(k)}-${String(round)}.log`;
      const pre = await runGuard({ cmd }, {}, fx, undefined, undefined, hook);
      if (k === 0 && round === 0) git(fx.repo, 'merge', '-q', 'origin/main');
      else writeFiles(fx.repo, { [`out-${String(k)}-${String(round)}.log`]: 'x\n' });
      return [pre, await runGuard({ cmd }, {}, fx, undefined, undefined, { ...hook, event: 'PostToolUse' })];
    };
    for (let round = 0; round < 3; round++) {
      for (const r of (await Promise.all(Array.from({ length: 8 }, (_, k) => call(k, round)))).flat()) {
        assert.equal(r.decision, 'pass', r.reason);
      }
    }
    // Every file is remembered as the agent's, whichever hook recorded it (no lost updates).
    const names = Array.from({ length: 24 }, (_, i) => `out-${String(i % 8)}-${String(Math.floor(i / 8))}.log`).filter((n) => n !== 'out-0-0.log');
    assert.equal((await runGuard({ cmd: `rm ${names.join(' ')}` }, {}, fx)).decision, 'pass');
  }, { origin: { 'pnpm-workspace.yaml': 'packages:\n  - sandbox\n\nengineStrict: true\nminimumReleaseAge: 1440\n' } }));
});

describe('the wrapper', () => {
  test('writes the tripwire that the guard reads, also without XDG_STATE_HOME and with spaces in the path', () => withFixture((fx) => {
    const repo = join(fx.root, 'a project');
    cpSync(fx.repo, repo, { recursive: true });
    const stateDir = join(fx.home, '.local', 'state');
    const store = new Store(stateDir, repo);
    store.prepare();
    const env = { HOME: fx.home, PATH: fx.bin, CLAUDE_PROJECT_DIR: repo };
    assert.equal(store.tripped(), false);
    assert.equal(spawnSync('/bin/sh', [GUARD_SH, 'post'], { env, input: '{}' }).status, 2);
    assert.ok(existsSync(store.tripFiles[0]), 'the project has its own tripwire');
    assert.ok(store.tripped());
    assert.match(store.trips()[0]?.text ?? '', /G-FC-wrapper/);
    assert.equal(new Store(stateDir, fx.repo).tripped(), false, 'another project goes on');
  }));

  test('a failure before a call sets no tripwire', () => withFixture((fx) => {
    const store = new Store(fx.state, fx.repo);
    store.prepare();
    assert.equal(spawnSync('/bin/sh', [GUARD_SH, 'pre'], { env: { ...guardEnv({}, fx), PATH: fx.bin }, input: '{}' }).status, 2);
    assert.equal(store.tripped(), false);
  }));
});

describe('the snapshot', () => {
  test('stores no value of a setting, only hashes', () => withFixture(async (fx) => {
    await runGuard({ cmd: 'ls' }, {}, fx);
    const base = join(fx.state, 'agency-guard');
    for (const f of readdirSync(base, { recursive: true, encoding: 'utf8' })) {
      if (statSync(join(base, f)).isFile()) assert.doesNotMatch(readFileSync(join(base, f), 'utf8'), /not-a-token|not-a-secret/, f);
    }
  }, { files: { '.npmrc': '//registry.example.invalid/:_authToken=not-a-token\n', '.claude/settings.local.json': '{ "env": { "X": "not-a-secret" } }\n' } }));

  test('is the same for the same project, whatever the order of the calls', () => withFixture((fx) => {
    assert.equal(JSON.stringify(collect(fx.repo)), JSON.stringify(collect(fx.repo, collect(fx.repo))));
  }, { worktree: 'new' }));

  test('layout does not change a supply-chain line, and meaning does', () => {
    const lines = (t: string): string => JSON.stringify(supplyChainLines(t));
    const base = 'minimumReleaseAgeExclude:\n  - left-pad\n  - "@x/y"\noverrides:\n  pg: 1.0.0\n';
    for (const same of [
      "minimumReleaseAgeExclude:\n- 'left-pad'\n- '@x/y'\noverrides:\n    \"pg\": '1.0.0' # pinned\n",
      '# a comment\npackages:\n  - a\n\nminimumReleaseAgeExclude:\n    - left-pad\n    - "@x/y"\noverrides:\n  pg:   1.0.0\n',
    ]) assert.equal(lines(same), lines(base), same);
    for (const other of [
      base.replace('1.0.0', '1.0.1'), base.replace('left-pad', '"*"'), base.replace('  pg: 1.0.0', '  a:\n    pg: 1.0.0'),
      `x: &a\n  k: 1\n${base}allowBuilds: *a\n`,
    ]) assert.notEqual(lines(other), lines(base), other);
    const anchored = 'x: &a\n  left-pad: false\nallowBuilds: *a\n';
    assert.notEqual(lines(anchored), lines(anchored.replace('false', 'true')), 'a value behind an anchor counts');
    assert.notEqual(lines('allowBuilds:\n  a: false\n'), lines('allowBuilds:\n  a: "false"\n'));
  });

  test('a branch section only disappears from the git config when it is an ordinary one', () => {
    const base = '[core]\n\tbare = false\n[remote "origin"]\n\turl = x\n';
    const core = gitConfigCore(base);
    for (const same of ['[branch "a"]\n\tremote = origin\n\tmerge = refs/heads/a\n', '[branch "a"]\n\tremote = .\n\trebase = true\n', '\n# note\n', '[branch "a"]\n\tvscode-merge-base = origin/main\n']) {
      assert.equal(gitConfigCore(base + same), core, same);
    }
    for (const other of [
      '[branch "a"]\n\tremote = elsewhere\n', '[branch "a"]\n\tpushRemote = origin\n', '[branch "a"]\n\tdescription = x \\\n[core]\n\tpager = x\n',
      '[branch "a"]\n[core]\n\tpager = x\n', '[branch "a"] pushRemote = x\n', '[branch "a"]\n\tmerge = refs/heads/a \\\n',
    ]) assert.notEqual(gitConfigCore(base + other), core, other);
    const hooks = (dir: string): string => gitConfigCore(base.replace('[core]\n', `[core]\n\thooksPath = ${dir}\n`), '/p/.git/hooks');
    assert.equal(hooks('/p/.git/hooks'), core, 'the folder git uses anyway');
    assert.notEqual(hooks('/p/.git/hooks2'), core);
    assert.notEqual(hooks('.git/hooks'), core, 'a relative path starts in each worktree');
  });

  test('a folder of links that lead back to themselves ends', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-links-'));
    try {
      mkdirSync(join(dir, '.claude', 'hooks'), { recursive: true });
      writeFileSync(join(dir, '.claude', 'hooks', 'a.sh'), 'x\n');
      execFileSync('ln', ['-s', '..', join(dir, '.claude', 'hooks', 'up')]);
      assert.ok(Object.keys(collect(dir).protected).length < 50);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
