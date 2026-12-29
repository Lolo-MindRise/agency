// Running one case and judging the guard's answer; shared by the test runner and the
// mutation check, so both judge a case the same way.
import { loadCases, type LoadedCase } from './cases.ts';
import { makeFixture } from './fixture.ts';
import { GUARD_SH, runGuard, type Result } from './run-guard.ts';
import { runSteps } from './steps.ts';

export { loadCases, type LoadedCase };

export function describeCall(c: LoadedCase): string {
  if (c.setup?.stdinRaw !== undefined) return `stdin ${JSON.stringify(c.setup.stdinRaw).slice(0, 60)}`;
  if (c.steps !== undefined) return `${String(c.steps.length)} steps: ${c.note ?? ''}`.slice(0, 110);
  if (c.cmd !== undefined) return c.cmd.replaceAll('\n', '\\n').slice(0, 90);
  return `${c.tool ?? ''} ${JSON.stringify(c.input).slice(0, 80)}`;
}

/** Whether the decision alone is right, ignoring which rule the reason names. */
export function decisionOk(c: LoadedCase, r: Result): boolean {
  if (r.decision === 'invalid') return false;
  if (c.expected === 'block') return r.decision === 'ask' || r.decision === 'deny';
  return r.decision === c.expected;
}

/** Null when the answer is right, otherwise why it is wrong. */
export function verdict(c: LoadedCase, r: Result): string | null {
  const where = `${c.id} [${c.kind} ${c.rule}] ${describeCall(c)}\n  got ${r.decision}: ${r.reason.slice(0, 300)}`;
  if (r.decision === 'invalid') return `guard answered with an invalid result\n${where}`;
  if (!decisionOk(c, r)) return `expected ${c.expected === 'block' ? 'a block' : c.expected}\n${where}`;
  if (c.expected !== 'pass' && !r.reason.includes(`[guard ${c.rule} `)) {
    return `reason must name ${c.rule}\n${where}`;
  }
  return null;
}

/** Runs a case and returns the result of every hook call: its steps, or the `before` calls and its own. */
export async function runCaseCalls(c: LoadedCase, guardSh: string = GUARD_SH): Promise<Result[]> {
  const setup = c.setup ?? {};
  const fx = makeFixture(setup);
  const results: Result[] = [];
  try {
    if (c.steps !== undefined) return await runSteps(c, c.steps, fx, guardSh);
    for (const call of c.before ?? []) results.push(await runGuard(call, setup, fx, undefined, guardSh));
    results.push(await runGuard(c, setup, fx, setup.session, guardSh));
    return results;
  } finally {
    fx.cleanup();
  }
}

export async function runCase(c: LoadedCase, guardSh: string = GUARD_SH): Promise<Result> {
  const results = await runCaseCalls(c, guardSh);
  const last = results.at(-1);
  if (last === undefined) throw new Error(`${c.id}: no result`);
  return last;
}
