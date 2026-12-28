// git apply, git am and patch change the files their patch names, so the guard reads the
// patch and checks each of those files. A patch it cannot read asks (G-N3-untracked).
import { join } from 'node:path';
import { readText, type Analysis, type Cmd } from '../shell/analyze.ts';
import { targetsOf, type Target } from '../shell/effects.ts';
import { parseGit } from '../shell/gitargs.ts';
import { filesIn } from '../shell/patch.ts';
import { DYN, exact, lit, literalPrefix, pathOf, readArgs, type OptSpec, type ReadOpt, type RWord } from '../shell/words.ts';
import { existsSync } from 'node:fs';
import { isUnder } from '../state.ts';
import { add, where, type RuleCtx } from './context.ts';
import { checkTarget } from './files.ts';

const APPLY: OptSpec = {
  values: ['-p', '-C', '--exclude', '--include', '--directory', '--whitespace', '--build-fake-ancestor'],
  flags: ['--no-add', '--stat', '--numstat', '--summary', '--check', '--index', '-N', '--intent-to-add', '--cached', '--apply',
    '-3', '--3way', '--ours', '--theirs', '--union', '-z', '--allow-empty', '--unidiff-zero', '-R', '--reverse', '--reject',
    '--ignore-space-change', '--ignore-whitespace', '--inaccurate-eof', '--recount', '-v', '--verbose', '-q', '--quiet',
    '--allow-overlap', '--unsafe-paths', '--binary', '--allow-binary-replacement'],
};
const AM: OptSpec = {
  values: ['-p', '-C', '--exclude', '--include', '--directory', '--whitespace', '--patch-format', '--resolvemsg', '--quoted-cr', '--empty'],
  optional: ['-S', '--gpg-sign', '--show-current-patch'],
  flags: ['-i', '--interactive', '-b', '--binary', '-n', '--no-verify', '-3', '--3way', '-q', '--quiet', '-s', '--signoff', '-u',
    '--utf8', '-k', '--keep', '--keep-non-patch', '-m', '--message-id', '--keep-cr', '-c', '--scissors', '--reject', '--continue',
    '-r', '--resolved', '--skip', '--abort', '--quit', '--retry', '--allow-empty', '--committer-date-is-author-date',
    '--ignore-date', '--ignore-space-change', '--ignore-whitespace', '--rerere-autoupdate'],
};
const PATCH: OptSpec = {
  values: ['-p', '--strip', '-i', '--input', '-o', '--output', '-r', '--reject-file', '-d', '--directory', '-B', '--prefix', '-Y',
    '--basename-prefix', '-z', '--suffix', '-D', '--ifdef', '-F', '--fuzz', '-g', '--get', '-V', '--version-control',
    '--reject-format', '--quoting-style', '--read-only'],
  optional: ['--merge'],
  flags: ['-b', '--backup', '--backup-if-mismatch', '--no-backup-if-mismatch', '-c', '--context', '-e', '--ed', '-n', '--normal',
    '-u', '--unified', '-N', '--forward', '-R', '--reverse', '-E', '--remove-empty-files', '-l', '--ignore-whitespace', '-s',
    '--quiet', '--silent', '-t', '--batch', '-f', '--force', '-T', '--set-time', '-Z', '--set-utc', '--dry-run', '--binary',
    '--posix', '--verbose', '-v', '--version', '--help', '--follow-symlinks'],
};

interface Job {
  how: string;
  /** The folders the names in the patch can start from. */
  roots: (string | null)[];
  /** The folder the patch files' own paths start from. */
  cwd: string | null;
  strip: number;
  /** Patch files; null reads standard input. */
  files: RWord[] | null;
}

function valueOf(opts: readonly ReadOpt[], ...keys: string[]): RWord | null {
  return opts.filter((o) => keys.includes(o.key)).at(-1)?.value ?? null;
}

function inFolder(root: string | null, dir: RWord | null): string | null {
  if (dir === null) return root;
  return exact(dir) ? pathOf(dir, root) : null;
}

function gitJob(cmd: Cmd, ctx: RuleCtx): Job | null {
  const inv = parseGit(cmd.argv.slice(1), cmd.cwd);
  const sub = inv.sub?.text;
  if (sub !== 'apply' && sub !== 'am') return null;
  const { opts, positional } = readArgs(inv.args, sub === 'am' ? AM : APPLY, 'git');
  const has = (...keys: string[]): boolean => opts.some((o) => keys.includes(o.key));
  if (sub === 'am' && has('--continue', '-r', '--resolved', '--skip', '--abort', '--quit', '--show-current-patch', '--retry')) return null;
  // These only report, or change the index alone.
  if (sub === 'apply' && ((has('--check', '--stat', '--numstat', '--summary') && !has('--apply')) || has('--cached'))) return null;
  const dir = valueOf(opts, '--directory');
  const top = inv.cwd === null ? null : ctx.git.toplevel(inv.cwd);
  return {
    how: `git ${sub}`,
    roots: [...new Set([top ?? inv.cwd, inv.cwd])].map((r) => inFolder(r, dir)),
    cwd: inv.cwd,
    strip: Number(valueOf(opts, '-p')?.text ?? '1'),
    files: positional.length === 0 || positional.every((w) => w.text === '-') ? null : positional,
  };
}

function patchJob(cmd: Cmd, ctx: RuleCtx): Job | null {
  const { opts, positional } = readArgs(cmd.argv.slice(1), PATCH, 'getopt');
  if (opts.some((o) => ['--dry-run', '-v', '--version', '--help'].includes(o.key))) return null;
  const cwd = inFolder(cmd.cwd, valueOf(opts, '-d', '--directory'));
  // A file named on the command line, or with -o, is the one that changes, whatever the patch says.
  const named = valueOf(opts, '-o', '--output') ?? positional[0] ?? null;
  if (named !== null) {
    checkTarget({ path: pathOf(named, cwd), exact: exact(named), kind: 'overwrite', recursive: false, how: 'patch' }, cmd, ctx);
    return null;
  }
  const input = valueOf(opts, '-i', '--input');
  const strip = valueOf(opts, '-p', '--strip');
  return {
    how: 'patch', roots: [cwd], cwd,
    // Without -p, patch uses the last part of each name.
    strip: strip === null ? Infinity : Number(strip.text),
    files: input === null || input.text === '-' ? null : [input],
  };
}

/** The patch's text, or null when the guard cannot read what the command will read. */
function patchText(file: RWord | null, job: Job, cmd: Cmd, a: Analysis): string | null {
  let path: string | null;
  if (file !== null) path = exact(file) ? pathOf(file, job.cwd) : null;
  else if (cmd.stdin.kind === 'text') return cmd.stdin.text.includes(DYN) ? null : cmd.stdin.text;
  else path = cmd.stdin.kind === 'file' ? cmd.stdin.path : null;
  if (path === null) return null;
  const p = path;
  // An earlier command on the line may change the patch before it is read.
  const changes = (t: Target): boolean => t.path === null || isUnder(p, t.exact ? t.path : literalPrefix(t.path));
  if (a.cmds.slice(0, a.cmds.indexOf(cmd)).some((c) => targetsOf(c).some(changes))) return null;
  return readText(p);
}

export function checkPatch(cmd: Cmd, a: Analysis, ctx: RuleCtx): void {
  const job = cmd.name === 'git' ? gitJob(cmd, ctx) : cmd.name === 'patch' ? patchJob(cmd, ctx) : null;
  if (job === null) return;
  for (const file of job.files ?? [null]) {
    const text = patchText(file, job, cmd, a);
    const files = text === null || Number.isNaN(job.strip) ? null : filesIn(text, job.strip);
    if (files === null || job.roots.includes(null)) {
      add(ctx, 'G-N3-untracked', 'ask', `${job.how}: the guard cannot read ${file === null ? 'the patch it takes from standard input' : file.raw}, so it cannot tell which files it changes${where(cmd)}.`);
      continue;
    }
    for (const f of files) {
      job.roots.forEach((root, k) => {
        const path = pathOf(lit(root === null ? f.name : join(root, f.name)), root);
        // git's names start at the top of the checkout or at the current folder; the second
        // reading only counts for a file that is there.
        if (path === null || (k > 0 && !existsSync(path))) return;
        checkTarget({ path, exact: true, kind: f.deletes ? 'delete' : 'overwrite', recursive: false, how: job.how }, cmd, ctx);
      });
    }
  }
}
