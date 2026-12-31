// The half of the machine doctor that finds facts, on an invented computer in a temporary folder. The
// programs are answers in this file: nothing is started. Secrets are planted wherever a real computer can
// have one, and no fact and no line may hold any of them.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { doctor } from '../../scripts/doctor.ts';
import { blobId, collect, isProtection, isRuleset, type Place } from '../../scripts/doctor/collect.ts';
import { shellWord } from '../../scripts/doctor/commands.ts';
import { disk, type Look } from '../../scripts/doctor/look.ts';
import type { Answer, ProgramName, Start } from '../../scripts/doctor/programs.ts';
import { blocked, got, type Facts } from '../../scripts/doctor/types.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const SECRET = ['fake', 'secret', 'of', 'the', 'doctor', 'tests'].join('-');
const COMMIT = 'a'.repeat(40);
const top = mkdtempSync(join(tmpdir(), 'agency-doctor-'));
after(() => rmSync(top, { recursive: true, force: true }));

const UID = process.getuid?.() ?? 0;
const GID = process.getgid?.() ?? 0;
const TOOLS = ['git', 'gh', 'systemctl', 'bwrap', 'socat', 'jq', 'openssl', 'curl'];
const LOCKFILE = "lockfileVersion: '9.0'\npackages: {}\n";
const HELPERS = 'credential.https://github.com.helper\n\0credential.https://github.com.helper\n!/usr/bin/gh auth git-credential\0';
const protection = {
  required_status_checks: { strict: true, contexts: ['verify'] },
  required_pull_request_reviews: { required_approving_review_count: 1, dismiss_stale_reviews: true, require_code_owner_reviews: true, require_last_push_approval: true },
  enforce_admins: { enabled: true }, allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false },
};
const ruleset = {
  id: 7, name: 'main-only-manuel', target: 'branch', enforcement: 'active', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
  rules: [{ type: 'update' }], bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'pull_request' }],
};

interface Computer {
  place: Place;
  /** What each program answers; one that is not here gives nothing. */
  answers: Partial<Record<ProgramName, Partial<Answer>>>;
  started: { name: ProgramName; path: string; param: string | undefined }[];
  opened: string[];
  look: Look;
  start: Start;
  home: (path: string, content?: string, mode?: number) => string;
  repo: (path: string, content?: string, mode?: number) => string;
  sys: (path: string, content?: string, mode?: number) => string;
}

let n = 0;
/** A computer where everything is right, as far as a test without root can make it. */
function computer(): Computer {
  const dir = join(top, String(n++));
  const put = (base: string) => (path: string, content?: string, mode = 0o644): string => {
    const full = join(base, path);
    if (content !== undefined) {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content, { mode });
      chmodSync(full, mode);
    }
    return full;
  };
  const [home, repo, sys] = [put(join(dir, 'home/me')), put(join(dir, 'home/me/code/agency')), put(join(dir, 'root'))];
  const folder = (path: string, mode = 0o755): void => {
    mkdirSync(path, { recursive: true });
    chmodSync(path, mode);
  };

  for (const t of TOOLS) sys(`usr/bin/${t}`, '', 0o755);
  sys('proc/sys/kernel/osrelease', '6.6.87-microsoft-standard-WSL2\n');
  folder(sys('run/systemd/system'));
  sys('etc/passwd', `root:x:0:0::/root:/bin/sh\nagency-mint:x:${String(UID)}:990::/:/usr/sbin/nologin\n`);
  sys('etc/group', `root:x:0:\nfriends:x:${String(GID)}:\n`);
  sys('etc/agency-app/private-key.pem', SECRET, 0o400);
  folder(sys('etc/agency-app'), 0o700);
  sys('usr/local/lib/agency-app/mint.sh', 'minter\n', 0o755);
  sys('etc/systemd/system/agency-gh.service', 'service\n');
  sys('etc/systemd/system/agency-gh.timer', 'timer\n');
  sys('run/agency-gh/hosts.yml', SECRET, 0o640);
  sys('run/agency-gh/config.yml', 'version: "1"\n', 0o640);
  folder(sys('run/agency-gh'), 0o750);
  for (const k of ['store-operation', 'dir']) folder(sys(`run/user/${String(UID)}/pnpm-${k}-locks-${String(UID)}`), 0o700);

  const bin = '.nvm/versions/node/v26.15.1';
  home(`${bin}/bin/node`, '', 0o755);
  home(`${bin}/lib/node_modules/pnpm/pnpm`, '', 0o755);
  home(`${bin}/lib/node_modules/pnpm/package.json`, '{"version": "12.30.1"}');
  symlinkSync('../lib/node_modules/pnpm/pnpm', home(`${bin}/bin/pnpm`));
  home('.local/share/claude/versions/2.1.358', '', 0o755);
  folder(home('.local/bin'));
  symlinkSync(home('.local/share/claude/versions/2.1.358'), home('.local/bin/claude'));
  const locks = ['store-operation', 'dir'].map((k) => `/run/user/${String(UID)}/pnpm-${k}-locks-${String(UID)}/**`);
  home('.claude/settings.json', JSON.stringify({
    sandbox: { network: { strictAllowlist: true, allowedDomains: ['registry.npmjs.org', 'github.com', 'api.github.com'] }, filesystem: { allowWrite: locks } },
    env: { SOME_KEY: SECRET },
  }));
  home('.config/gh/hosts.yml', `github.com:\n    oauth_token: ${SECRET}\n`, 0o600);
  home('.config/gh/config.yml', `version: "1"\neditor: ${SECRET}\n`);
  home('.config/user-tmpfiles.d/agency-pnpm.conf', '# note\nd %t/pnpm-store-operation-locks-%U 0700 - - -\nd %t/pnpm-dir-locks-%U 0700 - - -\n');
  home('.local/share/pnpm-agency/store/v11/x', '');
  for (const f of ['.ssh/id_ed25519', '.npmrc', '.git-credentials', '.claude/.credentials.json', '.env']) home(f, SECRET, 0o600);

  repo('.nvmrc', '26.15.1\n');
  repo('package.json', '{"packageManager": "pnpm@12.30.1"}');
  repo('pnpm-lock.yaml', `---\npackageManager: x\n---\n${LOCKFILE}`);
  repo('node_modules/.pnpm/lock.yaml', LOCKFILE);
  repo('scripts/doctor/checks.txt', readFileSync(join(ROOT, 'scripts/doctor/checks.txt'), 'utf8'));
  const guard = { '.claude/hooks/agency-guard/guard.sh': 'guard\n', '.claude/agency/guard.json': '{}\n' };
  const hidden = ['~/.ssh/**', '~/.npmrc', '~/.git-credentials', '~/.claude/.credentials.json', '~/.claude/settings.json', '~/.env', '~/.config/gh/**'];
  const settings = JSON.stringify({
    sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, filesystem: { denyRead: hidden } }, permissions: { deny: hidden.map((h) => `Read(${h})`) },
    hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'guard' }] }] },
  });
  for (const [path, text] of Object.entries({ ...guard, '.claude/settings.json': settings })) repo(path, text);
  repo('sandbox/.env', SECRET, 0o600);
  const tree = (files: Record<string, string>): string => Object.entries(files).map(([path, text]) => `100644 blob ${blobId(Buffer.from(text))}\t${path}\0`).join('');
  const unit = (name: string): string => `LoadState=loaded\nFragmentPath=/etc/systemd/system/agency-gh.${name}\nDropInPaths=\nNeedDaemonReload=no\nActiveState=active\nUnitFileState=enabled\n`;

  const c: Computer = {
    place: {
      root: join(dir, 'root'), home: join(dir, 'home/me'), repo: join(dir, 'home/me/code/agency'), uid: UID, gid: GID, platform: 'linux',
      env: { PATH: `${join(dir, 'root/usr/bin')}:${home('.local/bin')}`, HOME: join(dir, 'home/me'), WSL_DISTRO_NAME: 'Ubuntu', SOME_VARIABLE: SECRET },
      node: { path: home(`${bin}/bin/node`), version: '26.15.1' },
    },
    answers: {
      gitVersion: { out: 'git version 2.53.0\n' }, ghVersion: { out: 'gh version 2.46.0 (2025-12-13 Ubuntu 2.46.0-4)\n' }, systemctlVersion: { out: 'systemd 259 (259.1-1ubuntu3)\n' },
      bwrapVersion: { out: 'bubblewrap 0.11.1\n' }, socatVersion: { out: 'socat by Gerhard Rieger and contributors\nsocat version 1.8.1.1 on 03 Jul\n' },
      jqVersion: { out: 'jq-1.8.1\n' }, opensslVersion: { out: 'OpenSSL 3.5.5 27 Jan 2026\n' }, curlVersion: { out: 'curl 8.18.0 (x86_64-pc-linux-gnu) libcurl/8.18.0\n' },
      committed: { out: tree({ ...guard, '.claude/settings.json': settings }) },
      localMain: { out: `${COMMIT}\n` },
      onMain: { out: tree({ 'ops/github-app/mint.sh': 'minter\n', 'ops/github-app/agency-gh.service': 'service\n', 'ops/github-app/agency-gh.timer': 'timer\n' }) },
      pushAddresses: { out: 'https://github.com/Lolo-MindRise/agency.git\n' },
      helpers: { out: HELPERS },
      loginSettings: { code: 1 },
      name: { out: `${SECRET}\0` }, email: { out: `${SECRET}\0` },
      mainOnGitHub: { out: JSON.stringify({ ref: 'refs/heads/main', object: { type: 'commit', sha: COMMIT } }) },
      protection: { out: JSON.stringify(protection) },
      rulesets: { out: JSON.stringify([{ id: 7, name: 'main-only-manuel' }]) },
      ruleset: { out: JSON.stringify(ruleset) },
      systemState: { code: 1, out: 'degraded\n' },
      service: { out: `${unit('service')}Group=friends\n` }, timer: { out: unit('timer') },
      lockUnit: { out: 'enabled\n' },
      sandbox: {},
      guardStatus: { out: 'Project: /x\nTripwire: not set\nRepeat locks: none\nOpen calls with a snapshot: 0 (running)\nPost-checks: 0 running, 0 past their timeout\nWarnings: none\n'
        + 'gh token folder of the agents: /run/agency-gh, as it must be (.claude/settings.json)\n' },
    },
    started: [], opened: [], home, repo, sys,
    look: {
      ...disk,
      bytes: (path) => {
        c.opened.push(path);
        return disk.bytes(path);
      },
      text: (path) => {
        c.opened.push(path);
        return disk.text(path);
      },
    },
    start: (name, path, param) => {
      c.started.push({ name, path, param });
      const a = c.answers[name];
      return a === undefined ? { code: null, out: '', err: '' } : { code: 0, out: '', err: '', ...a };
    },
  };
  return c;
}

const facts = (c: Computer): Facts => {
  const f = collect(c.place, c.look, c.start).facts;
  assert.ok(!JSON.stringify(f).includes(SECRET), 'a secret is in the facts');
  return f;
};
/** The facts of a computer after one change. */
const after_ = (alter: (c: Computer) => void): Facts => {
  const c = computer();
  alter(c);
  return facts(c);
};
const run = (c: Computer, args: string[] = [], screen = true): { code: number; out: string; err: string } => {
  const r = { code: 0, out: '', err: '' };
  r.code = doctor({ args, place: c.place, look: c.look, start: c.start, screen, print: (t) => void (r.out += t), complain: (t) => void (r.err += t) });
  assert.ok(!`${r.out}${r.err}`.includes(SECRET), `a secret is in the output:\n${r.out}${r.err}`);
  return r;
};

describe('a computer where everything is right', () => {
  it('gives every fact', () => {
    const f = facts(computer());
    const not = Object.entries(f).filter(([k, v]) => k !== 'tools' && typeof v === 'object' && 'got' in v && !v.got);
    assert.deepEqual(not, []);
    assert.deepEqual(Object.fromEntries(Object.entries(f.tools).map(([k, t]) => [k, t.got && t.value.state === 'there' ? t.value.version : t])), {
      git: '2.53.0', gh: '2.46.0', systemctl: '259', bwrap: '0.11.1', socat: '1.8.1.1', jq: '1.8.1', openssl: '3.5.5', curl: '8.18.0', claude: '2.1.358',
    });
    assert.deepEqual(f.kernel, got('6.6.87-microsoft-standard-WSL2'));
    assert.deepEqual(f.systemd, got('degraded'));
    assert.deepEqual(f.node, got({ version: '26.15.1', inPlace: true }));
    assert.deepEqual(f.pnpm, got({ version: '12.30.1', want: '12.30.1' }));
    assert.deepEqual(f.sandbox, got({ starts: true, appArmor: false }));
    assert.deepEqual([f.guardFiles, f.settingsFile], [got({ changed: 0, missing: 0, extra: 0 }), got({ changed: 0, missing: 0, extra: 0 })]);
    assert.deepEqual(f.guard, got({ tripped: false, locks: 0, warnings: 0, tokenPath: true }));
    assert.ok(f.installed.got && f.main.got);
    assert.deepEqual([f.installed.value.minter.id, f.installed.value.service.id, f.installed.value.timer.id], [f.main.value.minter, f.main.value.service, f.main.value.timer]);
    assert.deepEqual(f.service, got({ loaded: true, ownFile: true, otherDropIns: 0, stale: false, group: 'friends', active: 'active', enabled: 'enabled' }));
    assert.deepEqual(f.group, got('friends'));
    assert.ok(f.tokenFolder.got && f.tokenFolder.value.minterUser === UID && f.tokenFolder.value.token?.mode === 0o640);
    assert.deepEqual([f.oldToken, f.pushAddresses, f.helpers], [got(false), got({ right: 1, other: 0 }), got({ gh: 1, other: 0, settings: 0 })]);
    assert.deepEqual([f.lockEntry, f.lockUnit, f.packages, f.hasName, f.hasEmail], [got('right'), got('enabled'), got('right'), got(true), got(true)]);
    assert.ok(f.store.got && f.store.value.filled);
    assert.deepEqual(f.open, got([]));
    assert.deepEqual([f.protection, f.rulesets], [got(protection), got([ruleset])]);
  });

  it('gives lines that are all ok, but for what only root can own here and what is by hand', () => {
    const r = run(computer());
    const not = r.out.split('\n').filter((l) => /^ {2}(MISSING|WRONG|BY HAND|NOT CHECKED)/.test(l)).map((l) => l.replace(/^ {2}(\S+(?: \S+)?) +([^:]*):.*/, '$1 $2'));
    // The invented key, minter and units belong to whoever runs the tests.
    assert.deepEqual(not, UID === 0 ? ['BY HAND sudo asks for a password']
      : ["WRONG The App's key folder is closed to you", 'WRONG The installed minter is the one on main', 'WRONG The installed units are the ones on main', 'BY HAND sudo asks for a password']);
  });
});

describe('what the doctor opens', () => {
  it('only these files: never a key, a token or a login', () => {
    const c = computer();
    run(c);
    const from = (p: string): string => p.replace(c.place.repo, 'repo').replace(c.place.home, '~').replace(c.place.root, '');
    assert.deepEqual([...new Set(c.opened.map(from))].sort(), [
      '/etc/group', '/etc/passwd', '/etc/systemd/system/agency-gh.service', '/etc/systemd/system/agency-gh.timer',
      '/proc/sys/kernel/apparmor_restrict_unprivileged_userns', '/proc/sys/kernel/osrelease', '/usr/local/lib/agency-app/mint.sh',
      'repo/.claude/agency/guard.json', 'repo/.claude/hooks/agency-guard/guard.sh', 'repo/.claude/settings.json', 'repo/.claude/settings.local.json', 'repo/.nvmrc',
      'repo/node_modules/.pnpm/lock.yaml', 'repo/package.json', 'repo/pnpm-lock.yaml', 'repo/scripts/doctor/checks.txt',
      '~/.claude/settings.json', '~/.config/gh/config.yml', '~/.config/user-tmpfiles.d/agency-pnpm.conf',
      '~/.nvm/versions/node/v26.15.1/lib/node_modules/pnpm/package.json',
    ].sort());
  });

  it('starts only what is in the list, from the place where it is', () => {
    const c = computer();
    run(c);
    for (const s of c.started) assert.ok(s.path.startsWith(join(c.place.root, 'usr/bin/')) || (s.name === 'guardStatus' && s.path === c.place.node.path), s.path);
    assert.deepEqual(c.started.filter((s) => s.param !== undefined).map((s) => [s.name, s.param]), [['onMain', COMMIT], ['ruleset', '7']]);
  });

  it('a pipe in the place of a settings file does not stop it', () => {
    const c = computer();
    rmSync(c.home('.claude/settings.json'));
    symlinkSync('/dev/zero', c.home('.claude/settings.json'));
    assert.deepEqual(facts(c).userSettings, blocked('user-settings'));
  });
});

describe('secrets never reach the output', () => {
  it('when a settings file is broken', () => {
    for (const text of [`{"env": {"GH_TOKEN": "${SECRET}" oops`, `${SECRET}`, `{"env": "${SECRET}"}`]) {
      const c = computer();
      c.home('.claude/settings.json', text);
      c.repo('.claude/settings.local.json', text);
      const r = run(c);
      assert.match(r.out, /NOT CHECKED +Hosts that are not listed are refused: ~\/\.claude\/settings\.json cannot be read/);
      // The last one is JSON, and what it says about files can be read.
      if (!text.endsWith('"}')) assert.match(r.out, /NOT CHECKED +Agents cannot open your private folders/);
    }
  });

  it('from the environment, git and GitHub', () => {
    const c = computer();
    Object.assign(c.place.env, { GH_TOKEN: SECRET, GIT_ASKPASS: SECRET, ANTHROPIC_MODEL: SECRET });
    Object.assign(c.answers, {
      helpers: { out: `${HELPERS}credential.https://user:${SECRET}@github.com.helper\nstore --file ${SECRET}\0` },
      loginSettings: { out: `http.https://${SECRET}@github.com/.extraheader\0` },
      pushAddresses: { out: `https://user:${SECRET}@github.com/Lolo-MindRise/agency.git\n` },
      protection: { code: 1, out: `{"message": "${SECRET}"}`, err: `gh: ${SECRET} (HTTP 500)` },
      rulesets: { out: `[${SECRET}` },
      guardStatus: { code: 1, out: SECRET, err: SECRET },
    });
    const r = run(c);
    for (const line of [/WRONG +No variable holds or finds a login: [^\n]*GH_TOKEN, GIT_ASKPASS \(this terminal\)/, /WRONG +Pushes go over HTTPS/, /WRONG +Only gh gives git a login/,
      /WRONG +No variable changes the model/, /NOT CHECKED +The tripwire/, /NOT CHECKED +Changes to main/, /NOT CHECKED +Only an administrator/]) assert.match(r.out, line);
  });
});

describe('the local settings can undo the others', () => {
  const local = (json: unknown): string => {
    const c = computer();
    c.repo('.claude/settings.local.json', JSON.stringify(json));
    return run(c).out;
  };

  it('and then no line that they undo is ok', () => {
    const titles = { sandbox: "Agents' commands run in a sandbox", hosts: 'The three hosts, and no other', strict: 'Hosts that are not listed are refused', hooks: 'Hooks are on, and none answers prompts in your place', folders: 'Agents cannot open your private folders' };
    const mark = (out: string, title: string): string => /^ {2}(ok|WRONG|MISSING|BY HAND|NOT CHECKED) /m.exec(out.slice(0, out.indexOf(`${title}:`)).split('\n').at(-1) ?? '')?.[1] ?? '';
    const fine = local({ permissions: { allow: ['Bash(ls)'] } });
    for (const t of Object.values(titles)) assert.equal(mark(fine, t), 'ok', t);
    const cases: [unknown, (keyof typeof titles)[], string][] = [
      [{ sandbox: { enabled: false } }, ['sandbox', 'folders'], 'WRONG'],
      [{ sandbox: { excludedCommands: [SECRET] } }, ['sandbox', 'folders'], 'WRONG'],
      [{ sandbox: { [SECRET]: true } }, ['sandbox', 'folders'], 'BY HAND'],
      [{ sandbox: { network: { strictAllowlist: false } } }, ['strict'], 'WRONG'],
      [{ sandbox: { network: { allowedDomains: [`${SECRET}.example`] } } }, ['hosts'], 'WRONG'],
      [{ disableAllHooks: true }, ['hooks'], 'WRONG'],
      [{ hooks: { PermissionRequest: [{ hooks: [{ command: SECRET }] }] } }, ['hooks'], 'WRONG'],
      [{ hooks: { PreToolUse: [{ hooks: [{ command: SECRET }] }] } }, ['hooks'], 'BY HAND'],
      [{ sandbox: { filesystem: { allowRead: ['~/.ssh'] } } }, ['folders'], 'WRONG'],
    ];
    for (const [json, undone, says] of cases) {
      const out = local(json);
      for (const [k, t] of Object.entries(titles)) assert.equal(mark(out, t), undone.includes(k as keyof typeof titles) ? says : 'ok', `${t}, with ${JSON.stringify(json)}`);
    }
  });
});

describe('private folders', () => {
  const open =(): Computer => {
    const c = computer();
    c.home('invented-client/x', '');
    c.home('invented-notes.txt', '');
    return c;
  };

  it('are a number, and names only with --names on the screen', () => {
    const plain = run(open());
    assert.match(plain.out, /WRONG +Agents cannot open your private folders: 2 places/);
    assert.doesNotMatch(plain.out, /invented/);
    const names = run(open(), ['--names']);
    assert.match(names.out, /"~\/invented-client\/\*\*"/);
    assert.match(names.out, /"Read\(~\/invented-notes\.txt\)"/);
    const file = run(open(), ['--names'], false);
    assert.equal(file.code, 2);
    assert.equal(file.out, '');
    assert.match(file.err, /only on the screen/);
  });

  it('count when their name is not valid text, as old zip files make them', () => {
    const c = computer();
    const odd = (path: string): Buffer => Buffer.concat([Buffer.from(`${path}/cli`), Buffer.from([0xe9]), Buffer.from('nt')]);
    mkdirSync(odd(c.place.home));
    writeFileSync(Buffer.concat([odd(c.place.home), Buffer.from('/x')]), '');
    const f = facts(c).open;
    assert.deepEqual(f.got && f.value.map((e) => e.missing), ['both']);
    // The same outside the home folder, behind a link that is not dead.
    const d = computer();
    mkdirSync(odd(d.place.root));
    symlinkSync(odd(d.place.root), d.home('data'));
    const behind = facts(d).open;
    assert.equal(behind.got && behind.value.length, 1);
    assert.match(run(d).out, /WRONG +Agents cannot open your private folders: 1 places/);
  });

  it('are hidden by the local settings, both lists', () => {
    const c = open();
    const hide = ['~/invented-client/**', '~/invented-notes.txt'];
    c.repo('.claude/settings.local.json', JSON.stringify({ sandbox: { filesystem: { denyRead: hide } }, permissions: { deny: hide.map((h) => `Read(${h})`) } }));
    assert.deepEqual(facts(c).open, got([]));
  });
});

describe('doctor.ts', () => {
  it('refuses inside Claude Code before it looks at anything', () => {
    for (const name of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID']) {
      const c = computer();
      Object.assign(c.place.env, { [name]: '' });
      const r = run(c);
      assert.deepEqual([r.code, r.out, c.opened, c.started], [2, '', [], []]);
      assert.match(r.err, /terminal of your own/);
    }
  });

  it('refuses other options, and folder names that a terminal could obey', () => {
    assert.equal(run(computer(), ['--fix']).code, 2);
    const c = computer();
    const r = run({ ...c, place: { ...c.place, repo: `${c.place.home}/a\u001b[2J` } });
    assert.equal(r.code, 2);
    assert.ok(!r.err.includes('\u001b'));
  });

  it('writes paths so that the shell reads them as one word', () => {
    assert.equal(shellWord('/home/me/code/agency', '/home/me'), '~/code/agency');
    assert.equal(shellWord("/home/me/my code/$(id)'s", '/home/me'), "~/'my code/$(id)'\\''s'");
    assert.equal(shellWord('/srv/agency', '/home/me'), '/srv/agency');
  });
});

describe('programs', () => {
  const bin = (c: Computer, name: string, dir: string): string => {
    mkdirSync(join(c.place.home, dir), { recursive: true });
    const path = join(c.place.home, dir, name);
    writeFileSync(path, '', { mode: 0o755 });
    return join(c.place.home, dir);
  };

  it('missing ones block what needs them', () => {
    const f = after_((c) => {
      for (const t of TOOLS) rmSync(c.sys(`usr/bin/${t}`));
      rmSync(c.home('.local/bin/claude'));
    });
    for (const [name, t] of Object.entries(f.tools)) assert.deepEqual(t, got({ state: 'missing' }), name);
    assert.deepEqual([f.guardFiles, f.settingsFile, f.main, f.helpers, f.pushAddresses, f.hasName, f.hasEmail], Array(7).fill(blocked('git')));
    assert.deepEqual([f.service, f.timer, f.lockUnit, f.systemd], Array(4).fill(blocked('systemctl')));
    assert.deepEqual([f.protection, f.rulesets, f.sandbox], [blocked('gh'), blocked('gh'), blocked('socat')]);
  });

  it('that others can change, or that are in the repository, are not started', () => {
    const c = computer();
    const shared = bin(c, 'git', 'shared');
    chmodSync(shared, 0o777);
    const own = bin(c, 'jq', 'code/agency/node_modules/.bin');
    const writable = bin(c, 'socat', 'tools');
    chmodSync(join(writable, 'socat'), 0o757);
    c.place = { ...c.place, env: { ...c.place.env, PATH: `:.:bin:${shared}:${own}:${writable}:${c.place.env.PATH ?? ''}` } };
    const f = facts(c);
    assert.deepEqual([f.tools.git, f.tools.socat, f.tools.jq], [
      got({ state: 'unsafe', place: '~/shared', why: 'others' }), got({ state: 'unsafe', place: '~/tools/socat', why: 'others' }),
      got({ state: 'unsafe', place: '~/code/agency/node_modules/.bin', why: 'repository' }),
    ]);
    assert.ok(!c.started.some((s) => s.path.startsWith(c.place.home) && s.name !== 'guardStatus'));
    assert.equal(f.tools.curl.got && f.tools.curl.value.state, 'there');
  });

  it('in a folder that others can change are not started, also when PATH has a link to it', () => {
    const c = computer();
    const shared = c.sys('srv/shared');
    mkdirSync(shared, { recursive: true });
    symlinkSync(c.sys('usr/bin/git'), join(shared, 'git'));
    symlinkSync(shared, c.home('bin'));
    c.place = { ...c.place, env: { ...c.place.env, PATH: `${c.home('bin')}:${c.place.env.PATH ?? ''}` } };
    chmodSync(shared, 0o755);
    assert.deepEqual(facts(c).tools.git, got({ state: 'there', version: '2.53.0' }));
    chmodSync(shared, 0o777);
    assert.deepEqual(facts(c).tools.git, got({ state: 'unsafe', place: shared, why: 'others' }));
  });

  it('that lead to a Windows program are not started', () => {
    const c = computer();
    const look: Look = { ...c.look, real: (path) => (path.endsWith('/usr/bin/gh') ? got('/mnt/c/tools/gh') : disk.real(path)) };
    assert.deepEqual(facts({ ...c, look }).tools.gh, got({ state: 'windows' }));
    assert.ok(!c.started.some((s) => s.path.endsWith('/gh')));
  });

  it('that cannot be reached are passed over, as the shell does', () => {
    const c = computer();
    const closed = bin(c, 'jq', 'closed');
    c.place = { ...c.place, env: { ...c.place.env, PATH: `${closed}:${c.place.env.PATH ?? ''}` } };
    const look: Look = { ...c.look, real: (path) => (path.startsWith(closed) ? blocked('file') : disk.real(path)) };
    assert.deepEqual(facts({ ...c, look }).tools.jq, got({ state: 'there', version: '1.8.1' }));
    // Without another one it is missing, not ok.
    rmSync(c.sys('usr/bin/jq'));
    assert.deepEqual(facts({ ...c, look }).tools.jq, got({ state: 'missing' }));
  });

  it('without a version that can be read are not ok', () => {
    for (const a of [{ out: 'no idea\n' }, { code: 1, out: 'git version 2.53.0\n' }, { code: null, out: 'git version 2.53.0\n' }]) {
      const f = after_((c) => void (c.answers.gitVersion = a));
      assert.deepEqual([f.tools.git, f.hasName], [blocked('version'), blocked('git')]);
    }
  });

  it('Claude Code: its version comes from its files, also when npm installed it', () => {
    const f = after_((c) => {
      rmSync(c.home('.local/bin/claude'));
      c.home('lib/node_modules/@anthropic-ai/claude-code/cli.js', '', 0o755);
      c.home('lib/node_modules/@anthropic-ai/claude-code/package.json', '{"version": "2.1.9"}');
      symlinkSync(c.home('lib/node_modules/@anthropic-ai/claude-code/cli.js'), c.home('.local/bin/claude'));
    });
    assert.deepEqual(f.tools.claude, got({ state: 'there', version: '2.1.9' }));
    assert.deepEqual(after_((c) => {
      rmSync(c.home('.local/bin/claude'));
      c.home('.local/bin/claude', '', 0o755);
    }).tools.claude, blocked('version'));
  });

  it('Node and pnpm: only the ones where the session hook looks', () => {
    assert.deepEqual(after_((c) => void (c.place.node.path = c.sys('usr/bin/git'))).node, got({ version: '26.15.1', inPlace: false }));
    assert.deepEqual(after_((c) => c.repo('.nvmrc', 'lts/*\n')).node, blocked('versions-file'));
    assert.deepEqual(after_((c) => rmSync(c.home('.nvm/versions/node/v26.15.1/bin/pnpm'))).pnpm, got({ version: null, want: '12.30.1' }));
    assert.deepEqual(after_((c) => c.home('.nvm/versions/node/v26.15.1/lib/node_modules/pnpm/package.json', '{"version": "12.0.0"}')).pnpm, got({ version: '12.0.0', want: '12.30.1' }));
    assert.deepEqual(after_((c) => {
      const pnpm = c.home('.nvm/versions/node/v26.15.1/bin/pnpm');
      rmSync(pnpm);
      symlinkSync(c.sys('usr/bin/git'), pnpm);
    }).pnpm, blocked('version'));
    assert.deepEqual(after_((c) => {
      const pnpm = c.home('.nvm/versions/node/v26.15.1/bin/pnpm');
      rmSync(pnpm);
      c.home('.nvm/versions/node/v26.15.1/lib/node_modules/corepack/dist/pnpm.js', '', 0o755);
      symlinkSync('../lib/node_modules/corepack/dist/pnpm.js', pnpm);
    }).pnpm, blocked('version'), 'the one of corepack');
    assert.deepEqual(after_((c) => c.repo('package.json', '{"packageManager": "npm@1"}')).pnpm, blocked('versions-file'));
  });
});

describe('the guard and its files', () => {
  it('changed, missing and extra files count', () => {
    assert.deepEqual(after_((c) => c.repo('.claude/hooks/agency-guard/guard.sh', 'guard \n')).guardFiles, got({ changed: 1, missing: 0, extra: 0 }));
    assert.deepEqual(after_((c) => rmSync(c.repo('.claude/agency/guard.json'))).guardFiles, got({ changed: 0, missing: 1, extra: 0 }));
    assert.deepEqual(after_((c) => c.repo('.claude/hooks/agency-guard/guard/new.js', '')).guardFiles, got({ changed: 0, missing: 0, extra: 1 }));
    assert.deepEqual(after_((c) => {
      const f = c.repo('.claude/hooks/agency-guard/guard.sh');
      rmSync(f);
      symlinkSync(c.home('.bashrc', 'guard\n'), f);
    }).guardFiles, got({ changed: 1, missing: 0, extra: 0 }), 'a link is not the file');
    assert.deepEqual(after_((c) => {
      const hooks = Buffer.from(`${c.repo('.claude/hooks/agency-guard')}/`);
      writeFileSync(Buffer.concat([hooks, Buffer.from([0xe9]), Buffer.from('.js')]), '');
    }).guardFiles, got({ changed: 0, missing: 0, extra: 1 }), 'a file whose name is not valid text');
    const f = after_((c) => c.repo('.claude/settings.json', '{}'));
    assert.deepEqual([f.guardFiles, f.settingsFile], [got({ changed: 0, missing: 0, extra: 0 }), got({ changed: 1, missing: 0, extra: 0 })]);
  });

  it('nothing is compared with a list that git did not give', () => {
    for (const a of [{ out: '' }, { code: 128 }, { code: null }, { out: 'what\0' }]) assert.deepEqual(after_((c) => void (c.answers.committed = a)).guardFiles, blocked('git-answer'));
  });

  const status = (change: (text: string) => string): Facts['guard'] => after_((c) => {
    c.answers.guardStatus = { out: change(c.answers.guardStatus?.out ?? '') };
  }).guard;
  const base = { tripped: false, locks: 0, warnings: 0, tokenPath: true };

  it('reads the status of the guard', () => {
    assert.deepEqual(status((t) => t.replace('Tripwire: not set', 'Tripwire: SET 2026-12-31\n  reason\n  Tripwire: not set')), got({ ...base, tripped: true }));
    assert.deepEqual(status((t) => t.replace('Repeat locks: none', 'Repeat locks:\n  session a: 3 denials for R1\n  session b: 3 denials for R1')), got({ ...base, locks: 2 }));
    assert.deepEqual(status((t) => t.replace('Warnings: none', 'Warnings that Manuel has not acknowledged: 2\n  a 1 x\n  b 2 Warnings: none')), got({ ...base, warnings: 2 }));
    assert.deepEqual(status((t) => t.replace(/gh token folder.*/, `gh token folder of the agents: WRONG, it must be /run/agency-gh: x has "${SECRET}"`)), got({ ...base, tokenPath: false }));
  });

  it('a status with another text is no answer', () => {
    for (const [from, to] of [['Tripwire: not set\n', ''], ['Repeat locks: none', 'Repeat locks: some'], ['Warnings: none', 'Warnings: few'], [', as it must be', '']] as const) {
      assert.deepEqual(status((t) => t.replace(from, to)), blocked('guard-answer'), from);
    }
  });

  it('a state folder that cannot be opened is not an empty one', { skip: UID === 0 }, () => {
    const c = computer();
    c.home('.local/state/agency-guard/tripped/x', '');
    assert.ok(facts(c).guard.got);
    chmodSync(c.home('.local/state/agency-guard/tripped'), 0o000);
    assert.deepEqual(facts(c).guard, blocked('file'));
    chmodSync(c.home('.local/state/agency-guard/tripped'), 0o700);
  });
});

describe('the App', () => {
  it('compares with main only when this computer has the main of GitHub', () => {
    const main = (answers: Computer['answers']): Facts['main'] => after_((c) => void Object.assign(c.answers, answers)).main;
    assert.deepEqual(main({ localMain: { out: `${'b'.repeat(40)}\n` } }), blocked('fetch'), 'behind');
    assert.deepEqual(main({ localMain: { code: 1 } }), blocked('fetch'), 'no copy');
    assert.deepEqual(main({ mainOnGitHub: { code: 1, err: 'error connecting to api.github.com' } }), blocked('github'));
    assert.deepEqual(main({ mainOnGitHub: { code: null } }), blocked('github'), 'no answer in time');
    for (const out of ['', 'null', '{}', JSON.stringify({ ref: 'refs/heads/main', object: { type: 'commit', sha: '--help' } }), JSON.stringify({ ref: 'refs/heads/other', object: { type: 'commit', sha: COMMIT } })]) {
      assert.deepEqual(main({ mainOnGitHub: { out } }), blocked('github'), out);
    }
    assert.deepEqual(main({ onMain: { out: '' } }), blocked('git-answer'));
  });

  it('asks GitHub only with your login, and when gh has nothing to rewrite', () => {
    const asked = (alter: (c: Computer) => void): [Facts['protection'], boolean] => {
      const c = computer();
      alter(c);
      return [facts(c).protection, c.started.some((s) => s.name === 'protection')];
    };
    assert.deepEqual(asked((c) => rmSync(c.home('.config/gh/hosts.yml'))), [blocked('gh-login'), false]);
    assert.deepEqual(asked((c) => c.home('.config/gh/config.yml', `editor: ${SECRET}\n`)), [blocked('gh-settings'), false]);
    // Without a settings file gh knows no version either, and may rewrite the login file.
    assert.deepEqual(asked((c) => rmSync(c.home('.config/gh/config.yml'))), [blocked('gh-settings'), false]);
    assert.equal(asked(() => undefined)[1], true, 'with the settings of this version');
    for (const old of [(c: Computer): unknown => c.home('.config/gh/config.yml', 'editor: x\n'), (c: Computer): unknown => rmSync(c.home('.config/gh/config.yml'))]) {
      assert.equal(asked((c) => {
        old(c);
        c.answers.ghVersion = { out: 'gh version 2.39.2\n' };
      })[1], true, 'an older gh does not rewrite them');
    }
  });

  it('tells why GitHub does not answer', () => {
    const answer = (a: Partial<Answer>): Facts['protection'] => after_((c) => void (c.answers.protection = a)).protection;
    assert.deepEqual(answer({ code: 1, err: 'gh: Not Found (HTTP 404)', out: '{"message":"Not Found"}' }), blocked('gh-rights'));
    assert.deepEqual(answer({ code: 1, err: 'gh: Branch not protected (HTTP 404)', out: '{"message":"Branch not protected"}' }), got(null));
    assert.deepEqual(answer({ code: 1, err: 'gh: Bad credentials (HTTP 401)' }), blocked('gh-login'));
    assert.deepEqual(answer({ code: 4 }), blocked('gh-login'));
    assert.deepEqual(answer({ code: null }), blocked('github'));
    for (const out of ['', '{}', '[]', '{"enforce_admins": {"enabled": true}}']) assert.deepEqual(answer({ out }), blocked('github'), out);
  });

  it('knows the form of protection and rulesets', () => {
    assert.ok(isProtection(protection) && isRuleset(ruleset));
    assert.ok(isProtection({ ...protection, required_status_checks: null, required_pull_request_reviews: undefined }), 'a setting that is off is left out');
    for (const key of ['enforce_admins', 'allow_force_pushes', 'allow_deletions']) assert.ok(!isProtection({ ...protection, [key]: undefined }), key);
    assert.ok(!isProtection({ ...protection, required_pull_request_reviews: { required_approving_review_count: '1' } }));
    for (const bad of [{ name: 1 }, { rules: undefined }, { rules: ['update'] }, { conditions: { ref_name: {} } }, { bypass_actors: 'none' }, { enforcement: null }]) {
      assert.ok(!isRuleset({ ...ruleset, ...bad }), JSON.stringify(bad));
    }
    assert.deepEqual(after_((c) => void (c.answers.rulesets = { out: '[{"id": "7; rm"}]' })).rulesets, blocked('github'));
    assert.deepEqual(after_((c) => void (c.answers.ruleset = { code: 1 })).rulesets, blocked('github'), 'one that cannot be read is not left out');
    assert.deepEqual(after_((c) => void (c.answers.rulesets = { out: '[]' })).rulesets, got([]));
  });

  it('counts every drop-in but the Group= of the runbook', () => {
    const path = '/etc/systemd/system/agency-gh.service.d/group.conf';
    const service = (dropIns: string, text?: string): Facts['service'] => after_((c) => {
      if (text !== undefined) c.sys(path, text);
      c.answers.service = { out: (c.answers.service?.out ?? '').replace('DropInPaths=', `DropInPaths=${dropIns}`) };
    }).service;
    const others = (s: Facts['service']): number => (s.got ? s.value.otherDropIns : -1);
    assert.equal(others(service(path, '[Service]\nGroup=friends\n')), 0);
    assert.equal(others(service(path, '[Service]\nGroup=others\n')), 1);
    assert.equal(others(service(path, '[Service]\nGroup=friends\nExecStartPre=/tmp/x\n')), 1);
    assert.equal(others(service(path)), 1, 'it cannot be read');
    assert.equal(others(service(`${path} /run/systemd/system/agency-gh.service.d/x.conf`, '[Service]\nGroup=friends\n')), 1);
    const timer = after_((c) => {
      c.sys(path, '[Service]\nGroup=friends\n');
      c.answers.timer = { out: (c.answers.timer?.out ?? '').replace('DropInPaths=', `DropInPaths=${path}`) };
    }).timer;
    assert.equal(others(timer), 1, 'the timer may have none');
  });

  it('knows whether systemd uses the installed file', () => {
    const own = (name: 'service' | 'timer', path: string): unknown => {
      const f = after_((c) => {
        c.answers[name] = { out: (c.answers[name]?.out ?? '').replace(/^FragmentPath=.*$/m, `FragmentPath=${path}`) };
      })[name];
      return f.got && f.value.ownFile;
    };
    for (const name of ['service', 'timer'] as const) {
      assert.equal(own(name, `/etc/systemd/system/agency-gh.${name}`), true);
      for (const path of [`/run/systemd/system/agency-gh.${name}`, `/etc/systemd/system/other.${name}`, '']) assert.equal(own(name, path), false, path);
    }
  });

  it('without systemd, its units and entries wait for it', () => {
    const c = computer();
    rmSync(c.sys('run/systemd'), { recursive: true });
    const f = facts(c);
    assert.deepEqual([f.systemd, f.service, f.timer, f.lockUnit], [got(''), blocked('systemctl'), blocked('systemctl'), blocked('systemctl')]);
    assert.ok(!c.started.some((s) => ['service', 'timer', 'lockUnit', 'systemState'].includes(s.name)));
  });

  it('an answer of systemctl with something missing is no answer', () => {
    for (const a of [{ out: '' }, { code: 1 }, { code: null }, { out: 'LoadState=loaded\nNeedDaemonReload=no\n' }, { out: 'LoadState=loaded\nNeedDaemonReload=perhaps\nDropInPaths=\n' }]) {
      assert.deepEqual(after_((c) => void (c.answers.service = a)).service, blocked('systemctl-answer'));
    }
  });

  it('dates the token without opening it', () => {
    const f = after_((c) => utimesSync(c.sys('run/agency-gh/hosts.yml'), new Date(1000), new Date(1000)));
    assert.ok(f.tokenFolder.got && f.tokenFolder.value.token?.changed === 1000);
    assert.deepEqual(after_((c) => rmSync(c.sys('run/agency-gh'), { recursive: true })).tokenFolder, got({ minterUser: UID, folder: null, token: null, settings: null }));
    const none = after_((c) => c.sys('etc/passwd', 'root:x:0:0::/root:/bin/sh\n')).tokenFolder;
    assert.ok(none.got && none.value.minterUser === null);
  });
});

describe('your login', () => {
  const helpers = (out: string, settings: Partial<Answer> = { code: 1 }): Facts['helpers'] => after_((c) => void Object.assign(c.answers, { helpers: { out }, loginSettings: settings })).helpers;
  const entry = (key: string, value?: string): string => `${key}${value === undefined ? '' : `\n${value}`}\0`;

  it('reads the helpers of git as git does', () => {
    const count = (gh: number, other: number, settings = 0): Facts['helpers'] => got({ gh, other, settings });
    assert.deepEqual(helpers(entry('credential.helper', 'manager') + HELPERS), count(1, 0), 'an empty helper takes the earlier ones away');
    assert.deepEqual(helpers(HELPERS + entry('credential.helper', 'store')), count(1, 1));
    assert.deepEqual(helpers(entry('credential.https://gist.github.com.helper', 'store') + HELPERS), count(1, 0), 'another host');
    assert.deepEqual(helpers(entry('credential.https://*.com.helper', 'store')), count(0, 1), 'a pattern');
    assert.deepEqual(helpers(entry('credential.github.com.helper', 'store')), count(0, 1));
    assert.deepEqual(helpers(entry('credential.helper', '!/mnt/c/gh auth git-credential')), count(0, 1));
    assert.deepEqual(helpers(entry('credential.helper', '!/usr/bin/gh auth git-credential; id')), count(0, 1));
    assert.deepEqual(helpers(entry('credential.helper')), count(0, 1), 'no value at all');
    assert.deepEqual(helpers(''), count(0, 0));
    assert.deepEqual(helpers(HELPERS, { out: entry('http.extraheader') }), count(1, 0, 1));
    assert.deepEqual(helpers(HELPERS, { out: entry('http.https://example.com/.extraheader') }), count(1, 0, 0));
    assert.deepEqual(helpers(HELPERS, { code: 128 }), blocked('git-answer'));
  });

  it('knows the address of the repository, and no other', () => {
    const push = (a: Partial<Answer>): Facts['pushAddresses'] => after_((c) => void (c.answers.pushAddresses = a)).pushAddresses;
    assert.deepEqual(push({ out: 'https://github.com/Lolo-MindRise/agency\n' }), got({ right: 1, other: 0 }));
    for (const url of ['git@github.com:Lolo-MindRise/agency.git', 'https://github.com/Lolo-MindRise/agency.git.evil.example', 'http://github.com/Lolo-MindRise/agency.git']) {
      assert.deepEqual(push({ out: `${url}\n` }), got({ right: 0, other: 1 }), url);
    }
    assert.deepEqual(push({ code: 2 }), got({ right: 0, other: 0 }));
    assert.deepEqual(push({ code: 128 }), blocked('git-answer'));
  });

  it('the name and the e-mail are only "set" or not', () => {
    assert.deepEqual(after_((c) => void (c.answers.name = { code: 1 })).hasName, got(false));
    assert.deepEqual(after_((c) => void (c.answers.email = { out: ' \0' })).hasEmail, got(false));
    assert.deepEqual(after_((c) => void (c.answers.email = { code: 128 })).hasEmail, blocked('git-answer'));
  });
});

describe('pnpm and the system', () => {
  it('the entry at the start has the two lines and no other', () => {
    const entry = (text: string): Facts['lockEntry'] => after_((c) => c.home('.config/user-tmpfiles.d/agency-pnpm.conf', text)).lockEntry;
    const two = 'd %t/pnpm-dir-locks-%U 0700 - - -\nd   %t/pnpm-store-operation-locks-%U 0700 - - -';
    assert.deepEqual(entry(two), got('right'));
    assert.deepEqual(entry(two.replace('0700', '0755')), got('other'));
    assert.deepEqual(entry(`${two}\nR %h/x`), got('other'));
    assert.deepEqual(after_((c) => rmSync(c.home('.config/user-tmpfiles.d/agency-pnpm.conf'))).lockEntry, got('missing'));
    assert.deepEqual(after_((c) => void (c.answers.lockUnit = { code: 1, out: 'disabled\n' })).lockUnit, got('disabled'));
    assert.deepEqual(after_((c) => void (c.answers.lockUnit = { code: 1, err: 'Failed to connect to bus' })).lockUnit, blocked('user-systemctl'));
  });

  it('the packages are the ones of the lockfile, by content', () => {
    assert.deepEqual(after_((c) => c.repo('pnpm-lock.yaml', LOCKFILE)).packages, got('right'), 'a lockfile with one document');
    assert.deepEqual(after_((c) => c.repo('node_modules/.pnpm/lock.yaml', `${LOCKFILE}x`)).packages, got('other'));
    assert.deepEqual(after_((c) => rmSync(c.repo('node_modules'), { recursive: true })).packages, got('missing'));
    const store = after_((c) => rmSync(c.home('.local/share/pnpm-agency'), { recursive: true })).store;
    assert.deepEqual(store, got({ stat: null, filled: false }));
  });

  it('systemd and bubblewrap: no answer is not ok', () => {
    assert.deepEqual(after_((c) => rmSync(c.sys('run/systemd'), { recursive: true })).systemd, got(''));
    for (const a of [{ out: '' }, { code: null, out: 'running\n' }, { out: 'running\nand more\n' }]) assert.deepEqual(after_((c) => void (c.answers.systemState = a)).systemd, blocked('systemctl-answer'));
    assert.deepEqual(after_((c) => void (c.answers.sandbox = { code: 1 })).sandbox, got({ starts: false, appArmor: false }));
    assert.deepEqual(after_((c) => void (c.answers.sandbox = { code: null })).sandbox, blocked('bwrap-answer'));
    assert.deepEqual(after_((c) => {
      c.answers.sandbox = { code: 1 };
      c.sys('proc/sys/kernel/apparmor_restrict_unprivileged_userns', '1\n');
    }).sandbox, got({ starts: false, appArmor: true }));
    assert.deepEqual(after_((c) => void (c.place.platform = 'darwin')).kernel, got(''));
    assert.deepEqual(after_((c) => rmSync(c.sys('proc'), { recursive: true })).kernel, blocked('file'));
  });

  it('the date of a file comes from the disk', () => {
    const c = computer();
    const f = facts(c);
    assert.ok(f.tokenFolder.got && f.tokenFolder.value.token?.changed === statSync(c.sys('run/agency-gh/hosts.yml')).mtimeMs);
  });
});
