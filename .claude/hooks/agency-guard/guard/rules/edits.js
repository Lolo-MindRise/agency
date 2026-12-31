// Write, Edit and MultiEdit on dependency files: the guard computes the file as it would
// be after the edit and compares it with the file now (R5 lockfiles and dependency
// fields, N1 supply-chain settings).
import { readFileSync } from 'node:fs';
import { basename, relative } from 'node:path';
import { add, checkoutRoots } from "./context.js";
import { isSupplyChainFile, LOCKFILES } from "./files.js";
import { difference, isPnpmSettingsFile, normKey, settingsChange } from "./settings.js";
/** The package.json fields that pick pnpm's and Node's versions. An edit to them asks, with the dependencies. */
export const VERSION_FIELDS = ['packageManager', 'engines', 'devEngines'];
export const DEP_FIELDS = [
    'dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies',
    'bundledDependencies', 'dependenciesMeta', 'peerDependenciesMeta', ...VERSION_FIELDS, 'catalog',
];
export const SUPPLY_CHAIN_FIELDS = ['pnpm', 'overrides', 'resolutions'];
const SAFE_NPMRC = new Set([
    'engine-strict', 'auto-install-peers', 'save-exact', 'save-prefix', 'strict-peer-dependencies',
    'link-workspace-packages', 'prefer-workspace-packages', 'fund', 'loglevel', 'progress', 'package-lock',
    'shamefully-hoist', 'public-hoist-pattern', 'hoist-pattern', 'node-linker', 'resolution-mode',
    'dedupe-peer-dependents', 'color', 'update-notifier',
]);
function readOr(path, fallback) {
    try {
        return readFileSync(path, 'utf8');
    }
    catch {
        return fallback;
    }
}
/** The file content after the tool call, or null when the input cannot be applied. */
function resultOf(tool, input, old) {
    if (tool === 'Write')
        return typeof input.content === 'string' ? input.content : null;
    const edits = tool === 'MultiEdit' ? (Array.isArray(input.edits) ? input.edits : []) : [input];
    let text = old;
    for (const e of edits) {
        if (typeof e !== 'object' || e === null)
            return null;
        const { old_string: from, new_string: to, replace_all: all } = e;
        if (typeof from !== 'string' || typeof to !== 'string')
            return null;
        if (from === '')
            text = to + text;
        else if (all === true)
            text = text.split(from).join(to);
        else {
            const k = text.indexOf(from);
            if (k >= 0)
                text = text.slice(0, k) + to + text.slice(k + from.length);
        }
    }
    return text;
}
export function npmrcLines(text) {
    const out = [];
    for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (line === '' || line.startsWith('#') || line.startsWith(';'))
            continue;
        const eq = line.indexOf('=');
        const key = (eq < 0 ? line : line.slice(0, eq)).trim().toLowerCase();
        if (SAFE_NPMRC.has(key))
            continue;
        out.push(`${normKey(key)}=${eq < 0 ? '' : line.slice(eq + 1).trim()}`);
    }
    return out;
}
export function checkEdit(tool, input, path, ctx) {
    const b = basename(path);
    const rel = relative(ctx.env.projectDir, path) || b;
    if (LOCKFILES.has(b)) {
        add(ctx, 'G-R5-lockfile-edit', 'deny', `${tool} edits ${rel} by hand; lockfiles change only through an approved install.`);
        return;
    }
    if (!isSupplyChainFile(path, ctx) || tool === 'NotebookEdit')
        return;
    const old = readOr(path, '');
    const next = resultOf(tool, input, old);
    const denyN1 = (msg) => add(ctx, 'G-N1-supply-chain-edit', 'deny', `${tool} on ${rel}: ${msg}; supply-chain exceptions are Manuel's (N1).`);
    if (next === null) {
        add(ctx, 'G-N1-supply-chain-edit', 'ask', `${tool} on ${rel}: the guard cannot work out the result to check it.`);
        return;
    }
    if (next === old)
        return;
    if (b === 'package.json') {
        let before;
        let after;
        try {
            before = old.trim() === '' ? {} : JSON.parse(old);
            after = JSON.parse(next);
        }
        catch {
            add(ctx, 'G-N1-supply-chain-edit', 'ask', `${tool} on ${rel}: the result is not valid JSON, so the guard cannot check it.`);
            return;
        }
        const changed = (f) => JSON.stringify(before[f]) !== JSON.stringify(after[f]);
        const sc = SUPPLY_CHAIN_FIELDS.filter(changed);
        if (sc.length > 0)
            denyN1(`it changes ${sc.join(', ')}`);
        if (changed('scripts')) {
            add(ctx, 'G-R2-script-edit', 'ask', `${tool} on ${rel} changes "scripts"; the guard follows package scripts when they run, so a changed script needs Manuel first.`);
        }
        const deps = DEP_FIELDS.filter(changed);
        if (deps.length > 0) {
            add(ctx, 'G-R5-dep-fields', 'ask', `${tool} on ${rel} changes ${deps.join(', ')}; new or changed dependencies need Manuel and an entry in docs/dependencies.md.`);
        }
        return;
    }
    if (isPnpmSettingsFile(path, checkoutRoots(ctx))) {
        const change = settingsChange(old, next);
        if (change.act === 'deny')
            denyN1('it adds, removes or changes a supply-chain setting');
        else if (change.act === 'ask') {
            add(ctx, 'G-N1-supply-chain-edit', 'ask', `${tool} on ${rel} changes ${change.keys.join(', ')}, not on the guard's list of safe pnpm settings. This change needs Manuel: do not retry it with another tool or command.`);
        }
        return;
    }
    if (b === '.npmrc') {
        if (difference(npmrcLines(old), npmrcLines(next)).length > 0)
            denyN1('it changes a registry, script or security setting');
        return;
    }
    denyN1('it changes package-manager settings');
}
