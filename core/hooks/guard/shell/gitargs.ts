// Splits a git command line into global options, the subcommand and its arguments.
import { isAbsolute, resolve } from 'node:path';
import type { RWord } from './words.ts';

export interface GitConfigArg {
  key: string;
  raw: string;
}

export interface GitInv {
  /** The folder git runs in, after every -C; null when unknown. */
  cwd: string | null;
  /** Settings passed with -c or --config-env. */
  configs: GitConfigArg[];
  /** Global options that point git at another repository or program. */
  redirects: string[];
  sub: RWord | null;
  subIndex: number;
  /** Arguments after the subcommand. */
  args: RWord[];
}

export function parseGit(args: readonly RWord[], cwd: string | null): GitInv {
  let dir = cwd;
  const configs: GitConfigArg[] = [];
  const redirects: string[] = [];
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i];
    if (a === undefined) break;
    const t = a.text;
    if (t === '-C') {
      const v = args[i + 1];
      i++;
      if (v === undefined || v.dynamic) dir = null;
      else if (isAbsolute(v.text)) dir = v.text;
      else dir = dir === null ? null : resolve(dir, v.text);
      continue;
    }
    if (t === '-c' || t === '--config-env') {
      const v = args[i + 1];
      i++;
      configs.push({ key: configKey(v?.text ?? ''), raw: `${t} ${v?.raw ?? ''}` });
      continue;
    }
    if (t.startsWith('-c') && !t.startsWith('--')) {
      configs.push({ key: configKey(t.slice(2)), raw: t });
      continue;
    }
    if (t.startsWith('--config-env=')) {
      configs.push({ key: configKey(t.slice('--config-env='.length)), raw: t });
      continue;
    }
    if (/^--(git-dir|work-tree|namespace|super-prefix)$/.test(t)) {
      redirects.push(`${t} ${args[i + 1]?.raw ?? ''}`);
      i++;
      continue;
    }
    if (/^--(git-dir|work-tree|namespace|exec-path|super-prefix)=/.test(t)) {
      redirects.push(t);
      continue;
    }
    if (t.startsWith('-') && !a.dynamic) continue;
    break;
  }
  return { cwd: dir, configs, redirects, sub: args[i] ?? null, subIndex: i, args: args.slice(i + 1) };
}

function configKey(assignment: string): string {
  const eq = assignment.indexOf('=');
  return (eq < 0 ? assignment : assignment.slice(0, eq)).toLowerCase();
}

/** Positional arguments and the option words of a subcommand, split at `--`. */
export function splitArgs(args: readonly RWord[], valueOptions: readonly string[] = []): {
  options: RWord[];
  positional: RWord[];
  afterDashDash: RWord[] | null;
} {
  const options: RWord[] = [];
  const positional: RWord[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === undefined) break;
    if (a.text === '--') return { options, positional, afterDashDash: args.slice(i + 1) };
    if (a.text.startsWith('-') && a.text.length > 1 && !a.dynamic) {
      options.push(a);
      if (valueOptions.includes(a.text)) {
        const v = args[i + 1];
        if (v !== undefined) options.push(v);
        i++;
      }
      continue;
    }
    positional.push(a);
  }
  return { options, positional, afterDashDash: null };
}

/** True if a short-option group (like -fdx) or a long option is present. */
export function hasOption(options: readonly RWord[], short: string, long: readonly string[]): boolean {
  return options.some((o) => {
    const t = o.text;
    if (t.startsWith('--')) return long.some((l) => t === l || t.startsWith(`${l}=`));
    return short !== '' && t.startsWith('-') && [...t.slice(1)].some((c) => short.includes(c));
  });
}

export const GIT_BUILTINS = new Set(
  (
    'add am annotate apply archive bisect blame branch bugreport bundle cat-file check-attr check-ignore ' +
    'check-mailmap check-ref-format checkout checkout-index cherry cherry-pick citool clean clone column commit ' +
    'commit-graph commit-tree config count-objects credential credential-cache credential-store daemon describe ' +
    'diagnose diff diff-files diff-index diff-tree difftool fast-export fast-import fetch fetch-pack filter-branch ' +
    'fmt-merge-msg for-each-ref for-each-repo format-patch fsck gc get-tar-commit-id grep gui hash-object help ' +
    'hook http-backend index-pack init instaweb interpret-trailers log ls-files ls-remote ls-tree mailinfo mailsplit ' +
    'maintenance merge merge-base merge-file merge-index merge-tree mergetool mktag mktree multi-pack-index mv ' +
    'name-rev notes pack-objects pack-redundant pack-refs patch-id prune prune-packed pull push range-diff ' +
    'read-tree rebase receive-pack reflog refs remote repack replace replay request-pull rerere reset restore ' +
    'rev-list rev-parse revert rm send-email send-pack shortlog show show-branch show-index show-ref ' +
    'sparse-checkout stash status stripspace submodule switch symbolic-ref tag unpack-file unpack-objects ' +
    'update-index update-ref update-server-info upload-archive upload-pack var verify-commit verify-pack ' +
    'verify-tag version whatchanged worktree write-tree'
  ).split(' '),
);
