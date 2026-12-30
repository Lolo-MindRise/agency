// Per-session state, outside the repo: denial counts (G-R2-repeat), the files the agent
// created in this session (G-N3-untracked) and whether it started a background process
// (G-PC-background). It is a log that hooks only append to: parallel agents share the
// session, and rewriting one file would lose what another hook has just recorded.
import { join, dirname, sep } from 'node:path';
import { appendLog, readLog, safeName } from "./post/store.js";
export class SessionState {
    file;
    denials = new Map();
    created = new Set();
    /** What this call would create. The post-check records it once it exists (B1). */
    creates = new Set();
    /** True once the session has started a process that outlives its call. */
    background = false;
    constructor(store, sessionId) {
        this.file = join(store.dir, 'sessions', `${safeName(sessionId)}.log`);
        for (const r of readLog(this.file)) {
            if (typeof r.deny === 'string')
                this.denials.set(r.deny, (this.denials.get(r.deny) ?? 0) + 1);
            else if (typeof r.created === 'string')
                this.created.add(r.created);
            else if (r.background !== undefined)
                this.background = true;
            else if (r.unlock === true)
                this.denials.clear();
        }
    }
    lockedBy(limit) {
        for (const [req, n] of this.denials)
            if (n >= limit)
                return req;
        return null;
    }
    addDenial(requirement) {
        this.record({ deny: requirement });
    }
    /** Notes that this call would create the path. */
    addCreated(path) {
        this.creates.add(path);
    }
    /** Records a path that the agent has created. */
    recordCreated(path) {
        if (!this.created.has(path))
            this.record({ created: path });
    }
    /** Throws when it cannot: without this record, what the process changes later would only warn. */
    recordBackground(id) {
        appendLog(this.file, { background: id });
    }
    /** Ends the repeat lock; only cli.ts reset calls it. */
    unlock() {
        appendLog(this.file, { unlock: true });
    }
    /** True if the agent created this path, or a folder above it, in this session. */
    wasCreated(path) {
        for (let p = path;; p = dirname(p)) {
            if (this.created.has(p) || this.creates.has(p))
                return true;
            if (dirname(p) === p)
                return false;
        }
    }
    record(r) {
        try {
            appendLog(this.file, r);
        }
        catch {
            // Best effort: each call is still judged on its own; only the session memory is lost.
        }
    }
}
export function isUnder(path, dir) {
    return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}
