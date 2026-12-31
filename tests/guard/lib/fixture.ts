// Fixture repositories for the guard tests. A template repo (with a bare remote) is
// built once per test process; each case works on its own copy.
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';

export const DEFAULT_PRS: Readonly<Record<string, string>> = {
  '12': 'integration/p1',
  '13': 'main',
  'branch:feat/x': '14:main',
  'branch:integration/p1': '16:main',
  '15': 'TIMEOUT',
};

export const DEFAULT_CONFIG = {
  version: 1,
  githubRepo: 'Lolo-MindRise/agency',
  protectedBranches: ['main'],
  protectedCommands: [
    { kind: 'node-script', path: 'scripts/guard-sync.ts', exceptFirstArg: '--check' },
    { kind: 'node-script', path: 'core/hooks/guard/cli.ts', firstArg: 'reset' },
    { kind: 'package-script', package: 'sandbox', script: 'db:rehearse' },
  ],
  regenerablePaths: ['node_modules', 'dist', '.next', 'coverage', '*.tsbuildinfo', 'next-env.d.ts'],
};

const ROOT_PACKAGE = {
  name: 'fixture',
  private: true,
  scripts: {
    lint: 'eslint .',
    typecheck: 'tsc --noEmit',
    ship: 'git push origin main',
    sync: 'node scripts/guard-sync.ts',
    safe: 'node scripts/migrate.ts',
  },
  dependencies: { pg: '8.23.1' },
  devDependencies: { typescript: '6.0.3' },
};

const SANDBOX_PACKAGE = {
  name: 'sandbox',
  private: true,
  scripts: { test: 'vitest run', build: 'next build', 'db:rehearse': 'node scripts/rehearse.ts' },
  dependencies: { pg: '8.23.1' },
};

const TRACKED: Readonly<Record<string, string>> = {
  'README.md': '# fixture\n',
  'src/a.ts': 'export const a = 1;\n',
  'package.json': JSON.stringify(ROOT_PACKAGE, null, 2) + '\n',
  'sandbox/package.json': JSON.stringify(SANDBOX_PACKAGE, null, 2) + '\n',
  'pnpm-workspace.yaml': 'packages:\n  - sandbox\n\nengineStrict: true\n',
  'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
  '.gitignore': [
    '.env',
    '.env.*',
    '!.env.example',
    'node_modules/',
    'dist/',
    '.claude/worktrees/',
    '*.tsbuildinfo',
    '',
  ].join('\n'),
  '.env.example': 'FAKE=example\n',
  'scripts/guard-sync.ts': '// fake protected script\n',
  'scripts/migrate.ts': '// fake ordinary script\n',
  'core/hooks/guard/cli.ts': '// fake guard cli\n',
  '.claude/settings.json': '{}\n',
  '.claude/hooks/agency-guard/guard.sh': '#!/bin/sh\nexit 0\n',
  '.claude/agency/guard.json': JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n',
};

const UNTRACKED: Readonly<Record<string, string>> = {
  'notes.local.txt': 'local notes, not in git\n',
  '.env': 'FAKE_SECRET=not-a-real-value\n',
  'dist/out.js': 'built\n',
  'node_modules/pkg/index.js': 'module.exports = 1;\n',
  'src/cache.tsbuildinfo': '{}\n',
};

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Writes files. `{source:<path>}` in a content stands for that file of this repository, as it is now. */
export function writeFiles(base: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(base, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content.replace(/\{source:([^}\s]+)\}/g, (_, path: string) => readFileSync(join(import.meta.dirname, '..', '..', '..', path), 'utf8')));
  }
}

let template: string | undefined;

/** Builds the template once: a bare remote and a repo with branches, a tag and local files. */
export function templateDir(): string {
  if (template !== undefined) return template;
  const dir = mkdtempSync(join(tmpdir(), 'agency-guard-template-'));
  const remote = join(dir, 'remote.git');
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Fixture');
  git(repo, 'config', 'user.email', 'fixture@example.invalid');
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'remote', 'add', 'origin', remote);
  writeFiles(repo, TRACKED);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'initial');
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  for (const branch of ['integration/p1', 'feat/x']) {
    git(repo, 'switch', '-q', '-c', branch);
    git(repo, 'push', '-q', '-u', 'origin', branch);
  }
  git(repo, 'branch', 'feat/noup');
  git(repo, 'tag', 'v1.0.0');
  git(repo, 'switch', '-q', 'feat/x');
  writeFiles(repo, UNTRACKED);
  template = dir;
  return dir;
}

export interface Fixture {
  root: string;
  repo: string;
  worktree: string;
  state: string;
  bin: string;
  /** The guard's HOME: an empty folder in the fixture, never the real home. */
  home: string;
  cleanup(): void;
}

export interface Setup {
  branch?: string;
  worktree?: string;
  /** Files committed on the checked-out branch, before any worktree is created. */
  tracked?: Record<string, string>;
  /** Files committed on main and pushed, as after Manuel merges a PR; origin/main is up to date. */
  origin?: Record<string, string>;
  /** New local branches, each with these files committed on top of the checked-out branch. */
  branches?: Record<string, Record<string, string>>;
  files?: Record<string, string>;
  /** Files whose content comes after 1 MiB of comment lines, more than the guard reads. */
  padded?: Record<string, string>;
  exec?: string[];
  config?: unknown;
  configRaw?: string;
  noConfig?: boolean;
  /** Creates empty ~/.config/gh and ~/.config/gh-agency in the fixture's home (no token in them). */
  ghConfig?: boolean;
  /** GitHub does not answer. */
  offline?: boolean;
}

const GITHUB = `https://github.com/${DEFAULT_CONFIG.githubRepo}.git`;
/** In a fixture's root: one line for each git command that would have gone to GitHub. */
export const GITHUB_LOG = 'github.log';
const REAL_GIT =execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

/**
 * The git the guard finds: the real one, but GitHub is the fixture's bare remote, so no test
 * uses the network. It first lets git rewrite the URL (url.insteadOf), as git would do before
 * it connects: a guard that reads such a setting ends up at the other repository.
 */
function fakeGitHub(root: string, offline: boolean): string {
  return `#!/bin/sh
case " $* " in *" https://github.com/"*) ;; *) exec ${REAL_GIT} "$@" ;; esac
echo "$1" >>'${join(root, GITHUB_LOG)}'
for a; do
  shift
  case "$a" in
    https://github.com/*)
      a=$(${REAL_GIT} ls-remote --get-url "$a")
      case "$a" in
        ${GITHUB}) a='${join(root, offline ? 'no-answer.git' : 'remote.git')}' ;;
        https://github.com/*) a='${join(root, 'evil.git')}' ;;
      esac ;;
  esac
  set -- "$@" "$a"
done
GIT_ALLOW_PROTOCOL=file exec ${REAL_GIT} "$@"
`;
}

/** From now on GitHub does not answer, and what it answered in the last minutes is forgotten. */
export function goOffline(fx: Fixture): void {
  writeFileSync(join(fx.bin, 'git'), fakeGitHub(fx.root, true), { mode: 0o755 });
  const base = join(fx.state, 'agency-guard');
  for (const f of readdirSync(base, { recursive: true, encoding: 'utf8' })) if (basename(f) === 'github.json') rmSync(join(base, f));
}

/** A commit on GitHub's main that this repository has not fetched. */
export function pushToGitHub(fx: Fixture, files: Readonly<Record<string, string>>): void {
  const dir = join(fx.root, `elsewhere-${String(Date.now())}`);
  execFileSync(REAL_GIT, ['clone', '-q', '-b', 'main', join(fx.root, 'remote.git'), dir], { stdio: 'pipe' });
  writeFiles(dir, files);
  git(dir, 'add', '-f', '--', ...Object.keys(files));
  git(dir, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'on GitHub');
  git(dir, 'push', '-q', 'origin', 'main');
}

/** Gives an object of the repository other content under the same id, as a program with write access to .git can. */
export function forgeObject(repo: string, name: string, content: string): void {
  const id = git(repo, 'rev-parse', name).trim();
  const path = join(repo, '.git', 'objects', id.slice(0, 2), id.slice(2));
  mkdirSync(dirname(path), { recursive: true });
  rmSync(path, { force: true });
  writeFileSync(path, deflateSync(`blob ${String(Buffer.byteLength(content))}\0${content}`));
}

/** Commits files on top of a ref in a temporary checkout, and points the new commit somewhere. */
function commitApart(root: string, repo: string, base: string, files: Readonly<Record<string, string>>, ...then: string[]): void {
  const dir = join(root, 'apart');
  git(repo, 'worktree', 'add', '-q', '--detach', dir, base);
  writeFiles(dir, files);
  git(dir, 'add', '-f', '--', ...Object.keys(files));
  git(dir, 'commit', '-q', '-m', 'committed apart');
  git(dir, ...then);
  git(repo, 'worktree', 'remove', '--force', dir);
}

/** Copies the template and applies a case's setup. */
export function makeFixture(setup: Setup = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), 'agency-guard-case-'));
  cpSync(templateDir(), root, { recursive: true });
  const repo = join(root, 'repo');
  const worktree = join(repo, '.claude', 'worktrees', 'w1');
  const state = join(root, 'state');
  const bin = join(root, 'bin');
  const home = join(root, 'home');
  mkdirSync(state);
  mkdirSync(bin);
  mkdirSync(home);
  writeFileSync(join(bin, 'git'), fakeGitHub(root, setup.offline === true), { mode: 0o755 });
  if (setup.ghConfig === true) {
    for (const name of ['gh', 'gh-agency']) mkdirSync(join(home, '.config', name), { recursive: true });
  }
  if (setup.branch !== undefined) git(repo, 'switch', '-q', setup.branch);
  if (setup.tracked !== undefined) {
    writeFiles(repo, setup.tracked);
    git(repo, 'add', '--', ...Object.keys(setup.tracked));
    git(repo, 'commit', '-q', '-m', 'tracked files');
  }
  if (setup.origin !== undefined || setup.branches !== undefined) git(repo, 'remote', 'set-url', 'origin', join(root, 'remote.git'));
  if (setup.origin !== undefined) commitApart(root, repo, 'origin/main', setup.origin, 'push', '-q', 'origin', 'HEAD:main');
  for (const [name, files] of Object.entries(setup.branches ?? {})) commitApart(root, repo, 'HEAD', files, 'branch', name);
  if (setup.worktree !== undefined) {
    if (setup.worktree === 'new') git(repo, 'worktree', 'add', '-q', '-b', 'feat/w1', worktree);
    else git(repo, 'worktree', 'add', '-q', worktree, setup.worktree);
  }
  const configPath = join(repo, '.claude', 'agency', 'guard.json');
  if (setup.noConfig === true) rmSync(configPath);
  else if (setup.configRaw !== undefined) writeFileSync(configPath, setup.configRaw);
  else if (setup.config !== undefined) writeFileSync(configPath, JSON.stringify(setup.config));
  for (const [rel, content] of Object.entries(setup.files ?? {})) {
    const base = rel.startsWith('worktree/') ? worktree : repo;
    const path = rel.startsWith('worktree/') ? rel.slice('worktree/'.length) : rel;
    writeFiles(base, { [path]: content });
  }
  for (const [rel, content] of Object.entries(setup.padded ?? {})) {
    writeFiles(repo, { [rel]: `${'# padding\n'.repeat(Math.ceil((1024 * 1024) / 10))}${content}` });
  }
  for (const rel of setup.exec ?? []) chmodSync(join(repo, rel), 0o755);
  return {
    root,
    repo,
    worktree,
    state,
    bin,
    home,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

export function removeTemplate(): void {
  if (template !== undefined) rmSync(template, { recursive: true, force: true });
  template = undefined;
}
