// Finds the facts about this computer. It judges nothing: what cannot be looked at comes out as what has
// to be fixed first. No value from a place that can hold a secret (settings, git's settings, the
// environment) goes into a fact, and a key, a token or a login is only ever given to `look.stat`.
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join } from 'node:path';
import { shellWord } from './commands.ts';
import { atLeast } from './judge.ts';
import type { Look } from './look.ts';
import type { Protection, Ruleset } from './protection.ts';
import { REPO_NAME, type Answer, type ProgramName, type Start, type Surroundings } from './programs.ts';
import { homeOf, isUnder, loginNames, modelNames, openEntries, parseSettings, readingRules, settingsFacts, type Reading, type SettingsBlocker } from './settings.ts';
import { blocked, got, then, type Facts, type Got, type Installed, type OpenEntry, type Stat, type Tool, type ToolName, type Unit } from './types.ts';

export interface Place extends Surroundings {
  gid: number;
  /** Goes before the paths of the system, /etc for example. Empty, but for the tests. */
  root: string;
  platform: string;
  /** The Node that runs the doctor. */
  node: { path: string; version: string };
}

export interface Collected {
  facts: Facts;
  /** The versions that .nvmrc and package.json name; empty when they do not. */
  node: string;
  pnpm: string;
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';

/** The parsed text, or undefined. The error stays here, because it quotes the text. */
function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The id that git gives to a file with this content. */
export function blobId(content: Buffer): string {
  return createHash('sha1').update(`blob ${String(content.length)}\0`).update(content).digest('hex');
}

/** The entries of `git ls-tree -z`: path and id. null when one has another form. */
export function treeOf(out: string): Map<string, string> | null {
  const files = new Map<string, string>();
  for (const line of out.split('\0')) {
    if (line === '') continue;
    const m = /^100(?:644|755) blob ([0-9a-f]{40})\t([^\0]+)$/.exec(line);
    if (m === null) return null;
    files.set(m[2] ?? '', m[1] ?? '');
  }
  return files;
}

export function collect(p: Place, look: Look, start: Start): Collected {
  const sys = (path: string): string => p.root + path;
  const home = (path: string): string => join(p.home, path);
  const repo = (path: string): string => join(p.repo, path);

  // --- programs ---

  /** The first program with this name in PATH, as the shell would find it. */
  function find(name: string): Exclude<Tool, { state: 'there' }> | { state: 'unseen' } | { state: 'there'; path: string; real: string } {
    for (const dir of (p.env.PATH ?? '').split(':')) {
      // An empty or relative part means the folder where the doctor was started, whatever is in it.
      if (!isAbsolute(dir)) continue;
      const path = join(dir, name);
      const end = look.real(path);
      // What this user cannot reach, the shell passes over too.
      if (!end.got || end.value === null) continue;
      const real = end.value;
      if (isUnder(path, '/mnt') || isUnder(real, '/mnt')) return { state: 'windows' };
      const file = look.stat(real);
      if (!file.got || file.value === null) return { state: 'unseen' };
      if (file.value.kind !== 'file' || (file.value.mode & 0o111) === 0) continue;
      const inRepo = [path, real].find((x) => isUnder(x, p.repo));
      if (inRepo !== undefined) return { state: 'unsafe', place: shellWord(dirname(inRepo), p.home), why: 'repository' };
      const folder = look.real(dir);
      if (!folder.got || folder.value === null) return { state: 'unseen' };
      for (const place of [real, folder.value, dirname(real)]) {
        const s = look.stat(place);
        if (!s.got || s.value === null) return { state: 'unseen' };
        if ((s.value.mode & 0o002) !== 0) return { state: 'unsafe', place: shellWord(place, p.home), why: 'others' };
      }
      return { state: 'there', path, real };
    }
    return { state: 'missing' };
  }
  const notThere = (found: Exclude<ReturnType<typeof find>, { state: 'there' }>): Got<Tool> => (found.state === 'unseen' ? blocked('file') : got(found));

  const paths = new Map<ToolName, string>();
  function tool(name: ToolName, version: ProgramName): Got<Tool> {
    const found = find(name);
    if (found.state !== 'there') return notThere(found);
    const a = start(version, found.path);
    // The first number with a point in it. systemd's version has none.
    const number = a.code === 0 ? /^systemd (\d+)/.exec(a.out)?.[1] ?? /\d+(?:\.\d+)+/.exec(a.out)?.[0] : undefined;
    if (number === undefined) return blocked('version');
    paths.set(name, found.path);
    return got({ state: 'there', version: number });
  }

  /** Claude Code may write when it starts, so its version comes from its files. */
  function claude(): Got<Tool> {
    const found = find('claude');
    if (found.state !== 'there') return notThere(found);
    const native = /\/claude\/versions\/(\d+(?:\.\d+)+)$/.exec(found.real)?.[1];
    if (native !== undefined) return got({ state: 'there', version: native });
    for (let dir = dirname(found.real); dirname(dir) !== dir; dir = dirname(dir)) {
      if (!dir.endsWith('/node_modules/@anthropic-ai/claude-code')) continue;
      const version = packageVersion(join(dir, 'package.json'));
      return version === null ? blocked('version') : got({ state: 'there', version });
    }
    return blocked('version');
  }

  function packageVersion(path: string): string | null {
    const text = look.text(path);
    const json = text.got && text.value !== null ? parse(text.value) : undefined;
    const version = isRecord(json) && isText(json.version) ? json.version : '';
    return /^\d+(?:\.\d+)+$/.test(version) ? version : null;
  }

  const tools: Facts['tools'] = {
    git: tool('git', 'gitVersion'), gh: tool('gh', 'ghVersion'), systemctl: tool('systemctl', 'systemctlVersion'), bwrap: tool('bwrap', 'bwrapVersion'),
    socat: tool('socat', 'socatVersion'), jq: tool('jq', 'jqVersion'), openssl: tool('openssl', 'opensslVersion'), curl: tool('curl', 'curlVersion'),
    claude: claude(),
  };

  /** Starts a program of a tool that is there. The answer still has to be understood. */
  function ask(name: ProgramName, toolName: 'git' | 'gh' | 'systemctl' | 'bwrap', param?: string): Got<Answer> {
    const path = paths.get(toolName);
    return path === undefined ? blocked(toolName) : got(start(name, path, param));
  }

  // --- the versions that the repository names ---

  function wanted(): { node: string; pnpm: string } {
    const nvmrc = look.text(repo('.nvmrc'));
    const node = nvmrc.got ? /^v?(\d+\.\d+\.\d+)$/.exec((nvmrc.value ?? '').trim())?.[1] : undefined;
    const manifest = look.text(repo('package.json'));
    const json = manifest.got && manifest.value !== null ? parse(manifest.value) : undefined;
    const manager = isRecord(json) && isText(json.packageManager) ? json.packageManager : '';
    return { node: node ?? '', pnpm: /^pnpm@(\d+\.\d+\.\d+)(?:\+[\w.]+)?$/.exec(manager)?.[1] ?? '' };
  }
  const want = wanted();
  const nodeDir = home(`.nvm/versions/node/v${want.node}`);

  function node(): Facts['node'] {
    if (want.node === '') return blocked('versions-file');
    return then(look.real(join(nodeDir, 'bin/node')), (place) => then(look.real(p.node.path), (own) =>
      got({ version: p.node.version, inPlace: place !== null && place === own })));
  }

  /** pnpm creates its lock folders when it runs, and can download another version of itself, so it is never started. */
  function pnpm(): Facts['pnpm'] {
    if (want.node === '' || want.pnpm === '') return blocked('versions-file');
    return then(look.real(join(nodeDir, 'bin/pnpm')), (real): Facts['pnpm'] => {
      if (real === null) return got({ version: null, want: want.pnpm });
      return then(look.real(join(nodeDir, 'lib/node_modules/pnpm')), (folder) => {
        const version = folder !== null && isUnder(real, folder) ? packageVersion(join(folder, 'package.json')) : null;
        return version === null ? blocked('version') : got({ version, want: want.pnpm });
      });
    });
  }

  // --- system ---

  function kernel(): Got<string> {
    if (p.platform !== 'linux') return got('');
    return then(look.text(sys('/proc/sys/kernel/osrelease')), (t) => (t === null || t.trim() === '' ? blocked('file') : got(t.trim())));
  }

  const booted = look.stat(sys('/run/systemd/system'));
  function systemd(): Got<string> {
    return then(booted, (s) => {
      if (s === null) return got('');
      // Any state but "running" gives another code than 0.
      return then(ask('systemState', 'systemctl'), (a) => (a.code !== null && /^[a-z]+\n?$/.test(a.out) ? got(a.out.trim()) : blocked('systemctl-answer')));
    });
  }
  /** systemctl can be there without systemd. Then it is systemd that comes first, not what systemctl says. */
  const askSystemd = (name: 'service' | 'timer' | 'lockUnit'): Got<Answer> => then(booted, (s) => (s === null ? blocked('systemctl') : ask(name, 'systemctl')));

  function sandbox(): Facts['sandbox'] {
    if (!tools.socat.got || tools.socat.value.state !== 'there') return blocked('socat');
    return then(ask('sandbox', 'bwrap'), (a) => {
      if (a.code === null) return blocked('bwrap-answer');
      const appArmor = look.text(sys('/proc/sys/kernel/apparmor_restrict_unprivileged_userns'));
      return got({ starts: a.code === 0, appArmor: appArmor.got && appArmor.value?.trim() === '1' });
    });
  }

  // --- settings ---

  const settingsFile = (path: string, first: SettingsBlocker): ReturnType<typeof parseSettings> => {
    const text = look.text(path);
    return text.got ? parseSettings(text.value, first) : blocked(first);
  };
  const userSettings = settingsFile(home('.claude/settings.json'), 'user-settings');
  const localSettings = settingsFile(repo('.claude/settings.local.json'), 'local-settings');
  const projectSettings = settingsFile(repo('.claude/settings.json'), 'project-settings');

  function open(): Got<OpenEntry[]> {
    const rules = [
      readingRules(projectSettings, p.home, p.repo, 'project-settings'),
      readingRules(localSettings, p.home, p.repo, 'local-settings'),
      readingRules(userSettings, p.home, home('.claude'), 'user-settings'),
    ];
    const reading: Reading = {
      names: (path) => then(look.names(path), (n) => (n === null ? blocked('file') : got(n))),
      kind: (path) => {
        const s = look.stat(path);
        // What cannot even be named is not a folder to look into, but it counts.
        return s.got ? s.value?.kind ?? null : 'other';
      },
      real: (path) => look.real(path),
    };
    const lists = [];
    for (const r of rules) {
      if (!r.got) return r;
      lists.push(r.value);
    }
    try {
      return got(openEntries(homeOf(p.home, p.repo), lists, reading));
    } catch {
      return blocked('file');
    }
  }

  // --- the guard ---

  /**
   * Every file under a folder, as paths in the repository; null when one part cannot be read. What was
   * listed is there, also when nothing is found with its name, because that is not valid text.
   */
  function filesUnder(rel: string, listed = false): string[] | null {
    const s = look.stat(repo(rel));
    if (!s.got) return null;
    if (s.value === null) return listed ? [rel] : [];
    if (s.value.kind !== 'folder') return [rel];
    const names = look.names(repo(rel));
    if (!names.got || names.value === null) return null;
    const out: string[] = [];
    for (const n of names.value) {
      const below = filesUnder(`${rel}/${n}`, true);
      if (below === null) return null;
      out.push(...below);
    }
    return out;
  }

  /** Compares files with the last commit by content. git's index is not asked: it can be told to hide a change. */
  function compared(tree: Map<string, string>, wants: (path: string) => boolean, folders: string[]): Facts['guardFiles'] {
    const n = { changed: 0, missing: 0, extra: 0 };
    for (const [path, id] of tree) {
      if (!wants(path)) continue;
      const s = look.stat(repo(path));
      if (!s.got) return blocked('file');
      if (s.value === null) n.missing++;
      else if (s.value.kind !== 'file') n.changed++;
      else {
        const content = look.bytes(repo(path));
        if (!content.got || content.value === null) return blocked('file');
        if (blobId(content.value) !== id) n.changed++;
      }
    }
    for (const folder of folders) {
      const files = filesUnder(folder);
      if (files === null) return blocked('file');
      n.extra += files.filter((f) => !tree.has(f)).length;
    }
    return got(n);
  }

  const SETTINGS = '.claude/settings.json';
  const committed = then(ask('committed', 'git'), (a) => {
    const tree = a.code === 0 ? treeOf(a.out) : null;
    return tree === null || !tree.has(SETTINGS) || tree.size < 2 ? blocked('git-answer') : got(tree);
  });

  function guard(): Facts['guard'] {
    // The guard's state must be readable: its own code takes a folder that it cannot open for an empty one.
    const state = join(p.env.XDG_STATE_HOME?.startsWith('/') === true ? p.env.XDG_STATE_HOME : home('.local/state'), 'agency-guard');
    const names = look.names(state);
    if (!names.got) return blocked('file');
    for (const n of names.value ?? []) {
      const s = look.stat(join(state, n));
      if (!s.got || s.value === null || (s.value.kind === 'folder' && !look.names(join(state, n)).got)) return blocked('file');
    }
    const a = start('guardStatus', p.node.path);
    if (a.code !== 0) return blocked('guard-answer');
    const lines = a.out.split('\n');
    const one = (pattern: RegExp): RegExpExecArray | null => {
      const hits = lines.map((l) => pattern.exec(l)).filter((m) => m !== null);
      return hits.length === 1 ? hits[0] ?? null : null;
    };
    const tripped = lines.some((l) => l.startsWith('Tripwire: SET')) ? true : one(/^Tripwire: not set$/) !== null ? false : null;
    const at = lines.indexOf('Repeat locks:');
    const sessions = at < 0 ? 0 : lines.slice(at + 1).findIndex((l) => !l.startsWith('  session '));
    const locks = at >= 0 ? (sessions > 0 ? sessions : null) : one(/^Repeat locks: none$/) !== null ? 0 : null;
    const waiting = one(/^Warnings that Manuel has not acknowledged: (\d+)$/)?.[1];
    const warnings = waiting !== undefined ? Number(waiting) : one(/^Warnings: none$/) !== null ? 0 : null;
    const right = one(/^gh token folder of the agents: \/run\/agency-gh, as it must be \(/) !== null;
    const bad = one(/^gh token folder of the agents: WRONG/) !== null;
    if (tripped === null || locks === null || warnings === null || right === bad) return blocked('guard-answer');
    return got({ tripped, locks, warnings, tokenPath: right });
  }

  // --- the App ---

  const installed = (path: string): Got<Installed> => then(look.stat(sys(path)), (stat): Got<Installed> => {
    if (stat === null || stat.kind !== 'file') return got({ stat, id: null });
    return then(look.bytes(sys(path)), (b) => got({ stat, id: b === null ? null : blobId(b) }));
  });

  function gh(name: ProgramName, param?: string): Got<Answer> {
    const path = paths.get('gh');
    if (path === undefined) return blocked('gh');
    const folder = join(p.env.XDG_CONFIG_HOME?.startsWith('/') === true ? p.env.XDG_CONFIG_HOME : home('.config'), 'gh');
    const login = look.stat(join(folder, 'hosts.yml'));
    if (!login.got || login.value === null) return blocked('gh-login');
    // Since 2.40, gh rewrites its settings and its login file when its settings do not have this version,
    // and settings that are not there do not have it.
    const version = tools.gh.got && tools.gh.value.state === 'there' ? tools.gh.value.version : '';
    const config = look.text(join(folder, 'config.yml'));
    if (!config.got) return blocked('gh-settings');
    if (atLeast(version, '2.40') && !/^version:\s*["']?1["']?\s*$/m.test(config.value ?? '')) return blocked('gh-settings');
    const a = start(name, path, param);
    if (a.code === 0) return got(a);
    if (a.code === 4 || /\(HTTP 401\)/.test(a.err)) return blocked('gh-login');
    // GitHub says "Not Found" to a login that may not see something, and this to one that may.
    if (name === 'protection' && a.code !== null && /\(HTTP 404\)/.test(a.err)) {
      const body = parse(a.out);
      if (isRecord(body) && body.message === 'Branch not protected') return got(a);
    }
    return blocked(/\(HTTP 40[34]\)/.test(a.err) ? 'gh-rights' : 'github');
  }

  /** An answer from GitHub, if it has the form that the doctor knows. */
  const answer = <T>(name: ProgramName, known: (v: unknown) => v is T, param?: string): Got<T> => then(gh(name, param), (a) => {
    const v = parse(a.out);
    return known(v) ? got(v) : blocked('github');
  });

  /** The minter and its units on main, once this computer has the main that GitHub has. */
  function main(): Facts['main'] {
    return then(ask('localMain', 'git'), (local) => then(answer('mainOnGitHub', isMainRef), (there) => {
      if (local.code === null) return blocked('git-answer');
      const id = there.object.sha;
      if (local.code !== 0 || local.out.trim() !== id) return blocked('fetch');
      return then(ask('onMain', 'git', id), (a) => {
        const tree = a.code === 0 ? treeOf(a.out) : null;
        const [minter, service, timer] = ['mint.sh', 'agency-gh.service', 'agency-gh.timer'].map((n) => tree?.get(`ops/github-app/${n}`));
        return minter === undefined || service === undefined || timer === undefined ? blocked('git-answer') : got({ minter, service, timer });
      });
    }));
  }

  const DROP_IN = '/etc/systemd/system/agency-gh.service.d/group.conf';
  function unit(name: 'service' | 'timer', group: Got<string>): Got<Unit> {
    return then(askSystemd(name), (a) => {
      const values = new Map(a.out.split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
      const value = (key: string): string => values.get(key) ?? '';
      const reload = value('NeedDaemonReload');
      if (a.code !== 0 || value('LoadState') === '' || !['yes', 'no'].includes(reload) || !values.has('DropInPaths')) return blocked('systemctl-answer');
      const others = value('DropInPaths').split(/\s+/).filter((d) => d !== '' && !(name === 'service' && d === DROP_IN && onlyGroup(group)));
      return got({
        loaded: value('LoadState') === 'loaded', ownFile: value('FragmentPath') === `/etc/systemd/system/agency-gh.${name}`, otherDropIns: others.length,
        stale: reload === 'yes', group: value('Group'), active: value('ActiveState'), enabled: value('UnitFileState'),
      });
    });
  }

  /** Whether the drop-in is the one of github-app.md, part 10, and nothing more. */
  function onlyGroup(group: Got<string>): boolean {
    const text = look.text(sys(DROP_IN));
    return group.got && text.got && text.value === `[Service]\nGroup=${group.value}\n`;
  }

  /** The number of a user, or the name of a group, from the system's list; null when it is not in it. */
  const inList = (path: string, hit: (fields: string[]) => boolean, field: number): Got<string | null> => then(look.text(sys(path)), (t) =>
    (t === null ? blocked('file') : got(t.split('\n').map((l) => l.split(':')).find(hit)?.[field] ?? null)));
  const group = then(inList('/etc/group', (f) => f[2] === String(p.gid), 0), (g): Got<string> => (g === null ? blocked('file') : got(g)));

  function tokenFolder(): Facts['tokenFolder'] {
    return then(inList('/etc/passwd', (f) => f[0] === 'agency-mint', 2), (id) => then(look.stat(sys('/run/agency-gh')), (folder) => {
      const mine = folder !== null && folder.gid === p.gid;
      // In a folder of another group nothing can be looked at. Then the folder is what is wrong.
      const inside = (name: string): Got<Stat> => {
        const s = look.stat(sys(`/run/agency-gh/${name}`));
        return s.got || mine ? s : got(null);
      };
      return then(inside('hosts.yml'), (token) => then(inside('config.yml'), (settings) =>
        got({ minterUser: id === null || !/^\d+$/.test(id) ? null : Number(id), folder, token, settings })));
    }));
  }

  // --- your login ---

  /** Whether the settings of git under `credential.<address>.` or `http.<address>.` count for github.com. */
  function forGitHub(key: string): boolean {
    const address = /^[^.]+\.(.+)\.[^.]+$/.exec(key)?.[1];
    if (address === undefined) return true;
    try {
      const host = new URL(address).hostname;
      return host === '' || host === 'github.com' || /[*%]/.test(host);
    } catch {
      return true;
    }
  }

  function helpers(): Facts['helpers'] {
    return then(ask('helpers', 'git'), (a) => then(ask('loginSettings', 'git'), (b) => {
      // git config says 1 when nothing matches.
      if (![0, 1].includes(a.code ?? -1) || ![0, 1].includes(b.code ?? -1)) return blocked('git-answer');
      const count = { gh: 0, other: 0 };
      for (const entry of a.out.split('\0').filter((e) => e !== '')) {
        const at = entry.indexOf('\n');
        if (!forGitHub(at < 0 ? entry : entry.slice(0, at))) continue;
        const helper = at < 0 ? null : entry.slice(at + 1);
        // An empty helper takes the earlier ones away.
        if (helper === '') count.gh = count.other = 0;
        else if (helper !== null && /^!\/(?!mnt\/)[A-Za-z0-9._/-]*\/gh auth git-credential$/.test(helper)) count.gh++;
        else count.other++;
      }
      return got({ ...count, settings: b.out.split('\0').filter((k) => k !== '' && forGitHub(k)).length });
    }));
  }

  function pushAddresses(): Facts['pushAddresses'] {
    return then(ask('pushAddresses', 'git'), (a) => {
      if (a.code === 2) return got({ right: 0, other: 0 }); // there is no origin
      if (a.code !== 0) return blocked('git-answer');
      const all = a.out.split('\n').filter((l) => l !== '');
      const right = all.filter((l) => l === `https://github.com/${REPO_NAME}.git` || l === `https://github.com/${REPO_NAME}`).length;
      return got({ right, other: all.length - right });
    });
  }

  const isSet = (name: 'name' | 'email'): Got<boolean> => then(ask(name, 'git'), (a) =>
    (a.code === 0 ? got(a.out.replaceAll('\0', '').trim() !== '') : a.code === 1 ? got(false) : blocked('git-answer')));

  // --- pnpm's folders ---

  const uid = String(p.uid);
  const lock = (name: string): Got<Stat> => look.stat(sys(`/run/user/${uid}/pnpm-${name}-locks-${uid}`));

  function lockEntry(): Facts['lockEntry'] {
    return then(look.text(home('.config/user-tmpfiles.d/agency-pnpm.conf')), (t) => {
      if (t === null) return got('missing');
      const lines = t.split('\n').map((l) => l.trim().replace(/\s+/g, ' ')).filter((l) => l !== '' && !l.startsWith('#')).sort();
      const right = ['d %t/pnpm-dir-locks-%U 0700 - - -', 'd %t/pnpm-store-operation-locks-%U 0700 - - -'];
      return got(right.every((r) => lines.includes(r)) && lines.length === right.length ? 'right' : 'other');
    });
  }

  function store(): Facts['store'] {
    const path = home('.local/share/pnpm-agency/store');
    return then(look.stat(path), (stat) => then(stat?.kind === 'folder' ? look.names(path) : got([]), (names) => got({ stat, filled: (names ?? []).length > 0 })));
  }

  /** pnpm keeps the lockfile it installed from. In pnpm-lock.yaml the packages are the last document. */
  function packages(): Facts['packages'] {
    return then(look.text(repo('pnpm-lock.yaml')), (want_) => then(look.text(repo('node_modules/.pnpm/lock.yaml')), (have) => {
      if (want_ === null) return blocked('file');
      if (have === null) return got('missing');
      return got(want_.split(/^---\n/m).at(-1) === have ? 'right' : 'other');
    }));
  }

  // --- branch protection ---

  function protection(): Facts['protection'] {
    return then(gh('protection'), (a) => {
      if (a.code !== 0) return got(null);
      const v = parse(a.out);
      return isProtection(v) ? got(v) : blocked('github');
    });
  }

  /** The list has no rules or bypass actors, so each ruleset is read on its own. */
  function rulesets(): Facts['rulesets'] {
    return then(answer('rulesets', isRulesetList), (list) => {
      if (list.length > 20) return blocked('github');
      const all: Ruleset[] = [];
      for (const { id } of list) {
        const one = answer('ruleset', isRuleset, String(id));
        if (!one.got) return one;
        all.push(one.value);
      }
      return got(all);
    });
  }

  const environment = Object.keys(p.env);
  return {
    ...want,
    facts: {
      kernel: kernel(),
      systemd: systemd(),
      windowsDisk: got(isUnder(p.repo, '/mnt')),
      tools,
      node: node(),
      pnpm: pnpm(),
      sandbox: sandbox(),
      userSettings: settingsFacts(userSettings, p.uid, 'user-settings'),
      localSettings: settingsFacts(localSettings, p.uid, 'local-settings'),
      projectSettings: settingsFacts(projectSettings, p.uid, 'project-settings'),
      modelVariables: modelNames(environment),
      loginVariables: loginNames(environment),
      guardFiles: then(committed, (tree) => compared(tree, (f) => f !== SETTINGS, ['.claude/hooks', '.claude/agency'])),
      settingsFile: then(committed, (tree) => compared(tree, (f) => f === SETTINGS, [])),
      guard: guard(),
      keyFolder: then(look.stat(sys('/etc/agency-app')), (stat) => got({ stat, canEnter: stat !== null && look.canEnter(sys('/etc/agency-app')) })),
      installed: then(look.stat(sys('/usr/local/lib/agency-app')), (folder) => then(installed('/usr/local/lib/agency-app/mint.sh'), (minter) =>
        then(installed('/etc/systemd/system/agency-gh.service'), (service) => then(installed('/etc/systemd/system/agency-gh.timer'), (timer) => got({ folder, minter, service, timer }))))),
      main: main(),
      service: unit('service', group),
      timer: unit('timer', group),
      group,
      tokenFolder: tokenFolder(),
      oldToken: then(look.stat(home('.config/gh-agency')), (s) => got(s !== null)),
      pushAddresses: pushAddresses(),
      helpers: helpers(),
      lockFolders: then(lock('store-operation'), (store_) => then(lock('dir'), (dirs) => got({ store: store_, dirs }))),
      lockEntry: lockEntry(),
      lockUnit: then(askSystemd('lockUnit'), (a) => (a.code !== null && /^[a-z-]+\n?$/.test(a.out) ? got(a.out.trim()) : blocked('user-systemctl'))),
      store: store(),
      packages: packages(),
      open: open(),
      hasName: isSet('name'),
      hasEmail: isSet('email'),
      protection: protection(),
      rulesets: rulesets(),
    },
  };
}

// --- the answers of GitHub that the doctor knows ---

type Flag = { enabled: boolean };
const isFlag = (v: unknown): v is Flag => isRecord(v) && typeof v.enabled === 'boolean';
const isAbsent = (v: unknown): v is null | undefined => v === undefined || v === null;
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);

function isMainRef(v: unknown): v is { object: { sha: string } } {
  return isRecord(v) && v.ref === 'refs/heads/main' && isRecord(v.object) && v.object.type === 'commit' && isText(v.object.sha) && /^[0-9a-f]{40}$/.test(v.object.sha);
}

/** The three switches are always there. Without this test, an answer without them would pass for "not allowed". */
export function isProtection(v: unknown): v is Protection {
  if (!isRecord(v) || !isFlag(v.enforce_admins) || !isFlag(v.allow_force_pushes) || !isFlag(v.allow_deletions)) return false;
  const [checks, reviews] = [v.required_status_checks, v.required_pull_request_reviews];
  return (isAbsent(checks) || (isRecord(checks) && isTexts(checks.contexts)))
    && (isAbsent(reviews) || (isRecord(reviews) && (reviews.required_approving_review_count === undefined || typeof reviews.required_approving_review_count === 'number')));
}

function isRulesetList(v: unknown): v is { id: number }[] {
  return Array.isArray(v) && v.every((r) => isRecord(r) && Number.isSafeInteger(r.id) && (r.id as number) > 0);
}

export function isRuleset(v: unknown): v is Ruleset {
  if (!isRecord(v) || !isText(v.name) || !isText(v.enforcement)) return false;
  const refs = isRecord(v.conditions) ? v.conditions.ref_name : undefined;
  const actors = v.bypass_actors;
  return (isAbsent(v.conditions) || isRecord(v.conditions))
    && (refs === undefined || (isRecord(refs) && isTexts(refs.include) && isTexts(refs.exclude)))
    && Array.isArray(v.rules) && v.rules.every((r) => isRecord(r) && isText(r.type))
    && (isAbsent(actors) || (Array.isArray(actors) && actors.every((a) => isRecord(a) && isText(a.actor_type) && isText(a.bypass_mode))));
}
