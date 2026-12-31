// scripts/doctor.sh, the part of the machine doctor that runs before Node is there. It runs in an
// invented home folder and repository. The only programs it can find there are sh and stubs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';

const ROOT = join(import.meta.dirname, '..', '..');
const SCRIPT = readFileSync(join(ROOT, 'scripts/doctor.sh'), 'utf8');
const LIST = readFileSync(join(ROOT, 'scripts/doctor/checks.txt'), 'utf8').split('\n');
const TITLES = LIST.filter((l) => l.startsWith('check ')).map((l) => l.split(' ').slice(2).join(' '));
const MARKS = ['ok', 'MISSING', 'WRONG', 'BY HAND', 'NOT CHECKED'];
const ROW = new RegExp(`^ {2}(${MARKS.join('|')}) +(.*)$`);

const top = mkdtempSync(join(tmpdir(), 'agency-doctor-sh-'));
after(() => rmSync(top, { recursive: true, force: true }));

interface Options {
  /** Programs in the only folder of PATH. */
  tools?: string[];
  env?: Record<string, string>;
  args?: string[];
  /** The script of the Node that .nvmrc names; left out, that Node is not there. */
  node?: string;
  nvm?: boolean;
  nvmrc?: string | null;
  /** What /proc/sys/kernel/osrelease says; null when there is no such file. */
  kernel?: string | null;
  /** Whether /run/systemd/system is there. */
  systemd?: boolean;
  /** Counts the invented home folder as a Windows disk. */
  windowsDisk?: boolean;
}

/** The script, with the paths outside the home folder pointed at an invented computer. */
function script(o: Options, dir: string): string {
  const system = join(dir, 'system');
  mkdirSync(join(system, 'systemd'), { recursive: true });
  if (o.kernel !== null) writeFileSync(join(system, 'osrelease'), `${o.kernel ?? '6.6.0-microsoft-standard-WSL2'}\n`);
  const swaps: [string, string][] = [
    ['/proc/sys/kernel/osrelease', join(system, 'osrelease')],
    ['/run/systemd/system', join(system, o.systemd === false ? 'none' : 'systemd')],
    ...(o.windowsDisk === true ? [['/mnt/*', `${dir}/*`] as [string, string]] : []),
  ];
  return swaps.reduce((text, [from, to]) => {
    assert.ok(text.includes(from), `doctor.sh no longer has ${from}`);
    return text.replaceAll(from, to);
  }, SCRIPT);
}

function run(o: Options = {}): { code: number | null; out: string; err: string; home: string; repo: string } {
  const dir = mkdtempSync(join(top, 'run-'));
  const home = join(dir, 'home');
  const repo = join(home, 'own', 'my agency');
  const bin = join(dir, 'bin');
  for (const d of [bin, repo]) mkdirSync(d, { recursive: true });
  cpSync(join(ROOT, 'scripts'), join(repo, 'scripts'), { recursive: true });
  writeFileSync(join(repo, 'scripts/doctor.sh'), script(o, dir));
  if (o.nvmrc !== null) writeFileSync(join(repo, '.nvmrc'), o.nvmrc ?? '26.15.1\n');
  const program = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    chmodSync(path, 0o755);
  };
  // A stub that is started leaves a file behind.
  for (const t of o.tools ?? []) program(join(bin, t), `#!/bin/sh\necho started > '${dir}/started-${t}'\n`);
  if (o.nvm === true) program(join(home, '.nvm/nvm.sh'), '');
  if (o.node !== undefined) program(join(home, '.nvm/versions/node/v26.15.1/bin/node'), o.node);
  const before = readdirSync(dir, { recursive: true }).sort();
  const r = spawnSync('/bin/sh', [join(repo, 'scripts/doctor.sh'), ...(o.args ?? [])], {
    cwd: dir, env: { HOME: home, PATH: bin, ...o.env }, encoding: 'utf8', timeout: 20_000,
  });
  if (o.node === undefined) {
    assert.deepEqual(readdirSync(dir, { recursive: true }).sort(), before, 'the doctor changed something');
    // PATH has only the stubs: a program that the script needs would show up here as "not found".
    if (r.status !== 2) assert.equal(r.stderr, '');
  }
  return { code: r.status, out: r.stdout, err: r.stderr, home, repo };
}

const rows = (out: string): { mark: string; text: string }[] =>
  out.split('\n').map((l) => ROW.exec(l)).filter((m) => m !== null).map((m) => ({ mark: m[1] ?? '', text: m[2] ?? '' }));
const row = (out: string, title: string): { mark: string; text: string } => {
  const r = rows(out).find((x) => x.text.startsWith(`${title}: `));
  assert.ok(r, `no line for ${title} in:\n${out}`);
  return r;
};

describe('doctor.sh inside Claude Code', () => {
  for (const name of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID']) {
    it(`refuses before it looks at anything: ${name}`, () => {
      // An empty value counts too. The Node that is there must not start.
      const r = run({ env: { [name]: '' }, node: '#!/bin/sh\necho NODE RAN\n' });
      assert.equal(r.code, 2);
      assert.equal(r.out, '');
      assert.match(r.err, /terminal/);
    });
  }
  it('starts without them', () => assert.match(run({ node: '#!/bin/sh\necho NODE RAN\n' }).out, /NODE RAN/));
});

describe('doctor.sh without Node', () => {
  it('prints one line for every check, in the order of the list, and ends with a count', () => {
    const r = run();
    assert.equal(r.err, '');
    assert.equal(r.code, 1);
    assert.deepEqual(rows(r.out).map((x) => TITLES.find((t) => x.text.startsWith(`${t}: `))), TITLES);
    const areas = LIST.filter((l) => l.startsWith('area ')).map((l) => l.slice(5).replace(' ', '. '));
    assert.equal(areas.length, 13);
    assert.deepEqual(r.out.split('\n').filter((l) => /^\d+\. /.test(l)), areas);
    const count = (mark: string): number => rows(r.out).filter((x) => x.mark === mark).length;
    assert.ok(r.out.includes(`Result: ${MARKS.map((m) => `${String(count(m))} ${m}`).join(', ')}`), r.out);
    assert.match(r.out, /Do this first: git/);
  });

  it('never says ok for a tool: it cannot look at versions', () => {
    const tools = ['git', 'claude', 'bwrap', 'socat', 'gh', 'jq', 'openssl', 'curl'];
    const there = run({ tools });
    const gone = run();
    for (const title of ['git', 'Claude Code', 'bubblewrap', 'socat', 'gh', 'jq', 'openssl', 'curl, 7.84 or later']) {
      assert.equal(row(there.out, title).mark, 'NOT CHECKED', title);
      assert.equal(row(gone.out, title).mark, 'MISSING', title);
    }
  });

  it('looks at the system itself, and says where a fix runs before its command', () => {
    const good = run();
    assert.equal(row(good.out, 'Linux or WSL2').mark, 'ok');
    assert.equal(row(good.out, 'The repository is on the Linux disk').mark, 'ok');
    // /run/systemd/system is there, but only systemctl knows whether it works.
    assert.equal(row(good.out, 'systemd is running').mark, 'NOT CHECKED');

    const windows = (r: { out: string }, command: RegExp): void => {
      const lines = r.out.split('\n');
      const at = lines.findIndex((l) => command.test(l));
      assert.ok(at > 0, r.out);
      assert.match(lines[at - 1] ?? '', /PowerShell in Windows, not here/);
    };
    const one = run({ kernel: '4.4.0-19041-Microsoft', env: { WSL_DISTRO_NAME: 'Ubuntu-26.04' } });
    assert.equal(row(one.out, 'Linux or WSL2').mark, 'WRONG');
    windows(one, /^ +wsl --set-version Ubuntu-26\.04 2$/);
    assert.match(run({ kernel: '4.4.0-19041-Microsoft', env: { WSL_DISTRO_NAME: 'x; calc' } }).out, /^ +wsl --set-version Ubuntu 2$/m);
    const other = run({ kernel: null });
    assert.equal(row(other.out, 'Linux or WSL2').mark, 'WRONG');
    windows(other, /wsl --install/);
    const off = run({ systemd: false });
    assert.equal(row(off.out, 'systemd is running').mark, 'WRONG');
    windows(off, /^ +wsl --shutdown$/);
    assert.match(off.out, /restarts WSL/);
    const disk = run({ windowsDisk: true, tools: ['git'] });
    assert.equal(row(disk.out, 'The repository is on the Linux disk').mark, 'WRONG');
    assert.equal(row(disk.out, 'git').mark, 'WRONG', 'a program under /mnt is a Windows program');
  });

  it('says how to get Node, with nvm and without it', () => {
    const without = run();
    assert.equal(row(without.out, 'Node').mark, 'MISSING');
    assert.match(without.out, /nvm-sh\/nvm\/v0\.40\.6\/install\.sh/);
    const nvm = run({ nvm: true });
    assert.equal(row(nvm.out, 'Node').mark, 'MISSING');
    assert.doesNotMatch(nvm.out, /install\.sh \| bash\n.*nvm install/);
    assert.match(nvm.out, /^ +nvm install 26\.15\.1$/m);
  });

  it('does not guess when .nvmrc names no exact version', () => {
    for (const nvmrc of [null, '', 'lts/*\n', '26\n', '26.15\n', '1.2.3.4\n', '../../x\n', '26.15.1;id\n']) {
      const r = run({ nvmrc, node: '#!/bin/sh\necho NODE RAN\n' });
      assert.equal(row(r.out, 'Node').mark, 'NOT CHECKED', String(nvmrc));
      assert.doesNotMatch(r.out, /NODE RAN|;id|\.\.\/x/);
    }
    assert.match(run({ nvmrc: 'v26.15.1', node: '#!/bin/sh\necho NODE RAN\n' }).out, /NODE RAN/);
  });

  it('refuses unknown options and a missing home folder', () => {
    for (const args of [['--fix'], ['x'], ['--names', '--all']]) {
      const r = run({ args });
      assert.equal(r.code, 2, args.join(' '));
      assert.match(r.err, /usage: sh scripts\/doctor\.sh \[--names\]/);
    }
    assert.equal(run({ env: { HOME: '' } }).code, 2);
    assert.equal(run({ args: ['--names'] }).code, 1);
  });
});

describe('doctor.sh with Node', () => {
  const show = '#!/bin/sh\nfor a do echo "arg $a"; done\necho "opts ${NODE_OPTIONS-unset} ${NODE_V8_COVERAGE-unset} ${NODE_COMPILE_CACHE-unset} ${LD_PRELOAD-unset} ${OPENSSL_CONF-unset}"\nexit 1\n';

  it('hands over to doctor.ts, which may read and start programs, but not write', () => {
    const r = run({ node: show, args: ['--names'] });
    assert.deepEqual(r.out.split('\n').slice(0, -2), [
      'arg --no-warnings', 'arg --permission', 'arg --allow-fs-read=*', 'arg --allow-child-process', `arg ${r.repo}/scripts/doctor.ts`, 'arg --names',
    ]);
    assert.equal(r.code, 1);
  });

  it('takes away the variables that make Node load code or write files', () => {
    const env = { NODE_OPTIONS: '--require=/x.js', NODE_V8_COVERAGE: '/x', NODE_COMPILE_CACHE: '/x', OPENSSL_CONF: '/x' };
    assert.match(run({ node: show, env }).out, /opts unset unset unset unset unset/);
  });

  it('still gives the whole list when that Node cannot run', () => {
    const r = run({ node: '#!/no/such/program\n' });
    assert.equal(r.code, 1);
    assert.equal(rows(r.out).length, TITLES.length);
    assert.equal(row(r.out, 'Node').mark, 'WRONG');
  });
});

describe('the text of doctor.sh', () => {
  // Lines without comments and without what is only printed.
  const code = SCRIPT.split('\n').filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/'[^']*'/g, "''"));

  it('writes no file: no here-document, and no redirect but to the screen or from a file', () => {
    const writes = (l: string): boolean => /<</.test(l) || />/.test(l.replace(/2?>\/dev\/null|>&2/g, ''));
    assert.deepEqual(code.filter(writes), []);
    assert.ok(writes('cat <<EOF') && writes('echo x > y') && writes('echo x >> y') && !writes('echo x >&2'));
  });

  // In run(), a program that is not built into the shell gives "not found" on an empty PATH.
  it('starts no program but Node', () => {
    assert.equal(SCRIPT.match(/^\s*"\$node" /gm)?.length, 1);
    assert.deepEqual(code.filter((l) => /`|\beval\b|\bexec\b|^\s*\. |\/s?bin\/(?!node")/.test(l)), []);
    assert.deepEqual([...SCRIPT.matchAll(/\$\(([^()\s]+)/g)].map((m) => m[1]), ['pwd', 'command']);
  });
});
