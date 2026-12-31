// The guard's command line, for Manuel and for looking at its state.
//
//   status                  the tripwire, repeat locks, open calls, warnings and whose token gh uses; changes nothing
//   reset                   clears the tripwire, every repeat lock and what could trip again
//   reset --session <id>    clears only that session's repeat lock
//   ack <id> ...            takes warnings off the list that status shows
//   install <id>            prints all that differs from main in an install prompt; changes nothing
//
// Agents may run status and install. reset and ack are protected commands (R4): the guard denies them to
// agents, and the sandbox denies writes to the state folder. Manuel runs them in his own terminal.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { CONFIG_PATH } from "./config.js";
import { AGENT_TOKEN_DIR } from "./ghpaths.js";
import { REPEAT_LIMIT } from "./guard.js";
import { cliCommand, printable } from "./post/check.js";
import { collect, commonGitDir } from "./post/snapshot.js";
import { stateDirOf, Store, storesFor } from "./post/store.js";
import { SessionState } from "./state.js";
const USAGE = 'usage: cli status | cli reset [--session <id>] | cli ack <id> ... | cli install <id>\n';
/** The project this runs in: the main checkout, also from one of its worktrees. */
function findProject() {
    const given = process.env.CLAUDE_PROJECT_DIR;
    if (given !== undefined && isAbsolute(given))
        return given;
    for (let d = process.cwd();; d = dirname(d)) {
        if (existsSync(join(d, CONFIG_PATH))) {
            const main = dirname(commonGitDir(d));
            return existsSync(join(main, CONFIG_PATH)) ? resolve(main) : d;
        }
        if (dirname(d) === d)
            return null;
    }
}
function sessionsOf(store) {
    try {
        return readdirSync(join(store.dir, 'sessions')).filter((f) => f.endsWith('.log')).map((f) => f.slice(0, -'.log'.length));
    }
    catch {
        return [];
    }
}
function locks(store) {
    return sessionsOf(store).flatMap((session) => {
        const requirement = new SessionState(store, session).lockedBy(REPEAT_LIMIT);
        return requirement === null ? [] : [{ session, requirement }];
    });
}
function report(stores) {
    const out = [];
    const first = stores[0];
    if (first === undefined)
        return '';
    const trips = [...new Map(stores.flatMap((s) => s.trips()).map((t) => [t.file, t])).values()];
    if (trips.length === 0)
        out.push('Tripwire: not set');
    for (const t of trips)
        out.push(`Tripwire: SET ${t.time}`, ...t.text.split('\n').map((l) => `  ${l}`), `  file ${t.file}`);
    const locked = stores.flatMap(locks);
    out.push(locked.length === 0 ? 'Repeat locks: none' : 'Repeat locks:');
    for (const l of locked)
        out.push(`  session ${l.session}: ${String(REPEAT_LIMIT)} denials for ${l.requirement}`);
    const calls = stores.flatMap((s) => s.openCalls());
    out.push(`Open calls with a snapshot: ${String(calls.length)} (running, waiting for an answer, or cut off without an event)`);
    const marks = stores.flatMap((s) => s.marks());
    const hung = marks.filter((m) => Store.hung(m) === true);
    out.push(`Post-checks: ${String(marks.length - hung.length)} running, ${String(hung.length)} past their timeout`);
    const warnings = stores.flatMap((s) => s.warnings());
    out.push(warnings.length === 0 ? 'Warnings: none' : `Warnings that Manuel has not acknowledged: ${String(warnings.length)}`);
    for (const w of warnings)
        out.push(line(w));
    if (warnings.length > 0)
        out.push(`To acknowledge them: \`${cliCommand(first.projectDir)} ack ${[...new Set(warnings.map((w) => w.id))].join(' ')}\``);
    return `${out.join('\n')}\n`;
}
/**
 * Whether the agents' gh uses the App's token. In Manuel's terminal the variable is not set, so the
 * answer comes from the settings files; in a session, also from what the session really got.
 */
function tokenFolder(project) {
    const found = [];
    const wrong = [];
    // Local settings win over the project's.
    for (const from of ['.claude/settings.local.json', '.claude/settings.json']) {
        const path = join(project, from);
        if (!existsSync(path))
            continue;
        try {
            const { env } = JSON.parse(readFileSync(path, 'utf8'));
            if (env?.GH_CONFIG_DIR !== undefined)
                found.push({ from, value: env.GH_CONFIG_DIR });
        }
        catch {
            wrong.push(`${from} cannot be read`);
        }
    }
    if (process.env.CLAUDECODE !== undefined)
        found.unshift({ from: 'this session', value: process.env.GH_CONFIG_DIR ?? 'not set' });
    if (found.length === 0)
        wrong.push('no settings file sets GH_CONFIG_DIR');
    for (const f of found)
        if (f.value !== AGENT_TOKEN_DIR)
            wrong.push(`${f.from} has ${JSON.stringify(f.value)}`);
    if (wrong.length === 0)
        return `gh token folder of the agents: ${AGENT_TOKEN_DIR}, as it must be (${found.map((f) => f.from).join(', ')})\n`;
    return `gh token folder of the agents: WRONG, it must be ${AGENT_TOKEN_DIR}: ${printable(wrong.join('; '))}\n`;
}
function line(w) {
    return `  ${w.id} ${w.time} ${w.message.replaceAll('\n', ' ')}`;
}
/** Takes warnings off the list. By id, so that one that has come since Manuel looked stays. */
function acknowledge(stores, ids) {
    const hits = stores.flatMap((s) => s.warnings().filter((w) => ids.includes(w.id)).map((w) => ({ s, w })));
    if (!ids.every((id) => hits.some((h) => h.w.id === id)))
        return null;
    for (const { s, w } of hits)
        s.acknowledge(w.id);
    return `Acknowledged:\n${hits.map((h) => line(h.w)).join('\n')}\n`;
}
function reset(stores, project, session) {
    if (session !== null) {
        const hit = stores.filter((s) => locks(s).some((l) => l.session === session));
        if (hit.length === 0)
            return `Session ${session} has no repeat lock; nothing changed.\n`;
        for (const s of hit)
            new SessionState(s, session).unlock();
        return `Cleared the repeat lock of session ${session}.\n`;
    }
    const before = report(stores);
    const state = collect(project);
    for (const s of stores) {
        for (const l of locks(s))
            new SessionState(s, l.session).unlock();
        s.reset(state);
    }
    return `${before}\nCleared: the tripwire and the repeat locks. Warnings stay until they are acknowledged. Calls still running are compared with the project as it is now.\n`;
}
function main(argv) {
    const [command, flag, session, ...rest] = argv;
    const plain = command === 'status' || command === 'reset' ? flag === undefined : false;
    const one = command === 'reset' && flag === '--session' && session !== undefined && session !== '' && rest.length === 0;
    const ack = command === 'ack' && argv.length > 1;
    const install = command === 'install' && argv.length === 2;
    if (!plain && !one && !ack && !install) {
        process.stderr.write(USAGE);
        return 1;
    }
    const project = findProject();
    if (project === null) {
        process.stderr.write(`no ${CONFIG_PATH} here or in a folder above; run it inside the project\n`);
        return 1;
    }
    const stores = storesFor(stateDirOf(process.env, process.env.HOME ?? homedir()), project);
    if (install) {
        const list = stores.map((s) => s.list(flag ?? '')).find((l) => l !== null);
        if (list === undefined) {
            process.stderr.write('no list with that id. An install prompt names it, and the guard keeps it for a week.\n');
            return 1;
        }
        process.stdout.write(`Project: ${project}\nWhat differs from GitHub's main, as it was when the guard asked:\n${printable(list)}`);
        return 0;
    }
    try {
        const text = ack ? acknowledge(stores, argv.slice(1)) : command === 'status' ? report(stores) + tokenFolder(project) : reset(stores, project, session ?? null);
        if (text === null) {
            process.stderr.write('no warning with one of these ids; nothing changed. The status command lists them.\n');
            return 1;
        }
        process.stdout.write(`Project: ${project}\n${text}`);
        return 0;
    }
    catch (e) {
        process.stderr.write(`the guard's state could not be changed (${e.message}). Run this in your own terminal: the sandbox cannot write there.\n`);
        return 1;
    }
}
process.exitCode = main(process.argv.slice(2));
