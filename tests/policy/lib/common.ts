// Shared by the policy tests: the repository, the baseline and altered copies of a file.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const ROOT = join(import.meta.dirname, '..', '..', '..');

export type Json = Record<string, unknown>;

export function isRecord(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function readText(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8');
}

export function readJson(rel: string): Json {
  const v = JSON.parse(readText(rel)) as unknown;
  if (!isRecord(v)) throw new Error(`${rel} is not a JSON object`);
  return v;
}

export interface HookEntry {
  matcher?: string;
  hooks: { type: string; command: string; timeout: number; onFailure?: string }[];
}

export interface Baseline {
  settings: {
    sandbox: Record<string, boolean>;
    network: { allowedDomains: string[] };
    filesystem: { allowWrite: string[]; denyWrite: string[]; denyRead: string[] };
    permissions: { defaultMode: string; disableBypassPermissionsMode: string; allow: string[]; additionalDirectories: string[]; deny: string[] };
    hooks: Record<string, HookEntry[]>;
    env: Record<string, string>;
    worktree: Json;
    /** Top-level settings.json keys accepted besides the ones that have a check of their own. */
    otherKeys: string[];
  };
  guard: { githubRepo: string; protectedBranches: string[]; guardSync: Json; protectedCommands: Json[]; regenerablePaths: string[] };
  extensions: { mcpFiles: string[]; pluginFiles: string[]; claudeFiles: string[]; declarations: string[] };
  /** Each file under core/agents and core/skills, with what its first lines set. */
  roles: Record<string, Json>;
  /** Each event of ops/metrics/event-log.json, with its matcher. */
  eventLog: Record<string, string | null>;
  codeowners: string[];
}

export const BASELINE = readJson('tests/policy/baseline.json') as unknown as Baseline;

/** The items of a list that are not in another one. */
export function without(list: readonly string[], other: readonly string[]): string[] {
  return list.filter((x) => !other.includes(x));
}

export function stringList(v: unknown): string[] | null {
  return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null;
}

export function same(a: unknown, b: unknown): boolean {
  try {
    assert.deepStrictEqual(a, b);
    return true;
  } catch {
    return false;
  }
}

/** Fails with one line for each problem. */
export function noProblems(problems: readonly string[]): void {
  assert.deepEqual(problems, [], `\n  ${problems.join('\n  ')}`);
}

/**
 * Shows that a check works: it accepts the good input and rejects each altered copy of it.
 * A check that can never fail does not get past this.
 */
export function rejects<T>(check: (input: T) => string[], good: T, altered: Readonly<Record<string, (copy: T) => T | void>>): void {
  noProblems(check(good));
  for (const [name, alter] of Object.entries(altered)) {
    const copy = structuredClone(good);
    const result = alter(copy);
    assert.notDeepEqual(check(result === undefined ? copy : result), [], `the check accepts: ${name}`);
  }
}
