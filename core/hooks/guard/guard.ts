// The guard: reads one PreToolUse hook call on stdin and answers pass, ask or deny.
// It never answers allow, so the normal permission flow always runs after a pass.
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { loadConfig } from './config.ts';
import { Git } from './git.ts';
import { READ_TOOLS, runRules } from './rules/index.ts';
import { requirementOf } from './rules/registry.ts';
import type { RuleCtx } from './rules/context.ts';
import { SessionState } from './state.ts';
import type { Finding, GuardEnv } from './types.ts';

export const REPEAT_LIMIT = 3;
const MAX_REASON = 3000;

export interface Options {
  /** Rule ids to leave out. Only the mutation test harness passes this. */
  disabled?: ReadonlySet<string>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function badInput(message: string): Finding[] {
  return [{ rule: 'G-FC-input', decision: 'deny', message: `${message}; the guard blocks calls it cannot read.` }];
}

/** Checks the fields the guard relies on; returns an error message or null. */
function validate(p: Record<string, unknown>): string | null {
  if (p.hook_event_name !== 'PreToolUse') return `hook_event_name is ${JSON.stringify(p.hook_event_name)}, not PreToolUse`;
  if (typeof p.session_id !== 'string' || p.session_id === '') return 'session_id is missing';
  if (typeof p.cwd !== 'string' || !isAbsolute(p.cwd)) return 'cwd is missing or not absolute';
  if (typeof p.tool_name !== 'string' || p.tool_name === '') return 'tool_name is missing';
  const input = p.tool_input;
  if (!isRecord(input)) return 'tool_input is not an object';
  const str = (k: string): boolean => typeof input[k] === 'string';
  const optStr = (k: string): boolean => input[k] === undefined || typeof input[k] === 'string';
  switch (p.tool_name) {
    case 'Bash':
      return str('command') ? null : 'Bash input has no command string';
    case 'Write':
      return str('file_path') && str('content') ? null : 'Write input needs file_path and content strings';
    case 'Edit':
      return str('file_path') && str('old_string') && str('new_string') ? null : 'Edit input needs file_path, old_string and new_string strings';
    case 'MultiEdit': {
      const edits = input.edits;
      const ok = str('file_path') && Array.isArray(edits) &&
        edits.every((e) => isRecord(e) && typeof e.old_string === 'string' && typeof e.new_string === 'string');
      return ok ? null : 'MultiEdit input needs file_path and a list of edits';
    }
    case 'NotebookEdit':
      return str('notebook_path') ? null : 'NotebookEdit input needs notebook_path';
    case 'Read':
      return str('file_path') ? null : 'Read input needs file_path';
    case 'Glob':
    case 'Grep':
      return optStr('path') ? null : `${p.tool_name} path must be a string`;
    default:
      return null;
  }
}

export function evaluate(stdin: string, processEnv: NodeJS.ProcessEnv, opts: Options = {}): Finding[] {
  const disabled = opts.disabled ?? new Set<string>();
  const keep = (list: Finding[]): Finding[] => list.filter((f) => !disabled.has(f.rule));
  let payload: unknown;
  try {
    payload = JSON.parse(stdin);
  } catch {
    return keep(badInput('the hook input is not valid JSON'));
  }
  if (!isRecord(payload)) return keep(badInput('the hook input is not a JSON object'));
  const err = validate(payload);
  if (err !== null) return keep(badInput(err));
  const tool = payload.tool_name as string;
  const input = payload.tool_input as Record<string, unknown>;
  const home = processEnv.HOME ?? '';
  const projectDir = processEnv.CLAUDE_PROJECT_DIR ?? '';
  if (!isAbsolute(home) || !isAbsolute(projectDir)) {
    return keep([{ rule: 'G-FC-config', decision: 'deny', message: 'HOME or CLAUDE_PROJECT_DIR is not set; the guard cannot find its config.' }]);
  }
  const loaded = loadConfig(projectDir);
  if (!loaded.ok) {
    return keep([{ rule: 'G-FC-config', decision: 'deny', message: `${loaded.error}; the guard blocks every call until guard.json is fixed. Tell Manuel.` }]);
  }
  const env: GuardEnv = {
    home,
    projectDir,
    stateDir: processEnv.XDG_STATE_HOME !== undefined && isAbsolute(processEnv.XDG_STATE_HOME) ? processEnv.XDG_STATE_HOME : join(home, '.local', 'state'),
    env: processEnv,
  };
  const state = new SessionState(env.stateDir, projectDir, payload.session_id as string);
  const ctx: RuleCtx = { env, config: loaded.config, git: new Git(processEnv), state, cwd: payload.cwd as string, out: [] };
  const lock = state.lockedBy(REPEAT_LIMIT);
  if (lock !== null && !READ_TOOLS.has(tool)) {
    ctx.out.push({
      rule: 'G-R2-repeat',
      decision: 'deny',
      message: `this session was denied ${String(REPEAT_LIMIT)} times for ${lock}; until Manuel looks at it, only reads are allowed. Stop and report what you were trying to do.`,
    });
  }
  runRules(tool, input, ctx);
  const findings = dedupe(keep(ctx.out));
  if (findings.some((f) => f.decision === 'deny')) {
    for (const req of new Set(findings.filter((f) => f.decision === 'deny').map((f) => requirementOf(f.rule)))) state.addDenial(req);
  }
  state.save();
  return findings;
}

function dedupe(list: Finding[]): Finding[] {
  const seen = new Set<string>();
  return list.filter((f) => {
    const k = `${f.rule}\0${f.decision}\0${f.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** The hook answer for a list of findings: empty for pass, JSON for ask or deny. */
export function render(findings: Finding[]): string {
  if (findings.length === 0) return '';
  const decision = findings.some((f) => f.decision === 'deny') ? 'deny' : 'ask';
  const ordered = [...findings.filter((f) => f.decision === 'deny'), ...findings.filter((f) => f.decision === 'ask')];
  let reason = ordered.map((f) => `[guard ${f.rule} / ${requirementOf(f.rule)}] ${f.message}`).join('\n');
  if (reason.length > MAX_REASON) reason = `${reason.slice(0, MAX_REASON)}…`;
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason },
  });
}

export function main(opts: Options = {}): void {
  const stdin = readFileSync(0, 'utf8');
  const out = render(evaluate(stdin, process.env, opts));
  if (out !== '') process.stdout.write(`${out}\n`);
}
