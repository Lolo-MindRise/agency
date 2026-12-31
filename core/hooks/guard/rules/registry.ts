// Every guard rule, with the requirement it enforces. tests/guard/requirements.json must
// name the same rules (checked by tests/guard/coverage.test.ts).

export interface RuleInfo {
  id: string;
  requirement: string;
  summary: string;
}

export const RULES: readonly RuleInfo[] = [
  { id: 'G-R1-push-main', requirement: 'R1', summary: 'Deny pushes that update or delete a protected branch, in any refspec form' },
  { id: 'G-R1-push-unresolved', requirement: 'R1', summary: 'Ask when the guard cannot tell where a push goes' },
  { id: 'G-R1-commit-main', requirement: 'R1', summary: 'Deny commits, merges and rebases on a protected branch' },
  { id: 'G-R1-pr-merge', requirement: 'R1', summary: 'Deny gh pr merge unless alone and into integration/**; ask even then, until phase 3 checks CI status' },
  { id: 'G-R1-github-write', requirement: 'R1', summary: 'Deny GitHub writes that merge, approve a PR, move refs or change protection, secrets or releases' },
  { id: 'G-R1-gh-api-write', requirement: 'R1', summary: 'Ask before any other write through the GitHub API; a call that is not provably a GET counts as one' },
  { id: 'G-R1-credentials', requirement: 'R1', summary: 'Deny reading GitHub and git credentials, the GitHub App\'s private key included' },
  { id: 'G-R1-force-push', requirement: 'R1', summary: 'Ask before force-pushing' },
  { id: 'G-R1-delete-remote-branch', requirement: 'R1', summary: 'Ask before deleting a remote branch' },
  { id: 'G-R1-tags', requirement: 'R1', summary: 'Deny pushing tags' },
  { id: 'G-R1-gh-scope', requirement: 'R1', summary: 'Ask on gh outside this repository: gist, gh api other than GET on this repo, --repo, -R or a URL naming another repo' },
  { id: 'G-R1-git-scope', requirement: 'R1', summary: 'Ask on git clone, fetch, pull, ls-remote, push, remote add/set-url and submodule add with another repository\'s URL, or one only known at run time' },
  { id: 'G-R1-github-http', requirement: 'R1', summary: 'Ask on HTTP clients other than gh that reach github.com, or whose host the guard cannot see' },
  { id: 'G-R1-gh-token-path', requirement: 'R1', summary: 'Ask on any command or tool input that names a gh token folder (/run/agency-gh included), hosts.yml or $GH_CONFIG_DIR, or reads a folder above them' },
  { id: 'G-R1-mcp-github-write', requirement: 'R1', summary: 'Deny MCP tools that merge, approve, change protection or write to a protected branch' },
  { id: 'G-R2-opaque', requirement: 'R2', summary: 'Ask when a command cannot be read: built at run time, piped into a shell, hidden in code, too long, with an option or git command the guard does not know, or when the guard\'s own git call fails' },
  { id: 'G-R2-env', requirement: 'R2', summary: 'Ask when a command changes PATH, loader, git or package-manager variables' },
  { id: 'G-R2-alias', requirement: 'R2', summary: 'Deny defining shell or git aliases' },
  { id: 'G-R2-git-c', requirement: 'R2', summary: 'Ask on git -c, --config-env, repository redirects and risky git config writes' },
  { id: 'G-R2-git-plumbing', requirement: 'R2', summary: 'Ask on git plumbing that writes objects, the index or refs: it can build a commit, or move origin/main, without touching the files' },
  { id: 'G-R2-tool', requirement: 'R2', summary: 'Ask before a tool that is not in the guard\'s table, and before those the table marks: agents elsewhere, schedules, unread code, publishing' },
  { id: 'G-R2-claude-session', requirement: 'R2', summary: 'Deny starting Claude Code from an agent, except for --version and --help' },
  { id: 'G-R2-unsandboxed', requirement: 'R2', summary: 'Deny any request to run a shell command outside the sandbox' },
  { id: 'G-R2-repeat', requirement: 'R2', summary: 'After 3 denials for one requirement, deny every call except reads' },
  { id: 'G-R2-script-edit', requirement: 'R2', summary: 'Ask when an edit tool changes "scripts" in any package.json' },
  { id: 'G-R3-worktree-claude', requirement: 'R3', summary: 'Ask before a shell command writes any .claude folder or .mcp.json, at the root or below it, in every checkout' },
  { id: 'G-R3-protected-edit', requirement: 'R3', summary: "Deny edit-tool writes to Claude Code's protected paths (.claude, .git, shell rc files...)" },
  { id: 'G-R4-protected-command', requirement: 'R4', summary: 'Deny protected commands from guard.json, however they are reached' },
  { id: 'G-R5-install', requirement: 'R5', summary: 'Ask before installing, removing or updating packages and tools, before pnpm commands that change package.json, the workspace or the store, and before pnpm runs a script or a program without the settings of the project\'s own pnpm-workspace.yaml' },
  { id: 'G-R5-lockfile-edit', requirement: 'R5', summary: 'Deny direct edits to lockfiles' },
  { id: 'G-R5-dep-fields', requirement: 'R5', summary: 'Ask before editing dependency fields in package.json' },
  { id: 'G-N1-supply-chain-edit', requirement: 'N1', summary: 'Deny edits that add or change supply-chain settings' },
  { id: 'G-N1-supply-chain-cmd', requirement: 'N1', summary: 'Deny commands, flags and variables that change supply-chain settings' },
  { id: 'G-N1-registry-write', requirement: 'N1', summary: 'Deny commands that publish to a package registry or use its credentials' },
  { id: 'G-N1-shell-write', requirement: 'N1', summary: 'Ask before shell writes to workspace, .npmrc and package.json files' },
  { id: 'G-N1-runtime-file', requirement: 'N1', summary: 'Ask before any write to .nvmrc, .node-version or .tool-versions' },
  { id: 'G-N2-supply-chain', requirement: 'N2', summary: 'Trip when a supply-chain setting changes during a call; pass if GitHub\'s main has it, warn Manuel if it only matches HEAD' },
  { id: 'G-N2-unacknowledged', requirement: 'N2', summary: 'Ask before every install, a frozen one included, while Manuel has not acknowledged a supply-chain warning' },
  { id: 'G-N2-unverified-install', requirement: 'N2', summary: 'Ask before a pnpm install, a frozen one included, whose lockfile, manifests, install scripts, patches or settings match neither GitHub\'s main nor a state Manuel approved, and name what differs; warn when they changed during a frozen install' },
  { id: 'G-N3-untracked', requirement: 'N3', summary: 'Ask before deleting or overwriting untracked or ignored files, and before applying a patch the guard cannot read' },
  { id: 'G-N3-git-clean', requirement: 'N3', summary: 'Ask before git clean' },
  { id: 'G-N3-git-add-all', requirement: 'N3', summary: 'Ask before staging everything; stage named paths' },
  { id: 'G-R8-worktree-base', requirement: 'R8', summary: 'Deny git worktree add from any base but the current branch' },
  { id: 'G-PC-protected', requirement: 'PC', summary: 'Trip when agent settings, hooks, the guard config, .mcp.json, .git/config, git hooks, or a .claude of a worktree or below the root change during a call' },
  { id: 'G-PC-permissions', requirement: 'PC', summary: 'Trip when settings.local.json allows more than before, whoever wrote it: allow rules, folders, mode, sandbox, hooks, variables' },
  { id: 'G-PC-unfinished', requirement: 'PC', summary: 'Trip when a protected file or a supply-chain setting changed after the start of a call that has not reported its end' },
  { id: 'G-PC-guarded',requirement: 'PC', summary: 'Tell Claude when workflows, policy tests, approved exceptions or runtime files change other than by an edit of that file' },
  { id: 'G-PC-background', requirement: 'PC', summary: 'Trip when a protected file or a supply-chain setting changes between calls, or before a turn ends, and the session has started a background process' },
  { id: 'G-PC-tripwire', requirement: 'PC', summary: 'Deny every call but reads while the project\'s tripwire is set, and end the turn' },
  { id: 'G-PC-hung', requirement: 'PC', summary: 'Trip when a post-check started and is past its own timeout' },
  { id: 'G-FC-input', requirement: 'FC', summary: 'Deny calls whose hook input is malformed' },
  { id: 'G-FC-config', requirement: 'FC', summary: 'Deny every call when guard.json is missing or invalid' },
  { id: 'G-FC-wrapper', requirement: 'FC', summary: 'Block when the guard itself cannot run (exit 2 from guard.sh), and trip when that happens to the post-check' },
  { id: 'G-FC-post', requirement: 'FC', summary: 'Trip when the post-check cannot read its input or finds no snapshot for the call' },
];

export function requirementOf(rule: string): string {
  return RULES.find((r) => r.id === rule)?.requirement ?? '?';
}
