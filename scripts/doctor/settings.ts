// What the machine doctor takes out of Claude Code's settings files. They can hold a secret, so only
// what is asked for leaves this file: yes or no, how many, names from a list, and the path rules. A
// file that cannot be understood gives no reason: the message of JSON.parse quotes the text it fails on.
import { resolve } from 'node:path';
import { blocked, got, SANDBOX_SWITCHES, type Blocker, type Got, type OpenEntry, type SandboxSwitch, type SettingsFacts } from './types.ts';

type Json = Record<string, unknown>;
export type SettingsBlocker = Extract<Blocker, 'user-settings' | 'local-settings' | 'project-settings'>;

const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** null: there is no file. */
export function parseSettings(text: string | null, first: SettingsBlocker): Got<Json | null> {
  if (text === null) return got(null);
  try {
    const v = JSON.parse(text) as unknown;
    return isRecord(v) ? got(v) : blocked(first);
  } catch {
    return blocked(first);
  }
}

/** Another form than the one Claude Code documents: what it means is not known, so the file is refused. */
class OtherForm extends Error {}

function part(o: Json, key: string): Json {
  const v = o[key];
  if (v === undefined) return {};
  if (!isRecord(v)) throw new OtherForm();
  return v;
}

function texts(o: Json, key: string): string[] {
  const v = o[key];
  if (v === undefined) return [];
  if (!isTexts(v)) throw new OtherForm();
  return v;
}

function yesNo(o: Json, key: string): boolean | null {
  const v = o[key];
  if (v === undefined) return null;
  if (typeof v !== 'boolean') throw new OtherForm();
  return v;
}

function read<T>(json: Got<Json | null>, first: SettingsBlocker, take: (json: Json) => T): Got<T> {
  if (!json.got) return json;
  try {
    return got(take(json.value ?? {}));
  } catch {
    return blocked(first);
  }
}

// --- names of variables ---

const MODEL = /^(?:(?:ANTHROPIC|CLAUDE|CLAUDE_CODE)_(?:[A-Z0-9_]*_)?(?:MODEL|EFFORT|THINKING)(?:_[A-Z0-9_]*)?|MAX_THINKING_TOKENS|ANTHROPIC_BASE_URL|CLAUDE_CODE_USE_[A-Z0-9_]+)$/;
const LOGIN = /^(?:(?:GH|GITHUB)(?:_ENTERPRISE)?_TOKEN|(?:GIT|SSH)_ASKPASS|GIT_CONFIG(?:_[A-Z0-9_]+)?)$/;

/** The variables that change the model, the effort or who answers. */
export const modelNames = (names: readonly string[]): string[] => names.filter((n) => MODEL.test(n));
/** The variables that hold a login for GitHub, ask for one, or give git other settings. */
export const loginNames = (names: readonly string[]): string[] => names.filter((n) => LOGIN.test(n));

// --- one settings file ---

/** The parts of "sandbox" that the doctor knows. Any other one is counted, because it could open something. */
export const SANDBOX_PARTS: readonly string[] = [...SANDBOX_SWITCHES, 'autoAllowBashIfSandboxed', 'excludedCommands', 'network', 'filesystem'];
export const FILE_PARTS: readonly string[] = ['allowWrite', 'denyWrite', 'allowRead', 'denyRead'];
export const NETWORK_PARTS: readonly string[] = ['strictAllowlist', 'allowedDomains', 'deniedDomains'];
const others = (o: Json, known: readonly string[]): [string, unknown][] => Object.entries(o).filter(([k]) => !known.includes(k));

export const HOSTS: readonly string[] = ['registry.npmjs.org', 'github.com', 'api.github.com'];

/** The two rules that let agents write inside pnpm's lock folders, for this user number. */
export function lockRules(uid: number): string[] {
  return ['store-operation', 'dir'].map((k) => `/run/user/${String(uid)}/pnpm-${k}-locks-${String(uid)}/**`);
}

export function settingsFacts(json: Got<Json | null>, uid: number, first: SettingsBlocker): Got<SettingsFacts> {
  return read(json, first, (s) => {
    const sandbox = part(s, 'sandbox');
    const network = part(sandbox, 'network');
    const hosts = texts(network, 'allowedDomains');
    const files = part(sandbox, 'filesystem');
    const writes = texts(files, 'allowWrite');
    const locks = lockRules(uid);
    const hooks = part(s, 'hooks');
    const hook = (event: string): boolean => {
      const list = hooks[event];
      if (list !== undefined && !Array.isArray(list)) throw new OtherForm();
      return list !== undefined && list.length > 0;
    };
    const names = Object.keys(part(s, 'env'));
    return {
      exists: json.got && json.value !== null,
      strictAllowlist: network.strictAllowlist === undefined ? null : network.strictAllowlist === true,
      missingHosts: HOSTS.filter((h) => !hosts.includes(h)),
      otherHosts: hosts.filter((h) => !HOSTS.includes(h)).length,
      otherNetwork: others(network, NETWORK_PARTS).filter(([, v]) => v !== false && !(Array.isArray(v) && v.length === 0)).length,
      sandbox: Object.fromEntries(SANDBOX_SWITCHES.map((k) => [k, yesNo(sandbox, k)])) as Record<SandboxSwitch, boolean | null>,
      excludedCommands: texts(sandbox, 'excludedCommands').length,
      unknownSandbox: others(sandbox, SANDBOX_PARTS).length + others(files, FILE_PARTS).length,
      disableAllHooks: yesNo(s, 'disableAllHooks'),
      missingLockRules: locks.filter((l) => !writes.includes(l)),
      foreignLockRules: writes.filter((w) => /^\/run\/user\/\d+\/pnpm-(?:store-operation|dir)-locks-\d+(?:\/|$)/.test(w) && !locks.includes(w)).length,
      permissionRequest: hook('PermissionRequest'),
      preToolUse: hook('PreToolUse'),
      modelVariables: modelNames(names),
      loginVariables: loginNames(names),
    };
  });
}

// --- private folders ---

/** One path of a rule. */
interface Place {
  path: string;
  /** With a pattern in it, `path` is only the part before the pattern, and the rule hides nothing for sure. */
  exact: boolean;
  /** It ends in /**: it stands for what is below the path, so not for a file with that name. */
  below: boolean;
}

export interface ReadingRules {
  /** What the sandbox hides, and what it shows again. */
  denyRead: Place[];
  allowRead: Place[];
  /** The Read(...) rules under permissions.deny. */
  deny: Place[];
}

/** What Node puts where a name is not valid text. The real name cannot be told from it, and no rule can hold it. */
export const UNREADABLE = '\uFFFD';

function place(text: string, home: string, base: string): Place {
  const below = text.endsWith('/**');
  const plain = below ? text.slice(0, -3) || '/' : text;
  const parts = plain.split('/');
  const pattern = parts.findIndex((p) => /[*?[\]{}!\\]/.test(p));
  const fixed = (pattern < 0 ? parts : parts.slice(0, pattern)).join('/') || (plain.startsWith('/') ? '/' : '.');
  const path = fixed === '~' ? home : fixed.startsWith('~/') ? resolve(home, fixed.slice(2)) : resolve(base, fixed);
  return { path, exact: pattern < 0 && !parts.includes('..') && !parts.includes('.') && !path.includes(UNREADABLE), below };
}

/** The rules of one settings file. `base` is the folder that its relative paths start from. */
export function readingRules(json: Got<Json | null>, home: string, base: string, first: SettingsBlocker): Got<ReadingRules> {
  return read(json, first, (s) => {
    const files = part(part(s, 'sandbox'), 'filesystem');
    // In a Read rule only ~/ and // start a path that does not depend on where Claude Code runs.
    const rules = texts(part(s, 'permissions'), 'deny').map((r) => /^Read\((~\/.+|\/\/.+)\)$/.exec(r)?.[1]).filter((r) => r !== undefined);
    return {
      denyRead: texts(files, 'denyRead').map((t) => place(t, home, base)),
      allowRead: texts(files, 'allowRead').map((t) => place(t, home, base)),
      deny: rules.map((t) => place(t.startsWith('//') ? t.slice(1) : t, home, base)),
    };
  });
}

/** Folders in which many programs keep their files: never fine as a whole, so the doctor looks inside. */
const HOLDERS: ReadonlySet<string> = new Set([
  '.cache', '.cache/claude-cli-nodejs', '.cache/node', '.config', '.config/git', '.local', '.local/share', '.local/state', '.claude', '.claude/projects',
]);
/** Where Claude Code keeps a folder per project. The one of this repository is fine. */
const PER_PROJECT = ['.claude/projects', '.cache/claude-cli-nodejs'];

/**
 * Known to be harmless: only names of common programs, never one of Manuel's own. Paths from the home folder.
 * Not here, because they keep text of whatever was opened or searched: .viminfo, .lesshst and nano's.
 */
export const HARMLESS: readonly string[] = [
  // The shell and Ubuntu. login-variables looks for tokens that these files set.
  '.bash_logout', '.bash_profile', '.bashrc', '.profile', '.hushlogin', '.inputrc', '.landscape', '.motd_shown', '.sudo_as_admin_successful',
  // Programs. .gitconfig: git needs it in every command, and the area "Your login stays out" looks for logins in it.
  '.gitconfig', '.npm', '.nvm', '.selected_editor', '.vim', '.vimrc', '.wget-hsts',
  '.cache/claude', '.cache/fontconfig', '.cache/mesa_shader_cache', '.cache/motd.legal-displayed', '.cache/node-gyp', '.cache/node/corepack', '.cache/pnpm-agency',
  '.config/git/config', '.config/git/ignore', '.config/git/attributes', '.config/htop', '.config/nano', '.config/nextjs-nodejs', '.config/systemd',
  '.config/ubuntu-insights', '.config/user-tmpfiles.d', '.config/vim',
  '.local/bin', '.local/share/applications', '.local/share/claude', '.local/share/man', '.local/share/pnpm', '.local/share/pnpm-agency',
  '.local/share/vitest', '.local/state/agency-guard', '.local/state/agency-metrics', '.local/state/claude', '.local/state/pnpm',
  // Claude Code: what every session loads anyway, what its shell needs, and its own notes about itself.
  // Not here, because they can hold text of other projects or a secret: settings.json, projects,
  // history.jsonl, plans, tasks, backups, file-history, paste-cache, downloads and debug.
  '.claude/.cc-writes', '.claude/.last-cleanup', '.claude/.last-update-result.json', '.claude/CLAUDE.md', '.claude/agents', '.claude/cache', '.claude/commands',
  '.claude/keybindings.json', '.claude/output-styles', '.claude/plugins', '.claude/policy-limits.json', '.claude/policy-limits.json.signature.json',
  '.claude/policy-limits.json.stamp.json', '.claude/rules', '.claude/session-env', '.claude/sessions', '.claude/shell-snapshots', '.claude/skills',
  '.claude/stats-cache.json', '.claude/statsig', '.claude/telemetry', '.claude/workflows',
];

export interface Home {
  path: string;
  repo: string;
  /** The name of Claude Code's own folder about this repository, in the folders of PER_PROJECT. */
  transcripts: string;
}

export const homeOf = (path: string, repo: string): Home => ({ path, repo, transcripts: repo.replace(/[^A-Za-z0-9]/g, '-') });

/** How the home folder is looked at. */
export interface Reading {
  names(path: string): Got<string[]>;
  kind(path: string): 'file' | 'folder' | 'link' | 'other' | null;
  /** Where a link ends; null when nothing is there. */
  real(path: string): Got<string | null>;
}

export const isUnder = (path: string, folder: string): boolean => path === folder || path.startsWith(folder === '/' ? '/' : `${folder}/`);

const hides = (p: Place, path: string, folder: boolean): boolean => p.exact && (path === p.path ? folder || !p.below : isUnder(path, p.path));

/** Everything in the home folder that agents can open and that is not known to be harmless (criterion 18). */
export function openEntries(home: Home, files: readonly ReadingRules[], look: Reading): OpenEntry[] {
  const denyRead = files.flatMap((f) => f.denyRead);
  const allowRead = files.flatMap((f) => f.allowRead);
  const deny = files.flatMap((f) => f.deny);
  const open: OpenEntry[] = [];
  const relative = (path: string): string => path.slice(home.path.length + 1);

  /** Which list does not hide it; null when both do. */
  const missing = (path: string, folder: boolean): OpenEntry['missing'] | null => {
    const again = allowRead.some((p) => isUnder(p.path, path) || isUnder(path, p.path));
    const sandbox = !again && denyRead.some((p) => hides(p, path, folder));
    const rules = deny.some((p) => hides(p, path, folder));
    return sandbox && rules ? null : sandbox ? 'rules' : rules ? 'sandbox' : 'both';
  };
  const report = (path: string, folder: boolean): void => {
    const m = missing(path, folder);
    if (m !== null) open.push({ path: isUnder(path, home.path) ? `~/${relative(path)}` : path, folder, missing: m });
  };

  const visit = (path: string): void => {
    if (path === home.repo) return;
    const kind = look.kind(path);
    // It was listed, so it is there, also when nothing is found with its name.
    if (kind === null || path.slice(home.path.length).includes(UNREADABLE)) {
      report(path, kind === 'folder');
      return;
    }
    if (kind === 'link') {
      const end = look.real(path);
      // A link to nothing shows nothing, and one into the home folder shows what is judged at its own place.
      if (end.got && (end.value === null || isUnder(end.value, home.path))) return;
      // A rule for what holds the home folder would hide the repository too.
      if (end.got && end.value !== null && isUnder(home.path, end.value)) open.push({ path: `~/${relative(path)}`, folder: true, missing: 'both', above: true });
      else if (end.got && end.value !== null) report(end.value, look.kind(end.value) === 'folder');
      else report(path, false);
      return;
    }
    const folder = kind === 'folder';
    if (missing(path, folder) === null) return;
    const name = relative(path);
    const partly = [...denyRead, ...allowRead, ...deny].some((p) => isUnder(p.path, path) && !hides(p, path, folder));
    if (folder && (HOLDERS.has(name) || isUnder(home.repo, path) || partly)) {
      const inside = look.names(path);
      if (inside.got) inside.value.forEach((n) => visit(`${path}/${n}`));
      else report(path, true);
      return;
    }
    if (HARMLESS.includes(name)) return;
    const own = PER_PROJECT.map((p) => `${p}/${home.transcripts}`);
    if (own.some((o) => name === o || name.startsWith(`${o}--claude-worktrees-`))) return;
    report(path, folder);
  };

  const top = look.names(home.path);
  if (!top.got) throw new Error('the home folder cannot be listed');
  top.value.forEach((n) => visit(`${home.path}/${n}`));
  return open;
}
