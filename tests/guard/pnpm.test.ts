// Compares the guard's pnpm tables (core/hooks/guard/shell/pnpm.ts) with the pinned pnpm:
// the commands, aliases, subcommands and options its help lists, and the behaviour the
// guard relies on. The settings pnpm reads are compared with core/hooks/guard/rules/settings.ts.
// A pnpm update that adds or changes any of them fails here, so somebody decides what the
// guard answers before the update merges.
//
// Only help pages, `pnpm root` and harmless echo scripts run, in a temporary folder with its
// own HOME.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { isSupplyChainKey, SAFE_SETTINGS } from '../../core/hooks/guard/rules/settings.ts';
import { PNPM_COMMANDS, PNPM_FLAGS, PNPM_UNLISTED, PNPM_VALUES, type PnpmCommand } from '../../core/hooks/guard/shell/pnpm.ts';
import { writeFiles } from './lib/fixture.ts';
import { REPO_ROOT } from './lib/run-guard.ts';

const root = mkdtempSync(join(tmpdir(), 'guard-pnpm-'));
const project = join(root, 'project');
const home = join(root, 'home');
const locks = join(root, 'run');
after(() => rmSync(root, { recursive: true, force: true }));

interface Run {
  ok: boolean;
  out: string;
}

/** What the system says when a sandbox stops pnpm. */
const BLOCKED = /\(os error (?:1|13|30)\)|\bE(?:ACCES|PERM|ROFS)\b|Read-only file system/;

/**
 * Runs pnpm. XDG_RUNTIME_DIR is where its locks go: without it an install fails in the agents'
 * sandbox, and a test that expects no install then passes for the wrong reason (it did, until CI
 * found it). So a run that the system blocked fails the test, whatever the test expects.
 */
function pnpm(args: readonly string[], cwd: string = home, more: Readonly<Record<string, string>> = {}): Promise<Run> {
  const env = { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: locks, LANG: 'C.UTF-8', ...more };
  return new Promise((resolve, reject) => {
    execFile('pnpm', [...args], { cwd, env, timeout: 30_000 }, (err, stdout, stderr) => {
      const out = `${stdout}\n${stderr}`;
      if (BLOCKED.test(out)) reject(new Error(`the system blocked pnpm ${args.join(' ')}, so this run shows nothing:\n${out}`));
      else resolve({ ok: err === null, out });
    });
  });
}

/** The entries of a help page's `Commands:` block: each name with its aliases, sorted. */
function commandsIn(help: string): string[][] {
  const block = /^Commands:\n((?: .*\n|\n(?= ))*)/m.exec(help)?.[1] ?? '';
  const out: string[][] = [];
  for (const line of block.split('\n')) {
    const m = /^ {2}([a-z][\w-]*)(?: |$)/.exec(line);
    if (m === null || m[1] === undefined) continue;
    const aliases = /\[alias(?:es)?: ([^\]]+)\]\s*$/.exec(line)?.[1]?.split(', ') ?? [];
    out.push([m[1], ...aliases].sort());
  }
  return out;
}

/** The options a help page lists, as key → whether the next word is its value. */
function optionsIn(help: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  let last = false;
  const at = help.search(/^Options:$/m);
  for (const line of at < 0 ? [] : help.slice(at).split('\n')) {
    const m = /^ {2,6}(-\w)?(?:, )?(--[\w-]+)?(.*)$/.exec(line);
    if (m !== null && (m[1] !== undefined || m[2] !== undefined)) {
      last = /^ <[^>]+>/.test(m[3] ?? '');
      for (const k of [m[1], m[2]]) if (k !== undefined) out.set(k, last);
      continue;
    }
    for (const a of /^\s+\[alias(?:es)?: (--[^\]]+)\]/.exec(line)?.[1]?.split(', ') ?? []) out.set(a, last);
  }
  return out;
}

const commands: PnpmCommand[] = [...new Set(PNPM_COMMANDS.values())];
const sorted = (list: Iterable<string>): string[] => [...list].sort();
let top = '';
const pages = new Map<string, string>();

before(async () => {
  mkdirSync(home);
  mkdirSync(locks, { mode: 0o700 });
  writeFiles(project, {
    'package.json': JSON.stringify({
      name: 'root', private: true,
      scripts: Object.fromEntries(
        ['hello', 'start', 'stop', 'restart', 'ci', 'list', 'root', 'prefix', 'peers', ...commands.filter((c) => c.scriptWins === true).flatMap((c) => c.names)]
          .map((n) => [n, `echo ROOT-${n}`]),
      ),
    }),
    'pnpm-workspace.yaml': 'packages:\n  - sub\n',
    'sub/package.json': JSON.stringify({ name: 'sub', private: true, scripts: { hello: 'echo SUB-hello' } }),
    'node_modules/.bin/guard-probe-tool': '#!/bin/sh\necho "TOOL-ran in ${PWD##*/} with $*"\n',
  });
  chmodSync(join(project, 'node_modules/.bin/guard-probe-tool'), 0o755);
  top = (await pnpm(['--help'])).out;
  const names = commandsIn(top).map((c) => c[0] ?? '').concat(commands.map((c) => c.names[0] ?? ''));
  const todo = [...new Set(names)].filter((n) => n !== 'help');
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let n = todo.pop(); n !== undefined; n = todo.pop()) pages.set(n, (await pnpm(['help', n])).out);
  }));
});

describe('pnpm tables against pnpm help', () => {
  test('the pnpm that runs is the pinned one', async () => {
    const pin = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { packageManager: string }).packageManager;
    assert.equal(`pnpm@${(await pnpm(['--version'])).out.trim()}`, pin);
  });

  test('the guard knows every command and alias, and no other', () => {
    const listed = commandsIn(top);
    assert.ok(listed.length > 80, `only ${String(listed.length)} commands read from pnpm --help; has its format changed?`);
    const key = (names: readonly string[]): string => sorted(names).join(' ');
    assert.deepEqual(sorted(commands.map((c) => key(c.names))), sorted(listed.map(key)));
  });

  test('the guard knows every subcommand that help lists', () => {
    // These describe their subcommands in prose only; an unknown one asks.
    const prose = ['env', 'runtime', 'shim'];
    for (const c of commands) {
      const name = c.names[0] ?? '';
      const listed = commandsIn(pages.get(name) ?? '').flat().filter((s) => s !== 'help');
      if (c.kind !== 'nested') assert.deepEqual(listed, [], `pnpm ${name} has subcommands, but the guard's table does not`);
      else if (prose.includes(name)) assert.deepEqual(listed, [], `pnpm ${name} now lists its subcommands: take it out of the prose list`);
      else assert.deepEqual(sorted(Object.keys(c.subs ?? {})), sorted(listed), `subcommands of pnpm ${name}`);
    }
  });

  test('the guard knows every option, and whether the next word is its value', () => {
    const values = new Set<string>();
    const flags = new Set<string>();
    for (const page of [top, ...pages.values()]) for (const [k, takes] of optionsIn(page)) (takes ? values : flags).add(k);
    assert.ok(values.size > 60 && flags.size > 60, 'too few options read from the help pages; has their format changed?');
    assert.deepEqual([...values].filter((k) => flags.has(k)), [], 'options with a value in one command and none in another: the parser reads them one way only');
    assert.deepEqual(sorted(PNPM_VALUES), sorted(values), 'options with a value');
    assert.deepEqual(sorted(PNPM_FLAGS), sorted(flags), 'options without a value');
  });
});

/**
 * Every name that could be a setting, from pnpm's own program file. pnpm publishes no list of
 * its settings, but each name it reads is in there, run together with others and without
 * separators, so every stretch of letters is cut at every place a camelCase name could start
 * and end. Almost all of the results are nonsense; knownSettings asks pnpm which are not.
 */
function candidateNames(program: string): string[] {
  const out = new Set<string>();
  for (const [run] of new Set(program.match(/[A-Za-z]{2,}/g)).entries()) {
    for (let i = 0; i < run.length; i++) {
      if (!/[a-z]/.test(run.charAt(i))) continue;
      for (let j = i + 1; j < Math.min(run.length, i + 40); j++) {
        const upper = /[A-Z]/.test(run.charAt(j));
        if (upper && /[A-Z]/.test(run.charAt(j - 1))) break;
        if (!upper) out.add(run.slice(i, j + 1));
      }
    }
  }
  return [...out];
}

let probes = 0;
/**
 * The names that pnpm reads as settings. Each gets a value that fits no setting, so pnpm stops
 * at the first one it knows and names its line; the last line always stops it.
 *
 * It misses the names whose value pnpm does not check (ca and cert, and names it keeps for
 * itself or allows only in the machine's own config). Those still ask in the guard.
 */
async function knownSettings(names: readonly string[]): Promise<string[]> {
  if (names.length === 0) return [];
  const dir = join(root, `settings-${String(probes++)}`);
  writeFiles(dir, { 'package.json': '{}', 'pnpm-workspace.yaml': [...names, 'packages'].map((n) => `"${n}": [[]]\n`).join('') });
  const { out } = await pnpm(['root'], dir);
  rmSync(dir, { recursive: true });
  const line = /error: line (\d+) column/.exec(out)?.[1];
  if (line === undefined) {
    // include has an error of its own, without a line.
    if (names.length === 1) return [...names];
    const half = names.length >> 1;
    return [...(await knownSettings(names.slice(0, half))), ...(await knownSettings(names.slice(half)))];
  }
  const name = names[Number(line) - 1];
  return name === undefined ? [] : [name, ...(await knownSettings(names.slice(Number(line))))];
}

/** Settings of the pinned pnpm that somebody has looked at and that ask: neither safe nor denied. */
const ASKS: readonly string[] = [
  'access', 'addMissingPeerTypes', 'aggregateOutput', 'allowUnusedPatches', 'allowedDeprecatedVersions',
  'auditConfig', 'auditLevel', 'autoDedupe', 'autoInstallPeers', 'autoInstallPeersFromHighestMatch',
  'bail', 'cargo', 'catalog', 'catalogMode', 'catalogPrune', 'catalogs', 'changedFilesIgnorePattern',
  'childConcurrency', 'cleanupUnusedCatalogs', 'concurrencyGroups', 'dedupeDirectDeps',
  'dedupeInjectedDeps', 'dedupePeerDependents', 'dedupePeers', 'deployAllFiles',
  'disallowWorkspaceCycles', 'dlxCacheMaxAge', 'editor', 'embedReadme', 'enableGlobalVirtualStore',
  'enableModulesDir', 'enablePrePostScripts', 'excludeLinksFromLockfile', 'extendNodePath',
  'externalDependencies', 'failIfNoMatch', 'fetchMinSpeedKiBps', 'fetchRetries', 'fetchRetryFactor',
  'fetchRetryMaxtimeout', 'fetchRetryMintimeout', 'fetchTimeout', 'fetchWarnTimeoutMs',
  'forceIgnoresPlatform', 'forceLegacyDeploy', 'frozenStore', 'gitBranchLockfile', 'gitChecks',
  'gitShallowHosts', 'gitTagVersion', 'globalVirtualStoreDir', 'hoist', 'hoistPattern',
  'hoistWorkspacePackages', 'hoistingLimits', 'ignoreCompatibilityDb', 'ignoreWorkspace',
  'ignoreWorkspaceCycles', 'ignoreWorkspaceRootCheck', 'ignoredOptionalDependencies',
  'includeWorkspaceRoot', 'initAuthorEmail', 'initAuthorName', 'initAuthorUrl', 'initLicense',
  'initPackageManager', 'initType', 'initVersion', 'injectWorkspacePackages', 'legacyDirFiltering',
  'linkWorkspacePackages', 'localAddress', 'lockfileDir', 'lockfileIncludeTarballUrl', 'maxSockets',
  'maxTarballUnpackedSize', 'maxsockets', 'mergeGitBranchLockfiles',
  'mergeGitBranchLockfilesBranchPattern', 'minimumReleaseAgeExcludePrune', 'modulesCacheMaxAge',
  'modulesDir', 'networkConcurrency', 'nodeExperimentalPackageMap', 'nodeLinker', 'nodePackageMap',
  'nodePackageMapType', 'nodeVersion', 'npmrcAuthFile', 'offline', 'optimisticRepeatInstall', 'optional',
  'packageConfigs', 'packageImportMethod', 'packageLock', 'patchesDir', 'peerDependencyRules',
  'peersSuffixMaxLength', 'pending', 'pipelineBase', 'pipelines', 'preferFrozenLockfile',
  'preferOffline', 'preferSymlinkedExecutables', 'preferWorkspacePackages', 'projectScopedOptionalPeers',
  'provenance', 'publicHoistPattern', 'publishBranch', 'publishWaitTimeout', 'python',
  'recursiveInstall', 'registrySupportsTimeField', 'remoteCache', 'remoteSideEffectsCache',
  'reporterHidePrefix', 'requiredScripts', 'resolutionMode', 'resolvePeersFromWorkspaceRoot', 'reverse',
  'runtime', 'saveCatalogName', 'saveExact', 'savePeer', 'savePrefix', 'saveTypes',
  'saveWorkspaceProtocol', 'shamefullyHoist', 'sharedWorkspaceLockfile', 'shellEmulator',
  'sideEffectsCacheReadonly', 'skipManifestObfuscation', 'sort', 'storeIndexFormat', 'stream',
  'strictPeerDependencies', 'supportedArchitectures', 'symlink', 'syncInjectedDepsAfterScripts', 'tag',
  'tagVersionPrefix', 'tasks', 'testPattern', 'trustPolicyExcludePrune', 'update', 'updateConfig',
  'useBetaCli', 'userAgent', 'versioning', 'virtualStoreDir',
  'virtualStoreDirMaxLength', 'virtualStoreOnly', 'virtualStoreType', 'warnUnusedOverrides',
  'workspaceConcurrency',
];

describe('pnpm settings against the pinned pnpm', () => {
  test('every setting that pnpm reads from pnpm-workspace.yaml is classified', async (t) => {
    const parent = "require('fs').readlinkSync('/proc/' + process.ppid + '/exe')";
    const program = (await pnpm(['exec', process.execPath, '-p', parent], project)).out.trim();
    const names = candidateNames(readFileSync(program, 'latin1')).filter((n) => n !== 'packages');
    const chunks: string[][] = [];
    for (let i = 0; i < names.length; i += 20_000) chunks.push(names.slice(i, i + 20_000));
    const known = ['packages'];
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let c = chunks.pop(); c !== undefined; c = chunks.pop()) known.push(...(await knownSettings(c)));
    }));
    t.diagnostic(`pnpm reads ${String(known.length)} settings, found among ${String(names.length)} candidates`);
    for (const n of ['include', 'allowBuilds', 'lockfile', ...SAFE_SETTINGS]) assert.ok(known.includes(n), `${n} not found: has the way pnpm is built, or its error for a bad value, changed?`);
    const open = known.filter((n) => !isSupplyChainKey(n) && !SAFE_SETTINGS.has(n));
    assert.deepEqual(sorted(open), sorted(ASKS), 'classify each new setting: SUPPLY_CHAIN_KEYS or SAFE_SETTINGS in rules/settings.ts, or ASKS here');
  });
});

describe('pnpm behaviour the guard relies on', { concurrency: 8 }, () => {
  const runs = (args: string[], want: string[], not: string[] = []): void => {
    test(`pnpm ${args.join(' ')} → ${want.join(', ')}`, async () => {
      const { out } = await pnpm(args, project);
      // Echoed output only: pnpm also prints the command line it runs, after a `$`.
      const lines = out.split('\n').filter((l) => !l.includes('$')).join('\n');
      for (const w of want) assert.ok(lines.includes(w), `no ${w} in:\n${out}`);
      for (const w of not) assert.ok(!lines.includes(w), `unexpected ${w} in:\n${out}`);
    });
  };

  // An unknown word runs the script of that name, else any program of that name.
  runs(['hello'], ['ROOT-hello']);
  runs(['guard-probe-tool'], ['TOOL-ran']);
  runs(['pm', 'guard-probe-tool'], ['TOOL-ran']);
  // The fallback is exec: the same folder, and the arguments untouched.
  const bin = join(project, 'node_modules/.bin/guard-probe-tool');
  for (const exec of [[], ['exec']]) {
    runs([...exec, 'guard-probe-tool', '-C', 'sub', '--filter', 'x'], ['TOOL-ran in project with -C sub --filter x']);
    runs(['-C', 'sub', ...exec, bin, 'a'], ['TOOL-ran in sub with a']);
    runs(['--filter', 'sub', ...exec, bin, 'a'], ['TOOL-ran in sub with a']);
  }
  // pnpm installs what is missing before it runs a script or a program. This repository's
  // pnpm-workspace.yaml stops that with verifyDepsBeforeRun: error (the policy tests require it).
  // Each run gets a project of its own: two packages in the workspace, `other` outside it, each
  // with a dependency that is not installed.
  let made = 0;
  const missing = async (args: string[], opts: { setting?: string; cwd?: string; files?: Record<string, string>; env?: Record<string, string>; before?: string[] } = {}): Promise<Run & { installed: string[] }> => {
    const dir = join(root, `missing-${String(made++)}`);
    const manifest = (name: string): string => JSON.stringify({ name, private: true, scripts: { hello: 'echo SCRIPT-ran' }, dependencies: { dep: `file:${join(dir, 'dep')}` } });
    writeFiles(dir, {
      'package.json': manifest('missing'), 'sub/package.json': manifest('sub'), 'other/package.json': manifest('other'),
      'dep/package.json': JSON.stringify({ name: 'dep', version: '1.0.0' }),
      'pnpm-workspace.yaml': `packages:\n  - sub\n${opts.setting ?? ''}`, ...opts.files,
    });
    const at = join(dir, opts.cwd ?? '.');
    if (opts.before !== undefined) assert.ok((await pnpm(opts.before, at)).ok, 'the step before works');
    const r = await pnpm(args, at, opts.env);
    return { ...r, installed: ['.', 'sub', 'other'].filter((d) => existsSync(join(dir, d, 'node_modules/dep'))) };
  };
  const ERROR = 'verifyDepsBeforeRun: error\n';
  const ran = (out: string): boolean => out.split('\n').some((l) => l.trim() === 'SCRIPT-ran');

  test('a script runs without installing what is missing first, with the setting of this repository', async () => {
    for (const args of [['hello'], ['run', 'hello'], ['exec', 'true'], ['-r', 'hello'], ['--filter', 'sub', 'hello']]) {
      const r = await missing(args, { setting: ERROR });
      assert.deepEqual(r.installed, [], r.out);
      assert.ok(!r.ok && r.out.includes('ERR_PNPM_VERIFY_DEPS_BEFORE_RUN') && r.out.includes('pnpm install') && !ran(r.out), `it must stop and say what to do:\n${r.out}`);
    }
    const done = await missing(['hello'], { setting: ERROR, before: ['install'] });
    assert.ok(done.ok && ran(done.out), `after an install the script runs:\n${done.out}`);
  });
  test('without the setting, pnpm installs before a script and before a program', async () => {
    for (const args of [['hello'], ['run', 'hello'], ['exec', 'true']]) {
      const r = await missing(args);
      assert.ok(r.ok && r.installed.includes('.'), `pnpm's default changed: decide again what the guard and the policy test need\n${r.out}`);
    }
  });
  // The guard asks on these (installsFirst in rules/packages.ts).
  test('pnpm does not use the setting with --ignore-workspace, outside the workspace, or below another workspace file', async () => {
    for (const args of [['--ignore-workspace', 'hello'], ['run', '--ignore-workspace', 'hello'], ['exec', '--ignore-workspace', 'true']]) {
      assert.deepEqual((await missing(args, { setting: ERROR })).installed, ['.'], args.join(' '));
    }
    assert.deepEqual((await missing(['-C', 'other', 'hello'], { setting: ERROR })).installed, ['other']);
    assert.deepEqual((await missing(['hello'], { setting: ERROR, cwd: 'sub', files: { 'sub/pnpm-workspace.yaml': 'packages: []\n' } })).installed, ['sub']);
  });
  // The guard denies the options and variables of the first two, and passes the others.
  test('pnpm uses the setting in every other form', async () => {
    for (const args of [['--config.ignore-workspace=true', 'hello'], ['-C', 'sub', 'hello'], ['hello', '--ignore-workspace']]) {
      assert.deepEqual((await missing(args, { setting: ERROR })).installed, [], args.join(' '));
    }
    assert.deepEqual((await missing(['hello'], { setting: ERROR, env: { PNPM_CONFIG_IGNORE_WORKSPACE: 'true' } })).installed, []);
    assert.deepEqual((await missing(['--filter', 'sub', 'hello'], { setting: ERROR, files: { 'sub/pnpm-workspace.yaml': 'packages: []\n' } })).installed, []);
  });
  test('pnpm run never falls back to a program', async () => {
    const r = await pnpm(['run', 'guard-probe-tool'], project);
    assert.equal(r.ok, false);
    assert.ok(!r.out.includes('TOOL-ran'));
  });
  runs(['run', '/^hel/'], ['ROOT-hello']);
  runs(['/^hel/'], ['ROOT-hello']);

  // Options after a script name go to the script; before it, to pnpm.
  runs(['hello', '-C', 'sub'], ['ROOT-hello -C sub']);
  runs(['hello', '--filter', 'sub'], ['ROOT-hello --filter sub']);
  runs(['run', 'hello', '-C', 'sub'], ['ROOT-hello -C sub']);
  runs(['start', '--filter', 'sub'], ['ROOT-start --filter sub']);
  runs(['-Csub', 'hello'], ['SUB-hello'], ['ROOT']);
  runs(['-C=sub', 'hello'], ['SUB-hello'], ['ROOT']);
  runs(['run', '--filter', 'sub', 'hello'], ['SUB-hello'], ['ROOT']);

  // Prefixes and options that select packages.
  for (const p of [...(PNPM_COMMANDS.get('recursive')?.names ?? []), '--parallel', '-r']) runs([p, 'hello'], ['SUB-hello'], ['ROOT']);
  runs(['--recursive=false', 'hello'], ['ROOT-hello'], ['SUB']);
  runs(['pm', 'hello'], ['ROOT-hello']);
  runs(['-r', '--include-workspace-root', 'hello'], ['SUB-hello', 'ROOT-hello']);

  // Same-named scripts: only for the commands marked scriptWins. `setup` is left out: if it
  // ever stopped preferring the script, this test would set up pnpm for real.
  runs(['restart'], ['ROOT-stop', 'ROOT-restart', 'ROOT-start']);
  for (const n of commands.filter((c) => c.scriptWins === true).flatMap((c) => c.names)) if (n !== 'setup') runs([n], [`ROOT-${n}`]);
  runs(['pm', 'tasks'], [], ['ROOT-tasks']);
  for (const n of ['list', 'root', 'prefix', 'peers']) {
    test(`pnpm ${n} is pnpm's own command, and works`, async () => {
      const r = await pnpm([n], project);
      assert.ok(r.ok && !r.out.includes(`ROOT-${n}`), r.out);
    });
  }

  // Options that no help page lists.
  for (const o of PNPM_UNLISTED.values) runs([o, 'list', 'hello'], ['ROOT-hello']);
  for (const o of PNPM_UNLISTED.flags) runs([o, 'hello'], ['ROOT-hello']);
});
