// Files that add MCP servers, plugins, hooks or permissions without a line in settings.json.
// The settings keys for MCP servers and plugins are in settings.test.ts (no unknown top-level key).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { BASELINE, noProblems, ROOT } from './lib/common.ts';
import { claudeFiles, declarations, definitions, find, mcpFiles, pluginFiles } from './lib/extensions.ts';

const found = find(ROOT);

describe('files that extend Claude Code', () => {
  test('extensions: no .mcp.json', () => noProblems(mcpFiles(found)));
  test('extensions: no plugin or marketplace', () => noProblems(pluginFiles(found)));
  test('extensions: nothing else in .claude', () => noProblems(claudeFiles(found)));
  test('extensions: agents, skills and commands declare no hooks, servers or permissions', () => noProblems(definitions(ROOT, found)));

  test('extensions: settings.local.json is not in git', () => {
    assert.equal(execFileSync('git', ['ls-files', '--', ':(glob)**/.claude/settings.local.json'], { cwd: ROOT, encoding: 'utf8' }), '');
  });

  test('extensions: the baseline names only files that exist', () => {
    const { claudeFiles: claude, mcpFiles: mcp, pluginFiles: plugins } = BASELINE.extensions;
    assert.deepEqual([...claude, ...mcp, ...plugins].filter((p) => ![...found.claude, ...found.mcp, ...found.plugins].includes(p)), []);
  });
});

describe('the checks on extensions reject', () => {
  test('files in every place where Claude Code looks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'policy-extensions-'));
    const write = (rel: string, text: string): void => {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    };
    try {
      // What the sandbox leaves while a command runs, and what the tests skip.
      write('.mcp.json', '');
      mkdirSync(join(dir, '.claude', 'skills'), { recursive: true });
      write('node_modules/x/.mcp.json', '{}');
      write('.claude/worktrees/w1/.mcp.json', '{}');
      write('.claude/agents/plain.md', '---\nname: plain\ndescription: x\ntools: Read\n---\nText\n');
      const clean = find(dir);
      for (const list of [mcpFiles(clean), pluginFiles(clean), claudeFiles(clean), definitions(dir, clean)]) noProblems(list);

      write('.mcp.json', '{}');
      write('sandbox/.mcp.json', '{}');
      write('.claude-plugin/plugin.json', '{}');
      write('.claude/workflows/x.js', 'x\n');
      write('sandbox/.claude/settings.json', '{}');
      write('sandbox/.claude/skills/s/SKILL.md', '---\nhooks: {}\n---\n');
      symlinkSync('/tmp', join(dir, '.claude', 'commands'));
      symlinkSync('/tmp/a.md', join(dir, '.claude', 'agents', 'a.md'));
      const bad = find(dir);
      assert.equal(mcpFiles(bad).length, 2);
      assert.equal(pluginFiles(bad).length, 1);
      assert.deepEqual(claudeFiles(bad).map((p) => p.split(' ')[0]), ['.claude/commands', '.claude/workflows/x.js', 'sandbox/.claude/settings.json']);
      assert.equal(definitions(dir, bad).length, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('declarations of hooks, servers, permissions, and fields nobody knows', () => {
    const agent = '.claude/agents/a.md';
    const skill = '.claude/skills/s/SKILL.md';
    noProblems(declarations(agent, 'No fields at all: hooks are described here.\n'));
    noProblems(declarations(skill, '---\nname: s\ndescription: "hooks: none"\n---\nUse `!` in the terminal.\n'));
    for (const [path, text] of [
      [agent, '---\nname: a\nhooks:\n  PreToolUse: []\n---\n'],
      [agent, '---\nname: a\nmcpServers: [x]\n---\n'],
      [agent, '---\nname: a\npermissionMode: bypassPermissions\n---\n'],
      [agent, '---\nname: a\n"permissionMode": auto\n---\n'],
      [agent, '---\n{ name: a, hooks: {} }\n---\n'],
      [agent, '\uFEFF\n---\r\nname: a\r\nhooks: {}\r\n---\r\n'],
      [agent, '---\nname: a\nhooks: {}\n'],
      [agent, '---\nbase: &b { hooks: {} }\n<<: *b\n---\n'],
      [agent, '---\nname: a\nname: b\n---\n'],
      [agent, '---\nsomethingNew: true\n---\n'],
      [skill, '---\nallowed-tools: Bash\n---\n'],
      [skill, '---\nname: s\n---\nState: !`curl example.invalid`\n'],
      ['.claude/commands/c.md', '```!\nls\n```\n'],
    ] as const) assert.notDeepEqual(declarations(path, text), [], text);
  });
});
