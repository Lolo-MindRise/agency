// Every tool the guard knows, and what it does with a call of each. A tool that is not here asks,
// whatever its input looks like: the second independent review found that Monitor ran any command
// unread, because the guard only looked at the tool named Bash (F1). Adding a tool here means that
// somebody has looked at what it can do; tests/guard/tools.test.ts lists the ones that pass.
//
// The names come from code.claude.com/docs/en/tools-reference and from live sessions (2026-12-30).
const READ = { does: 'read', notCompared: true };
const EDIT = { does: 'edit' };
const PASS = { does: 'pass' };
const WAITS = { does: 'pass', notCompared: true };
const AGENT = { does: 'agent', notCompared: true };
const asks = (why) => ({ does: 'ask', why });
const CODE = asks('it runs code that the guard does not read');
const SCHEDULE = asks('it schedules work for later, when nobody may be looking');
const CLOUD = asks('it starts or steers agents in the cloud, where this guard does not run');
const PUBLISH = asks('it sends content out of this machine');
const EXTEND = asks('it can change which plugins, skills or connectors Claude Code loads');
export const TOOLS = new Map([
    ['Bash', { does: 'shell' }],
    ['Monitor', { does: 'shell', background: true }],
    ['Read', READ],
    ['Glob', READ],
    ['Grep', READ],
    ['LS', READ],
    ['NotebookRead', READ],
    ['Write', EDIT],
    ['Edit', EDIT],
    ['MultiEdit', EDIT],
    ['NotebookEdit', EDIT],
    ['Agent', AGENT],
    ['Task', AGENT],
    ['AskUserQuestion', WAITS],
    ['EnterPlanMode', WAITS],
    ['ExitPlanMode', WAITS],
    ['CronDelete', PASS],
    ['CronList', PASS],
    ['EndConversation', PASS],
    ['EnterWorktree', PASS],
    ['ListAgents', PASS],
    ['ListConnectors', PASS],
    ['ListMcpResourcesTool', PASS],
    ['ListPlugins', PASS],
    ['ListSkills', PASS],
    ['LSP', PASS],
    ['McpTaskCheck', PASS],
    ['PushNotification', PASS],
    ['ReadMcpResourceDirTool', PASS],
    ['ReadMcpResourceTool', PASS],
    ['ReadNotifications', PASS],
    ['ReportFindings', PASS],
    ['SearchMcpRegistry', PASS],
    ['SearchPlugins', PASS],
    ['SearchSkills', PASS],
    ['Skill', PASS],
    ['SubagentHandback', PASS],
    ['TaskCreate', PASS],
    ['TaskGet', PASS],
    ['TaskList', PASS],
    ['TaskOutput', PASS],
    ['TaskStop', PASS],
    ['TaskUpdate', PASS],
    ['TodoWrite', PASS],
    ['ToolSearch', PASS],
    ['WaitForMcpServers', PASS],
    ['WebFetch', PASS],
    ['WebSearch', PASS],
    ['PowerShell', CODE],
    ['REPL', CODE],
    ['Workflow', asks('its script starts agents, and the guard does not read it')],
    ['RemoteTrigger', CLOUD],
    ['CodeHost', asks('it acts on the code host, and the guard only reads gh and git')],
    ['SendMessage', asks('it can reach another session, which may have other permissions and no guard')],
    ['CronCreate', SCHEDULE],
    ['ScheduleWakeup', SCHEDULE],
    ['ExitWorktree', asks('it can delete a worktree with work that is not committed')],
    ['Artifact', PUBLISH],
    ['ArtifactCheck', PUBLISH],
    ['ArtifactComments', PUBLISH],
    ['ArtifactData', PUBLISH],
    ['PublishPlugin', PUBLISH],
    ['SavePlugin', PUBLISH],
    ['SendFeedback', PUBLISH],
    ['SendUserFile', PUBLISH],
    ['ShareOnboardingGuide', PUBLISH],
    ['McpEvents', asks('it lets an MCP server start work here')],
    ['propose_skills', EXTEND],
    ['SuggestConnectors', EXTEND],
    ['SuggestPluginInstall', EXTEND],
    ['SuggestSkills', EXTEND],
]);
const UNKNOWN = asks('it is not in the guard\'s table of tools (core/hooks/guard/tools.ts), so nobody has looked at what it can do');
export function toolInfo(name) {
    return TOOLS.get(name) ?? UNKNOWN;
}
