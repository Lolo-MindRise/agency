// A recursive-descent parser for the POSIX sh and bash syntax agents use. It builds a
// tree of commands and never runs anything. Anything it cannot parse throws ParseError,
// and the guard then asks (G-R2-opaque).
export class ParseError extends Error {
}
const REDIR_OPS = ['&>>', '&>', '<<<', '<<-', '<<', '<>', '<&', '>>', '>&', '>|', '<', '>'];
function isMeta(c) {
    return (c === undefined || c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === ';' ||
        c === '&' || c === '|' || c === '<' || c === '>' || c === '(' || c === ')');
}
function addLit(parts, text, quoted) {
    const last = parts[parts.length - 1];
    if (last !== undefined && last.k === 'lit' && last.quoted === quoted)
        last.text += text;
    else
        parts.push({ k: 'lit', text, quoted });
}
/** Every command list nested in a word: command and process substitutions. */
export function subsOf(parts) {
    const out = [];
    for (const p of parts)
        if (p.k === 'dyn')
            out.push(...p.subs);
    return out;
}
/** The literal text of a word, or null if any part is expanded at run time. */
export function literal(w) {
    let s = '';
    for (const p of w.parts) {
        if (p.k !== 'lit')
            return null;
        s += p.text;
    }
    return s;
}
export function parseScript(src) {
    const p = new Parser(src);
    const node = p.parseSeq(() => false);
    if (p.i < p.s.length)
        p.fail('unexpected input');
    p.flushHeredocs();
    return node;
}
/** Command substitutions in text that the shell expands (unquoted heredocs, arithmetic). */
export function scanExpansions(text) {
    const p = new Parser(text);
    const parts = [];
    while (p.i < text.length) {
        const c = p.ch();
        if (c === '\\')
            p.i += 2;
        else if (c === '$')
            p.readDollar(parts, true);
        else if (c === '`')
            parts.push(p.readBacktick());
        else
            p.i++;
    }
    return subsOf(parts);
}
class Parser {
    s;
    i = 0;
    pending = [];
    constructor(s) {
        this.s = s;
    }
    ch(o = 0) {
        return this.s[this.i + o];
    }
    starts(str) {
        return this.s.startsWith(str, this.i);
    }
    fail(msg) {
        throw new ParseError(`${msg} (at offset ${String(this.i)})`);
    }
    isWord(w) {
        return this.starts(w) && isMeta(this.s[this.i + w.length]);
    }
    isAnyWord(ws) {
        return ws.some((w) => this.isWord(w));
    }
    expect(c) {
        if (this.ch() !== c)
            this.fail(`expected "${c}"`);
        this.i++;
    }
    expectWord(w) {
        this.skipBlanks(true);
        if (!this.isWord(w))
            this.fail(`expected "${w}"`);
        this.i += w.length;
    }
    newline() {
        this.i++;
        if (this.pending.length > 0)
            this.readHeredocs();
    }
    skipBlanks(newlines) {
        for (;;) {
            const c = this.ch();
            if (c === ' ' || c === '\t' || c === '\r')
                this.i++;
            else if (c === '\\' && this.ch(1) === '\n')
                this.i += 2;
            else if (c === '#') {
                while (this.i < this.s.length && this.ch() !== '\n')
                    this.i++;
            }
            else if (c === '\n' && newlines)
                this.newline();
            else
                return;
        }
    }
    flushHeredocs() {
        if (this.pending.length > 0)
            this.readHeredocs();
    }
    readHeredocs() {
        const list = this.pending;
        this.pending = [];
        for (const r of list) {
            const h = r.heredoc;
            if (h === null)
                continue;
            let body = '';
            while (this.i < this.s.length) {
                let end = this.s.indexOf('\n', this.i);
                if (end < 0)
                    end = this.s.length;
                const line = this.s.slice(this.i, end);
                this.i = Math.min(end + 1, this.s.length);
                const cmp = h.strip ? line.replace(/^\t+/, '') : line;
                if (cmp === h.delim)
                    break;
                body += cmp + '\n';
            }
            h.body = body;
            if (!h.quoted)
                h.subs = scanExpansions(body);
        }
    }
    parseSeq(stop) {
        const items = [];
        for (;;) {
            this.skipBlanks(true);
            if (this.i >= this.s.length || stop())
                break;
            items.push(this.parseAndOr());
            this.skipBlanks(false);
            const c = this.ch();
            const n = this.ch(1);
            if (c === ';' && n !== ';' && n !== '&') {
                this.i++;
                continue;
            }
            if (c === '&' && n !== '&' && n !== '>') {
                this.i++;
                continue;
            }
            if (c === '\n') {
                this.newline();
                continue;
            }
            if (this.i >= this.s.length || stop())
                break;
            this.fail(`unexpected "${c ?? ''}"`);
        }
        return items.length === 1 && items[0] !== undefined ? items[0] : { t: 'seq', items };
    }
    parseAndOr() {
        const items = [this.parsePipeline()];
        for (;;) {
            this.skipBlanks(false);
            if (this.starts('&&') || this.starts('||')) {
                this.i += 2;
                this.skipBlanks(true);
                items.push(this.parsePipeline());
            }
            else
                break;
        }
        return items.length === 1 && items[0] !== undefined ? items[0] : { t: 'andor', items };
    }
    parsePipeline() {
        for (;;) {
            this.skipBlanks(false);
            if (this.isWord('!'))
                this.i++;
            else if (this.isWord('time')) {
                this.i += 4;
                this.skipBlanks(false);
                if (this.isWord('-p'))
                    this.i += 2;
            }
            else
                break;
        }
        const cmds = [this.parseCommand()];
        for (;;) {
            this.skipBlanks(false);
            if (this.ch() === '|' && this.ch(1) !== '|') {
                this.i += this.ch(1) === '&' ? 2 : 1;
                this.skipBlanks(true);
                cmds.push(this.parseCommand());
            }
            else
                break;
        }
        return cmds.length === 1 && cmds[0] !== undefined ? cmds[0] : { t: 'pipeline', cmds };
    }
    withRedirs(node) {
        for (;;) {
            this.skipBlanks(false);
            if (!this.atRedir())
                return node;
            node.redirs.push(this.parseRedir());
        }
    }
    parseCommand() {
        this.skipBlanks(false);
        const c = this.ch();
        if (c === '(') {
            if (this.ch(1) === '(') {
                const w = this.readArith(2);
                return this.withRedirs({ t: 'compound', kind: 'arith', bodies: [], words: [w], redirs: [], sets: w.raw });
            }
            this.i++;
            const body = this.parseSeq(() => this.ch() === ')');
            this.expect(')');
            return this.withRedirs({ t: 'subshell', body, redirs: [] });
        }
        if (this.isWord('{')) {
            this.i++;
            const body = this.parseSeq(() => this.isWord('}'));
            this.expectWord('}');
            return this.withRedirs({ t: 'group', body, redirs: [] });
        }
        if (this.isWord('if'))
            return this.parseIf();
        if (this.isWord('while') || this.isWord('until'))
            return this.parseWhile();
        if (this.isWord('for') || this.isWord('select'))
            return this.parseFor();
        if (this.isWord('case'))
            return this.parseCase();
        if (this.isWord('[['))
            return this.parseCond();
        if (this.isWord('function'))
            return this.parseFunction();
        if (this.isWord('coproc')) {
            // coproc [NAME] command: the command runs in a subshell; only a compound one has a name.
            this.i += 6;
            this.skipBlanks(false);
            const named = /^[A-Za-z_]\w*[ \t]+(?=\{\s|\(|\[\[\s|(?:if|for|while|until|case|select)\s)/.exec(this.s.slice(this.i, this.i + 200));
            if (named !== null && !/^(if|for|while|until|case|select)\s/.test(named[0]))
                this.i += named[0].length;
            return { t: 'subshell', body: this.parseCommand(), redirs: [] };
        }
        return this.parseSimple();
    }
    parseIf() {
        this.i += 2;
        const bodies = [];
        bodies.push(this.parseSeq(() => this.isWord('then')));
        this.expectWord('then');
        bodies.push(this.parseSeq(() => this.isAnyWord(['elif', 'else', 'fi'])));
        for (;;) {
            if (this.isWord('elif')) {
                this.i += 4;
                bodies.push(this.parseSeq(() => this.isWord('then')));
                this.expectWord('then');
                bodies.push(this.parseSeq(() => this.isAnyWord(['elif', 'else', 'fi'])));
            }
            else if (this.isWord('else')) {
                this.i += 4;
                bodies.push(this.parseSeq(() => this.isWord('fi')));
            }
            else {
                this.expectWord('fi');
                break;
            }
        }
        return this.withRedirs({ t: 'compound', kind: 'if', bodies, words: [], redirs: [] });
    }
    parseWhile() {
        this.i += 5;
        const cond = this.parseSeq(() => this.isWord('do'));
        this.expectWord('do');
        const body = this.parseSeq(() => this.isWord('done'));
        this.expectWord('done');
        return this.withRedirs({ t: 'compound', kind: 'loop', bodies: [cond, body], words: [], redirs: [] });
    }
    parseFor() {
        this.i += this.isWord('for') ? 3 : 6;
        this.skipBlanks(false);
        const words = [];
        let sets;
        if (this.starts('((')) {
            const w = this.readArith(2);
            words.push(w);
            sets = w.raw;
        }
        else {
            sets = this.readWord().raw;
            this.skipBlanks(true);
            if (this.isWord('in')) {
                this.i += 2;
                for (;;) {
                    this.skipBlanks(false);
                    const c = this.ch();
                    if (c === undefined || c === ';' || c === '\n')
                        break;
                    const w = this.readWord();
                    if (w.raw === '')
                        this.fail('unexpected character in for list');
                    words.push(w);
                }
            }
        }
        this.skipBlanks(false);
        if (this.ch() === ';')
            this.i++;
        this.expectWord('do');
        const body = this.parseSeq(() => this.isWord('done'));
        this.expectWord('done');
        return this.withRedirs({ t: 'compound', kind: 'for', bodies: [body], words, redirs: [], sets });
    }
    parseCase() {
        this.i += 4;
        this.skipBlanks(false);
        const words = [this.readWord()];
        this.expectWord('in');
        const bodies = [];
        for (;;) {
            this.skipBlanks(true);
            if (this.isWord('esac')) {
                this.i += 4;
                break;
            }
            if (this.i >= this.s.length)
                this.fail('unterminated case');
            if (this.ch() === '(')
                this.i++;
            for (;;) {
                this.skipBlanks(false);
                const w = this.readWord();
                if (w.raw === '')
                    this.fail('bad case pattern');
                words.push(w);
                this.skipBlanks(false);
                if (this.ch() === '|') {
                    this.i++;
                    continue;
                }
                break;
            }
            this.expect(')');
            bodies.push(this.parseSeq(() => this.starts(';;') || this.starts(';&') || this.isWord('esac')));
            if (this.starts(';;&'))
                this.i += 3;
            else if (this.starts(';;') || this.starts(';&'))
                this.i += 2;
        }
        return this.withRedirs({ t: 'compound', kind: 'case', bodies, words, redirs: [] });
    }
    parseCond() {
        this.i += 2;
        const words = [];
        for (;;) {
            this.skipBlanks(true);
            if (this.isWord(']]')) {
                this.i += 2;
                break;
            }
            const c = this.ch();
            if (c === undefined)
                this.fail('unterminated [[');
            if ('&|<>()!'.includes(c)) {
                this.i++;
                continue;
            }
            const w = this.readWord();
            if (w.raw === '')
                this.i++;
            else
                words.push(w);
        }
        return this.withRedirs({ t: 'compound', kind: 'cond', bodies: [], words, redirs: [] });
    }
    parseFunction() {
        this.i += 8;
        this.skipBlanks(false);
        const name = this.readWord();
        this.skipBlanks(false);
        if (this.ch() === '(') {
            this.i++;
            this.skipBlanks(false);
            this.expect(')');
        }
        this.skipBlanks(true);
        return { t: 'func', name: name.raw, body: this.parseCommand() };
    }
    parseSimple() {
        const assigns = [];
        const words = [];
        const redirs = [];
        for (;;) {
            this.skipBlanks(false);
            if (this.i >= this.s.length)
                break;
            if (this.atRedir()) {
                redirs.push(this.parseRedir());
                continue;
            }
            const c = this.ch();
            if (c === '(' && words.length === 1 && assigns.length === 0 && redirs.length === 0) {
                this.i++;
                this.skipBlanks(false);
                this.expect(')');
                this.skipBlanks(true);
                const first = words[0];
                return { t: 'func', name: first === undefined ? '' : first.raw, body: this.parseCommand() };
            }
            if (isMeta(c) && !((c === '<' || c === '>') && this.ch(1) === '('))
                break;
            const w = this.readWord();
            if (w.raw === '')
                this.fail(`unexpected "${c ?? ''}"`);
            if (words.length === 0) {
                const a = asAssign(w);
                if (a !== null) {
                    assigns.push(a);
                    continue;
                }
            }
            words.push(w);
        }
        if (assigns.length === 0 && words.length === 0 && redirs.length === 0)
            this.fail('empty command');
        return { t: 'simple', assigns, words, redirs };
    }
    atRedir() {
        let j = this.i;
        while (j < this.s.length && /[0-9]/.test(this.s[j] ?? ''))
            j++;
        const c = this.s[j];
        const n = this.s[j + 1];
        if (c === '<' || c === '>')
            return !(n === '(' && j === this.i);
        return j === this.i && c === '&' && n === '>';
    }
    parseRedir() {
        const start = this.i;
        while (/[0-9]/.test(this.ch() ?? ''))
            this.i++;
        const fd = this.i > start ? this.s.slice(start, this.i) : null;
        const op = REDIR_OPS.find((o) => this.starts(o));
        if (op === undefined)
            this.fail('bad redirection');
        this.i += op.length;
        this.skipBlanks(false);
        const target = this.readWord();
        if (target.raw === '')
            this.fail('missing redirection target');
        if (op === '<<' || op === '<<-') {
            const quoted = /['"\\]/.test(target.raw);
            const delim = target.parts.map((p) => (p.k === 'lit' ? p.text : p.k === 'var' ? `$${p.name}` : '')).join('');
            const r = { fd, op, target, heredoc: { delim, quoted, strip: op === '<<-', body: '', subs: [] } };
            this.pending.push(r);
            return r;
        }
        return { fd, op, target, heredoc: null };
    }
    readWord() {
        const start = this.i;
        const parts = [];
        for (;;) {
            const c = this.ch();
            if (c === undefined)
                break;
            if ((c === '<' || c === '>') && this.ch(1) === '(' && this.i === start) {
                this.i += 2;
                const body = this.parseSeq(() => this.ch() === ')');
                this.expect(')');
                parts.push({ k: 'dyn', subs: [body] });
                continue;
            }
            if (isMeta(c)) {
                if (c === '(' && /^[A-Za-z_][A-Za-z0-9_]*\+?=$/.test(this.s.slice(start, this.i))) {
                    parts.push(...this.readArith(1).parts);
                    continue;
                }
                break;
            }
            if (c === '\\') {
                const n = this.ch(1);
                if (n === '\n')
                    this.i += 2;
                else if (n === undefined) {
                    addLit(parts, '\\', true);
                    this.i++;
                }
                else {
                    addLit(parts, n, true);
                    this.i += 2;
                }
                continue;
            }
            if (c === "'") {
                const end = this.s.indexOf("'", this.i + 1);
                if (end < 0)
                    this.fail('unterminated single quote');
                addLit(parts, this.s.slice(this.i + 1, end), true);
                this.i = end + 1;
                continue;
            }
            if (c === '"') {
                this.readDouble(parts);
                continue;
            }
            if (c === '$') {
                this.readDollar(parts, false);
                continue;
            }
            if (c === '`') {
                parts.push(this.readBacktick());
                continue;
            }
            if (c === '~' && this.i === start) {
                const n = this.ch(1);
                if (n === '/' || isMeta(n)) {
                    parts.push({ k: 'tilde' });
                    this.i++;
                    continue;
                }
            }
            addLit(parts, c, false);
            this.i++;
        }
        return { parts, raw: this.s.slice(start, this.i) };
    }
    readDouble(parts) {
        this.i++;
        addLit(parts, '', true);
        for (;;) {
            const c = this.ch();
            if (c === undefined)
                this.fail('unterminated double quote');
            if (c === '"') {
                this.i++;
                return;
            }
            if (c === '\\') {
                const n = this.ch(1);
                if (n === '\n')
                    this.i += 2;
                else if (n !== undefined && '$`"\\'.includes(n)) {
                    addLit(parts, n, true);
                    this.i += 2;
                }
                else {
                    addLit(parts, '\\', true);
                    this.i++;
                }
                continue;
            }
            if (c === '$') {
                this.readDollar(parts, true);
                continue;
            }
            if (c === '`') {
                parts.push(this.readBacktick());
                continue;
            }
            addLit(parts, c, true);
            this.i++;
        }
    }
    readDollar(parts, inDouble) {
        const n = this.ch(1);
        if (n === '(') {
            if (this.ch(2) === '(') {
                this.i++;
                parts.push(...this.readArith(2).parts);
                return;
            }
            this.i += 2;
            const body = this.parseSeq(() => this.ch() === ')');
            this.expect(')');
            parts.push({ k: 'dyn', subs: [body] });
            return;
        }
        if (n === '{') {
            parts.push(this.readBrace());
            return;
        }
        if (n === "'" && !inDouble) {
            this.i += 2;
            addLit(parts, this.readAnsiC(), true);
            return;
        }
        if (n === '"' && !inDouble) {
            this.i++;
            this.readDouble(parts);
            return;
        }
        if (n !== undefined && /[A-Za-z_]/.test(n)) {
            let j = this.i + 1;
            while (j < this.s.length && /[A-Za-z0-9_]/.test(this.s[j] ?? ''))
                j++;
            parts.push({ k: 'var', name: this.s.slice(this.i + 1, j) });
            this.i = j;
            return;
        }
        if (n !== undefined && /[0-9@*#?$!-]/.test(n)) {
            this.i += 2;
            parts.push({ k: 'dyn', subs: [] });
            return;
        }
        addLit(parts, '$', inDouble);
        this.i++;
    }
    /** `((...))`, `$((...))` (called at the first paren) or `name=(...)`: balanced parens. */
    readArith(open) {
        const start = this.i;
        let depth = 0;
        let j = this.i;
        for (;;) {
            const c = this.s[j];
            if (c === undefined)
                this.fail('unterminated parenthesis');
            if (c === "'" || c === '"') {
                const end = this.s.indexOf(c, j + 1);
                if (end < 0)
                    this.fail('unterminated quote');
                j = end + 1;
                continue;
            }
            if (c === '(')
                depth++;
            else if (c === ')') {
                depth--;
                if (depth === 0)
                    break;
            }
            j++;
        }
        const content = this.s.slice(start + open, j - (open - 1));
        this.i = j + 1;
        return { parts: [{ k: 'dyn', subs: scanExpansions(content) }], raw: this.s.slice(start, this.i) };
    }
    readBrace() {
        const start = this.i;
        this.i += 2;
        const parts = [];
        let depth = 1;
        while (depth > 0) {
            const c = this.ch();
            if (c === undefined)
                this.fail('unterminated ${');
            if (c === '}') {
                depth--;
                this.i++;
            }
            else if (c === '{') {
                depth++;
                this.i++;
            }
            else if (c === '\\')
                this.i += 2;
            else if (c === "'") {
                const end = this.s.indexOf("'", this.i + 1);
                if (end < 0)
                    this.fail('unterminated quote');
                this.i = end + 1;
            }
            else if (c === '"')
                this.readDouble(parts);
            else if (c === '$')
                this.readDollar(parts, true);
            else if (c === '`')
                parts.push(this.readBacktick());
            else
                this.i++;
        }
        const inner = this.s.slice(start + 2, this.i - 1);
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(inner))
            return { k: 'var', name: inner };
        return { k: 'dyn', subs: subsOf(parts) };
    }
    readAnsiC() {
        let out = '';
        for (;;) {
            const c = this.ch();
            if (c === undefined)
                this.fail("unterminated $'");
            if (c === "'") {
                this.i++;
                return out;
            }
            if (c !== '\\') {
                out += c;
                this.i++;
                continue;
            }
            const n = this.ch(1) ?? '';
            this.i += 2;
            const simple = {
                n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v',
                '\\': '\\', "'": "'", '"': '"', '?': '?',
            };
            const mapped = simple[n];
            if (mapped !== undefined) {
                out += mapped;
                continue;
            }
            const rest = this.s.slice(this.i);
            if (n === 'x' || n === 'u' || n === 'U') {
                const max = n === 'x' ? 2 : n === 'u' ? 4 : 8;
                const m = new RegExp(`^[0-9a-fA-F]{1,${String(max)}}`).exec(rest);
                if (m === null)
                    out += `\\${n}`;
                else {
                    out += String.fromCodePoint(parseInt(m[0], 16));
                    this.i += m[0].length;
                }
                continue;
            }
            if (n === 'c') {
                const x = this.ch() ?? '';
                out += String.fromCharCode(x.charCodeAt(0) & 0x1f);
                this.i++;
                continue;
            }
            if (/[0-7]/.test(n)) {
                const m = /^[0-7]{0,2}/.exec(rest);
                const digits = n + (m === null ? '' : m[0]);
                out += String.fromCharCode(parseInt(digits, 8));
                this.i += digits.length - 1;
                continue;
            }
            out += `\\${n}`;
        }
    }
    readBacktick() {
        let j = this.i + 1;
        let content = '';
        for (;;) {
            const c = this.s[j];
            if (c === undefined)
                this.fail('unterminated backquote');
            if (c === '`')
                break;
            const n = this.s[j + 1];
            if (c === '\\' && (n === '`' || n === '\\' || n === '$')) {
                content += n;
                j += 2;
                continue;
            }
            content += c;
            j++;
        }
        this.i = j + 1;
        return { k: 'dyn', subs: [parseScript(content)] };
    }
}
function asAssign(w) {
    const first = w.parts[0];
    if (first === undefined || first.k !== 'lit' || first.quoted)
        return null;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\+?=/.exec(first.text);
    if (m === null || m[1] === undefined)
        return null;
    const rest = first.text.slice(m[0].length);
    // The shell expands a ~ right after the = as well.
    const home = /^~(?=\/|$)/.test(rest) && (rest.length > 1 || w.parts.length === 1);
    const text = home ? rest.slice(1) : rest;
    const parts = home ? [{ k: 'tilde' }] : [];
    if (text !== '')
        parts.push({ k: 'lit', text, quoted: false });
    parts.push(...w.parts.slice(1));
    return { name: m[1], value: { parts, raw: w.raw.slice(m[0].length) } };
}
