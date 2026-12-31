// The only file of the machine doctor that starts a program, and the whole list of what it can start.
// None of these changes anything. tests/ops/doctor-machine.test.ts compares the list, and checks that no
// other file can start a program, write or open a connection.
import { spawnSync } from 'node:child_process';
import type { ToolName } from './types.ts';

export const REPO_NAME = 'Lolo-MindRise/agency';

interface Program {
  /** `node` is the Node that runs the doctor. */
  tool: ToolName | 'node';
  args: readonly string[];
  /** What {} in the arguments may be. */
  param?: RegExp;
  seconds: number;
}

/**
 * core.fsmonitor could start a file watcher, and protocol.allow=never keeps git from connecting even in a
 * clone that fetches objects when it needs them.
 */
const GIT = ['--no-pager', '--no-replace-objects', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'protocol.allow=never'];
const git = (...args: string[]): Program => ({ tool: 'git', args: [...GIT, ...args], seconds: 10 });
const GET = ['api', '--hostname', 'github.com', '--method', 'GET'];
const get = (path: string): Program => ({ tool: 'gh', args: [...GET, `repos/${REPO_NAME}/${path}`], seconds: 20 });
const version = (tool: ToolName, ...args: string[]): Program => ({ tool, args, seconds: 10 });
const COMMIT = /^[0-9a-f]{40}$/;
const UNIT = '--property=LoadState,FragmentPath,DropInPaths,NeedDaemonReload,Group,ActiveState,UnitFileState';

export const PROGRAMS = {
  gitVersion: git('--version'),
  ghVersion: version('gh', '--version'),
  systemctlVersion: version('systemctl', '--version'),
  bwrapVersion: version('bwrap', '--version'),
  socatVersion: version('socat', '-V'),
  jqVersion: version('jq', '--version'),
  opensslVersion: version('openssl', 'version'),
  // -q, first: without it curl reads ~/.curlrc, which can hold a password or name a file to write.
  curlVersion: version('curl', '-q', '--version'),

  // The ids that git gives to the committed files. `git status` would compare them too, but it writes the index.
  committed: git('ls-tree', '-r', '-z', '--full-tree', 'HEAD', '--', '.claude/settings.json', '.claude/hooks', '.claude/agency'),
  localMain: git('rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main^{commit}'),
  onMain: { ...git('ls-tree', '-z', '--full-tree', '{}', '--', 'ops/github-app/mint.sh', 'ops/github-app/agency-gh.service', 'ops/github-app/agency-gh.timer'), param: COMMIT },
  pushAddresses: git('remote', 'get-url', '--push', '--all', 'origin'),
  helpers: git('config', '-z', '--get-regexp', '^credential\\.(.*\\.)?helper$'),
  loginSettings: git('config', '-z', '--name-only', '--get-regexp', '^(core\\.askpass|http\\.(.*\\.)?extraheader)$'),
  name: git('config', '-z', '--get', 'user.name'),
  email: git('config', '-z', '--get', 'user.email'),

  mainOnGitHub: get('git/ref/heads/main'),
  protection: get('branches/main/protection'),
  rulesets: get('rulesets?per_page=100'),
  ruleset: { ...get('rulesets/{}'), param: /^[1-9]\d{0,14}$/ },

  systemState: { tool: 'systemctl', args: ['is-system-running'], seconds: 10 },
  service: { tool: 'systemctl', args: ['show', '--no-pager', UNIT, 'agency-gh.service'], seconds: 10 },
  timer: { tool: 'systemctl', args: ['show', '--no-pager', UNIT, 'agency-gh.timer'], seconds: 10 },
  lockUnit: { tool: 'systemctl', args: ['--user', 'is-enabled', 'systemd-tmpfiles-setup.service'], seconds: 10 },

  // `true` in a sandbox where everything is read-only, without the network.
  sandbox: {
    tool: 'bwrap', seconds: 10,
    args: ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-user', '--unshare-pid', '--unshare-net', '--die-with-parent', '/usr/bin/true'],
  },
  // Reads the guard's state. `status` is the only word of cli.ts that the doctor uses.
  guardStatus: { tool: 'node', args: ['core/hooks/guard/cli.ts', 'status'], seconds: 20 },
} as const satisfies Record<string, Program>;

export type ProgramName = keyof typeof PROGRAMS;

export interface Answer {
  /** null: it did not start, or it did not end in time. */
  code: number | null;
  out: string;
  err: string;
}

/** Starts one program of the list, at the path where collect.ts found it. */
export type Start = (name: ProgramName, path: string, param?: string) => Answer;

export interface Surroundings {
  home: string;
  repo: string;
  uid: number;
  /** The variables of this terminal. Only the ones below go on to a program. */
  env: Readonly<Record<string, string | undefined>>;
}

/** Nothing is there, and only root could create it: a program that wants to keep something there cannot. */
const NOWHERE = '/nonexistent/agency-doctor';

/** The variables that a program gets. The rest of the terminal's stays out, tokens too. */
export function variablesFor(name: ProgramName, s: Surroundings): Record<string, string> {
  const base = { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL: 'C' };
  const pass = (key: string): Record<string, string> => {
    const v = s.env[key];
    return v?.startsWith('/') === true ? { [key]: v } : {};
  };
  switch (PROGRAMS[name].tool) {
    case 'git':
      return {
        ...base, HOME: s.home, ...pass('XDG_CONFIG_HOME'),
        // It does not look for a repository above this folder.
        GIT_CEILING_DIRECTORIES: s.repo.slice(0, s.repo.lastIndexOf('/')) || '/',
        GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0',
        // Settings called trace2.* write files; these variables win over them.
        GIT_TRACE2: '0', GIT_TRACE2_EVENT: '0', GIT_TRACE2_PERF: '0',
      };
    case 'gh':
      return {
        ...base, HOME: s.home, ...pass('XDG_CONFIG_HOME'), ...(name === 'ghVersion' ? { GH_CONFIG_DIR: NOWHERE } : {}),
        // It keeps the date of its last look for updates in the state folder.
        XDG_STATE_HOME: NOWHERE, XDG_CACHE_HOME: NOWHERE, XDG_DATA_HOME: NOWHERE,
        GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1', GH_PROMPT_DISABLED: '1', GH_TELEMETRY: 'false', DO_NOT_TRACK: '1',
        // Its login can be in the system's keyring.
        XDG_RUNTIME_DIR: `/run/user/${String(s.uid)}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${String(s.uid)}/bus`,
      };
    case 'systemctl':
      return { ...base, HOME: s.home, XDG_RUNTIME_DIR: `/run/user/${String(s.uid)}`, SYSTEMD_COLORS: '0', SYSTEMD_PAGER: '' };
    case 'node':
      return { ...base, HOME: s.home, ...pass('XDG_STATE_HOME') };
    default:
      return base;
  }
}

/** `most` is only for the tests, which do not wait for the real time limits. */
export function starter(s: Surroundings, most = 60): Start {
  return (name, path, param) => {
    const program: Program = PROGRAMS[name];
    if (!path.startsWith('/') || (program.param === undefined) !== (param === undefined) || program.param?.test(param ?? '') === false) {
      return { code: null, out: '', err: '' };
    }
    const r = spawnSync(path, program.args.map((a) => a.replace('{}', param ?? '')), {
      cwd: program.tool === 'git' || program.tool === 'node' ? s.repo : '/',
      env: variablesFor(name, s),
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      shell: false,
      timeout: Math.min(program.seconds, most) * 1000,
      killSignal: 'SIGKILL',
      maxBuffer: 16 * 1024 * 1024,
    });
    // A program that did not start, or that was stopped, has no code.
    return { code: r.error === undefined ? r.status : null, out: r.stdout ?? '', err: r.stderr ?? '' };
  };
}
