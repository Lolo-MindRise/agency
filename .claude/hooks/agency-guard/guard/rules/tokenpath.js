// G-R1-gh-token-path: anything that could read a gh token folder. Three relations matter:
//   - a path in ~/.config/gh, ~/.config/gh-agency or /run/agency-gh always asks;
//   - ~/.config and /run themselves ask, unless the command only lists them;
//   - a folder further up (~, /home, /) asks only when the command reads whole trees.
// Paths are matched as text against the folder they name, which may not exist on this
// machine: the decision must not depend on whether a gh folder is there.
import { isAbsolute, join, sep } from 'node:path';
import { globToRegExp } from "../config.js";
import { ghConfigDirs, TOKEN_DIRS_LABEL, TOKEN_PATH_TEXT } from "../ghpaths.js";
import { hasOption, parseGit, splitArgs } from "../shell/gitargs.js";
import { DYN, lit, pathOf, readArgs } from "../shell/words.js";
import { isUnder } from "../state.js";
import { add, where } from "./context.js";
/** Commands, tool inputs and scripts that mention a gh config folder or hosts.yml. */
export function mentionsTokenPath(text) {
    return TOKEN_PATH_TEXT.test(text);
}
const RANK = { inside: 3, config: 2, above: 1 };
/** Stands for a run-time part while a path is put together. */
const ANY = '\u0001';
/** bash's brace expansion: every word a {a,b} pattern stands for. A {1..3} range is read as a *. */
function braces(text) {
    let out = [text.replace(/\{[^{},]*\.\.[^{},]*\}/g, '*')];
    // Innermost first; the limit keeps a long pattern from growing without end.
    for (let round = 0; round < 6 && out.length < 256; round++) {
        const next = out.flatMap((t) => {
            const m = /\{([^{}]*,[^{}]*)\}/.exec(t);
            return m === null ? [t] : (m[1] ?? '').split(',').map((x) => t.slice(0, m.index) + x + t.slice(m.index + m[0].length));
        });
        if (next.length === out.length)
            break;
        out = next;
    }
    return out;
}
/** One path segment as bash matches it: * ? [..], and a leading dot only when it is written. */
function segmentMatches(pattern, name) {
    let re = '';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i] ?? '';
        const wild = c === '*' || c === '?' || c === '[';
        if (wild && i === 0)
            re += '(?!\\.)';
        if (c === '*')
            re += '.*';
        else if (c === ANY)
            re += '.*';
        else if (c === '?')
            re += '.';
        else if (c === '[') {
            const end = pattern.indexOf(']', i + (/^[!^]/.test(pattern[i + 1] ?? '') ? 3 : 2));
            if (end < 0) {
                re += '\\[';
                continue;
            }
            // Any single character stands for a class: asking too often beats misreading one.
            re += '.';
            i = end;
        }
        else
            re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${re}$`, 'i').test(name);
}
/** How a word relates to the gh token folders. */
function relation(w, base, home) {
    const text = w.text.replaceAll(DYN, ANY);
    let best = null;
    for (const t of w.glob ? braces(text) : [text]) {
        const p = pathOf(lit(t), base);
        if (p === null)
            continue;
        const segs = p.split(sep).filter((s) => s !== '');
        const wild = w.glob || w.dynamic;
        for (const dir of ghConfigDirs(home)) {
            const want = dir.split(sep).filter((s) => s !== '');
            if (!segs.slice(0, want.length).every((s, i) => (wild ? segmentMatches(s, want[i] ?? '') : s === want[i])))
                continue;
            // A last part only known at run time (~/$f) is any name: it counts where trees are read.
            const named = segs.length === want.length - 1 && segs.at(-1) !== ANY;
            const r = segs.length >= want.length ? 'inside' : named ? 'config' : 'above';
            if (best === null || (RANK[r] ?? 0) > (RANK[best] ?? 0))
                best = r;
        }
    }
    return best;
}
/** The paths a word can carry: itself, what follows its =, and a value attached to a short option. */
function carried(w) {
    const out = [w];
    const eq = w.text.indexOf('=');
    if (eq > 0)
        out.push({ ...w, text: w.text.slice(eq + 1) });
    if (/^-[A-Za-z][^=]/.test(w.text))
        out.push({ ...w, text: w.text.slice(2) });
    return out;
}
/** Commands that show names, sizes or dates, never contents. */
const LISTERS = new Set([
    'ls', 'dir', 'vdir', 'tree', 'stat', 'test', '[', '[[', 'du', 'realpath', 'readlink', 'basename', 'dirname', 'echo', 'printf', 'cd',
    'pushd', 'mkdir', 'touch',
]);
const FIND_RUNS = /^-(exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls|delete)$/;
function onlyLists(cmd) {
    if (cmd.name === 'find')
        return !cmd.argv.some((w) => FIND_RUNS.test(w.text));
    return cmd.name !== null && LISTERS.has(cmd.name);
}
const GREP = {
    values: ['-e', '--regexp', '-f', '--file', '-m', '--max-count', '-A', '--after-context', '-B', '--before-context', '-C', '--context',
        '-d', '--directories', '-D', '--devices', '--exclude', '--exclude-from', '--exclude-dir', '--include', '--label', '--binary-files',
        '--group-separator'],
    optional: ['--color', '--colour'],
    flags: ['--recursive', '--dereference-recursive', '--ignore-case', '--no-ignore-case', '--invert-match', '--word-regexp',
        '--line-regexp', '--count', '--files-with-matches', '--files-without-match', '--only-matching', '--quiet', '--silent',
        '--no-messages', '--byte-offset', '--with-filename', '--no-filename', '--line-number', '--initial-tab', '--null', '--text',
        '--extended-regexp', '--fixed-strings', '--basic-regexp', '--perl-regexp', '--line-buffered', '--null-data', '--binary',
        '--no-group-separator', '--help', '--version'],
};
/** Options with a value of rg, ag and ack that are common before a pattern. */
const RG = {
    values: ['-e', '--regexp', '-f', '--file', '-g', '--glob', '--iglob', '-t', '--type', '-T', '--type-not', '-m', '--max-count', '-A',
        '--after-context', '-B', '--before-context', '-C', '--context', '-j', '--threads', '-M', '--max-columns', '-d', '--max-depth',
        '-E', '--encoding', '-r', '--replace', '--sort', '--sortr', '--color', '--colors', '--engine', '--max-filesize', '--ignore-file',
        '--pre', '--pre-glob', '--context-separator', '-G', '--ignore', '--ignore-dir', '--depth', '--type-add'],
    flags: ['--files'],
};
/** The folders a command reads with everything below them; '.' when it names none. Null when it reads no tree. */
function treesRead(cmd) {
    const args = cmd.argv.slice(1);
    const orHere = (list) => (list.length > 0 ? list : [lit('.')]);
    const plain = args.filter((w) => !w.text.startsWith('-'));
    const has = (letters, ...longs) => hasOption(args, letters, longs);
    switch (cmd.name) {
        case 'grep':
        case 'egrep':
        case 'fgrep':
        case 'rgrep':
        case 'zgrep': {
            const r = readArgs(args, GREP, 'getopt');
            const recursive = cmd.name === 'rgrep' || r.opts.some((o) => ['-r', '-R', '--recursive', '--dereference-recursive'].includes(o.key) ||
                (['-d', '--directories'].includes(o.key) && 'recurse'.startsWith(o.value?.text ?? 'skip')));
            if (!recursive)
                return null;
            const given = r.opts.some((o) => ['-e', '--regexp', '-f', '--file'].includes(o.key));
            return orHere(given ? r.positional : r.positional.slice(1));
        }
        case 'rg':
        case 'ag':
        case 'ack':
        case 'ugrep': {
            const r = readArgs(args, RG, 'pflag');
            return orHere(r.opts.some((o) => ['-e', '--regexp', '-f', '--file', '--files'].includes(o.key)) ? r.positional : r.positional.slice(1));
        }
        case 'cp':
            if (!has('rRa', '--recursive', '--archive'))
                return null;
            return has('t', '--target-directory') ? plain : plain.slice(0, -1);
        case 'mv':
        case 'ln':
        case 'rsync':
        case 'scp':
            return has(cmd.name === 'mv' || cmd.name === 'ln' ? 't' : '', '--target-directory') || plain.length === 1 ? plain : plain.slice(0, -1);
        case 'tar':
        case 'bsdtar': {
            const old = args[0]?.text ?? '';
            const creates = (/^[a-zA-Z]+$/.test(old) && /[cru]/.test(old)) || has('cru', '--create', '--append', '--update');
            return creates ? inTarFolders(args) : null;
        }
        case 'zip':
        case '7z':
        case '7za':
            return plain;
        case 'diff':
            return has('r', '--recursive') ? plain : null;
        case 'find': {
            if (onlyLists(cmd))
                return null;
            const end = args.findIndex((w) => w.text.startsWith('-') || w.text === '(' || w.text === '!');
            return orHere(end < 0 ? args : args.slice(0, end));
        }
        case 'git': {
            const inv = parseGit(args, cmd.textCwd);
            const { options, positional, afterDashDash } = splitArgs(inv.args, ['-e', '-f']);
            if (inv.sub?.text !== 'grep' || !hasOption(options, '', ['--no-index']))
                return null;
            return orHere([...(options.some((o) => o.text === '-e' || o.text === '-f') ? positional : positional.slice(1)), ...(afterDashDash ?? [])]);
        }
    }
    return null;
}
/** tar's operands, each also inside every folder -C names. */
function inTarFolders(args) {
    const plain = args.filter((w) => !w.text.startsWith('-'));
    const dirs = args.flatMap((w, i) => {
        const next = args[i + 1];
        if ((w.text === '-C' || w.text === '--directory') && next !== undefined)
            return [next];
        if (w.text.startsWith('--directory='))
            return [{ ...w, text: w.text.slice(12) }];
        return /^-C./.test(w.text) ? [{ ...w, text: w.text.slice(2) }] : [];
    });
    const joined = dirs.flatMap((d) => plain.filter((p) => !isAbsolute(p.text)).map((p) => ({
        text: `${d.text}/${p.text}`, dynamic: d.dynamic || p.dynamic, glob: d.glob || p.glob, raw: `${d.raw} ${p.raw}`,
    })));
    return [...plain, ...joined];
}
/**
 * The token-path check for Read, Grep, Glob and the edit tools: every path field, and a
 * Glob pattern or Grep glob joined to the path it applies to, as text and as a pattern.
 * Returns the text that names or can match a gh config folder, or null.
 */
export function toolTokenPath(tool, input, home, cwd) {
    const str = (v) => (typeof v === 'string' && v !== '' ? v : null);
    const expand = (p) => (p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p);
    const base = str(input.path);
    // Glob's pattern is a path pattern; Grep's pattern is a content regex and its glob is the path pattern.
    const pathPattern = str(tool === 'Glob' ? input.pattern : tool === 'Grep' ? input.glob : undefined);
    const texts = [str(input.file_path), str(input.notebook_path), base, pathPattern].filter((t) => t !== null);
    if (pathPattern !== null && base !== null && !isAbsolute(expand(pathPattern)))
        texts.push(`${base}/${pathPattern}`);
    const targets = ghConfigDirs(home).flatMap((d) => [d, join(d, 'hosts.yml'), join(d, 'config.yml')]);
    for (const t of texts) {
        if (mentionsTokenPath(t))
            return t;
        if (!/[*?[{]/.test(t))
            continue;
        const p = expand(t);
        const re = globToRegExp(isAbsolute(p) ? p : join(cwd, p));
        if (targets.some((x) => re.test(x) || re.test(`${x}/`)))
            return t;
    }
    // Grep reads everything below its folder.
    if (tool === 'Grep') {
        const from = expand(base ?? cwd);
        if (relation({ ...lit(from), glob: /[*?[{]/.test(from) }, cwd, home) !== null)
            return base ?? cwd;
    }
    return null;
}
/** The same check on what the analyzer resolved: unquoted words, globs and the working folder. */
export function checkTokenPath(cmd, ctx) {
    const home = ctx.env.home;
    const ask = (what) => add(ctx, 'G-R1-gh-token-path', 'ask', `${what}; ${TOKEN_DIRS_LABEL} hold gh tokens, and agents never read tokens${where(cmd)}.`);
    const base = cmd.textCwd;
    const name = cmd.name ?? 'this command';
    const inside = [cmd.cwd, base].flatMap((c) => (c === null ? [] : ghConfigDirs(home).filter((d) => isUnder(c, d))))[0];
    if (inside !== undefined)
        return ask(`${name} runs inside ${inside}`);
    if (['printenv', 'declare', 'typeset', 'export'].includes(name) && cmd.argv.some((w) => w.text === 'GH_CONFIG_DIR')) {
        return ask(`${name} GH_CONFIG_DIR prints the folder of the agents' gh token`);
    }
    const words = [...cmd.argv, ...cmd.redirs.map((r) => r.target), ...cmd.assigns.map((x) => x.value)];
    const tar = cmd.name === 'tar' || cmd.name === 'bsdtar' ? inTarFolders(cmd.argv.slice(1)) : [];
    for (const w of [...words, ...tar]) {
        if (mentionsTokenPath(w.text))
            return ask(`${w.raw} names a gh config folder`);
        // A relative glob in a folder the guard cannot name could be a gh config folder.
        if (w.glob && !w.dynamic && pathOf(w, base) === null) {
            return ask(`${w.raw} is a glob in a folder the guard cannot tell, which could be a gh config folder`);
        }
        for (const c of carried(w)) {
            const r = relation(c, base, home);
            if (r === 'inside')
                return ask(`${w.raw} names or can match a gh config folder`);
            if (r === 'config' && !onlyLists(cmd))
                return ask(`${name} ${w.raw} reaches a folder that holds the gh token folders`);
        }
    }
    for (const w of treesRead(cmd) ?? []) {
        if (relation(w, base, home) !== null)
            return ask(`${name} reads everything under ${w.raw === '.' ? (base ?? '.') : w.raw}, the gh config folders included`);
    }
}
const TAKES_NAMES = new Set(['xargs', 'parallel', 'read', 'mapfile', 'readarray']);
const HARMLESS = new Set(['echo', 'printf', 'test', '[', '[[']);
/** A listing of a folder above the tokens whose names another command then opens. */
export function checkTokenListing(a, ctx) {
    const home = ctx.env.home;
    const lister = a.cmds.find((c) => {
        const args = c.argv.slice(1).filter((w) => !w.text.startsWith('-'));
        const deep = c.name === 'find' || c.name === 'tree' || c.name === 'du' || (c.name === 'ls' && hasOption(c.argv.slice(1), 'R', ['--recursive']));
        if (!deep && c.name !== 'ls' && c.name !== 'dir')
            return false;
        return (args.length > 0 ? args : [lit('.')]).some((w) => {
            const r = relation(w, c.textCwd, home);
            return r === 'config' || (deep && r === 'above');
        });
    });
    if (lister === undefined)
        return;
    const reader = a.cmds.find((c) => c !== lister && c.name !== null && !HARMLESS.has(c.name) &&
        (TAKES_NAMES.has(c.name) || c.argv.some((w) => w.dynamic)));
    if (reader === undefined)
        return;
    add(ctx, 'G-R1-gh-token-path', 'ask', `${lister.name ?? ''} lists a folder that contains the gh config folders, and ${reader.name ?? ''} can then read what it lists; ${TOKEN_DIRS_LABEL} hold gh tokens, and agents never read tokens.`);
}
