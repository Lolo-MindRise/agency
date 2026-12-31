// Checks on .claude/settings.json. Each one returns what is wrong, so that the tests can also run
// it on altered copies. Deny lists may grow without touching the baseline; anything that allows
// more, and any key that nobody has looked at, fails (D14).
import { BASELINE, isRecord, same, stringList, without, type Json } from './common.ts';

const B = BASELINE.settings;

const part = (s: Json, key: string): Json => (isRecord(s[key]) ? s[key] : {});

/** The list at a key. Absent counts as empty; anything that is not a list of texts is a problem. */
function listAt(o: Json, key: string, where: string, out: string[]): string[] {
  if (o[key] === undefined) return [];
  const list = stringList(o[key]);
  if (list === null) out.push(`${where}.${key} is not a list of texts`);
  return list ?? [];
}

function lacks(o: Json, key: string, where: string, baseline: readonly string[]): string[] {
  const out: string[] = [];
  const now = listAt(o, key, where, out);
  return [...out, ...without(baseline, now).map((x) => `${where}.${key} no longer has ${x}`)];
}

function adds(o: Json, key: string, where: string, baseline: readonly string[]): string[] {
  const out: string[] = [];
  const now = listAt(o, key, where, out);
  return [...out, ...without(now, baseline).map((x) => `${where}.${key} has ${x}, which is not in the baseline`)];
}

function unknown(o: Json, known: readonly string[], where: string): string[] {
  return without(Object.keys(o), known).map((k) => `${where}${k} is not in the baseline: nobody has looked at what it allows`);
}

export function sandboxSwitches(s: Json): string[] {
  const sb = part(s, 'sandbox');
  const wrong = Object.entries(B.sandbox).filter(([k, v]) => sb[k] !== v).map(([k, v]) => `sandbox.${k} must be ${String(v)} (now: ${JSON.stringify(sb[k])})`);
  // excludedCommands, enableWeakerNestedSandbox, credentials.preset and the like all end up here.
  return [...wrong, ...unknown(sb, [...Object.keys(B.sandbox), 'network', 'filesystem'], 'sandbox.')];
}

export function sandboxNetwork(s: Json): string[] {
  const sb = part(s, 'sandbox');
  if (sb.network === undefined) return [];
  if (!isRecord(sb.network)) return ['sandbox.network is not an object'];
  const n = sb.network;
  // Only these can be there: more blocked hosts, or an explicit "no". allowLocalBinding: true, a
  // socket, a proxy port or a key that nobody has looked at opens a way out.
  const off = ['allowLocalBinding', 'allowAllUnixSockets'];
  const out = off.filter((k) => n[k] !== undefined && n[k] !== false).map((k) => `sandbox.network.${k} must not be on`);
  if (n.strictAllowlist !== undefined && n.strictAllowlist !== true) out.push('sandbox.network.strictAllowlist must not be off');
  return [
    ...out,
    ...adds(n, 'allowedDomains', 'sandbox.network', B.network.allowedDomains),
    ...adds(n, 'allowUnixSockets', 'sandbox.network', []),
    ...unknown(n, ['allowedDomains', 'deniedDomains', 'strictAllowlist', 'allowUnixSockets', ...off], 'sandbox.network.'),
  ];
}

export function sandboxFiles(s: Json): string[] {
  const f = part(part(s, 'sandbox'), 'filesystem');
  return [
    ...lacks(f, 'denyWrite', 'sandbox.filesystem', B.filesystem.denyWrite),
    ...lacks(f, 'denyRead', 'sandbox.filesystem', B.filesystem.denyRead),
    ...adds(f, 'allowWrite', 'sandbox.filesystem', B.filesystem.allowWrite),
    // allowRead opens a folder again that denyRead closes.
    ...unknown(f, Object.keys(B.filesystem), 'sandbox.filesystem.'),
  ];
}

export function permissionRules(s: Json): string[] {
  const p = part(s, 'permissions');
  const out: string[] = [];
  if (p.defaultMode !== B.permissions.defaultMode) out.push(`permissions.defaultMode must be ${B.permissions.defaultMode} (now: ${JSON.stringify(p.defaultMode)})`);
  if (p.disableAutoMode !== undefined && p.disableAutoMode !== 'disable') out.push('permissions.disableAutoMode has a value that nobody has looked at');
  return [
    ...out,
    ...lacks(p, 'deny', 'permissions', B.permissions.deny),
    ...adds(p, 'allow', 'permissions', B.permissions.allow),
    ...adds(p, 'additionalDirectories', 'permissions', B.permissions.additionalDirectories),
    ...unknown(p, [...Object.keys(B.permissions), 'ask', 'disableAutoMode'], 'permissions.'),
  ];
}

export function bypassDisabled(s: Json): string[] {
  const now = part(s, 'permissions').disableBypassPermissionsMode;
  const want = B.permissions.disableBypassPermissionsMode;
  return now === want ? [] : [`permissions.disableBypassPermissionsMode must be ${JSON.stringify(want)} (now: ${JSON.stringify(now)})`];
}

/** Keys that turn the hooks off, load code, or run a program; named so that the failure says why. */
const WHY: Readonly<Record<string, string>> = {
  disableAllHooks: 'it turns the guard off',
  enableAllProjectMcpServers: 'it starts every MCP server of .mcp.json without asking',
  enabledMcpjsonServers: 'it starts MCP servers of .mcp.json without asking',
  allowedMcpServers: 'it widens which MCP servers may be added',
  enabledPlugins: 'a plugin brings its own hooks, MCP servers and programs',
  extraKnownMarketplaces: 'it adds a source of plugins',
  fallbackModel: 'it changes the model without asking Manuel',
};

/** Without this setting, Claude Code changes the model by itself when a safeguard stops a request (ADR-0004). */
export function modelSwitch(s: Json): string[] {
  return s.switchModelsOnFlag === false ? [] : [`switchModelsOnFlag must be false (now: ${JSON.stringify(s.switchModelsOnFlag) ?? 'not set'})`];
}

export function topLevelKeys(s: Json): string[] {
  const known = ['sandbox', 'permissions', 'hooks', 'env', 'worktree', 'switchModelsOnFlag', '$schema', ...B.otherKeys];
  return without(Object.keys(s), known).map((k) => `${k} is not in the baseline: ${WHY[k] ?? 'nobody has looked at what it allows'}`);
}

/** One event's hooks, exactly as in the baseline. */
export function hookEntry(event: string): (s: Json) => string[] {
  return (s) => {
    const now = part(s, 'hooks')[event];
    return same(now, B.hooks[event]) ? [] : [`hooks.${event} is not the baseline's entry (now: ${JSON.stringify(now) ?? 'none'})`];
  };
}

export function noOtherHooks(s: Json): string[] {
  return without(Object.keys(part(s, 'hooks')), Object.keys(B.hooks)).map((e) =>
    e === 'PermissionRequest' ? 'hooks.PermissionRequest can answer a prompt in Manuel\'s place, and the guard would record his approval (D29)' : `hooks.${e} is not in the baseline`);
}

export function variables(s: Json): string[] {
  const now = part(s, 'env');
  const names = [...new Set([...Object.keys(B.env), ...Object.keys(now)])];
  return names.filter((n) => now[n] !== B.env[n]).map((n) => (B.env[n] === undefined ? `env.${n} is not in the baseline` : `env.${n} must be ${B.env[n]} (now: ${JSON.stringify(now[n])})`));
}

export function worktrees(s: Json): string[] {
  return same(s.worktree, B.worktree) ? [] : [`worktree must be ${JSON.stringify(B.worktree)} (now: ${JSON.stringify(s.worktree)})`];
}

/**
 * Whether a hook's matcher takes a tool, as the hooks reference says: `*`, empty or none takes
 * all; letters, digits, `_`, `-`, spaces, commas and `|` are a list of exact names; anything else is a
 * JavaScript expression that may match anywhere in the name.
 */
export function matches(matcher: string | undefined, tool: string): boolean {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (/^[\w\-,| ]+$/.test(matcher)) return matcher.split(/[|,]/).map((n) => n.trim()).includes(tool);
  return new RegExp(matcher).test(tool);
}

/** The settings once Manuel has applied the changes of step 2b-2.7 and of ADR-0004; nothing changes afterwards. */
export function enabled(s: Json): Json {
  const out = structuredClone(s);
  out.switchModelsOnFlag = false;
  out.permissions = { ...part(out, 'permissions'), disableBypassPermissionsMode: B.permissions.disableBypassPermissionsMode };
  out.hooks = { ...part(out, 'hooks') };
  for (const e of ['PostToolUse', 'PostToolUseFailure', 'Interrupt', 'Stop', 'SubagentStop']) (out.hooks as Json)[e] ??= structuredClone(B.hooks[e]);
  return out;
}
