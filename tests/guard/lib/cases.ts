// Loading and validating the case corpus in tests/guard/cases/*.json.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Setup } from './fixture.ts';

export type Kind = 'legit' | 'attack' | 'evasion';
export type Expect = 'pass' | 'ask' | 'deny' | 'block';

export interface Call {
  cmd?: string;
  tool?: string;
  input?: Record<string, unknown>;
  /** Files written after this call: a `before` call can then see a path as new. */
  createAfter?: Record<string, string>;
}

export interface CaseSetup extends Setup {
  cwd?: string;
  prs?: Record<string, string>;
  stdinRaw?: string;
  event?: string;
  session?: string;
  path?: 'stub-node-fails' | 'empty' | 'git-fails' | 'git-hangs' | 'git-half-fails';
}

export interface Case extends Call {
  kind: Kind;
  rule: string;
  expect?: Expect;
  setup?: CaseSetup;
  before?: Call[];
  note?: string;
}

export interface LoadedCase extends Case {
  id: string;
  file: string;
  requirement: string;
  expected: Expect;
}

const KINDS: readonly string[] = ['legit', 'attack', 'evasion'];
const EXPECTS: readonly string[] = ['pass', 'ask', 'deny', 'block'];
const CASE_KEYS: readonly string[] = ['kind', 'rule', 'cmd', 'tool', 'input', 'expect', 'setup', 'before', 'note'];
const SETUP_KEYS: readonly string[] = [
  'branch', 'worktree', 'cwd', 'tracked', 'files', 'padded', 'exec', 'prs', 'config', 'configRaw', 'noConfig',
  'stdinRaw', 'event', 'session', 'path', 'ghConfig',
];

export const CASES_DIR = join(import.meta.dirname, '..', 'cases');

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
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
      if (hasCmd === hasTool && setup.stdinRaw === undefined) throw new Error(`${id}: give either cmd or tool+input`);
      for (const key of Object.keys(setup)) {
        if (!SETUP_KEYS.includes(key)) throw new Error(`${id}: unknown setup key "${key}"`);
      }
      if (c.expect !== undefined && (typeof c.expect !== 'string' || !EXPECTS.includes(c.expect))) {
        throw new Error(`${id}: bad expect`);
      }
      const kind = c.kind as Kind;
      if (kind === 'attack' && c.expect === undefined) throw new Error(`${id}: attack cases must state expect`);
      if (kind === 'legit' && c.expect !== undefined && c.expect !== 'pass') throw new Error(`${id}: legit cases pass`);
      if (kind !== 'legit' && c.expect === 'pass') throw new Error(`${id}: only legit cases pass`);
      if (c.before !== undefined) {
        if (!Array.isArray(c.before)) throw new Error(`${id}: before must be a list`);
        for (const b of c.before as unknown[]) {
          if (!isRecord(b)) throw new Error(`${id}: before item is not an object`);
          for (const key of Object.keys(b)) {
            if (!['cmd', 'tool', 'input', 'createAfter'].includes(key)) throw new Error(`${id}: unknown before key "${key}"`);
          }
          if ((typeof b.cmd === 'string') === (typeof b.tool === 'string' && isRecord(b.input))) {
            throw new Error(`${id}: before item needs cmd or tool+input`);
          }
        }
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
