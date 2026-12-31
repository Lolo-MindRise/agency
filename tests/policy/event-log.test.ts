// ops/metrics/event-log.json, the hooks that Manuel adds with --settings to count prompts and see
// which model answered (ADR-0004). They run outside the sandbox and next to the guard, so they may
// write a few names and nothing else, and may never answer, block or say anything.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { BASELINE, isRecord, noProblems, readJson, rejects, same, type HookEntry, type Json } from './lib/common.ts';

const file = readJson('ops/metrics/event-log.json');
const hooksOf = (f: Json): Record<string, HookEntry[]> => (isRecord(f.hooks) ? (f.hooks as Record<string, HookEntry[]>) : {});
const command = hooksOf(file).Stop?.[0]?.hooks[0]?.command ?? '';

/** Only hooks, only the events of the baseline, and the same command in each. */
function problems(f: Json): string[] {
  const out = Object.keys(f).filter((k) => k !== 'hooks').map((k) => `${k} is not a hook`);
  const hooks = hooksOf(f);
  for (const event of new Set([...Object.keys(BASELINE.eventLog), ...Object.keys(hooks)])) {
    const matcher = BASELINE.eventLog[event];
    const want = matcher === undefined ? undefined : [{ ...(matcher === null ? {} : { matcher }), hooks: [{ type: 'command', timeout: 5, command }] }];
    if (!same(hooks[event], want)) out.push(`hooks.${event} is not the baseline's entry`);
  }
  return out;
}

/** Runs the command as Claude Code does, with a home folder of its own. */
function run(input: string, prepare?: (home: string) => void): { status: number | null; said: string; lines: Json[] } {
  const home = mkdtempSync(join(tmpdir(), 'policy-events-'));
  try {
    prepare?.(home);
    const r = spawnSync('sh', ['-c', command], { input, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: home } });
    const log = join(home, '.local', 'state', 'agency-metrics', 'events.jsonl');
    const lines = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as Json) : [];
    return { status: r.status, said: r.stdout + r.stderr, lines };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe('ops/metrics/event-log.json', () => {
  test('event log: only the known events, and no hook that can answer a prompt', () => {
    noProblems(problems(file));
    rejects(problems, file, {
      'PermissionRequest': (f) => void (hooksOf(f).PermissionRequest = structuredClone(hooksOf(f).Stop ?? [])),
      'every tool call': (f) => void delete hooksOf(f).PreToolUse?.[0]?.matcher,
      'another command': (f) => void Object.assign(hooksOf(f).Stop?.[0]?.hooks[0] ?? {}, { command: 'true' }),
      'a missing event': (f) => void delete hooksOf(f).Notification,
      'a setting': (f) => void (f.disableAllHooks = true),
    });
  });

  test('event log: writes names only, never a text, a path or a command', () => {
    const secret = 'MUST-NOT-BE-LOGGED';
    const { status, said, lines } = run(JSON.stringify({
      hook_event_name: 'Notification', notification_type: 'permission_prompt', agent_type: 'reviewer', tool_name: 'Bash', model: 'claude-x',
      message: secret, title: secret, prompt: secret, cwd: `/${secret}`, transcript_path: `/${secret}`, session_id: secret,
      last_assistant_message: secret, tool_input: { command: secret, questions: [secret] }, tool_response: { stdout: secret },
    }));
    assert.equal(status, 0);
    assert.equal(said, '');
    assert.equal(lines.length, 1);
    const { time, ...rest } = lines[0] ?? {};
    assert.match(String(time), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.deepEqual(rest, { event: 'Notification:permission_prompt', agent: 'reviewer', tool: 'Bash', model: 'claude-x' });
  });

  test('event log: the main session, and the model after a switch', () => {
    const { lines } = run(JSON.stringify({ hook_event_name: 'PostModelSwitch', from_model: 'claude-x', to_model: 'claude-y' }));
    assert.deepEqual({ ...lines[0], time: 0 }, { time: 0, event: 'PostModelSwitch', agent: 'main', tool: null, model: 'claude-y' });
  });

  test('event log: a failure is silent and never blocks', () => {
    // Exit code 2 would stop a prompt or keep an agent running, and jq has an exit code 2 of its own.
    for (const [name, r] of Object.entries({
      'input that is not JSON': run('{'),
      'no input': run(''),
      'a folder that cannot be made': run('{}', (home) => writeFileSync(join(home, '.local'), '')),
    })) assert.deepEqual(r, { status: 0, said: '', lines: [] }, name);
  });
});
