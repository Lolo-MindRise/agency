// Read-only git queries, cached for the length of one guard call.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
const GIT_TIMEOUT_MS = 5000;
const noRepository = (_status, stderr) => stderr.includes('not a git repository');
export class Git {
    /** What went wrong with the first git call that gave no answer, or null. */
    failure = null;
    timedOut = false;
    env;
    tops = new Map();
    heads = new Map();
    refsCache = new Map();
    configs = new Map();
    worktrees = null;
    constructor(env) {
        this.env = { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
        for (const k of Object.keys(this.env)) {
            if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|CONFIG|CONFIG_.*|NAMESPACE|EXEC_PATH|CEILING_DIRECTORIES|COMMON_DIR)$/.test(k))
                delete this.env[k];
        }
    }
    /**
     * Runs git and returns its output, or null when it fails. `answer` recognises the
     * failures that are an answer (no repository here, HEAD is detached). Any other one is
     * kept in `failure`, and the call asks (see runRules): the rules read null as "nothing
     * there", which must never come from a git that did not work.
     */
    run(cwd, args, answer) {
        // One timeout is enough: more of them could outlast the hook's own limit.
        if (this.timedOut)
            return null;
        try {
            return execFileSync('git', args, {
                cwd,
                env: this.env,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
                timeout: GIT_TIMEOUT_MS,
                maxBuffer: 16 * 1024 * 1024,
            });
        }
        catch (e) {
            const err = e;
            const stderr = err.stderr ?? '';
            if (typeof err.status === 'number' && answer?.(err.status, stderr) === true)
                return null;
            this.timedOut = err.code === 'ETIMEDOUT';
            const why = this.timedOut
                ? `took more than ${String(GIT_TIMEOUT_MS / 1000)} seconds`
                : (stderr.trim().split('\n')[0] ?? '').slice(0, 160) || `failed (${err.code ?? err.signal ?? `exit ${String(err.status)}`})`;
            this.failure ??= `git ${args[0] ?? ''}: ${why}`;
            return null;
        }
    }
    /**
     * The content of files in commits, by `<commit>:<path>`; null for one that is not there.
     * Only good enough for a warning: a program can change refs and objects. See post/github.ts.
     */
    blobs(root, names) {
        const out = new Map(names.map((n) => [n, null]));
        let data;
        try {
            data = execFileSync('git', ['--no-replace-objects', 'cat-file', '--batch'], {
                cwd: root,
                env: this.env,
                input: names.map((n) => `${n}\n`).join(''),
                stdio: ['pipe', 'pipe', 'pipe'],
                timeout: GIT_TIMEOUT_MS,
                maxBuffer: 64 * 1024 * 1024,
            });
        }
        catch {
            this.failure ??= 'git cat-file failed';
            return out;
        }
        let at = 0;
        for (const n of names) {
            const nl = data.indexOf(10, at);
            if (nl < 0)
                break;
            const size = /^[0-9a-f]+ (\w+) (\d+)$/.exec(data.toString('utf8', at, nl));
            at = nl + 1;
            if (size === null)
                continue; // "<name> missing"
            const end = at + Number(size[2]);
            if (size[1] === 'blob')
                out.set(n, data.subarray(at, end));
            at = end + 1;
        }
        return out;
    }
    hasCommit(root, name) {
        return this.run(root, ['rev-parse', '--verify', '-q', `${name}^{commit}`], () => true) !== null;
    }
    /** The checkout (main repo or worktree) that contains dir, or null. */
    toplevel(dir) {
        let d = dir;
        while (!existsSync(d) && dirname(d) !== d)
            d = dirname(d);
        const cached = this.tops.get(d);
        if (cached !== undefined)
            return cached;
        const out = this.run(d, ['rev-parse', '--show-toplevel'], noRepository);
        const top = out === null ? null : out.trim() || null;
        this.tops.set(d, top);
        return top;
    }
    /** The branch checked out in root, or null when HEAD is detached or unknown. */
    headBranch(root) {
        const cached = this.heads.get(root);
        if (cached !== undefined)
            return cached;
        // With -q, exit 1 and no message mean that HEAD is detached.
        const out = this.run(root, ['symbolic-ref', '-q', '--short', 'HEAD'], (status, stderr) => status === 1 && stderr.trim() === '');
        const b = out === null ? null : out.trim() || null;
        this.heads.set(root, b);
        return b;
    }
    refs(root) {
        const cached = this.refsCache.get(root);
        if (cached !== undefined)
            return cached;
        const out = this.run(root, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/tags']) ?? '';
        const r = { heads: new Set(), tags: new Set() };
        for (const line of out.split('\n')) {
            if (line.startsWith('refs/heads/'))
                r.heads.add(line.slice(11));
            else if (line.startsWith('refs/tags/'))
                r.tags.add(line.slice(10));
        }
        this.refsCache.set(root, r);
        return r;
    }
    /** All config values, keys lower-cased except the subsection part. */
    config(root) {
        const cached = this.configs.get(root);
        if (cached !== undefined)
            return cached;
        const out = this.run(root, ['config', '--list', '-z']) ?? '';
        const map = new Map();
        for (const entry of out.split('\0')) {
            if (entry === '')
                continue;
            const nl = entry.indexOf('\n');
            const rawKey = nl < 0 ? entry : entry.slice(0, nl);
            const value = nl < 0 ? '' : entry.slice(nl + 1);
            const key = normalizeKey(rawKey);
            const list = map.get(key) ?? [];
            list.push(value);
            map.set(key, list);
        }
        this.configs.set(root, map);
        return map;
    }
    upstream(root, branch) {
        const cfg = this.config(root);
        const remote = cfg.get(`branch.${branch}.remote`)?.at(-1);
        const merge = cfg.get(`branch.${branch}.merge`)?.at(-1);
        if (remote === undefined || merge === undefined)
            return null;
        return { remote, branch: merge.replace(/^refs\/heads\//, '') };
    }
    /** Roots of every checkout of the project: the main one and its worktrees. */
    worktreeRoots(projectDir) {
        if (this.worktrees !== null)
            return this.worktrees;
        const out = this.run(projectDir, ['worktree', 'list', '--porcelain'], noRepository) ?? '';
        const roots = [projectDir];
        for (const line of out.split('\n')) {
            if (line.startsWith('worktree ')) {
                const p = line.slice(9);
                if (isAbsolute(p) && !roots.includes(p))
                    roots.push(p);
            }
        }
        this.worktrees = roots;
        return roots;
    }
    /** Untracked (??) and ignored (!!) entries at or below the given paths of root. */
    status(root, rels) {
        const specs = rels.map((r) => `:(literal)${r === '' ? '.' : r}`);
        const out = this.run(root, ['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=all', '--', ...specs]);
        if (out === null)
            return [{ rel: rels[0] ?? '', code: '??' }];
        const entries = [];
        for (const item of out.split('\0')) {
            const code = item.slice(0, 2);
            if (code === '??' || code === '!!')
                entries.push({ rel: item.slice(3), code });
        }
        return entries;
    }
}
export function normalizeKey(key) {
    const first = key.indexOf('.');
    const last = key.lastIndexOf('.');
    if (first < 0)
        return key.toLowerCase();
    if (first === last)
        return key.toLowerCase();
    return `${key.slice(0, first).toLowerCase()}.${key.slice(first + 1, last)}.${key.slice(last + 1).toLowerCase()}`;
}
export function joinRoot(root, rel) {
    return rel === '' ? root : join(root, rel);
}
