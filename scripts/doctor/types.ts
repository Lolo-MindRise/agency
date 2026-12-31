// What the two halves of the machine doctor hand to each other: collect.ts finds the facts,
// judge.ts says what they mean. A fact never holds a value from a place that can hold a secret:
// only whether something is there, how many, or a name from a list of this repository.
import type { CommandName } from './commands.ts';
import type { Protection, Ruleset } from './protection.ts';

export type Mark = 'ok' | 'MISSING' | 'WRONG' | 'BY HAND' | 'NOT CHECKED';
export const MARKS: readonly Mark[] = ['ok', 'MISSING', 'WRONG', 'BY HAND', 'NOT CHECKED'];

/** One step of a fix. `say` comes first, then the command, then the text to put in the file it opens. */
export interface Step {
  say?: string;
  run?: CommandName;
  /** What `{package}` stands for in the command. */
  package?: string;
  /** What `{place}` stands for: a shell word. */
  place?: string;
  put?: string;
}

export interface Verdict {
  mark: Mark;
  text: string;
  steps: Step[];
}

/** What has to work before a fact can be collected. judge.ts says how to fix each one. */
export type Blocker =
  | 'git' | 'gh' | 'systemctl' | 'bwrap' | 'socat' // the program is missing, or it is one that the doctor does not start
  | 'version' | 'git-answer' | 'systemctl-answer' | 'user-systemctl' | 'guard-answer' | 'bwrap-answer' // no answer, or one that it does not understand
  | 'versions-file' // .nvmrc or package.json
  | 'gh-login' | 'gh-settings' | 'gh-rights' | 'github' | 'fetch'
  | 'user-settings' | 'local-settings' | 'project-settings'
  | 'file';

export type Got<T> = { got: true; value: T } | { got: false; first: Blocker };

export const got = <T>(value: T): Got<T> => ({ got: true, value });
export const blocked = (first: Blocker): { got: false; first: Blocker } => ({ got: false, first });

/** Uses the value of a fact, or passes on what blocks it. */
export function then<T, U>(fact: Got<T>, next: (value: T) => Got<U>): Got<U> {
  return fact.got ? next(fact.value) : fact;
}

export type ToolName = 'git' | 'gh' | 'systemctl' | 'bwrap' | 'socat' | 'jq' | 'openssl' | 'curl' | 'claude';

export type Tool =
  | { state: 'missing' }
  /** It comes from Windows: its path, or what it links to, is under /mnt/. */
  | { state: 'windows' }
  /**
   * Others can change it, or it is in this repository, so the doctor does not start it. `place` is what
   * they can change, or its folder in the repository, as a shell word. In the home folder it can be private.
   */
  | { state: 'unsafe'; place: string; why: 'others' | 'repository' }
  | { state: 'there'; version: string };

/** What lstat says; null when there is nothing. */
export type Stat = { kind: 'file' | 'folder' | 'link' | 'other'; uid: number; gid: number; mode: number; changed: number } | null;

/** A file that root installed, compared by the id that git gives its content. */
export interface Installed {
  stat: Stat;
  id: string | null;
}

export interface Unit {
  loaded: boolean;
  /** The file that systemd uses is the one in /etc/systemd/system. */
  ownFile: boolean;
  /** Drop-ins other than the Group= of github-app.md, part 10. */
  otherDropIns: number;
  /** A file changed since systemd read it. */
  stale: boolean;
  group: string;
  active: string;
  enabled: string;
}

/** The switches under "sandbox" that decide whether agents' commands run in it. */
export const SANDBOX_SWITCHES = ['enabled', 'failIfUnavailable', 'allowUnsandboxedCommands', 'enableWeakerNestedSandbox'] as const;
export type SandboxSwitch = (typeof SANDBOX_SWITCHES)[number];

/** One settings file of Claude Code: the user's, the project's or the local one. */
export interface SettingsFacts {
  /** False when there is no such file. */
  exists: boolean;
  /** null, here and below: this file does not say. */
  strictAllowlist: boolean | null;
  /** The hosts of this repository that are not in the list, and how many others are. */
  missingHosts: string[];
  otherHosts: number;
  /** Settings of the network, besides the hosts, that are not off: sockets, proxies, and any new one. */
  otherNetwork: number;
  sandbox: Record<SandboxSwitch, boolean | null>;
  /** Commands that run outside the sandbox. */
  excludedCommands: number;
  /** Settings of the sandbox that nobody has looked at. */
  unknownSandbox: number;
  disableAllHooks: boolean | null;
  missingLockRules: string[];
  /** Rules for the lock folders of another user number. */
  foreignLockRules: number;
  permissionRequest: boolean;
  preToolUse: boolean;
  /** Names only, and only the ones that settings.ts looks for. */
  modelVariables: string[];
  loginVariables: string[];
}

export interface OpenEntry {
  /** Shown only with --names. */
  path: string;
  folder: boolean;
  /** Which of the two lists does not hide it. */
  missing: 'both' | 'sandbox' | 'rules';
  /** A link to a folder that holds the home folder. No rule can hide that; the link has to go. */
  above?: true;
}

export interface Facts {
  /** The kernel's name; empty when this is not Linux. */
  kernel: Got<string>;
  /** What `systemctl is-system-running` answers; empty when systemd is not there. */
  systemd: Got<string>;
  /** Whether the repository is under /mnt/. */
  windowsDisk: Got<boolean>;
  tools: Record<ToolName, Got<Tool>>;
  /** The version that runs the doctor, and whether it is where the session hook looks. */
  node: Got<{ version: string; inPlace: boolean }>;
  /** null: not there. */
  pnpm: Got<{ version: string | null; want: string }>;
  sandbox: Got<{ starts: boolean; appArmor: boolean }>;
  userSettings: Got<SettingsFacts>;
  localSettings: Got<SettingsFacts>;
  projectSettings: Got<SettingsFacts>;
  /** Names in the environment of this terminal. */
  modelVariables: string[];
  loginVariables: string[];
  guardFiles: Got<{ changed: number; missing: number; extra: number }>;
  settingsFile: Got<{ changed: number; missing: number; extra: number }>;
  guard: Got<{ tripped: boolean; locks: number; warnings: number; tokenPath: boolean }>;
  keyFolder: Got<{ stat: Stat; canEnter: boolean }>;
  installed: Got<{ folder: Stat; minter: Installed; service: Installed; timer: Installed }>;
  /** The ids of the same three files on main, as GitHub has it. */
  main: Got<{ minter: string; service: string; timer: string }>;
  service: Got<Unit>;
  timer: Got<Unit>;
  group: Got<string>;
  tokenFolder: Got<{ minterUser: number | null; folder: Stat; token: Stat; settings: Stat }>;
  oldToken: Got<boolean>;
  pushAddresses: Got<{ right: number; other: number }>;
  /** What gives git a login for github.com: gh, another helper, or a setting that carries or asks for one. */
  helpers: Got<{ gh: number; other: number; settings: number }>;
  lockFolders: Got<{ store: Stat; dirs: Stat }>;
  lockEntry: Got<'missing' | 'other' | 'right'>;
  lockUnit: Got<string>;
  store: Got<{ stat: Stat; filled: boolean }>;
  packages: Got<'missing' | 'other' | 'right'>;
  open: Got<OpenEntry[]>;
  hasName: Got<boolean>;
  hasEmail: Got<boolean>;
  /** null: GitHub says that main is not protected. */
  protection: Got<Protection | null>;
  rulesets: Got<Ruleset[]>;
}

/** This computer and this user, for the judge and for the commands. */
export interface Me {
  uid: number;
  gid: number;
  /** The repository's folder, as a shell word: `~/own/agency`. */
  repo: string;
  /** The versions of .nvmrc and package.json; empty when they cannot be read. */
  node: string;
  pnpm: string;
  /** The name of the WSL distribution; empty outside WSL. */
  distro: string;
  now: number;
  names: boolean;
}
