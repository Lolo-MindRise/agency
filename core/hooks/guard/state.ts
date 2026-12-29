// Per-session state, outside the repo: denial counts (G-R2-repeat), the files the agent
// created in this session (G-N3-untracked) and whether it started a background process
// (G-PC-background). It is a log that hooks only append to: parallel agents share the
// session, and rewriting one file would lose what another hook has just recorded.
import { join, dirname, sep } from 'node:path';
import { appendLog, readLog, safeName, type Store } from './post/store.ts';

export class SessionState {
  readonly file: string;
  private readonly denials = new Map<string, number>();
  private readonly created = new Set<string>();
  /** What this call would create. The post-check records it once it exists (B1). */
  readonly creates = new Set<string>();
  /** True once the session has started a process that outlives its call. */
  background = false;

  constructor(store: Store, sessionId: string) {
    this.file = join(store.dir, 'sessions', `${safeName(sessionId)}.log`);
    for (const r of readLog(this.file)) {
      if (typeof r.deny === 'string') this.denials.set(r.deny, (this.denials.get(r.deny) ?? 0) + 1);
      else if (typeof r.created === 'string') this.created.add(r.created);
      else if (r.background !== undefined) this.background = true;
      else if (r.unlock === true) this.denials.clear();
    }
  }

  lockedBy(limit: number): string | null {
    for (const [req, n] of this.denials) if (n >= limit) return req;
    return null;
  }

  addDenial(requirement: string): void {
    this.record({ deny: requirement });
  }

  /** Notes that this call would create the path. */
  addCreated(path: string): void {
    this.creates.add(path);
  }

  /** Records a path that the agent has created. */
  recordCreated(path: string): void {
    if (!this.created.has(path)) this.record({ created: path });
  }

  /** Throws when it cannot: without this record, what the process changes later would only warn. */
  recordBackground(id: string): void {
    appendLog(this.file, { background: id });
  }

  /** Ends the repeat lock; only cli.ts reset calls it. */
  unlock(): void {
    appendLog(this.file, { unlock: true });
  }

  /** True if the agent created this path, or a folder above it, in this session. */
  wasCreated(path: string): boolean {
    for (let p = path; ; p = dirname(p)) {
      if (this.created.has(p) || this.creates.has(p)) return true;
      if (dirname(p) === p) return false;
    }
  }

  private record(r: unknown): void {
    try {
      appendLog(this.file, r);
    } catch {
      // Best effort: each call is still judged on its own; only the session memory is lost.
    }
  }
}

export function isUnder(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}
