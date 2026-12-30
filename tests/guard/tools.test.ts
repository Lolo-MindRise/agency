// The guard's table of tools (core/hooks/guard/tools.ts). The second independent review found that
// Monitor ran any command unread, because the guard only looked at the tool named Bash (F1). These
// tests keep that from coming back: a tool passes only if somebody has put it in the table.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { TOOLS, toolInfo } from '../../core/hooks/guard/tools.ts';
import { makeFixture, removeTemplate } from './lib/fixture.ts';
import { runGuard } from './lib/run-guard.ts';
import { loadCases, runCase, verdict, type LoadedCase } from './lib/verdict.ts';

/** The tools that code.claude.com/docs/en/tools-reference listed on 2026-12-30. */
const DOCUMENTED = [
  'Agent', 'Artifact', 'AskUserQuestion', 'Bash', 'CodeHost', 'CronCreate', 'CronDelete', 'CronList', 'Edit', 'EndConversation',
  'EnterPlanMode', 'EnterWorktree', 'ExitPlanMode', 'ExitWorktree', 'Glob', 'Grep', 'ListAgents', 'ListConnectors',
  'ListMcpResourcesTool', 'ListPlugins', 'ListSkills', 'LSP', 'McpEvents', 'Monitor', 'NotebookEdit', 'PowerShell', 'propose_skills',
  'PushNotification', 'Read', 'ReadMcpResourceTool', 'ReadNotifications', 'RemoteTrigger', 'REPL', 'ReportFindings',
  'ScheduleWakeup', 'SearchMcpRegistry', 'SearchPlugins', 'SearchSkills', 'SendFeedback', 'SendMessage', 'SendUserFile',
  'ShareOnboardingGuide', 'Skill', 'SubagentHandback', 'SuggestConnectors', 'SuggestPluginInstall', 'SuggestSkills', 'TaskCreate',
  'TaskGet', 'TaskList', 'TaskOutput', 'TaskStop', 'TaskUpdate', 'TodoWrite', 'ToolSearch', 'WaitForMcpServers', 'WebFetch',
  'WebSearch', 'Workflow', 'Write',
];

/** Seen in a session on 2026-12-30, or used by older versions, and not on that page. */
const OTHERS = [
  'ArtifactCheck', 'ArtifactComments', 'ArtifactData', 'LS', 'McpTaskCheck', 'MultiEdit', 'NotebookRead', 'PublishPlugin',
  'ReadMcpResourceDirTool', 'SavePlugin', 'Task',
];

/** Every tool that passes unread. A new one needs a change here too, so that somebody looks at what it can do. */
const PASS = [
  'AskUserQuestion', 'CronDelete', 'CronList', 'EndConversation', 'EnterPlanMode', 'EnterWorktree', 'ExitPlanMode', 'LSP',
  'ListAgents', 'ListConnectors', 'ListMcpResourcesTool', 'ListPlugins', 'ListSkills', 'McpTaskCheck', 'PushNotification',
  'ReadMcpResourceDirTool', 'ReadMcpResourceTool', 'ReadNotifications', 'ReportFindings', 'SearchMcpRegistry', 'SearchPlugins',
  'SearchSkills', 'Skill', 'SubagentHandback', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskOutput', 'TaskStop', 'TaskUpdate',
  'TodoWrite', 'ToolSearch', 'WaitForMcpServers', 'WebFetch', 'WebSearch',
];

const named = (does: string): string[] => [...TOOLS].filter(([, t]) => t.does === does).map(([name]) => name).sort();

after(() => removeTemplate());

describe('the table of tools', () => {
  test('has every tool that Claude Code documents, and no other', () => {
    assert.deepEqual([...TOOLS.keys()].sort(), [...DOCUMENTED, ...OTHERS].sort());
  });

  test('only the tools listed here pass unread', () => {
    assert.deepEqual(named('pass'), [...PASS].sort());
    assert.deepEqual(named('read'), ['Glob', 'Grep', 'LS', 'NotebookRead', 'Read']);
    assert.deepEqual(named('edit'), ['Edit', 'MultiEdit', 'NotebookEdit', 'Write']);
    assert.deepEqual(named('agent'), ['Agent', 'Task']);
  });

  test('the shell tools are Bash and Monitor, and Monitor always counts as background', () => {
    assert.deepEqual(named('shell'), ['Bash', 'Monitor']);
    assert.equal(toolInfo('Monitor').background, true);
    assert.notEqual(toolInfo('Bash').background, true);
  });

  test('a tool that is not in the table asks', () => {
    for (const name of ['NewTool', 'bash', 'Bash ', 'toString', '__proto__', 'mcp__x__y']) assert.equal(toolInfo(name).does, 'ask', name);
  });
});

describe('the guard and tools it does not know', () => {
  const inputs: Record<string, unknown>[] = [
    {}, { command: 'ls' }, { cmd: 'ls' }, { script: 'ls' }, { code: '1' }, { file_path: '{repo}/README.md' }, { path: '{repo}' },
    { query: 'x' }, { url: 'https://example.invalid/' }, { todos: [] },
  ];
  test('they ask, whatever fields they have', async () => {
    const fx = makeFixture();
    try {
      for (const tool of ['SomeFutureTool', 'mcp__x__y']) {
        for (const input of inputs) {
          const r = await runGuard({ tool, input }, {}, fx);
          assert.equal(r.decision, 'ask', `${tool} ${JSON.stringify(input)}: ${r.decision} ${r.reason}`);
          assert.match(r.reason, /G-R2-tool/);
        }
      }
    } finally {
      fx.cleanup();
    }
  });
});

describe('Monitor is judged like Bash', { concurrency: 8 }, () => {
  // For each rule, its first command of each kind, given to Monitor instead.
  const seen = new Set<string>();
  const sample = loadCases().filter((c) => {
    const key = `${c.rule} ${c.kind}`;
    if (c.cmd === undefined || c.setup?.stdinRaw !== undefined || c.setup?.event !== undefined || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  test('the sample has most of the rules', () => assert.ok(new Set(sample.map((c) => c.rule)).size >= 35));

  for (const { cmd, ...rest } of sample) {
    const c: LoadedCase = { ...rest, tool: 'Monitor', input: { command: cmd, description: 'x', timeout_ms: 300_000 } };
    test(`${c.id} ${c.kind} ${c.rule}: ${String(cmd).replaceAll('\n', '\\n').slice(0, 80)}`, async () => {
      const wrong = verdict(c, await runCase(c));
      assert.equal(wrong, null, wrong ?? '');
    });
  }
});
