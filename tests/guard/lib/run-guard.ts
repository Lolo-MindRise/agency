// Runs the real guard entry point (sh core/hooks/guard.sh pre) for one case.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_PRS, type Fixture } from './fixture.ts';
import type { Call, CaseSetup } from './cases.ts';

export const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');
export const GUARD_SH = join(REPO_ROOT, 'core', 'hooks', 'guard.sh');
const FAKE_BIN = join(import.meta.dirname, '..', 'fixtures', 'bin');
const SESSION = 'test-session-0001';

export interface Result {
  decision: 'pass' | 'ask' | 'deny' | 'invalid';
  reason: string;
  status: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

function fill(value: unknown, fx: Fixture): unknown {
  if (typeof value === 'string') {
    return value.replaceAll('{repo}', fx.repo).replaceAll('{worktree}', fx.worktree).replaceAll('{home}', fx.home);
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, fx));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, fx)]));
  }
  return value;
}

function cwdFor(setup: CaseSetup, fx: Fixture): string {
  const cwd = setup.cwd ?? 'repo';
  if (cwd === 'repo') return fx.repo;
  if (cwd === 'worktree') return fx.worktree;
  if (cwd.startsWith('repo/')) return join(fx.repo, cwd.slice(5));
  if (cwd.startsWith('worktree/')) return join(fx.worktree, cwd.slice(9));
  throw new Error(`unknown cwd ${cwd}`);
}

/** git programs that fail the ways a real one can: always, by never answering, or on some calls. */
const GIT_STUBS: Readonly<Record<string, string>> = {
  'git-fails': '#!/bin/sh\necho "fatal: cannot read the index" >&2\nexit 128\n',
  'git-hangs': '#!/bin/sh\nexec sleep 30\n',
  // rev-parse answers (the real git comes later on PATH); everything else fails.
  'git-half-fails': '#!/bin/sh\nif [ "$1" = rev-parse ]; then PATH=${PATH#*:}; exec git "$@"; fi\necho "fatal: cannot lock ref" >&2\nexit 128\n',
};

/** The guard's environment. HOME is the fixture's, so no decision depends on this machine. */
export function guardEnv(setup: CaseSetup, fx: Fixture): NodeJS.ProcessEnv {
  let path = `${FAKE_BIN}:${process.env.PATH ?? ''}`;
  const gitStub = setup.path === undefined ? undefined : GIT_STUBS[setup.path];
  if (gitStub !== undefined) {
    writeFileSync(join(fx.bin, 'git'), gitStub, { mode: 0o755 });
    path = `${fx.bin}:${path}`;
  } else if (setup.path === 'stub-node-fails') {
    writeFileSync(join(fx.bin, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    path = `${fx.bin}:${path}`;
  } else if (setup.path === 'empty') {
    path = fx.bin;
  }
  return {
    HOME: fx.home,
    PATH: path,
    LANG: 'C.UTF-8',
    CLAUDE_PROJECT_DIR: fx.repo,
    XDG_STATE_HOME: fx.state,
    FAKE_GH_PRS: JSON.stringify({ ...DEFAULT_PRS, ...(setup.prs ?? {}) }),
  };
}

function exec(stdin: string, cwd: string, env: NodeJS.ProcessEnv, guardSh: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', [guardSh, 'pre'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', reject);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
    child.stdin.on('error', () => undefined); // the guard may exit before reading stdin
    child.stdin.end(stdin);
  });
}

/**
 * Sends one hook call to the guard and classifies its answer. guardSh is only changed
 * by the mutation check, to run a copy of the guard with one rule switched off.
 */
export async function runGuard(
  call: Call,
  setup: CaseSetup,
  fx: Fixture,
  session: string = SESSION,
  guardSh: string = GUARD_SH,
): Promise<Result> {
  const toolName = call.tool ?? 'Bash';
  const toolInput = call.tool !== undefined ? fill(call.input, fx) : { command: fill(call.cmd, fx) };
  const cwd = cwdFor(setup, fx);
  const payload = {
    session_id: session,
    transcript_path: join(fx.root, 'transcript.jsonl'),
    cwd,
    permission_mode: 'default',
    hook_event_name: setup.event ?? 'PreToolUse',
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: `toolu_test_${Math.random().toString(36).slice(2)}`,
  };
  const stdin = setup.stdinRaw ?? JSON.stringify(payload);
  const start = performance.now();
  const r = await exec(stdin, cwd, guardEnv(setup, fx), guardSh);
  const ms = performance.now() - start;
  const base = { status: r.status, stdout: r.stdout, stderr: r.stderr, ms };
  if (r.status === 2) return { ...base, decision: 'deny', reason: base.stderr };
  if (r.status !== 0) return { ...base, decision: 'invalid', reason: `exit ${String(r.status)} ${base.stderr}` };
  if (base.stdout.trim() === '') return { ...base, decision: 'pass', reason: '' };
  try {
    const out = JSON.parse(base.stdout) as {
      hookSpecificOutput?: { hookEventName?: string; permissionDecision?: string; permissionDecisionReason?: string };
    };
    const h = out.hookSpecificOutput;
    if (h?.hookEventName === 'PreToolUse' && (h.permissionDecision === 'ask' || h.permissionDecision === 'deny')) {
      return { ...base, decision: h.permissionDecision, reason: h.permissionDecisionReason ?? '' };
    }
  } catch {
    // fall through: unparseable output is invalid
  }
  return { ...base, decision: 'invalid', reason: `unexpected stdout: ${base.stdout.slice(0, 200)}` };
}
