// The checks around a tool call: the tripwire, post-checks that hung, changes between calls,
// the snapshot before a call and the comparison after it (plan 0003, A1 and A2).
import { existsSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import { CONFIG_PATH } from "../config.js";
import { Git } from "../git.js";
import { INSTALL_RULE, PERSON_MODES } from "../rules/installs.js";
import { requirementOf } from "../rules/registry.js";
import { isUnder, SessionState } from "../state.js";
import { toolInfo } from "../tools.js";
import { compare } from "./compare.js";
import { GitHub } from "./github.js";
import { printsOf, readCheckout } from "./install.js";
import { collect, commonGitDir, LOCAL_SETTINGS, usable } from "./snapshot.js";
import { ownerGone, ownerOf, POST_TIMEOUT_MS, stateDirOf, Store } from "./store.js";
/** Waits before a trip is believed: git or an editor may be halfway through writing the files. */
const SETTLE_MS = [100, 300, 600];
/** How to run the guard's own cli, by a path that exists where this guard is. */
export function cliCommand(projectDir) {
    const here = import.meta.filename;
    const cli = join(import.meta.dirname, '..', here.endsWith('.ts') ? 'cli.ts' : 'cli.js');
    return `node ${isUnder(cli, projectDir) ? relative(projectDir, cli) : cli}`;
}
/** Text without what can steer a terminal: names and values come from the project's files. */
export function printable(text) {
    return text.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, '?');
}
/** What still works under the tripwire and the repeat lock. core/hooks/guard.sh says the same. */
export const ONLY_READS = 'only the Read, Grep and Glob tools work (no command, not even ls)';
/** A finding as text. */
export function label(f) {
    return printable(`[guard ${f.rule} / ${requirementOf(f.rule)}] ${f.message}`);
}
function resetHint(projectDir) {
    const cli = cliCommand(projectDir);
    return `Stop and tell Manuel. Until he looks at it, ${ONLY_READS} in every agent of this project. In his own terminal: \`${cli} status\`, and then \`${cli} reset\`.`;
}
function sleep(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
const trips = (j) => j.findings.some((f) => f.decision === 'trip');
/** A rule that trips whoever made the change, and keeps its own name. */
const always = (f) => f.rule === 'G-PC-permissions';
/** A change that no call accounts for, in a session that has started a background process. */
const byBackground = (f) => ({ ...f, rule: 'G-PC-background', message: `${f.message}. It changed between calls, and this session has started a background process, which may have done it` });
export class Checks {
    store;
    env;
    keep;
    configPath;
    /** The state now, once something has read it. */
    state = null;
    githubs = new Map();
    constructor(env, keep) {
        this.env = env;
        this.keep = keep;
        this.store = new Store(env.stateDir, env.projectDir);
        this.configPath = join(env.projectDir, CONFIG_PATH);
    }
    /**
     * GitHub, by the repository that guard.json names. If that file changed and Manuel has not
     * acknowledged it, the name may be somebody else's, and nothing matches.
     */
    github(repo) {
        const name = this.store.warnings().some((w) => w.config === true) ? null : repo;
        const known = this.githubs.get(name);
        if (known !== undefined)
            return known;
        const made = new GitHub(this.env.env, this.env.projectDir, name, this.store.dir);
        this.githubs.set(name, made);
        return made;
    }
    /** The ids of the supply-chain warnings that Manuel has not acknowledged (G-N2-unacknowledged). */
    supplyWarnings() {
        return this.store.warnings().filter((w) => w.supply === true).map((w) => w.id);
    }
    /**
     * What a new session reports when it changed since the last one: every protected file of the main
     * checkout, which sessions of this project load, and git's config and hooks. Not those of the
     * other worktrees, where Manuel works meanwhile. settings.local.json has a rule of its own.
     */
    loadedByAll(path) {
        if (isUnder(path, commonGitDir(this.env.projectDir)))
            return true;
        return basename(path) !== LOCAL_SETTINGS && this.state?.roots.slice(1).some((r) => isUnder(path, r)) !== true;
    }
    /** G-PC-tripwire: nothing but reads while the tripwire is set. */
    tripwire() {
        if (!this.store.tripped())
            return [];
        const why = this.store.trips().map((t) => t.text.split('\n')[0]).join(' ').slice(0, 1200);
        return this.keep([{ rule: 'G-PC-tripwire', decision: 'deny', message: `the project's tripwire is set: ${why} ${resetHint(this.env.projectDir)}` }]);
    }
    /** Sets the tripwire if any finding asks for it, before anything is answered. */
    settle(findings, session, id) {
        const config = (f) => f.decision === 'warn' && f.change?.path === this.configPath && f.change.onGitHub !== true;
        const kept = this.keep(findings).map((f) => (config(f)
            ? { ...f, message: `${f.message.replace(/\.$/, '')}. Until Manuel acknowledges this warning, the guard does not trust the repository named there, and no change counts as matching GitHub` }
            : f));
        const stops = kept.filter((f) => f.decision === 'trip');
        if (stops.length > 0)
            this.store.trip({ reason: stops.map(label).join('\n'), session, toolUseId: id });
        for (const f of kept) {
            if (f.decision !== 'warn')
                continue;
            const change = f.change ?? { path: '', print: f.message };
            this.store.warn(f.rule, label(f), change, { ...(config(f) ? { config: true } : {}), ...(f.rule === 'G-N2-supply-chain' ? { supply: true } : {}) });
        }
        return kept.map((f) => (f.decision === 'trip' ? { ...f, message: `${f.message}. ${resetHint(this.env.projectDir)}` } : f));
    }
    /** Compares now with earlier states, and looks again for a second before it lets anything trip. */
    judge(list, bad) {
        for (let k = 0;; k++) {
            const now = collect(this.env.projectDir, list[0]?.before ?? null);
            this.state = now;
            const git = new Git(this.env.env);
            const judged = list.map((s) => compare(s.before, now, { store: this.store, git, github: this.github(s.before.upstream?.repo ?? null), call: s.call, since: s.time }));
            const wait = SETTLE_MS[k];
            if (wait === undefined || !bad(judged))
                return judged;
            sleep(wait);
        }
    }
    /**
     * Trips for calls that started and have not reported their end (G-PC-unfinished). Such a
     * call may still run, or it was cancelled, or Claude Code died: no event tells, but in every
     * case its own post-check would trip on the same change, so there is no need to know.
     */
    unfinished(calls, judged) {
        const out = [];
        calls.forEach((c, k) => {
            for (const f of judged[k]?.findings ?? []) {
                if (f.decision !== 'trip' || out.some((o) => o.change?.path === f.change?.path))
                    continue;
                if (f.rule === 'G-PC-permissions')
                    out.push(f);
                else {
                    const who = c.agent === null ? '' : ` of agent ${c.agent}`;
                    const asked = c.asked.length === 0 ? '' : `. The guard had asked about it (${c.asked.join(', ')}), so it may also wait for an answer${c.agent === null ? '' : ', or Manuel refused it: in a subagent no event says so'}`;
                    out.push({ ...f, rule: 'G-PC-unfinished', message: `${f.message}. The ${c.tool} call ${c.id}${who} started before that and has not reported its end: it still runs, or it was cancelled or cut off${asked}` });
                }
            }
        });
        return out;
    }
    /**
     * Before every call but reads: post-checks that hung (D16), calls that never reported their
     * end, and what changed since the last check.
     */
    beforeCall({ session, agent, prompt }, id, state) {
        this.store.prepare();
        this.store.cleanUp();
        const findings = [];
        for (const m of this.store.marks()) {
            const hung = Store.hung(m);
            if (hung === null)
                this.store.endPost(m.id); // from before a restart
            else if (hung) {
                findings.push({
                    rule: 'G-PC-hung',
                    decision: 'trip',
                    message: `the post-check of call ${m.id} started and did not finish within its ${String(POST_TIMEOUT_MS / 1000)} seconds, so nobody knows what that call changed`,
                });
            }
        }
        // The main agent has no call left from an earlier prompt, and a Claude Code that is gone has none.
        const over = (c) => ownerGone(c) || (c.session === session && c.agent === null && agent === null && c.prompt !== prompt);
        const calls = [];
        const list = [];
        for (const call of this.store.openCalls()) {
            const from = this.stateBefore(call);
            if (from === null) { // from an older guard; its own post-check trips if it comes
                if (over(call))
                    this.store.endCall(call);
                continue;
            }
            calls.push(call);
            list.push({ before: from.state, time: from.time, call });
        }
        // In a new session, what was seen last by any session, or by Manuel's reset.
        const own = this.store.seen(session);
        const last = own ?? this.store.lastSeen() ?? this.store.lastReset();
        const before = last === null ? null : usable(this.store.loadState(last.state));
        if (last !== null && before !== null)
            list.push({ before, time: last.time, call: null });
        const judged = this.judge(list, (all) => all.some((j, k) => trips(j) && (list[k]?.call !== null || state.background || j.findings.some(always))));
        const open = this.unfinished(calls, judged);
        findings.push(...open);
        for (const f of last === null || before === null ? [] : (judged.at(-1)?.findings ?? [])) {
            if (open.some((o) => o.change?.path === f.change?.path))
                continue;
            if (always(f))
                findings.push(f);
            else if (own === null) {
                // Between two sessions Manuel pulls main and changes settings. What main has is in order.
                const path = f.change?.path ?? '';
                if (f.rule !== 'G-PC-protected' || f.change?.onGitHub === true || !this.loadedByAll(path))
                    continue;
                // main has no git config or git hooks to compare with.
                const main = isUnder(path, commonGitDir(this.env.projectDir)) ? '' : ", and GitHub's main does not confirm it";
                findings.push({ ...f, decision: 'warn', message: `${f.message}. It changed between two sessions${main}: if Manuel did it, all is well; if not, stop and tell him` });
            }
            else if (f.decision !== 'trip')
                findings.push(f);
            else if (state.background)
                findings.push(byBackground(f));
            else
                findings.push({ ...f, decision: 'warn', message: `${f.message}. It changed between calls: if Manuel did it, all is well; if not, stop and tell him` });
        }
        calls.forEach((c, k) => {
            if (over(c) && judged[k] !== undefined && !trips(judged[k]))
                this.store.endCall(c);
        });
        return this.settle(findings, session, id);
    }
    /** Saves the snapshot of a call that may run. Throws when it cannot: the wrapper then blocks the call. */
    saveCall(call) {
        if (toolInfo(call.tool).notCompared === true)
            return;
        const state = this.store.saveState(this.state ?? collect(this.env.projectDir));
        this.store.saveCall({ ...call, time: Date.now(), state, owner: ownerOf() });
    }
    saveSeen(session) {
        if (this.state !== null)
            this.store.saveSeen(session, this.store.saveState(this.state));
    }
    /** The state before a call. After a reset it is the state Manuel looked at, if that is later. */
    stateBefore(call) {
        const reset = this.store.lastReset();
        const from = reset !== null && reset.time > call.time ? reset : call;
        const state = usable(this.store.loadState(from.state));
        return state === null ? null : { time: from.time, state };
    }
    /** After a call: PostToolUse and PostToolUseFailure. */
    afterCall(p) {
        const failed = p.hook_event_name === 'PostToolUseFailure';
        const tool = p.tool_name;
        const id = p.tool_use_id;
        const session = p.session_id;
        const info = toolInfo(tool);
        if (info.does === 'read')
            return [];
        if (info.notCompared === true)
            return this.tripwire();
        this.store.prepare();
        this.store.startPost(id);
        const state = new SessionState(this.store, session);
        const response = p.tool_response;
        const task = typeof response === 'object' && response !== null ? response.backgroundTaskId : undefined;
        const background = info.background === true || (task !== undefined && task !== null && task !== '');
        if (background)
            state.recordBackground(typeof task === 'string' ? task : id);
        const call = this.store.loadCall(id);
        // A Write that failed did not create the file; a command may have, and failed later.
        if (call !== null && !(failed && call.own !== null))
            for (const path of call.creates)
                if (existsSync(path))
                    state.recordCreated(path);
        let findings = this.tripwire();
        if (findings.length === 0) {
            const before = call === null ? null : this.stateBefore(call);
            if (call === null || before === null) {
                findings = this.settle([{ rule: 'G-FC-post', decision: 'trip', message: `there is no snapshot from before this ${tool} call, so nobody knows what it changed` }], session, id);
            }
            else {
                const [judged] = this.judge([{ before: before.state, time: before.time, call }], (all) => all.some(trips));
                for (const a of judged?.approved ?? [])
                    this.store.accept(a.path, a.changes);
                // An install in the background has not finished: nothing to compare yet, and nothing to approve.
                const changed = background ? null : this.changedInstall(call);
                findings = this.settle([...(judged?.findings ?? []), ...(changed === null ? [] : [changed])], session, id);
                const ran = !background && !failed && changed === null && !findings.some((f) => f.decision === 'trip');
                const answered = call.asked.includes(INSTALL_RULE) && call.install?.approves === true && PERSON_MODES.has(p.permission_mode);
                if (ran && answered && call.install !== undefined)
                    this.store.approveInstall(call.install.print);
                this.saveSeen(session);
            }
        }
        this.store.dropCall(id);
        this.store.endPost(id);
        return findings;
    }
    /**
     * A frozen install changes nothing that it installs from. If that is different now, it
     * changed while the prompt waited or the install ran, and nobody knows which of the two was
     * installed (D29).
     */
    changedInstall(call) {
        const run = call.install;
        if (run?.frozen !== true)
            return null;
        const now = readCheckout(run.top, run.root, run.also).state;
        if (now.print === run.print)
            return null;
        const prints = printsOf(now);
        const files = [...new Set([...Object.keys(run.prints), ...Object.keys(prints)])].filter((f) => run.prints[f] !== prints[f]).sort();
        const named = files.length > 10 ? `${files.slice(0, 10).join(', ')} and ${String(files.length - 10)} more` : files.join(', ');
        return {
            rule: INSTALL_RULE,
            decision: 'warn',
            message: `a frozen install has ended, and what it installs from is not what the guard saw before it: ${named || 'pnpm\'s lockfile folder'} changed in ${run.top}. A frozen install changes nothing there, so something else did, and that may be what was installed. It is not approved: look at it before you use node_modules`,
            change: { path: join(run.root, 'pnpm-lock.yaml'), print: now.print },
        };
    }
    /**
     * After an Interrupt, which comes instead of a post event: Manuel cut off a running call (Esc), or
     * refused one (D16, D24). The main agent's open calls of that prompt are compared at once. A
     * subagent has the same prompt, but goes on: its calls stay open until it ends.
     */
    afterInterrupt(session, prompt, refused) {
        const open = this.store.openCalls().filter((c) => c.session === session && c.agent === null && c.prompt === prompt);
        if (this.store.tripped())
            return this.close(open);
        this.store.prepare();
        // The event does not name the call. With another one open, he may have refused that one while this one ran.
        const [only, ...others] = open;
        if (refused && only !== undefined && others.length === 0 && only.asked.length > 0)
            return this.close(open);
        const findings = [];
        for (const call of open) {
            const before = this.stateBefore(call);
            if (before === null) {
                findings.push({ rule: 'G-FC-post', decision: 'trip', message: `the snapshot from before the ${call.tool} call that was interrupted cannot be read` });
            }
            else
                findings.push(...this.judge([{ before: before.state, time: before.time, call }], (all) => all.some(trips)).flatMap((j) => j.findings));
        }
        this.close(open);
        for (const m of this.store.marks())
            if (open.some((c) => c.id === m.id) && !Store.alive(m))
                this.store.endPost(m.id);
        const unique = findings.filter((f, i) => findings.findIndex((g) => g.rule === f.rule && g.message === f.message) === i);
        const out = this.settle(unique, session, open[0]?.id ?? '');
        this.saveSeen(session);
        return out;
    }
    /**
     * When Claude or a subagent ends its turn (Stop, SubagentStop), none of its calls still runs.
     * One without a post event was denied, refused or cut off. The guard cannot tell which: only a
     * refusal in the main session has an event (D24). After this check the call is over, so what
     * Manuel changes next is not held against it.
     *
     * A background process does still run. If the session has started one, what changed since the last
     * check trips here too: there may be no next call to notice it (review of 2026-12-30).
     */
    afterTurn(session, agent) {
        const open = this.store.openCalls().filter((c) => c.session === session && c.agent === agent);
        if (this.store.tripped())
            return this.close(open);
        const calls = [];
        const list = [];
        for (const call of open) {
            const from = this.stateBefore(call);
            if (from === null)
                continue;
            calls.push(call);
            list.push({ before: from.state, time: from.time, call });
        }
        const last = new SessionState(this.store, session).background ? (this.store.seen(session) ?? this.store.lastReset()) : null;
        const before = last === null ? null : usable(this.store.loadState(last.state));
        if (last !== null && before !== null)
            list.push({ before, time: last.time, call: null });
        if (list.length === 0)
            return this.close(open);
        this.store.prepare();
        const judged = this.judge(list, (all) => all.some(trips));
        // Warnings wait for the next call, which compares with the same state as before.
        const findings = this.unfinished(calls, judged);
        for (const f of before === null ? [] : (judged.at(-1)?.findings ?? [])) {
            if (f.decision !== 'trip' || findings.some((o) => o.change?.path === f.change?.path))
                continue;
            findings.push(always(f) ? f : byBackground(f));
        }
        this.close(open);
        return this.settle(findings, session, open[0]?.id ?? '');
    }
    /**
     * Closes calls that are over, and reports nothing. While the tripwire is set there is nothing to
     * compare: Manuel looks at the project before he resets, and later calls start from that state.
     */
    close(calls) {
        for (const c of calls)
            this.store.endCall(c);
        return [];
    }
}
/** Events that end a turn. They name no call, and there is nothing left to stop. */
export const TURN_ENDS = new Set(['Interrupt', 'Stop', 'SubagentStop']);
/** The fields the post-check relies on; returns an error message or null. */
export function badPost(p) {
    const event = p.hook_event_name;
    const ends = typeof event === 'string' && TURN_ENDS.has(event);
    if (event !== 'PostToolUse' && event !== 'PostToolUseFailure' && !ends)
        return `hook_event_name is ${JSON.stringify(event)}, not a post event`;
    if (typeof p.session_id !== 'string' || p.session_id === '')
        return 'session_id is missing';
    if (ends)
        return null;
    if (typeof p.tool_name !== 'string' || p.tool_name === '')
        return 'tool_name is missing';
    if (typeof p.tool_use_id !== 'string' || p.tool_use_id === '')
        return 'tool_use_id is missing';
    return null;
}
/** Sets the tripwire for a post event that cannot be read (G-FC-post). */
export function tripOnInput(env, keep, why) {
    const store = new Store(env.stateDir, env.projectDir);
    const kept = keep([{ rule: 'G-FC-post', decision: 'trip', message: `${why}, so the post-check cannot tell what the call changed` }]);
    for (const f of kept)
        store.trip({ reason: label(f), session: '', toolUseId: '' });
    return kept.map((f) => ({ ...f, message: `${f.message}. ${resetHint(env.projectDir)}` }));
}
/** The guard's surroundings, or null when the hook's environment does not say where they are. */
export function envOf(processEnv) {
    const home = processEnv.HOME ?? '';
    const projectDir = processEnv.CLAUDE_PROJECT_DIR ?? '';
    return isAbsolute(home) && isAbsolute(projectDir) ? { home, projectDir, stateDir: stateDirOf(processEnv, home), env: processEnv } : null;
}
