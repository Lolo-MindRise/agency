// What the guard keeps between hook calls, outside the repo: snapshots of the project before
// each call, the marks of running post-checks, and the tripwire. The sandbox keeps Bash from
// writing here, and a deny rule covers the edit tools.
//
//   <state>/agency-guard/tripped/<project>       the tripwire: set while this file exists
//   <state>/agency-guard/<hash>/project          the project folder this belongs to
//   <state>/agency-guard/<hash>/sessions/        one log and one "last seen" file per session
//   <state>/agency-guard/<hash>/calls/           a snapshot per open call
//   <state>/agency-guard/<hash>/states/          the project states they name, by content
//   <state>/agency-guard/<hash>/posts/           a mark per running post-check
//   <state>/agency-guard/<hash>/accepted.log     changes that Manuel approved during a call
//   <state>/agency-guard/<hash>/installs.log     the states of an install that Manuel approved
//   <state>/agency-guard/<hash>/lists/           what an install prompt describes, in full
//   <state>/agency-guard/<hash>/reset.json      the last reset, with the state at that time
//   <state>/agency-guard/<hash>/warnings.log     warnings, and which ones Manuel acknowledged
//   <state>/agency-guard/<hash>/github.json      the commits GitHub named in the last minutes
//   <state>/agency-guard/<hash>/fetched/         commits fetched to look into, for one hook call
import { createHash } from 'node:crypto';
import {
  appendFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { Change } from '../types.ts';
import type { ProjectState } from './snapshot.ts';

/** The timeout of the post hook in settings.json. A post-check older than this was cancelled. */
export const POST_TIMEOUT_MS = 20_000;
const DAY_MS = 86_400_000;
/** A call can last hours, or the computer can sleep during it, and without its snapshot it trips. */
const KEEP_CALLS_MS = 7 * DAY_MS;
/** A call that is over keeps its snapshot for a post event that comes late, as after Esc. Without it that event trips. */
const KEEP_ENDED_MS = DAY_MS;
/** What keepList names a list. */
export const LIST_ID = /^[0-9a-f]{10}$/;
const KEEP_SESSIONS_MS = 30 * DAY_MS;

export interface Call {
  id: string;
  session: string;
  agent: string | null;
  prompt: string | null;
  tool: string;
  time: number;
  /** The rules that asked Manuel about this call. */
  asked: string[];
  /** The file an edit tool writes. */
  own: string | null;
  /** Paths the call may create and that did not exist (B1). */
  creates: string[];
  /** The name of the project state before the call. */
  state: string;
  /** The Claude Code process that made it, as ownerOf() names it. */
  owner: string | null;
  /** Set once the call is over without a post event, and nothing it changed is left to report: it is not open any more. */
  ended?: true;
  /** The install that the call runs (D29). */
  install?: InstallRun;
}

/** What an install was going to use when the guard looked, before the call. */
export interface InstallRun {
  /** The checkout, the project in it and the package folder, as readCheckout takes them. */
  top: string;
  root: string;
  also: string;
  /** The state as a hash, and each file that counts in it. */
  print: string;
  prints: Record<string, string>;
  /** It must not change anything that is compared. */
  frozen: boolean;
  /** The prompt described the state completely, and a person was to answer it. */
  approves: boolean;
}

export interface Warning {
  id: string;
  time: string;
  message: string;
  /** guard.json changed, and GitHub's main does not have that version. */
  config?: true;
  /** A supply-chain setting changed: installs ask until Manuel acknowledges it. */
  supply?: true;
}

export interface Trip {
  reason: string;
  session: string;
  toolUseId: string;
}

export interface Mark {
  id: string;
  boot: string;
  /** Milliseconds on the clock that every process shares since the computer started. */
  start: number;
  pid: number;
}

export interface Accepted {
  time: number;
  path: string;
  change: string;
}

export function stateDirOf(env: NodeJS.ProcessEnv, home: string): string {
  const xdg = env.XDG_STATE_HOME;
  return xdg !== undefined && isAbsolute(xdg) ? xdg : join(home, '.local', 'state');
}

export function safeName(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120) || 'unknown';
}

function now(): number {
  const [s, ns] = process.hrtime();
  return s * 1000 + Math.floor(ns / 1e6);
}

function bootId(): string {
  try {
    return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  } catch {
    return ''; // not Linux: a clock that went backwards still shows a restart
  }
}

/** Name, parent and start time of a process; null when it is gone, or when this is not Linux. */
function processInfo(pid: number): { name: string; parent: number; start: string } | null {
  try {
    const stat = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    const close = stat.lastIndexOf(')');
    const fields = stat.slice(close + 2).split(' ');
    return { name: stat.slice(stat.indexOf('(') + 1, close), parent: Number(fields[1]), start: fields[19] ?? '' };
  } catch {
    return null;
  }
}

/** The process that called this hook, past the shells in between: its id and start time. */
export function ownerOf(): string | null {
  let pid = process.ppid;
  for (let k = 0; k < 6; k++) {
    const p = processInfo(pid);
    if (p === null) return null;
    if (!/^(ba|da)?sh$/.test(p.name)) return `${String(pid)} ${p.start}`;
    pid = p.parent;
  }
  return null;
}

/** Whether the Claude Code that made a call has ended. When nobody can tell, it counts as ended. */
export function ownerGone(call: Call): boolean {
  const [pid, start] = (call.owner ?? '').split(' ');
  return start === undefined || processInfo(Number(pid))?.start !== start;
}

function names(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

/** The records of an append-only log. A line cut short by a crash is left out. */
export function readLog(path: string): Record<string, unknown>[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return [];
  }
  const out: Record<string, unknown>[] = [];
  for (const line of text.split('\n')) {
    if (line === '') continue;
    try {
      const v = JSON.parse(line) as unknown;
      if (typeof v === 'object' && v !== null) out.push(v as Record<string, unknown>);
    } catch {
      // cut short
    }
  }
  return out;
}

export function appendLog(path: string, record: unknown): void {
  appendFileSync(path, `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

/** Written next to the target and renamed, so no reader sees half a file. */
function writeWhole(path: string, value: unknown): void {
  const tmp = `${path}.${String(process.pid)}.tmp`;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, path);
}

export class Store {
  readonly base: string;
  readonly dir: string;
  readonly projectDir: string;

  constructor(stateDir: string, projectDir: string) {
    this.base = join(stateDir, 'agency-guard');
    this.projectDir = projectDir;
    this.dir = join(this.base, createHash('sha256').update(projectDir).digest('hex').slice(0, 16));
  }

  /** Creates the folders. The wrapper can only create files, so tripped/ must exist before it needs it. */
  prepare(): void {
    for (const d of [join(this.base, 'tripped'), ...['sessions', 'calls', 'states', 'posts', 'lists'].map((n) => join(this.dir, n))]) {
      mkdirSync(d, { recursive: true, mode: 0o700 });
    }
    const project = join(this.dir, 'project');
    if (!exists(project)) writeFileSync(project, this.projectDir, { mode: 0o600 });
  }

  // --- the tripwire. core/hooks/guard.sh writes the same file when the post-check crashes. ---

  /** This project's tripwire, and the one used when that cannot be written. */
  get tripFiles(): [string, string] {
    return [join(this.base, 'tripped', this.projectDir.replaceAll('/', '%')), join(this.base, 'tripped', 'all-projects')];
  }

  tripped(): boolean {
    return this.tripFiles.some(exists);
  }

  /** Sets the tripwire. The first trip is kept: it is the one to look at. */
  trip(t: Trip): void {
    const text = JSON.stringify({ time: new Date().toISOString(), project: this.projectDir, ...t });
    let problem: unknown;
    for (const file of this.tripFiles) {
      try {
        mkdirSync(join(this.base, 'tripped'), { recursive: true, mode: 0o700 });
        writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
        return;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') return;
        problem = e;
      }
    }
    throw problem;
  }

  /** What each set tripwire says: the reason, or the wrapper's plain text. */
  trips(): { file: string; time: string; text: string }[] {
    return this.tripFiles.filter(exists).map((file) => {
      const v = readJson(file) as Partial<Trip & { time: string }> | null;
      let raw = '';
      try {
        raw = readFileSync(file, 'utf8').trim();
      } catch {
        // set all the same
      }
      if (typeof v !== 'object' || v === null) return { file, time: '', text: raw || 'no reason was recorded' };
      return { file, time: v.time ?? '', text: `${v.reason ?? raw}\n  session ${v.session ?? '?'}, call ${v.toolUseId ?? '?'}` };
    });
  }

  // --- project states and snapshots ---

  saveState(state: ProjectState): string {
    const text = JSON.stringify(state);
    const name = createHash('sha256').update(text).digest('hex').slice(0, 32);
    const file = join(this.dir, 'states', name);
    try {
      const t = new Date();
      utimesSync(file, t, t); // still in use: cleanUp goes by the date
    } catch {
      const tmp = `${file}.${String(process.pid)}.tmp`;
      writeFileSync(tmp, text, { mode: 0o600 });
      renameSync(tmp, file);
    }
    return name;
  }

  loadState(name: string): ProjectState | null {
    return readJson(join(this.dir, 'states', safeName(name))) as ProjectState | null;
  }

  private callFile(id: string): string {
    return join(this.dir, 'calls', `${safeName(id)}.json`);
  }

  saveCall(call: Call): void {
    writeWhole(this.callFile(call.id), call);
  }

  loadCall(id: string): Call | null {
    return readJson(this.callFile(id)) as Call | null;
  }

  dropCall(id: string): void {
    rmSync(this.callFile(id), { force: true });
  }

  private calls(): Call[] {
    return names(join(this.dir, 'calls'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => readJson(join(this.dir, 'calls', f)) as Call | null)
      .filter((c) => c !== null);
  }

  /** The calls that started and are not known to be over. */
  openCalls(): Call[] {
    return this.calls().filter((c) => c.ended !== true);
  }

  /** Closes a call that has no post event. Its snapshot stays for a day. */
  endCall(call: Call): void {
    this.saveCall({ ...call, ended: true });
  }

  /** The state a session saw at its last check. */
  seen(session: string): { time: number; state: string } | null {
    return readJson(join(this.dir, 'sessions', `${safeName(session)}.seen.json`)) as { time: number; state: string } | null;
  }

  /** The state that any session saw last. */
  lastSeen(): { time: number; state: string } | null {
    let last: { time: number; state: string } | null = null;
    for (const f of names(join(this.dir, 'sessions'))) {
      if (!f.endsWith('.seen.json')) continue;
      const s = readJson(join(this.dir, 'sessions', f)) as { time: number; state: string } | null;
      if (s !== null && s.time > (last?.time ?? 0)) last = s;
    }
    return last;
  }

  saveSeen(session: string, state: string): void {
    writeWhole(join(this.dir, 'sessions', `${safeName(session)}.seen.json`), { time: Date.now(), state });
  }

  // --- marks of running post-checks (D16) ---

  private postFile(id: string): string {
    return join(this.dir, 'posts', `${safeName(id)}.json`);
  }

  startPost(id: string): void {
    writeWhole(this.postFile(id), { id, boot: bootId(), start: now(), pid: process.pid });
  }

  endPost(id: string): void {
    rmSync(this.postFile(id), { force: true });
  }

  marks(): Mark[] {
    return names(join(this.dir, 'posts'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => readJson(join(this.dir, 'posts', f)) as Mark | null)
      .filter((m) => m !== null);
  }

  /** Whether a post-check is past its own timeout; null when it ran before the computer restarted. */
  static hung(m: Mark): boolean | null {
    const age = now() - m.start;
    if (m.boot !== bootId() || age < 0) return null;
    return age > POST_TIMEOUT_MS;
  }

  static alive(m: Mark): boolean {
    try {
      process.kill(m.pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'EPERM';
    }
  }

  // --- approvals, warnings and reset ---

  accept(path: string, changes: readonly string[]): void {
    for (const change of changes) appendLog(join(this.dir, 'accepted.log'), { time: Date.now(), path, change });
  }

  accepted(): Accepted[] {
    return readLog(join(this.dir, 'accepted.log')) as unknown as Accepted[];
  }

  /** Remembers a state that an install prompt described and that Manuel let run. A reset keeps it: it names exact content. */
  approveInstall(print: string): void {
    if (!this.installApproved(print)) appendLog(join(this.dir, 'installs.log'), { time: new Date().toISOString(), print });
  }

  installApproved(print: string): boolean {
    return readLog(join(this.dir, 'installs.log')).some((r) => r.print === print);
  }

  /** Keeps what a prompt describes, for `cli install <id>`. Returns the id. */
  keepList(text: string): string {
    const id = createHash('sha256').update(text).digest('hex').slice(0, 10);
    const file = join(this.dir, 'lists', id);
    const tmp = `${file}.${String(process.pid)}.tmp`;
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, file);
    return id;
  }

  list(id: string): string | null {
    if (!LIST_ID.test(id)) return null;
    try {
      return readFileSync(join(this.dir, 'lists', id), 'utf8');
    } catch {
      return null;
    }
  }

  private get warningLog(): string {
    return join(this.dir, 'warnings.log');
  }

  /** Lists a warning until Manuel acknowledges it. The same change of the same file is listed once. */
  warn(rule: string, message: string, change: Change, kind: Pick<Warning, 'config' | 'supply'>): void {
    const id = createHash('sha256').update([rule, change.path, change.print].join('\0')).digest('hex').slice(0, 10);
    if (this.warnings().some((w) => w.id === id)) return;
    appendLog(this.warningLog, { id, time: new Date().toISOString(), message, ...kind });
  }

  /** The warnings that Manuel has not acknowledged, oldest first. */
  warnings(): Warning[] {
    const open = new Map<string, Warning>();
    for (const r of readLog(this.warningLog)) {
      if (typeof r.ack === 'string') open.delete(r.ack);
      else if (typeof r.id === 'string') open.set(r.id, r as unknown as Warning);
    }
    return [...open.values()];
  }

  /** Only cli.ts ack calls it. The log is never rewritten: a hook may be adding to it. */
  acknowledge(id: string): void {
    appendLog(this.warningLog, { ack: id, time: new Date().toISOString() });
  }

  lastReset(): { time: number; state: string } | null {
    return readJson(join(this.dir, 'reset.json')) as { time: number; state: string } | null;
  }

  /**
   * Clears the tripwire and everything that could trip again on what Manuel has looked at.
   * The state goes first: a call still running is then compared with it, not with its snapshot.
   * One whose Claude Code is gone does not run any more, so it is over: what it changed is in that state.
   * Warnings stay: only an acknowledgement clears them.
   */
  reset(state: ProjectState): void {
    this.prepare();
    writeWhole(join(this.dir, 'reset.json'), { time: Date.now(), state: this.saveState(state) });
    for (const c of this.openCalls()) if (ownerGone(c)) this.endCall(c);
    for (const f of names(join(this.dir, 'posts'))) rmSync(join(this.dir, 'posts', f), { force: true });
    for (const f of names(join(this.dir, 'sessions'))) if (f.endsWith('.seen.json')) rmSync(join(this.dir, 'sessions', f), { force: true });
    rmSync(join(this.dir, 'accepted.log'), { force: true });
    for (const f of this.tripFiles) rmSync(f, { force: true });
  }

  /** Deletes what no call can still need. */
  cleanUp(): void {
    for (const c of this.calls()) {
      try {
        if (c.ended === true && Date.now() - statSync(this.callFile(c.id)).mtimeMs > KEEP_ENDED_MS) this.dropCall(c.id);
      } catch {
        // another call deleted it
      }
    }
    for (const [name, keep] of [['calls', KEEP_CALLS_MS], ['states', KEEP_CALLS_MS + DAY_MS], ['lists', KEEP_CALLS_MS], ['sessions', KEEP_SESSIONS_MS], ['fetched', DAY_MS]] as const) {
      for (const f of names(join(this.dir, name))) {
        const path = join(this.dir, name, f);
        try {
          if (Date.now() - statSync(path).mtimeMs <= keep) continue;
          // A session that starts after a long break is compared with the last state.
          if (name === 'states' && f === this.lastSeen()?.state) continue;
          rmSync(path, { recursive: true, force: true });
        } catch {
          // another call deleted it
        }
      }
    }
  }

  // --- for the tests: marks and snapshots with another age ---

  backdatePost(id: string, ms: number, otherBoot: boolean): void {
    this.prepare();
    writeWhole(this.postFile(id), { id, boot: otherBoot ? 'another-boot' : bootId(), start: now() - ms, pid: 2 ** 22 + 1 });
  }

  backdateCall(id: string, ms: number): void {
    const call = this.loadCall(id);
    if (call === null) throw new Error(`no snapshot for ${id}`);
    const then = Date.now() - ms;
    this.saveCall({ ...call, time: then });
    utimesSync(this.callFile(id), new Date(then), new Date(then));
  }
}

/** True unless the file is surely not there: a tripwire that cannot be looked at counts as set. */
function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'ENAMETOOLONG';
  }
}

/** The stores of a project folder: its own path, and other spellings of it (through a link). */
export function storesFor(stateDir: string, projectDir: string): Store[] {
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const dirs = new Set([projectDir]);
  const base = join(stateDir, 'agency-guard');
  for (const name of names(base)) {
    try {
      const p = readFileSync(join(base, name, 'project'), 'utf8');
      if (real(p) === real(projectDir)) dirs.add(p);
    } catch {
      // not a project folder
    }
  }
  return [...dirs].map((d) => new Store(stateDir, d));
}
