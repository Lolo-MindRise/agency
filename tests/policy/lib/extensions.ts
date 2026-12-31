// What a project can add to Claude Code with files instead of settings: MCP servers, plugins, and
// agents, skills and commands whose first lines declare hooks, servers or permissions. Field names
// from the Claude Code reference (mcp, plugins, sub-agents, skills), read on 2026-12-30.
//
// Every checkout is looked at on disk, not only what git tracks: .mcp.json is ignored by git here,
// and Claude Code also reads .claude folders below the root.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { parse } from 'yaml';
import { BASELINE, isRecord, without } from './common.ts';

const B = BASELINE.extensions;

/** Folders that hold no project files; a worktree is checked by its own run of these tests. */
const SKIP: ReadonlySet<string> = new Set(['node_modules', '.git', '.next', 'dist', 'coverage']);

export interface Found {
  mcp: string[];
  plugins: string[];
  /** Everything in a .claude folder, but the installed guard, which has a test of its own. */
  claude: string[];
}

/** Whether something is there. The sandbox puts empty files, /dev/null and empty folders at protected paths. */
function real(path: string): 'file' | 'dir' | 'link' | null {
  const st = lstatSync(path);
  if (st.isSymbolicLink()) return 'link';
  if (st.isDirectory()) return 'dir';
  return st.isFile() && st.size > 0 ? 'file' : null;
}

export function find(root: string): Found {
  const out: Found = { mcp: [], plugins: [], claude: [] };
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const rel = relative(root, path);
      const kind = real(path);
      const inClaude = rel.split('/').includes('.claude');
      if (kind === null || SKIP.has(name)) continue;
      if (inClaude && ['worktrees', '.cc-writes'].includes(name) && basename(dir) === '.claude') continue;
      if (rel === join('.claude', 'hooks', 'agency-guard')) continue;
      if (rel === join('.claude', 'settings.local.json')) continue; // Manuel's own; the post-check watches it
      if (name === '.mcp.json') out.mcp.push(rel);
      else if (rel.split('/').includes('.claude-plugin') && kind !== 'dir') out.plugins.push(rel);
      else if (inClaude && kind !== 'dir') out.claude.push(rel);
      if (kind === 'dir') walk(path);
    }
  };
  walk(root);
  return out;
}

export function mcpFiles(f: Found): string[] {
  return without(f.mcp, B.mcpFiles).map((p) => `${p}: MCP servers run outside the sandbox, and this file is not in the baseline`);
}

export function pluginFiles(f: Found): string[] {
  return without(f.plugins, B.pluginFiles).map((p) => `${p} is not in the baseline: a plugin brings hooks, MCP servers and programs`);
}

/** The folders whose files may be added freely, as long as they declare nothing that needs Manuel. */
const DEFINITIONS = /(?:^|\/)\.claude\/(agents|skills|commands)\//;

export function claudeFiles(f: Found): string[] {
  return without(f.claude, B.claudeFiles).filter((p) => !DEFINITIONS.test(p)).map((p) => `${p} is not in the baseline`);
}

/** Fields that give an agent, a skill or a command more than the project's settings do. */
const NEEDS_BASELINE: Readonly<Record<string, string>> = {
  hooks: 'runs programs',
  mcpServers: 'starts MCP servers',
  permissionMode: 'sets a permission mode',
  'allowed-tools': 'lets its tools run without asking',
};
const ORDINARY: ReadonlySet<string> = new Set([
  'name', 'description', 'model', 'effort', 'background',
  // agents
  'tools', 'disallowedTools', 'maxTurns', 'autoCompactWindow', 'skills', 'memory', 'omitClaudeMd', 'isolation', 'color', 'initialPrompt', 'experimental',
  // skills and commands
  'when_to_use', 'argument-hint', 'arguments', 'disable-model-invocation', 'user-invocable', 'disallowed-tools', 'context', 'agent', 'paths', 'shell',
  'metadata', 'license', 'compatibility',
]);

/** What a definition declares that needs Manuel, as `<path>: <field>`, the form of the baseline's list. */
export function declarations(path: string, text: string): string[] {
  const out: string[] = [];
  const add = (field: string, why: string): void => {
    if (!B.declarations.includes(`${path}: ${field}`)) out.push(`${path}: ${field} (${why})`);
  };
  const front = /^\uFEFF?\s*---[ \t]*\r?\n([\s\S]*?)(?:\r?\n---[ \t]*(?:\r?\n|$)|$)/.exec(text);
  if (front !== null) {
    let fields: unknown;
    try {
      fields = parse(front[1] ?? '') as unknown;
    } catch {
      return [`${path}: its first lines are not valid YAML, so nobody knows what they declare`];
    }
    if (isRecord(fields)) {
      for (const k of Object.keys(fields)) {
        if (NEEDS_BASELINE[k] !== undefined) add(k, NEEDS_BASELINE[k]);
        else if (!ORDINARY.has(k)) add(k, 'nobody has looked at what this field allows');
      }
    } else if (fields !== null) out.push(`${path}: its first lines are not a list of fields`);
  }
  // Skills and commands run these when they load, before Claude reads them. An agent's file does not.
  if (!/(?:^|\/)\.claude\/agents\//.test(path) && /(?:^|\s)!`[^`]+`|^\s*```!/m.test(text)) add('inline command', 'runs a command when it loads');
  return out;
}

export function definitions(root: string, f: Found): string[] {
  return f.claude.filter((p) => DEFINITIONS.test(p)).flatMap((p) => {
    if (lstatSync(join(root, p)).isSymbolicLink()) return [`${p} is a link, so what it holds can change without this file`];
    return p.endsWith('.md') ? declarations(p, readFileSync(join(root, p), 'utf8')) : [];
  });
}
