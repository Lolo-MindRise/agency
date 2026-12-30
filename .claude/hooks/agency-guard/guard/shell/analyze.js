// Walks a parsed Bash command and lists every simple command it would run, with the
// folder it runs in. It follows wrappers (env, sudo, timeout, xargs, find -exec...),
// nested shells (bash -c, eval, heredocs, sourced and executed scripts), package
// scripts and Makefiles. What it cannot follow becomes an ask (G-R2-opaque).
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, extname, relative, sep } from 'node:path';
import { CONFIG_DIR_TEXT, TOKEN_DIRS_LABEL, TOKEN_PATH_TEXT, TOKEN_VAR, TOKEN_VAR_CODE } from "../ghpaths.js";
import { isUnder } from "../state.js";
import { AWK_NAMES, AWK_SPEC, awkRuns } from "./awk.js";
import { GIT_BUILTINS, parseGit, splitArgs } from "./gitargs.js";
import { NODE_LOADS, RUNNER_VALUES } from "./node.js";
import { ParseError, parseScript, subsOf } from "./parser.js";
import { PM_NAMES, parsePm, pmOf, readPkg, selectPackages, nearestPkgDir, workspacePackages } from "./pm.js";
import { PNPM_COMMANDS, parsePnpm, scriptNames } from "./pnpm.js";
import { targetsOf } from "./effects.js";
import { builtinDrops, statementDrops, wrapperDrops } from "./tokenenv.js";
import { DYN, isShortGroup, lit, literalPrefix, longOption, pathOf, readArgs, resolveWord, shortGroup, } from "./words.js";
const MAX_DEPTH = 8;
const MAX_COMMANDS = 2000;
const MAX_SCRIPT_BYTES = 1024 * 1024;
const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'mksh', 'ash', 'yash', 'posh', 'fish', 'rbash']);
const JS_RUNNERS = new Set(['node', 'nodejs', 'tsx', 'ts-node', 'ts-node-esm', 'esno', 'vite-node']);
const SCRIPT_EXT = {
    '.js': 'node', '.mjs': 'node', '.cjs': 'node', '.ts': 'node', '.mts': 'node', '.cts': 'node',
    '.py': 'python3', '.rb': 'ruby', '.pl': 'perl', '.php': 'php',
};
/** Process-spawning calls in code the guard cannot follow. */
const SPAWN = new RegExp([
    'child_process', '\\bexecSync\\b', '\\bexecFileSync\\b', '\\bspawnSync\\b', '\\bspawn\\s*\\(',
    '\\bexecFile\\s*\\(', '(?<![.\\w])exec\\s*\\(', '\\bsubprocess\\b',
    '\\bos\\.(system|popen|exec\\w*|spawn\\w*|posix_spawn\\w*)\\b', '\\bpty\\.spawn\\b', '\\bsystem\\s*\\(',
    '\\bpopen\\s*\\(', '\\bBun\\.(spawn|spawnSync|\\$)', '\\bDeno\\.(Command|run)\\b', '\\bIO\\.popen\\b',
    '\\bOpen3\\b', '\\bqx\\b', '\\bshell_exec\\b', '\\bpassthru\\b', '\\bproc_open\\b',
].join('|'));
/** Commands the guard watches, as words in such code. The claude command, but not a .claude folder. */
const GUARDED_WORDS = /\b(git|gh|pnpm|pnpx|pn|pnx|npm|npx|yarn|bun|bunx|corepack|pip3?|uv|curl|wget|sudo|eval|bash|sh|zsh|dash|rm)\b|(?<![.\w-])claude(-code)?(?![\w/-])/;
/** File deletes and overwrites in inline code. */
/** Script text that names GitHub and makes a network call (checked together). */
const GITHUB_TEXT = /github\.com/i;
const NET_CALL = /\b(fetch|request|urlopen|urllib|requests|httpx|aiohttp|axios|undici|got|XMLHttpRequest|WebSocket|socket|net\.connect|tls\.connect|https?\.(get|request)|Net::HTTP|LWP|HTTP::Tiny|open-uri|curl|wget|file_get_contents)\b/;
const FS_WRITE = new RegExp([
    '\\b(fs|fsp|promises)\\.(unlink|rm|rmdir|writeFile|appendFile|truncate|rename|copyFile|cp|createWriteStream)(Sync)?\\b',
    '\\b(unlinkSync|rmSync|rmdirSync|writeFileSync|appendFileSync|truncateSync|renameSync|copyFileSync|cpSync)\\b',
    '\\bos\\.(remove|unlink|rmdir|removedirs|rename|replace|truncate)\\b', '\\bshutil\\.(rmtree|move|copy\\w*)\\b',
    '\\.(unlink|write_text|write_bytes|rmdir)\\s*\\(', '\\bopen\\s*\\([^)]*[\'"][wax]\\+?b?[\'"]', '\\bunlink\\s*\\(',
    '\\bFile\\.(delete|write)\\w*', '\\bFileUtils\\b',
].join('|'));
const HV = ['-h', '--help', '-V', '--version'];
const WRAPPERS = {
    command: { values: [], flags: ['-p', '-v', '-V'] },
    builtin: { values: [], flags: [] },
    exec: { values: ['-a'], flags: ['-c', '-l'] },
    nohup: { values: [], flags: ['--help', '--version'] },
    nice: { values: ['-n', '--adjustment'], flags: HV, numeric: true },
    timeout: {
        values: ['-s', '--signal', '-k', '--kill-after'],
        flags: ['-f', '--foreground', '-p', '--preserve-status', '-v', '--verbose', ...HV],
        skip: 1,
    },
    setsid: { values: [], flags: ['-c', '--ctty', '-f', '--fork', '-w', '--wait', ...HV] },
    stdbuf: { values: ['-i', '-o', '-e', '--input', '--output', '--error'], flags: HV },
    ionice: {
        values: ['-c', '-n', '-p', '-P', '-u', '--class', '--classdata', '--pid', '--pgid', '--uid'],
        flags: ['-t', '--ignore', ...HV],
    },
    taskset: { values: [], flags: ['-a', '--all-tasks', '-p', '--pid', '-c', '--cpu-list', ...HV], skip: 1 },
    chrt: {
        values: ['-T', '-P', '-D', '--sched-runtime', '--sched-period', '--sched-deadline'],
        flags: ['-a', '--all-tasks', '-b', '--batch', '-d', '--deadline', '-f', '--fifo', '-i', '--idle', '-m', '--max',
            '-o', '--other', '-p', '--pid', '-r', '--rr', '-R', '--reset-on-fork', '-v', '--verbose', ...HV],
        skip: 1,
    },
    sudo: {
        values: ['-a', '-c', '-C', '-D', '-g', '-h', '-p', '-r', '-R', '-t', '-T', '-U', '-u', '--close-from', '--chdir',
            '--group', '--host', '--prompt', '--role', '--chroot', '--type', '--command-timeout', '--other-user', '--user'],
        optional: ['--preserve-env'],
        flags: ['-A', '--askpass', '-B', '--bell', '-b', '--background', '-E', '-e', '--edit', '-H', '--set-home', '-i',
            '--login', '-K', '--remove-timestamp', '-k', '--reset-timestamp', '-l', '--list', '-N', '--no-update', '-n',
            '--non-interactive', '-P', '--preserve-groups', '-S', '--stdin', '-s', '--shell', '-V', '--version', '-v',
            '--validate', '--help'],
        assigns: true,
    },
    doas: { values: ['-u', '-C'], flags: ['-n', '-s', '-L'] },
    time: {
        values: ['-f', '-o', '--format', '--output'],
        flags: ['-a', '--append', '-p', '--portability', '-q', '--quiet', '-v', '--verbose', '--help', '-V', '--version'],
    },
    unbuffer: { values: [], flags: ['-p'] },
    chronic: { values: [], flags: ['-e', '-v'] },
    caffeinate: { values: ['-t', '-w'], flags: ['-d', '-i', '-m', '-s', '-u'] },
    strace: {
        values: ['-o', '-e', '-p', '-s', '-u', '-E', '-a', '-b', '-I', '-O', '-S', '-X', '-P', '--output', '--trace',
            '--attach', '--string-limit', '--user', '--env', '--signal', '--status', '--trace-path', '--columns'],
        optional: ['--quiet', '--decode-fds', '--absolute-timestamps', '--summary-only', '--summary', '--follow-forks'],
        flags: ['-f', '-F', '-c', '-C', '-d', '-D', '-h', '-i', '-k', '-n', '-q', '-r', '-t', '-T', '-v', '-V', '-w', '-x',
            '-y', '-Y', '-z', '-Z', '--output-separately', '--summary-wall-clock', '--relative-timestamps', '--syscall-times',
            '--no-abbrev', '--stack-trace', '--help', '--version'],
    },
    ltrace: {
        values: ['-o', '-e', '-p', '-s', '-u', '-n', '-a', '-l', '-A', '-D', '-F', '-L', '-w', '-x', '--output', '--library',
            '--indent', '--align'],
        flags: ['-b', '-c', '-C', '-f', '-h', '-i', '-r', '-S', '-t', '-T', '-V', '--demangle', '--no-signals', '--help',
            '--version'],
    },
    'cross-env': { values: [], flags: [], assigns: true },
    env: {
        values: ['-u', '--unset', '-C', '--chdir', '-a', '--argv0', '-f', '--file'],
        optional: ['--ignore-signal', '--default-signal', '--block-signal'],
        flags: ['-i', '--ignore-environment', '-0', '--null', '-v', '--debug', '--list-signal-handling', ...HV],
        assigns: true,
        chdir: ['-C', '--chdir'],
        dash: true,
    },
    busybox: { values: [], flags: ['--list', '--list-full', '--help'] },
    toybox: { values: [], flags: ['--help', '--version', '--long'] },
    catchsegv: { values: [], flags: ['--help', '--version'] },
};
/** GNU findutils xargs; -I, -i and --replace set the replace string. */
const XARGS = {
    values: ['-a', '--arg-file', '-d', '--delimiter', '-E', '-I', '-L', '-n', '--max-args', '-P',
        '--max-procs', '-s', '--max-chars', '--process-slot-var'],
    optional: ['-e', '--eof', '-i', '--replace', '-l', '--max-lines'],
    flags: ['-0', '--null', '-o', '--open-tty', '-p', '--interactive', '-r', '--no-run-if-empty', '--show-limits', '-t',
        '--verbose', '-x', '--exit', '--help', '--version'],
};
/** procps watch; -x runs the command with exec instead of sh -c. */
const WATCH = {
    values: ['-n', '--interval', '-q', '--equexit'],
    optional: ['-d', '--differences'],
    flags: ['-b', '--beep', '-c', '--color', '-C', '--no-color', '-e', '--errexit', '-g', '--chgexit', '-p', '--precise',
        '-r', '--no-rerun', '-t', '--no-title', '-w', '--no-wrap', '-x', '--exec', '-h', '--help', '-v', '--version'],
};
/** util-linux flock [options] FILE, then a command, or -c and a shell command. */
const FLOCK = {
    values: ['-w', '--wait', '--timeout', '-E', '--conflict-exit-code'],
    flags: ['-s', '--shared', '-x', '-e', '--exclusive', '-u', '--unlock', '-n', '--nb', '--nonblock', '-o', '--close',
        '-F', '--no-fork', '--fcntl', '--verbose', ...HV],
};
/** util-linux setarch [ARCH] [options] [command], and the names that are an architecture themselves. */
const SETARCH = {
    values: ['-p', '--pid'],
    optional: ['--show'],
    flags: ['-B', '--32bit', '-F', '--fdpic-funcptrs', '-I', '--short-inode', '-L', '--addr-compat-layout', '-R',
        '--addr-no-randomize', '-S', '--whole-seconds', '-T', '--sticky-timeouts', '-X', '--read-implies-exec', '-Z',
        '--mmap-page-zero', '-3', '--3gb', '--4gb', '--uname-2.6', '-v', '--verbose', '--list', ...HV],
};
const SETARCH_NAMES = new Set(['setarch', 'linux32', 'linux64', 'i386', 'i486', 'i586', 'i686', 'x86_64', 'uname26']);
/** util-linux su and runuser. They take options after the user as well, up to --. */
const SU = {
    values: ['-c', '--command', '--session-command', '-u', '--user', '-g', '--group', '-G', '--supp-group', '-s', '--shell',
        '-w', '--whitelist-environment'],
    flags: ['-l', '--login', '-m', '-p', '--preserve-environment', '-f', '--fast', '-P', '--pty', '-T', '--no-pty', ...HV],
};
/** util-linux script; without -c it starts a shell, and the BSD one takes a command after the file. */
const SCRIPT = {
    values: ['-c', '--command', '-E', '--echo', '-I', '--log-in', '-O', '--log-out', '-B', '--log-io', '-T', '--log-timing',
        '-m', '--logging-format', '-o', '--output-limit'],
    optional: ['-t', '--timing'],
    flags: ['-a', '--append', '-e', '--return', '-f', '--flush', '--force', '-q', '--quiet', ...HV],
};
/** Programs that run another one in a way the guard does not follow. */
export const LAUNCHERS = new Set([
    'chroot', 'unshare', 'nsenter', 'setpriv', 'prlimit', 'choom', 'uclampset', 'run0', 'systemd-run', 'systemd-inhibit',
    'dbus-run-session', 'dbus-launch', 'fakeroot', 'fakechroot', 'runcon', 'bwrap', 'firejail', 'start-stop-daemon', 'run-parts',
    'screen', 'tmux', 'dtach', 'at', 'batch', 'sg', 'pkexec', 'numactl', 'valgrind', 'xvfb-run', 'entr', 'expect', 'ssh-agent',
]);
const FOREACH = {
    values: ['--from', '--include', '--exclude', '-j', '--jobs'],
    optional: ['--since'],
    flags: ['-A', '--all', '-R', '--recursive', '-W', '--worktree', '-p', '--parallel', '-i', '--interlaced', '-t', '--topological',
        '--topological-dev', '-v', '--verbose', '--no-private', '-n', '--dry-run'],
};
/** Options of the git commands that run another program, with the ones that name it. */
const GIT_RUNS = {
    rebase: {
        values: ['-x', '--exec', '--onto', '-s', '--strategy', '-X', '--strategy-option', '-C', '--whitespace', '--empty', '--trailer'],
        optional: ['-S', '--gpg-sign', '-r', '--rebase-merges'],
        flags: ['-i', '--interactive', '-q', '-v', '-n', '-f', '-m', '--edit-todo'],
    },
    difftool: {
        values: ['-x', '--extcmd', '-t', '--tool'],
        flags: ['-y', '--no-prompt', '--prompt', '-g', '--gui', '-d', '--dir-diff', '--tool-help', '--symlinks', '--trust-exit-code'],
    },
    grep: {
        values: ['-A', '-B', '-C', '-m', '-e', '-f', '--max-depth', '--threads', '--context', '--before-context', '--after-context'],
        optional: ['-O', '--open-files-in-pager'],
        flags: ['--or', '--only-matching'],
    },
};
/** The options in GIT_RUNS whose value is a shell command. */
const GIT_RUN_OPTIONS = ['-x', '--exec', '--extcmd', '-O', '--open-files-in-pager'];
/** Options that make git run a program the guard does not read, per command. */
const GIT_PROGRAMS = Object.fromEntries([
    ['clone', ['-u', '--upload-pack', '--template'], ['-b', '-o', '-c', '-j']],
    ['init', ['--template'], ['-b']],
    ['fetch', ['--upload-pack'], ['-o', '-j']],
    ['pull', ['--upload-pack'], ['-o', '-j', '-s', '-X']],
    ['fetch-pack', ['--upload-pack', '--exec'], []],
    ['ls-remote', ['--upload-pack', '--exec'], ['-o']],
    ['archive', ['--exec'], ['-o']],
].map(([sub, runs, others]) => [sub, { values: [...runs, ...others], flags: ['--update-head-ok', '--exclude'] }]));
/** The file's text, or null when the guard cannot read all of it: missing, not a file, or too long. */
export function readText(path) {
    try {
        const st = statSync(path);
        if (!st.isFile() || st.size > MAX_SCRIPT_BYTES)
            return null;
        return readFileSync(path, 'utf8');
    }
    catch {
        return null;
    }
}
/** True for a compiled program: a NUL byte near the start, however long the file is. */
function isBinary(path) {
    let fd = null;
    try {
        fd = openSync(path, 'r');
        const head = Buffer.alloc(4096);
        return head.subarray(0, readSync(fd, head, 0, head.length, 0)).includes(0);
    }
    catch {
        return false;
    }
    finally {
        if (fd !== null)
            closeSync(fd);
    }
}
function isDir(path) {
    try {
        return statSync(path).isDirectory();
    }
    catch {
        return false;
    }
}
function textCwdOf(sc) {
    return sc.textCwd === undefined ? sc.cwd : sc.textCwd;
}
function q(s) {
    const one = s.replaceAll('\n', ' ');
    return `"${one.length > 60 ? `${one.slice(0, 57)}...` : one}"`;
}
function dynWord(raw) {
    return { text: DYN, dynamic: true, glob: false, raw };
}
export class Analyzer {
    cmds = [];
    findings = [];
    pkgRuns = [];
    changed = new Set();
    /** Package scripts on the current chain, as dir + NUL + script name. */
    following = new Set();
    /** Commands set with trap, which run later: in the folder and branch of that moment. */
    traps = [];
    budget = MAX_COMMANDS;
    home;
    projectDir;
    git;
    hints;
    isKnown;
    constructor(home, projectDir, git, hints, isKnown) {
        this.home = home;
        this.projectDir = projectDir;
        this.git = git;
        this.hints = hints;
        this.isKnown = isKnown;
    }
    result() {
        // The list grows when a trapped command sets a trap; the nesting limit ends that.
        for (let i = 0; i < this.traps.length; i++) {
            const t = this.traps[i];
            if (t !== undefined && (t.sc.cwd !== t.cwd || this.changed.size !== t.changed)) {
                this.analyzeText(t.text, this.nested(t.sc, 'trap'), { kind: 'inherit' });
            }
        }
        return { cmds: this.cmds, findings: this.findings, pkgRuns: this.pkgRuns };
    }
    opaque(message) {
        this.findings.push({ rule: 'G-R2-opaque', decision: 'ask', message });
    }
    analyzeText(text, sc, stdin) {
        let node;
        try {
            node = parseScript(text);
        }
        catch (e) {
            if (!(e instanceof ParseError))
                throw e;
            this.opaque(`the guard could not parse ${sc.via === '' ? 'the command' : sc.via.trim()} (${e.message})`);
            return;
        }
        this.walk(node, sc, stdin);
    }
    walk(n, sc, stdin) {
        switch (n.t) {
            case 'simple':
                this.simple(n.assigns, n.words, n.redirs, sc, stdin);
                return;
            case 'seq':
            case 'andor':
                for (const x of n.items)
                    this.walk(x, sc, stdin);
                return;
            case 'pipeline':
                n.cmds.forEach((c, k) => this.walk(c, { ...sc }, k === 0 ? stdin : { kind: 'pipe' }));
                return;
            case 'subshell':
            case 'group': {
                const input = this.redirsOnly(n.redirs, sc, stdin);
                this.walk(n.body, n.t === 'subshell' ? { ...sc } : sc, input);
                return;
            }
            case 'compound': {
                const input = this.redirsOnly(n.redirs, sc, stdin);
                if (n.sets !== undefined && statementDrops(n.sets))
                    this.tokenEnv('the command sets GH_CONFIG_DIR');
                for (const w of n.words) {
                    this.tokenVar(w);
                    for (const s of subsOf(w.parts))
                        this.walk(s, { ...sc }, { kind: 'inherit' });
                }
                for (const b of n.bodies)
                    this.walk(b, sc, input);
                return;
            }
            case 'func':
                this.walk(n.body, { ...sc }, stdin);
                return;
        }
    }
    /** Asks when a word expands $GH_CONFIG_DIR, whatever the command does with it. */
    tokenVar(w) {
        if (!TOKEN_VAR.test(w.raw) || w.parts.every((p) => p.k === 'lit'))
            return;
        this.findings.push({ rule: 'G-R1-gh-token-path', decision: 'ask', message: `${q(w.raw)} expands GH_CONFIG_DIR, the folder of the agents' gh token; agents never read tokens` });
    }
    /** Asks when a command runs others without $GH_CONFIG_DIR. */
    tokenEnv(why) {
        if (why === null)
            return;
        this.findings.push({ rule: 'G-R2-env', decision: 'ask', message: `${why}; without GH_CONFIG_DIR, gh would use Manuel's own login instead of the agents' token` });
    }
    /** Redirections on a compound command: recorded as a command with no words. */
    redirsOnly(redirs, sc, stdin) {
        if (redirs.length === 0)
            return stdin;
        const { list, input } = this.resolveRedirs(redirs, sc, stdin);
        this.emit([], [], list, input, sc);
        return input;
    }
    resolveRedirs(redirs, sc, stdin) {
        const env = { home: this.home, cwd: sc.cwd };
        const list = [];
        let input = stdin;
        for (const r of redirs) {
            this.tokenVar(r.target);
            for (const s of subsOf(r.target.parts))
                this.walk(s, { ...sc }, { kind: 'inherit' });
            if (r.heredoc !== null) {
                for (const s of r.heredoc.subs)
                    this.walk(s, { ...sc }, { kind: 'inherit' });
                input = { kind: 'text', text: r.heredoc.body };
                continue;
            }
            const target = resolveWord(r.target, env);
            if (r.op === '<<<')
                input = { kind: 'text', text: target.dynamic ? DYN : target.text };
            else if (r.op === '<')
                input = { kind: 'file', path: target.dynamic ? null : pathOf(target, sc.cwd) };
            list.push({ op: r.op, fd: r.fd, target });
        }
        return { list, input };
    }
    simple(assigns, words, redirs, sc, stdin) {
        const env = { home: this.home, cwd: sc.cwd };
        for (const w of [...assigns.map((a) => a.value), ...words])
            this.tokenVar(w);
        for (const a of assigns)
            for (const s of subsOf(a.value.parts))
                this.walk(s, { ...sc }, { kind: 'inherit' });
        for (const w of words)
            for (const s of subsOf(w.parts))
                this.walk(s, { ...sc }, { kind: 'inherit' });
        const { list, input } = this.resolveRedirs(redirs, sc, stdin);
        const argv = words.map((w) => resolveWord(w, env));
        const resolved = assigns.map((a) => ({ name: a.name, value: resolveWord(a.value, env) }));
        this.run(argv, resolved, list, input, sc);
    }
    emit(argv, assigns, redirs, stdin, sc) {
        const cmd = {
            argv, name: null, cwd: sc.cwd, textCwd: textCwdOf(sc), assigns, redirs, stdin, via: sc.via, branchChanged: new Set(this.changed),
        };
        this.cmds.push(cmd);
        return cmd;
    }
    nested(sc, via) {
        return { cwd: sc.cwd, textCwd: textCwdOf(sc), depth: sc.depth + 1, via: `${sc.via}${via} → ` };
    }
    run(argv, assigns, redirs, stdin, sc) {
        this.budget--;
        if (this.budget < 0) {
            if (this.budget === -1)
                this.opaque('the command is too large for the guard to check');
            return;
        }
        const cmd = this.emit(argv, assigns, redirs, stdin, sc);
        const head = argv[0];
        if (head === undefined)
            return;
        if (head.dynamic || head.glob) {
            this.opaque(`the command name ${q(head.raw)} is only known at run time`);
            return;
        }
        if (sc.depth > MAX_DEPTH) {
            this.opaque('commands are nested too deep for the guard to follow');
            return;
        }
        const name = basename(head.text);
        cmd.name = name;
        const args = argv.slice(1);
        if (head.text.includes('/'))
            this.pathExec(head, stdin, sc);
        this.tokenEnv(builtinDrops(name, args));
        const spec = WRAPPERS[name];
        if (name === 'env' && args.some((a) => a.text === '-S' || a.text.startsWith('-S') || a.text.startsWith('--split-string'))) {
            this.envSplit(args, sc);
            return;
        }
        if (spec !== undefined) {
            const inner = this.unwrap(spec, args, sc.cwd, textCwdOf(sc));
            this.unknownOpt(name, inner);
            this.tokenEnv(wrapperDrops(name, inner.seen));
            if (name === 'env' && inner.seen.some((s) => s.opt === '-f' || s.opt === '--file')) {
                this.opaque('env -f sets variables from a file the guard does not read');
            }
            // command -v and -V print where a program is, and run nothing.
            if (name === 'command' && inner.seen.some((s) => s.opt === '-v' || s.opt === '-V'))
                return;
            if (inner.argv.length > 0) {
                this.run(inner.argv, [...assigns, ...inner.assigns], [], stdin, { ...this.nested(sc, name), cwd: inner.cwd, textCwd: inner.textCwd });
            }
            return;
        }
        if (SHELLS.has(name))
            return this.shell(name, args, stdin, sc);
        if (JS_RUNNERS.has(name) || /^python[\d.]*$/.test(name) || /^pypy3?$/.test(name) || ['perl', 'ruby', 'php', 'deno'].includes(name)) {
            return this.interp(name, args, stdin, sc);
        }
        if (PM_NAMES.has(name))
            return this.pm(name, args, stdin, sc);
        if (AWK_NAMES.has(name))
            return this.awk(name, args, stdin, sc);
        if (SETARCH_NAMES.has(name))
            return this.setarch(name, args, stdin, sc);
        if (LAUNCHERS.has(name)) {
            if (!args.every((a) => HV.includes(a.text)))
                this.opaque(`${name} runs another program in a way the guard does not follow`);
            return;
        }
        // git's own programs, as in /usr/lib/git-core/git-push.
        const own = name.startsWith('git-') ? name.slice(4) : '';
        if (GIT_BUILTINS.has(own))
            return this.run([lit('git'), lit(own), ...args], assigns, [], stdin, this.nested(sc, name));
        switch (name) {
            case 'cd':
            case 'pushd':
                this.cd(args, sc);
                return;
            case 'popd':
                sc.cwd = null;
                sc.textCwd = null;
                return;
            case 'eval':
                if (args.some((a) => a.dynamic))
                    this.opaque('eval runs a command that is only known at run time');
                else
                    this.analyzeText(args.map((a) => a.text).join(' '), this.nested(sc, 'eval'), stdin);
                return;
            case 'source':
            case '.':
                this.source(args, stdin, sc);
                return;
            case 'su':
            case 'runuser':
                this.su(name, args, stdin, sc);
                return;
            case 'trap':
                this.trap(args, sc);
                return;
            case 'xargs':
                this.xargs(args, sc);
                return;
            case 'find':
                this.find(args, sc);
                return;
            case 'watch':
                this.watch(args, sc);
                return;
            case 'script':
                this.script(args, stdin, sc);
                return;
            case 'flock':
                this.flock(args, sc);
                return;
            case 'parallel':
            case 'rush':
                this.opaque(`${name} builds its commands at run time`);
                return;
            case 'make':
            case 'gmake':
                this.make(args, sc);
                return;
            case 'git':
                this.gitCmd(args, stdin, sc);
                return;
        }
    }
    /** Asks when a wrapper was given an option its spec does not know (B8). */
    unknownOpt(name, u) {
        if (u.unknown === null)
            return;
        this.opaque(`${name} ${q(u.unknown)}: the guard does not know this option, so it cannot tell where the command starts`);
    }
    /**
     * Reads a wrapper's options and returns the command it runs. An unknown option is
     * reported in `unknown` and read as a flag, so the guess is still checked as well.
     */
    unwrap(spec, args, cwd, textCwd = cwd) {
        let skip = spec.skip ?? 0;
        let dir = cwd;
        let textDir = textCwd;
        const assigns = [];
        const seen = [];
        const optional = spec.optional ?? [];
        let unknown = null;
        const flag = (o, raw) => {
            if (spec.flags.includes(o))
                seen.push({ opt: o, value: null });
            else
                unknown ??= raw;
        };
        let i = 0;
        for (; i < args.length; i++) {
            const a = args[i];
            if (a === undefined)
                break;
            const t = a.text;
            if (t === '--') {
                i++;
                break;
            }
            if (t === '-' && spec.dash === true && !a.dynamic) {
                seen.push({ opt: '-', value: null });
                continue;
            }
            const chdirTo = (v) => {
                dir = v === undefined || v.dynamic ? null : pathOf(v, dir);
                textDir = v === undefined || v.dynamic ? null : pathOf(v, textDir);
            };
            const eq = t.indexOf('=');
            const key = eq > 0 ? t.slice(0, eq) : t;
            if (t.startsWith('--') && !key.includes(DYN)) {
                const attached = eq > 0 ? { ...a, text: t.slice(eq + 1), dynamic: t.slice(eq + 1).includes(DYN) } : null;
                if (spec.values.includes(key)) {
                    const v = attached ?? args[i + 1];
                    if (attached === null)
                        i++;
                    seen.push({ opt: key, value: v ?? null });
                    if (spec.chdir?.includes(key) === true)
                        chdirTo(v);
                }
                else if (optional.includes(key))
                    seen.push({ opt: key, value: attached });
                else
                    flag(key, a.raw);
                continue;
            }
            // Short groups are read the way getopt does, so in env -iC /tmp git the value of -C
            // is /tmp, and in sudo -Eu root git the value of -u is root: neither is the command.
            if (isShortGroup(a)) {
                if (spec.numeric === true && /^-\d+$/.test(t)) {
                    seen.push({ opt: t, value: null });
                    continue;
                }
                const g = shortGroup(t, spec.values, optional);
                for (const f of g.flags)
                    flag(f, a.raw);
                if (g.opt !== null) {
                    const v = g.attached !== null ? { ...a, text: g.attached } : g.takesNext ? args[i + 1] : undefined;
                    if (g.takesNext)
                        i++;
                    seen.push({ opt: g.opt, value: v ?? null });
                    if (spec.chdir?.includes(g.opt) === true)
                        chdirTo(v);
                }
                else if (g.flags.length < t.length - 1)
                    unknown ??= a.raw; // a letter known only at run time
                continue;
            }
            if (spec.assigns === true && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
                const eq = t.indexOf('=');
                assigns.push({ name: t.slice(0, eq), value: { ...a, text: t.slice(eq + 1) } });
                continue;
            }
            if (skip > 0) {
                skip--;
                continue;
            }
            break;
        }
        return { argv: args.slice(i), assigns, cwd: dir, textCwd: textDir, seen, unknown };
    }
    envSplit(args, sc) {
        const k = args.findIndex((a) => a.text === '-S' || a.text.startsWith('-S') || a.text.startsWith('--split-string'));
        const a = args[k];
        if (a === undefined)
            return;
        let value;
        let restFrom = k + 1;
        if (a.text === '-S' || a.text === '--split-string') {
            value = args[k + 1];
            restFrom = k + 2;
        }
        else if (a.text.startsWith('--split-string='))
            value = { ...a, text: a.text.slice('--split-string='.length) };
        else
            value = { ...a, text: a.text.slice(2) };
        if (value === undefined || value.dynamic) {
            this.opaque('env -S runs a command that is only known at run time');
            return;
        }
        const rest = args.slice(restFrom).map((r) => r.raw).join(' ');
        this.analyzeText(`env ${value.text} ${rest}`, this.nested(sc, 'env -S'), { kind: 'inherit' });
    }
    /** A shell command given to a program as one word; `via` is how messages name the program. */
    shellText(value, sc, via) {
        if (value === null || value === undefined || value.dynamic)
            this.opaque(`${via} runs a command that is only known at run time`);
        else
            this.analyzeText(value.text, this.nested(sc, via), { kind: 'inherit' });
    }
    /** Follows every `-c STRING` among the options a program read. False when there is none. */
    dashC(opts, sc, name) {
        const found = opts.filter((o) => ['-c', '--command', '--session-command'].includes(o.key));
        for (const o of found)
            this.shellText(o.value, sc, `${name} -c`);
        return found.length > 0;
    }
    unknownArg(name, unknown) {
        if (unknown !== null)
            this.opaque(`${name} ${q(unknown.raw)}: the guard does not know this option, so it cannot tell what ${name} runs`);
    }
    su(name, args, stdin, sc) {
        const r = readArgs(args, SU, 'getopt');
        this.unknownArg(name, r.unknown);
        if (r.opts.some((o) => HV.includes(o.key)))
            return;
        if (r.opts.some((o) => o.key === '-l' || o.key === '--login') || r.positional.some((w) => w.text === '-'))
            this.tokenEnv(`${name} starts a login shell, with a new environment`);
        if (this.dashC(r.opts, sc, name))
            return;
        const words = r.positional.filter((w) => w.text !== '-');
        // runuser -u USER runs a command; every other form starts the user's shell with the
        // words after the user as its arguments.
        if (name === 'runuser' && r.opts.some((o) => o.key === '-u' || o.key === '--user')) {
            if (words.length > 0)
                this.run(words, [], [], stdin, this.nested(sc, name));
            return;
        }
        if (words.length > 1)
            this.shell('sh', words.slice(1), stdin, this.nested(sc, name));
        else
            this.opaque(`${name} starts a shell the guard cannot follow`);
    }
    script(args, stdin, sc) {
        const r = readArgs(args, SCRIPT, 'getopt');
        this.unknownArg('script', r.unknown);
        if (r.opts.some((o) => HV.includes(o.key)))
            return;
        const command = r.positional.slice(1);
        if (command.length > 0)
            this.run(command, [], [], stdin, this.nested(sc, 'script'));
        if (!this.dashC(r.opts, sc, 'script') && command.length === 0)
            this.opaque('script starts a shell the guard cannot follow');
    }
    /** trap COMMAND SIGNAL...: followed here, and again at the end if the folder or branch changed. */
    trap(args, sc) {
        if (args.some((a) => /^-[lpP]+$/.test(a.text)))
            return;
        const words = args[0]?.text === '--' ? args.slice(1) : args;
        const body = words[0];
        // One word alone, - and '' reset or ignore a signal.
        if (body === undefined || words.length < 2 || body.text === '-' || body.text === '')
            return;
        this.shellText(body, sc, 'trap');
        if (!body.dynamic)
            this.traps.push({ text: body.text, sc, cwd: sc.cwd, changed: this.changed.size });
    }
    setarch(name, args, stdin, sc) {
        const u = this.unwrap(SETARCH, name === 'setarch' && args[0]?.text.startsWith('-') === false ? args.slice(1) : args, sc.cwd);
        this.unknownOpt(name, u);
        if (u.seen.some((s) => ['--list', '--show', ...HV].includes(s.opt)))
            return;
        // Without a program it starts a shell.
        this.run(u.argv.length > 0 ? u.argv : [lit('sh')], [], [], stdin, this.nested(sc, name));
    }
    awk(name, args, stdin, sc) {
        const r = readArgs(args, AWK_SPEC, 'getopt', true);
        this.unknownArg(name, r.unknown);
        if (r.opts.some((o) => ['-h', '--help', '-V', '--version'].includes(o.key)))
            return;
        const programs = [];
        let given = false;
        for (const o of r.opts) {
            const v = o.value;
            if (['-e', '--source'].includes(o.key)) {
                given = true;
                if (v === null || v.dynamic)
                    this.opaque(`${name} runs a program that is only known at run time`);
                else
                    programs.push(v.text);
            }
            else if (['-f', '--file', '-E', '--exec'].includes(o.key)) {
                given = true;
                const p = v === null || v.dynamic ? null : pathOf(v, sc.cwd);
                const text = v?.text === '-' || v?.text === '/dev/stdin' ? (stdin.kind === 'text' && !stdin.text.includes(DYN) ? stdin.text : null) : p === null ? null : readText(p);
                if (text === null)
                    this.opaque(`the guard cannot read ${q(v?.raw ?? '')} to see what ${name} runs`);
                else
                    programs.push(text);
            }
            else if (['-l', '--load'].includes(o.key) || (['-i', '--include'].includes(o.key) && v?.text !== 'inplace')) {
                this.opaque(`${name} ${o.key} ${v?.raw ?? ''} loads code the guard does not read`);
            }
        }
        const program = r.positional[0];
        if (!given && program !== undefined) {
            if (program.dynamic)
                this.opaque(`${name} runs a program that is only known at run time`);
            else
                programs.push(program.text);
        }
        for (const text of programs) {
            if (TOKEN_VAR_CODE.test(text))
                this.tokenCode(`the ${name} program`);
            const runs = awkRuns(text);
            if (runs.unknown !== null)
                this.opaque(`${name}: ${runs.unknown}`);
            for (const c of runs.commands)
                this.analyzeText(c, this.nested(sc, name), { kind: 'pipe' });
        }
    }
    tokenCode(label) {
        this.findings.push({ rule: 'G-R1-gh-token-path', decision: 'ask', message: `${label} reads GH_CONFIG_DIR, the folder of the agents' gh token; agents never read tokens` });
    }
    /**
     * cwd follows a cd only when the target is confirmed on disk: a cd that fails leaves the
     * shell where it was, so disk-based rules must not look in the named folder. textCwd
     * follows the path text, for rules that match paths.
     */
    cd(args, sc) {
        const t = args.find((a) => !['-L', '-P', '-e', '-@', '--'].includes(a.text));
        if (t === undefined) {
            sc.cwd = this.home;
            sc.textCwd = this.home;
        }
        else if (t.dynamic || t.glob || t.text === '-') {
            sc.cwd = null;
            sc.textCwd = null;
        }
        else {
            const p = pathOf(t, sc.cwd);
            sc.textCwd = pathOf(t, textCwdOf(sc));
            sc.cwd = p !== null && isDir(p) ? p : null;
        }
    }
    source(args, stdin, sc) {
        const f = args[0];
        if (f === undefined)
            return;
        if (f.dynamic) {
            this.opaque(`source reads ${q(f.raw)}, which is only known at run time`);
            return;
        }
        const p = pathOf(f, sc.cwd);
        const text = p === null ? null : readText(p);
        if (text === null) {
            this.opaque(`the guard cannot read ${q(f.raw)} to see what it runs`);
            return;
        }
        const inner = this.nested(sc, `source ${f.raw}`);
        this.analyzeText(text, inner, stdin);
        sc.cwd = inner.cwd;
        sc.textCwd = textCwdOf(inner);
    }
    shell(name, args, stdin, sc) {
        let wantC = false;
        let readStdin = false;
        let i = 0;
        for (; i < args.length; i++) {
            const a = args[i];
            if (a === undefined)
                break;
            const t = a.text;
            if (a.dynamic)
                break;
            if (t === '--' || t === '-') {
                i++;
                break;
            }
            if (['-o', '+o', '-O', '+O', '--rcfile', '--init-file'].includes(t)) {
                if (t === '-O' && args[i + 1]?.text === 'expand_aliases') {
                    this.findings.push({ rule: 'G-R2-alias', decision: 'deny', message: `${name} -O expand_aliases turns on shell aliases` });
                }
                i++;
                continue;
            }
            if (/^[-+][a-zA-Z]+$/.test(t)) {
                if (t.startsWith('-') && t.includes('c'))
                    wantC = true;
                if (t.startsWith('-') && t.includes('s'))
                    readStdin = true;
                continue;
            }
            if (t.startsWith('--'))
                continue;
            break;
        }
        const nested = this.nested(sc, wantC ? `${name} -c` : name);
        if (wantC) {
            const s = args[i];
            if (s === undefined || s.dynamic)
                this.opaque(`${name} -c runs a command string that is only known at run time`);
            else
                this.analyzeText(s.text, nested, { kind: 'inherit' });
            return;
        }
        const file = args[i];
        if (file !== undefined && !readStdin) {
            if (file.dynamic) {
                this.opaque(`${name} runs ${q(file.raw)}, which is only known at run time`);
                return;
            }
            const p = pathOf(file, sc.cwd);
            const text = p === null ? null : readText(p);
            if (text === null)
                this.opaque(`the guard cannot read ${q(file.raw)} to see what it runs`);
            else
                this.analyzeText(text, this.nested(sc, `${name} ${file.raw}`), stdin);
            return;
        }
        this.fromStdin(name, stdin, nested, (text, s) => this.analyzeText(text, s, { kind: 'inherit' }));
    }
    fromStdin(name, stdin, sc, feed) {
        if (stdin.kind === 'text') {
            if (stdin.text.includes(DYN))
                this.opaque(`${name} reads code that is only known at run time`);
            else
                feed(stdin.text, sc);
        }
        else if (stdin.kind === 'file') {
            const text = stdin.path === null ? null : readText(stdin.path);
            if (text === null)
                this.opaque(`the guard cannot read the file ${name} reads its commands from`);
            else
                feed(text, sc);
        }
        else {
            this.opaque(`${name} reads its commands from ${stdin.kind === 'pipe' ? 'a pipe' : 'standard input'}, which the guard cannot see`);
        }
    }
    textCheck(text, inline, label) {
        if (SPAWN.test(text) && (GUARDED_WORDS.test(text) || this.hints.some((h) => text.includes(h)))) {
            this.opaque(`${label} starts other programs and names a guarded command; the guard cannot follow what it runs`);
        }
        if (inline && FS_WRITE.test(text)) {
            this.findings.push({ rule: 'G-N3-untracked', decision: 'ask', message: `${label} deletes or overwrites files, and the guard cannot see which` });
        }
        if (GITHUB_TEXT.test(text) && NET_CALL.test(text)) {
            this.findings.push({ rule: 'G-R1-github-http', decision: 'ask', message: `${label} makes a network call to GitHub outside gh` });
        }
        if (TOKEN_PATH_TEXT.test(text)) {
            this.findings.push({ rule: 'G-R1-gh-token-path', decision: 'ask', message: `${label} mentions a gh token folder (${TOKEN_DIRS_LABEL}) or hosts.yml` });
        }
        if (TOKEN_VAR_CODE.test(text))
            this.tokenCode(label);
        if (inline && CONFIG_DIR_TEXT.test(text)) {
            this.findings.push({ rule: 'G-R1-gh-token-path', decision: 'ask', message: `${label} names ~/.config or /run, the folders above the ones that hold gh tokens` });
        }
    }
    interp(name, args, stdin, sc) {
        const lang = JS_RUNNERS.has(name) ? 'js' : name.startsWith('py') ? 'py' : name;
        const codeFlags = {
            js: ['-e', '--eval', '-p', '--print'], py: ['-c'], perl: ['-e', '-E'], ruby: ['-e'], php: ['-r'], deno: [],
        };
        const valueFlags = {
            js: RUNNER_VALUES,
            py: ['-m', '-W', '-X', '-Q'], perl: ['-M', '-m', '-I', '-x'], ruby: ['-r', '-I', '-E'], php: ['-d', '-c', '-f'], deno: [],
        };
        const codes = codeFlags[lang] ?? [];
        const values = valueFlags[lang] ?? [];
        let code = null;
        let script = null;
        let useStdin = false;
        let testMode = false;
        const targets = [];
        let i = 0;
        if (lang === 'deno') {
            const sub = args[0]?.text;
            const rest = args.slice(1).filter((a) => !a.text.startsWith('-'));
            if (sub === 'eval')
                code = rest[0] ?? null;
            else if (sub === 'run')
                script = rest[0] ?? null;
            else if (sub === 'task')
                this.opaque('deno task runs tasks the guard does not read');
            i = args.length;
        }
        for (; i < args.length; i++) {
            const a = args[i];
            if (a === undefined)
                break;
            const t = a.text;
            if (t === '--') {
                if (testMode)
                    targets.push(...args.slice(i + 1));
                else
                    script = args[i + 1] ?? null;
                break;
            }
            if (t === '-') {
                useStdin = true;
                break;
            }
            if (t.startsWith('-') && t.length > 1 && !a.dynamic) {
                if (codes.includes(t)) {
                    code = args[i + 1] ?? dynWord('');
                    i++;
                    continue;
                }
                const long = codes.find((c) => c.startsWith('--') && t.startsWith(`${c}=`));
                if (long !== undefined) {
                    code = { ...a, text: t.slice(long.length + 1) };
                    continue;
                }
                if (lang === 'js' && (t === '--run' || t.startsWith('--run='))) {
                    const nameWord = t === '--run' ? args[i + 1] : { ...a, text: t.slice(6) };
                    this.runScriptsFrom(nameWord, sc, name);
                    return;
                }
                if (lang === 'py' && t === '-m') {
                    const mod = args[i + 1]?.text;
                    if (mod === 'pip' || mod === 'pip3')
                        this.run([lit('pip'), ...args.slice(i + 2)], [], [], stdin, this.nested(sc, `${name} -m pip`));
                    return;
                }
                if (lang === 'js' && t === '--test') {
                    testMode = true;
                    continue;
                }
                if (lang === 'js') {
                    if (/^--(config-file|experimental-config-file|experimental-default-config-file)(=|$)/.test(t)) {
                        this.opaque(`${name} ${a.raw} reads its options from a file, and they can load code the guard does not see`);
                        continue;
                    }
                    const load = [...NODE_LOADS, '--test-global-setup'].find((f) => t === f || (f.startsWith('--') && t.startsWith(`${f}=`)));
                    if (load !== undefined) {
                        const v = t === load ? args[i + 1] : { ...a, text: t.slice(load.length + 1) };
                        // The global setup is always a path; the others can name a package or a built-in.
                        if (NODE_LOADS.includes(load))
                            this.preload(v, sc, name);
                        else if (v !== undefined)
                            this.scriptFile(v, sc, name);
                        if (t === load)
                            i++;
                        continue;
                    }
                }
                if (values.includes(t)) {
                    i++;
                    continue;
                }
                if ((lang === 'py' || lang === 'perl' || lang === 'ruby') && !t.startsWith('--')) {
                    const letter = lang === 'py' ? 'c' : 'e';
                    const at = lang === 'perl' ? Math.max(t.indexOf('e'), t.indexOf('E')) : t.indexOf(letter);
                    if (at > 0 && !/^-[MmIx]/.test(t)) {
                        code = at === t.length - 1 ? (args[i + 1] ?? dynWord('')) : { ...a, text: t.slice(at + 1) };
                        if (at === t.length - 1)
                            i++;
                    }
                }
                continue;
            }
            if (testMode) {
                // From the first target on, every word is a target. One that reads like an option
                // names no file, so it only counts when there is one.
                targets.push(...args.slice(i).filter((w) => {
                    const p = w.text.startsWith('-') && !w.dynamic ? pathOf(w, sc.cwd) : null;
                    return p === null || existsSync(p);
                }));
                break;
            }
            script = a;
            break;
        }
        const label = `${name} inline code`;
        if (code !== null) {
            if (code.dynamic)
                this.opaque(`${name} runs code that is only known at run time`);
            else
                this.textCheck(code.text, true, label);
            return;
        }
        if (testMode) {
            this.testTargets(targets, sc, name);
            return;
        }
        if (script !== null) {
            // An earlier command on the line could have written the file, so only the first one counts.
            const at = args.indexOf(script);
            if (this.cmds.length <= 1 && this.isKnown(pathOf(script, sc.cwd), args.slice(at + 1), args.slice(0, at)))
                return;
            this.scriptFile(script, sc, name);
            return;
        }
        if (useStdin || stdin.kind !== 'inherit')
            this.fromStdin(name, stdin, sc, (text) => this.textCheck(text, true, label));
    }
    /** A module node loads before the script (--import, --require...). */
    preload(v, sc, name) {
        if (v === undefined)
            return;
        if (v.dynamic) {
            this.opaque(`${name} preloads ${q(v.raw)}, which is only known at run time`);
            return;
        }
        if (v.text.startsWith('data:')) {
            const comma = v.text.indexOf(',');
            const head = comma < 0 ? v.text : v.text.slice(0, comma);
            const raw = comma < 0 ? '' : v.text.slice(comma + 1);
            let body = raw;
            try {
                body = head.endsWith(';base64') ? Buffer.from(raw, 'base64').toString('utf8') : decodeURIComponent(raw);
            }
            catch {
                // keep the raw text
            }
            this.textCheck(body, true, `${name} preloaded code`);
            return;
        }
        // A path is read like a script; a bare module name resolves under node_modules.
        if (v.text.startsWith('file:'))
            this.scriptFile({ ...v, text: v.text.replace(/^file:(\/\/)?/, '') }, sc, name);
        else if (v.text.startsWith('.') || v.text.startsWith('/'))
            this.scriptFile(v, sc, name);
    }
    /**
     * node --test: the targets are test files, folders or patterns. Their code runs in the
     * sandbox, so targets inside a checkout of this project (outside .claude folders) pass;
     * a single file still gets the text check. Anything else asks, and so does a target the
     * guard cannot read first: one an earlier command on the same line writes, or a file
     * that does not exist yet.
     */
    testTargets(targets, sc, name) {
        // The current command is the last one emitted; everything before it ran earlier.
        const written = this.cmds.slice(0, -1).flatMap((c) => targetsOf(c)).filter((t) => t.kind !== 'delete' && t.kind !== 'bulk-delete');
        const writtenBefore = (p, exactTarget) => written.some((w) => {
            if (w.path === null)
                return true;
            const a = w.exact ? w.path : literalPrefix(w.path);
            const b = exactTarget ? p : literalPrefix(p);
            return isUnder(a, b) || isUnder(b, a);
        });
        const roots = this.git.worktreeRoots(this.projectDir);
        const where = (p) => {
            const root = roots.filter((r) => isUnder(p, r)).sort((x, y) => y.length - x.length)[0];
            if (root === undefined)
                return 'outside';
            return relative(root, p).split(sep).includes('.claude') ? 'claude' : 'ok';
        };
        const why = (w) => (w === 'claude' ? 'inside a .claude folder' : 'outside this repository');
        if (targets.length === 0) {
            const w = sc.cwd === null ? 'outside' : where(sc.cwd);
            if (w !== 'ok')
                this.opaque(`${name} --test runs the tests it finds in the current folder, ${why(w)}`);
            else if (sc.cwd !== null && writtenBefore(sc.cwd, true)) {
                this.opaque(`${name} --test runs the tests in the current folder, where an earlier command on this line writes files the guard cannot read first`);
            }
            return;
        }
        for (const t of targets) {
            if (t.dynamic) {
                this.opaque(`${name} --test runs ${q(t.raw)}, which is only known at run time`);
                continue;
            }
            const p = pathOf(t, sc.cwd);
            const w = p === null ? 'outside' : where(literalPrefix(p));
            if (p === null || w !== 'ok') {
                this.opaque(`${name} --test runs ${q(t.raw)}, ${why(w === 'ok' ? 'outside' : w)}`);
                continue;
            }
            // node --test expands patterns itself, so a quoted pattern is still a pattern.
            const pattern = t.glob || /[*?[{]/.test(t.text);
            if (writtenBefore(p, !pattern)) {
                this.opaque(`${name} --test runs ${q(t.raw)}, which an earlier command on this line writes, so the guard cannot read it first`);
                continue;
            }
            if (pattern || isDir(p))
                continue;
            if (readText(p) === null)
                this.opaque(`${name} --test runs ${q(t.raw)}, which the guard cannot read`);
            else
                this.scriptFile(t, sc, name);
        }
    }
    scriptFile(script, sc, name) {
        if (script.dynamic) {
            this.opaque(`${name} runs ${q(script.raw)}, which is only known at run time`);
            return;
        }
        const p = pathOf(script, sc.cwd);
        if (p !== null && p.split('/').includes('node_modules'))
            return;
        const text = p === null ? null : readText(p);
        if (text === null)
            this.opaque(`the guard cannot read ${q(script.raw)} to see what it runs`);
        else
            this.textCheck(text, false, script.raw);
    }
    pathExec(head, stdin, sc) {
        const p = pathOf(head, sc.cwd);
        if (p === null) {
            this.opaque(`the guard cannot tell which program ${q(head.raw)} is`);
            return;
        }
        if (/^\/(usr|bin|sbin|opt|snap|nix|lib)\//.test(p) || p.split('/').includes('node_modules'))
            return;
        if (isDir(p) || isBinary(p))
            return;
        const text = readText(p);
        if (text === null) {
            this.opaque(`the guard cannot read ${q(head.raw)} to see what it runs`);
            return;
        }
        let interp;
        if (text.startsWith('#!')) {
            const line = text.slice(2, text.indexOf('\n') < 0 ? text.length : text.indexOf('\n')).trim();
            const words = line.split(/\s+/);
            interp = basename(words[0] ?? '');
            if (interp === 'env')
                interp = basename(words.slice(1).find((w) => !w.startsWith('-') && !w.includes('=')) ?? '');
        }
        else
            interp = SCRIPT_EXT[extname(p)] ?? 'sh';
        if (SHELLS.has(interp))
            this.analyzeText(text, this.nested(sc, head.raw), stdin);
        else if (JS_RUNNERS.has(interp) || /^(python|pypy|perl|ruby|php|deno|bun)/.test(interp))
            this.textCheck(text, false, head.raw);
    }
    xargs(args, sc) {
        const u = this.unwrap(XARGS, args, sc.cwd);
        this.unknownOpt('xargs', u);
        let replace = null;
        for (const s of u.seen) {
            if (s.opt === '-I' || s.opt === '-i' || s.opt === '--replace')
                replace = s.value === null || s.value.text === '' ? '{}' : s.value.text;
        }
        let inner = u.argv;
        if (inner.length === 0)
            inner = [lit('echo')];
        const r = replace;
        if (r !== null && r !== '') {
            inner = inner.map((w) => (w.text.includes(r) ? { ...w, text: w.text.replaceAll(r, DYN), dynamic: true } : w));
        }
        else
            inner = [...inner, dynWord('<input>')];
        this.run(inner, [], [], { kind: 'inherit' }, this.nested(sc, 'xargs'));
    }
    find(args, sc) {
        for (let i = 0; i < args.length; i++) {
            const t = args[i]?.text ?? '';
            if (!['-exec', '-execdir', '-ok', '-okdir'].includes(t))
                continue;
            let j = i + 1;
            const inner = [];
            while (j < args.length && args[j]?.text !== ';' && args[j]?.text !== '+') {
                const w = args[j];
                if (w !== undefined)
                    inner.push(w.text.includes('{}') ? { ...w, text: w.text.replaceAll('{}', DYN), dynamic: true } : w);
                j++;
            }
            const scope = this.nested(sc, `find ${t}`);
            if (t.endsWith('dir')) {
                scope.cwd = null;
                scope.textCwd = null;
            }
            this.run(inner, [], [], { kind: 'inherit' }, scope);
            i = j;
        }
    }
    watch(args, sc) {
        const u = this.unwrap(WATCH, args, sc.cwd);
        this.unknownOpt('watch', u);
        const execMode = u.seen.some((s) => s.opt === '-x' || s.opt === '--exec');
        const rest = u.argv;
        if (rest.length === 0)
            return;
        if (execMode)
            this.run(rest, [], [], { kind: 'inherit' }, this.nested(sc, 'watch'));
        else if (rest.some((w) => w.dynamic))
            this.opaque('watch runs a command that is only known at run time');
        else
            this.analyzeText(rest.map((w) => w.text).join(' '), this.nested(sc, 'watch'), { kind: 'inherit' });
    }
    flock(args, sc) {
        const inner = this.unwrap(FLOCK, args, sc.cwd);
        this.unknownOpt('flock', inner);
        // The first word is the file. A -c counts only right after it: further on it is the command's.
        const command = inner.argv.slice(1);
        const first = command[0]?.text ?? '';
        if (first === '-c' || (first.length > 2 && longOption(first, { values: ['--command'], flags: [] }, 'getopt') !== null)) {
            this.shellText(command[1], sc, 'flock -c');
        }
        else if (command.length > 0)
            this.run(command, [], [], { kind: 'inherit' }, this.nested(sc, 'flock'));
    }
    /** Programs git runs for a command: they are followed, or the call asks. */
    gitRuns(sub, inv, root, sc) {
        const args = inv.args;
        const spec = GIT_RUNS[sub];
        if (spec !== undefined) {
            const at = { ...sc, cwd: root, textCwd: root };
            for (const o of readArgs(args, spec, 'git').opts) {
                // grep -O alone opens the pager from the git config.
                if (GIT_RUN_OPTIONS.includes(o.key) && !(sub === 'grep' && o.value === null))
                    this.shellText(o.value, at, `git ${sub} ${o.key}`);
            }
        }
        const programs = GIT_PROGRAMS[sub];
        if (programs !== undefined) {
            const named = readArgs(args, programs, 'git').opts.find((o) => ['-u', '--upload-pack', '--exec', '--template'].includes(o.key));
            if (named !== undefined && (named.key !== '-u' || sub === 'clone')) {
                this.opaque(`git ${sub} ${named.word.raw} names a program or a folder of hooks that git runs, which the guard does not read`);
            }
        }
        if (sub === 'filter-branch')
            this.opaque('git filter-branch runs commands on every commit, which the guard does not follow');
        if (sub === 'submodule' || sub === 'bisect') {
            const k = args.findIndex((a) => !a.text.startsWith('-') || a.dynamic);
            if (args[k]?.text !== (sub === 'submodule' ? 'foreach' : 'run'))
                return;
            const r = readArgs(args.slice(k + 1), { values: [], flags: sub === 'submodule' ? ['-q', '--quiet', '--recursive'] : [] }, 'git', true);
            const via = `git ${sub} ${args[k]?.text ?? ''}`;
            this.unknownArg(via, r.unknown);
            const at = sub === 'bisect' ? { ...sc, cwd: root, textCwd: root } : { ...sc, cwd: null, textCwd: null };
            if (r.positional.length === 1)
                this.shellText(r.positional[0], at, via);
            else if (r.positional.length > 1)
                this.run(r.positional, [], [], { kind: 'inherit' }, this.nested(at, via));
        }
        if (sub === 'for-each-repo') {
            const r = readArgs(args, { values: ['--config'], flags: ['--keep-going'] }, 'git', true);
            this.unknownArg('git for-each-repo', r.unknown);
            if (r.positional.length > 0)
                this.run([lit('git'), ...r.positional], [], [], { kind: 'inherit' }, { ...this.nested(sc, 'git for-each-repo'), cwd: null, textCwd: null });
        }
    }
    gitCmd(args, stdin, sc) {
        const inv = parseGit(args, sc.cwd);
        const sub = inv.sub;
        if (inv.unknown !== null) {
            this.opaque(`git ${q(inv.unknown.raw)}: the guard does not know this option, so it cannot tell which command git runs`);
        }
        if (sub === null)
            return;
        if (sub.dynamic) {
            this.opaque(`git ${sub.raw}: the subcommand is only known at run time`);
            return;
        }
        const root = inv.cwd === null ? null : this.git.toplevel(inv.cwd);
        const key = root ?? '?';
        if (!GIT_BUILTINS.has(sub.text)) {
            const alias = root === null ? undefined : this.git.config(root).get(`alias.${sub.text.toLowerCase()}`)?.at(-1);
            if (alias === undefined) {
                this.opaque(`git ${sub.raw} is not a git command the guard knows, so it cannot tell what it does`);
                return;
            }
            const before = args.slice(0, inv.subIndex).map((a) => a.raw).join(' ');
            const after = inv.args.map((a) => a.raw).join(' ');
            const text = alias.startsWith('!') ? `${alias.slice(1)} ${after}` : `git ${before} ${alias} ${after}`;
            this.analyzeText(text, this.nested(sc, `git alias ${sub.text}`), stdin);
            return;
        }
        this.gitRuns(sub.text, inv, root, sc);
        const { options, positional, afterDashDash } = splitArgs(inv.args, ['-b', '-B', '-c', '-C', '--orphan']);
        const opt = (o) => options.some((w) => w.text === o || (o.length > 2 && w.text.length > 3 && o.startsWith(w.text)));
        if (sub.text === 'switch') {
            if (positional.length > 0 || options.length > 0)
                this.changed.add(key);
        }
        else if (sub.text === 'checkout') {
            if (afterDashDash !== null)
                return;
            if (opt('-b') || opt('-B') || opt('--orphan') || opt('--detach')) {
                this.changed.add(key);
                return;
            }
            const first = positional[0];
            if (first === undefined)
                return;
            const p = inv.cwd === null ? null : pathOf(first, inv.cwd);
            const isPath = p !== null && !first.dynamic && statOk(p);
            const isBranch = root !== null && this.git.refs(root).heads.has(first.text);
            if (isBranch || !isPath)
                this.changed.add(key);
        }
        else if (sub.text === 'branch') {
            if (options.some((w) => /^-(m|M|-mo)/.test(w.text)))
                this.changed.add(key);
        }
        else if (sub.text === 'symbolic-ref') {
            if (positional.length >= 2)
                this.changed.add(key);
        }
    }
    runScriptsFrom(nameWord, sc, label) {
        if (nameWord === undefined)
            return;
        if (nameWord.dynamic) {
            this.opaque(`${label} runs a package script whose name is only known at run time`);
            return;
        }
        const dir = sc.cwd === null ? null : nearestPkgDir(sc.cwd);
        const pkg = dir === null ? null : readPkg(dir);
        if (pkg !== null)
            this.runScripts([pkg], nameWord.text, sc);
    }
    /** Runs a package script (with its pre and post scripts) in each package. */
    runScripts(pkgs, script, sc) {
        if (pkgs === null) {
            this.opaque(`the guard cannot tell which package script "${script}" runs`);
            return true;
        }
        let found = false;
        for (const p of pkgs) {
            if (p.scripts[script] === undefined)
                continue;
            found = true;
            for (const n of [`pre${script}`, script, `post${script}`]) {
                const body = p.scripts[n];
                if (body === undefined)
                    continue;
                this.pkgRuns.push({ dir: p.dir, name: p.name, script: n });
                // A script that runs itself again (directly or through other packages) only
                // repeats commands already checked on this chain: follow it once.
                const key = `${p.dir}\0${n}`;
                if (this.following.has(key))
                    continue;
                this.following.add(key);
                try {
                    this.analyzeText(body, { cwd: p.dir, depth: sc.depth + 1, via: `${sc.via}${p.name ?? basename(p.dir)} script "${n}" → ` }, { kind: 'inherit' });
                }
                finally {
                    this.following.delete(key);
                }
            }
        }
        return found;
    }
    /**
     * Follows a pnpm command line the way pnpm 12 reads it (see pnpm.ts): the scripts and
     * programs it runs, in the packages it selects. Whether pnpm's own command is allowed is
     * decided by checkPackages.
     */
    pnpm(args, stdin, sc) {
        const inv = parsePnpm(args);
        const nested = this.nested(sc, 'pnpm');
        if (inv.unknown !== null) {
            this.opaque(`pnpm ${q(inv.unknown.raw)}: the guard does not know this option, so it cannot tell which command pnpm runs`);
        }
        const sub = inv.sub;
        if (sub === null)
            return;
        if (sub.dynamic) {
            this.opaque(`pnpm ${sub.raw}: the subcommand is only known at run time`);
            return;
        }
        const s = sub.text;
        const cmd = PNPM_COMMANDS.get(s);
        const selects = inv.recursive || inv.filters.length > 0 || inv.workspaceRoot;
        const reshaped = inv.opts.find((o) => o.key === '--workspace-packages' || (o.key === '--ignore-workspace' && selects));
        if (reshaped !== undefined) {
            this.opaque(`pnpm ${reshaped.word.raw} changes which packages the workspace has, so the guard cannot tell where this runs`);
        }
        const scripts = (sel, word) => this.pnpmScripts(selectPackages(sel, sc.cwd), word, sc);
        const program = (argv) => {
            if (argv.length > 0)
                for (const scope of this.pnpmScopes(inv, nested))
                    this.run(argv, [], [], stdin, scope);
        };
        if (cmd === undefined) {
            // With no such script pnpm runs `pnpm exec <word>`, so it is judged the same way (D9).
            if (!scripts(inv, s))
                program([sub, ...inv.rest]);
            return;
        }
        switch (cmd.kind) {
            case 'run': {
                const word = inv.inner[0];
                if (word === undefined)
                    return;
                if (word.dynamic)
                    this.opaque('pnpm runs a package script whose name is only known at run time');
                else
                    scripts(inv, word.text);
                return;
            }
            case 'script':
                scripts(inv, cmd.names[0] ?? s);
                return;
            case 'exec': {
                if (!inv.opts.some((o) => o.key === '-c' || o.key === '--shell-mode'))
                    return program(inv.inner);
                if (inv.inner.some((w) => w.dynamic))
                    this.opaque(`pnpm ${s} -c runs a command that is only known at run time`);
                else
                    for (const scope of this.pnpmScopes(inv, nested))
                        this.analyzeText(inv.inner.map((w) => w.text).join(' '), scope, stdin);
                return;
            }
            case 'with':
                // The options before `with` apply to the command after the version as well.
                if (inv.inner.length > 1)
                    this.run([lit('pnpm'), ...args.slice(0, inv.subIndex), ...inv.inner.slice(1)], [], [], stdin, nested);
                return;
        }
        // pnpm's own commands that run scripts. Options after the word may be pnpm's or the
        // script's, so both readings are followed.
        const names = s === 'restart' ? ['stop', 'restart', 'start'] : cmd.names[0] === 'install-test' ? ['test'] : cmd.scriptWins === true && !inv.forced ? [s] : [];
        for (const n of names)
            for (const sel of [inv.before, inv])
                scripts(sel, n);
    }
    /** Runs the scripts a script name or /pattern/ stands for. False when there is none. */
    pnpmScripts(pkgs, word, sc) {
        if (pkgs === null)
            return this.runScripts(null, word, sc);
        const names = new Set();
        for (const p of pkgs) {
            const found = scriptNames(word, p.scripts);
            if (found === null) {
                this.opaque(`the guard cannot read the script pattern ${q(word)}`);
                return true;
            }
            for (const n of found)
                names.add(n);
        }
        for (const n of names)
            this.runScripts(pkgs, n, sc);
        return names.size > 0;
    }
    /** The folders pnpm exec runs in: the current one, -C, or each selected package. */
    pnpmScopes(sel, sc) {
        if (sel.recursive || sel.filters.length > 0 || sel.workspaceRoot) {
            const pkgs = selectPackages(sel, sc.cwd);
            if (pkgs === null)
                return [{ ...sc, cwd: null, textCwd: null }];
            return pkgs.length === 0 ? [sc] : pkgs.map((p) => ({ ...sc, cwd: p.dir, textCwd: p.dir }));
        }
        if (sel.dir === null)
            return [sc];
        const dir = sel.dir.dynamic ? null : pathOf(sel.dir, sc.cwd);
        return [{ ...sc, cwd: dir !== null && isDir(dir) ? dir : null, textCwd: sel.dir.dynamic ? null : pathOf(sel.dir, textCwdOf(sc)) }];
    }
    pm(name, args, stdin, sc) {
        if (pmOf(name) === 'pnpm')
            return this.pnpm(args, stdin, sc);
        if (pmOf(name) === 'pnpx')
            return this.pnpm([lit('dlx'), ...args], stdin, sc);
        const inv = parsePm(name, args);
        const sub = inv.sub;
        const nested = this.nested(sc, name);
        if (inv.unknown !== null) {
            this.opaque(`${name} ${q(inv.unknown.raw)}: the guard cannot tell whether this option takes the next word, so it cannot tell which command ${name} runs`);
        }
        for (const o of inv.opts) {
            if (o.key === '--call')
                this.shellText(o.value, sc, `${name} --call`);
            if (inv.pm !== 'bun' || !['-e', '--eval', '-p', '--print'].includes(o.key))
                continue;
            if (o.value === null || o.value.dynamic)
                this.opaque('bun runs code that is only known at run time');
            else
                this.textCheck(o.value.text, true, 'bun inline code');
        }
        if (['npx', 'bunx'].includes(inv.pm)) {
            if (inv.positional.length > 0)
                this.run(inv.positional, [], [], stdin, nested);
            return;
        }
        if (sub === null)
            return;
        if (sub.dynamic) {
            this.opaque(`${name} ${sub.raw}: the subcommand is only known at run time`);
            return;
        }
        if (name === 'corepack') {
            // corepack yarn@4 runs that version of yarn.
            const word = sub.text.replace(/@.*$/, '');
            if (PM_NAMES.has(word))
                this.run([lit(word), ...args.slice(inv.subIndex + 1)], [], [], stdin, nested);
            return;
        }
        const pkgs = () => selectPackages(inv, sc.cwd);
        const s = inv.command ?? '';
        const pm = inv.pm;
        if (['exec', 'x', 'dlx'].includes(s) || (pm === 'yarn' && s === 'node')) {
            const argv = s === 'node' ? [lit('node'), ...inv.inner] : inv.inner;
            if (argv.length > 0)
                this.run(argv, [], [], stdin, nested);
            return;
        }
        if (pm === 'yarn' && (s === 'workspace' || s === 'workspaces')) {
            this.yarnWorkspaces(s, inv, stdin, nested);
            return;
        }
        if (['run', 'run-script'].includes(s)) {
            const scriptWord = inv.inner[0];
            if (scriptWord === undefined)
                return;
            if (scriptWord.dynamic) {
                this.opaque(`${name} runs a package script whose name is only known at run time`);
                return;
            }
            const found = this.runScripts(pkgs(), scriptWord.text, sc);
            if (!found && pm === 'bun')
                this.scriptFile(scriptWord, sc, name);
            return;
        }
        const lifecycle = {
            test: ['test'], start: ['start'], stop: ['stop'], restart: ['stop', 'restart', 'start'], 'install-test': ['test'], 'install-ci-test': ['test'],
        };
        const life = lifecycle[s];
        if (life !== undefined && pm !== 'bun') {
            for (const n of life)
                this.runScripts(pkgs(), n, sc);
            return;
        }
        if (BUILTINS[pm]?.has(s) === true)
            return;
        if (pm === 'npm')
            return;
        if (this.runScripts(pkgs(), s, sc))
            return;
        if (pm === 'bun' && SCRIPT_EXT[extname(s)] !== undefined) {
            this.scriptFile(sub, sc, name);
            return;
        }
        this.run(args.slice(inv.subIndex), [], [], stdin, nested);
    }
    /** yarn workspace NAME COMMAND, and yarn workspaces foreach|run COMMAND: a yarn command in those packages. */
    yarnWorkspaces(s, inv, stdin, sc) {
        const first = inv.inner[0];
        let command = inv.inner.slice(1);
        if (first === undefined)
            return;
        let pkgs = sc.cwd === null ? [] : workspacePackages(sc.cwd);
        if (s === 'workspace')
            pkgs = pkgs.filter((p) => !first.dynamic && p.name === first.text);
        else if (first.text === 'foreach') {
            const r = readArgs(command, FOREACH, 'pflag', true);
            this.unknownArg('yarn workspaces foreach', r.unknown);
            command = r.positional;
        }
        else if (first.text !== 'run')
            return;
        if (command.length === 0)
            return;
        const dirs = pkgs.length > 0 ? pkgs.map((p) => p.dir) : [null];
        for (const dir of dirs)
            this.run([lit('yarn'), ...command], [], [], stdin, { ...sc, cwd: dir, textCwd: dir });
    }
    make(args, sc) {
        let dir = sc.cwd;
        let file = null;
        const goals = [];
        for (let i = 0; i < args.length; i++) {
            const a = args[i];
            if (a === undefined)
                break;
            const t = a.text;
            if (t === '-C' || t === '--directory') {
                const v = args[i + 1];
                dir = v === undefined || v.dynamic ? null : pathOf(v, dir);
                i++;
            }
            else if (t.startsWith('--directory='))
                dir = pathOf({ ...a, text: t.slice(12) }, dir);
            else if (t === '-f' || t === '--file' || t === '--makefile') {
                file = args[i + 1]?.text ?? null;
                i++;
            }
            else if (t.startsWith('--file=') || t.startsWith('--makefile='))
                file = t.slice(t.indexOf('=') + 1);
            else if (['-I', '-o', '-W', '-l', '--include-dir', '--old-file', '--what-if'].includes(t))
                i++;
            else if (t.startsWith('-') || t.includes('='))
                continue;
            else if (a.dynamic) {
                this.opaque('make builds a target that is only known at run time');
                return;
            }
            else
                goals.push(t);
        }
        if (dir === null) {
            this.opaque('the guard cannot tell which Makefile make reads');
            return;
        }
        const candidates = file !== null ? [file] : ['GNUmakefile', 'makefile', 'Makefile'];
        let text = null;
        for (const c of candidates) {
            const p = pathOf(lit(c), dir);
            text = p === null ? null : readText(p);
            if (text !== null)
                break;
            if (p !== null && file === null && existsSync(p)) {
                this.opaque(`the guard cannot read ${q(c)} to see what make runs`);
                return;
            }
        }
        if (text === null) {
            if (file !== null)
                this.opaque(`the guard cannot read ${q(file)}`);
            return;
        }
        const rules = parseMakefile(text);
        const wanted = goals.length > 0 ? goals : rules.first === null ? [] : [rules.first];
        const seen = new Set();
        const scope = { cwd: dir, depth: sc.depth + 1, via: `${sc.via}make → ` };
        const visit = (target) => {
            if (seen.has(target))
                return;
            seen.add(target);
            const rule = rules.map.get(target);
            if (rule === undefined)
                return;
            for (const p of rule.prereqs)
                visit(p);
            for (const line of rule.recipe)
                this.analyzeText(line, scope, { kind: 'inherit' });
        };
        for (const g of wanted)
            visit(g);
    }
}
function statOk(p) {
    try {
        statSync(p);
        return true;
    }
    catch {
        return false;
    }
}
/** Commands of the other package managers, which are not script names (pnpm: see pnpm.ts). */
const BUILTINS = {
    yarn: new Set(('add install remove up upgrade why info list config set plugin link unlink pack publish init create global ' +
        'version workspaces workspace cache constraints explain npm patch patch-commit rebuild stage import outdated ' +
        'audit autoclean check licenses login logout owner policy tag team versions bin dedupe').split(' ')),
    bun: new Set(('install i add a remove rm update upgrade outdated link unlink pm init create c build test repl exec patch ' +
        'patch-commit publish audit info why upgrade').split(' ')),
};
function parseMakefile(text) {
    const map = new Map();
    let first = null;
    let current = [];
    const lines = text.replace(/\\\n/g, ' ').split('\n');
    for (const line of lines) {
        if (line.startsWith('\t')) {
            const cmd = line.slice(1).replace(/^[@+\-\s]+/, '').replaceAll('$$', '$');
            if (cmd.trim() !== '')
                for (const r of current)
                    r.recipe.push(cmd);
            continue;
        }
        if (line.trim() === '' || line.trimStart().startsWith('#'))
            continue;
        const m = /^([^:=#\t][^:=#]*?)\s*::?(?!=)(.*)$/.exec(line);
        if (m === null || m[1] === undefined) {
            current = [];
            continue;
        }
        const targets = m[1].trim().split(/\s+/);
        const after = m[2] ?? '';
        const semi = after.indexOf(';');
        const prereqs = (semi < 0 ? after : after.slice(0, semi)).trim().split(/\s+/).filter((x) => x !== '');
        current = [];
        for (const t of targets) {
            const rule = map.get(t) ?? { prereqs: [], recipe: [] };
            rule.prereqs.push(...prereqs);
            if (semi >= 0)
                rule.recipe.push(after.slice(semi + 1).replaceAll('$$', '$'));
            map.set(t, rule);
            current.push(rule);
            if (first === null && !t.startsWith('.'))
                first = t;
        }
    }
    return { map, first };
}
export function analyzeBash(command, cwd, home, projectDir, git, hints, isKnown = () => false) {
    const a = new Analyzer(home, projectDir, git, hints, isKnown);
    a.analyzeText(command, { cwd, depth: 0, via: '' }, { kind: 'inherit' });
    return a.result();
}
