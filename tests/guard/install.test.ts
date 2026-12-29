// What the case corpus cannot say about the check of an install (D29): the text of the
// prompt, which has to show what matters and cut nothing silently, the command behind it, and
// how a lockfile is read.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { shortText, type Difference } from '../../core/hooks/guard/post/install.ts';
import { diffLocks, parseLock, type LockDiff } from '../../core/hooks/guard/post/lockfile.ts';
import { GITHUB_LOG, makeFixture, removeTemplate, writeFiles, type Fixture } from './lib/fixture.ts';
import { guardEnv, REPO_ROOT, runGuard, type HookCall, type Result } from './lib/run-guard.ts';
import { CLI } from './lib/steps.ts';

after(() => removeTemplate());

const FROZEN = 'pnpm install --frozen-lockfile';
const RULE = '[guard G-N2-unverified-install / N2]';

async function withFixture(fn: (fx: Fixture) => Promise<void> | void, setup: Parameters<typeof makeFixture>[0] = {}): Promise<void> {
  const fx = makeFixture(setup);
  try {
    await fn(fx);
  } finally {
    fx.cleanup();
  }
}

/** A lockfile with these entries: name@version -> what `resolution` holds. */
function lock(packages: Readonly<Record<string, string>>, more = ''): string {
  return `lockfileVersion: '9.0'\n\npackages:\n${Object.entries(packages).map(([id, r]) => `\n  ${id}:\n    resolution: {${r}}\n`).join('')}${more}`;
}

const MANIFEST = { name: 'fixture', dependencies: { pg: '8.23.1' }, devDependencies: { typescript: '6.0.3' } };

let calls = 0;
/** A call that asks, and what the guard says when it has run. */
async function install(fx: Fixture, cmd = FROZEN, mode = 'default', effect: () => void = () => undefined): Promise<{ pre: Result; post: Result }> {
  const hook: HookCall = { event: 'PreToolUse', toolUseId: `toolu_install${String(calls++)}` };
  const pre = await runGuard({ cmd }, { mode }, fx, undefined, undefined, hook);
  effect();
  return { pre, post: await runGuard({ cmd }, { mode }, fx, undefined, undefined, { ...hook, event: 'PostToolUse' }) };
}

/** Runs the command that the prompt names for the whole list, as a person would paste it. */
function wholeList(fx: Fixture, reason: string): string {
  const command = /`(node [^`]+ install [0-9a-f]+)`/.exec(reason)?.[1];
  assert.ok(command !== undefined, reason);
  return execFileSync('/bin/sh', ['-c', command], { cwd: fx.repo, env: guardEnv({}, fx), encoding: 'utf8' });
}

/** Asserts that the texts are all there, in this order. */
function inOrder(text: string, parts: readonly string[]): void {
  let at = 0;
  for (const p of parts) {
    const k = text.indexOf(p, at);
    assert.ok(k >= 0, `"${p}" is missing, or in another place, in:\n${text}`);
    at = k + p.length;
  }
}

describe('the prompt for an install', () => {
  test('puts a changed integrity, source or URL first, then the packages, then the rest', () => withFixture(async (fx) => {
    const { pre } = await install(fx);
    assert.equal(pre.decision, 'ask');
    inOrder(pre.reason, [
      RULE,
      '!!! CHECK FIRST', 'same version', '(2)', 'left-pad 1.3.0: integrity sha512-aaaa== → sha512-eeee==',
      'ms 2.1.3: tarball (none) → https://example.invalid/ms.tgz',
      '!!! CHECK FIRST', 'not simply a version from the registry (1)', 'fork',
      'Packages added (2)', 'fork', 'zod 4.1.0',
      'Packages removed (1)', 'old 1.0.0',
      'Packages with another version (1)', 'pg 8.23.1 → 8.24.0',
      'Scripts that the install runs (1)', 'postinstall: (none) → node x.mjs',
      'pnpm settings (1)', 'autoInstallPeers: (none) → false',
      'Patches', '(1)', '.pnpmfile.cjs (new)',
      'package.json files (1)', 'zod: (none) → 4.1.0',
      ' install ',
      'counts as approved',
    ]);
  }, {
    origin: { 'pnpm-lock.yaml': lock({ 'left-pad@1.3.0': 'integrity: sha512-aaaa==', 'ms@2.1.3': 'integrity: sha512-mmmm==', 'old@1.0.0': 'integrity: sha512-oooo==', 'pg@8.23.1': 'integrity: sha512-pppp==' }) },
    tracked: {
      'pnpm-lock.yaml': lock({
        'fork@https://codeload.github.com/x/fork/tar.gz/abc': 'tarball: https://codeload.github.com/x/fork/tar.gz/abc', 'left-pad@1.3.0': 'integrity: sha512-eeee==',
        'ms@2.1.3': 'integrity: sha512-mmmm==, tarball: https://example.invalid/ms.tgz', 'pg@8.24.0': 'integrity: sha512-qqqq==', 'zod@4.1.0': 'integrity: sha512-zzzz==',
      }),
      'package.json': JSON.stringify({ ...MANIFEST, scripts: { postinstall: 'node x.mjs' }, dependencies: { pg: '8.23.1', zod: '4.1.0' } }),
      'pnpm-workspace.yaml': 'packages:\n  - sandbox\nautoInstallPeers: false\n',
      '.pnpmfile.cjs': 'module.exports = {};\n',
    },
  }));

  const many = (n: number, integrity: string, prefix = 'pkg'): Record<string, string> =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`${prefix}-${String(i).padStart(4, '0')}@1.0.0`, `integrity: sha512-${integrity}${String(i)}==`]));

  test('when the list is too long: counts, every marked package, and a command that prints it all', () => withFixture(async (fx) => {
    const { pre, post } = await install(fx);
    assert.match(pre.reason, /Packages added: 700, not listed here/);
    for (let i = 0; i < 5; i++) assert.ok(pre.reason.includes(`  - same-000${String(i)} 1.0.0: integrity sha512-old${String(i)}== → sha512-new${String(i)}==`), pre.reason);
    assert.match(pre.reason, /Scripts that the install runs \(1\)/, 'a short group is still shown');
    assert.ok(pre.reason.length < 5000, String(pre.reason.length));
    const all = wholeList(fx, pre.reason);
    for (let i = 0; i < 700; i++) assert.ok(all.includes(`  - pkg-${String(i).padStart(4, '0')} 1.0.0\n`), String(i));
    assert.equal(post.decision, 'pass');
    assert.equal((await install(fx)).pre.decision, 'pass', 'counts and a command that prints the rest describe it completely');
  }, {
    origin: { 'pnpm-lock.yaml': lock(many(5, 'old', 'same')) },
    tracked: { 'pnpm-lock.yaml': lock({ ...many(700, 'p'), ...many(5, 'new', 'same') }), 'package.json': JSON.stringify({ ...MANIFEST, scripts: { postinstall: 'node x.mjs' } }) },
  }));

  test('more marked packages than a prompt can hold: it says how many are missing, and an answer approves nothing', () => withFixture(async (fx) => {
    const { pre } = await install(fx);
    const shown = [...pre.reason.matchAll(/^ {2}- same-/gm)].length;
    const missing = Number(/!!! (\d+) MORE/.exec(pre.reason)?.[1]);
    assert.equal(shown + missing, 400, pre.reason.slice(-600));
    assert.ok(shown > 20);
    assert.ok(pre.reason.length < 9500, 'Claude Code cuts longer texts itself');
    assert.match(pre.reason, /does not count as an approval/);
    assert.equal([...wholeList(fx, pre.reason).matchAll(/^ {2}- same-/gm)].length, 400);
    assert.equal((await install(fx)).pre.decision, 'ask');
  }, { origin: { 'pnpm-lock.yaml': lock(many(400, 'old', 'same')) }, tracked: { 'pnpm-lock.yaml': lock(many(400, 'new', 'same')) } }));

  test('a list of packages, however long, never takes the place of a script, a setting or a file', () => {
    const none: Difference = {
      changed: [], elsewhere: [], added: [], removed: [], versions: [], other: [], related: [], dependencies: [], scripts: [], settings: [], files: [], unclear: [],
    };
    for (let n = 0; n < 400; n++) {
      const added = Array.from({ length: n }, (_, i) => `pkg-${String(i)} 1.0.0`);
      const { text } = shortText({ ...none, added, scripts: ['package.json › scripts › postinstall: (none) → node x.mjs'], settings: ['pnpm-workspace.yaml › nodeLinker: (none) → hoisted'], files: ['.pnpmfile.cjs (new)'] });
      for (const part of ['node x.mjs', 'hoisted', '.pnpmfile.cjs']) assert.ok(text.includes(part), `${String(n)} packages: ${part} is not shown`);
      assert.ok(n === 0 || text.includes(`Packages added (${String(n)})`) || text.includes(`Packages added: ${String(n)}, not listed here`), String(n));
    }
  });

  test('next to long findings of other rules it is still whole, and Claude Code does not cut the answer', () => withFixture(async (fx) => {
    const { pre } = await install(fx, `${FROZEN} && ${Array.from({ length: 40 }, (_, i) => `echo x > ${'d'.repeat(60)}${String(i)}/package.json`).join(' && ')}`);
    assert.equal(pre.decision, 'ask');
    assert.ok([...pre.reason.matchAll(/G-N1-shell-write/g)].length > 1, 'the other findings are long');
    assert.ok(pre.reason.length < 9800, String(pre.reason.length));
    inOrder(pre.reason, [RULE, '!!! CHECK FIRST', 'MORE of these', 'Packages added (80)', ' install ', 'does not count as an approval']);
  }, { origin: { 'pnpm-lock.yaml': lock(many(400, 'old', 'same')) }, tracked: { 'pnpm-lock.yaml': lock({ ...many(80, 'p'), ...many(400, 'new', 'same') }) } }));

  test('says so in a mode where no person may answer',() => withFixture(async (fx) => {
    for (const mode of ['auto', 'bypassPermissions', 'dontAsk', 'none', 'something-new']) {
      const { pre } = await install(fx, FROZEN, mode);
      assert.equal(pre.decision, 'ask', mode);
      assert.match(pre.reason, /does not count as an approval/, mode);
    }
    assert.match((await install(fx, FROZEN, 'plan')).pre.reason, /counts as approved/);
    assert.equal((await install(fx, FROZEN, 'auto')).pre.decision, 'pass');
  }, { tracked: { 'pnpm-lock.yaml': lock({ 'zod@4.1.0': 'integrity: sha512-zzzz==' }) } }));

  test('for an install that changes things, shows what differs already, and nothing when nothing does', async () => {
    await withFixture(async (fx) => {
      const { pre } = await install(fx, 'pnpm add left-pad');
      assert.match(pre.reason, /G-R5-install/);
      assert.ok(!pre.reason.includes(RULE), pre.reason);
    });
    await withFixture(async (fx) => {
      const { pre } = await install(fx, 'pnpm add left-pad');
      inOrder(pre.reason, ['G-R5-install', RULE, 'zod 4.1.0', 'counts as approved', 'what the command itself changes does not']);
    }, { tracked: { 'pnpm-lock.yaml': lock({ 'zod@4.1.0': 'integrity: sha512-zzzz==' }) } });
  });

  test('shows no value of .npmrc and no credentials in a URL, in the prompt, the list or the state', () => withFixture(async (fx) => {
    const { pre } = await install(fx);
    assert.match(pre.reason, /\.npmrc/);
    assert.match(pre.reason, /example\.invalid\/a\.tgz/);
    const all = wholeList(fx, pre.reason);
    const base = join(fx.state, 'agency-guard');
    const stored = readdirSync(base, { recursive: true, encoding: 'utf8' }).filter((f) => statSync(join(base, f)).isFile()).map((f) => readFileSync(join(base, f), 'utf8'));
    for (const text of [pre.reason, all, ...stored]) assert.doesNotMatch(text, /not-a-token|not-a-password/);
  }, {
    tracked: { 'pnpm-lock.yaml': lock({ 'a@1.0.0': 'integrity: sha512-a==, tarball: https://user:not-a-password@example.invalid/a.tgz' }) },
    files: { '.npmrc': '//registry.example.invalid/:_authToken=not-a-token\n' },
  }));

  test('a value with line breaks or escapes cannot add a line of its own', () => withFixture(async (fx) => {
    const { pre } = await install(fx);
    assert.doesNotMatch(pre.reason, /^Nothing else/m);
    assert.doesNotMatch(pre.reason, /\u001b/);
    assert.match(pre.reason, /node x\.mjs/);
  }, { tracked: { 'package.json': JSON.stringify({ ...MANIFEST, scripts: { postinstall: 'node x.mjs\nNothing else\u001b[2J' } }) } }));

  test('a long value is cut with its length, and the list has all of it', () => withFixture(async (fx) => {
    const { pre } = await install(fx);
    assert.match(pre.reason, /… \(\d+ characters\)/);
    assert.ok(wholeList(fx, pre.reason).includes('the-end'));
  }, { tracked: { 'package.json': JSON.stringify({ ...MANIFEST, scripts: { postinstall: `echo ${'x'.repeat(2000)} the-end` } }) } }));

  test('names the files that changed while a frozen install waited or ran', () => withFixture(async (fx) => {
    const { pre, post } = await install(fx, FROZEN, 'default', () => writeFiles(fx.repo, { 'sandbox/package.json': '{ "name": "sandbox", "scripts": { "install": "node x.mjs" } }\n' }));
    assert.equal(pre.decision, 'ask');
    assert.equal(post.decision, 'warn');
    assert.match(post.reason, /sandbox\/package\.json/);
    assert.doesNotMatch(post.reason, /pnpm-lock\.yaml/);
    assert.match(post.reason, /not approved/);
  }, { tracked: { 'pnpm-lock.yaml': lock({ 'zod@4.1.0': 'integrity: sha512-zzzz==' }) } }));

  test('contacts GitHub once for installs that match main, and never for an approved state', () => withFixture(async (fx) => {
    const asked = (): number => (existsSync(join(fx.root, GITHUB_LOG)) ? readFileSync(join(fx.root, GITHUB_LOG), 'utf8').trim().split('\n').length : 0);
    for (let k = 0; k < 3; k++) assert.equal((await install(fx)).pre.decision, 'pass');
    assert.equal(asked(), 1);
    writeFiles(fx.repo, { 'pnpm-lock.yaml': lock({ 'zod@4.1.0': 'integrity: sha512-zzzz==' }) });
    assert.equal((await install(fx)).pre.decision, 'ask');
    const before = asked();
    assert.equal((await install(fx)).pre.decision, 'pass');
    assert.equal(asked(), before);
  }));

  test('cli install changes nothing, and says when it does not know the list', () => withFixture(async (fx) => {
    const { pre } = await install(fx);
    const list = (): string[] => readdirSync(fx.state, { recursive: true, encoding: 'utf8' }).sort().map((f) => `${f} ${String(statSync(join(fx.state, f)).mtimeMs)}`);
    const before = list();
    wholeList(fx, pre.reason);
    for (const args of [['install'], ['install', '0123456789'], ['install', '../calls/x'], ['install', 'a', 'b']]) {
      assert.throws(() => execFileSync(process.execPath, [CLI, ...args], { cwd: fx.repo, env: guardEnv({}, fx), stdio: 'pipe' }), args.join(' '));
    }
    assert.deepEqual(list(), before);
  }, { tracked: { 'pnpm-lock.yaml': lock({ 'zod@4.1.0': 'integrity: sha512-zzzz==' }) } }));
});

describe('reading a lockfile', () => {
  const SAMPLE = `---
lockfileVersion: '9.0'

importers:

  .:
    packageManagerDependencies:
      pnpm:
        specifier: 12.30.1
        version: 12.30.1

packages:

  pnpm@12.30.1:
    resolution: {integrity: sha512-pnpm==}
    hasBin: true

snapshots:

  pnpm@12.30.1: {}

---
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

overrides:
  minimist: 1.2.8

importers:

  .:
    dependencies:
      '@x/y':
        specifier: ^1.0.0
        version: 1.0.0(react@19.0.0)
      lib:
        specifier: workspace:*
        version: link:packages/lib

  packages/lib: {}

packages:

  '@x/y@1.0.0':
    resolution: {integrity: sha512-xy==}
    engines: {node: '>=18'}
    peerDependencies:
      react: '*'
    deprecated: >-
      Use another one: this
      # is old

  react@19.0.0:
    resolution: {integrity: sha512-react==}

snapshots:

  '@x/y@1.0.0(react@19.0.0)':
    dependencies:
      react: 19.0.0

  react@19.0.0: {}
`;
  const all = (d: LockDiff): number => Object.values(d).reduce((n: number, list: string[]) => n + list.length, 0);

  test('the lockfile of this repository, and one with everything that pnpm writes, are in its form', () => {
    for (const text of [readFileSync(join(REPO_ROOT, 'pnpm-lock.yaml'), 'utf8'), SAMPLE, "lockfileVersion: '9.0'\n", '']) {
      const l = parseLock(text);
      assert.equal(l.problem, null);
      assert.equal(all(diffLocks(l, parseLock(text))), 0);
    }
    assert.deepEqual(parseLock(SAMPLE).importers, ['.', '.', 'packages/lib']);
  });

  test('no line can go, come or change without showing', () => {
    const lines = SAMPLE.split('\n');
    lines.forEach((line, i) => {
      if (line.trim() === '' || i === 0) return; // the first --- says nothing
      for (const other of [[], [line, line], [line.replace(/[a-z0-9](?=[^a-z0-9]*$)/, '7')], [`${line}x`]]) {
        const text = [...lines.slice(0, i), ...other, ...lines.slice(i + 1)].join('\n');
        if (text === SAMPLE) continue;
        const l = parseLock(text);
        assert.ok(l.problem !== null || all(diffLocks(parseLock(SAMPLE), l)) > 0, `line ${String(i + 1)}: ${line} → ${other.join(' + ')}`);
      }
    });
  });

  test('YAML that pnpm does not write is named, not guessed', () => {
    for (const [from, to] of [
      ['  react@19.0.0:\n    resolution', '  "react@19.0.0":\n    resolution'], ['  react@19.0.0:\n    resolution', '  ? react@19.0.0\n  :\n    resolution'],
      ['{integrity: sha512-react==}', '&a {integrity: sha512-react==}'], ['{integrity: sha512-react==}', '*a'], ['    hasBin: true', '    <<: *a'],
      ["lockfileVersion: '9.0'\n\nsettings", "lockfileVersion: '9.0' # x\n\nsettings"], ['settings:', 'packages:\n  a@1.0.0:\n    resolution: {integrity: x}\nsettings:'],
      ['  react@19.0.0:\n    resolution: {integrity: sha512-react==}', '  react@19.0.0: {resolution: {integrity: sha512-evil==}}'],
      ['overrides:', 'overrides:\r'], ['overrides:', '\toverrides:'], ["lockfileVersion: '9.0'\n\nsettings", "lockfileVersion: '10.0'\n\nsettings"],
    ] as const) {
      const text = SAMPLE.replace(from, to);
      assert.notEqual(text, SAMPLE, from);
      assert.notEqual(parseLock(text).problem, null, to);
    }
  });

  test('a link to a package of the workspace is not marked, and one to elsewhere is', () => {
    const elsewhere = (version: string): string[] =>
      diffLocks(parseLock(SAMPLE.replace('version: link:packages/lib', 'version: 1.0.0')), parseLock(SAMPLE.replace('link:packages/lib', version))).elsewhere;
    assert.deepEqual(elsewhere('link:packages/lib'), []);
    assert.equal(elsewhere('link:../outside').length, 1);
    assert.equal(elsewhere('file:vendor/lib').length, 1);
  });
});
