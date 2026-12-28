// The files a command writes, appends to, creates or deletes, as far as its words tell.
// Rules use this for N3 (untracked files), N1 and R5 (config and lockfiles) and R3.
import { statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseGit, splitArgs } from "./gitargs.js";
import { parsePnpm } from "./pnpm.js";
import { DYN, exact, isShortGroup, pathOf, shortGroup } from "./words.js";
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
/**
 * Splits options from operands; returns operands, the options seen (short groups split
 * into single letters, as `-x`), the values of options in `values` (the last of each in
 * `vals`, every one in `all`). Short groups are read the way getopt does (see shortGroup),
 * so `curl -so .env` and `curl -o.env` give `-o` the value `.env`. `optional` letters take
 * only an attached value (`sed -i.bak`).
 */
function operands(args, values, optional = []) {
    const ops = [];
    const opts = [];
    const all = [];
    const keep = (key, value) => all.push({ key, value });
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
        const eq = t.indexOf('=');
        // A long option whose name is known; its value may be known only at run time.
        if (!done && t.startsWith('--') && !(eq > 0 ? t.slice(0, eq) : t).includes(DYN)) {
            if (eq > 0) {
                opts.push(t.slice(0, eq));
                keep(t.slice(0, eq), { ...a, text: t.slice(eq + 1) });
            }
            else {
                opts.push(t);
                if (values.includes(t)) {
                    const v = args[i + 1];
                    if (v !== undefined)
                        keep(t, v);
                    i++;
                }
            }
            continue;
        }
        if (!done && isShortGroup(a)) {
            const g = shortGroup(t, values, optional);
            opts.push(...g.flags);
            if (g.opt !== null) {
                opts.push(g.opt);
                if (g.attached !== null)
                    keep(g.opt, { ...a, text: g.attached });
                else if (g.takesNext) {
                    const v = args[i + 1];
                    if (v !== undefined)
                        keep(g.opt, v);
                    i++;
                }
            }
            continue;
        }
        ops.push(a);
    }
    return { ops, opts, vals: new Map(all.map((v) => [v.key, v.value])), all };
}
function shortHas(opts, letters, longs = []) {
    return opts.some((o) => (o.startsWith('--') ? longs.includes(o) : [...o.slice(1)].some((c) => letters.includes(c))));
}
const NOT_FILES = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;
// Every short option that takes a value, so a group such as -so or -Lo reads right. A
// missing letter would make the guard misread what follows it in the same group.
/** curl 8: short options with a value (not -O, which takes none in curl). */
const CURL_VALUES = ['-A', '-b', '-c', '-C', '-d', '-D', '-e', '-E', '-F', '-H', '-K', '-m', '-o', '-P', '-Q', '-r', '-t', '-T', '-u', '-U', '-w', '-x', '-X', '-y', '-Y', '-z'];
/** GNU wget: short options with a value. */
const WGET_VALUES = ['-a', '-A', '-B', '-D', '-e', '-i', '-I', '-l', '-o', '-O', '-P', '-Q', '-R', '-t', '-T', '-U', '-w', '-X'];
/** GNU tar: short options with a value. */
const TAR_VALUES = ['-b', '-C', '-f', '-F', '-g', '-H', '-I', '-K', '-L', '-N', '-T', '-V', '-X'];
// Options that name a file the program writes, and the long options with a value that are
// common enough to stand before a URL or a file.
const CURL_WRITES = ['-D', '--dump-header', '-c', '--cookie-jar', '--trace', '--trace-ascii', '--stderr', '--etag-save', '--libcurl', '--hsts', '--alt-svc', '--ssl-sessions'];
const CURL_LONG_VALUES = [
    ...CURL_WRITES, '--output', '--output-dir', '--url', '--header', '--proxy-header', '--data', '--data-raw', '--data-binary', '--data-ascii',
    '--data-urlencode', '--json', '--form', '--form-string', '--request', '--user', '--user-agent', '--referer', '--cookie', '--config',
    '--max-time', '--connect-timeout', '--retry', '--retry-delay', '--retry-max-time', '--range', '--write-out', '--upload-file', '--proxy',
    '--cacert', '--cert', '--key', '--resolve', '--connect-to', '--max-redirs', '--limit-rate', '--continue-at', '--time-cond',
    '--etag-compare', '--netrc-file', '--oauth2-bearer', '--interface', '--max-filesize', '--parallel-max', '--proto', '--ciphers',
];
const WGET_WRITES = ['-O', '--output-document', '-o', '--output-file', '-a', '--append-output', '--rejected-log', '--save-cookies', '--hsts-file'];
const WGET_LONG_VALUES = [
    ...WGET_WRITES, '--directory-prefix', '--header', '--user', '--password', '--user-agent', '--referer', '--post-data', '--post-file',
    '--method', '--body-data', '--body-file', '--input-file', '--base', '--config', '--tries', '--timeout', '--wait', '--limit-rate',
    '--level', '--accept', '--reject', '--domains', '--load-cookies', '--ca-certificate', '--certificate', '--private-key', '--execute',
];
const TAR_WRITES = ['-g', '--listed-incremental', '--index-file', '--volno-file'];
const TAR_LONG_VALUES = [
    ...TAR_WRITES, '--directory', '--file', '--files-from', '--exclude', '--exclude-from', '--transform', '--xform', '--strip-components',
    '--use-compress-program', '--owner', '--group', '--mode', '--mtime', '--format', '--label', '--newer', '--level', '--add-file',
];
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
            const { ops, opts } = operands(args, ['-e', '-f', '--expression', '--file', '-l', '--line-length'], ['-i']);
            const inPlace = opts.some((o) => o === '--in-place' || (/^-[a-zA-Z]*i/.test(o) && !o.startsWith('--')));
            if (!inPlace)
                break;
            const hasScript = opts.some((o) => ['-e', '-f', '--expression', '--file'].includes(o));
            for (const o of hasScript ? ops : ops.slice(1))
                out.push(target(o, cmd, 'overwrite', 'sed -i'));
            break;
        }
        case 'perl': {
            // -i takes the rest of its group as a suffix: perl -pie 's/a/b/' f has no -e.
            const { ops, opts } = operands(args, ['-e', '-E', '-M', '-m', '-I'], ['-i']);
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
            curlTargets(cmd, args, out);
            break;
        case 'wget':
            wgetTargets(cmd, args, out);
            break;
        case 'tar':
        case 'bsdtar':
            tarTargets(cmd, args, out);
            break;
        case 'unzip': {
            const { opts, vals } = operands(args, ['-d', '-x', '-P']);
            if (opts.some((o) => ['-l', '-t', '-v', '-Z', '-p'].includes(o)))
                break;
            const d = vals.get('-d');
            out.push(d === undefined ? bulkCwd(cmd, 'unzip') : { ...target(d, cmd, 'bulk-write', 'unzip'), recursive: true });
            break;
        }
        case 'rsync': {
            const { ops, opts } = operands(args, ['-e', '--rsh', '--exclude', '--include', '--filter', '-f', '--files-from', '--rsync-path', '--log-file', '--backup-dir', '--partial-dir', '-T', '--temp-dir', '-B', '-M']);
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
        case 'pnpm':
        case 'pn': {
            const inv = parsePnpm(args);
            const sub = inv.sub?.text ?? '';
            if (sub !== 'sbom' && sub !== 'pack')
                break;
            const at = inv.dir === null ? cmd : { ...cmd, cwd: inv.dir.dynamic ? null : pathOf(inv.dir, cmd.cwd) };
            for (const o of inv.opts)
                if (o.key === '--out' && o.value !== null)
                    out.push(target(o.value, at, 'overwrite', `pnpm ${sub} --out`));
            break;
        }
    }
    return out;
}
/** A name that is only known at run time. */
const SOME_NAME = { text: DYN, dynamic: true, glob: false, raw: '(a name the server picks)' };
/** The file name curl -O and wget take from a URL: its last segment, without the query. */
function urlFile(url, fallback) {
    const path = url.text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[?#].*$/s, '');
    const slash = path.lastIndexOf('/');
    // Without a slash there is only a host, unless the word is a variable that may hold a path.
    const name = slash >= 0 ? path.slice(slash + 1) : path.includes(DYN) ? DYN : '';
    // curl expands {a,b} and [1-3] itself.
    const text = /[{}[\]]/.test(name) ? DYN : name || fallback;
    return { ...url, text, dynamic: text.includes(DYN), glob: false };
}
/** A file name inside the folder an option gives; it is as uncertain as either of them. */
function inFolder(dir, name) {
    if (dir === undefined)
        return name;
    return { ...name, text: `${dir.text}/${name.text}`, dynamic: dir.dynamic || name.dynamic, glob: dir.glob || name.glob };
}
function curlTargets(cmd, args, out) {
    const { ops, opts, all } = operands(args, [...CURL_VALUES, ...CURL_LONG_VALUES]);
    const values = (...keys) => all.filter((v) => keys.includes(v.key)).map((v) => v.value);
    const dir = values('--output-dir').at(-1);
    for (const o of values('-o', '--output'))
        if (o.text !== '-')
            out.push(target(inFolder(dir, o), cmd, 'overwrite', 'curl output'));
    if (shortHas(opts, 'O', ['--remote-name', '--remote-name-all'])) {
        const byServer = shortHas(opts, 'J', ['--remote-header-name']);
        for (const u of [...ops, ...values('--url')]) {
            out.push(target(inFolder(dir, byServer ? SOME_NAME : urlFile(u, 'curl_response')), cmd, 'overwrite', 'curl -O'));
        }
    }
    // The other files curl writes; --output-dir does not apply to them, and - is standard output.
    for (const { key, value } of all) {
        if (CURL_WRITES.includes(key) && value.text !== '-' && value.text !== '%')
            out.push(target(value, cmd, 'overwrite', `curl ${key}`));
    }
}
function wgetTargets(cmd, args, out) {
    const { ops, opts, vals, all } = operands(args, [...WGET_VALUES, ...WGET_LONG_VALUES]);
    for (const { key, value } of all) {
        if (!WGET_WRITES.includes(key) || value.text === '-')
            continue;
        out.push(target(value, cmd, key === '-a' || key === '--append-output' ? 'append' : 'overwrite', `wget ${key}`));
    }
    if (vals.has('-O') || vals.has('--output-document') || opts.includes('--spider'))
        return;
    // Without -O the name comes from the URL. wget keeps an existing file unless -N or -c.
    const dir = vals.get('-P') ?? vals.get('--directory-prefix');
    const byServer = opts.includes('--content-disposition');
    for (const u of ops)
        out.push(target(inFolder(dir, byServer ? SOME_NAME : urlFile(u, 'index.html')), cmd, 'overwrite', 'wget'));
}
/** tar's old style, `tar czf a.tgz src`: each letter that takes a value takes the next word. */
function tarArgs(args) {
    const first = args[0];
    if (first === undefined || !/^[a-zA-Z]+$/.test(first.text))
        return args;
    const rest = args.slice(1);
    const out = [];
    for (const letter of first.text) {
        const flag = `-${letter}`;
        out.push({ ...first, text: flag });
        const value = TAR_VALUES.includes(flag) ? rest.shift() : undefined;
        if (value !== undefined)
            out.push(value);
    }
    return [...out, ...rest];
}
function tarTargets(cmd, args, out) {
    const { ops, opts, vals, all } = operands(tarArgs(args), [...TAR_VALUES, ...TAR_LONG_VALUES]);
    const dir = vals.get('-C') ?? vals.get('--directory');
    if (shortHas(opts, 'x', ['--extract', '--get'])) {
        out.push(dir === undefined ? bulkCwd(cmd, 'tar -x') : { ...target(dir, cmd, 'bulk-write', 'tar -x'), recursive: true });
    }
    const writesArchive = shortHas(opts, 'cruA', ['--create', '--append', '--update', '--catenate', '--concatenate', '--delete']);
    for (const { key, value } of all) {
        const archive = key === '-f' || key === '--file';
        // - is standard output, and host:file is an archive on another machine.
        if (archive && (!writesArchive || value.text === '-' || /^[^/]*:/.test(value.text)))
            continue;
        if (archive || TAR_WRITES.includes(key))
            out.push(target(value, cmd, 'overwrite', `tar ${key}`));
    }
    if (opts.includes('--remove-files')) {
        for (const o of ops)
            out.push(target(o.text.startsWith('/') ? o : inFolder(dir, o), cmd, 'delete', 'tar --remove-files', true));
    }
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
