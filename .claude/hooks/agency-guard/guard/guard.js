// The guard: reads one hook call on stdin. Before a call (mode pre) it answers pass, ask or
// deny; it never answers allow, so the normal permission flow always runs after a pass.
// After a call (mode post) it compares what changed, and can stop every agent (post/check.ts).
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { loadConfig } from "./config.js";
import { Git } from "./git.js";
import { badPost, Checks, cliCommand, envOf, label, ONLY_READS, tripOnInput, TURN_ENDS } from "./post/check.js";
import { safeName } from "./post/store.js";
import { editedPath, runRules } from "./rules/index.js";
import { PERSON_MODES } from "./rules/installs.js";
import { requirementOf } from "./rules/registry.js";
import { SessionState } from "./state.js";
import { toolInfo } from "./tools.js";
export const REPEAT_LIMIT = 3;
const MAX_REASON = 3000;
/** Claude Code cuts the text of a hook at 10,000 characters. */
const MAX_ANSWER = 9500;
function isRecord(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function badInput(message) {
    return [{ rule: 'G-FC-input', decision: 'deny', message: `${message}; the guard blocks calls it cannot read.` }];
}
/** Checks the fields the guard relies on; returns an error message or null. */
function validate(p) {
    if (p.hook_event_name !== 'PreToolUse')
        return `hook_event_name is ${JSON.stringify(p.hook_event_name)}, not PreToolUse`;
    if (typeof p.session_id !== 'string' || p.session_id === '')
        return 'session_id is missing';
    if (typeof p.cwd !== 'string' || !isAbsolute(p.cwd))
        return 'cwd is missing or not absolute';
    if (typeof p.tool_name !== 'string' || p.tool_name === '')
        return 'tool_name is missing';
    if (typeof p.tool_use_id !== 'string' || p.tool_use_id === '')
        return 'tool_use_id is missing';
    const input = p.tool_input;
    if (!isRecord(input))
        return 'tool_input is not an object';
    const str = (k) => typeof input[k] === 'string';
    const optStr = (k) => input[k] === undefined || typeof input[k] === 'string';
    switch (p.tool_name) {
        case 'Bash':
            return str('command') ? null : 'Bash input has no command string';
        case 'Monitor':
            return str('command') || (input.command === undefined && isRecord(input.ws)) ? null : 'Monitor input needs a command string or a ws object';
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
function without(disabled = new Set()) {
    return (list) => list.filter((f) => !disabled.has(f.rule));
}
/** Judges one hook call and builds its answer. */
export function respond(mode, stdin, processEnv, opts = {}) {
    if (mode === 'pre') {
        const findings = before(stdin, processEnv, without(opts.disabled));
        return { findings, out: renderPre(findings) };
    }
    const { event, findings } = after(stdin, processEnv, without(opts.disabled));
    return { findings, out: renderPost(event, findings) };
}
function after(stdin, processEnv, keep) {
    const env = envOf(processEnv);
    // The wrapper turns this into a trip.
    if (env === null)
        throw new Error('HOME or CLAUDE_PROJECT_DIR is not set');
    let payload = null;
    try {
        payload = JSON.parse(stdin);
    }
    catch {
        // judged below
    }
    const p = isRecord(payload) ? payload : {};
    const why = isRecord(payload) ? badPost(payload) : 'the hook input is not a JSON object';
    const event = typeof p.hook_event_name === 'string' ? p.hook_event_name : 'PostToolUse';
    if (why !== null)
        return { event: 'PostToolUse', findings: tripOnInput(env, keep, why) };
    const checks = new Checks(env, keep);
    const { session, agent, prompt } = callerOf(p);
    if (event === 'Interrupt')
        return { event, findings: checks.afterInterrupt(session, prompt, p.reason === 'permission_denied') };
    // A SubagentStop that does not say which subagent says nothing about the main agent's calls: '' is nobody's id.
    if (event === 'SubagentStop')
        return { event, findings: checks.afterTurn(session, agent ?? '') };
    if (event === 'Stop')
        return { event, findings: checks.afterTurn(session, agent) };
    return { event, findings: checks.afterCall(p) };
}
function callerOf(p) {
    const str = (v) => (typeof v === 'string' ? v : null);
    return { session: p.session_id, agent: str(p.agent_id), prompt: str(p.prompt_id) };
}
function before(stdin, processEnv, keep) {
    let payload;
    try {
        payload = JSON.parse(stdin);
    }
    catch {
        return keep(badInput('the hook input is not valid JSON'));
    }
    if (!isRecord(payload))
        return keep(badInput('the hook input is not a JSON object'));
    const err = validate(payload);
    if (err !== null)
        return keep(badInput(err));
    const tool = payload.tool_name;
    const input = payload.tool_input;
    const env = envOf(processEnv);
    if (env === null) {
        return keep([{ rule: 'G-FC-config', decision: 'deny', message: 'HOME or CLAUDE_PROJECT_DIR is not set; the guard cannot find its config.' }]);
    }
    const reads = toolInfo(tool).does === 'read';
    const checks = new Checks(env, keep);
    // Neither this nor a trip counts as a repeat denial: the call itself was not judged.
    const stopped = reads ? [] : checks.tripwire();
    if (stopped.length > 0)
        return stopped;
    const loaded = loadConfig(env.projectDir);
    if (!loaded.ok) {
        return keep([{ rule: 'G-FC-config', decision: 'deny', message: `${loaded.error}; the guard blocks every call until guard.json is fixed. Tell Manuel.` }]);
    }
    const caller = callerOf(payload);
    const { session } = caller;
    const id = payload.tool_use_id;
    const state = new SessionState(checks.store, session);
    const earlier = reads ? [] : checks.beforeCall(caller, id, state);
    if (earlier.some((f) => f.decision === 'trip'))
        return earlier;
    const { store } = checks;
    const ctx = {
        env,
        config: loaded.config,
        git: new Git(processEnv),
        github: checks.github(loaded.config.githubRepo),
        state,
        supplyWarnings: checks.supplyWarnings(),
        cli: cliCommand(env.projectDir),
        cwd: payload.cwd,
        installs: { approved: (print) => store.installApproved(print), keepList: (list) => store.keepList(list) },
        person: PERSON_MODES.has(payload.permission_mode),
        install: null,
        out: [],
    };
    const lock = state.lockedBy(REPEAT_LIMIT);
    if (lock !== null && !reads) {
        ctx.out.push({
            rule: 'G-R2-repeat',
            decision: 'deny',
            message: `this session was denied ${String(REPEAT_LIMIT)} times for ${lock}; until Manuel looks at it, ${ONLY_READS}. Stop and report what you were trying to do. Manuel can lift it from his own terminal: \`${cliCommand(env.projectDir)} reset --session ${safeName(session)}\`.`,
        });
    }
    runRules(tool, input, ctx);
    const findings = dedupe(keep(ctx.out));
    const denied = findings.filter((f) => f.decision === 'deny');
    for (const req of new Set(denied.map((f) => requirementOf(f.rule))))
        state.addDenial(req);
    if (!reads) {
        checks.saveSeen(session);
        if (denied.length === 0) {
            // Before it runs: its post event may not say so, or may never come. Manuel may still refuse the
            // call, and then the session counts as having a background process although it has none.
            if (toolInfo(tool).background === true)
                state.recordBackground(id);
            checks.saveCall({
                id,
                ...caller,
                tool,
                asked: findings.filter((f) => f.decision === 'ask').map((f) => f.rule),
                own: editedPath(tool, input, ctx),
                creates: [...state.creates],
                ...(ctx.install === null ? {} : { install: ctx.install }),
            });
        }
    }
    return [...findings, ...earlier];
}
function dedupe(list) {
    const seen = new Set();
    return list.filter((f) => {
        const k = `${f.rule}\0${f.decision}\0${f.message}`;
        if (seen.has(k))
            return false;
        seen.add(k);
        return true;
    });
}
function text(findings) {
    const whole = findings.filter((f) => f.whole === true).map(label).join('\n');
    const all = findings.filter((f) => f.whole !== true).map(label).join('\n');
    const room = Math.max(300, Math.min(MAX_REASON, MAX_ANSWER - whole.length));
    const cut = all.length > room ? `${all.slice(0, room)}…` : all;
    return [cut, whole].filter((t) => t !== '').join('\n');
}
/** The parts of an answer that carry warnings: Manuel sees systemMessage, Claude additionalContext. */
function warnings(findings) {
    const manuel = findings.filter((f) => f.decision === 'warn' && f.to !== 'claude');
    const claude = findings.filter((f) => f.decision === 'warn' && f.to === 'claude');
    const listed = `\nListed until Manuel acknowledges it: \`${cliCommand(process.env.CLAUDE_PROJECT_DIR ?? '')} status\`.`;
    return {
        ...(manuel.length === 0 ? {} : { systemMessage: text(manuel) + listed }),
        ...(claude.length === 0 ? {} : { context: text(claude) }),
    };
}
/** The answer before a call: empty for a pass; a trip or a set tripwire also ends the turn (D19). */
function renderPre(findings) {
    if (findings.length === 0)
        return '';
    const { systemMessage, context } = warnings(findings);
    const denied = findings.filter((f) => f.decision === 'deny' || f.decision === 'trip');
    const asked = findings.filter((f) => f.decision === 'ask');
    const reason = text([...denied, ...asked]);
    const stops = findings.some((f) => f.decision === 'trip' || f.rule === 'G-PC-tripwire');
    return JSON.stringify({
        ...(stops ? { continue: false, stopReason: reason } : {}),
        ...(systemMessage === undefined ? {} : { systemMessage }),
        hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            ...(reason === '' ? {} : { permissionDecision: denied.length > 0 ? 'deny' : 'ask', permissionDecisionReason: reason }),
            ...(context === undefined ? {} : { additionalContext: context }),
        },
    });
}
/**
 * The answer after a call. When the turn has already ended there is only a message to give:
 * to block a Stop would make Claude go on.
 */
function renderPost(event, findings) {
    if (findings.length === 0)
        return '';
    const { systemMessage, context } = warnings(findings);
    const trips = findings.filter((f) => f.decision === 'trip');
    if (TURN_ENDS.has(event))
        return JSON.stringify({ systemMessage: text([...trips, ...findings.filter((f) => f.decision === 'warn')]) });
    const reason = text(trips.length > 0 ? trips : findings.filter((f) => f.decision === 'deny'));
    return JSON.stringify({
        ...(trips.length > 0 ? { decision: 'block', reason } : {}),
        ...(reason === '' ? {} : { continue: false, stopReason: reason }),
        ...(systemMessage === undefined ? {} : { systemMessage }),
        ...(context === undefined ? {} : { hookSpecificOutput: { hookEventName: event, additionalContext: context } }),
    });
}
export function main(mode, opts = {}) {
    if (mode !== 'pre' && mode !== 'post')
        throw new Error(`unknown mode ${mode ?? ''}`);
    const { out } = respond(mode, readFileSync(0, 'utf8'), process.env, opts);
    if (out !== '')
        process.stdout.write(`${out}\n`);
}
