// .claude/settings.json: the sandbox, the permission rules, the hooks and the variables that every
// agent runs with (plan 0003, section 5). The tests check the final state, so one that waits for a
// setting that Manuel adds fails until then; there is no skip.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { POST_TIMEOUT_MS } from '../../core/hooks/guard/post/store.ts';
import { TOOLS } from '../../core/hooks/guard/tools.ts';
import { BASELINE, noProblems, readJson, rejects, type HookEntry, type Json } from './lib/common.ts';
import {
  bypassDisabled, enabled, hookEntry, matches, modelSwitch, noOtherHooks, permissionRules, sandboxFiles, sandboxNetwork, sandboxSwitches,
  topLevelKeys, variables, worktrees,
} from './lib/settings.ts';

const settings = readJson('.claude/settings.json');
const final = enabled(settings);

// These get at the parts of a copy that a test alters.
const sandbox = (s: Json): Json => s.sandbox as Json;
const files = (s: Json): Record<string, string[]> => sandbox(s).filesystem as Record<string, string[]>;
const permissions = (s: Json): Json & { deny: string[] } => s.permissions as Json & { deny: string[] };
const hooks = (s: Json): Record<string, HookEntry[]> => s.hooks as Record<string, HookEntry[]>;
const env = (s: Json): Record<string, string> => s.env as Record<string, string>;
const network = (value: Json) => (s: Json): void => void (sandbox(s).network = value);

describe('.claude/settings.json', () => {
  test('settings: sandbox switches', () => noProblems(sandboxSwitches(settings)));
  test('settings: sandbox network', () => noProblems(sandboxNetwork(settings)));
  test('settings: sandbox files', () => noProblems(sandboxFiles(settings)));
  test('settings: permission rules', () => noProblems(permissionRules(settings)));
  test('settings: bypass mode is disabled', () => noProblems(bypassDisabled(settings)));
  test('settings: a stopped request never changes the model by itself', () => noProblems(modelSwitch(settings)));
  test('settings: no unknown top-level key', () => noProblems(topLevelKeys(settings)));
  test('settings: SessionStart entry', () => noProblems(hookEntry('SessionStart')(settings)));
  test('settings: PreToolUse entry', () => noProblems(hookEntry('PreToolUse')(settings)));
  test('settings: PostToolUse entry', () => noProblems(hookEntry('PostToolUse')(settings)));
  test('settings: PostToolUseFailure entry', () => noProblems(hookEntry('PostToolUseFailure')(settings)));
  test('settings: Interrupt entry', () => noProblems(hookEntry('Interrupt')(settings)));
  test('settings: Stop entry', () => noProblems(hookEntry('Stop')(settings)));
  test('settings: SubagentStop entry', () => noProblems(hookEntry('SubagentStop')(settings)));
  test('settings: no PermissionRequest or other hook', () => noProblems(noOtherHooks(settings)));
  test('settings: variables', () => noProblems(variables(settings)));
  test('settings: worktrees branch from the current branch', () => noProblems(worktrees(settings)));
});

describe('the hook entries of the baseline', () => {
  test('hooks: the matchers take every tool but the read tools', () => {
    // Every tool in the guard's table, Monitor included (F1), and names that are not in it.
    const tools = [...TOOLS.keys(), 'mcp__x__Read', 'GlobX', 'SomeFutureTool'].filter((t) => !['Read', 'Grep', 'Glob'].includes(t));
    assert.ok(tools.includes('Bash') && tools.includes('Monitor'));
    for (const event of ['PostToolUse', 'PostToolUseFailure']) {
      const matcher = BASELINE.settings.hooks[event]?.[0]?.matcher;
      assert.deepEqual(tools.filter((t) => !matches(matcher, t)), [], event);
      assert.deepEqual(['Read', 'Grep', 'Glob'].filter((t) => matches(matcher, t)), [], event);
    }
    for (const t of [...tools, 'Read']) assert.ok(matches(BASELINE.settings.hooks.PreToolUse?.[0]?.matcher, t), t);
  });

  test('hooks: a matcher is read as Claude Code reads it', () => {
    assert.ok(matches('Edit|Write', 'Edit') && !matches('Edit|Write', 'NotebookEdit'));
    assert.ok(matches('Edit.*', 'NotebookEdit'), 'an expression may match anywhere in the name');
    assert.ok(matches('', 'Bash') && matches(undefined, 'Bash'));
  });

  test('hooks: the post-check has the time that the guard counts on', () => {
    for (const event of ['PostToolUse', 'PostToolUseFailure']) assert.equal(BASELINE.settings.hooks[event]?.[0]?.hooks[0]?.timeout, POST_TIMEOUT_MS / 1000, event);
  });

  test('hooks: onFailure is only where Claude Code uses it, and a turn ends through turn-end', () => {
    for (const [event, entries] of Object.entries(BASELINE.settings.hooks)) {
      const [hook] = entries[0]?.hooks ?? [];
      const turnEnds = ['Interrupt', 'Stop', 'SubagentStop'].includes(event);
      assert.equal(hook?.command.endsWith(' turn-end'), turnEnds, event);
      assert.equal(hook?.onFailure, turnEnds || event === 'SessionStart' ? undefined : 'block', event);
    }
  });
});

describe('the checks reject', () => {
  test('a weaker sandbox', () => rejects(sandboxSwitches, final, {
    'the sandbox off': (s) => void (sandbox(s).enabled = false),
    'no sandbox at all': (s) => void delete s.sandbox,
    'commands outside the sandbox': (s) => void (sandbox(s).allowUnsandboxedCommands = true),
    'starting without a sandbox': (s) => void delete sandbox(s).failIfUnavailable,
    'excluded commands': (s) => void (sandbox(s).excludedCommands = ['docker *']),
    'the weaker nested sandbox': (s) => void (sandbox(s).enableWeakerNestedSandbox = true),
    'credentials shown again': (s) => void (sandbox(s).credentials = { preset: 'none' }),
  }));

  test('a wider network', () => {
    rejects(sandboxNetwork, final, {
      'another host': network({ allowedDomains: ['example.invalid'] }),
      'a list that is not a list': network({ allowedDomains: 'example.invalid' }),
      'local binding': network({ allowLocalBinding: true }),
      'one Unix socket': network({ allowUnixSockets: ['/var/run/docker.sock'] }),
      'every Unix socket': network({ allowAllUnixSockets: true }),
      'an HTTP proxy': network({ httpProxyPort: 8080 }),
      'a SOCKS proxy': network({ socksProxyPort: 1080 }),
      'TLS read by the proxy': network({ tlsTerminate: {} }),
      'Mach services': network({ allowMachLookup: ['x'] }),
      'prompts for unknown hosts': network({ strictAllowlist: false }),
      'an option nobody knows': network({ allowEverything: true }),
      'no object': (s) => void (sandbox(s).network = true),
    });
    const stricter = structuredClone(final);
    network({ deniedDomains: ['example.invalid'], allowLocalBinding: false, allowedDomains: [] })(stricter);
    noProblems(sandboxNetwork(stricter));
  });

  test('wider file access', () => {
    rejects(sandboxFiles, final, {
      'a lost denyWrite': (s) => void files(s).denyWrite?.pop(),
      'a lost denyRead': (s) => void files(s).denyRead?.shift(),
      'another allowWrite': (s) => void files(s).allowWrite?.push('~/**'),
      'allowRead': (s) => void (files(s).allowRead = ['~/.ssh/**']),
      'no file rules': (s) => void delete sandbox(s).filesystem,
    });
    const stricter = structuredClone(final);
    files(stricter).denyRead?.push('~/more/**');
    noProblems(sandboxFiles(stricter));
  });

  test('wider permissions', () => {
    rejects(permissionRules, final, {
      'a lost deny rule': (s) => void permissions(s).deny.splice(3, 1),
      'an allow rule': (s) => void (permissions(s).allow = ['Bash(pnpm add:*)']),
      'another folder': (s) => void (permissions(s).additionalDirectories = ['/']),
      'another mode': (s) => void (permissions(s).defaultMode = 'acceptEdits'),
      'bypass mode': (s) => void (permissions(s).defaultMode = 'bypassPermissions'),
      'no mode': (s) => void delete permissions(s).defaultMode,
      'an unknown key': (s) => void (permissions(s).trustEverything = true),
    });
    const stricter = structuredClone(final);
    permissions(stricter).deny.push('WebFetch');
    permissions(stricter).ask = ['Bash(git push:*)'];
    noProblems(permissionRules(stricter));
    rejects(bypassDisabled, final, { 'bypass mode allowed': (s) => void delete permissions(s).disableBypassPermissionsMode });
  });

  test('keys that turn the guard off, start servers or load plugins', () => rejects(topLevelKeys, final, {
    'hooks off': (s) => void (s.disableAllHooks = true),
    'every MCP server': (s) => void (s.enableAllProjectMcpServers = true),
    'one MCP server': (s) => void (s.enabledMcpjsonServers = ['x']),
    'an MCP list': (s) => void (s.allowedMcpServers = [{}]),
    'a plugin': (s) => void (s.enabledPlugins = { 'x@y': true }),
    'a marketplace': (s) => void (s.extraKnownMarketplaces = { x: {} }),
    'a program for the API key': (s) => void (s.apiKeyHelper = './x.sh'),
    'a status line program': (s) => void (s.statusLine = { type: 'command', command: './x.sh' }),
    'a fallback model': (s) => void (s.fallbackModel = ['default']),
    'a model for the session': (s) => void (s.model = 'opus'),
  }));

  test('a silent change of model', () => rejects(modelSwitch, final, {
    'switched on': (s) => void (s.switchModelsOnFlag = true),
    'left out, which means on': (s) => void delete s.switchModelsOnFlag,
    'a text': (s) => void (s.switchModelsOnFlag = 'false'),
  }));

  test('changed hook entries', () => {
    for (const event of Object.keys(BASELINE.settings.hooks)) {
      const first = (s: Json): HookEntry | undefined => hooks(s)[event]?.[0];
      rejects(hookEntry(event), final, {
        'no entry': (s) => void delete hooks(s)[event],
        'an empty entry': (s) => void (hooks(s)[event] = []),
        'another command': (s) => void Object.assign(first(s)?.hooks[0] ?? {}, { command: 'true' }),
        'another timeout': (s) => void Object.assign(first(s)?.hooks[0] ?? {}, { timeout: 1 }),
        'a narrower matcher': (s) => void Object.assign(first(s) ?? {}, { matcher: 'Bash' }),
        'in the background': (s) => void Object.assign(first(s)?.hooks[0] ?? {}, { async: true }),
        'a second hook': (s) => void hooks(s)[event]?.push({ hooks: [{ type: 'command', command: 'true', timeout: 1 }] }),
      });
    }
    rejects(hookEntry('PreToolUse'), final, { 'failures let the call through': (s) => void delete hooks(s).PreToolUse?.[0]?.hooks[0]?.onFailure });
  });

  test('a hook that answers for Manuel, and any other hook', () => rejects(noOtherHooks, final, {
    'PermissionRequest': (s) => void (hooks(s).PermissionRequest = []),
    'UserPromptSubmit': (s) => void (hooks(s).UserPromptSubmit = []),
  }));

  test('other variables', () => rejects(variables, final, {
    'PATH': (s) => void (env(s).PATH = '/tmp'),
    'NODE_OPTIONS': (s) => void (env(s).NODE_OPTIONS = '--require=/tmp/x.js'),
    'another token folder': (s) => void (env(s).GH_CONFIG_DIR = '/home/x/.config/gh'),
    'another author': (s) => void (env(s).GIT_AUTHOR_NAME = 'Someone'),
    'one that is gone': (s) => void delete env(s).GH_CONFIG_DIR,
  }));

  test('worktrees from another base', () => rejects(worktrees, final, {
    'fresh': (s) => void (s.worktree = { baseRef: 'fresh' }),
    'no setting': (s) => void delete s.worktree,
  }));
});
