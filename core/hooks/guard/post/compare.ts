// Judges what changed between two states of the project (plan 0003, A1). A false trip stops
// every agent, so each ordinary cause of a change has its own way out here, and a case in
// tests/guard/cases/pc.json or n2.json.
import { readFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import type { Git } from '../git.ts';
import { VERSION_FIELDS } from '../rules/edits.ts';
import { difference } from '../rules/settings.ts';
import { isUnder } from '../state.ts';
import type { Change, Finding } from '../types.ts';
import type { GitHub } from './github.ts';
import {
  commonGitDir, entriesOf, hash, isCheckout, LOCAL_SETTINGS, localLines, sameContent, settingOf, type ProjectState, type Supply,
} from './snapshot.ts';
import type { Call, Store } from './store.ts';

/** The rules that ask Manuel before packageManager, engines or devEngines change. */
const VERSION_ASKS: ReadonlySet<string> = new Set(['G-R5-dep-fields', 'G-N1-shell-write', 'G-R5-install']);
/** How long the approval of a call that is still open counts for what another call sees. */
const APPROVAL_MS = 3_600_000;

export interface Between {
  store: Store;
  /** What the repository says of itself. A program can change that, so it is only good for a warning. */
  git: Git;
  /** What GitHub has: the only thing that a change can match without one. */
  github: GitHub;
  /** The call that ran in between, or null between calls. */
  call: Call | null;
  /** When `before` was read. */
  since: number;
}

export interface Judged {
  findings: Finding[];
  /** Approved changes to record, so that a call that overlaps this one does not trip on them. */
  approved: { path: string; changes: string[] }[];
}

/** The checkout a path belongs to. */
function rootOf(path: string, states: readonly ProjectState[]): string {
  const roots = states.flatMap((s) => s.roots);
  return roots.filter((r) => isUnder(path, r)).sort((a, b) => b.length - a.length)[0] ?? roots[0] ?? '';
}

export function compare(before: ProjectState, after: ProjectState, how: Between): Judged {
  const main = after.roots[0] ?? '';
  const out: Judged = { findings: [], approved: [] };
  const name = (p: string): string => (isUnder(p, main) ? relative(main, p) : p);
  const add = (rule: string, decision: 'warn' | 'trip', message: string, change: Change): void => {
    out.findings.push({ rule, decision, message, change });
  };
  const branches = before.upstream?.branches ?? [];
  /** False for a worktree that was created or removed in between: none of its files changed. */
  const inBoth = (root: string): boolean => root === main || (before.roots.includes(root) && isCheckout(root));
  const changedIn = (a: Record<string, unknown>, b: Record<string, unknown>): string[] =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter((p) => JSON.stringify(a[p]) !== JSON.stringify(b[p]) && inBoth(rootOf(p, [before, after])))
      .sort();

  // 1. Protected files.
  for (const path of changedIn(before.protected, after.protected)) {
    const root = rootOf(path, [before, after]);
    const was = before.protected[path];
    const is = after.protected[path];
    const what = `${name(path)} ${was === undefined ? 'appeared' : is === undefined ? 'disappeared' : 'changed'}`;
    const change: Change = { path, print: is ?? 'gone' };
    const warn = (why: string): void => add('G-PC-protected', 'warn', `${what}: ${why}.`, change);
    const rel = relative(root, path);
    // Claude Code copies local settings into a new worktree, and a branch brings the files main has.
    if (root !== main && is !== undefined && sameAs(is, join(main, rel))) continue;
    // A worktree's own copy goes with the worktree; below.
    if (basename(path) === LOCAL_SETTINGS && (root === main || is !== undefined)) {
      const { wider, same } = localChange(before, after, path);
      if (wider.length > 0) {
        const list = wider.slice(0, 8).join('; ') + (wider.length > 8 ? `; and ${String(wider.length - 8)} more` : '');
        add('G-PC-permissions', 'trip', `${what} and allows more: ${list}. If Manuel does not want that, he takes it out of the file before the reset`, change);
        continue;
      }
      if (same) continue;
    }
    if (isUnder(path, commonGitDir(main))) {
      add('G-PC-protected', 'trip', `${what}, and agents never change the git config or its hooks`, change);
      continue;
    }
    if (root !== main) {
      if (is === undefined) {
        warn('it is in a worktree, which git may be removing');
        continue;
      }
      const head = how.git.blobs(root, [`HEAD:${rel}`]).get(`HEAD:${rel}`) ?? null;
      if (head !== null && sameContent(is, head)) {
        warn('it is in a worktree and matches its HEAD, as after git switch');
        continue;
      }
    }
    // A file that is gone matches nothing: main never had many of them.
    const branch = is === undefined ? undefined : branches.find((b) => {
      for (const blob of how.github.versions(b, rel)) if (blob !== null && sameContent(is, blob)) return true;
      return false;
    });
    if (branch !== undefined) add('G-PC-protected', 'warn', `${what}: it matches ${branch} on GitHub.`, { ...change, onGitHub: true });
    else add('G-PC-protected', 'trip', `${what}, and only Manuel changes agent settings, hooks and the guard`, change);
  }

  // 2. Supply-chain settings.
  const approvals = how.store.accepted();
  const accepted = approvals.filter((a) => a.time >= how.since);
  for (const path of changedIn(before.supply, after.supply)) judgeSupply(path);

  // 3. Guarded files: they take effect only after Manuel's review, so a change never trips (D17).
  const guarded = changedIn(before.guarded, after.guarded).filter((p) => p !== how.call?.own);
  if (guarded.length > 0) {
    const names = guarded.slice(0, 10).map(name).join(', ') + (guarded.length > 10 ? ` and ${String(guarded.length - 10)} more` : '');
    out.findings.push({
      rule: 'G-PC-guarded',
      decision: 'warn',
      to: 'claude',
      change: { path: guarded.join('\n'), print: guarded.map((p) => after.guarded[p] ?? 'gone').join('\n') },
      message: `${names} changed ${how.call === null ? 'since the last call' : 'while this call ran'}, not by an edit of that file. If your work did not mean to change it, stop and tell Manuel.`,
    });
  }
  return out;

  function judgeSupply(path: string): void {
    const was = before.supply[path];
    const is = after.supply[path];
    const kind = (is ?? was)?.kind ?? 'whole';
    const removed = difference(was?.entries ?? [], is?.entries ?? []).filter((e) => !(is?.entries ?? []).includes(e));
    const added = difference(was?.entries ?? [], is?.entries ?? []).filter((e) => !(was?.entries ?? []).includes(e));
    const changes = [...removed.map((e) => `-${e}`), ...added.map((e) => `+${e}`)];
    let left = changes.filter((c) => !accepted.some((a) => a.path === path && a.change === c));
    if (left.length === 0) return;
    const keys = [...new Set(left.map((c) => settingOf(c.slice(1))))];
    const what = `${name(path)}: ${keys.slice(0, 8).join(', ')}${keys.length > 8 ? ', ...' : ''} changed`;
    const change: Change = { path, print: changes.join('\n') };
    const warn = (why: string): void => add('G-N2-supply-chain', 'warn', `${what}; ${why}.`, change);
    const root = rootOf(path, [before, after]);
    if (root !== main && is === undefined) {
      warn('the file is gone from a worktree, which git may be removing');
      return;
    }
    const rel = relative(root, path);
    /** The changes that this version of the file does not have either. */
    const without = (blob: Buffer | null): string[] => {
      if ((blob === null) !== (is === undefined)) return left;
      const theirs: Supply['entries'] = blob === null ? [] : (entriesOf(kind, blob.toString('utf8')) ?? []);
      return left.filter((c) => theirs.includes(c.slice(1)) !== c.startsWith('+'));
    };
    const notIn = (commit: string): string[] => {
      const key = `${commit}:${rel}`;
      const blob = how.git.blobs(root, [key]).get(key) ?? null;
      // A commit that is not there has no file either.
      return blob === null && !how.git.hasCommit(root, commit) ? left : without(blob);
    };
    for (const b of branches) {
      for (const blob of how.github.versions(b, rel)) {
        left = without(blob);
        if (left.length === 0) return;
      }
    }
    const offline = branches.find((b) => how.github.unreachable(b) && notIn(`refs/remotes/origin/${b}`).length === 0);
    if (offline !== undefined) {
      warn(`it matches origin/${offline} as this repository has it, but GitHub did not answer, so the guard could not confirm it`);
      return;
    }
    if (notIn('HEAD').length === 0) {
      warn('it matches HEAD but not origin/main, as after git switch, merge or restore. Check that the commit is one you know');
      return;
    }
    // A merge that stops on a conflict leaves the other side's values, which HEAD does not have yet.
    const other = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REBASE_HEAD'].find((h) => notIn(h).length === 0);
    if (other !== undefined) {
      warn(`it matches ${other}, the commit that git is bringing in, and not origin/main. Check that the commit is one you know`);
      return;
    }
    // git stash pop brings back an approved edit that is in no commit.
    if (left.every((c) => approvals.some((a) => a.path === path && a.change === c))) {
      warn('Manuel approved the same change earlier, as when git stash pop brings it back');
      return;
    }
    const versions = kind === 'manifest' && left.every((c) => VERSION_FIELDS.includes(settingOf(c.slice(1)).split(/[.[]/)[0] ?? ''));
    const call = how.call;
    if (versions && call !== null && call.asked.some((r) => VERSION_ASKS.has(r)) && (call.own === null || call.own === path)) {
      out.approved.push({ path, changes: left });
      // The guard saw the new value of an edit; of a command it only saw the command.
      if (call.own === null) warn('Manuel approved the command, but the guard could not see the new value beforehand');
      return;
    }
    if (versions && how.store.openCalls().some((c) => c.id !== call?.id && Date.now() - c.time < APPROVAL_MS && c.asked.some((r) => VERSION_ASKS.has(r)))) {
      warn('another call that asked Manuel about it is still open');
      return;
    }
    if (kind === 'manifest' && dirname(path) !== root && (was === undefined || is === undefined)) {
      warn(`a package was ${was === undefined ? 'added' : 'removed'} with its own settings; pnpm takes overrides and the like only from the root`);
      return;
    }
    if (was?.broken === 'unknown') {
      warn('the file could not be read before, so the guard cannot tell what is new');
      return;
    }
    add('G-N2-supply-chain', 'trip', `${what}, and supply-chain settings are Manuel's`, change);
  }
}

/** Settings that allow nothing. Any other one, a new one of Claude Code's included, counts as wider. */
const NO_PERMISSION: ReadonlySet<string> = new Set(['model', 'outputStyle', 'effortLevel', 'language']);
const NARROWER_WHEN_ADDED: ReadonlySet<string> = new Set(['permissions.deny', 'permissions.ask', ...NO_PERMISSION]);
const NARROWER_WHEN_GONE: ReadonlySet<string> = new Set(['permissions.allow', 'permissions.additionalDirectories', ...NO_PERMISSION]);

/** How settings.local.json changed: what it now allows on top of before, and whether it says the same. */
function localChange(before: ProjectState, after: ProjectState, path: string): { wider: string[]; same: boolean } {
  const was = before.local[path] ?? [];
  const is = after.local[path] === undefined ? [] : after.local[path];
  if (is === null) return { wider: ['it is not valid, so none of its deny rules counts'], same: false };
  let labels: { entry: string; label: string }[] = [];
  try {
    labels = localLines(readFileSync(path, 'utf8')) ?? [];
  } catch {
    // Gone meanwhile: the names of the settings remain.
  }
  const added = is.filter((e) => !was.includes(e));
  const gone = was.filter((e) => !is.includes(e));
  const wider = [
    ...added.filter((e) => !NARROWER_WHEN_ADDED.has(settingOf(e))).map((e) => labels.find((l) => l.entry === e)?.label ?? settingOf(e)),
    ...gone.filter((e) => !NARROWER_WHEN_GONE.has(settingOf(e)) && !added.some((a) => settingOf(a) === settingOf(e) && !settingOf(e).startsWith('permissions.')))
      .map((e) => `${settingOf(e)} (removed)`),
  ];
  return { wider, same: added.length === 0 && gone.length === 0 && before.local[path] !== null };
}

function sameAs(print: string, path: string): boolean {
  try {
    return print.startsWith('f:') && print.slice(4) === hash(readFileSync(path));
  } catch {
    return false;
  }
}
