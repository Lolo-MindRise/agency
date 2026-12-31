// The half of the machine doctor that judges: invented facts in, lines out. It starts no program and
// reads only files of this repository. Every check has a case that passes, one that fails, and one where its
// fact could not be collected.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { command, FROM_RUNBOOKS, NEW, PLAIN, type CommandName } from '../../scripts/doctor/commands.ts';
import { examine, JUDGES } from '../../scripts/doctor/judge.ts';
import { clean, exitCode, parseChecks, render, type Line } from '../../scripts/doctor/print.ts';
import { blocked, got, type Facts, type Mark, type Me, type SettingsFacts, type Stat, type Unit } from '../../scripts/doctor/types.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const AREAS = parseChecks(read('scripts/doctor/checks.txt'));
const IDS = AREAS.flatMap((a) => a.checks.map((c) => c.id));

const NOW = Date.parse('2026-12-31T12:00:00Z');
const me: Me = { uid: 1234, gid: 2345, repo: '~/code/agency', node: '26.15.1', pnpm: '12.30.1', distro: 'Ubuntu-26.04', now: NOW, names: false };

const MINTER = 990;
const stat = (kind: 'file' | 'folder', uid: number, gid: number, mode: number, changed = NOW): Stat => ({ kind, uid, gid, mode, changed });
/** The user settings, when they are right. */
const settings = (): SettingsFacts => ({
  exists: true, strictAllowlist: true, missingHosts: [], otherHosts: 0, otherNetwork: 0, missingLockRules: [], foreignLockRules: 0,
  sandbox: { enabled: null, failIfUnavailable: null, allowUnsandboxedCommands: null, enableWeakerNestedSandbox: null }, excludedCommands: 0, unknownSandbox: 0,
  disableAllHooks: null, permissionRequest: false, preToolUse: false, modelVariables: [], loginVariables: [],
});
/** The project's: they switch the sandbox on, and have the guard's hook. */
const projectSettings = (): SettingsFacts => ({
  ...settings(), strictAllowlist: null, sandbox: { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, enableWeakerNestedSandbox: null }, preToolUse: true,
});
const localSettings = (): SettingsFacts => ({ ...settings(), strictAllowlist: null });
const unit = (): Unit => ({ loaded: true, ownFile: true, otherDropIns: 0, stale: false, group: 'someone', active: 'active', enabled: 'enabled' });
const tool = (version: string): Facts['tools']['git'] => got({ state: 'there', version });
const actor = { actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'pull_request' };

/** A computer where everything is right. */
const good = (): Facts => ({
  kernel: got('6.6.87-microsoft-standard-WSL2'),
  systemd: got('running'),
  windowsDisk: got(false),
  tools: {
    git: tool('2.53.0'), gh: tool('2.46.0'), systemctl: tool('259'), bwrap: tool('0.11.1'), socat: tool('1.8.1'), jq: tool('1.8.1'),
    openssl: tool('3.5.5'), curl: tool('8.18.0'), claude: tool('2.1.358'),
  },
  node: got({ version: '26.15.1', inPlace: true }),
  pnpm: got({ version: '12.30.1', want: '12.30.1' }),
  sandbox: got({ starts: true, appArmor: false }),
  userSettings: got(settings()),
  localSettings: got(localSettings()),
  projectSettings: got(projectSettings()),
  modelVariables: [],
  loginVariables: [],
  guardFiles: got({ changed: 0, missing: 0, extra: 0 }),
  settingsFile: got({ changed: 0, missing: 0, extra: 0 }),
  guard: got({ tripped: false, locks: 0, warnings: 0, tokenPath: true }),
  keyFolder: got({ stat: stat('folder', 0, 0, 0o700), canEnter: false }),
  installed: got({
    folder: stat('folder', 0, 0, 0o755),
    minter: { stat: stat('file', 0, 0, 0o755), id: 'm' },
    service: { stat: stat('file', 0, 0, 0o644), id: 's' },
    timer: { stat: stat('file', 0, 0, 0o644), id: 't' },
  }),
  main: got({ minter: 'm', service: 's', timer: 't' }),
  service: got(unit()),
  timer: got(unit()),
  group: got('someone'),
  tokenFolder: got({
    minterUser: MINTER, folder: stat('folder', MINTER, me.gid, 0o750), token: stat('file', MINTER, me.gid, 0o640, NOW - 60_000),
    settings: stat('file', MINTER, me.gid, 0o640),
  }),
  oldToken: got(false),
  pushAddresses: got({ right: 1, other: 0 }),
  helpers: got({ gh: 1, other: 0, settings: 0 }),
  lockFolders: got({ store: stat('folder', me.uid, me.gid, 0o700), dirs: stat('folder', me.uid, me.gid, 0o700) }),
  lockEntry: got('right'),
  lockUnit: got('enabled'),
  store: got({ stat: stat('folder', me.uid, me.gid, 0o755), filled: true }),
  packages: got('right'),
  open: got([]),
  hasName: got(true),
  hasEmail: got(true),
  protection: got({
    required_status_checks: { strict: true, contexts: ['verify'] },
    required_pull_request_reviews: { required_approving_review_count: 1, dismiss_stale_reviews: true, require_code_owner_reviews: true, require_last_push_approval: true },
    enforce_admins: { enabled: true },
    allow_force_pushes: { enabled: false },
    allow_deletions: { enabled: false },
  }),
  rulesets: got([{
    name: 'main-only-manuel', target: 'branch', enforcement: 'active', conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
    rules: [{ type: 'update' }], bypass_actors: [actor],
  }]),
});

/** The value of a fact, to alter it. */
function value<K extends keyof Facts>(f: Facts, key: K): Facts[K] extends { got: true; value: infer V } | { got: false } ? V : never {
  const fact = f[key] as { got: boolean; value: unknown };
  assert.ok(fact.got, key);
  return fact.value as never;
}

type Alter = (f: Facts) => void;
interface Case {
  /** What is wrong, how it is made, the mark, and what the line and its steps must say. */
  fail: [string, Alter, Mark, RegExp][];
  /** The fact cannot be collected, and what has to be fixed first. */
  blocked: [Alter, RegExp];
}

const noTool = (name: keyof Facts['tools'], install: RegExp): Case => ({
  fail: [
    ['missing', (f) => void (f.tools[name] = got({ state: 'missing' })), 'MISSING', install],
    ['a Windows program', (f) => void (f.tools[name] = got({ state: 'windows' })), 'WRONG', /Windows/],
    ['one that others can change', (f) => void (f.tools[name] = got({ state: 'unsafe', place: "'/opt/our tools'", why: 'others' })), 'WRONG',
      /others can change '\/opt\/our tools'[\s\S]*\nsudo chmod o-w '\/opt\/our tools'\n/],
    ['one in your home folder that others can change', (f) => void (f.tools[name] = got({ state: 'unsafe', place: '~/invented-client/bin', why: 'others' })), 'WRONG',
      /others can change a place in your home folder[\s\S]*doctor\.sh --names/],
    ['one in the repository', (f) => void (f.tools[name] = got({ state: 'unsafe', place: '~/code/agency/node_modules/.bin', why: 'repository' })), 'WRONG',
      new RegExp(`~/code/agency/node_modules/\\.bin[\\s\\S]*\\ntype -a ${name}\\n[\\s\\S]*nano ~/\\.bashrc`)],
  ],
  blocked: [(f) => void (f.tools[name] = blocked('version')), /version/],
});
const protectionRow = (alter: (p: NonNullable<ReturnType<typeof protection>>) => void, says: RegExp): Case => ({
  fail: [
    ['off', (f) => alter(protection(f)), 'WRONG', says],
    ['not protected at all', (f) => void (f.protection = got(null)), 'WRONG', /not protected at all/],
  ],
  blocked: [(f) => void (f.protection = blocked('gh-rights')), /administrator/],
});
const protection = (f: Facts): NonNullable<Extract<Facts['protection'], { got: true }>['value']> => {
  const p = value(f, 'protection');
  assert.ok(p);
  return p;
};
const reviews = (p: ReturnType<typeof protection>): NonNullable<typeof p.required_pull_request_reviews> => p.required_pull_request_reviews ?? {};

const CASES: Record<string, Case> = {
  linux: {
    fail: [
      ['WSL1', (f) => void (f.kernel = got('4.4.0-19041-Microsoft')), 'WRONG', /PowerShell in Windows, not here[^\n]*\nwsl --set-version Ubuntu-26\.04 2/],
      ['another system', (f) => void (f.kernel = got('')), 'WRONG', /PowerShell in Windows, not here[^\n]*\nwsl --install/],
    ],
    blocked: [(f) => void (f.kernel = blocked('file')), /ls -ld/],
  },
  systemd: {
    fail: [
      ['off', (f) => void (f.systemd = got('')), 'WRONG', /sudo nano \/etc\/wsl\.conf\n[^\n]*\n\[boot\]\nsystemd=true\n[^\n]*PowerShell in Windows, not here[^\n]*restarts WSL[^\n]*\nwsl --shutdown/],
      ['offline', (f) => void (f.systemd = got('offline')), 'WRONG', /offline/],
      ['starting', (f) => void (f.systemd = got('starting')), 'NOT CHECKED', /still starting/],
      ['a word nobody knows', (f) => void (f.systemd = got('purple')), 'WRONG', /purple/],
    ],
    blocked: [(f) => void (f.systemd = blocked('systemctl-answer')), /systemctl is-system-running/],
  },
  folder: {
    fail: [['on a Windows disk', (f) => void (f.windowsDisk = got(true)), 'WRONG', /git clone/]],
    blocked: [(f) => void (f.windowsDisk = blocked('file')), /ls -ld/],
  },
  git: noTool('git', /sudo apt install git/),
  node: {
    fail: [
      ['another version', (f) => void (f.node = got({ version: '24.1.0', inPlace: true })), 'WRONG', /nvm install 26\.15\.1/],
      ['in another place', (f) => void (f.node = got({ version: '26.15.1', inPlace: false })), 'WRONG', /~\/\.nvm/],
    ],
    blocked: [(f) => void (f.node = blocked('versions-file')), /git restore \.nvmrc/],
  },
  pnpm: {
    fail: [
      ['missing', (f) => void (f.pnpm = got({ version: null, want: '12.30.1' })), 'MISSING', /nvm exec 26\.15\.1 npm install -g --force pnpm@12\.30\.1/],
      ['another version', (f) => void (f.pnpm = got({ version: '12.30.0', want: '12.30.1' })), 'WRONG', /12\.30\.0/],
    ],
    blocked: [(f) => void (f.pnpm = blocked('version')), /version/],
  },
  claude: noTool('claude', /claude\.ai\/install\.sh/),
  bwrap: noTool('bwrap', /sudo apt install bubblewrap socat/),
  socat: noTool('socat', /sudo apt install bubblewrap socat/),
  gh: noTool('gh', /sudo apt install gh/),
  jq: noTool('jq', /sudo apt install jq/),
  openssl: noTool('openssl', /sudo apt install openssl/),
  curl: {
    ...noTool('curl', /sudo apt install curl/),
    fail: [
      ...noTool('curl', /sudo apt install curl/).fail,
      ['too old', (f) => void (f.tools.curl = tool('7.83.1')), 'WRONG', /7\.84/],
      ['far too old', (f) => void (f.tools.curl = tool('6.99')), 'WRONG', /7\.84/],
    ],
  },
  sandbox: {
    fail: [
      ['the system refuses', (f) => void (f.sandbox = got({ starts: false, appArmor: false })), 'WRONG', /bwrap --ro-bind/],
      ['AppArmor refuses', (f) => void (f.sandbox = got({ starts: false, appArmor: true })), 'WRONG', /sudo nano \/etc\/apparmor\.d\/bwrap[\s\S]*userns,[\s\S]*sudo systemctl reload apparmor/],
      ['the local settings switch it off', (f) => void (value(f, 'localSettings').sandbox.enabled = false), 'WRONG',
        /\.claude\/settings\.local\.json has "enabled": false[\s\S]*nano \.claude\/settings\.local\.json/],
      ['the local settings let commands out', (f) => void (value(f, 'localSettings').sandbox.allowUnsandboxedCommands = true), 'WRONG', /settings\.local\.json has "allowUnsandboxedCommands": true/],
      ['the local settings let Claude Code start without it', (f) => void (value(f, 'localSettings').sandbox.failIfUnavailable = false), 'WRONG', /settings\.local\.json has "failIfUnavailable": false/],
      ['the user settings make it weaker', (f) => void (value(f, 'userSettings').sandbox.enableWeakerNestedSandbox = true), 'WRONG', /~\/\.claude\/settings\.json has "enableWeakerNestedSandbox": true[\s\S]*nano ~\/\.claude/],
      ['the user settings except a command', (f) => void (value(f, 'userSettings').excludedCommands = 1), 'WRONG', /~\/\.claude\/settings\.json has "excludedCommands"[\s\S]*nano ~\/\.claude/],
      ['no file switches it on', (f) => void (value(f, 'projectSettings').sandbox.enabled = null), 'WRONG', /no settings file has "enabled": true[\s\S]*git restore --source=HEAD/],
      ['a setting that the doctor does not know', (f) => void (value(f, 'localSettings').unknownSandbox = 1), 'BY HAND', /settings\.local\.json[\s\S]*nano \.claude\/settings\.local\.json/],
    ],
    blocked: [(f) => void (f.sandbox = blocked('bwrap')), /bubblewrap/],
  },
  allowlist: {
    fail: [
      ['off', (f) => void (value(f, 'userSettings').strictAllowlist = false), 'WRONG', /nano ~\/\.claude\/settings\.json\n[^\n]*\n"strictAllowlist": true/],
      ['no file', (f) => void (value(f, 'userSettings').exists = false), 'MISSING', /"strictAllowlist": true/],
      ['off in the local settings', (f) => void (value(f, 'localSettings').strictAllowlist = false), 'WRONG', /\.claude\/settings\.local\.json[\s\S]*nano \.claude\/settings\.local\.json/],
    ],
    blocked: [(f) => void (f.userSettings = blocked('user-settings')), /not valid JSON/],
  },
  domains: {
    fail: [
      ['one is missing', (f) => void (value(f, 'userSettings').missingHosts = ['github.com']), 'WRONG', /github\.com/],
      ['others', (f) => void (value(f, 'userSettings').otherHosts = 2), 'WRONG', /2 other/],
      ['no file', (f) => void (value(f, 'userSettings').exists = false), 'MISSING', /"allowedDomains"/],
      ['others in the local settings', (f) => void (value(f, 'localSettings').otherHosts = 1), 'WRONG', /1 other in \.claude\/settings\.local\.json[\s\S]*nano \.claude\/settings\.local\.json/],
      ['another way out', (f) => void (value(f, 'localSettings').otherNetwork = 1), 'WRONG', /1 other setting under "network" in \.claude\/settings\.local\.json/],
    ],
    blocked: [(f) => void (f.userSettings = blocked('user-settings')), /not valid JSON/],
  },
  'lock-rules': {
    fail: [
      ['one is missing', (f) => void (value(f, 'userSettings').missingLockRules = ['x']), 'WRONG', /"\/run\/user\/1234\/pnpm-store-operation-locks-1234\/\*\*"/],
      ['another user number', (f) => void Object.assign(value(f, 'userSettings'), { missingLockRules: ['x', 'y'], foreignLockRules: 2 }), 'WRONG', /another user number/],
      ['no file', (f) => void (value(f, 'userSettings').exists = false), 'MISSING', /pnpm-dir-locks-1234/],
    ],
    blocked: [(f) => void (f.userSettings = blocked('user-settings')), /not valid JSON/],
  },
  hooks: {
    fail: [
      ['PermissionRequest', (f) => void (value(f, 'userSettings').permissionRequest = true), 'WRONG', /PermissionRequest/],
      ['PreToolUse', (f) => void (value(f, 'userSettings').preToolUse = true), 'BY HAND', /PreToolUse/],
      ['both', (f) => void Object.assign(value(f, 'userSettings'), { permissionRequest: true, preToolUse: true }), 'WRONG', /PermissionRequest/],
      ['PermissionRequest in the local settings', (f) => void (value(f, 'localSettings').permissionRequest = true), 'WRONG', /PermissionRequest[\s\S]*nano \.claude\/settings\.local\.json/],
      ["PermissionRequest in the project's settings", (f) => void (value(f, 'projectSettings').permissionRequest = true), 'WRONG', /PermissionRequest[\s\S]*git restore --source=HEAD/],
      ['PreToolUse in the local settings', (f) => void (value(f, 'localSettings').preToolUse = true), 'BY HAND', /PreToolUse[\s\S]*nano \.claude\/settings\.local\.json/],
      ['all off in the local settings', (f) => void (value(f, 'localSettings').disableAllHooks = true), 'WRONG', /settings\.local\.json[^\n]*"disableAllHooks"[\s\S]*nano \.claude\/settings\.local\.json/],
      ['all off in the user settings', (f) => void (value(f, 'userSettings').disableAllHooks = true), 'WRONG', /~\/\.claude\/settings\.json[^\n]*"disableAllHooks"[\s\S]*nano ~\/\.claude/],
    ],
    blocked: [(f) => void (f.userSettings = blocked('user-settings')), /not valid JSON/],
  },
  model: {
    fail: [
      ['in this terminal', (f) => void f.modelVariables.push('ANTHROPIC_MODEL'), 'WRONG', /ANTHROPIC_MODEL[\s\S]*grep -lsE/],
      ['in the user settings', (f) => void value(f, 'userSettings').modelVariables.push('CLAUDE_CODE_EFFORT_LEVEL'), 'WRONG', /CLAUDE_CODE_EFFORT_LEVEL[\s\S]*nano ~\/\.claude/],
      ['in the local settings', (f) => void value(f, 'localSettings').modelVariables.push('ANTHROPIC_MODEL'), 'WRONG', /settings\.local\.json/],
      ['found, and a file cannot be read', (f) => {
        f.modelVariables.push('ANTHROPIC_MODEL');
        f.userSettings = blocked('user-settings');
      }, 'WRONG', /ANTHROPIC_MODEL/],
    ],
    blocked: [(f) => void (f.localSettings = blocked('local-settings')), /settings\.local\.json/],
  },
  'guard-copy': {
    fail: [
      ['a changed file', (f) => void (value(f, 'guardFiles').changed = 1), 'WRONG', /1 changed/],
      ['a missing file', (f) => void (value(f, 'guardFiles').missing = 1), 'WRONG', /1 missing/],
      ['a file too many', (f) => void (value(f, 'guardFiles').extra = 1), 'WRONG', /1 too many[\s\S]*git clean/],
    ],
    blocked: [(f) => void (f.guardFiles = blocked('git')), /sudo apt install git/],
  },
  'guard-settings': {
    fail: [
      ['changed', (f) => void (value(f, 'settingsFile').changed = 1), 'WRONG', /git restore --source=HEAD/],
      ['gone', (f) => void (value(f, 'settingsFile').missing = 1), 'WRONG', /git restore --source=HEAD/],
    ],
    blocked: [(f) => void (f.settingsFile = blocked('git-answer')), /git status/],
  },
  tripwire: {
    fail: [['set', (f) => void (value(f, 'guard').tripped = true), 'WRONG', /cli\.ts status[\s\S]*cli\.ts reset/]],
    blocked: [(f) => void (f.guard = blocked('guard-answer')), /cli\.ts status/],
  },
  locks: {
    fail: [['two', (f) => void (value(f, 'guard').locks = 2), 'WRONG', /2 sessions/]],
    blocked: [(f) => void (f.guard = blocked('guard-answer')), /cli\.ts status/],
  },
  warnings: {
    fail: [['three', (f) => void (value(f, 'guard').warnings = 3), 'WRONG', /3 warnings/]],
    blocked: [(f) => void (f.guard = blocked('guard-answer')), /cli\.ts status/],
  },
  key: {
    fail: [
      ['missing', (f) => void (value(f, 'keyFolder').stat = null), 'MISSING', /Never use the key of another computer[\s\S]*sudo install -m 0400/],
      ['yours', (f) => void (value(f, 'keyFolder').stat = stat('folder', me.uid, me.gid, 0o700)), 'WRONG', /sudo install -d -m 0700 -o root -g root/],
      ['open to others', (f) => void (value(f, 'keyFolder').stat = stat('folder', 0, 0, 0o755)), 'WRONG', /mode 0755/],
      ['a file', (f) => void (value(f, 'keyFolder').stat = stat('file', 0, 0, 0o700)), 'WRONG', /not a folder/],
      ['you can still enter', (f) => void (value(f, 'keyFolder').canEnter = true), 'WRONG', /can open it/],
    ],
    blocked: [(f) => void (f.keyFolder = blocked('file')), /ls -ld/],
  },
  minter: {
    fail: [
      ['missing', (f) => void (value(f, 'installed').minter = { stat: null, id: null }), 'MISSING', /useradd[\s\S]*Group=%s[\s\S]*enable --now/],
      ['another version', (f) => void (value(f, 'installed').minter.id = 'old'), 'WRONG', /not the one on main/],
      ['others may change it', (f) => void (value(f, 'installed').minter.stat = stat('file', 0, 0, 0o777)), 'WRONG', /sudo chown root:root/],
      ['not of root', (f) => void (value(f, 'installed').minter.stat = stat('file', me.uid, 0, 0o755)), 'WRONG', /sudo chown root:root/],
      ['in a folder that is not of root', (f) => void (value(f, 'installed').folder = stat('folder', me.uid, 0, 0o755)), 'WRONG', /sudo chown root:root/],
    ],
    blocked: [(f) => void (f.main = blocked('fetch')), /cd ~\/code\/agency && git fetch origin/],
  },
  units: {
    fail: [
      ['one is missing', (f) => void (value(f, 'installed').timer = { stat: null, id: null }), 'MISSING', /agency-gh\.timer/],
      ['another service', (f) => void (value(f, 'installed').service.id = 'old'), 'WRONG', /not the ones on main/],
      ['others may change it', (f) => void (value(f, 'installed').service.stat = stat('file', 0, 0, 0o666)), 'WRONG', /sudo chown root:root/],
      ['a drop-in of the service', (f) => void (value(f, 'service').otherDropIns = 1), 'WRONG', /sudo systemctl revert/],
      ['a drop-in of the timer', (f) => void (value(f, 'timer').otherDropIns = 1), 'WRONG', /sudo systemctl revert/],
      ['another file', (f) => void (value(f, 'timer').ownFile = false), 'WRONG', /sudo systemctl revert/],
      ['not read again', (f) => void (value(f, 'service').stale = true), 'WRONG', /sudo systemctl daemon-reload/],
      ['not loaded', (f) => void (value(f, 'timer').loaded = false), 'WRONG', /sudo systemctl daemon-reload/],
      ['the group of another computer', (f) => void (value(f, 'service').group = 'lolo'), 'WRONG', /Group=%s/],
    ],
    blocked: [(f) => void (f.service = blocked('systemctl-answer')), /systemctl/],
  },
  'token-folder': {
    fail: [
      ['missing', (f) => void (value(f, 'tokenFolder').folder = null), 'MISSING', /sudo systemctl start agency-gh\.service/],
      ['no minter user', (f) => void (value(f, 'tokenFolder').minterUser = null), 'MISSING', /useradd/],
      ['no token', (f) => void (value(f, 'tokenFolder').token = null), 'MISSING', /sudo systemctl start/],
      ['open to others', (f) => void (value(f, 'tokenFolder').folder = stat('folder', MINTER, me.gid, 0o755)), 'WRONG', /mode/],
      ['a token that others can read', (f) => void (value(f, 'tokenFolder').token = stat('file', MINTER, me.gid, 0o644)), 'WRONG', /mode/],
      ['another owner', (f) => void (value(f, 'tokenFolder').token = stat('file', me.uid, me.gid, 0o640)), 'WRONG', /owner/],
      ['another group', (f) => void (value(f, 'tokenFolder').folder = stat('folder', MINTER, 7, 0o750)), 'WRONG', /group/],
    ],
    blocked: [(f) => void (f.tokenFolder = blocked('file')), /ls -ld/],
  },
  'token-path': {
    fail: [['another folder', (f) => void (value(f, 'guard').tokenPath = false), 'WRONG', /nano \.claude\/settings\.local\.json/]],
    blocked: [(f) => void (f.guard = blocked('guard-answer')), /cli\.ts status/],
  },
  timer: {
    fail: [
      ['stopped', (f) => void (value(f, 'timer').active = 'inactive'), 'WRONG', /sudo systemctl enable --now agency-gh\.timer/],
      ['off at the next start', (f) => void (value(f, 'timer').enabled = 'disabled'), 'WRONG', /sudo systemctl enable --now/],
      ['not there', (f) => void (value(f, 'timer').loaded = false), 'MISSING', /part 6/],
    ],
    blocked: [(f) => void (f.timer = blocked('systemctl')), /systemd/],
  },
  'token-age': {
    fail: [
      ['old', (f) => void (value(f, 'tokenFolder').token = stat('file', MINTER, me.gid, 0o640, NOW - 11 * 60_000)), 'WRONG', /11 minutes/],
      ['from the future', (f) => void (value(f, 'tokenFolder').token = stat('file', MINTER, me.gid, 0o640, NOW + 5 * 60_000)), 'WRONG', /clock/],
      ['no token', (f) => void (value(f, 'tokenFolder').token = null), 'MISSING', /journalctl/],
    ],
    blocked: [(f) => void (f.tokenFolder = blocked('file')), /ls -ld/],
  },
  'login-variables': {
    fail: [
      ['a token in this terminal', (f) => void f.loginVariables.push('GH_TOKEN'), 'WRONG', /GH_TOKEN[\s\S]*grep -lsE/],
      ['in the user settings', (f) => void value(f, 'userSettings').loginVariables.push('GITHUB_TOKEN'), 'WRONG', /GITHUB_TOKEN/],
      ['VS Code', (f) => void f.loginVariables.push('GIT_ASKPASS'), 'WRONG', /VS Code/],
    ],
    blocked: [(f) => void (f.userSettings = blocked('user-settings')), /not valid JSON/],
  },
  'old-token': {
    fail: [['still there', (f) => void (f.oldToken = got(true)), 'WRONG', /rm -r ~\/\.config\/gh-agency/]],
    blocked: [(f) => void (f.oldToken = blocked('file')), /ls -ld/],
  },
  push: {
    fail: [
      ['another address', (f) => void (f.pushAddresses = got({ right: 0, other: 1 })), 'WRONG', /git remote set-url/],
      ['one more', (f) => void (f.pushAddresses = got({ right: 1, other: 1 })), 'WRONG', /git remote set-url/],
      ['none', (f) => void (f.pushAddresses = got({ right: 0, other: 0 })), 'WRONG', /git remote set-url/],
    ],
    blocked: [(f) => void (f.pushAddresses = blocked('git-answer')), /git status/],
  },
  helper: {
    fail: [
      ['none', (f) => void (f.helpers = got({ gh: 0, other: 0, settings: 0 })), 'MISSING', /gh auth setup-git/],
      ['another one', (f) => void (f.helpers = got({ gh: 0, other: 1, settings: 0 })), 'WRONG', /gh auth setup-git/],
      ['another one next to gh', (f) => void (f.helpers = got({ gh: 1, other: 1, settings: 0 })), 'WRONG', /git config --global --edit/],
      ['a header with a login', (f) => void (f.helpers = got({ gh: 1, other: 0, settings: 1 })), 'WRONG', /extraHeader/],
    ],
    blocked: [(f) => void (f.helpers = blocked('git')), /sudo apt install git/],
  },
  'lock-folders': {
    fail: [
      ['one is missing', (f) => void (value(f, 'lockFolders').dirs = null), 'MISSING', /systemd-tmpfiles --user --create/],
      ['open to others', (f) => void (value(f, 'lockFolders').store = stat('folder', me.uid, me.gid, 0o755)), 'WRONG', /chmod 700/],
      ['of another user', (f) => void (value(f, 'lockFolders').store = stat('folder', 0, 0, 0o700)), 'WRONG', /owner/],
    ],
    blocked: [(f) => void (f.lockFolders = blocked('file')), /ls -ld/],
  },
  'lock-start': {
    fail: [
      ['no entry', (f) => void (f.lockEntry = got('missing')), 'MISSING', /\nmkdir -p ~\/\.config\/user-tmpfiles\.d[\s\S]*\nEOF\n[\s\S]*systemctl --user enable/],
      ['another entry', (f) => void (f.lockEntry = got('other')), 'WRONG', /\nEOF\n/],
      ['not switched on', (f) => void (f.lockUnit = got('disabled')), 'WRONG', /systemctl --user enable systemd-tmpfiles-setup\.service/],
      ['no entry, and systemd does not answer', (f) => {
        f.lockEntry = got('missing');
        f.lockUnit = blocked('user-systemctl');
      }, 'MISSING', /\nEOF\n/],
    ],
    blocked: [(f) => void (f.lockUnit = blocked('user-systemctl')), /systemctl --user/],
  },
  store: {
    fail: [
      ['missing', (f) => void (f.store = got({ stat: null, filled: false })), 'MISSING', /pnpm install --frozen-lockfile/],
      ['empty', (f) => void (f.store = got({ stat: stat('folder', me.uid, me.gid, 0o755), filled: false })), 'MISSING', /pnpm install/],
      ['of another user', (f) => void (f.store = got({ stat: stat('folder', 0, 0, 0o755), filled: true })), 'WRONG', /owner/],
    ],
    blocked: [(f) => void (f.store = blocked('file')), /ls -ld/],
  },
  packages: {
    fail: [
      ['missing', (f) => void (f.packages = got('missing')), 'MISSING', /pnpm install --frozen-lockfile/],
      ['of another commit', (f) => void (f.packages = got('other')), 'WRONG', /pnpm install --frozen-lockfile/],
    ],
    blocked: [(f) => void (f.packages = blocked('file')), /ls -ld/],
  },
  hidden: {
    fail: [
      ['two are open', (f) => void (f.open = got([
        { path: '~/secret-one', folder: true, missing: 'both' }, { path: '~/secret-two', folder: false, missing: 'rules' },
      ])), 'WRONG', /2 places[\s\S]*doctor\.sh --names/],
      ['both lists are right, and the sandbox is off', (f) => void (value(f, 'localSettings').sandbox.enabled = false), 'WRONG', /settings\.local\.json has "enabled": false/],
      ['both lists are right, and a command runs outside the sandbox', (f) => void (value(f, 'userSettings').excludedCommands = 2), 'WRONG', /"excludedCommands"/],
      ['both lists are right, and a setting is not known', (f) => void (value(f, 'userSettings').unknownSandbox = 1), 'BY HAND', /~\/\.claude\/settings\.json/],
    ],
    blocked: [(f) => void (f.open = blocked('local-settings')), /settings\.local\.json/],
  },
  name: {
    fail: [['not set', (f) => void (f.hasName = got(false)), 'MISSING', /git config --global user\.name/]],
    blocked: [(f) => void (f.hasName = blocked('git')), /sudo apt install git/],
  },
  email: {
    fail: [['not set', (f) => void (f.hasEmail = got(false)), 'MISSING', /git config --global user\.email/]],
    blocked: [(f) => void (f.hasEmail = blocked('git')), /sudo apt install git/],
  },
  'protection-1': protectionRow((p) => void (p.required_pull_request_reviews = null), /Require a pull request/),
  'protection-2': protectionRow((p) => void (p.required_status_checks = { strict: true, contexts: [] }), /verify/),
  'protection-3': protectionRow((p) => void (p.required_status_checks = { strict: false, contexts: ['verify'] }), /up to date/),
  'protection-4': protectionRow((p) => void (p.enforce_admins = { enabled: false }), /Do not allow bypassing/),
  'protection-5': protectionRow((p) => void (p.allow_force_pushes = { enabled: true }), /Allow force pushes/),
  'protection-6': protectionRow((p) => void (p.allow_deletions = { enabled: true }), /Allow deletions/),
  'protection-7': protectionRow((p) => void (reviews(p).required_approving_review_count = 0), /Require approvals/),
  'protection-8': protectionRow((p) => void (reviews(p).dismiss_stale_reviews = false), /Dismiss stale/),
  'protection-9': protectionRow((p) => void (reviews(p).require_code_owner_reviews = false), /Code Owners/),
  'protection-10': protectionRow((p) => void (reviews(p).require_last_push_approval = false), /most recent reviewable push/),
  'protection-11': {
    fail: [
      ['no ruleset', (f) => void (f.rulesets = got([])), 'WRONG', /the App could merge[\s\S]*settings\/rules/],
      ['the App may bypass it', (f) => void value(f, 'rulesets')[0]?.bypass_actors?.push({ ...actor, actor_type: 'Integration' }), 'WRONG', /Repository admin/],
    ],
    blocked: [(f) => void (f.rulesets = blocked('github')), /GitHub gave no answer/],
  },
  sudo: {
    fail: [['always', () => undefined, 'BY HAND', /sudo -k; sudo -n true/]],
    blocked: [() => undefined, /password is required/],
  },
};

const lines = (alter: Alter = () => undefined, who: Me = me): Line[] => {
  const f = good();
  alter(f);
  return examine(f, who, AREAS);
};
const line = (id: string, alter?: Alter, who?: Me): Line => {
  const l = lines(alter, who).find((x) => x.id === id);
  assert.ok(l, id);
  return l;
};
/** The line as it is printed, without the result at the end. */
const printed = (l: Line, who: Me = me): string => render([l], who).split('\n\nResult:')[0] ?? '';

describe('the list of checks', () => {
  it('has the 13 areas of the plan, in its order', () => {
    const plan = (read('docs/plans/0004-phase-3.md').split('**What it checks**')[1] ?? '').split('**Rules it must keep**')[0] ?? '';
    const names = [...plan.matchAll(/^\| ([^|]+) \|/gm)].map((m) => m[1]).filter((n) => n !== 'Area');
    assert.equal(names.length, 13);
    assert.deepEqual(AREAS.map((a) => a.name), names);
    assert.deepEqual(AREAS.map((a) => a.part), names.map((_, i) => i + 1));
  });

  it('has a judge and test cases for each check, and no others', () => {
    assert.equal(new Set(IDS).size, IDS.length);
    assert.deepEqual(Object.keys(JUDGES).sort(), [...IDS].sort());
    assert.deepEqual(Object.keys(CASES).sort(), [...IDS].sort());
    assert.deepEqual(lines().map((l) => l.id), IDS);
  });

  it('refuses a line that it does not understand', () => assert.throws(() => parseChecks('area 1 System\nchek linux Linux\n')));
});

describe('each check', () => {
  for (const [id, c] of Object.entries(CASES)) {
    it(`${id}: passes`, () => assert.equal(line(id).verdict.mark, id === 'sudo' ? 'BY HAND' : 'ok', line(id).verdict.text));
    for (const [name, alter, mark, says] of c.fail) {
      it(`${id}: ${name}`, () => {
        const l = line(id, alter);
        assert.equal(l.verdict.mark, mark, l.verdict.text);
        assert.match(printed(l), says);
      });
    }
    it(`${id}: could not be looked at`, () => {
      const l = line(id, c.blocked[0]);
      // sudo is always by hand: the doctor never calls it, so there is no fact to collect.
      assert.equal(l.verdict.mark, id === 'sudo' ? 'BY HAND' : 'NOT CHECKED');
      assert.match(printed(l), c.blocked[1]);
    });
  }

  it('a switch counts from the first file that has it: local, project, user', () => {
    const mark = (alter: Alter): Mark => line('sandbox', alter).verdict.mark;
    assert.equal(mark((f) => void (value(f, 'userSettings').sandbox.enabled = false)), 'ok', "the project's file wins over the user's");
    assert.equal(mark((f) => {
      value(f, 'projectSettings').sandbox.enabled = false;
      value(f, 'localSettings').sandbox.enabled = true;
    }), 'ok', 'the local one wins over both');
    assert.equal(mark((f) => {
      value(f, 'userSettings').sandbox.enabled = true;
      value(f, 'projectSettings').sandbox.enabled = false;
    }), 'WRONG');
  });

  it('the settings that a line names are all there, and the project\'s file comes back once', () => {
    const l = line('sandbox', (f) => void Object.assign(value(f, 'projectSettings').sandbox, { enabled: null, failIfUnavailable: null, allowUnsandboxedCommands: null }));
    assert.equal(l.verdict.steps.filter((s) => s.run === 'settingsBack').length, 1);
    const unknown = printed(line('sandbox', (f) => void (value(f, 'userSettings').unknownSandbox = 1)));
    assert.match(unknown, /denyRead\. None may let a command out or show it a hidden file\.\n/, 'not cut off');
  });

  it('no line on the sandbox, hosts, hooks or folders is ok while one of the three files cannot be read', () => {
    for (const key of ['userSettings', 'projectSettings', 'localSettings'] as const) {
      const first = ({ userSettings: 'user-settings', projectSettings: 'project-settings', localSettings: 'local-settings' } as const)[key];
      for (const id of ['sandbox', 'allowlist', 'domains', 'hooks', 'hidden']) assert.equal(line(id, (f) => void (f[key] = blocked(first))).verdict.mark, 'NOT CHECKED', `${id}, ${key}`);
    }
  });

  it('a tool that others can change is not installed again, and its place is private in the home folder', () => {
    const unsafe: Alter = (f) => void (f.tools.git = got({ state: 'unsafe', place: '~/invented-client/bin', why: 'others' }));
    assert.doesNotMatch(printed(line('git', unsafe)), /invented|apt install/);
    const who = { ...me, names: true };
    assert.match(printed(line('git', unsafe, who), who), /others can change ~\/invented-client\/bin[\s\S]*\nchmod o-w ~\/invented-client\/bin\n/);
  });

  it('a pnpm whose version cannot be read says how to install it again', () => {
    const v = line('pnpm', (f) => void (f.pnpm = blocked('version'))).verdict;
    assert.equal(v.mark, 'NOT CHECKED');
    assert.ok(v.steps.some((s) => s.run === 'pnpm'), JSON.stringify(v));
  });

  it('an old curl is told from a new one by its numbers', () => {
    for (const v of ['7.84.0', '7.100', '8.0', '10.1']) assert.equal(line('curl', (f) => void (f.tools.curl = tool(v))).verdict.mark, 'ok', v);
    for (const v of ['7.9', '7.83.99', '1.200']) assert.equal(line('curl', (f) => void (f.tools.curl = tool(v))).verdict.mark, 'WRONG', v);
  });

  it('without systemd, a line whose fix needs it says that systemd comes first', () => {
    const off: Alter = (f) => {
      f.systemd = got('');
      f.service = f.timer = f.lockUnit = blocked('systemctl');
    };
    for (const id of ['units', 'timer', 'lock-start']) {
      assert.equal(line(id, off).verdict.mark, 'NOT CHECKED');
      assert.match(printed(line(id, off)), /systemd has to run first \(part 1, System\)/, id);
    }
    const gone: Alter = (f) => {
      off(f);
      value(f, 'installed').timer = value(f, 'installed').minter = { stat: null, id: null };
      value(f, 'tokenFolder').folder = value(f, 'tokenFolder').token = null;
      value(f, 'lockFolders').store = null;
    };
    for (const id of ['minter', 'units', 'token-folder', 'token-age', 'lock-folders']) {
      const text = printed(line(id, gone));
      const first = text.search(/systemd has to run first \(part 1, System\)/);
      assert.ok(first > 0 && first < text.search(/\n(?:[^\n]* )?systemctl |\nsystemd-tmpfiles /), text);
      assert.equal(line(id, gone).verdict.mark, 'MISSING');
    }
    // Where systemd runs, or the fix does not need it, nobody has to read about it.
    assert.doesNotMatch(printed(line('units', (f) => void (value(f, 'installed').timer = { stat: null, id: null }))), /systemd has to run first/);
    assert.doesNotMatch(printed(line('packages', (f) => {
      off(f);
      f.packages = got('missing');
    })), /systemd has to run first/);
  });

  it('nothing is ok when no fact could be collected', () => {
    const none = lines((f) => {
      for (const [k, v] of Object.entries(f)) if (typeof v === 'object' && 'got' in v) (f as unknown as Record<string, unknown>)[k] = blocked('file');
      for (const t of Object.keys(f.tools)) f.tools[t as keyof Facts['tools']] = blocked('version');
    });
    assert.deepEqual(none.filter((l) => l.verdict.mark !== 'NOT CHECKED').map((l) => l.id), ['sudo']);
  });
});

/** Every line that is not ok, from every case. */
const bad = Object.entries(CASES).flatMap(([id, c]) => [...c.fail.map(([, alter]) => line(id, alter)), line(id, c.blocked[0])])
  .concat(['git', 'gh', 'systemctl', 'bwrap', 'socat', 'version', 'git-answer', 'systemctl-answer', 'user-systemctl', 'guard-answer', 'bwrap-answer', 'versions-file',
    'gh-login', 'gh-settings', 'gh-rights', 'github', 'fetch', 'user-settings', 'local-settings', 'project-settings', 'file'].map((b) =>
    line('packages', (f) => void (f.packages = blocked(b as never)))));

describe('what a line that is not ok says', () => {
  it('what is wrong, a command, and the part of the guide', () => {
    for (const l of bad) {
      const text = printed(l);
      assert.ok(l.verdict.text.length > 10, l.id);
      assert.ok(l.verdict.steps.some((s) => s.run !== undefined), `${l.id} has no command:\n${text}`);
      assert.ok(text.includes(`Guide: docs/runbooks/new-computer.md, part ${String(l.area.part)} (${l.area.name})`), text);
    }
  });

  it('where to run it, before the command, when that is not this terminal', () => {
    let windows = 0;
    for (const l of bad) {
      l.verdict.steps.forEach((s) => {
        if (s.run === undefined || !command(s.run, me).startsWith('wsl ')) return;
        windows++;
        assert.match(s.say ?? '', /in PowerShell in Windows, not here/i, l.id);
        if (s.run === 'restartWsl') assert.match(s.say ?? '', /restarts WSL/, l.id);
      });
      // Every other command says that it is for this terminal, or follows one that does.
      const first = l.verdict.steps.find((s) => s.run !== undefined);
      assert.match(first?.say ?? '', /this terminal|PowerShell in Windows|new terminal/i, `${l.id}: ${first?.say ?? ''}`);
    }
    assert.ok(windows > 3);
  });

  it('with the Node of the repository, whatever the terminal has', () => {
    let node = 0;
    for (const l of bad) {
      const runs = l.verdict.steps.flatMap((s) => (s.run === undefined ? [] : [command(s.run, me)]));
      runs.forEach((c, i) => {
        if (!/(?:^|&& |; )(?:node|npm|pnpm) /.test(c)) return;
        node++;
        assert.ok(runs.slice(0, i + 1).some((r) => r.includes('nvm use')), `${l.id} runs ${c} without nvm use`);
        // .nvmrc is in the repository, so nvm has to be there first.
        assert.ok(runs.slice(0, i + 1).some((r) => r.startsWith('cd ~/code/agency')), `${l.id} runs ${c} somewhere else`);
      });
    }
    assert.ok(node > 10);
  });

  it('nothing of the computer where it was written', () => {
    for (const l of bad) {
      // A new clone may go to ~/own/agency: the one of this computer is on the wrong disk then.
      const text = printed(l).replace(NEW.clone, '');
      assert.doesNotMatch(text, /~\/own\/agency|\b1000\b|\/home\//, l.id);
      assert.doesNotMatch(text, /[{}](?:repo|node|pnpm|distro|package)/, l.id);
    }
    assert.ok(printed(line('guard-copy', CASES['guard-copy']?.fail[0]?.[1])).includes('\ncd ~/code/agency && git status'));
  });

  it('here-documents start and end at the left edge', () => {
    const text = printed(line('lock-start', (f) => void (f.lockEntry = got('missing'))));
    assert.ok(text.includes(`\n${FROM_RUNBOOKS.lockEntry}\n`), text);
  });
});

describe('private folders', () => {
  const open: Alter = (f) => void (f.open = got([
    { path: '~/secret-one', folder: true, missing: 'both' },
    { path: '~/secret-two', folder: false, missing: 'sandbox' },
    { path: '~/secret-three', folder: true, missing: 'rules' },
    { path: '/data/secret-four', folder: true, missing: 'both' },
    { path: '~/odd[1]\u001b[2J', folder: true, missing: 'both' },
  ]));

  it('are a number', () => {
    const l = line('hidden', open);
    assert.match(l.verdict.text, /5 places.*3 in neither list, 1 only in the Read rules, 1 only in the sandbox's list/);
    assert.doesNotMatch(render(lines(open), me), /secret|odd/);
  });

  it('have names and the exact text with --names', () => {
    const who = { ...me, names: true };
    const text = printed(line('hidden', open, who), who);
    assert.match(text, /nano \.claude\/settings\.local\.json/);
    const json = JSON.parse(text.slice(text.indexOf('\n{\n'), text.lastIndexOf('\n}\n') + 3)) as { sandbox: { filesystem: { denyRead: string[] } }; permissions: { deny: string[] } };
    assert.deepEqual(json.sandbox.filesystem.denyRead, ['~/secret-one/**', '~/secret-two', '/data/secret-four/**']);
    assert.deepEqual(json.permissions.deny, ['Read(~/secret-one/**)', 'Read(~/secret-three/**)', 'Read(//data/secret-four/**)']);
    // A rule would read [1] as a pattern, so this one needs another name.
    assert.match(text, /rename[^\n]*~\/odd\[1\]\?\[2J/i);
    assert.ok(!text.includes('\u001b'));
  });

  it('that no rule can hide have another fix, and no empty lists', () => {
    const who = { ...me, names: true };
    const text = printed(line('hidden', (f) => void (f.open = got([
      { path: '~/cli\uFFFDnt', folder: false, missing: 'both' }, { path: '~/everybody', folder: true, missing: 'both', above: true },
    ])), who), who);
    assert.match(text, /2 places/);
    assert.match(text, /rename[^\n]*~\/cli\uFFFDnt/i);
    assert.match(text, /delete this link[^\n]*~\/everybody/i);
    assert.doesNotMatch(text, /denyRead|nano/);
  });
});

describe('the result', () => {
  const only = (mark: Mark): Line[] => lines().map((l, i) => (i === 3 ? { ...l, verdict: { mark, text: 'invented text', steps: [] } } : l));

  it('exit code 0 only without MISSING, WRONG and NOT CHECKED', () => {
    assert.equal(exitCode(lines()), 0);
    assert.equal(exitCode(only('BY HAND')), 0);
    for (const m of ['MISSING', 'WRONG', 'NOT CHECKED'] as const) assert.equal(exitCode(only(m)), 1, m);
  });

  it('counts every mark, BY HAND too, and never calls it ok', () => {
    const n = IDS.length;
    assert.ok(render(lines(), me).includes(`Result: ${String(n - 1)} ok, 0 MISSING, 0 WRONG, 1 BY HAND, 0 NOT CHECKED`));
    assert.ok(render(only('WRONG'), me).includes(`Result: ${String(n - 2)} ok, 0 MISSING, 1 WRONG, 1 BY HAND, 0 NOT CHECKED`));
  });

  it('says what to do first', () => {
    const last = (l: Line[]): string => render(l, me).trimEnd().split('\n').at(-1) ?? '';
    assert.match(last(lines((f) => {
      f.protection = blocked('github');
      f.hasEmail = got(false);
      f.kernel = blocked('file');
    })), /^Do this first: Your e-mail for commits \(part 11, Git identity\)/);
    assert.match(last(lines((f) => void (f.protection = blocked('github')))), /^Do this first: Changes to main/);
    assert.match(last(lines()), /^Nothing to fix\. .*BY HAND.*sudo asks for a password/);
  });
});

describe('text from outside', () => {
  it('has no control characters, line breaks or direction marks', () => {
    assert.equal(clean('a\u001b[31mb\nc\rd\u202ee\u0000f\u200bg\u2028h\u009bi'), 'a?[31mb?c?d?e?f?g?h?i');
    assert.equal(clean('català, 100 % ok'), 'català, 100 % ok');
    assert.equal(clean('x'.repeat(1000)).length, 403);
  });

  it('cannot add a line: a ruleset with a hostile name', () => {
    const hostile = (f: Facts): void => {
      const r = value(f, 'rulesets')[0];
      assert.ok(r);
      r.name = 'x\n  ok           Everything: fine\u001b[2J';
    };
    const text = render(lines(hostile), me);
    assert.equal(text.split('\n').length, render(lines(), me).split('\n').length);
    assert.ok(!text.includes('\u001b') && text.includes('Everything'));
  });
});

/** With sudo or credentials, or downloading and running something. */
const SENSITIVE = /\bsudo\b|\bgh (?:auth|config)\b|credential|private-key|\b(?:curl|wget)\b|\b(?:apt|npm|npx|pnpm|corepack|snap|brew) (?:install|add|exec|dlx)|\bnvm (?:install|exec|uninstall)|\bgit clone\b|wsl --install|\|\s*(?:ba|da|z)?sh\b/;

describe('the commands', () => {
  const flat = (text: string): string => text.split('\n').map((l) => l.trim()).join('\n');
  const runbooks = flat(`${read('docs/runbooks/machine-setup.md')}\n${read('docs/runbooks/github-app.md')}`);
  const there: Me = { ...me, repo: '~/own/agency' };

  it('come word for word from the runbooks, where they say so', () => {
    for (const name of Object.keys(FROM_RUNBOOKS) as CommandName[]) assert.ok(runbooks.includes(flat(command(name, there))), `not in the runbooks: ${command(name, there)}`);
    assert.ok(!runbooks.includes(flat(command('tool', there, 'jq'))));
  });

  it('are in NEW when they need sudo or credentials, or download and run something', () => {
    assert.deepEqual(Object.entries(PLAIN).filter(([, c]) => SENSITIVE.test(c)), []);
    for (const [name, c] of Object.entries(NEW)) assert.match(c, SENSITIVE, name);
    for (const name of Object.keys(NEW) as CommandName[]) assert.ok(!runbooks.includes(flat(command(name, there, 'x'))), `${name} is in the runbooks`);
  });

  it('are not hidden in a sentence', () => {
    for (const l of bad) for (const s of l.verdict.steps) assert.doesNotMatch(`${l.verdict.text} ${s.say ?? ''}`, /\bsudo [a-z-]|gh auth|curl -/, l.id);
  });

  it('of doctor.sh are the same ones', () => {
    const all = Object.values({ ...FROM_RUNBOOKS, ...NEW, ...PLAIN }).join('\n').split('\n');
    const text = read('scripts/doctor.sh');
    const shell = [...text.matchAll(/\brun ['"](.*)['"](?: ;;)?$/gm)].map((m) => (m[1] ?? '').replace('$want', '{node}').replace('$distro', '{distro}').replace('$2', '{package}'));
    assert.equal(shell.length, text.match(/\brun (?=['"$])/g)?.length);
    assert.ok(shell.length > 10);
    for (const c of shell) assert.ok(all.some((a) => a === c || a === `cd {repo} && ${c}`), `doctor.sh has a command of its own: ${c}`);
  });
});
