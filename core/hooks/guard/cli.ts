// The guard's command line, for Manuel and for looking at its state.
//
//   status                  the tripwire, repeat locks, open calls and recent warnings; changes nothing
//   reset                   clears the tripwire, every repeat lock and what could trip again
//   reset --session <id>    clears only that session's repeat lock
//
// Agents may run status. reset is a protected command (R4): the guard denies it to them, and
// the sandbox denies writes to the state folder. Manuel runs it in his own terminal.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { CONFIG_PATH } from './config.ts';
import { REPEAT_LIMIT } from './guard.ts';
import { collect, commonGitDir } from './post/snapshot.ts';
import { stateDirOf, Store, storesFor } from './post/store.ts';
import { SessionState } from './state.ts';

const USAGE = 'usage: cli status | cli reset [--session <id>]\n';

/** The project this runs in: the main checkout, also from one of its worktrees. */
function findProject(): string | null {
  const given = process.env.CLAUDE_PROJECT_DIR;
  if (given !== undefined && isAbsolute(given)) return given;
  for (let d = process.cwd(); ; d = dirname(d)) {
    if (existsSync(join(d, CONFIG_PATH))) {
      const main = dirname(commonGitDir(d));
      return existsSync(join(main, CONFIG_PATH)) ? resolve(main) : d;
    }
    if (dirname(d) === d) return null;
  }
}

function sessionsOf(store: Store): string[] {
  try {
    return readdirSync(join(store.dir, 'sessions')).filter((f) => f.endsWith('.log')).map((f) => f.slice(0, -'.log'.length));
  } catch {
    return [];
  }
}

function locks(store: Store): { session: string; requirement: string }[] {
  return sessionsOf(store).flatMap((session) => {
    const requirement = new SessionState(store, session).lockedBy(REPEAT_LIMIT);
    return requirement === null ? [] : [{ session, requirement }];
  });
}

function report(stores: readonly Store[]): string {
  const out: string[] = [];
  const first = stores[0];
  if (first === undefined) return '';
  const trips = [...new Map(stores.flatMap((s) => s.trips()).map((t) => [t.file, t])).values()];
  if (trips.length === 0) out.push('Tripwire: not set');
  for (const t of trips) out.push(`Tripwire: SET ${t.time}`, ...t.text.split('\n').map((l) => `  ${l}`), `  file ${t.file}`);
  const locked = stores.flatMap(locks);
  out.push(locked.length === 0 ? 'Repeat locks: none' : 'Repeat locks:');
  for (const l of locked) out.push(`  session ${l.session}: ${String(REPEAT_LIMIT)} denials for ${l.requirement}`);
  const calls = stores.flatMap((s) => s.openCalls());
  out.push(`Open calls with a snapshot: ${String(calls.length)} (running, refused or interrupted)`);
  const marks = stores.flatMap((s) => s.marks());
  const hung = marks.filter((m) => Store.hung(m) === true);
  out.push(`Post-checks: ${String(marks.length - hung.length)} running, ${String(hung.length)} past their timeout`);
  const warnings = stores.flatMap((s) => s.warnings());
  out.push(warnings.length === 0 ? 'Warnings since the last reset: none' : `Warnings since the last reset: ${String(warnings.length)}, the last ones:`);
  for (const w of warnings.slice(-10)) out.push(`  ${w.time} ${w.message.replaceAll('\n', ' ')}`);
  return `${out.join('\n')}\n`;
}

function reset(stores: readonly Store[], project: string, session: string | null): string {
  if (session !== null) {
    const hit = stores.filter((s) => locks(s).some((l) => l.session === session));
    if (hit.length === 0) return `Session ${session} has no repeat lock; nothing changed.\n`;
    for (const s of hit) new SessionState(s, session).unlock();
    return `Cleared the repeat lock of session ${session}.\n`;
  }
  const before = report(stores);
  const state = collect(project);
  for (const s of stores) {
    for (const l of locks(s)) new SessionState(s, l.session).unlock();
    s.reset(state);
  }
  return `${before}\nCleared: the tripwire, the repeat locks and the warnings. Calls still running are compared with the project as it is now.\n`;
}

function main(argv: readonly string[]): number {
  const [command, flag, session, ...rest] = argv;
  const plain = command === 'status' || command === 'reset' ? flag === undefined : false;
  const one = command === 'reset' && flag === '--session' && session !== undefined && session !== '' && rest.length === 0;
  if (!plain && !one) {
    process.stderr.write(USAGE);
    return 1;
  }
  const project = findProject();
  if (project === null) {
    process.stderr.write(`no ${CONFIG_PATH} here or in a folder above; run it inside the project\n`);
    return 1;
  }
  const stores = storesFor(stateDirOf(process.env, process.env.HOME ?? homedir()), project);
  try {
    process.stdout.write(`Project: ${project}\n${command === 'status' ? report(stores) : reset(stores, project, session ?? null)}`);
    return 0;
  } catch (e) {
    process.stderr.write(`the guard's state could not be changed (${(e as Error).message}). Run this in your own terminal: the sandbox cannot write there.\n`);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
