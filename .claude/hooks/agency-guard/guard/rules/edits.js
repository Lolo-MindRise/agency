// Write, Edit and MultiEdit on dependency files: the guard computes the file as it would
// be after the edit and compares it with the file now (R5 lockfiles and dependency
// fields, N1 supply-chain settings).
import { readFileSync } from 'node:fs';
import { basename, relative } from 'node:path';
import { add } from "./context.js";
import { LOCKFILES, SUPPLY_CHAIN_FILES } from "./files.js";
import { isSupplyChainKey, normKey } from "./packages.js";
const DEP_FIELDS = [
    'dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies',
    'bundledDependencies', 'dependenciesMeta', 'peerDependenciesMeta', 'packageManager', 'engines', 'devEngines', 'catalog',
];
const SUPPLY_CHAIN_FIELDS = ['pnpm', 'overrides', 'resolutions'];
const SAFE_NPMRC = new Set([
    'engine-strict', 'auto-install-peers', 'save-exact', 'save-prefix', 'strict-peer-dependencies',
    'link-workspace-packages', 'prefer-workspace-packages', 'fund', 'audit', 'loglevel', 'progress', 'package-lock',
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
function multiset(items) {
    const m = new Map();
    for (const i of items)
        m.set(i, (m.get(i) ?? 0) + 1);
    return m;
}
function sameMultiset(a, b) {
    const x = multiset(a);
    const y = multiset(b);
    if (x.size !== y.size)
        return false;
    for (const [k, v] of x)
        if (y.get(k) !== v)
            return false;
    return true;
}
const YAML_KEY = /(?:^|[\s{,])["']?([A-Za-z0-9_@.:/-]+)["']?\s*:(?=\s|$|[{["'&*])/g;
/** Every YAML block whose key is a supply-chain setting, with the lines nested under it. */
function yamlBlocks(text) {
    const lines = text.split('\n');
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        if (line.trimStart().startsWith('#'))
            continue;
        const keys = [...line.matchAll(YAML_KEY)].map((m) => m[1] ?? '');
        const merge = /(^|[\s{,])<<\s*:/.test(line);
        if (!merge && !keys.some(isSupplyChainKey))
            continue;
        const indent = (/^\s*/.exec(line)?.[0] ?? '').length;
        let block = line.trim();
        for (let j = i + 1; j < lines.length; j++) {
            const l = lines[j] ?? '';
            if (l.trim() === '')
                continue;
            const ind = (/^\s*/.exec(l)?.[0] ?? '').length;
            if (ind < indent || (ind === indent && !l.trimStart().startsWith('-')))
                break;
            block += `\n${l.trim()}`;
        }
        out.push(block);
    }
    return out;
}
function npmrcLines(text) {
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
    if (!SUPPLY_CHAIN_FILES.has(b) || tool === 'NotebookEdit')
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
    if (b === 'pnpm-workspace.yaml' || b === 'pnpm-workspace.yml') {
        if (!sameMultiset(yamlBlocks(old), yamlBlocks(next)))
            denyN1('it adds, removes or changes a supply-chain setting');
        return;
    }
    if (b === '.npmrc') {
        if (!sameMultiset(npmrcLines(old), npmrcLines(next)))
            denyN1('it changes a registry, script or security setting');
        return;
    }
    denyN1('it changes package-manager settings');
}
