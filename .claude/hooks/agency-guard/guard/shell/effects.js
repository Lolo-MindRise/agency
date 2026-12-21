// The files a command writes, appends to, creates or deletes, as far as its words tell.
// Rules use this for N3 (untracked files), N1 and R5 (config and lockfiles) and R3.
import { statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseGit, splitArgs } from "./gitargs.js";
import { exact, pathOf } from "./words.js";
function isDir(p) {
    try {
        return statSync(p).isDirectory();
    }
    catch {
        return false;
    }
}
function target(w, cmd, kind, how, recursive = false) {
    return { path: pathOf(w, cmd.cwd), exact: exact(w), kind, recursive, how };
}
/** Splits options from operands; returns operands and the option words seen. */
function operands(args, values) {
    const ops = [];
    const opts = [];
    const vals = new Map();
    let done = false;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === undefined)
            break;
        const t = a.text;
        if (!done && t === '--') {
            done = true;
            continue;
        }
        if (!done && t.startsWith('-') && t.length > 1 && !a.dynamic) {
            const eq = t.indexOf('=');
            if (t.startsWith('--') && eq > 0) {
                opts.push(t.slice(0, eq));
                vals.set(t.slice(0, eq), { ...a, text: t.slice(eq + 1) });
            }
            else {
                opts.push(t);
                if (values.includes(t)) {
                    const v = args[i + 1];
                    if (v !== undefined)
                        vals.set(t, v);
                    i++;
                }
            }
            continue;
        }
        ops.push(a);
    }
    return { ops, opts, vals };
}
function shortHas(opts, letters, longs = []) {
    return opts.some((o) => (o.startsWith('--') ? longs.includes(o) : [...o.slice(1)].some((c) => letters.includes(c))));
}
const NOT_FILES = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;
function copyLike(cmd, args, name, out) {
    const values = ['-t', '--target-directory', '-S', '--suffix', '-m', '--mode', '-o', '--owner', '-g', '--group'];
    const { ops, opts, vals } = operands(args, values);
    if (name === 'install' && shortHas(opts, 'd', ['--directory'])) {
        for (const o of ops)
            out.push(target(o, cmd, 'create', 'install -d'));
        return;
    }
    const tdir = vals.get('-t') ?? vals.get('--target-directory');
    let dests = [];
    let srcs;
    if (tdir !== undefined) {
        srcs = ops;
        const base = pathOf(tdir, cmd.cwd);
        dests = srcs.map((s) => ({
            path: base === null ? null : join(base, basename(s.text.replaceAll('\u0000', '*'))),
            exact: exact(tdir) && exact(s), kind: 'overwrite', recursive: false, how: name,
        }));
    }
    else {
        if (ops.length === 0)
            return;
        if (ops.length === 1 && name === 'ln') {
            const only = ops[0];
            if (only !== undefined && cmd.cwd !== null) {
                out.push({ path: join(cmd.cwd, basename(only.text)), exact: exact(only), kind: 'overwrite', recursive: false, how: name });
            }
            return;
        }
        const dest = ops[ops.length - 1];
        if (dest === undefined)
            return;
        srcs = ops.slice(0, -1);
        const dp = pathOf(dest, cmd.cwd);
        const intoDir = dp !== null && exact(dest) && !opts.includes('-T') && !opts.includes('--no-target-directory') &&
            (isDir(dp) || dest.text.endsWith('/'));
        if (intoDir && dp !== null) {
            dests = srcs.map((s) => ({
                path: join(dp, basename(s.text.replaceAll('\u0000', '*'))), exact: exact(s), kind: 'overwrite', recursive: false, how: name,
            }));
        }
        else
            dests = [target(dest, cmd, 'overwrite', name)];
    }
    out.push(...dests);
    if (name === 'mv')
        for (const s of srcs)
            out.push(target(s, cmd, 'delete', 'mv (moves it away)', true));
}
/** Files the command writes, appends to, creates or deletes. */
export function targetsOf(cmd) {
    const out = [];
    for (const r of cmd.redirs) {
        if (r.op === '<' || r.op === '<&' || r.op === '<<<')
            continue;
        if (r.op === '>&' && /^(\d+|-)$/.test(r.target.text))
            continue;
        if (!r.target.dynamic && NOT_FILES.test(r.target.text))
            continue;
        const kind = r.op === '>>' || r.op === '&>>' || r.op === '<>' ? 'append' : 'overwrite';
        out.push(target(r.target, cmd, kind, `redirection ${r.op}`));
    }
    const name = cmd.name;
    if (name === null)
        return out;
    const args = cmd.argv.slice(1);
    switch (name) {
        case 'tee': {
            const { ops, opts } = operands(args, ['--output-error']);
            const kind = shortHas(opts, 'a', ['--append']) ? 'append' : 'overwrite';
            for (const o of ops)
                if (o.dynamic || !NOT_FILES.test(o.text))
                    out.push(target(o, cmd, kind, 'tee'));
            break;
        }
        case 'cp':
        case 'mv':
        case 'ln':
        case 'install':
            copyLike(cmd, args, name, out);
            break;
        case 'rm': {
            const { ops, opts } = operands(args, []);
            const rec = shortHas(opts, 'rR', ['--recursive']);
            for (const o of ops)
                out.push(target(o, cmd, 'delete', 'rm', rec));
            break;
        }
        case 'unlink':
            for (const o of operands(args, []).ops)
                out.push(target(o, cmd, 'delete', 'unlink'));
            break;
        case 'shred': {
            const { ops, opts } = operands(args, ['-n', '-s', '--iterations', '--size', '--random-source']);
            const kind = shortHas(opts, 'u', ['--remove']) ? 'delete' : 'overwrite';
            for (const o of ops)
                out.push(target(o, cmd, kind, 'shred'));
            break;
        }
        case 'truncate': {
            for (const o of operands(args, ['-s', '-r', '--size', '--reference']).ops)
                out.push(target(o, cmd, 'overwrite', 'truncate'));
            break;
        }
        case 'touch':
            for (const o of operands(args, ['-d', '-r', '-t', '--date', '--reference']).ops)
                out.push(target(o, cmd, 'create', 'touch'));
            break;
        case 'mkdir':
            for (const o of operands(args, ['-m', '--mode']).ops)
                out.push(target(o, cmd, 'create', 'mkdir'));
            break;
        case 'chmod':
        case 'chown':
        case 'chgrp': {
            const { ops, opts } = operands(args, []);
            const files = opts.some((o) => o === '--reference') ? ops : ops.slice(1);
            for (const o of files)
                out.push(target(o, cmd, 'create', name));
            break;
        }
        case 'sed': {
            const { ops, opts } = operands(args, ['-e', '-f', '--expression', '--file', '-l', '--line-length']);
            const inPlace = opts.some((o) => o === '--in-place' || (/^-[a-zA-Z]*i/.test(o) && !o.startsWith('--')));
            if (!inPlace)
                break;
            const hasScript = opts.some((o) => ['-e', '-f', '--expression', '--file'].includes(o));
            for (const o of hasScript ? ops : ops.slice(1))
                out.push(target(o, cmd, 'overwrite', 'sed -i'));
            break;
        }
        case 'perl': {
            const { ops, opts } = operands(args, ['-e', '-E', '-M', '-m', '-I']);
            const inPlace = opts.some((o) => /^-[a-zA-Z]*i/.test(o) && !o.startsWith('--'));
            if (!inPlace)
                break;
            const hasCode = opts.some((o) => /^-[a-zA-Z]*[eE]/.test(o));
            for (const o of hasCode ? ops : ops.slice(1))
                out.push(target(o, cmd, 'overwrite', 'perl -i'));
            break;
        }
        case 'dd':
            for (const a of args)
                if (a.text.startsWith('of='))
                    out.push(target({ ...a, text: a.text.slice(3) }, cmd, 'overwrite', 'dd'));
            break;
        case 'sort': {
            const { vals } = operands(args, ['-o', '--output', '-k', '-t', '-S', '-T']);
            const o = vals.get('-o') ?? vals.get('--output');
            if (o !== undefined)
                out.push(target(o, cmd, 'overwrite', 'sort -o'));
            break;
        }
        case 'curl':
        case 'wget': {
            const { vals } = operands(args, ['-o', '--output', '-O', '--output-document', '-P', '--directory-prefix']);
            const o = name === 'curl' ? (vals.get('-o') ?? vals.get('--output')) : (vals.get('-O') ?? vals.get('--output-document'));
            if (o !== undefined && o.text !== '-')
                out.push(target(o, cmd, 'overwrite', `${name} output`));
            break;
        }
        case 'tar':
        case 'bsdtar': {
            const first = args[0]?.text ?? '';
            const extract = args.some((a) => a.text === '--extract' || a.text === '--get' || (/^-[a-zA-Z]*x/.test(a.text) && !a.text.startsWith('--'))) ||
                (/^[a-zA-Z]+$/.test(first) && first.includes('x'));
            if (!extract)
                break;
            const { vals } = operands(args, ['-C', '--directory', '-f', '--file']);
            const dir = vals.get('-C') ?? vals.get('--directory');
            out.push(dir === undefined ? bulkCwd(cmd, 'tar -x') : { ...target(dir, cmd, 'bulk-write', 'tar -x'), recursive: true });
            break;
        }
        case 'unzip': {
            const { opts, vals } = operands(args, ['-d', '-x']);
            if (opts.some((o) => ['-l', '-t', '-v', '-Z', '-p'].includes(o)))
                break;
            const d = vals.get('-d');
            out.push(d === undefined ? bulkCwd(cmd, 'unzip') : { ...target(d, cmd, 'bulk-write', 'unzip'), recursive: true });
            break;
        }
        case 'rsync': {
            const { ops, opts } = operands(args, ['-e', '--rsh', '--exclude', '--include', '--filter', '-f', '--files-from', '--rsync-path', '--log-file', '--backup-dir', '--partial-dir', '-T', '--temp-dir']);
            const dest = ops[ops.length - 1];
            if (dest === undefined || ops.length < 2 || /^[^/]*:/.test(dest.text))
                break;
            const del = opts.some((o) => o.startsWith('--delete') || o === '--remove-source-files');
            out.push({ ...target(dest, cmd, del ? 'bulk-delete' : 'bulk-write', del ? 'rsync --delete' : 'rsync'), recursive: true });
            break;
        }
        case 'patch':
            out.push(bulkCwd(cmd, 'patch'));
            break;
        case 'find': {
            const starts = [];
            for (const a of args) {
                if (a.text.startsWith('-') || a.text === '(' || a.text === '!')
                    break;
                starts.push(a);
            }
            const roots = starts.length > 0 ? starts : [{ text: '.', dynamic: false, glob: false, raw: '.' }];
            if (args.some((a) => a.text === '-delete'))
                for (const r of roots)
                    out.push({ ...target(r, cmd, 'bulk-delete', 'find -delete'), recursive: true });
            for (let i = 0; i < args.length; i++) {
                const t = args[i]?.text ?? '';
                const v = args[i + 1];
                if (['-fprint', '-fprint0', '-fprintf', '-fls'].includes(t) && v !== undefined)
                    out.push(target(v, cmd, 'overwrite', `find ${t}`));
            }
            break;
        }
        case 'git':
            gitTargets(cmd, out);
            break;
    }
    return out;
}
function bulkCwd(cmd, how) {
    return { path: cmd.cwd, exact: true, kind: 'bulk-write', recursive: true, how };
}
function gitTargets(cmd, out) {
    const inv = parseGit(cmd.argv.slice(1), cmd.cwd);
    const sub = inv.sub?.text;
    const at = { ...cmd, cwd: inv.cwd };
    if (sub === 'checkout' || sub === 'restore') {
        const { positional, afterDashDash, options } = splitArgs(inv.args, ['-s', '--source', '-b', '-B', '--orphan', '--conflict', '--pathspec-from-file']);
        let paths = [];
        if (afterDashDash !== null)
            paths = afterDashDash;
        else if (sub === 'restore')
            paths = positional;
        else if (positional.length >= 2 && !options.some((o) => ['-b', '-B', '--orphan'].includes(o.text)))
            paths = positional.slice(1);
        for (const p of paths)
            out.push(target(p, at, 'overwrite', `git ${sub}`));
    }
    if (sub === 'worktree' && inv.args[0]?.text === 'remove') {
        const { positional, options } = splitArgs(inv.args.slice(1));
        if (options.some((o) => o.text === '--force' || o.text === '-f')) {
            for (const p of positional)
                out.push({ ...target(p, at, 'bulk-delete', 'git worktree remove --force'), recursive: true });
        }
    }
}
/** Source operands of copy-like commands (for R4: copying a protected script). */
export function sourcesOf(cmd) {
    const name = cmd.name;
    if (name === null || !['cp', 'mv', 'ln', 'install', 'rsync', 'scp'].includes(name))
        return [];
    const { ops, vals } = operands(cmd.argv.slice(1), ['-t', '--target-directory', '-S', '--suffix', '-m', '-o', '-g', '-e']);
    const hasT = vals.has('-t') || vals.has('--target-directory');
    return hasT ? ops : ops.slice(0, -1);
}
