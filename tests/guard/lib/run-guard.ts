// Runs the real guard entry point (sh core/hooks/guard.sh pre|post) for one case.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../../../core/hooks/guard/post/store.ts';
import { DEFAULT_PRS, type Fixture } from './fixture.ts';
import type { Call, CaseSetup } from './cases.ts';

export const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');
export const GUARD_SH = join(REPO_ROOT, 'core', 'hooks', 'guard.sh');
const FAKE_BIN = join(import.meta.dirname, '..', 'fixtures', 'bin');
const SESSION = 'test-session-0001';

export interface Result {
  /**
   * warn: a message and nothing stops. trip: this call set the tripwire and answered
   * accordingly. stop: a post hook ended the turn because the tripwire was already set.
   */
  decision: 'pass' | 'warn' | 'ask' | 'deny' | 'trip' | 'stop' | 'invalid';
  reason: string;
  status: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

export function fill(value: unknown, fx: Fixture): unknown {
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
  // fx.bin has the git that takes the fixture's remote for GitHub.
  let path = `${fx.bin}:${FAKE_BIN}:${process.env.PATH ?? ''}`;
  const gitStub = setup.path === undefined ? undefined : GIT_STUBS[setup.path];
  if (gitStub !== undefined) writeFileSync(join(fx.bin, 'git'), gitStub, { mode: 0o755 });
  else if (setup.path === 'stub-node-fails') writeFileSync(join(fx.bin, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  else if (setup.path === 'empty') path = fx.bin;
  return {
    HOME: fx.home,
    PATH: path,
    LANG: 'C.UTF-8',
    CLAUDE_PROJECT_DIR: fx.repo,
    XDG_STATE_HOME: fx.state,
    FAKE_GH_PRS: JSON.stringify({ ...DEFAULT_PRS, ...(setup.prs ?? {}) }),
    ...(fill(setup.env ?? {}, fx) as Record<string, string>),
  };
}

function exec(mode: Mode, stdin: string, cwd: string, env: NodeJS.ProcessEnv, guardSh: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', [guardSh, mode], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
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

type Mode = 'pre' | 'post' | 'turn-end';
type Event = 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure' | 'Interrupt' | 'Stop' | 'SubagentStop';
/** Events that end a turn: they name no call. */
const ENDS: readonly Event[] = ['Interrupt', 'Stop', 'SubagentStop'];

/** What a hook call carries besides the tool, for the calls of a case with steps. */
export interface HookCall {
  event: Event;
  toolUseId: string;
  session?: string;
  agent?: string;
  prompt?: string;
  response?: unknown;
  /** An Interrupt because Manuel refused a call, not because he stopped a running one. */
  refused?: boolean;
}

interface Answer {
  hookSpecificOutput?: { hookEventName?: string; permissionDecision?: string; permissionDecisionReason?: string; additionalContext?: string };
  decision?: string;
  reason?: string;
  continue?: boolean;
  stopReason?: string;
  systemMessage?: string;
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
  hook: HookCall = { event: 'PreToolUse', toolUseId: `toolu_test_${Math.random().toString(36).slice(2)}` },
): Promise<Result> {
  const toolName = call.tool ?? 'Bash';
  const toolInput = call.tool !== undefined ? fill(call.input, fx) : { command: fill(call.cmd, fx) };
  const cwd = cwdFor(setup, fx);
  const payload = {
    session_id: hook.session ?? session,
    transcript_path: join(fx.root, 'transcript.jsonl'),
    cwd,
    prompt_id: hook.prompt ?? 'prompt-1',
    ...(setup.mode === 'none' ? {} : { permission_mode: setup.mode ?? 'default' }),
    hook_event_name: setup.event ?? hook.event,
    ...(hook.agent === undefined ? {} : { agent_id: hook.agent, agent_type: 'general-purpose' }),
    ...(ENDS.includes(hook.event)
      ? hook.event === 'Interrupt' ? { source: 'user', reason: hook.refused === true ? 'permission_denied' : 'stop', via: 'terminal' } : { stop_hook_active: false }
      : { tool_name: toolName, tool_input: toolInput, tool_use_id: hook.toolUseId }),
    ...(hook.event === 'PostToolUse' ? { tool_response: hook.response ?? { stdout: '', stderr: '', interrupted: false } } : {}),
    ...(hook.event === 'PostToolUseFailure' ? { error: 'Exit code 1', is_interrupt: false } : {}),
  };
  const stdin = setup.stdinRaw ?? JSON.stringify(payload);
  const store = new Store(fx.state, fx.repo);
  const before = store.tripped();
  const start = performance.now();
  const r = await exec(hook.event === 'PreToolUse' ? 'pre' : ENDS.includes(hook.event) ? 'turn-end' : 'post', stdin, cwd, guardEnv(setup, fx), guardSh);
  const ms = performance.now() - start;
  const base = { status: r.status, stdout: r.stdout, stderr: r.stderr, ms };
  return { ...base, ...classify(hook.event, r, !before && store.tripped()) };
}

/** Reads the answer. A trip needs both the tripwire on disk and an answer that stops the call or the turn. */
function classify(event: Event, r: { status: number | null; stdout: string; stderr: string }, tripped: boolean): Pick<Result, 'decision' | 'reason'> {
  // The wrapper could not run the guard. When a turn ends it exits 1, because exit 2 on Stop makes
  // Claude go on. Otherwise it exits 2: that blocks a pre call, and a post one trips.
  if (ENDS.includes(event) && r.status !== 0) return { decision: r.status === 1 && tripped ? 'trip' : 'invalid', reason: `exit ${String(r.status)} ${r.stderr}` };
  if (r.status === 2) return { decision: event === 'PreToolUse' && !tripped ? 'deny' : tripped ? 'trip' : 'invalid', reason: r.stderr };
  if (r.status !== 0) return { decision: 'invalid', reason: `exit ${String(r.status)} ${r.stderr}` };
  let out: Answer = {};
  try {
    if (r.stdout.trim() !== '') out = JSON.parse(r.stdout) as Answer;
  } catch {
    return { decision: 'invalid', reason: `unexpected stdout: ${r.stdout.slice(0, 200)}` };
  }
  const h = out.hookSpecificOutput;
  if (h !== undefined && h.hookEventName !== event) return { decision: 'invalid', reason: `answers ${h.hookEventName ?? 'no event'}` };
  const warning = [out.systemMessage, h?.additionalContext].filter((s) => s !== undefined).join('\n');
  if (event === 'PreToolUse') {
    const d = h?.permissionDecision;
    if (d !== undefined && d !== 'ask' && d !== 'deny') return { decision: 'invalid', reason: `answers ${d}` };
    if (tripped) return { decision: d === 'deny' && out.continue === false ? 'trip' : 'invalid', reason: h?.permissionDecisionReason ?? 'the tripwire is set, but the call goes on' };
    if (d !== undefined) return { decision: d, reason: `${h?.permissionDecisionReason ?? ''}\n${warning}` };
  } else if (tripped) {
    // Esc has already ended the turn, so there is nothing to stop. To block a Stop would make Claude go on.
    const stops = out.decision === 'block' && out.continue === false && out.reason !== undefined && out.reason === out.stopReason;
    const right = ENDS.includes(event) ? out.decision === undefined : stops;
    return { decision: right ? 'trip' : 'invalid', reason: `${out.reason ?? ''}${warning}` };
  } else if (out.continue === false) return { decision: 'stop', reason: out.stopReason ?? '' };
  if (warning !== '') return { decision: 'warn', reason: warning };
  return r.stdout.trim() === '' ? { decision: 'pass', reason: '' } : { decision: 'invalid', reason: `unexpected stdout: ${r.stdout.slice(0, 200)}` };
}
