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
import { git, GITHUB_LOG, makeFixture, pushToGitHub, removeTemplate, writeFiles, type Fixture } from './lib/fixture.ts';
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

/** "Only read" made agents try ls, which is denied: a message that stops them names the tools that still work. */
function namesReadTools(reason: string): void {
  assert.match(reason, /only the Read, Grep and Glob tools/, reason);
  assert.doesNotMatch(reason, /only read|only reads/, reason);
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
      namesReadTools(locked.reason);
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
      for (const r of [trip, denied]) {
        assert.equal(commandsIn(r.reason).length, 2, r.reason);
        namesReadTools(r.reason);
      }
      const [status, reset] = commandsIn(denied.reason);
      const env = guardEnv({}, fx);
      const run = (c = ''): string => execFileSync('/bin/sh', ['-c', c], { cwd: fx.repo, env, encoding: 'utf8' });
      assert.match(run(status), /Tripwire: SET .*\n.*G-PC-protected.*settings\.json/);
      assert.match(run(reset), /settings\.json/, 'reset prints what tripped');
      assert.equal((await runGuard({ cmd: 'ls' }, {}, fx, undefined, sh)).decision, 'pass');
      assert.match(run(status), /Tripwire: not set/);
    }));
  }

  test('an agent may run status and install with the installed cli while GitHub\'s main has the same one', async () => {
    for (const merged of [true, false]) {
      await withFixture(async (fx) => {
        const sh = installed(fx);
        const rel = '.claude/hooks/agency-guard/guard/cli.js';
        if (merged) pushToGitHub(fx, { [rel]: readFileSync(join(fx.repo, rel), 'utf8') });
        for (const args of ['status', 'install 0123456789']) {
          const r = await runGuard({ cmd: `node ${rel} ${args}` }, {}, fx, undefined, sh);
          assert.equal(r.decision, merged ? 'pass' : 'ask', r.reason);
          assert.match(r.reason, merged ? /^$/ : /G-R1-gh-token-path/);
        }
      });
    }
  });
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

  test('status says whether the agents\' gh uses the App\'s token', () => withFixture((fx) => {
    const right = '{ "env": { "GH_CONFIG_DIR": "/run/agency-gh" } }\n';
    const terminal = guardEnv({}, fx);
    const session = (value?: string): NodeJS.ProcessEnv => ({ ...terminal, CLAUDECODE: '1', ...(value === undefined ? {} : { GH_CONFIG_DIR: value }) });
    const says = (files: Record<string, string>, env = terminal): string => {
      writeFiles(fx.repo, { '.claude/settings.json': '{}\n', '.claude/settings.local.json': '{}\n', ...files });
      return /^gh token folder.*$/m.exec(cli(fx, ['status'], fx.repo, env).out)?.[0] ?? '';
    };
    assert.match(says({ '.claude/settings.json': right }), /as it must be \(\.claude\/settings\.json\)/);
    assert.match(says({ '.claude/settings.json': right }, session('/run/agency-gh')), /as it must be \(this session/);
    assert.match(says({}), /WRONG.*no settings file sets GH_CONFIG_DIR/);
    assert.match(says({ '.claude/settings.json': right, '.claude/settings.local.json': '{ "env": { "GH_CONFIG_DIR": "/home/x/.config/gh" } }\n' }), /WRONG.*settings\.local\.json has "\/home\/x/);
    assert.match(says({ '.claude/settings.json': right }, session()), /WRONG.*this session has "not set"/);
    assert.match(says({ '.claude/settings.json': right }, session('')), /WRONG.*this session has ""/);
    assert.match(says({ '.claude/settings.json': right, '.claude/settings.local.json': '{' }), /WRONG.*settings\.local\.json cannot be read/);
    assert.doesNotMatch(says({ '.claude/settings.json': '{ "env": { "GH_CONFIG_DIR": "a\\u001b[2K" } }\n' }), /\u001b/);
  }));

  test('status counts a call as open until its turn has ended and it was compared, and then not', () => withFixture(async (fx) => {
    const open = (): string => /^Open calls with a snapshot: (\d+)/m.exec(cli(fx, ['status']).out)?.[1] ?? 'no line';
    const files = (): number => readdirSync(join(new Store(fx.state, fx.repo).dir, 'calls')).length;
    const pre = (toolUseId: string, cmd: string, who: Partial<HookCall> = {}): Promise<Result> => runGuard({ cmd }, {}, fx, undefined, undefined, { event: 'PreToolUse', toolUseId, ...who });
    const end = async (hook: Omit<HookCall, 'toolUseId'>): Promise<void> => {
      const r = await runGuard({}, {}, fx, undefined, undefined, { toolUseId: '', ...hook });
      assert.equal(r.decision, 'pass', r.reason);
    };
    await pre('toolu_refused', 'pnpm add left-pad');
    assert.equal(open(), '1', 'it waits for an answer');
    await end({ event: 'Interrupt', refused: true });
    assert.equal(open(), '0', 'refused');
    await pre('toolu_cut', 'pnpm test');
    await end({ event: 'Interrupt' });
    assert.equal(open(), '0', 'Esc');
    await pre('toolu_denied', 'pnpm test');
    await end({ event: 'Stop' });
    assert.equal(open(), '0', 'denied by Claude Code itself, and the turn ended');
    await pre('toolu_sub', 'pnpm add left-pad', { agent: 'one' });
    await end({ event: 'Stop' });
    assert.equal(open(), '1', 'the main turn ended, the subagent goes on');
    await end({ event: 'SubagentStop', agent: 'one' });
    assert.equal(open(), '0', 'the subagent ended');
    // A post event may still come late, so the snapshots stay for a day.
    const ids = ['toolu_refused', 'toolu_cut', 'toolu_denied', 'toolu_sub'];
    assert.equal(files(), ids.length);
    for (const id of ids) new Store(fx.state, fx.repo).backdateCall(id, 25 * 3_600_000);
    await next(fx);
    assert.equal(files(), 0);
    // A guard with another format of the snapshots leaves calls that nobody can compare.
    await pre('toolu_older', 'pnpm test', { prompt: 'earlier' });
    const older = join(new Store(fx.state, fx.repo).dir, 'calls', 'toolu_older.json');
    writeFileSync(older, readFileSync(older, 'utf8').replace(/"state":"[^"]*"/, '"state":"unreadable"'));
    assert.equal(open(), '1');
    await next(fx);
    assert.equal(open(), '0', 'its prompt is over');
  }));

  // An agent may run both although cli.ts names the token variable (D7), so they must only compare the value.
  test('status and install open nothing in a token folder, and start no program', () => withFixture((fx) => {
    const log = join(fx.root, 'touched.log');
    // Loaded before the cli: writes down the first argument of every call to node:fs and node:child_process.
    const spy = `
      import fs, { appendFileSync } from 'node:fs';
      import child from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const seen = [];
      const append = appendFileSync;
      process.on('exit', () => append(${JSON.stringify(log)}, [...seen].join('')));
      for (const m of [fs, fs.promises, child]) for (const [k, f] of Object.entries(m)) {
        if (typeof f !== 'function' || /^[A-Z_]/.test(k)) continue;
        m[k] = Object.assign(function (...a) { seen.push((m === child ? 'program ' : 'file ') + String(a[0]) + '\\n'); return f.apply(this, a); }, f);
      }
      syncBuiltinESMExports();`;
    const real = join(fx.home, '.config', 'gh-agency');
    const store = new Store(fx.state, fx.repo);
    store.prepare();
    const id = store.keepList('zod 4.1.0\n');
    for (const folder of ['/run/agency-gh', real]) {
      writeFiles(fx.repo, { '.claude/settings.json': JSON.stringify({ env: { GH_CONFIG_DIR: folder } }) });
      const env = { ...guardEnv({}, fx), CLAUDECODE: '1', GH_CONFIG_DIR: folder };
      const run = (...args: string[]): string => {
        const r = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(spy)}`, CLI, ...args], { cwd: fx.repo, env, encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr);
        return r.stdout;
      };
      assert.match(run('status'), folder === real ? /WRONG.*this session has/ : /as it must be \(this session/);
      assert.match(run('install', id), /zod 4\.1\.0/);
    }
    const touched = readFileSync(log, 'utf8').trim().split('\n');
    assert.ok(touched.includes(`file ${join(fx.repo, '.claude', 'settings.json')}`), 'the spy sees what status reads');
    assert.deepEqual(touched.filter((t) => t.startsWith('program ') || /agency-gh|\.config|hosts\.yml|\/run\//.test(t)), []);
  }, { ghConfig: true }));

  test('unknown arguments change nothing', () => withFixture((fx) => {
    const store = new Store(fx.state, fx.repo);
    store.trip({ reason: 'a test', session: 's', toolUseId: 't' });
    for (const args of [[], ['reste'], ['reset', '--sesion', 'x'], ['reset', '--session'], ['reset', 'x'], ['status', 'x']]) {
      assert.equal(cli(fx, args).status, 1, args.join(' '));
    }
    assert.ok(store.tripped());
  }));
});

/** One call, with something that happens while it runs. */
async function during(fx: Fixture, id: string, effect: () => void, session?: string): Promise<Result> {
  const hook: HookCall = { event: 'PreToolUse', toolUseId: `toolu_${id}` };
  await runGuard({ cmd: 'node build.mjs' }, {}, fx, session, undefined, hook);
  effect();
  return runGuard({ cmd: 'node build.mjs' }, {}, fx, session, undefined, { ...hook, event: 'PostToolUse' });
}

let calls = 0;
/** One harmless call from start to end; the answer is the one before it, which tells what changed between calls. */
async function next(fx: Fixture, session?: string): Promise<Result> {
  const hook: HookCall = { event: 'PreToolUse', toolUseId: `toolu_next${String(calls++)}` };
  const before = await runGuard({ cmd: 'ls' }, {}, fx, session, undefined, hook);
  const after = await runGuard({ cmd: 'ls' }, {}, fx, session, undefined, { ...hook, event: 'PostToolUse' });
  assert.equal(after.decision, 'pass', after.reason);
  return before;
}

describe('warnings stay until Manuel acknowledges them', () => {
  const pending = (fx: Fixture): string[] => [...cli(fx, ['status']).out.matchAll(/^ {2}([0-9a-f]{10}) /gm)].map((m) => m[1] ?? '');
  const settings = (fx: Fixture, model: string) => (): void => writeFiles(fx.repo, { '.claude/settings.json': `{ "model": "${model}" }\n` });

  test('through more calls, a new session and a reset, and one ack clears only its own', () => withFixture(async (fx) => {
    await next(fx);
    settings(fx, 'one')();
    const warned = await next(fx);
    assert.equal(warned.decision, 'warn');
    assert.ok(commandsIn(warned.reason).some((c) => c.endsWith('cli.ts status')), warned.reason);
    settings(fx, 'two')();
    assert.equal((await next(fx)).decision, 'warn');
    const both = pending(fx);
    assert.equal(both.length, 2, 'two changes with the same message are two warnings');
    for (let k = 0; k < 3; k++) assert.equal((await next(fx)).decision, 'pass');
    await next(fx, 'another-session');
    assert.equal((await during(fx, 't', () => writeFiles(fx.repo, { '.claude/hooks/x.sh': '1\n' }))).decision, 'trip');
    assert.equal(cli(fx, ['reset']).status, 0);
    assert.deepEqual(pending(fx), both, 'reset clears the tripwire and no warning');
    const r = cli(fx, ['ack', both[0] ?? '']);
    assert.equal(r.status, 0);
    assert.match(r.out, /settings\.json changed/, 'ack prints what it clears');
    assert.deepEqual(pending(fx), both.slice(1));
  }));

  test('status lists all of them, with the command that acknowledges them', () => withFixture(async (fx) => {
    await next(fx);
    for (let k = 0; k < 12; k++) {
      settings(fx, String(k))();
      await next(fx);
    }
    assert.equal(pending(fx).length, 12);
    const command = commandsIn(cli(fx, ['status']).out).find((c) => c.includes(' ack '));
    execFileSync('/bin/sh', ['-c', command ?? 'false'], { cwd: fx.repo, env: guardEnv({}, fx) });
    assert.match(cli(fx, ['status']).out, /Warnings: none/);
  }));

  test('what only Claude was told is listed too', () => withFixture(async (fx) => {
    assert.equal((await during(fx, 'w', () => writeFiles(fx.repo, { '.github/workflows/ci.yml': 'name: x\n' }))).decision, 'warn');
    assert.match(cli(fx, ['status']).out, /G-PC-guarded.*ci\.yml/);
  }));

  test('the same change is listed again when it comes back after an ack, and once when two sessions see it', () => withFixture(async (fx) => {
    for (const s of ['one', 'two']) await next(fx, s);
    settings(fx, 'x')();
    for (const s of ['one', 'two']) assert.equal((await next(fx, s)).decision, 'warn');
    const [id, ...others] = pending(fx);
    assert.deepEqual(others, []);
    assert.equal(cli(fx, ['ack', id ?? '']).status, 0);
    assert.deepEqual(pending(fx), []);
    git(fx.repo, 'checkout', '-q', '--', '.claude/settings.json');
    await next(fx, 'one');
    cli(fx, ['ack', ...pending(fx)]);
    settings(fx, 'x')();
    await next(fx, 'one');
    assert.deepEqual(pending(fx), [id]);
  }));

  test('a change of guard.json makes no match with GitHub count until it is acknowledged', () => withFixture(async (fx) => {
    const restore = (): void => { git(fx.repo, 'restore', '--source=origin/main', '.claude/settings.json'); };
    settings(fx, 'mine')();
    await next(fx);
    writeFiles(fx.repo, { '.claude/agency/guard.json': `${readFileSync(join(fx.repo, '.claude/agency/guard.json'), 'utf8')}\n` });
    assert.match((await next(fx)).reason, /Until Manuel acknowledges this warning/);
    assert.equal((await during(fx, 'g', restore)).decision, 'trip');
    assert.equal(cli(fx, ['reset']).status, 0);
    cli(fx, ['ack', ...pending(fx)]);
    settings(fx, 'mine again')();
    await next(fx);
    const matched = await during(fx, 'h', restore);
    assert.equal(matched.decision, 'warn', matched.reason);
    assert.match(matched.reason, /matches main on GitHub/);
  }));

  test('an unknown id clears nothing', () => withFixture(async (fx) => {
    await next(fx);
    settings(fx, 'x')();
    await next(fx);
    const [id] = pending(fx);
    assert.ok(id !== undefined);
    for (const args of [['ack'], ['ack', '0000000000'], ['ack', id, '0000000000'], ['ack', 'all']]) assert.equal(cli(fx, args).status, 1, args.join(' '));
    assert.deepEqual(pending(fx), [id]);
  }));

  test('a file name cannot write to the terminal', () => withFixture(async (fx) => {
    await during(fx, 'e', () => writeFiles(fx.repo, { 'tests/policy/a\u001b[2Jb\r.ts': '1\n' }));
    assert.doesNotMatch(cli(fx, ['status']).out, /[\u001b\r]/);
    assert.equal(pending(fx).length, 1);
  }));
});

describe('installs while a supply-chain warning is open', () => {
  const FROZEN = 'pnpm install --frozen-lockfile';
  const ids = (fx: Fixture): string[] => [...cli(fx, ['status']).out.matchAll(/^ {2}([0-9a-f]{10}) /gm)].map((m) => m[1] ?? '');

  test('each one asks and names every warning id, until Manuel has acknowledged them all', () => withFixture(async (fx) => {
    await next(fx);
    for (const age of ['1', '2']) {
      writeFiles(fx.repo, { 'pnpm-workspace.yaml': `packages:\n  - sandbox\n\nengineStrict: true\nminimumReleaseAge: ${age}\n` });
      assert.equal((await next(fx)).decision, 'warn');
    }
    writeFiles(fx.repo, { '.claude/settings.json': '{ "model": "x" }\n' });
    await next(fx);
    const [first, second, other] = ids(fx);
    assert.ok(first !== undefined && second !== undefined && other !== undefined);
    for (const cmd of [FROZEN, 'pnpm install', 'pnpm add left-pad', 'npx left-pad']) {
      const r = await runGuard({ cmd }, {}, fx);
      assert.equal(r.decision, 'ask', cmd);
      assert.ok(r.reason.includes(first) && r.reason.includes(second), `${cmd}: ${r.reason}`);
      assert.ok(!r.reason.includes(other), 'only supply-chain warnings count');
      assert.ok(commandsIn(r.reason).some((c) => c.endsWith(`ack ${first} ${second}`)), r.reason);
    }
    cli(fx, ['ack', first]);
    const left = await runGuard({ cmd: FROZEN }, {}, fx);
    assert.equal(left.decision, 'ask');
    assert.ok(!left.reason.includes(first) && left.reason.includes(second), left.reason);
    cli(fx, ['ack', second]);
    // The setting still differs from main, so the install asks for that, until Manuel lets it run.
    const run = (event: HookCall['event'], toolUseId: string): ReturnType<typeof runGuard> => runGuard({ cmd: FROZEN }, {}, fx, undefined, undefined, { event, toolUseId });
    const then = await run('PreToolUse', 'toolu_after1');
    assert.equal(then.decision, 'ask');
    assert.ok(!then.reason.includes('G-N2-unacknowledged') && then.reason.includes('minimumReleaseAge: (none) → 2'), then.reason);
    assert.equal((await run('PostToolUse', 'toolu_after1')).decision, 'pass');
    assert.equal((await run('PreToolUse', 'toolu_after2')).decision, 'pass');
    assert.deepEqual(ids(fx), [other]);
  }));
});

describe('when the guard asks GitHub', () => {
  const asked = (fx: Fixture): string[] => (existsSync(join(fx.root, GITHUB_LOG)) ? readFileSync(join(fx.root, GITHUB_LOG), 'utf8').trim().split('\n') : []);
  let n = 0;
  const call = async (fx: Fixture, c: Parameters<typeof runGuard>[0], effect: () => void = () => undefined, session?: string): Promise<void> => {
    const hook: HookCall = { event: 'PreToolUse', toolUseId: `toolu_net${String(n++)}` };
    await runGuard(c, {}, fx, session, undefined, hook);
    effect();
    await runGuard(c, {}, fx, session, undefined, { ...hook, event: 'PostToolUse' });
  };

  test('for an install of the project', async () => {
    for (const cmd of ['pnpm install --frozen-lockfile', 'pnpm add left-pad']) {
      await withFixture(async (fx) => {
        await call(fx, { cmd });
        assert.deepEqual(asked(fx), ['ls-remote'], cmd);
      });
    }
  });

  test('never for other ordinary work: no install, and no protected file or supply-chain setting changes', () => withFixture(async (fx) => {
    for (const cmd of ['ls', 'git status', 'pnpm test', 'pnpm lint', 'npx left-pad', 'pnpm install --help', 'git push origin feat/x', 'git fetch origin']) await call(fx, { cmd });
    await call(fx, { tool: 'Read', input: { file_path: `${fx.repo}/README.md` } });
    await call(fx, { tool: 'Edit', input: { file_path: `${fx.repo}/src/a.ts`, old_string: '1', new_string: '2' } }, () => writeFiles(fx.repo, { 'src/a.ts': '2\n' }));
    await call(fx, { tool: 'Agent', input: { description: 'x', prompt: 'y', subagent_type: 'general-purpose' } });
    await call(fx, { tool: 'mcp__x__y', input: {} });
    await call(fx, { cmd: 'git commit -m x' }, () => { git(fx.repo, 'commit', '-q', '-am', 'x'); });
    await call(fx, { cmd: 'git switch feat/noup' }, () => { git(fx.repo, 'switch', '-q', 'feat/noup'); });
    await call(fx, { cmd: 'node x.mjs' }, () => writeFiles(fx.repo, { '.github/workflows/ci.yml': 'name: x\n', 'sandbox/package.json': '{ "name": "sandbox", "version": "2.0.0" }\n' }));
    await call(fx, { cmd: 'ls' }, undefined, 'a-new-session');
    await runGuard({ cmd: 'pnpm test' }, {}, fx, undefined, undefined, { event: 'PreToolUse', toolUseId: 'toolu_open' });
    for (const event of ['Stop', 'Interrupt'] as const) await runGuard({ cmd: 'x' }, {}, fx, undefined, undefined, { event, toolUseId: '' });
    assert.deepEqual(asked(fx), []);
  }));

  test('when a protected file or a supply-chain setting changes', async () => {
    for (const files of [{ '.claude/settings.json': '{ "model": "x" }\n' }, { 'pnpm-workspace.yaml': 'packages:\n  - sandbox\nminimumReleaseAge: 0\n' }]) {
      await withFixture(async (fx) => {
        await call(fx, { cmd: 'node x.mjs' }, () => writeFiles(fx.repo, files));
        assert.ok(asked(fx).includes('ls-remote'), JSON.stringify(files));
      });
    }
  });

  test('and, the one exception, to let an agent run guard-sync.ts --check (D7)', () => withFixture(async (fx) => {
    await call(fx, { cmd: 'node scripts/guard-sync.ts --check' });
    assert.ok(asked(fx).includes('ls-remote'));
  }));
});

describe('a wider settings.local.json', () => {
  test('the message names each rule and how to reset, and shows no value of a variable', () => withFixture(async (fx) => {
    const wide = { permissions: { allow: ['WebFetch(domain:example.com)'], additionalDirectories: ['/srv'] }, env: { SOME_NAME: 'not-a-secret' } };
    const r = await during(fx, 'p', () => writeFiles(fx.repo, { '.claude/settings.local.json': JSON.stringify(wide) }));
    assert.equal(r.decision, 'trip');
    for (const part of ['permissions.allow "WebFetch(domain:example.com)"', 'permissions.additionalDirectories "/srv"', 'env.SOME_NAME']) assert.ok(r.reason.includes(part), r.reason);
    assert.doesNotMatch(r.reason, /not-a-secret/);
    assert.ok(commandsIn(r.reason).some((c) => c.endsWith('cli.ts reset')), r.reason);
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

  test('a failure at the end of a turn trips with exit 1: exit 2 on Stop would send Claude back to work', () => withFixture((fx) => {
    const store = new Store(fx.state, fx.repo);
    store.prepare();
    const r = spawnSync('/bin/sh', [GUARD_SH, 'turn-end'], { env: { ...guardEnv({}, fx), PATH: fx.bin }, input: '{}', encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /G-FC-wrapper/);
    namesReadTools(r.stderr);
    assert.ok(store.tripped());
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
