// Runs every rule on one tool call and collects their findings.
import { isAbsolute, normalize, resolve } from 'node:path';
import { TOKEN_DIRS_LABEL } from '../ghpaths.ts';
import { analyzeBash } from '../shell/analyze.ts';
import { targetsOf } from '../shell/effects.ts';
import { PM_NAMES } from '../shell/pm.ts';
import { toolInfo } from '../tools.ts';
import { checkClaude } from './claude.ts';
import { add, type RuleCtx } from './context.ts';
import { checkEdit } from './edits.ts';
import { checkTarget, checkToolPath } from './files.ts';
import { checkGit } from './git.ts';
import { checkGh, checkHttp, checkMcp, checkSecrets, isSecretPath } from './github.ts';
import { checkInstalls } from './installs.ts';
import { checkAlias, checkEnv, checkPackages } from './packages.ts';
import { checkPatch } from './patch.ts';
import { checkTokenListing, checkTokenPath, mentionsTokenPath, toolTokenPath } from './tokenpath.ts';
import { checkPackageRuns, checkProtected, isAllowedScript, protectedSet } from './protected.ts';

function toolPath(input: Record<string, unknown>, ctx: RuleCtx): string | null {
  const raw = input.file_path ?? input.notebook_path ?? input.path;
  if (typeof raw !== 'string' || raw === '') return null;
  return isAbsolute(raw) ? normalize(raw) : resolve(ctx.cwd, raw);
}

/** The file an edit tool writes, or null for any other tool. */
export function editedPath(tool: string, input: Record<string, unknown>, ctx: RuleCtx): string | null {
  return toolInfo(tool).does === 'edit' ? toolPath(input, ctx) : null;
}

export function runRules(tool: string, input: Record<string, unknown>, ctx: RuleCtx): void {
  judge(tool, input, ctx);
  // The rules above may have read a failed git call as "no repository" or "nothing to lose".
  if (ctx.git.failure !== null) {
    add(ctx, 'G-R2-opaque', 'ask', `the guard's own git call gave no answer (${ctx.git.failure}), so it cannot tell which branch or files this reaches.`);
  }
}

/** What the table of tools says about this one decides which rules run. A tool that is not in it asks. */
function judge(tool: string, input: Record<string, unknown>, ctx: RuleCtx): void {
  const info = toolInfo(tool);
  const ask = (why: string): void => add(ctx, 'G-R2-tool', 'ask', `${tool}: ${why}; this needs Manuel.`);
  if (info.does !== 'shell') {
    const raw = toolTokenPath(tool, input, ctx.env.home, ctx.cwd);
    if (raw !== null) {
      add(ctx, 'G-R1-gh-token-path', 'ask', `${tool} on ${raw}: ${TOKEN_DIRS_LABEL} hold gh tokens, and agents never read tokens.`);
    }
  }
  switch (info.does) {
    case 'shell':
      // Monitor can open a WebSocket instead of running a command.
      if (input.ws !== undefined) ask('it opens a WebSocket, and the guard cannot see what comes in or goes out');
      shell(tool, input, ctx);
      return;
    case 'edit': {
      const path = toolPath(input, ctx);
      if (path === null) return;
      checkToolPath(tool, path, ctx);
      checkEdit(tool, input, path, ctx);
      return;
    }
    case 'read': {
      const path = toolPath(input, ctx);
      if (path !== null && isSecretPath(path, ctx)) {
        add(ctx, 'G-R1-credentials', 'deny', `${tool} on ${path}: that file holds credentials; agents never read tokens.`);
      }
      return;
    }
    case 'agent':
      if (input.isolation !== undefined && input.isolation !== 'worktree') {
        ask(`isolation ${JSON.stringify(input.isolation)} runs the agent where this guard may not see its calls`);
      }
      return;
    case 'pass':
      return;
    case 'ask':
      if (tool.startsWith('mcp__')) checkMcp(tool, input, ctx);
      ask(info.why ?? 'the guard does not read what it does');
      return;
  }
}

/** The rules for a shell command, for every tool that runs one. */
function shell(tool: string, input: Record<string, unknown>, ctx: RuleCtx): void {
  for (const [k, v] of Object.entries(input)) {
    if (k.toLowerCase() === 'dangerouslydisablesandbox' && v !== false && v !== undefined) {
      add(ctx, 'G-R2-unsandboxed', 'deny', `this asks to run ${tool} outside the sandbox; commands always run sandboxed. If the sandbox blocks something, stop and report it.`);
    }
  }
  const command = input.command;
  if (typeof command !== 'string') return;
  const prot = protectedSet(ctx.config, ctx.env.projectDir, ctx.env.home, ctx.git);
  const hints = [
    ...ctx.config.protectedCommands.map((c) => (c.kind === 'node-script' ? c.path : c.script)),
  ];
  if (mentionsTokenPath(command)) {
    add(ctx, 'G-R1-gh-token-path', 'ask', `the command mentions a gh token folder (${TOKEN_DIRS_LABEL}) or hosts.yml; agents never read tokens.`);
  }
  const a = analyzeBash(command, ctx.cwd, ctx.env.home, ctx.env.projectDir, ctx.git, hints, (path, args, options) => isAllowedScript(path, args, options, prot, ctx));
  ctx.out.push(...a.findings);
  const runsPm = a.cmds.some((c) => c.name !== null && PM_NAMES.has(c.name));
  for (const cmd of a.cmds) {
    checkEnv(cmd, runsPm, ctx);
    checkAlias(cmd, ctx);
    checkSecrets(cmd, ctx);
    checkTokenPath(cmd, ctx);
    checkGit(cmd, a, ctx);
    checkGh(cmd, a, ctx);
    checkHttp(cmd, ctx);
    checkPackages(cmd, ctx);
    checkProtected(cmd, prot, ctx);
    checkClaude(cmd, ctx);
    for (const t of targetsOf(cmd)) checkTarget(t, cmd, ctx);
    checkPatch(cmd, a, ctx);
  }
  checkTokenListing(a, ctx);
  checkPackageRuns(a, prot, ctx);
  checkInstalls(a, ctx);
}
