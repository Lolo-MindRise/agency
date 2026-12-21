// Per-session state, outside the repo: denial counts (G-R2-repeat) and the files the
// agent created in this session (G-N3-untracked). The sandbox keeps Bash from writing
// here; the guard itself runs as a hook, outside the sandbox.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
export class SessionState {
    file;
    denials = {};
    created = new Set();
    dirty = false;
    constructor(stateDir, projectDir, sessionId) {
        const project = createHash('sha256').update(projectDir).digest('hex').slice(0, 16);
        const session = sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120) || 'unknown';
        this.file = join(stateDir, 'agency-guard', project, `${session}.json`);
        try {
            const raw = JSON.parse(readFileSync(this.file, 'utf8'));
            if (typeof raw.denials === 'object' && raw.denials !== null) {
                for (const [k, v] of Object.entries(raw.denials))
                    if (typeof v === 'number')
                        this.denials[k] = v;
            }
            if (Array.isArray(raw.created))
                for (const p of raw.created)
                    if (typeof p === 'string')
                        this.created.add(p);
        }
        catch {
            // no state yet, or unreadable: start empty
        }
    }
    lockedBy(limit) {
        for (const [req, n] of Object.entries(this.denials))
            if (n >= limit)
                return req;
        return null;
    }
    addDenial(requirement) {
        this.denials[requirement] = (this.denials[requirement] ?? 0) + 1;
        this.dirty = true;
    }
    addCreated(path) {
        if (!this.created.has(path)) {
            this.created.add(path);
            this.dirty = true;
        }
    }
    /** True if the agent created this path, or a folder above it, in this session. */
    wasCreated(path) {
        for (let p = path;; p = dirname(p)) {
            if (this.created.has(p))
                return true;
            if (dirname(p) === p)
                return false;
        }
    }
    save() {
        if (!this.dirty)
            return;
        try {
            mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
            const tmp = `${this.file}.${String(process.pid)}.tmp`;
            const data = { denials: this.denials, created: [...this.created].slice(-5000) };
            writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
            renameSync(tmp, this.file);
        }
        catch {
            // Best effort: each call is still judged on its own; only the session memory is lost.
        }
    }
}
export function isUnder(path, dir) {
    return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}
