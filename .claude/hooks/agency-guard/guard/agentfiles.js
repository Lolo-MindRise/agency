// The .claude folders and .mcp.json files of a checkout, below its root too: Claude Code loads
// the skills of a folder once Claude works on files there, and the settings, hooks and MCP
// servers of the folder a session starts in (H16).
import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { globToRegExp } from "./config.js";
export const CLAUDE_DIR = '.claude';
/** Starts programs in every session that reads it, so it counts as an agent setting (R3). */
export const MCP_FILE = '.mcp.json';
/** Claude Code's own folders in .claude. */
export const CLAUDE_OWN = new Set(['worktrees', '.cc-writes']);
/** True for paths that `patterns` (regenerablePaths) name: node_modules, dist, ... */
export function regenerable(patterns, root) {
    const names = patterns.filter((p) => !p.includes('/')).map(globToRegExp);
    const paths = patterns.filter((p) => p.includes('/'));
    return (path) => {
        const rel = relative(root, path);
        if (rel === '')
            return false;
        return paths.some((p) => rel === p || rel.startsWith(`${p}/`)) || rel.split(sep).some((s) => names.some((re) => re.test(s)));
    };
}
/**
 * Every .claude and .mcp.json below dir, except dir's own .claude when `own` is false. Links are
 * not followed. Folders that `skip` names are left out: packages bring .claude folders of their own.
 */
export function agentFilesBelow(dir, own, skip) {
    const out = [];
    const visit = (at, leaveOut) => {
        let entries;
        try {
            entries = readdirSync(at, { withFileTypes: true });
        }
        catch {
            return; // not a folder, or gone
        }
        for (const e of entries) {
            if (leaveOut?.has(e.name) === true)
                continue;
            const path = join(at, e.name);
            if (e.name === MCP_FILE)
                out.push(path);
            else if (e.name === CLAUDE_DIR) {
                const isOwn = at === dir && !own;
                if (!isOwn)
                    out.push(path);
                if (e.isDirectory())
                    visit(path, isOwn ? CLAUDE_OWN : undefined);
            }
            else if (e.isDirectory() && e.name !== '.git' && !skip(path))
                visit(path);
        }
    };
    visit(dir);
    return out;
}
