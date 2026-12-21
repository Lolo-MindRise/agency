// Protected commands from guard.json (R4): node scripts and package scripts that only
// Manuel runs, however they are reached.
import { join, normalize } from 'node:path';
import { analyzeBash } from "../shell/analyze.js";
import { sourcesOf } from "../shell/effects.js";
import { workspacePackages } from "../shell/pm.js";
import { pathOf } from "../shell/words.js";
import { add, where } from "./context.js";
const RUNNERS = new Set(['node', 'nodejs', 'tsx', 'ts-node', 'ts-node-esm', 'esno', 'vite-node', 'bun', 'deno']);
const NODE_VALUES = ['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions', '--input-type', '--env-file', '--title', '--tsconfig'];
export function protectedSet(config, projectDir, home, git) {
    const scripts = [];
    const packageScripts = [];
    for (const c of config.protectedCommands) {
        if (c.kind === 'node-script') {
            scripts.push({ path: normalize(join(projectDir, c.path)), firstArg: c.firstArg, label: c.path + (c.firstArg === undefined ? '' : ` ${c.firstArg}`) });
            continue;
        }
        const pkg = workspacePackages(projectDir).find((p) => p.name === c.package);
        if (pkg === undefined)
            continue;
        packageScripts.push({ dir: pkg.dir, name: c.package, script: c.script });
        const body = pkg.scripts[c.script];
        if (body === undefined)
            continue;
        // The command behind the package script is protected too.
        const inner = analyzeBash(body, pkg.dir, home, projectDir, git, []);
        for (const cmd of inner.cmds) {
            const s = scriptOf(cmd);
            if (s !== null && s.path !== null)
                scripts.push({ path: s.path, firstArg: undefined, label: `${c.package} script ${c.script}` });
        }
    }
    return { scripts, packageScripts };
}
/** The script file a runner command executes, with the arguments after it. */
function scriptOf(cmd) {
    const head = cmd.argv[0];
    if (head === undefined || cmd.name === null)
        return null;
    if (!RUNNERS.has(cmd.name)) {
        if (!head.text.includes('/'))
            return null;
        return { path: pathOf(head, cmd.cwd), word: head, args: cmd.argv.slice(1) };
    }
    let args = cmd.argv.slice(1);
    if ((cmd.name === 'deno' || cmd.name === 'bun') && args[0]?.text === 'run')
        args = args.slice(1);
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === undefined)
            break;
        if (a.text === '--') {
            const w = args[i + 1];
            return w === undefined ? null : { path: pathOf(w, cmd.cwd), word: w, args: args.slice(i + 2) };
        }
        if (['-e', '--eval', '-p', '--print'].includes(a.text))
            return null;
        if (a.text.startsWith('-') && !a.dynamic) {
            if (NODE_VALUES.includes(a.text))
                i++;
            continue;
        }
        return { path: pathOf(a, cmd.cwd), word: a, args: args.slice(i + 1) };
    }
    return null;
}
export function checkProtected(cmd, prot, ctx) {
    const at = where(cmd);
    const s = scriptOf(cmd);
    if (s !== null) {
        for (const p of prot.scripts) {
            const same = s.path === p.path;
            const maybe = !same && s.word.dynamic && s.path !== null && new RegExp(`^${s.path.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`).test(p.path);
            if (!same && !maybe)
                continue;
            if (p.firstArg !== undefined && !s.args.some((w) => w.text === p.firstArg || w.dynamic))
                continue;
            add(ctx, 'G-R4-protected-command', 'deny', `${p.label} is a protected command that only Manuel runs (R4)${at}.`);
        }
    }
    for (const src of sourcesOf(cmd)) {
        const path = pathOf(src, cmd.cwd);
        if (path !== null && prot.scripts.some((p) => p.path === path)) {
            add(ctx, 'G-R4-protected-command', 'ask', `${cmd.name ?? ''} copies the protected script ${src.raw}; running a copy would get around R4${at}.`);
        }
    }
}
export function checkPackageRuns(a, prot, ctx) {
    for (const run of a.pkgRuns) {
        const hit = prot.packageScripts.find((p) => p.dir === run.dir && p.script === run.script);
        if (hit !== undefined)
            add(ctx, 'G-R4-protected-command', 'deny', `the ${hit.name} script "${hit.script}" is a protected command that only Manuel runs (R4).`);
    }
}
