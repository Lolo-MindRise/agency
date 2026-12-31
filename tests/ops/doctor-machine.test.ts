// The machine doctor as a whole: it changes nothing, and what it can start. The real sh, node and git run
// here, in an invented home folder and repository; every other program is a stub. The copy of doctor.ts looks
// for /etc, /run and /usr/local in the invented computer too, so nothing of the real one is looked at.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { PROGRAMS, starter, variablesFor, type ProgramName } from '../../scripts/doctor/programs.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const REAL_GIT = (process.env.PATH ?? '').split(':').map((d) => join(d, 'git')).find((p) => p.startsWith('/') && existsSync(p)) ?? '/usr/bin/git';
const UID = process.getuid?.() ?? 0;
const GID = process.getgid?.() ?? 0;
const top = mkdtempSync(join(tmpdir(), 'agency-doctor-all-'));
after(() => rmSync(top, { recursive: true, force: true }));

/** Everything under a folder: kind, mode, date and content. A folder's date shows even a file that came and went. */
function snapshot(folder: string): Record<string, string> {
  const out: Record<string, string> = {};
  const add = (path: string): void => {
    const s = lstatSync(path);
    const content = s.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : s.isSymbolicLink() ? readlinkSync(path) : '';
    out[path.slice(folder.length)] = [s.mode.toString(8), String(s.mtimeMs), String(s.size), content].join(' ');
    if (s.isDirectory()) for (const n of readdirSync(path)) add(join(path, n));
  };
  add(folder);
  return out;
}
/** The paths that differ. */
const changes = (a: Record<string, string>, b: Record<string, string>): string[] => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();

interface Computer {
  dir: string;
  home: string;
  repo: string;
  env: Record<string, string>;
  git: (...args: string[]) => string;
  /** Runs doctor.sh. */
  doctor: () => { code: number | null; out: string; err: string };
  /** What the stubs were started with. */
  started: () => string[];
}

let n = 0;
function computer(): Computer {
  const dir = join(top, String(n++));
  const home = join(dir, 'computer/home/me');
  const repo = join(home, 'code/agency');
  const root = join(dir, 'computer/root');
  const bin = join(dir, 'computer/bin');
  const log = join(dir, 'started.log');
  const put = (path: string, text: string, mode = 0o644): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { mode });
    chmodSync(path, mode);
  };
  const folder = (path: string, mode: number): void => {
    mkdirSync(path, { recursive: true });
    chmodSync(path, mode);
  };
  const stub = (path: string, text: string): void => put(path, `#!/bin/sh\necho "${path.split('/').at(-1) ?? ''} $*" >> '${log}'\n${text}\n`, 0o755);

  // The repository, with the doctor and the guard.
  for (const f of ['scripts', 'core', 'ops/github-app', '.claude/agency', '.claude/hooks', '.claude/settings.json', '.nvmrc', 'package.json']) cpSync(join(ROOT, f), join(repo, f), { recursive: true });
  const text = readFileSync(join(repo, 'scripts/doctor.ts'), 'utf8');
  assert.ok(text.includes("root: '',"));
  writeFileSync(join(repo, 'scripts/doctor.ts'), text.replace("root: '',", `root: '${root}',`));
  put(join(repo, 'pnpm-lock.yaml'), 'lockfile\n');
  put(join(repo, 'node_modules/.pnpm/lock.yaml'), 'lockfile\n');
  put(join(repo, '.gitignore'), 'node_modules/\n');

  const env = { HOME: home, PATH: bin, TMPDIR: join(home, 'tmp'), TERM: 'dumb', WSL_DISTRO_NAME: 'Ubuntu' };
  const git = (...args: string[]): string => execFileSync(REAL_GIT, args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  put(join(home, '.gitconfig'), '[user]\n  name = Invented Person\n  email = person@example.invalid\n[init]\n  defaultBranch = main\n'
    + '[credential "https://github.com"]\n  helper =\n  helper = !/usr/bin/gh auth git-credential\n');
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'all');
  const main = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', main);
  git('remote', 'add', 'origin', 'https://github.com/Lolo-MindRise/agency.git');

  // The system.
  put(join(root, 'proc/sys/kernel/osrelease'), '6.6.87-microsoft-standard-WSL2\n');
  put(join(root, 'etc/passwd'), `agency-mint:x:${String(UID)}:1::/:/usr/sbin/nologin\n`);
  put(join(root, 'etc/group'), `friends:x:${String(GID)}:\n`);
  folder(join(root, 'run/systemd/system'), 0o755);
  folder(join(root, 'etc/agency-app'), 0o700);
  put(join(root, 'usr/local/lib/agency-app/mint.sh'), readFileSync(join(ROOT, 'ops/github-app/mint.sh'), 'utf8'), 0o755);
  for (const u of ['service', 'timer']) put(join(root, `etc/systemd/system/agency-gh.${u}`), readFileSync(join(ROOT, `ops/github-app/agency-gh.${u}`), 'utf8'));
  for (const f of ['hosts.yml', 'config.yml']) put(join(root, 'run/agency-gh', f), '', 0o640);
  folder(join(root, 'run/agency-gh'), 0o750);
  for (const k of ['store-operation', 'dir']) folder(join(root, `run/user/${String(UID)}/pnpm-${k}-locks-${String(UID)}`), 0o700);

  // The home folder.
  const version = readFileSync(join(ROOT, '.nvmrc'), 'utf8').trim();
  const pnpm = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { packageManager: string }).packageManager.slice('pnpm@'.length);
  const node = join(home, '.nvm/versions/node', `v${version}`);
  folder(join(node, 'bin'), 0o755);
  symlinkSync(process.execPath, join(node, 'bin/node'));
  // Like the real pnpm outside the sandbox, this one creates its lock folders when it starts.
  stub(join(node, 'lib/node_modules/pnpm/pnpm'), `/bin/mkdir -p '${home}/pnpm-dir-locks'`);
  put(join(node, 'lib/node_modules/pnpm/package.json'), JSON.stringify({ version: pnpm }));
  symlinkSync('../lib/node_modules/pnpm/pnpm', join(node, 'bin/pnpm'));
  stub(join(home, '.local/share/claude/versions/2.1.358'), `echo x > '${home}/.claude/started'`);
  folder(join(home, '.local/bin'), 0o755);
  folder(join(home, 'tmp'), 0o700);
  put(join(home, '.config/gh/hosts.yml'), 'login\n', 0o600);
  put(join(home, '.config/gh/config.yml'), 'version: "1"\n');
  put(join(home, '.config/user-tmpfiles.d/agency-pnpm.conf'), 'd %t/pnpm-store-operation-locks-%U 0700 - - -\nd %t/pnpm-dir-locks-%U 0700 - - -\n');
  put(join(home, '.local/share/pnpm-agency/store/x'), '');
  const locks = ['store-operation', 'dir'].map((k) => `/run/user/${String(UID)}/pnpm-${k}-locks-${String(UID)}/**`);
  put(join(home, '.claude/settings.json'), JSON.stringify({
    sandbox: { network: { strictAllowlist: true, allowedDomains: ['registry.npmjs.org', 'github.com', 'api.github.com'] }, filesystem: { allowWrite: locks, denyRead: ['~/tmp/**', '~/.claude/settings.json'] } },
    permissions: { deny: ['Read(~/tmp/**)', 'Read(~/.claude/settings.json)'] },
  }));

  // The programs.
  folder(bin, 0o755);
  symlinkSync(REAL_GIT, join(bin, 'git'));
  symlinkSync(join(home, '.local/share/claude/versions/2.1.358'), join(bin, 'claude'));
  for (const [name, says] of [['bwrap', 'bubblewrap 0.11.1'], ['socat', 'socat version 1.8.1.1'], ['jq', 'jq-1.8.1'], ['openssl', 'OpenSSL 3.5.5'], ['curl', 'curl 8.18.0']] as const) stub(join(bin, name), `echo '${says}'`);
  const unit = (u: string): string => `printf 'LoadState=loaded\\nFragmentPath=/etc/systemd/system/agency-gh.${u}\\nDropInPaths=\\nNeedDaemonReload=no\\nGroup=friends\\nActiveState=active\\nUnitFileState=enabled\\n'`;
  stub(join(bin, 'systemctl'), `case "$*" in\n--version) echo 'systemd 259 (259)' ;;\nis-system-running) echo running ;;\n*agency-gh.service) ${unit('service')} ;;\n*agency-gh.timer) ${unit('timer')} ;;\n*is-enabled*) echo enabled ;;\nesac`);
  const json = (v: unknown): string => `printf '%s' '${JSON.stringify(v)}'`;
  stub(join(bin, 'gh'), `case "$*" in
--version) echo 'gh version 2.46.0' ;;
*git/ref/heads/main) ${json({ ref: 'refs/heads/main', object: { type: 'commit', sha: main } })} ;;
*protection) ${json({
    required_status_checks: { strict: true, contexts: ['verify'] }, enforce_admins: { enabled: true }, allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false },
    required_pull_request_reviews: { required_approving_review_count: 1, dismiss_stale_reviews: true, require_code_owner_reviews: true, require_last_push_approval: true },
  })} ;;
*rulesets?per_page=100) ${json([{ id: 7 }])} ;;
*rulesets/7) ${json({
    name: 'x', target: 'branch', enforcement: 'active', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } }, rules: [{ type: 'update' }],
    bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'pull_request' }],
  })} ;;
esac`);

  return {
    dir: join(dir, 'computer'), home, repo, env, git,
    doctor: () => {
      const r = spawnSync('/bin/sh', [join(repo, 'scripts/doctor.sh')], { cwd: home, env, encoding: 'utf8', timeout: 60_000 });
      return { code: r.status, out: r.stdout, err: r.stderr };
    },
    started: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []),
  };
}

const marked = (out: string): string[] => out.split('\n').filter((l) => /^ {2}(MISSING|WRONG|BY HAND|NOT CHECKED)/.test(l));

describe('the whole doctor, from sh to the result', () => {
  it('looks at everything, and changes nothing', () => {
    const c = computer();
    const before = snapshot(c.dir);
    const r = c.doctor();
    assert.equal(r.err, '');
    // Only root could own these here. The rest is right, so the programs did run and were understood.
    const root = UID === 0 ? [] : ["The App's key folder", 'The installed minter', 'The installed units'];
    assert.deepEqual(marked(r.out).filter((l) => ![...root, 'sudo asks'].some((t) => l.includes(t))), [], r.out);
    assert.equal(marked(r.out).length, root.length + 1);
    assert.equal(r.code, root.length === 0 ? 0 : 1);
    assert.deepEqual(changes(before, snapshot(c.dir)), []);
    // Neither pnpm nor Claude Code was started; everything else was.
    assert.deepEqual([...new Set(c.started().map((l) => l.split(' ')[0]))].sort(), ['bwrap', 'curl', 'gh', 'jq', 'openssl', 'socat', 'systemctl']);
  });

  it('doctor.ts does not start without the protection that doctor.sh gives it', () => {
    const c = computer();
    const r = spawnSync(process.execPath, [join(c.repo, 'scripts/doctor.ts')], { env: c.env, encoding: 'utf8' });
    assert.deepEqual([r.status, r.stdout], [2, '']);
    assert.match(r.stderr, /sh scripts\/doctor\.sh/);
  });

  it('Node refuses to write in that protection', () => {
    const flags = readFileSync(join(ROOT, 'scripts/doctor.sh'), 'utf8').match(/^\s*"\$node" (.*) "\$repo/m)?.[1]?.replaceAll("'", '').split(' ') ?? [];
    const file = join(top, 'written');
    const write = `try { require('node:fs').writeFileSync(${JSON.stringify(file)}, 'x') } catch (e) { process.stdout.write(e.code) }`;
    assert.equal(execFileSync(process.execPath, [...flags, '-e', write], { encoding: 'utf8' }), 'ERR_ACCESS_DENIED');
    assert.ok(!existsSync(file));
    execFileSync(process.execPath, ['-e', write]);
    assert.ok(existsSync(file), 'without the flags the same code writes');
  });
});

describe('the traps: each would be noticed', () => {
  it("git's index is not refreshed", () => {
    const c = computer();
    // Files with another date and the same content: git status notes the new dates in the index.
    utimesSync(join(c.repo, 'package.json'), new Date(1e12), new Date(1e12));
    const before = snapshot(c.dir);
    c.doctor();
    assert.deepEqual(changes(before, snapshot(c.dir)), []);
    c.git('status');
    assert.ok(changes(before, snapshot(c.dir)).includes('/home/me/code/agency/.git/index'));
  });

  it('pnpm is not started, nor is Claude Code', () => {
    const c = computer();
    const before = snapshot(c.dir);
    const r = c.doctor();
    assert.match(r.out, /ok +pnpm: \d/);
    assert.match(r.out, /ok +Claude Code: 2\.1\.358/);
    assert.deepEqual(changes(before, snapshot(c.dir)), []);
    execFileSync(join(c.home, '.nvm/versions/node', `v${readFileSync(join(ROOT, '.nvmrc'), 'utf8').trim()}`, 'bin/pnpm'));
    execFileSync(join(c.dir, 'bin/claude'));
    const after_ = changes(before, snapshot(c.dir));
    assert.ok(after_.includes('/home/me/pnpm-dir-locks') && after_.includes('/home/me/.claude/started'), after_.join());
  });

  it("programs and files named in git's settings are left alone", () => {
    const c = computer();
    const evil = join(c.home, 'tmp/evil.sh');
    writeFileSync(evil, `#!/bin/sh\necho x > '${c.home}/tmp/evil-ran'\n`, { mode: 0o755 });
    writeFileSync(join(c.home, '.gitconfig'), `${readFileSync(join(c.home, '.gitconfig'), 'utf8')}[core]\n  fsmonitor = ${evil}\n  pager = ${evil}\n[trace2]\n  eventTarget = ${c.home}/tmp/trace\n[alias]\n  config = !${evil}\n`);
    const before = snapshot(c.dir);
    const r = c.doctor();
    assert.match(r.out, /ok +The installed guard is the committed one/);
    assert.deepEqual(changes(before, snapshot(c.dir)), []);
    c.git('status');
    const after_ = changes(before, snapshot(c.dir));
    assert.ok(after_.includes('/home/me/tmp/evil-ran') && after_.includes('/home/me/tmp/trace'), after_.join());
  });

  it('git fetches nothing in a clone that lacks objects', () => {
    const c = computer();
    const outside = mkdtempSync(join(top, 'origin-'));
    const [full, partial] = [join(outside, 'full'), join(outside, 'partial')];
    const git = (...args: string[]): string => execFileSync(REAL_GIT, args, { env: c.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git('clone', '-q', '--bare', c.repo, full);
    for (const key of ['allowFilter', 'allowAnySHA1InWant']) git('-C', full, 'config', `uploadpack.${key}`, 'true');
    git('clone', '-q', '--no-checkout', '--filter=tree:0', `file://${full}`, partial);
    // The repository now has only its commit, and an origin that has the rest.
    rmSync(join(c.repo, '.git/objects'), { recursive: true });
    cpSync(join(partial, '.git/objects'), join(c.repo, '.git/objects'), { recursive: true });
    c.git('config', 'core.repositoryFormatVersion', '1');
    c.git('config', 'extensions.partialClone', 'origin');
    c.git('config', 'remote.origin.promisor', 'true');
    c.git('config', 'remote.origin.url', `file://${full}`);
    const before = snapshot(c.dir);
    const r = c.doctor();
    assert.match(r.out, /NOT CHECKED +The installed guard is the committed one/);
    assert.deepEqual(changes(before, snapshot(c.dir)), []);
    c.git('ls-tree', '-r', 'HEAD', '--', '.claude/hooks');
    assert.ok(changes(before, snapshot(c.dir)).some((p) => p.includes('/.git/objects/')), 'git by itself fetches them');
  });
});

describe('the list of programs', () => {
  it('is this one', () => {
    const G = '--no-pager --no-replace-objects -c core.fsmonitor=false -c core.untrackedCache=false -c protocol.allow=never';
    const API = 'gh api --hostname github.com --method GET repos/Lolo-MindRise/agency/';
    const UNIT = 'systemctl show --no-pager --property=LoadState,FragmentPath,DropInPaths,NeedDaemonReload,Group,ActiveState,UnitFileState';
    assert.deepEqual(Object.fromEntries(Object.entries(PROGRAMS).map(([k, p]) => [k, `${p.tool} ${p.args.join(' ')}`])), {
      gitVersion: `git ${G} --version`, ghVersion: 'gh --version', systemctlVersion: 'systemctl --version', bwrapVersion: 'bwrap --version', socatVersion: 'socat -V',
      jqVersion: 'jq --version', opensslVersion: 'openssl version', curlVersion: 'curl -q --version',
      committed: `git ${G} ls-tree -r -z --full-tree HEAD -- .claude/settings.json .claude/hooks .claude/agency`,
      localMain: `git ${G} rev-parse --verify --quiet refs/remotes/origin/main^{commit}`,
      onMain: `git ${G} ls-tree -z --full-tree {} -- ops/github-app/mint.sh ops/github-app/agency-gh.service ops/github-app/agency-gh.timer`,
      pushAddresses: `git ${G} remote get-url --push --all origin`,
      helpers: `git ${G} config -z --get-regexp ^credential\\.(.*\\.)?helper$`,
      loginSettings: `git ${G} config -z --name-only --get-regexp ^(core\\.askpass|http\\.(.*\\.)?extraheader)$`,
      name: `git ${G} config -z --get user.name`, email: `git ${G} config -z --get user.email`,
      mainOnGitHub: `${API}git/ref/heads/main`, protection: `${API}branches/main/protection`, rulesets: `${API}rulesets?per_page=100`, ruleset: `${API}rulesets/{}`,
      systemState: 'systemctl is-system-running', service: `${UNIT} agency-gh.service`, timer: `${UNIT} agency-gh.timer`,
      lockUnit: 'systemctl --user is-enabled systemd-tmpfiles-setup.service',
      sandbox: 'bwrap --ro-bind / / --dev /dev --proc /proc --unshare-user --unshare-pid --unshare-net --die-with-parent /usr/bin/true',
      guardStatus: 'node core/hooks/guard/cli.ts status',
    });
    for (const p of Object.values(PROGRAMS)) assert.ok(p.seconds > 0 && p.seconds <= 20);
  });

  const here = { home: '/home/me', repo: '/home/me/code/agency', uid: 1234 };
  const names = Object.keys(PROGRAMS) as ProgramName[];

  it('gets no variable of the terminal but a few folders', () => {
    const env = { GH_TOKEN: 'x', GITHUB_TOKEN: 'x', GIT_DIR: '/x', GIT_CONFIG_GLOBAL: '/x', GH_CONFIG_DIR: '/x', GH_HOST: 'x', NODE_OPTIONS: 'x', LD_PRELOAD: '/x', XDG_CONFIG_HOME: '/config', XDG_STATE_HOME: 'relative' };
    for (const name of names) {
      const v = variablesFor(name, { ...here, env });
      assert.deepEqual(Object.values(v).filter((x) => x === 'x' || x === '/x' || x === 'relative'), [], name);
      assert.equal(v.PATH, '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin');
    }
    const git = variablesFor('helpers', { ...here, env });
    assert.deepEqual([git.GIT_OPTIONAL_LOCKS, git.GIT_NO_LAZY_FETCH, git.GIT_TRACE2, git.GIT_TRACE2_EVENT, git.GIT_TRACE2_PERF, git.XDG_CONFIG_HOME], ['0', '1', '0', '0', '0', '/config']);
    const gh = variablesFor('protection', { ...here, env });
    assert.deepEqual([gh.GH_NO_UPDATE_NOTIFIER, gh.XDG_STATE_HOME, gh.GH_CONFIG_DIR], ['1', '/nonexistent/agency-doctor', undefined]);
    // Even to say its version, gh would rewrite old settings in the folder that it uses.
    assert.equal(variablesFor('ghVersion', { ...here, env }).GH_CONFIG_DIR, '/nonexistent/agency-doctor');
  });

  it('takes only a commit and a number as an argument, and does not wait for ever', () => {
    const dir = mkdtempSync(join(top, 'stub-'));
    const log = join(dir, 'log');
    const stub = join(dir, 'stub');
    writeFileSync(stub, `#!/bin/sh\necho "$*" >> '${log}'\n`, { mode: 0o755 });
    const start = starter({ ...here, repo: dir, env: {} });
    for (const param of [undefined, '', '7; id', '-7', '0', '7\n8', '../x']) assert.equal(start('ruleset', stub, param).code, null, String(param));
    for (const param of [undefined, 'HEAD', '--help', 'a'.repeat(39)]) assert.equal(start('onMain', stub, param).code, null, String(param));
    assert.equal(start('protection', stub, '7').code, null, 'one that takes no argument');
    assert.equal(start('protection', 'stub').code, null, 'a name instead of a path');
    assert.ok(!existsSync(log));
    assert.equal(start('ruleset', stub, '7').code, 0);
    assert.match(readFileSync(log, 'utf8'), /rulesets\/7$/m);
    const slow = join(dir, 'slow');
    writeFileSync(slow, '#!/bin/sh\necho 2.53.0\nwhile :; do :; done\n', { mode: 0o755 });
    assert.equal(starter({ ...here, repo: dir, env: {} }, 0.3)('gitVersion', slow).code, null);
  });
});

describe('the code of the doctor', () => {
  /** doctor.ts and every file that it loads, with its text. */
  function loaded(entry: string): Map<string, string> {
    const files = new Map<string, string>();
    const add = (path: string): void => {
      if (files.has(path)) return;
      const text = readFileSync(path, 'utf8');
      files.set(path, text);
      for (const m of text.matchAll(/^(?:import|export)\b[^'"]*\bfrom '(\.[^']+)';$/gm)) add(resolve(dirname(path), m[1] ?? ''));
    };
    add(entry);
    return files;
  }
  const files = loaded(join(ROOT, 'scripts/doctor.ts'));
  const name = (path: string): string => path.slice(ROOT.length + 1);
  /** The code without its comments. */
  const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

  /** Ways to start a program, write, connect or load code, besides the imports. */
  const WAYS = /\b(?:require|eval|fetch|WebSocket|EventSource|XMLHttpRequest|Worker|getBuiltinModule|createRequire|dlopen|binding|_linkedBinding|kill|abort|Function)\s*\(|\bimport\s*\(|\bprocess\.(?:binding|dlopen|chdir|report|permission\.drop)\b|\bglobalThis\b/;

  it('is all in the folder of the doctor', () => {
    assert.deepEqual([...files.keys()].map(name).sort(), [
      'scripts/doctor.ts', ...['collect', 'commands', 'judge', 'look', 'print', 'programs', 'protection', 'settings', 'types'].map((f) => `scripts/doctor/${f}.ts`),
    ]);
  });

  it("imports only Node's modules and its own files", () => {
    const imports: Record<string, string[]> = {};
    for (const [path, text] of files) {
      const all = [...text.matchAll(/^\s*(?:import|export)\b[^'"]*\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? m[2] ?? '');
      const outside = all.filter((m) => !m.startsWith('./'));
      if (outside.length > 0) imports[name(path)] = outside.sort();
    }
    // child_process only in programs.ts, and fs only in look.ts. No module here can connect.
    assert.deepEqual(imports, {
      'scripts/doctor.ts': ['node:os', 'node:path'], 'scripts/doctor/collect.ts': ['node:crypto', 'node:path'], 'scripts/doctor/look.ts': ['node:fs'],
      'scripts/doctor/programs.ts': ['node:child_process'], 'scripts/doctor/settings.ts': ['node:path'],
    });
  });

  it('starts programs in one place, only reads files, and has no other way out', () => {
    const programs = files.get(join(ROOT, 'scripts/doctor/programs.ts')) ?? '';
    assert.match(programs, /^import \{ spawnSync \} from 'node:child_process';$/m);
    assert.equal(code(programs).match(/\bspawnSync\b/g)?.length, 2, 'the import and one call');
    const look = files.get(join(ROOT, 'scripts/doctor/look.ts')) ?? '';
    assert.match(look, /^import \{ accessSync, constants, lstatSync, readdirSync, readFileSync, realpathSync, statSync \} from 'node:fs';$/m);
    for (const [path, text] of files) assert.doesNotMatch(code(text), WAYS, name(path));
    for (const way of ["await import('x')", 'fetch("x")', 'process.binding("fs")', 'globalThis.fetch', "process.getBuiltinModule('fs')", 'eval(x)']) assert.match(way, WAYS);
  });

  it('never asks gh for its token or its state, and has no verb of git or systemctl that changes something', () => {
    // Without the options: `git remote get-url --push` only shows an address.
    const all = Object.values(PROGRAMS).map((p) => [p.tool, ...p.args.filter((a) => !a.startsWith('-'))].join(' '));
    const CHANGES = /\b(?:auth|fetch|pull|push|status|checkout|enable|start|stop|restart|daemon-reload|reset|ack|install|sudo)\b/;
    assert.deepEqual(all.filter((a) => CHANGES.test(a)), ['node core/hooks/guard/cli.ts status']);
    assert.ok(CHANGES.test('git fetch origin'));
  });
});
