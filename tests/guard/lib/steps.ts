// Runs a case made of steps: pre calls, simulated effects, post calls and Esc, in the order
// the corpus gives them. Nothing of the commands themselves runs; the effects stand for it.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Store } from '../../../core/hooks/guard/post/store.ts';
import type { Call, Effects, Expect, LoadedCase, Step } from './cases.ts';
import { forgeObject, git, goOffline, pushToGitHub, writeFiles, type Fixture } from './fixture.ts';
import { fill, guardEnv, REPO_ROOT, runGuard, type HookCall, type Result } from './run-guard.ts';

export const CLI = join(REPO_ROOT, 'core', 'hooks', 'guard', 'cli.ts');

function place(rel: string, fx: Fixture): string {
  return rel.startsWith('worktree/') ? join(fx.worktree, rel.slice('worktree/'.length)) : join(fx.repo, rel);
}

export function applyEffects(e: Effects, fx: Fixture, ids: ReadonlyMap<string, HookCall>): void {
  const store = new Store(fx.state, fx.repo);
  const idOf = (name: string): string => {
    const hook = ids.get(name);
    if (hook === undefined) throw new Error(`no call named ${name}`);
    return hook.toolUseId;
  };
  for (const [rel, text] of Object.entries(e.write ?? {})) writeFiles('/', { [place(rel, fx)]: String(fill(text, fx)) });
  for (const [rel, text] of Object.entries(e.append ?? {})) appendFileSync(place(rel, fx), text);
  for (const rel of e.delete ?? []) rmSync(place(rel, fx), { recursive: true });
  for (const rel of e.mkdir ?? []) mkdirSync(place(rel, fx), { recursive: true });
  for (const [rel, to] of Object.entries(e.symlink ?? {})) {
    mkdirSync(dirname(place(rel, fx)), { recursive: true });
    symlinkSync(String(fill(to, fx)), place(rel, fx));
  }
  for (const words of e.git ?? []) {
    const args = words.map((w) => String(fill(w, fx)));
    const inWorktree = args[0] === 'worktree:';
    try {
      git(inWorktree ? fx.worktree : fx.repo, ...(inWorktree ? args.slice(1) : args));
    } catch (err) {
      // A merge that stops on a conflict exits 1, as it does for an agent.
      if (!['merge', 'rebase', 'stash'].includes(args[inWorktree ? 1 : 0] ?? '')) throw err;
    }
  }
  if (e.postStarted !== undefined) store.backdatePost(idOf(e.postStarted.id), e.postStarted.ago * 1000, e.postStarted.otherBoot === true);
  if (e.snapshotAge !== undefined) store.backdateCall(idOf(e.snapshotAge.id), e.snapshotAge.hours * 3_600_000);
  if (e.github !== undefined) pushToGitHub(fx, e.github);
  if (e.offline === true) goOffline(fx);
  for (const [name, content] of Object.entries(e.forge ?? {})) forgeObject(fx.repo, name, content);
  for (const name of e.ownerGone ?? []) {
    const file = join(store.dir, 'calls', `${idOf(name)}.json`);
    // A process id that Linux never gives.
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as object), owner: `${String(2 ** 22 + 1)} 1` }));
  }
  if (e.tripwire === true) store.trip({ reason: '[guard G-PC-protected / PC] set by the test.', session: 'test', toolUseId: 'test' });
  if (e.cli !== undefined) execFileSync(process.execPath, [CLI, ...e.cli], { cwd: fx.repo, env: guardEnv({}, fx), stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Whether a step before the last answered what it should: by default, anything that stops nothing. */
function stepOk(want: Expect | undefined, r: Result): boolean {
  if (r.decision === 'invalid') return false;
  if (want === undefined) return r.decision === 'pass' || r.decision === 'warn' || r.decision === 'ask';
  if (want === 'block') return r.decision === 'ask' || r.decision === 'deny';
  return r.decision === want;
}

export async function runSteps(c: LoadedCase, steps: readonly Step[], fx: Fixture, guardSh: string): Promise<Result[]> {
  const setup = c.setup ?? {};
  const ids = new Map<string, HookCall>();
  const calls = new Map<string, Call>();
  const results: Result[] = [];
  for (const [k, s] of steps.entries()) {
    if (s.do !== undefined) {
      applyEffects(s.do, fx, ids);
      continue;
    }
    const at = {
      ...setup,
      ...(s.stdinRaw === undefined ? {} : { stdinRaw: s.stdinRaw }),
      ...(s.path === undefined ? {} : { path: s.path }),
      ...(s.mode === undefined ? {} : { mode: s.mode }),
    };
    const who = {
      ...(s.session === undefined ? {} : { session: s.session }),
      ...(s.agent === undefined ? {} : { agent: s.agent }),
      ...(s.prompt === undefined ? {} : { prompt: s.prompt }),
    };
    let hook: HookCall;
    let call: Call = {};
    if (s.pre !== undefined) {
      const id = s.id ?? 'a';
      hook = { event: 'PreToolUse', toolUseId: `toolu_test_${id}_${Math.random().toString(36).slice(2)}`, ...who };
      call = s.pre;
      ids.set(id, hook);
      calls.set(id, call);
    } else if (s.post !== undefined) {
      const pre = ids.get(s.post);
      if (pre === undefined) throw new Error(`${c.id}: no call named ${s.post}`);
      call = calls.get(s.post) ?? {};
      hook = { ...pre, event: s.failed === true ? 'PostToolUseFailure' : 'PostToolUse', response: s.response };
    } else hook = { event: s.stop !== true ? 'Interrupt' : s.agent === undefined ? 'Stop' : 'SubagentStop', toolUseId: '', refused: s.interrupt === 'refused', ...who };
    const r = await runGuard(call, at, fx, setup.session, guardSh, hook);
    if (k < steps.length - 1 && !stepOk(s.expect, r)) {
      results.push({ ...r, decision: 'invalid', reason: `step ${String(k + 1)} answered ${r.decision}, not ${s.expect ?? 'something that stops nothing'}: ${r.reason}` });
      return results;
    }
    results.push(r);
  }
  return results;
}
