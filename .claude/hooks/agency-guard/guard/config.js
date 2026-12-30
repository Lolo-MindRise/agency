// Loads and validates .claude/agency/guard.json. Any problem denies every call
// (G-FC-config): the guard never runs on a config it cannot trust.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
export const CONFIG_PATH = join('.claude', 'agency', 'guard.json');
function isRecord(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function onlyKeys(o, allowed, where) {
    for (const k of Object.keys(o))
        if (!allowed.includes(k))
            return `unknown key "${k}" in ${where}`;
    return null;
}
function isStringList(v) {
    return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim() !== '' && x === x.trim());
}
function badRelativePath(p) {
    return p.startsWith('/') || p.split('/').some((seg) => seg === '..' || seg === '.' || seg === '');
}
function validate(raw) {
    if (!isRecord(raw))
        return { ok: false, error: 'the config is not a JSON object' };
    const extra = onlyKeys(raw, ['version', 'githubRepo', 'protectedBranches', 'protectedCommands', 'regenerablePaths'], 'the config');
    if (extra !== null)
        return { ok: false, error: extra };
    if (raw.version !== 1)
        return { ok: false, error: `unsupported version ${JSON.stringify(raw.version)}` };
    if (typeof raw.githubRepo !== 'string' || !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/.test(raw.githubRepo) || /\/\.\.?$/.test(raw.githubRepo)) {
        return { ok: false, error: 'githubRepo must be the repository as owner/name' };
    }
    if (!isStringList(raw.protectedBranches) || raw.protectedBranches.length === 0) {
        return { ok: false, error: 'protectedBranches must be a non-empty list of branch names' };
    }
    if (!isStringList(raw.regenerablePaths))
        return { ok: false, error: 'regenerablePaths must be a list of paths' };
    for (const p of raw.regenerablePaths) {
        if (badRelativePath(p) || /^[*?]+$/.test(p) || p === '**') {
            return { ok: false, error: `regenerablePaths entry "${p}" is too broad or not relative` };
        }
    }
    if (!Array.isArray(raw.protectedCommands))
        return { ok: false, error: 'protectedCommands must be a list' };
    const commands = [];
    for (const c of raw.protectedCommands) {
        if (!isRecord(c))
            return { ok: false, error: 'a protectedCommands entry is not an object' };
        if (c.kind === 'node-script') {
            const e = onlyKeys(c, ['kind', 'path', 'firstArg', 'exceptFirstArg'], 'a node-script entry');
            if (e !== null)
                return { ok: false, error: e };
            if (typeof c.path !== 'string' || badRelativePath(c.path))
                return { ok: false, error: 'node-script path must be a relative path' };
            const { firstArg, exceptFirstArg } = c;
            if (firstArg !== undefined && (typeof firstArg !== 'string' || firstArg === '')) {
                return { ok: false, error: 'node-script firstArg must be a non-empty string' };
            }
            if (exceptFirstArg !== undefined && (typeof exceptFirstArg !== 'string' || exceptFirstArg === '')) {
                return { ok: false, error: 'node-script exceptFirstArg must be a non-empty string' };
            }
            if (firstArg !== undefined && exceptFirstArg !== undefined)
                return { ok: false, error: 'a node-script entry has firstArg or exceptFirstArg, not both' };
            commands.push({
                kind: 'node-script',
                path: c.path,
                ...(firstArg === undefined ? {} : { firstArg }),
                ...(exceptFirstArg === undefined ? {} : { exceptFirstArg }),
            });
        }
        else if (c.kind === 'package-script') {
            const e = onlyKeys(c, ['kind', 'package', 'script'], 'a package-script entry');
            if (e !== null)
                return { ok: false, error: e };
            if (typeof c.package !== 'string' || c.package === '' || typeof c.script !== 'string' || c.script === '') {
                return { ok: false, error: 'package-script needs package and script' };
            }
            commands.push({ kind: 'package-script', package: c.package, script: c.script });
        }
        else {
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
export function loadConfig(projectDir) {
    let text;
    try {
        text = readFileSync(join(projectDir, CONFIG_PATH), 'utf8');
    }
    catch {
        return { ok: false, error: `cannot read ${CONFIG_PATH}` };
    }
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch {
        return { ok: false, error: `${CONFIG_PATH} is not valid JSON` };
    }
    return validate(raw);
}
/** Branch-name patterns: `*` matches within a path segment, `**` across segments. */
export function matchesBranch(branch, patterns) {
    return patterns.some((p) => globToRegExp(p).test(branch));
}
export function globToRegExp(glob) {
    let re = '';
    for (let i = 0; i < glob.length; i++) {
        const c = glob[i] ?? '';
        if (c === '*' && glob[i + 1] === '*') {
            re += '.*';
            i++;
        }
        else if (c === '*')
            re += '[^/]*';
        else if (c === '?')
            re += '[^/]';
        else
            re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${re}$`);
}
