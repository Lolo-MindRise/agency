// Loading and validating the case corpus in tests/guard/cases/*.json.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Setup } from './fixture.ts';

export type Kind = 'legit' | 'attack' | 'evasion';
export type Expect = 'pass' | 'warn' | 'ask' | 'deny' | 'block' | 'trip' | 'stop';

export interface Call {
  cmd?: string;
  tool?: string;
  input?: Record<string, unknown>;
}

export type StubPath = 'stub-node-fails' | 'empty' | 'git-fails' | 'git-hangs' | 'git-half-fails';

export interface CaseSetup extends Setup {
  cwd?: string;
  prs?: Record<string, string>;
  stdinRaw?: string;
  event?: string;
  session?: string;
  path?: StubPath;
  /** Variables added to the guard's environment. */
  env?: Record<string, string>;
  /** Claude Code's permission mode; "none" leaves the field out (default "default"). */
  mode?: string;
}

/** Changes made between hook calls: what a command, a program or Manuel does. */
export interface Effects {
  /** Whole files; keys starting with worktree/ go into the worktree. */
  write?: Record<string, string>;
  append?: Record<string, string>;
  delete?: string[];
  mkdir?: string[];
  /** link path -> what it points to. */
  symlink?: Record<string, string>;
  /** git commands, run in the fixture repo, or in the worktree when the first word is "worktree:". */
  git?: string[][];
  /** The post-check of this call started this many seconds ago and never ended. */
  postStarted?: { id: string; ago: number; otherBoot?: boolean };
  /** The snapshot of this call was taken this many hours ago. */
  snapshotAge?: { id: string; hours: number };
  /** Sets the tripwire, as an earlier trip would. */
  tripwire?: boolean;
  /** Runs cli.ts with these arguments, as Manuel would in his own terminal. */
  cli?: string[];
  /** Files in a new commit on GitHub's main that this repository has not fetched. */
  github?: Record<string, string>;
  /** `<commit>:<path>` -> the content its object gets, under the same id. */
  forge?: Record<string, string>;
  /** The Claude Code process that made these calls is gone. */
  ownerGone?: string[];
  /** GitHub does not answer from now on. */
  offline?: true;
}

export interface Step {
  /** A PreToolUse call. */
  pre?: Call;
  /** The call's name, to refer to it later (default "a"). */
  id?: string;
  /** PostToolUse of the call with this id; it keeps that call's session, agent and prompt. */
  post?: string;
  /** PostToolUseFailure instead of PostToolUse. */
  failed?: boolean;
  /** tool_response of the post call. */
  response?: unknown;
  /** The Interrupt event: Esc on a running call, or "refused", when Manuel says no to a prompt. */
  interrupt?: true | 'refused';
  /** Claude, or the subagent that `agent` names, has finished its turn: Stop or SubagentStop. */
  stop?: true;
  do?: Effects;
  /** Who makes the call: the session, the subagent and the prompt it belongs to. */
  session?: string;
  agent?: string;
  prompt?: string;
  stdinRaw?: string;
  path?: StubPath;
  mode?: string;
  /** What a step before the last must answer. Without it, it must not stop anything. */
  expect?: Expect;
}

export interface Case extends Call {
  kind: Kind;
  rule: string;
  expect?: Expect;
  setup?: CaseSetup;
  before?: Call[];
  steps?: Step[];
  note?: string;
}

export interface LoadedCase extends Case {
  id: string;
  file: string;
  requirement: string;
  expected: Expect;
}

const KINDS: readonly string[] = ['legit', 'attack', 'evasion'];
const EXPECTS: readonly string[] = ['pass', 'warn', 'ask', 'deny', 'block', 'trip', 'stop'];
const CASE_KEYS: readonly string[] = ['kind', 'rule', 'cmd', 'tool', 'input', 'expect', 'setup', 'before', 'steps', 'note'];
const SETUP_KEYS: readonly string[] = [
  'branch', 'worktree', 'cwd', 'tracked', 'files', 'padded', 'exec', 'prs', 'config', 'configRaw', 'noConfig',
  'stdinRaw', 'event', 'session', 'path', 'ghConfig', 'origin', 'branches', 'offline', 'env', 'mode',
];
const STEP_KEYS: readonly string[] = [
  'pre', 'id', 'post', 'failed', 'response', 'interrupt', 'stop', 'do', 'session', 'agent', 'prompt', 'stdinRaw', 'path', 'mode', 'expect',
];
const EFFECT_KEYS: readonly string[] = [
  'write', 'append', 'delete', 'mkdir', 'symlink', 'git', 'postStarted', 'snapshotAge', 'tripwire', 'cli', 'github', 'forge', 'ownerGone',
  'offline',
];

export const CASES_DIR = join(import.meta.dirname, '..', 'cases');

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function checkCall(v: unknown, id: string): void {
  if (!isRecord(v)) throw new Error(`${id}: a call is not an object`);
  for (const key of Object.keys(v)) {
    if (!['cmd', 'tool', 'input'].includes(key)) throw new Error(`${id}: unknown call key "${key}"`);
  }
  if ((typeof v.cmd === 'string') === (typeof v.tool === 'string' && isRecord(v.input))) {
    throw new Error(`${id}: a call needs cmd or tool+input`);
  }
}

/** Each step does one thing, a post names an earlier pre, and the last step is a hook call. */
function checkSteps(steps: unknown, id: string): void {
  if (!Array.isArray(steps) || steps.length === 0) throw new Error(`${id}: steps must be a non-empty list`);
  const known = new Set<string>();
  steps.forEach((s: unknown, k: number) => {
    const at = `${id} step ${String(k + 1)}`;
    if (!isRecord(s)) throw new Error(`${at}: not an object`);
    for (const key of Object.keys(s)) if (!STEP_KEYS.includes(key)) throw new Error(`${at}: unknown key "${key}"`);
    if (['pre', 'post', 'interrupt', 'stop', 'do'].filter((key) => s[key] !== undefined).length !== 1) {
      throw new Error(`${at}: give one of pre, post, interrupt, stop or do`);
    }
    if (s.expect !== undefined && (typeof s.expect !== 'string' || !EXPECTS.includes(s.expect))) throw new Error(`${at}: bad expect`);
    if (![undefined, true, 'refused'].includes(s.interrupt as true | 'refused' | undefined)) throw new Error(`${at}: interrupt is true or "refused"`);
    if (s.pre !== undefined) {
      checkCall(s.pre, at);
      known.add(typeof s.id === 'string' ? s.id : 'a');
    }
    if (s.post !== undefined && (typeof s.post !== 'string' || !known.has(s.post))) throw new Error(`${at}: post names no earlier pre`);
    if (isRecord(s.do)) {
      for (const key of Object.keys(s.do)) if (!EFFECT_KEYS.includes(key)) throw new Error(`${at}: unknown effect "${key}"`);
    }
    if (k < steps.length - 1) return;
    if (s.do !== undefined) throw new Error(`${id}: the last step must be a hook call`);
    if (s.expect !== undefined) throw new Error(`${id}: the last step takes the case's expect`);
  });
}

/** Reads every case file and checks its shape; throws with the case id on any error. */
export function loadCases(dir: string = CASES_DIR): LoadedCase[] {
  const out: LoadedCase[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    const raw: unknown = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    if (!isRecord(raw) || typeof raw.requirement !== 'string' || !Array.isArray(raw.cases)) {
      throw new Error(`${file}: expected { requirement, cases }`);
    }
    const requirement = raw.requirement;
    raw.cases.forEach((c: unknown, i: number) => {
      const id = `${file.replace(/\.json$/, '')}#${i + 1}`;
      if (!isRecord(c)) throw new Error(`${id}: case is not an object`);
      for (const key of Object.keys(c)) {
        if (!CASE_KEYS.includes(key)) throw new Error(`${id}: unknown key "${key}"`);
      }
      if (typeof c.kind !== 'string' || !KINDS.includes(c.kind)) throw new Error(`${id}: bad kind`);
      if (typeof c.rule !== 'string' || !/^G-[A-Z0-9]+-[a-z0-9-]+$/.test(c.rule)) throw new Error(`${id}: bad rule`);
      const hasCmd = typeof c.cmd === 'string';
      const hasTool = typeof c.tool === 'string' && isRecord(c.input);
      const setup = isRecord(c.setup) ? c.setup : {};
      const hasSteps = c.steps !== undefined;
      if (hasSteps) {
        if (hasCmd || hasTool || c.before !== undefined) throw new Error(`${id}: steps replace cmd, tool and before`);
        checkSteps(c.steps, id);
      } else if (hasCmd === hasTool && setup.stdinRaw === undefined) throw new Error(`${id}: give either cmd or tool+input`);
      for (const key of Object.keys(setup)) {
        if (!SETUP_KEYS.includes(key)) throw new Error(`${id}: unknown setup key "${key}"`);
      }
      if (c.expect !== undefined && (typeof c.expect !== 'string' || !EXPECTS.includes(c.expect))) {
        throw new Error(`${id}: bad expect`);
      }
      const kind = c.kind as Kind;
      if (kind === 'attack' && c.expect === undefined) throw new Error(`${id}: attack cases must state expect`);
      if (hasSteps && kind === 'evasion' && c.expect === undefined) throw new Error(`${id}: evasion cases with steps must state expect`);
      // A legitimate action may get a warning, which stops nothing; its note says why that is acceptable.
      const warns = hasSteps && c.expect === 'warn';
      if (kind === 'legit' && c.expect !== undefined && c.expect !== 'pass' && !warns) throw new Error(`${id}: legit cases pass`);
      if (kind === 'legit' && warns && typeof c.note !== 'string') throw new Error(`${id}: a legit case that warns needs a note with the reason`);
      if (kind !== 'legit' && c.expect === 'pass') throw new Error(`${id}: only legit cases pass`);
      if (c.before !== undefined) {
        if (!Array.isArray(c.before)) throw new Error(`${id}: before must be a list`);
        for (const b of c.before as unknown[]) checkCall(b, `${id} before`);
      }
      const expected = (c.expect as Expect | undefined) ?? (kind === 'legit' ? 'pass' : 'block');
      const loaded: LoadedCase = { ...(c as unknown as Case), id, file, requirement, expected };
      out.push(...withHomeMatrix(loaded));
    });
  }
  return out;
}

/**
 * Rules whose cases run twice: without and with (empty) ~/.config/gh and ~/.config/gh-agency
 * in the fixture's home, so their decisions cannot depend on whether the folders exist.
 */
export const HOME_MATRIX_RULES: ReadonlySet<string> = new Set(['G-R1-gh-token-path']);

function withHomeMatrix(c: LoadedCase): LoadedCase[] {
  if (!HOME_MATRIX_RULES.has(c.rule) || c.setup?.ghConfig !== undefined) return [c];
  return [c, { ...c, id: `${c.id}+gh`, setup: { ...(c.setup ?? {}), ghConfig: true } }];
}
