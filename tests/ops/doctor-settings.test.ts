// What the machine doctor takes out of the settings files, and which places in the home folder agents
// can open. Invented settings and an invented home folder; it starts no program and touches no file.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { homeOf, HARMLESS, loginNames, modelNames, openEntries, parseSettings, readingRules, settingsFacts, type Reading } from '../../scripts/doctor/settings.ts';
import { blocked, got, type Got, type SettingsFacts } from '../../scripts/doctor/types.ts';

const UID = 1234;
/** Every value in here must stay in here. */
const SECRET = ['fake', 'value', 'nobody', 'may', 'see'].join('-');
const LOCKS = ['/run/user/1234/pnpm-store-operation-locks-1234/**', '/run/user/1234/pnpm-dir-locks-1234/**'];
const HOSTS = ['registry.npmjs.org', 'github.com', 'api.github.com'];

type Json = Record<string, unknown>;
const facts = (json: Json): SettingsFacts => {
  const f = settingsFacts(parseSettings(JSON.stringify(json), 'user-settings'), UID, 'user-settings');
  assert.ok(f.got);
  assert.ok(!JSON.stringify(f).includes(SECRET), 'a value left the settings');
  return f.value;
};
const network = (n: Json): Json => ({ sandbox: { network: n } });
const refused = (json: unknown): void => assert.deepEqual(settingsFacts(parseSettings(JSON.stringify(json), 'user-settings'), UID, 'user-settings'), blocked('user-settings'));

describe('a settings file', () => {
  it('that is right', () => {
    assert.deepEqual(facts({ sandbox: { network: { strictAllowlist: true, allowedDomains: HOSTS }, filesystem: { allowWrite: [...LOCKS, SECRET] } }, env: { OTHER: SECRET } }), {
      exists: true, strictAllowlist: true, missingHosts: [], otherHosts: 0, otherNetwork: 0, missingLockRules: [], foreignLockRules: 0,
      sandbox: { enabled: null, failIfUnavailable: null, allowUnsandboxedCommands: null, enableWeakerNestedSandbox: null }, excludedCommands: 0, unknownSandbox: 0,
      disableAllHooks: null, permissionRequest: false, preToolUse: false, modelVariables: [], loginVariables: [],
    });
  });

  it('that switches something off, or on', () => {
    const f = facts({
      disableAllHooks: true,
      sandbox: { enabled: false, failIfUnavailable: false, allowUnsandboxedCommands: true, enableWeakerNestedSandbox: true, excludedCommands: [SECRET], network: { strictAllowlist: false } },
    });
    assert.deepEqual([f.sandbox, f.excludedCommands, f.disableAllHooks, f.strictAllowlist],
      [{ enabled: false, failIfUnavailable: false, allowUnsandboxedCommands: true, enableWeakerNestedSandbox: true }, 1, true, false]);
    assert.equal(facts({}).strictAllowlist, null, 'a file that does not say it does not switch it off');
  });

  it('with settings of the sandbox that nobody has looked at: how many, not which', () => {
    const f = facts({ sandbox: { [SECRET]: 1, credentials: { preset: 'none' }, autoAllowBashIfSandboxed: true, filesystem: { disabled: true, denyWrite: [] }, network: { allowAllUnixSockets: true, httpProxyPort: 1 } } });
    assert.deepEqual([f.unknownSandbox, f.otherNetwork], [3, 2]);
    const closed = facts(network({ allowAllUnixSockets: false, allowUnixSockets: [], deniedDomains: ['x'] }));
    assert.deepEqual([closed.unknownSandbox, closed.otherNetwork], [0, 0], 'an explicit no opens nothing');
  });

  it('that is not there has nothing', () => {
    const f = settingsFacts(parseSettings(null, 'user-settings'), UID, 'user-settings');
    assert.ok(f.got && !f.value.exists && !f.value.strictAllowlist && f.value.missingHosts.length === 3);
  });

  it('counts other hosts and does not name them', () => {
    const f = facts(network({ strictAllowlist: 'true', allowedDomains: ['github.com', '*.github.com', SECRET] }));
    assert.equal(f.strictAllowlist, false, 'a text is not true');
    assert.deepEqual([f.missingHosts, f.otherHosts], [['registry.npmjs.org', 'api.github.com'], 2]);
  });

  it('tells lock rules of another user number', () => {
    const f = facts({ sandbox: { filesystem: { allowWrite: LOCKS.map((r) => r.replaceAll('1234', '1000')) } } });
    assert.deepEqual([f.missingLockRules, f.foreignLockRules], [LOCKS, 2]);
    assert.equal(facts({ sandbox: { filesystem: { allowWrite: LOCKS } } }).foreignLockRules, 0);
  });

  it('finds hooks and the names of variables', () => {
    const f = facts({
      hooks: { PreToolUse: [{ hooks: [{ command: SECRET }] }], PermissionRequest: [{ hooks: [{ command: SECRET }] }] },
      env: { ANTHROPIC_MODEL: SECRET, GH_TOKEN: SECRET, [SECRET]: '1' },
    });
    assert.ok(f.permissionRequest && f.preToolUse);
    assert.deepEqual([f.modelVariables, f.loginVariables], [['ANTHROPIC_MODEL'], ['GH_TOKEN']]);
    const none = facts({ hooks: { SessionStart: [], PreToolUse: [], PermissionRequest: [] } });
    assert.ok(!none.permissionRequest && !none.preToolUse);
  });

  it('is refused, without a word of it, when it is not JSON or has another form', () => {
    for (const text of [`{"env": {"GH_TOKEN": "${SECRET}"`, '', `"${SECRET}"`, '[]', 'null', '12']) {
      const parsed = parseSettings(text, 'user-settings');
      assert.deepEqual(parsed, blocked('user-settings'), text);
    }
    for (const json of [
      { sandbox: SECRET }, network([] as never), network({ allowedDomains: SECRET }), network({ allowedDomains: [1] }), { sandbox: { filesystem: { allowWrite: {} } } },
      { hooks: [] }, { hooks: { PreToolUse: SECRET } }, { env: SECRET }, { disableAllHooks: SECRET }, { sandbox: { enabled: SECRET } }, { sandbox: { allowUnsandboxedCommands: 1 } }, { sandbox: { excludedCommands: SECRET } },
    ]) refused(json);
  });
});

describe('names of variables', () => {
  it('that change the model or the effort', () => {
    const yes = ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'CLAUDE_CODE_EFFORT_LEVEL', 'MAX_THINKING_TOKENS',
      'CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK'];
    assert.deepEqual(modelNames([...yes, 'PATH', 'MODEL', 'ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR', 'x ANTHROPIC_MODEL']), yes);
  });

  it('that hold or find a login', () => {
    const yes = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_GLOBAL'];
    assert.deepEqual(loginNames([...yes, 'HOME', 'GH_HOST', 'GIT_EDITOR', 'MY_GH_TOKEN_NAME', 'GIT_CONFIG_\u001b[2J']), yes);
  });
});

describe('what agents can open in the home folder', () => {
  const HOME = '/home/me';
  const REPO = '/home/me/code/agency';
  type Tree = { [name: string]: Tree | string | null };

  /** A home folder: an object is a folder, null a file, and a text what a link points to. '!' cannot be listed. */
  function reading(tree: Tree): Reading {
    const at = (path: string): Tree | string | null | undefined => {
      let node: Tree | string | null | undefined = tree;
      for (const part of path.slice(HOME.length).split('/').filter((p) => p !== '')) node = typeof node === 'object' && node !== null ? node[part] : undefined;
      return node;
    };
    return {
      names: (path): Got<string[]> => {
        const node = at(path);
        return typeof node === 'object' && node !== null && !('!' in node) ? got(Object.keys(node)) : blocked('file');
      },
      kind: (path) => {
        if (!path.startsWith(HOME)) return path.startsWith('/gone') ? null : 'folder';
        const node = at(path);
        return node === undefined ? null : node === null ? 'file' : typeof node === 'string' ? 'link' : 'folder';
      },
      real: (path) => {
        const node = at(path);
        return got(typeof node === 'string' ? (node.startsWith('/gone') ? null : node) : path);
      },
    };
  }

  const hide = (...paths: string[]): Json => ({
    sandbox: { filesystem: { denyRead: paths } }, permissions: { deny: paths.map((p) => `Read(${p.startsWith('/') ? '/' : ''}${p})`) },
  });
  function open(tree: Tree, ...settings: Json[]): string[] {
    const rules = settings.map((s) => readingRules(parseSettings(JSON.stringify(s), 'local-settings'), HOME, REPO, 'local-settings'));
    const entries = openEntries(homeOf(HOME, REPO), rules.map((r) => (r.got ? r.value : assert.fail('refused'))), reading(tree));
    return entries.map((e) => `${e.path}${e.folder ? '/' : ''} ${e.above === true ? 'above' : e.missing}`);
  }
  const base: Tree = { code: { agency: { src: {} } } };

  it('folders and files count, unless both lists hide them', () => {
    const tree = { ...base, private: {}, 'notes.txt': null };
    assert.deepEqual(open(tree), ['~/private/ both', '~/notes.txt both']);
    assert.deepEqual(open(tree, hide('~/private/**', '~/notes.txt')), []);
    assert.deepEqual(open(tree, hide('~/private'), hide('~/notes.txt')), [], 'from two files, and without the stars');
  });

  it('one of the two lists is not enough', () => {
    const tree = { ...base, private: {} };
    assert.deepEqual(open(tree, { sandbox: { filesystem: { denyRead: ['~/private/**'] } } }), ['~/private/ rules']);
    assert.deepEqual(open(tree, { permissions: { deny: ['Read(~/private/**)', 'Edit(~/private/**)', 'Read'] } }), ['~/private/ sandbox']);
    assert.deepEqual(open(tree, { permissions: { allow: ['Read(~/private/**)'], deny: ['Edit(~/private/**)'] } }), ['~/private/ both']);
  });

  it('a rule for a folder does not hide a file with that name, or a longer name', () => {
    assert.deepEqual(open({ ...base, private: null, private2: {} }, hide('~/private/**')), ['~/private both', '~/private2/ both']);
  });

  it('names of common programs are harmless, only as a whole and only at their place', () => {
    assert.deepEqual(open({ ...base, '.bashrc': null, '.nvm': {}, '.vimrc': null }), []);
    assert.deepEqual(open({ code: { agency: {}, '.nvm': {} }, '.nvm': { alias: {}, key: null } }, hide('~/.nvm/key')), ['~/code/.nvm/ both', '~/.nvm/alias/ both']);
    for (const name of HARMLESS) assert.match(name, /^\.[a-z][A-Za-z0-9._/-]*$/);
  });

  it('next to the repository, everything counts', () => {
    const tree = { code: { agency: { x: {} }, other: {}, 'todo.md': null } };
    assert.deepEqual(open(tree), ['~/code/other/ both', '~/code/todo.md both']);
    assert.deepEqual(open(tree, hide('~/code/other/**', '~/code/todo.md')), []);
  });

  it('inside a partly hidden folder, everything counts', () => {
    const tree = { ...base, data: { a: {}, b: {}, c: { d: {}, e: {} } } };
    assert.deepEqual(open(tree, hide('~/data/a/**', '~/data/c/d/**')), ['~/data/b/ both', '~/data/c/e/ both']);
    assert.deepEqual(open(tree, hide('~/data/a/**'), { permissions: { deny: ['Read(~/data/**)'] } }), ['~/data/b/ sandbox', '~/data/c/ sandbox']);
  });

  it('programs keep their files in .config, .local and .claude: these are never fine as a whole', () => {
    const tree = {
      ...base,
      '.config': { git: { config: null, credentials: null }, someapp: {} },
      '.local': { bin: {}, share: { claude: {}, someapp: {} }, state: { pnpm: {}, someapp: {} } },
      '.claude': { 'settings.json': null, skills: {}, projects: { '-home-me-code-agency': {}, '-home-me-code-agency--claude-worktrees-a': {}, '-home-me-code-agency2': {}, '-home-me-private': {} } },
    };
    assert.deepEqual(open(tree), [
      '~/.config/git/credentials both', '~/.config/someapp/ both', '~/.local/share/someapp/ both', '~/.local/state/someapp/ both', '~/.claude/settings.json both',
      '~/.claude/projects/-home-me-code-agency2/ both', '~/.claude/projects/-home-me-private/ both',
    ]);
  });

  it('files that keep text of whatever was opened are not harmless', () => {
    const tree = { ...base, '.viminfo': null, '.lesshst': null, '.local': { share: { nano: {} }, state: { lesshst: null } } };
    assert.deepEqual(open(tree), ['~/.viminfo both', '~/.lesshst both', '~/.local/share/nano/ both', '~/.local/state/lesshst both']);
    assert.deepEqual(open(tree, hide('~/.viminfo', '~/.lesshst', '~/.local/share/nano/**', '~/.local/state/lesshst')), []);
  });

  it('.cache is looked into: Claude Code keeps a folder per project there', () => {
    const cache = { 'claude-cli-nodejs': { '-home-me-code-agency': {}, '-home-me-private': {} }, 'pnpm-agency': {}, node: { corepack: {}, x: {} }, someapp: {} };
    assert.deepEqual(open({ ...base, '.cache': cache }), ['~/.cache/claude-cli-nodejs/-home-me-private/ both', '~/.cache/node/x/ both', '~/.cache/someapp/ both']);
    assert.deepEqual(open({ ...base, '.cache': cache }, hide('~/.cache/**')), []);
  });

  it('what is listed but cannot be looked at is open, not gone', () => {
    // How Node gives a name that is not valid text, and then finds nothing with it.
    const bad = 'cli\uFFFDnt';
    const at = (tree: Tree, ...settings: Json[]): string[] => {
      const rules = settings.map((s) => readingRules(parseSettings(JSON.stringify(s), 'local-settings'), HOME, REPO, 'local-settings'));
      const look = reading(tree);
      const lost: Reading = { ...look, kind: (path) => (path.endsWith(bad) || path.endsWith('/lost') ? null : look.kind(path)) };
      return openEntries(homeOf(HOME, REPO), rules.map((r) => (r.got ? r.value : assert.fail('refused'))), lost).map((e) => `${e.path} ${e.missing}`);
    };
    assert.deepEqual(at({ ...base, [bad]: {}, lost: null }), [`~/${bad} both`, '~/lost both']);
    assert.deepEqual(at({ ...base, [bad]: {}, lost: null }, hide(`~/${bad}`, '~/lost')), [`~/${bad} both`], 'a rule cannot hold that name');
    assert.deepEqual(at({ ...base, data: { a: {}, [bad]: {} } }, hide('~/data/a/**')), [`~/data/${bad} both`]);
    assert.deepEqual(at({ ...base, data: { [bad]: {} } }, hide('~/data/**')), [], 'a rule for the folder above hides it');
  });

  it('allowRead opens a place again', () => {
    const tree = { ...base, private: { a: {}, b: {} } };
    const with_ = (allowRead: string): Json => {
      const s = hide('~/private/**') as { sandbox: { filesystem: Json } };
      s.sandbox.filesystem.allowRead = [allowRead];
      return s;
    };
    assert.deepEqual(open(tree, with_('~/private/a')), ['~/private/a/ sandbox']);
    for (const a of ['~/private/**', '~', '/home/me/private', '../../private', '/home/me/**/a', '/']) assert.deepEqual(open(tree, with_(a)).length > 0, true, a);
    assert.deepEqual(open(tree, with_('~/code/agency/x')), []);
  });

  it('a pattern hides nothing that the doctor is sure of', () => {
    const tree = { ...base, private: { x: null }, secret: {} };
    assert.deepEqual(open(tree, hide('~/priv*', '~/{secret}/**', '**/secret', '~/x/../private')), ['~/private/x both', '~/secret/ both']);
  });

  it('a link counts by where it points', () => {
    const tree = { ...base, windows: '/mnt/c/x', data: '/srv/data', dead: '/gone/x', inside: '/home/me/private', private: {} };
    assert.deepEqual(open(tree, hide('/mnt/**', '~/private/**', '~/data/**')), ['/srv/data/ both']);
    assert.deepEqual(open(tree, hide('/mnt/**', '~/private/**', '/srv/**')), []);
  });

  it('a link to a folder that holds the home folder counts, and one to the home folder does not', () => {
    const tree = { ...base, root: '/', people: '/home', me: '/home/me', repo: '/home/me/code' };
    assert.deepEqual(open(tree), ['~/root/ above', '~/people/ above']);
    // Hiding all of /home would hide the repository too, so no rule is the answer.
    assert.deepEqual(open(tree, hide('~/root/**', '~/people/**')), ['~/root/ above', '~/people/ above']);
  });

  it('a folder that cannot be listed is open, not fine', () => {
    assert.deepEqual(open({ ...base, '.config': { '!': null } }), ['~/.config/ both']);
    const home = homeOf(HOME, REPO);
    assert.throws(() => openEntries(home, [], { ...reading(base), names: () => blocked('file') }), 'the home folder itself');
  });

  it('settings of another form are refused', () => {
    for (const s of [{ permissions: { deny: 'Read' } }, { permissions: [] }, { sandbox: { filesystem: { denyRead: [1] } } }, { sandbox: { filesystem: { allowRead: '~' } } }]) {
      assert.deepEqual(readingRules(parseSettings(JSON.stringify(s), 'local-settings'), HOME, REPO, 'local-settings'), blocked('local-settings'));
    }
  });
});
