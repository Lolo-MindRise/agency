export const AWK_NAMES = new Set(['awk', 'gawk', 'mawk', 'nawk', 'original-awk']);
/** gawk 5 and the awks with fewer options. */
export const AWK_SPEC = {
    values: [
        '-F', '--field-separator', '-v', '--assign', '-f', '--file', '-e', '--source', '-E', '--exec', '-i', '--include',
        '-l', '--load',
    ],
    optional: ['-d', '--dump-variables', '-D', '--debug', '-L', '--lint', '-o', '--pretty-print', '-p', '--profile'],
    flags: [
        '-b', '--characters-as-bytes', '-c', '--traditional', '-C', '--copyright', '-g', '--gen-pot', '-h', '--help', '-I',
        '--trace', '-k', '--csv', '-M', '--bignum', '-N', '--use-lc-numeric', '-n', '--non-decimal-data', '-O', '--optimize',
        '-P', '--posix', '-r', '--re-interval', '-s', '--no-optimize', '-S', '--sandbox', '-t', '--lint-old', '-V', '--version',
    ],
};
/** Words after which a / starts a regular expression and a string starts an expression. */
const KEYWORDS = new Set([
    'BEGIN', 'END', 'BEGINFILE', 'ENDFILE', 'if', 'else', 'while', 'for', 'do', 'in', 'return', 'print', 'printf', 'exit', 'delete',
    'case', 'function', 'func',
]);
const ESCAPES = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v' };
/** True when the token can end a value, so what follows is an operator or is joined to it. */
function endsValue(t) {
    if (t === undefined)
        return false;
    return ['str', 'regex', 'num', ')', ']', '++', '--'].includes(t.k) || (t.k === 'name' && !KEYWORDS.has(t.text));
}
/** True when the token can start a value, which awk would join to the one before it. */
function startsValue(t) {
    if (t === undefined)
        return false;
    return ['str', 'regex', 'num', 'name', '(', '$', '++', '--', '-', '+', '!'].includes(t.k);
}
function readString(src, from) {
    let text = '';
    for (let i = from + 1; i < src.length; i++) {
        const c = src[i] ?? '';
        if (c === '"')
            return { text, end: i + 1 };
        if (c === '\n')
            return null;
        if (c !== '\\') {
            text += c;
            continue;
        }
        const oct = /^[0-7]{1,3}/.exec(src.slice(i + 1, i + 4))?.[0];
        const hex = /^x([0-9a-fA-F]{1,2})/.exec(src.slice(i + 1, i + 4))?.[1];
        const n = src[i + 1] ?? '';
        if (oct !== undefined) {
            text += String.fromCharCode(parseInt(oct, 8));
            i += oct.length;
        }
        else if (hex !== undefined) {
            text += String.fromCharCode(parseInt(hex, 16));
            i += hex.length + 1;
        }
        else {
            if (n !== '\n')
                text += ESCAPES[n] ?? n;
            i++;
        }
    }
    return null;
}
/** The end of the regular expression that starts at `from`. A / inside [ ] does not end it. */
function regexEnd(src, from) {
    let bracket = false;
    for (let i = from + 1; i < src.length; i++) {
        const c = src[i];
        if (c === '\n')
            return null;
        if (c === '\\')
            i++;
        else if (bracket)
            bracket = c !== ']';
        else if (c === '[') {
            bracket = true;
            // A ] right after [ or [^ is an ordinary character.
            if (src[i + 1] === '^')
                i++;
            if (src[i + 1] === ']')
                i++;
        }
        else if (c === '/')
            return i + 1;
    }
    return null;
}
function tokenize(src) {
    const out = [];
    let i = 0;
    while (i < src.length) {
        const c = src[i] ?? '';
        const rest = src.slice(i, i + 80);
        if (c === '#') {
            while (i < src.length && src[i] !== '\n')
                i++;
            continue;
        }
        if (c === '\\' && src[i + 1] === '\n') {
            i += 2;
            continue;
        }
        if (c === '\n') {
            out.push({ k: 'nl', text: c });
            i++;
            continue;
        }
        if (/\s/.test(c)) {
            i++;
            continue;
        }
        if (c === '"') {
            const s = readString(src, i);
            if (s === null)
                return null;
            out.push({ k: 'str', text: s.text });
            i = s.end;
            continue;
        }
        if (c === '/' && !endsValue(out.at(-1))) {
            const end = regexEnd(src, i);
            if (end === null)
                return null;
            out.push({ k: 'regex', text: src.slice(i, end) });
            i = end;
            continue;
        }
        const word = /^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*/.exec(src.slice(i))?.[0];
        if (word !== undefined) {
            out.push({ k: 'name', text: word });
            i += word.length;
            continue;
        }
        const num = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(rest)?.[0];
        if (num !== undefined) {
            out.push({ k: 'num', text: num });
            i += num.length;
            continue;
        }
        const op = /^(\|\||\|&|&&|\+\+|--|[-+*/%^=!<>]=)/.exec(rest)?.[0] ?? c;
        out.push({ k: op, text: op });
        i += op.length;
    }
    return out;
}
export function awkRuns(src) {
    const commands = [];
    const tokens = tokenize(src);
    if (tokens === null)
        return { commands, unknown: 'the guard cannot read the awk program' };
    let unknown = null;
    let calls = 0;
    tokens.forEach((t, i) => {
        const next = tokens[i + 1];
        if (t.k === '@' && next?.k !== 'regex')
            unknown ??= 'awk loads other code or calls a function by a name only known at run time';
        if (t.k === 'name' && t.text === 'system' && next?.k === '(') {
            calls++;
            const arg = tokens[i + 2];
            if (arg?.k === 'str' && tokens[i + 3]?.k === ')')
                commands.push(arg.text);
            else
                unknown ??= 'awk runs a command it puts together at run time';
        }
        if (t.k !== '|' && t.k !== '|&')
            return;
        // "cmd" | getline reads from the command before the bar, print | "cmd" writes to the one after it.
        const reads = next?.k === 'name' && next.text === 'getline';
        const cmd = reads ? tokens[i - 1] : next;
        const joined = reads ? endsValue(tokens[i - 2]) : startsValue(tokens[i + 2]);
        if (cmd?.k === 'str' && !joined)
            commands.push(cmd.text);
        else
            unknown ??= 'awk runs a command it puts together at run time';
    });
    // A second look at the plain text, in case the reading above took code for a string.
    if ((src.match(/\bsystem\s*\(/g) ?? []).length > calls)
        unknown ??= 'the awk program names system() in a place the guard cannot read';
    return { commands, unknown };
}
