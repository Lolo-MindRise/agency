// Loads and validates .claude/agency/guard.json. Any problem denies every call
// (G-FC-config): the guard never runs on a config it cannot trust.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface NodeScriptCommand {
  kind: 'node-script';
  path: string;
  /** Protected only with this argument: `cli.ts reset`. */
  firstArg?: string;
  /** Protected unless this is its first argument: `guard-sync.ts --check` (D7). */
  exceptFirstArg?: string;
}

export interface PackageScriptCommand {
  kind: 'package-script';
  package: string;
  script: string;
}

export type ProtectedCommand = NodeScriptCommand | PackageScriptCommand;

export interface GuardConfig {
  version: 1;
  /** owner/name of the project's GitHub repository; gh outside it asks. */
  githubRepo: string;
  protectedBranches: string[];
  protectedCommands: ProtectedCommand[];
  regenerablePaths: string[];
}

export const CONFIG_PATH = join('.claude', 'agency', 'guard.json');

type Result = { ok: true; config: GuardConfig } | { ok: false; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function onlyKeys(o: Record<string, unknown>, allowed: readonly string[], where: string): string | null {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) return `unknown key "${k}" in ${where}`;
  return null;
}

function isStringList(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim() !== '' && x === x.trim());
}

function badRelativePath(p: string): boolean {
  return p.startsWith('/') || p.split('/').some((seg) => seg === '..' || seg === '.' || seg === '');
}

function validate(raw: unknown): Result {
  if (!isRecord(raw)) return { ok: false, error: 'the config is not a JSON object' };
  const extra = onlyKeys(raw, ['version', 'githubRepo', 'protectedBranches', 'protectedCommands', 'regenerablePaths'], 'the config');
  if (extra !== null) return { ok: false, error: extra };
  if (raw.version !== 1) return { ok: false, error: `unsupported version ${JSON.stringify(raw.version)}` };
  if (typeof raw.githubRepo !== 'string' || !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/.test(raw.githubRepo) || /\/\.\.?$/.test(raw.githubRepo)) {
    return { ok: false, error: 'githubRepo must be the repository as owner/name' };
  }
  if (!isStringList(raw.protectedBranches) || raw.protectedBranches.length === 0) {
    return { ok: false, error: 'protectedBranches must be a non-empty list of branch names' };
  }
  if (!isStringList(raw.regenerablePaths)) return { ok: false, error: 'regenerablePaths must be a list of paths' };
  for (const p of raw.regenerablePaths) {
    if (badRelativePath(p) || /^[*?]+$/.test(p) || p === '**') {
      return { ok: false, error: `regenerablePaths entry "${p}" is too broad or not relative` };
    }
  }
  if (!Array.isArray(raw.protectedCommands)) return { ok: false, error: 'protectedCommands must be a list' };
  const commands: ProtectedCommand[] = [];
  for (const c of raw.protectedCommands as unknown[]) {
    if (!isRecord(c)) return { ok: false, error: 'a protectedCommands entry is not an object' };
    if (c.kind === 'node-script') {
      const e = onlyKeys(c, ['kind', 'path', 'firstArg', 'exceptFirstArg'], 'a node-script entry');
      if (e !== null) return { ok: false, error: e };
      if (typeof c.path !== 'string' || badRelativePath(c.path)) return { ok: false, error: 'node-script path must be a relative path' };
      const { firstArg, exceptFirstArg } = c;
      if (firstArg !== undefined && (typeof firstArg !== 'string' || firstArg === '')) {
        return { ok: false, error: 'node-script firstArg must be a non-empty string' };
      }
      if (exceptFirstArg !== undefined && (typeof exceptFirstArg !== 'string' || exceptFirstArg === '')) {
        return { ok: false, error: 'node-script exceptFirstArg must be a non-empty string' };
      }
      if (firstArg !== undefined && exceptFirstArg !== undefined) return { ok: false, error: 'a node-script entry has firstArg or exceptFirstArg, not both' };
      commands.push({
        kind: 'node-script',
        path: c.path,
        ...(firstArg === undefined ? {} : { firstArg }),
        ...(exceptFirstArg === undefined ? {} : { exceptFirstArg }),
      });
    } else if (c.kind === 'package-script') {
      const e = onlyKeys(c, ['kind', 'package', 'script'], 'a package-script entry');
      if (e !== null) return { ok: false, error: e };
      if (typeof c.package !== 'string' || c.package === '' || typeof c.script !== 'string' || c.script === '') {
        return { ok: false, error: 'package-script needs package and script' };
      }
      commands.push({ kind: 'package-script', package: c.package, script: c.script });
    } else {
      return { ok: false, error: `unknown protectedCommands kind ${JSON.stringify(c.kind)}` };
    }
  }
  return {
    ok: true,
    config: {
      version: 1,
      githubRepo: raw.githubRepo,
      protectedBranches: raw.protectedBranches,
      protectedCommands: commands,
      regenerablePaths: raw.regenerablePaths,
    },
  };
}

export function loadConfig(projectDir: string): Result {
  let text: string;
  try {
    text = readFileSync(join(projectDir, CONFIG_PATH), 'utf8');
  } catch {
    return { ok: false, error: `cannot read ${CONFIG_PATH}` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: `${CONFIG_PATH} is not valid JSON` };
  }
  return validate(raw);
}

/** Branch-name patterns: `*` matches within a path segment, `**` across segments. */
export function matchesBranch(branch: string, patterns: readonly string[]): boolean {
  return patterns.some((p) => globToRegExp(p).test(branch));
}

export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] ?? '';
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
