// Turns parsed words into the text a command would receive. Expansions the guard cannot
// know (variables, command substitutions) become DYN; unquoted glob characters set glob.
import { isAbsolute, normalize, resolve } from 'node:path';
/** Stands for text that only exists at run time. */
export const DYN = '\u0000';
const GLOB = /[*?]|\[[^\]]*\]|\{[^{}]*(,|\.\.)[^{}]*\}/;
export function resolveWord(w, env) {
    let text = '';
    let dynamic = false;
    let glob = false;
    for (const p of w.parts) {
        if (p.k === 'lit') {
            // bash also expands a ~ after the = of an argument that reads as an assignment (export D=~/x).
            text += p === w.parts[0] && !p.quoted ? p.text.replace(/^([A-Za-z_]\w*=)~(?=\/|$)/, (_, name) => name + env.home) : p.text;
            if (!p.quoted && GLOB.test(p.text))
                glob = true;
        }
        else if (p.k === 'tilde')
            text += env.home;
        else if (p.k === 'var' && p.name === 'HOME')
            text += env.home;
        else if (p.k === 'var' && p.name === 'PWD' && env.cwd !== null)
            text += env.cwd;
        else {
            text += DYN;
            dynamic = true;
        }
    }
    return { text, dynamic, glob, raw: w.raw };
}
export function lit(text) {
    return { text, dynamic: false, glob: false, raw: text };
}
export function exact(w) {
    return !w.dynamic && !w.glob;
}
/**
 * The absolute path a word names, or null when the base folder is unknown. Run-time
 * parts become `*`, so the result can still be matched as a pattern.
 */
export function pathOf(w, cwd) {
    const text = w.text.replaceAll(DYN, '*');
    if (isAbsolute(text))
        return normalize(text);
    if (cwd === null)
        return null;
    return resolve(cwd, text);
}
/**
 * True for a word that reads as a short-option group (`-so`, `-o.env`, `-o"$F"`): a dash,
 * then a known first letter. A word whose first letter is only known at run time is not.
 */
export function isShortGroup(w) {
    const t = w.text;
    return t.length > 1 && t.startsWith('-') && !t.startsWith('--') && t[1] !== DYN;
}
/**
 * Reads a short-option group the way getopt does: letters up to the first one that takes
 * a value, whose value is the rest of the word or, when nothing is left, the next word.
 * `optional` letters take only an attached value (`sed -i.bak`), never the next word. A
 * letter only known at run time ends the group: the guard cannot tell what follows it.
 */
export function shortGroup(text, values, optional = []) {
    const flags = [];
    for (let j = 1; j < text.length; j++) {
        const ch = text[j] ?? '';
        if (ch === DYN)
            break;
        const o = `-${ch}`;
        if (values.includes(o) || optional.includes(o)) {
            const rest = text.slice(j + 1);
            return { flags, opt: o, attached: rest === '' ? null : rest, takesNext: rest === '' && values.includes(o) };
        }
        flags.push(o);
    }
    return { flags, opt: null, attached: null, takesNext: false };
}
/** The option a long option word stands for, or null when it is unknown or ambiguous. */
export function longOption(key, spec, style) {
    const known = [...spec.values, ...spec.flags, ...(spec.optional ?? [])].filter((o) => o.startsWith('--'));
    if (known.includes(key))
        return key;
    if (style === 'pflag')
        return null;
    const hits = known.filter((o) => o.startsWith(key));
    if (hits.length === 1)
        return hits[0] ?? null;
    if (style !== 'git' || hits.length > 1 || !key.startsWith('--no-'))
        return null;
    const positive = longOption(`--${key.slice(5)}`, spec, style);
    return positive === null ? null : `--no-${positive.slice(2)}`;
}
/** A word cut out of another one: its text may be known when the whole word is not. */
export function part(w, text) {
    return { ...w, text, dynamic: text.includes(DYN) };
}
/**
 * Reads a program's arguments the way the program does. With `stop`, options end at the
 * first operand, as in programs that run the rest of the line as a command.
 */
export function readArgs(args, spec, style, stop = false) {
    const out = { opts: [], positional: [], at: [], unknown: null };
    const operand = (w, i) => {
        out.positional.push(w);
        out.at.push(i);
    };
    const optional = spec.optional ?? [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === undefined)
            break;
        const t = a.text;
        const rest = (from) => args.slice(from).forEach((w, k) => operand(w, from + k));
        if (t === '--') {
            rest(i + 1);
            break;
        }
        if (!t.startsWith('-') || t === '-') {
            if (stop) {
                rest(i);
                break;
            }
            operand(a, i);
            continue;
        }
        if (t.startsWith('--')) {
            const eq = t.indexOf('=');
            const typed = eq > 0 ? t.slice(0, eq) : t;
            const key = typed.includes(DYN) ? null : longOption(typed, spec, style);
            const attached = eq > 0 ? part(a, t.slice(eq + 1)) : null;
            if (key === null)
                out.unknown ??= a;
            if (key !== null && attached === null && spec.values.includes(key)) {
                out.opts.push({ key, value: args[i + 1] ?? null, word: a });
                i++;
            }
            else
                out.opts.push({ key: key ?? typed, value: attached, word: a });
            continue;
        }
        for (let j = 1; j < t.length; j++) {
            const key = `-${t[j] ?? ''}`;
            const after = t.slice(j + 1);
            const value = after === '' ? null : part(a, style === 'pflag' ? after.replace(/^=/, '') : after);
            if (key.includes(DYN)) {
                out.unknown ??= a;
                break;
            }
            if (spec.values.includes(key)) {
                out.opts.push({ key, value: value ?? args[i + 1] ?? null, word: a });
                if (value === null)
                    i++;
                break;
            }
            if (optional.includes(key) || (style === 'pflag' && after.startsWith('='))) {
                if (!optional.includes(key) && !spec.flags.includes(key))
                    out.unknown ??= a;
                out.opts.push({ key, value, word: a });
                break;
            }
            if (!spec.flags.includes(key))
                out.unknown ??= a;
            out.opts.push({ key, value: null, word: a });
        }
    }
    return out;
}
/** The folder part of a path pattern before its first wildcard. */
export function literalPrefix(path) {
    const star = path.search(/[*?[{]/);
    if (star < 0)
        return path;
    const cut = path.lastIndexOf('/', star);
    return cut <= 0 ? '/' : path.slice(0, cut);
}
