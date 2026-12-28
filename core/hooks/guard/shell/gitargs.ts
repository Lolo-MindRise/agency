// Splits a git command line into global options, the subcommand and its arguments.
import { isAbsolute, resolve } from 'node:path';
import { shortGroup, type OptSpec, type RWord } from './words.ts';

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
  /** An option before the subcommand that git does not have: it could hide the subcommand. */
  unknown: RWord | null;
}

/** git's own options without a value (git 2.53). git reads them spelled out, never shortened. */
const GLOBAL_FLAGS: ReadonlySet<string> = new Set([
  '-p', '--paginate', '-P', '--no-pager', '--no-replace-objects', '--no-lazy-fetch', '--no-optional-locks', '--no-advice',
  '--bare', '--literal-pathspecs', '--no-literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs',
  '--exec-path', '--html-path', '--man-path', '--info-path', '-v', '--version', '-h', '--help',
]);

export function parseGit(args: readonly RWord[], cwd: string | null): GitInv {
  let dir = cwd;
  const configs: GitConfigArg[] = [];
  const redirects: string[] = [];
  let unknown: RWord | null = null;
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
    if (t === '--attr-source' || t === '--shallow-file') {
      i++;
      continue;
    }
    if (GLOBAL_FLAGS.has(t) || /^--(attr-source|list-cmds)=/.test(t)) continue;
    if (t.startsWith('-')) {
      unknown ??= a;
      continue;
    }
    break;
  }
  return { cwd: dir, configs, redirects, sub: args[i] ?? null, subIndex: i, args: args.slice(i + 1), unknown };
}

function configKey(assignment: string): string {
  const eq = assignment.indexOf('=');
  return (eq < 0 ? assignment : assignment.slice(0, eq)).toLowerCase();
}

/**
 * Positional arguments and the options of a subcommand, split at `--`. Options are read the
 * way git reads them: short groups are split into single letters (-qb x is -q -b x), and a
 * shortened long option that can stand for one of `valueOptions` takes the next word.
 */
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
      let next: boolean;
      if (a.text.startsWith('--')) {
        const full = valueOptions.includes(a.text) ? a.text : a.text.length < 4 ? undefined : valueOptions.find((v) => v.startsWith(a.text));
        options.push(full === undefined ? a : { ...a, text: full });
        next = full !== undefined;
      } else {
        const g = shortGroup(a.text, valueOptions);
        for (const f of g.flags) options.push({ ...a, text: f });
        if (g.opt !== null) options.push({ ...a, text: g.opt });
        if (g.attached !== null) options.push({ ...a, text: g.attached });
        next = g.takesNext;
      }
      if (next) {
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

/**
 * True if a short option or a long one is present. A shortened long option counts: git
 * takes any unique start of it (--al is --all), and refuses an ambiguous one.
 */
export function hasOption(options: readonly RWord[], short: string, long: readonly string[]): boolean {
  return options.some((o) => {
    const t = o.text;
    if (t.startsWith('--')) {
      const key = t.includes('=') ? t.slice(0, t.indexOf('=')) : t;
      return key.length > 2 && long.some((l) => l.startsWith(key));
    }
    return short !== '' && t.startsWith('-') && [...t.slice(1)].some((c) => short.includes(c));
  });
}

/** Every option of git push. Any other one asks: it could hide where the push goes. */
export const PUSH_SPEC: OptSpec = {
  values: ['--repo', '--receive-pack', '--exec', '--recurse-submodules', '-o', '--push-option'],
  optional: ['--force-with-lease', '--signed'],
  flags: [
    '-v', '--verbose', '-q', '--quiet', '--all', '--branches', '--mirror', '-d', '--delete', '--tags', '-n', '--dry-run',
    '--porcelain', '-f', '--force', '--force-if-includes', '--thin', '-u', '--set-upstream', '--progress', '--prune',
    '--no-verify', '--verify', '--follow-tags', '--atomic', '-4', '--ipv4', '-6', '--ipv6',
  ],
};

/**
 * The git commands the guard knows (git 2.53). An unknown one asks: it is a script or
 * program the guard has not read (git subtree, git lfs) or one that serves or sends.
 */
export const GIT_BUILTINS = new Set(
  (
    'add am annotate apply archive backfill bisect blame branch bugreport bundle cat-file check-attr check-ignore ' +
    'check-mailmap check-ref-format checkout checkout-index cherry cherry-pick citool clean clone column commit ' +
    'commit-graph commit-tree config count-objects credential credential-cache credential-store describe ' +
    'diagnose diff diff-files diff-index diff-pairs diff-tree difftool fast-export fast-import fetch fetch-pack ' +
    'filter-branch fmt-merge-msg for-each-ref for-each-repo format-patch fsck gc get-tar-commit-id grep gui ' +
    'hash-object help hook http-push index-pack init init-db interpret-trailers last-modified log ls-files ls-remote ' +
    'ls-tree mailinfo mailsplit maintenance merge merge-base merge-file merge-index merge-tree mergetool mktag mktree ' +
    'multi-pack-index mv name-rev notes pack-objects pack-redundant pack-refs patch-id prune prune-packed pull push ' +
    'range-diff read-tree rebase receive-pack reflog refs remote repack replace replay repo request-pull rerere reset ' +
    'restore rev-list rev-parse revert rm send-pack shortlog show show-branch show-index show-ref sparse-checkout ' +
    'stage stash status stripspace submodule switch symbolic-ref tag unpack-file unpack-objects update-index ' +
    'update-ref update-server-info upload-archive upload-pack var verify-commit verify-pack verify-tag version ' +
    'whatchanged worktree write-tree'
  ).split(' '),
);
