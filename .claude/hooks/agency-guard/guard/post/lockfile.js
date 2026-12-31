// Reads a pnpm-lock.yaml line by line, and says how two of them differ (plan 0003, D29).
//
// There is no YAML parser in the guard. This one reads only the form that pnpm itself writes,
// and names the first line that has another one: YAML has many ways to write the same thing,
// and a program could use one that pnpm reads differently from this file. A lockfile with such
// a line can still be described, but not completely, so an approval of it is not remembered.
import { posix } from 'node:path';
const SEP = ' › ';
const indentOf = (l) => l.length - l.trimStart().length;
/** A key or a value as pnpm writes it: plain, or in single quotes. Null for any other form. */
function plain(text) {
    const quoted = /^'((?:[^']|'')*)'$/.exec(text);
    if (quoted !== null)
        return (quoted[1] ?? '').replaceAll("''", "'");
    return /^[^\s'"&*!?#{}[\],|>%@`][^\s]*$/.test(text) && !text.includes(': ') ? text : null;
}
/** The package a key in `packages` names. The version of one with an address comes from its entry. */
function locked(id) {
    const at = id.indexOf('@', 1);
    return at < 0 ? { id, name: id, version: '', source: '' } : { id, name: id.slice(0, at), version: id.slice(at + 1), source: '' };
}
export function parseLock(text) {
    const lock = { packages: [], lines: [], importers: [], problem: null };
    const lines = text.split('\n');
    let section = '';
    let sections = new Set();
    let ids = new Set();
    let pkg = null;
    let prop = '';
    /** The indentation of a key whose value is a block of text, while that text lasts. */
    let block = null;
    let above = [];
    const next = (i) => {
        for (let k = i + 1; k < lines.length; k++)
            if (lines[k]?.trim() !== '')
                return lines[k] ?? '';
        return '';
    };
    lines.forEach((line, i) => {
        const odd = () => {
            lock.problem ??= `line ${String(i + 1)}`;
        };
        const body = line.trim();
        if (body === '')
            return;
        const indent = indentOf(line);
        if (block !== null && indent <= block)
            block = null;
        if (/[\t\r\u0085\u2028\u2029\uFEFF]/.test(line))
            odd();
        if (line === '---') {
            if (i > 0 && sections.size === 0)
                odd();
            section = '';
            sections = new Set();
            ids = new Set();
            pkg = null;
            above = [];
            return;
        }
        if (block === null) {
            // Anchors, aliases, tags, merges, long keys and comments: pnpm writes none of them.
            if (/^(- )*[&*!?#]|^<<|: [&*!]|\s#/.test(body))
                odd();
            if (/: [|>][+-]?\d?$/.test(line))
                block = indent;
        }
        if (indent === 0) {
            const m = /^([A-Za-z]\w*):(?: (.*))?$/.exec(line);
            section = m?.[1] ?? '';
            pkg = null;
            above = [{ indent: 0, text: section }];
            if (m === null || sections.has(section))
                odd();
            sections.add(section);
            if (section === 'packages' && m?.[2] !== undefined && m[2] !== '{}')
                odd();
            if (section === 'lockfileVersion' && !/^'9\.\d+'$/.test(m?.[2] ?? ''))
                odd();
            if (m === null || (m[2] !== undefined && section !== 'packages'))
                lock.lines.push(line);
            return;
        }
        if (section === 'importers' && indent === 2) {
            const dir = plain(body.replace(/:( \{\})?$/, ''));
            if (dir === null)
                odd();
            else
                lock.importers.push(dir);
        }
        if (section === 'packages') {
            if (indent === 2) {
                const id = body.endsWith(':') ? plain(body.slice(0, -1)) : null;
                if (id === null || ids.has(id))
                    odd();
                pkg = locked(id ?? body);
                ids.add(pkg.id);
                lock.packages.push(pkg);
                prop = '';
            }
            else if (indent === 4) {
                const m = /^([A-Za-z]\w*):(?: (.*))?$/.exec(body);
                if (m === null || pkg === null)
                    odd();
                prop = m?.[1] ?? '';
                if (prop === 'version' && pkg !== null)
                    pkg.version = plain(m?.[2] ?? '') ?? pkg.version;
            }
            else if (indent < 6)
                odd();
            if (indent > 2 && prop === 'resolution' && pkg !== null) {
                pkg.source += `${pkg.source === '' ? '' : ' '}${body.replace(/^resolution: ?/, '')}`;
                return;
            }
        }
        while ((above.at(-1)?.indent ?? 0) >= indent)
            above.pop();
        above.push({ indent, text: body });
        // A key alone is only the start of the lines below it, unless there are none.
        if (body.endsWith(':') && indentOf(next(i)) > indent)
            return;
        if (section === 'packages' && indent === 2)
            return;
        lock.lines.push(above.map((a, k) => (k < above.length - 1 ? a.text.replace(/:$/, '') : a.text)).join(SEP));
    });
    return lock;
}
/** What is in one list and not in the other, both ways, counting repeats. */
export function split(a, b, key) {
    const count = new Map();
    for (const x of b)
        count.set(key(x), (count.get(key(x)) ?? 0) + 1);
    const gone = a.filter((x) => {
        const n = count.get(key(x)) ?? 0;
        if (n > 0)
            count.set(key(x), n - 1);
        return n === 0;
    });
    const fresh = b.filter((x) => {
        const n = count.get(key(x)) ?? 0;
        if (n > 0)
            count.set(key(x), n - 1);
        return n > 0;
    });
    return { gone, fresh };
}
/** Changes as text: a name with what it was and what it is. */
export function pairs(gone, fresh, show = (v) => v) {
    const left = [...fresh];
    const out = [];
    const line = (name, from, to) => {
        if ((from ?? '') === '' && (to ?? '') === '')
            out.push(`${name} ${to === null ? '(gone)' : '(new)'}`);
        else
            out.push(`${name}: ${from === null ? '(none)' : show(from)} → ${to === null ? '(none)' : show(to)}`);
    };
    for (const g of gone) {
        const k = left.findIndex((f) => f.name === g.name);
        line(g.name, g.value, k < 0 ? null : (left.splice(k, 1)[0]?.value ?? null));
    }
    for (const f of left)
        line(f.name, null, f.value);
    return out;
}
/** `a › b: value` as a name and a value. */
export function named(line) {
    const at = line.lastIndexOf(': ');
    return at < 0 ? { name: line, value: '' } : { name: line.slice(0, at), value: line.slice(at + 2) };
}
const isVersion = (v) => /^\d+\.\d+\.\d+/.test(v);
/** Where a package comes from, part by part: its address, integrity, tarball, commit... */
function parts(p) {
    const spec = p.id.slice(p.name.length + 1);
    const out = isVersion(spec) ? [] : [{ name: 'address', value: spec }];
    for (const m of p.source.matchAll(/([A-Za-z]\w*): ('(?:[^']|'')*'|[^,}\s]+)/g))
        out.push({ name: m[1] ?? '', value: m[2] ?? '' });
    if (p.source !== '' && !p.source.includes(': '))
        out.push({ name: 'resolution', value: p.source });
    return out;
}
const fromRegistry = (p) => parts(p).map((x) => x.name).join() === 'integrity';
const signature = (p) => `${p.id} ${p.source}`;
const describe = (p) => parts(p).map((x) => `${x.name} ${x.value}`).join(', ') || 'nothing says where it comes from';
function group(list) {
    const out = new Map();
    for (const p of list) {
        const key = `${p.name} ${p.version}`;
        const same = out.get(key) ?? [];
        if (!same.some((x) => signature(x) === signature(p)))
            out.set(key, [...same, p].sort((a, b) => (signature(a) < signature(b) ? -1 : 1)));
    }
    return out;
}
/** An address that is not the registry's, in a line that says how packages refer to each other. */
const ELSEWHERE = /(^|[\s@('])(link|file|portal|git|git\+\w+|https?|ssh):/;
export function diffLocks(before, after) {
    const out = { changed: [], elsewhere: [], added: [], removed: [], versions: [], other: [], related: [] };
    const was = group(before.packages);
    const is = group(after.packages);
    const touched = new Set();
    const touch = (list) => {
        for (const p of list)
            touched.add(p.id);
    };
    for (const [key, list] of is) {
        const old = was.get(key);
        if (old === undefined || old.map(signature).join('\n') === list.map(signature).join('\n'))
            continue;
        touch([...old, ...list]);
        const [a, b] = [old[0], list[0]];
        if (old.length === 1 && list.length === 1 && a !== undefined && b !== undefined) {
            const { gone, fresh } = split(parts(a), parts(b), (x) => `${x.name} ${x.value}`);
            const texts = pairs(gone, fresh).map((t) => t.replace(': ', ' '));
            out.changed.push(`${key}: ${texts.length > 0 ? texts.join('; ') : `resolution ${a.source} → ${b.source}`}`);
        }
        else
            out.changed.push(`${key}: ${old.map(describe).join(' and ')} → ${list.map(describe).join(' and ')}`);
    }
    const only = (a, b) => {
        const byName = new Map();
        for (const [key, list] of a) {
            if (b.has(key))
                continue;
            touch(list);
            for (const p of list.slice(0, 1))
                byName.set(p.name, [...(byName.get(p.name) ?? []), p.version]);
        }
        return byName;
    };
    const gone = only(was, is);
    const fresh = only(is, was);
    const kept = (name) => [...is].filter(([k]) => was.has(k)).flatMap(([, l]) => (l[0]?.name === name ? [l[0].version] : []));
    for (const [name, versions] of fresh) {
        const old = gone.get(name);
        if (old !== undefined)
            out.versions.push(`${name} ${old.join(', ')} → ${versions.join(', ')}`);
        else
            out.added.push(`${name} ${versions.join(', ')}${kept(name).length > 0 ? ` (next to ${kept(name).join(', ')})` : ''}`);
    }
    for (const [name, versions] of gone)
        if (!fresh.has(name))
            out.removed.push(`${name} ${versions.join(', ')}`);
    for (const [key, list] of is) {
        if (!was.has(key))
            for (const p of list)
                if (!fromRegistry(p))
                    out.elsewhere.push(`${key}: ${describe(p)}`);
    }
    const lines = split(before.lines, after.lines, (l) => l);
    /** A link from one package of the workspace to another. */
    const inside = (l) => {
        const dir = plain(l.split(SEP)[1] ?? '');
        const target = /^link:(\S+)$/.exec(plain(named(l).value) ?? '')?.[1];
        return l.startsWith('importers ') && dir !== null && target !== undefined && after.importers.includes(posix.join(dir, target));
    };
    for (const l of lines.fresh)
        if (/^(importers|snapshots) /.test(l) && ELSEWHERE.test(named(l).value) && !inside(l))
            out.elsewhere.push(l);
    const about = (l) => {
        const [top, id] = l.split(SEP);
        if (top !== 'packages' && top !== 'snapshots')
            return false;
        return touched.has((plain((id ?? '').replace(/:( \{\})?$/, '')) ?? id ?? '').replace(/\(.*$/, ''));
    };
    const text = (want) => pairs(lines.gone.filter((l) => about(l) === want).map(named), lines.fresh.filter((l) => about(l) === want).map(named));
    out.other = text(false);
    out.related = text(true);
    return out;
}
