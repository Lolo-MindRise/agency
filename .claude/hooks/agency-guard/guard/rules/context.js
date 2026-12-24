// What every rule receives, and small helpers shared between rules.
import { existsSync } from 'node:fs';
import { dirname, relative, sep } from 'node:path';
import { globToRegExp, matchesBranch } from "../config.js";
import { isUnder } from "../state.js";
export function add(ctx, rule, decision, message) {
    ctx.out.push({ rule, decision, message });
}
export function where(cmd) {
    return cmd.via === '' ? '' : ` (reached through ${cmd.via.replace(/ → $/, '')})`;
}
export function isProtectedBranch(ctx, branch) {
    return matchesBranch(branch, ctx.config.protectedBranches);
}
export function branchAt(cmd, cwd, ctx) {
    if (cwd === null)
        return { root: null, known: false, branch: null };
    const root = ctx.git.toplevel(cwd);
    if (root === null)
        return { root: null, known: true, branch: null };
    if (cmd.branchChanged.has(root) || cmd.branchChanged.has('?'))
        return { root, known: false, branch: null };
    return { root, known: true, branch: ctx.git.headBranch(root) };
}
/** Every checkout of the project: the main folder and its worktrees. */
export function checkoutRoots(ctx) {
    return ctx.git.worktreeRoots(ctx.env.projectDir);
}
export function inProject(path, ctx) {
    return checkoutRoots(ctx).some((r) => isUnder(path, r));
}
/** True when a path (or, for recursive writes, something below it) is in a .claude folder. */
export function claudeHit(path, recursive, ctx) {
    const proj = ctx.env.projectDir;
    const roots = checkoutRoots(ctx);
    const wtPrefix = `${proj}${sep}.claude${sep}worktrees${sep}`;
    let rest;
    let isWorktreeRoot = false;
    if (path.startsWith(wtPrefix)) {
        const after = path.slice(wtPrefix.length);
        const slash = after.indexOf(sep);
        rest = slash < 0 ? '' : after.slice(slash);
        isWorktreeRoot = slash < 0;
    }
    else {
        const root = roots.filter((r) => isUnder(path, r)).sort((a, b) => b.length - a.length)[0];
        if (root === undefined) {
            return recursive && roots.some((r) => isUnder(r, path));
        }
        rest = path.slice(root.length);
        isWorktreeRoot = rest === '';
    }
    if (rest === `${sep}.claude` || rest.startsWith(`${sep}.claude${sep}`))
        return true;
    if (!recursive)
        return false;
    return isWorktreeRoot || path === `${proj}${sep}.claude` || path === `${proj}${sep}.claude${sep}worktrees` || roots.some((r) => isUnder(r, path));
}
/** True for paths config.regenerablePaths names (node_modules, dist, ...). */
export function isRegenerable(path, ctx) {
    const root = checkoutRoots(ctx).filter((r) => isUnder(path, r)).sort((a, b) => b.length - a.length)[0];
    if (root === undefined)
        return false;
    const rel = relative(root, path);
    if (rel === '')
        return false;
    const segs = rel.split(sep);
    return ctx.config.regenerablePaths.some((p) => {
        if (p.includes('/'))
            return rel === p || rel.startsWith(`${p}/`);
        const re = globToRegExp(p);
        return segs.some((s) => re.test(s));
    });
}
export function nearestExisting(path) {
    let p = path;
    while (!existsSync(p) && dirname(p) !== p)
        p = dirname(p);
    return p;
}
