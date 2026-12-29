// The checks around a tool call: the tripwire, post-checks that hung, changes between calls,
// the snapshot before a call and the comparison after it (plan 0003, A1 and A2).
import { existsSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { loadConfig } from '../config.ts';
import { Git } from '../git.ts';
import { READ_TOOLS } from '../rules/index.ts';
import { requirementOf } from '../rules/registry.ts';
import { isUnder, SessionState } from '../state.ts';
import type { Finding, GuardEnv } from '../types.ts';
import { compare, type Judged } from './compare.ts';
import { collect, usable, type ProjectState } from './snapshot.ts';
import { POST_TIMEOUT_MS, stateDirOf, Store, type Call } from './store.ts';

/**
 * Tools with no snapshot. A subagent's own calls are checked, and an approved change in one
 * of them would trip its parent (D19). The others only wait for Manuel, for as long as it
 * takes, and he may change the settings meanwhile: the next call compares that instead.
 */
const NOT_COMPARED: ReadonlySet<string> = new Set([...READ_TOOLS, 'Agent', 'Task', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode']);

/** Waits before a trip is believed: git or an editor may be halfway through writing the files. */
const SETTLE_MS = [100, 300, 600];

type Keep = (list: Finding[]) => Finding[];

/** How to run the guard's own cli, by a path that exists where this guard is. */
export function cliCommand(projectDir: string): string {
  const here = import.meta.filename;
  const cli = join(import.meta.dirname, '..', here.endsWith('.ts') ? 'cli.ts' : 'cli.js');
  return `node ${isUnder(cli, projectDir) ? relative(projectDir, cli) : cli}`;
}

export function label(f: Finding): string {
  return `[guard ${f.rule} / ${requirementOf(f.rule)}] ${f.message}`;
}

function resetHint(projectDir: string): string {
  const cli = cliCommand(projectDir);
  return `Stop and tell Manuel. Until he looks at it, every agent of this project may only read. In his own terminal: \`${cli} status\`, and then \`${cli} reset\`.`;
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function branchesOf(projectDir: string): string[] {
  const loaded = loadConfig(projectDir);
  const plain = loaded.ok ? loaded.config.protectedBranches.filter((b) => !/[*?]/.test(b)) : [];
  return plain.length > 0 ? plain : ['main'];
}

export class Checks {
  readonly store: Store;
  private readonly env: GuardEnv;
  private readonly keep: Keep;
  /** The state now, once something has read it. */
  private state: ProjectState | null = null;

  constructor(env: GuardEnv, keep: Keep) {
    this.env = env;
    this.keep = keep;
    this.store = new Store(env.stateDir, env.projectDir);
  }

  /** G-PC-tripwire: nothing but reads while the tripwire is set. */
  tripwire(): Finding[] {
    if (!this.store.tripped()) return [];
    const why = this.store.trips().map((t) => t.text.split('\n')[0]).join(' ').slice(0, 1200);
    return this.keep([{ rule: 'G-PC-tripwire', decision: 'deny', message: `the project's tripwire is set: ${why} ${resetHint(this.env.projectDir)}` }]);
  }

  /** Sets the tripwire if any finding asks for it, before anything is answered. */
  private settle(findings: Finding[], session: string, id: string): Finding[] {
    const kept = this.keep(findings);
    const trips = kept.filter((f) => f.decision === 'trip');
    if (trips.length > 0) this.store.trip({ reason: trips.map(label).join('\n'), session, toolUseId: id });
    for (const f of kept) if (f.decision === 'warn' && f.to !== 'claude') this.store.warn(label(f));
    return kept.map((f) => (f.decision === 'trip' ? { ...f, message: `${f.message}. ${resetHint(this.env.projectDir)}` } : f));
  }

  /** Compares with an earlier state, and looks again for a second before it lets anything trip. */
  private judge(before: ProjectState, since: number, call: Call | null, trips: (j: Judged) => boolean): Judged {
    for (let k = 0; ; k++) {
      this.state = collect(this.env.projectDir, before);
      const git = new Git(this.env.env);
      const judged = compare(before, this.state, { store: this.store, git, branches: branchesOf(this.env.projectDir), call, since });
      const wait = SETTLE_MS[k];
      if (wait === undefined || !trips(judged)) return judged;
      sleep(wait);
    }
  }

  /** Before every call but reads: post-checks that hung (D16), and what changed since the last check. */
  beforeCall(session: string, id: string, state: SessionState): Finding[] {
    this.store.prepare();
    this.store.cleanUp();
    const findings: Finding[] = [];
    for (const m of this.store.marks()) {
      const hung = Store.hung(m);
      if (hung === null) this.store.endPost(m.id); // from before a restart
      else if (hung) {
        findings.push({
          rule: 'G-PC-hung',
          decision: 'trip',
          message: `the post-check of call ${m.id} started and did not finish within its ${String(POST_TIMEOUT_MS / 1000)} seconds, so nobody knows what that call changed`,
        });
      }
    }
    const seen = this.store.seen(session);
    const before = seen === null ? null : usable(this.store.loadState(seen.state));
    if (seen === null || before === null) this.state = collect(this.env.projectDir);
    else {
      const bad = (j: Judged): boolean => state.background && j.findings.some((f) => f.decision === 'trip');
      for (const f of this.judge(before, seen.time, null, bad).findings) {
        if (f.decision !== 'trip') findings.push(f);
        else if (state.background) {
          findings.push({ rule: 'G-PC-background', decision: 'trip', message: `${f.message}. It changed between calls, and this session has started a background process, which may have done it` });
        } else findings.push({ ...f, decision: 'warn', message: `${f.message}. It changed between calls: if Manuel did it, all is well; if not, stop and tell him` });
      }
    }
    return this.settle(findings, session, id);
  }

  /** Saves the snapshot of a call that may run. Throws when it cannot: the wrapper then blocks the call. */
  saveCall(call: Omit<Call, 'state' | 'time'>): void {
    if (NOT_COMPARED.has(call.tool)) return;
    const state = this.store.saveState(this.state ?? collect(this.env.projectDir));
    this.store.saveCall({ ...call, time: Date.now(), state });
  }

  saveSeen(session: string): void {
    if (this.state !== null) this.store.saveSeen(session, this.store.saveState(this.state));
  }

  /** The state before a call. After a reset it is the state Manuel looked at, if that is later. */
  private stateBefore(call: { time: number; state: string }): { time: number; state: ProjectState } | null {
    const reset = this.store.lastReset();
    const from = reset !== null && reset.time > call.time ? reset : call;
    const state = usable(this.store.loadState(from.state));
    return state === null ? null : { time: from.time, state };
  }

  /** After a call: PostToolUse and PostToolUseFailure. */
  afterCall(p: Record<string, unknown>): Finding[] {
    const failed = p.hook_event_name === 'PostToolUseFailure';
    const tool = p.tool_name as string;
    const id = p.tool_use_id as string;
    const session = p.session_id as string;
    if (READ_TOOLS.has(tool)) return [];
    if (NOT_COMPARED.has(tool)) return this.tripwire();
    this.store.prepare();
    this.store.startPost(id);
    const state = new SessionState(this.store, session);
    const response = p.tool_response;
    const task = typeof response === 'object' && response !== null ? (response as Record<string, unknown>).backgroundTaskId : undefined;
    if (task !== undefined && task !== null && task !== '') state.recordBackground(typeof task === 'string' ? task : id);
    const call = this.store.loadCall(id);
    // A Write that failed did not create the file; a command may have, and failed later.
    if (call !== null && !(failed && call.own !== null)) for (const path of call.creates) if (existsSync(path)) state.recordCreated(path);
    let findings = this.tripwire();
    if (findings.length === 0) {
      const before = call === null ? null : this.stateBefore(call);
      if (call === null || before === null) {
        findings = this.settle([{ rule: 'G-FC-post', decision: 'trip', message: `there is no snapshot from before this ${tool} call, so nobody knows what it changed` }], session, id);
      } else {
        const judged = this.judge(before.state, before.time, call, (j) => j.findings.some((f) => f.decision === 'trip'));
        for (const a of judged.approved) this.store.accept(a.path, a.changes);
        findings = this.settle(judged.findings, session, id);
        this.saveSeen(session);
      }
    }
    this.store.dropCall(id);
    this.store.endPost(id);
    return findings;
  }

  /** After Esc, which fires no post event: the open calls of that prompt are compared at once (D16). */
  afterInterrupt(session: string, prompt: string | null): Finding[] {
    if (this.store.tripped()) return [];
    this.store.prepare();
    const findings: Finding[] = [];
    const open = this.store.openCalls().filter((c) => c.session === session && c.prompt === prompt);
    for (const call of open) {
      // A call that asked may never have run: Manuel can refuse it, change a setting and go on.
      // What an earlier check has already reported to him does not count again.
      const seen = call.asked.length > 0 ? this.store.seen(session) : null;
      const before = this.stateBefore(seen !== null && seen.time > call.time ? seen : call);
      if (before === null) {
        findings.push({ rule: 'G-FC-post', decision: 'trip', message: `the snapshot from before the ${call.tool} call that was interrupted cannot be read` });
      } else findings.push(...this.judge(before.state, before.time, call, (j) => j.findings.some((f) => f.decision === 'trip')).findings);
    }
    for (const m of this.store.marks()) if (open.some((c) => c.id === m.id) && !Store.alive(m)) this.store.endPost(m.id);
    const unique = findings.filter((f, i) => findings.findIndex((g) => g.rule === f.rule && g.message === f.message) === i);
    const out = this.settle(unique, session, open[0]?.id ?? '');
    this.saveSeen(session);
    return out;
  }
}

/** The fields the post-check relies on; returns an error message or null. */
export function badPost(p: Record<string, unknown>): string | null {
  const event = p.hook_event_name;
  if (event !== 'PostToolUse' && event !== 'PostToolUseFailure' && event !== 'Interrupt') return `hook_event_name is ${JSON.stringify(event)}, not a post event`;
  if (typeof p.session_id !== 'string' || p.session_id === '') return 'session_id is missing';
  if (event === 'Interrupt') return null;
  if (typeof p.tool_name !== 'string' || p.tool_name === '') return 'tool_name is missing';
  if (typeof p.tool_use_id !== 'string' || p.tool_use_id === '') return 'tool_use_id is missing';
  return null;
}

/** Sets the tripwire for a post event that cannot be read (G-FC-post). */
export function tripOnInput(env: GuardEnv, keep: Keep, why: string): Finding[] {
  const store = new Store(env.stateDir, env.projectDir);
  const kept = keep([{ rule: 'G-FC-post', decision: 'trip', message: `${why}, so the post-check cannot tell what the call changed` }]);
  for (const f of kept) store.trip({ reason: label(f), session: '', toolUseId: '' });
  return kept.map((f) => ({ ...f, message: `${f.message}. ${resetHint(env.projectDir)}` }));
}

/** The guard's surroundings, or null when the hook's environment does not say where they are. */
export function envOf(processEnv: NodeJS.ProcessEnv): GuardEnv | null {
  const home = processEnv.HOME ?? '';
  const projectDir = processEnv.CLAUDE_PROJECT_DIR ?? '';
  return isAbsolute(home) && isAbsolute(projectDir) ? { home, projectDir, stateDir: stateDirOf(processEnv, home), env: processEnv } : null;
}
