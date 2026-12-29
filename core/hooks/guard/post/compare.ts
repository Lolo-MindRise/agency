// Judges what changed between two states of the project (plan 0003, A1). A false trip stops
// every agent, so each ordinary cause of a change has its own way out here, and a case in
// tests/guard/cases/pc.json or n2.json.
import { readFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import type { Git } from '../git.ts';
import { VERSION_FIELDS } from '../rules/edits.ts';
import { difference } from '../rules/settings.ts';
import { isUnder } from '../state.ts';
import type { Finding } from '../types.ts';
import {
  commonGitDir, entriesOf, hash, isCheckout, localSettings, sameContent, settingOf, type ProjectState, type Supply,
} from './snapshot.ts';
import type { Call, Store } from './store.ts';

/** The rules that ask Manuel before packageManager, engines or devEngines change. */
const VERSION_ASKS: ReadonlySet<string> = new Set(['G-R5-dep-fields', 'G-N1-shell-write', 'G-R5-install']);
/** How long the approval of a call that is still open counts for what another call sees. */
const APPROVAL_MS = 3_600_000;

export interface Between {
  store: Store;
  git: Git;
  /** Protected branches without wildcards, as origin has them. */
  branches: readonly string[];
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
  const add = (rule: string, decision: 'warn' | 'trip', message: string): void => {
    out.findings.push({ rule, decision, message });
  };
  /** False for a worktree that was created or removed in between: none of its files changed. */
  const inBoth = (root: string): boolean => root === main || (before.roots.includes(root) && isCheckout(root));
  const changedIn = (a: Record<string, unknown>, b: Record<string, unknown>): string[] =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter((p) => JSON.stringify(a[p]) !== JSON.stringify(b[p]) && inBoth(rootOf(p, [before, after])))
      .sort();
  const gitConfig = join(commonGitDir(main), 'config');
  const configChanged = before.protected[gitConfig] !== after.protected[gitConfig];
  // With another git config, "origin" can be another place.
  const confirmed = (branch: string): boolean => !configChanged && how.git.originIsCurrent(main, branch);

  // 1. Protected files.
  for (const path of changedIn(before.protected, after.protected)) {
    const root = rootOf(path, [before, after]);
    const was = before.protected[path];
    const is = after.protected[path];
    const what = `${name(path)} ${was === undefined ? 'appeared' : is === undefined ? 'disappeared' : 'changed'}`;
    const warn = (why: string): void => add('G-PC-protected', 'warn', `${what}: ${why}.`);
    const rel = relative(root, path);
    // Claude Code copies local settings into a new worktree, and a branch brings the files main has.
    if (root !== main && is !== undefined && sameAs(is, join(main, rel))) continue;
    if (basename(path) === 'settings.local.json') {
      const rules = newAllowRules(before, after, path);
      if (rules !== null) {
        if (rules.length > 0) warn(`new allow rules (${rules.join(', ').slice(0, 300)}). Claude Code adds them when Manuel answers "don't ask again"; if nobody did, remove them`);
        continue;
      }
    }
    if (isUnder(path, commonGitDir(main))) {
      add('G-PC-protected', 'trip', `${what}, and agents never change the git config or its hooks`);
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
    const origin = how.branches.find((b) => {
      const key = `refs/remotes/origin/${b}:${rel}`;
      const blob = how.git.blobs(main, [key]).get(key) ?? null;
      const same = is === undefined ? blob === null && how.git.inOriginHistory(main, b, rel) : blob !== null && sameContent(is, blob);
      return same && confirmed(b);
    });
    if (origin !== undefined) warn(`it matches origin/${origin}`);
    else add('G-PC-protected', 'trip', `${what}, and only Manuel changes agent settings, hooks and the guard`);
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
    const warn = (why: string): void => add('G-N2-supply-chain', 'warn', `${what}; ${why}.`);
    const root = rootOf(path, [before, after]);
    if (root !== main && is === undefined) {
      warn('the file is gone from a worktree, which git may be removing');
      return;
    }
    const rel = relative(root, path);
    /** The changes that are not in this commit either. */
    const notIn = (commit: string): string[] => {
      const key = `${commit}:${rel}`;
      const blob = how.git.blobs(root, [key]).get(key) ?? null;
      if ((blob === null) !== (is === undefined)) return left;
      // A commit that is not there has no file either.
      if (blob === null && !how.git.hasCommit(root, commit)) return left;
      const theirs: Supply['entries'] = blob === null ? [] : (entriesOf(kind, blob.toString('utf8')) ?? []);
      return left.filter((c) => theirs.includes(c.slice(1)) !== c.startsWith('+'));
    };
    for (const b of how.branches) {
      const rest = notIn(`refs/remotes/origin/${b}`);
      if (rest.length === left.length) continue;
      if (!confirmed(b)) {
        if (rest.length > 0) continue;
        warn(`it matches origin/${b} as this repository has it, but the guard could not confirm that GitHub has the same (offline, or not fetched lately)`);
        return;
      }
      left = rest;
      if (left.length === 0) return;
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
    add('G-N2-supply-chain', 'trip', `${what}, and supply-chain settings are Manuel's`);
  }
}

/** The allow rules added to settings.local.json, or null when anything else in it changed. */
function newAllowRules(before: ProjectState, after: ProjectState, path: string): string[] | null {
  const empty = localSettings('');
  const was = before.protected[path] === undefined ? empty : before.local[path];
  const is = after.protected[path] === undefined ? undefined : after.local[path];
  if (was === undefined || was === null || is === undefined || was.rest !== is.rest) return null;
  if (was.allow.some((r) => !is.allow.includes(r))) return null;
  return is.allow.filter((r) => !was.allow.includes(r));
}

function sameAs(print: string, path: string): boolean {
  try {
    return print.startsWith('f:') && print.slice(4) === hash(readFileSync(path));
  } catch {
    return false;
  }
}
