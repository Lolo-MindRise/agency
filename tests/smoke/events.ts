// Prints the hook events that a smoke test session logged (tests/smoke/log-hooks.json), one per
// line, and the calls that started and never reported an end. Pass a number to see only the last ones.
import { readFileSync } from 'node:fs';

type Event = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

const events: Event[] = [];
for (const line of readFileSync(process.env.SMOKE_EVENTS ?? '/tmp/agency-smoke/events.jsonl', 'utf8').split('\n')) {
  if (line.trim() !== '') events.push(JSON.parse(line) as Event);
}

function what(e: Event): string {
  const input = (e.tool_input ?? {}) as Event;
  return (text(input.command) || text(input.file_path) || text(input.description) || text(input.task_id)).replaceAll('\n', ' ').slice(0, 60);
}

const last = Number(process.argv[2] ?? events.length);
events.forEach((e, i) => {
  if (i < events.length - last) return;
  const why = ['source', 'reason', 'is_interrupt'].filter((k) => e[k] !== undefined).map((k) => `${k}=${String(e[k])}`).join(' ');
  const agent = e.agent_id === undefined ? '' : `agent ${text(e.agent_id).slice(-6)}`;
  console.log([String(i + 1).padStart(3), text(e.hook_event_name).padEnd(18), text(e.tool_use_id).slice(-6).padEnd(6), text(e.tool_name).padEnd(10), agent, why, what(e)].filter((s) => s !== '').join('  '));
});

const ended = new Set(events.filter((e) => /^PostToolUse/.test(text(e.hook_event_name))).map((e) => e.tool_use_id));
const open = events.filter((e) => e.hook_event_name === 'PreToolUse' && !ended.has(e.tool_use_id));
console.log(`\nStarted without an end event: ${open.length === 0 ? 'none' : ''}`);
for (const e of open) console.log(`  ${text(e.tool_use_id).slice(-6)}  ${text(e.tool_name)}  ${what(e)}`);
