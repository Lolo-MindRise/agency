// What a branch has on GitHub, for the post-check. A program inside the project can write
// almost all of .git, so nothing there says what main is: not origin/main, not the URL of
// origin, and not the content that git shows for an object. The proof is a chain instead:
//
//   1. The repository's name comes from guard.json as it was before the change.
//   2. GitHub itself says which commit the branch is at. The question goes to a fixed HTTPS
//      address, outside the repository and with every git setting switched off, so no
//      url.insteadOf, proxy command or other option can send it elsewhere.
//   3. From that commit down to the file, the guard computes the hash of every object it
//      reads. An object with other content does not have the name that leads to it.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ASK_MS = 3000;
const FETCH_MS = 8000;
const NETWORK_MS = 11_000;
const READ_MS = 5000;
/** How long an earlier answer can confirm a match. When it does not, the guard asks again. */
const RECENT_MS = 600_000;
/** All that git gets from the hook's environment. A proxy cannot answer for GitHub: TLS shows it. */
const KEPT = ['PATH', 'HOME', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY', 'no_proxy', 'NO_PROXY'];

interface GitObject {
  type: string;
  data: Buffer;
}

interface Recent {
  url: string;
  heads: Record<string, { commit: string; time: number }>;
}

export class GitHub {
  private readonly url: string | null;
  private readonly env: NodeJS.ProcessEnv;
  private readonly projectDir: string;
  private readonly dir: string;
  private readonly heads = new Map<string, string | null>();
  private readonly objects = new Map<string, GitObject | null>();
  /** Branches for which GitHub, or a part of its commit, could not be reached. */
  private readonly failed = new Set<string>();
  /** A folder for each commit that this repository does not have; null when that did not work. */
  private readonly fetched = new Map<string, string | null>();
  /** What is left of the time for the network: the hook itself is stopped after 20 seconds. */
  private left = NETWORK_MS;

  /** repo is owner/name, or null when the guard cannot trust that name: then nothing matches. */
  constructor(processEnv: NodeJS.ProcessEnv, projectDir: string, repo: string | null, stateDir: string) {
    this.url = repo === null ? null : `https://github.com/${repo}.git`;
    this.projectDir = projectDir;
    this.dir = stateDir;
    this.env = {
      LANG: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: 'https',
      GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
    };
    for (const k of KEPT) if (processEnv[k] !== undefined) this.env[k] = processEnv[k];
  }

  /**
   * The file in the branch on GitHub, or null when the branch does not have it: first as
   * GitHub answered in the last minutes, and then, if the caller goes on, as it answers now.
   */
  *versions(branch: string, rel: string): Generator<Buffer | null> {
    if (this.url === null) return;
    const known = this.known(branch);
    if (known !== null) {
      const content = this.read(known, rel);
      if (content !== undefined) yield content;
    }
    const now = this.head(branch);
    if (now === null) this.failed.add(branch);
    else if (now !== known) {
      const content = this.read(now, rel);
      if (content === undefined) this.failed.add(branch);
      else yield content;
    }
  }

  /**
   * The same for many files: for each of the two commits, a way to read its files. `mine` is
   * the file as it is here; when the commit has exactly that, it is not read again. The
   * reader gives null for a file that is not there and undefined for one that cannot be read.
   */
  *commits(branch: string): Generator<(rel: string, mine: Buffer | null) => Buffer | null | undefined> {
    if (this.url === null) return;
    const known = this.known(branch);
    if (known !== null) yield (rel, mine) => this.read(known, rel, mine);
    const now = this.head(branch);
    if (now !== null && now !== known) yield (rel, mine) => this.read(now, rel, mine);
  }

  /** False when the guard does not know which repository to ask about. */
  get trusted(): boolean {
    return this.url !== null;
  }

  /** The commit that GitHub named in the last minutes. */
  private known(branch: string): string | null {
    const recent = this.recent()?.heads[branch];
    return recent !== undefined && Date.now() - recent.time < RECENT_MS ? recent.commit : null;
  }

  /** True when versions() could not learn what the branch has. */
  unreachable(branch: string): boolean {
    return this.failed.has(branch);
  }

  private git(cwd: string, args: readonly string[], timeout: number, input = ''): Buffer | null {
    try {
      return execFileSync('git', args, { cwd, env: this.env, input, stdio: ['pipe', 'pipe', 'ignore'], timeout, maxBuffer: 64 * 1024 * 1024 });
    } catch {
      return null;
    }
  }

  /** A git command that talks to GitHub, within what is left of the time. */
  private ask(cwd: string, args: readonly string[], timeout: number): Buffer | null {
    if (this.left < 100) return null;
    const start = Date.now();
    const out = this.git(cwd, args, Math.min(timeout, this.left));
    this.left -= Date.now() - start;
    return out;
  }

  private recent(): Recent | null {
    try {
      const v = JSON.parse(readFileSync(join(this.dir, 'github.json'), 'utf8')) as Recent;
      return v.url === this.url ? v : null;
    } catch {
      return null;
    }
  }

  /** The commit that the branch is at. Asked in /, where no repository's settings apply. */
  private head(branch: string): string | null {
    const cached = this.heads.get(branch);
    if (cached !== undefined) return cached;
    const ref = `refs/heads/${branch}`;
    const answer = this.ask('/', ['ls-remote', this.url ?? '', ref], ASK_MS)?.toString('utf8') ?? '';
    const line = answer.split('\n').map((l) => l.split('\t')).find((l) => l[1] === ref);
    const commit = /^([0-9a-f]{40}|[0-9a-f]{64})$/.exec(line?.[0] ?? '')?.[0] ?? null;
    this.heads.set(branch, commit);
    if (commit !== null) {
      const file = join(this.dir, 'github.json');
      const tmp = `${file}.${String(process.pid)}.tmp`;
      try {
        writeFileSync(tmp, JSON.stringify({ url: this.url, heads: { ...this.recent()?.heads, [branch]: { commit, time: Date.now() } } }), { mode: 0o600 });
        renameSync(tmp, file);
      } catch {
        // Only a saving: the next call asks again.
      }
    }
    return commit;
  }

  /** A file of a commit; null when the commit does not have it, undefined when it cannot be read. */
  private read(commit: string, rel: string, mine: Buffer | null = null): Buffer | null | undefined {
    let id = /^tree ([0-9a-f]+)\n/.exec(this.object(commit, commit)?.data.toString('latin1') ?? '')?.[1];
    if (id === undefined) return undefined;
    const names = rel.split('/');
    for (const [k, name] of names.entries()) {
      const tree = this.object(id, commit);
      if (tree?.type !== 'tree') return undefined;
      const entry = entryOf(tree.data, name, id.length / 2);
      if (entry === null) return null;
      const last = k === names.length - 1;
      // A folder, a link or a submodule where a file should be is not that file.
      if (last ? !entry.mode.startsWith('100') : entry.mode !== '40000') return null;
      id = entry.id;
    }
    if (mine !== null && nameOf('blob', mine, id.length) === id) return mine;
    const blob = this.object(id, commit);
    return blob?.type === 'blob' ? blob.data : undefined;
  }

  /** An object whose content has the hash that names it: from this repository, or else from GitHub. */
  private object(id: string, commit: string): GitObject | null {
    const cached = this.objects.get(id);
    if (cached !== undefined) return cached;
    const found = this.objectIn(this.projectDir, id) ?? this.objectIn(this.fetch(commit), id);
    this.objects.set(id, found);
    return found;
  }

  private objectIn(repo: string | null, id: string): GitObject | null {
    if (repo === null) return null;
    const out = this.git(repo, ['cat-file', '--batch'], READ_MS, `${id}\n`);
    const nl = out?.indexOf(10) ?? -1;
    if (out === null || nl < 0) return null;
    const head = /^[0-9a-f]+ (\w+) (\d+)$/.exec(out.toString('latin1', 0, nl));
    const type = head?.[1];
    if (type === undefined) return null; // "<id> missing"
    const data = out.subarray(nl + 1, nl + 1 + Number(head?.[2]));
    return nameOf(type, data, id.length) === id ? { type, data } : null;
  }

  /** Fetches the commit, without its history, into a folder of the guard's own. */
  private fetch(commit: string): string | null {
    const known = this.fetched.get(commit);
    if (known !== undefined) return known;
    let made: string | null = null;
    try {
      const base = join(this.dir, 'fetched');
      mkdirSync(base, { recursive: true, mode: 0o700 });
      const dir = mkdtempSync(join(base, 'main-'));
      process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
      const ready = this.git(dir, ['init', '-q', '--bare', '--template=', '.'], READ_MS) !== null;
      if (ready && this.ask(dir, ['fetch', '-q', '--no-tags', '--depth=1', this.url ?? '', commit], FETCH_MS) !== null) made = dir;
    } catch {
      // Not reachable: the caller learns it from the missing object.
    }
    this.fetched.set(commit, made);
    return made;
  }
}

/** The id that git gives an object: a hash of its content, in a repository with ids of this length. */
function nameOf(type: string, data: Buffer, idLength: number): string {
  return createHash(idLength === 64 ? 'sha256' : 'sha1').update(`${type} ${String(data.length)}\0`).update(data).digest('hex');
}

/** One entry of a raw tree object: `<mode> <name>\0<id>`, repeated. */
function entryOf(tree: Buffer, name: string, idBytes: number): { mode: string; id: string } | null {
  for (let at = 0; at < tree.length; ) {
    const space = tree.indexOf(32, at);
    const zero = tree.indexOf(0, space);
    if (space < 0 || zero < 0) return null;
    const end = zero + 1 + idBytes;
    if (tree.toString('utf8', space + 1, zero) === name) return { mode: tree.toString('latin1', at, space), id: tree.toString('hex', zero + 1, end) };
    at = end;
  }
  return null;
}
