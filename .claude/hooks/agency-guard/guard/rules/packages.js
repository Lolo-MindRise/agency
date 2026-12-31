// Package installs (R5) and supply-chain settings changed by command (N1).
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { inWorkspace, nearestPkgDir, PM_NAMES, parsePm, pmOf, selectPackages } from "../shell/pm.js";
import { judgePnpm, parsePnpm, PNPM_COMMANDS } from "../shell/pnpm.js";
import { lit } from "../shell/words.js";
import { isUnder } from "../state.js";
import { add, checkoutRoots, where } from "./context.js";
import { isSupplyChainKey, normKey, SUPPLY_CHAIN_KEYS } from "./settings.js";
/** The only name pnpm reads (12.30.1); it does not look at pnpm-workspace.yml. */
const WORKSPACE_FILE = 'pnpm-workspace.yaml';
/** Keys where only turning the flag off (false / no-) is a problem. */
const LOOSEN_ONLY = new Set([
    'ignorescripts', 'strictdepbuilds', 'verifystoreintegrity', 'minimumreleaseagestrict', 'blockexoticsubdeps', 'lockfile',
    'frozenlockfile', 'strictstorepkgcontentcheck', 'audit', 'strictssl',
]);
/** Keys where only turning the flag on is a problem. */
const ENABLE_ONLY = new Set(['trustlockfile', 'minimumreleaseageignoremissingtime', 'sideeffectscache']);
/** A --flag that changes a supply-chain setting for one command. */
function badFlag(t, pm) {
    if (!t.startsWith('--'))
        return false;
    let key = t.slice(2);
    let value = null;
    const eq = key.indexOf('=');
    if (eq >= 0) {
        value = key.slice(eq + 1);
        key = key.slice(0, eq);
    }
    if (key.startsWith('config.'))
        return true;
    // --permissions.esbuild.build=true sets a value under the key.
    if (SUPPLY_CHAIN_KEYS.has(normKey(key.split('.')[0] ?? '')) && key.includes('.'))
        return true;
    let neg = false;
    if (key.startsWith('no-')) {
        neg = true;
        key = key.slice(3);
    }
    const n = normKey(key);
    if (!isSupplyChainKey(key))
        return false;
    // npm's --include names a dependency type (dev, optional, peer), not a file.
    if (n === 'include' && pm !== 'pnpm')
        return false;
    const off = neg || value === 'false';
    if (LOOSEN_ONLY.has(n))
        return off;
    if (ENABLE_ONLY.has(n))
        return !off;
    return true;
}
/**
 * pnpm options that load settings from another file for one command, and are not settings
 * keys: a dotenv file can set PNPM_CONFIG_*, an auth file sets the registry.
 */
const PNPM_BAD_OPTIONS = new Set(['--env-file', '--npmrc-auth-file']);
/**
 * Commands of npm, yarn and bun that write to a registry or use its credentials (pnpm: see
 * pnpm.ts). npm's are the full names: npmCommand resolves its aliases and shortened words.
 */
const REGISTRY_SUBS = {
    npm: new Set(['publish', 'unpublish', 'deprecate', 'undeprecate', 'dist-tag', 'owner', 'access', 'team', 'org', 'token',
        'profile', 'login', 'adduser', 'logout', 'star', 'unstar', 'stage', 'trust', 'hook']),
    yarn: new Set(['publish', 'login', 'logout', 'owner', 'tag', 'team', 'access']),
    bun: new Set(['publish']),
};
/** Install-like commands of npm, yarn and bun (pnpm: see pnpm.ts). */
const INSTALL_SUBS = {
    npm: new Set(['install', 'ci', 'update', 'uninstall', 'exec', 'link', 'rebuild', 'dedupe', 'prune', 'init', 'install-test',
        'install-ci-test', 'shrinkwrap']),
    yarn: new Set(['add', 'install', 'remove', 'up', 'upgrade', 'dlx', 'global', 'link', 'unlink', 'import', 'set',
        'plugin', 'patch-commit', 'rebuild', 'dedupe', 'create']),
    bun: new Set(['install', 'i', 'add', 'a', 'remove', 'rm', 'update', 'upgrade', 'x', 'create', 'c', 'link', 'unlink',
        'patch', 'patch-commit']),
};
const OTHER_INSTALLERS = {
    pip: new Set(['install', 'uninstall', 'download', 'wheel']),
    pip3: new Set(['install', 'uninstall', 'download', 'wheel']),
    pipx: new Set(['install', 'run', 'inject', 'upgrade', 'upgrade-all', 'reinstall', 'reinstall-all', 'uninstall']),
    uv: new Set(['add', 'remove', 'sync', 'run', 'pip', 'tool', 'python', 'lock', 'self']),
    uvx: 'any',
    poetry: new Set(['add', 'remove', 'install', 'update', 'lock', 'self']),
    pdm: new Set(['add', 'remove', 'install', 'update', 'sync', 'lock']),
    conda: new Set(['install', 'create', 'update', 'remove', 'upgrade', 'uninstall']),
    mamba: new Set(['install', 'create', 'update', 'remove', 'upgrade', 'uninstall']),
    gem: new Set(['install', 'update', 'uninstall']),
    bundle: new Set(['install', 'update', 'add', 'remove']),
    cargo: new Set(['add', 'install', 'update', 'remove', 'binstall']),
    go: new Set(['install', 'get']),
    apt: new Set(['install', 'remove', 'purge', 'upgrade', 'full-upgrade', 'dist-upgrade', 'autoremove', 'reinstall', 'update']),
    'apt-get': new Set(['install', 'remove', 'purge', 'upgrade', 'dist-upgrade', 'autoremove', 'reinstall', 'update', 'build-dep', 'source']),
    aptitude: new Set(['install', 'remove', 'purge', 'upgrade', 'full-upgrade', 'safe-upgrade', 'reinstall', 'update']),
    dpkg: new Set(['-i', '--install', '-r', '--remove', '-P', '--purge']),
    dnf: new Set(['install', 'remove', 'upgrade', 'update', 'reinstall', 'erase', 'downgrade']),
    yum: new Set(['install', 'remove', 'upgrade', 'update', 'reinstall', 'erase', 'downgrade']),
    apk: new Set(['add', 'del', 'upgrade', 'fix']),
    pacman: 'any',
    zypper: new Set(['install', 'in', 'remove', 'rm', 'update', 'up', 'dist-upgrade', 'dup']),
    snap: new Set(['install', 'remove', 'refresh', 'revert']),
    flatpak: new Set(['install', 'uninstall', 'update']),
    brew: new Set(['install', 'uninstall', 'remove', 'rm', 'upgrade', 'update', 'reinstall', 'tap', 'link', 'bundle']),
    port: new Set(['install', 'uninstall', 'upgrade', 'selfupdate']),
    'nix-env': 'any',
    nvm: new Set(['install', 'reinstall-packages', 'use', 'alias']),
    fnm: new Set(['install', 'use', 'default']),
    volta: new Set(['install', 'fetch', 'pin', 'setup']),
    asdf: new Set(['install', 'plugin', 'global', 'local', 'set']),
    mise: new Set(['install', 'use', 'upgrade', 'plugins', 'self-update']),
    rustup: new Set(['install', 'toolchain', 'target', 'component', 'update', 'default', 'self']),
    composer: new Set(['require', 'install', 'update', 'remove', 'global']),
    corepack: new Set(['enable', 'disable', 'prepare', 'install', 'use', 'up', 'pack', 'hydrate']),
    deno: new Set(['install', 'add', 'remove', 'outdated', 'upgrade']),
};
/** True when `pnpm deploy` and the like run the package's own script of that name instead. */
export function scriptReplaces(inv, cwd) {
    const s = inv.sub?.text ?? '';
    if (inv.forced || PNPM_COMMANDS.get(s)?.scriptWins !== true)
        return false;
    // A recursive or filtered run may use the script in one package and not in another.
    const b = inv.before;
    if (b.recursive || b.filters.length > 0)
        return false;
    const pkgs = selectPackages(b, cwd);
    return pkgs !== null && pkgs.some((p) => p.scripts[s] !== undefined);
}
/** True when pnpm runs a package script or a program of the project, before which it can install what is missing. */
function runsCode(inv, script) {
    if (inv.sub === null || inv.sub.dynamic)
        return false;
    const known = PNPM_COMMANDS.get(inv.sub.text);
    // Any other word is a script or a program.
    if (known === undefined || known.kind === 'script')
        return true;
    const name = known.names[0];
    if (name === 'run' || name === 'exec')
        return inv.inner.length > 0;
    return name === 'restart' || script;
}
/**
 * Why pnpm would not use the project's own pnpm-workspace.yaml for this command, or null (D35).
 * That file has verifyDepsBeforeRun: without it pnpm installs before every script. The guard does
 * not check here that the setting is there (plan 0003, H29).
 */
function skipsSettings(inv, opts, cmd, ctx) {
    const skip = opts.find((o) => o.key === '--ignore-workspace');
    if (skip !== undefined)
        return `${skip.word.raw} makes pnpm skip pnpm-workspace.yaml`;
    const known = inv.dir === null ? cmd.cwd !== null : !inv.dir.dynamic && (cmd.cwd !== null || isAbsolute(inv.dir.text));
    if (!known)
        return 'the folder is only known when it runs';
    const dir = resolve(cmd.cwd ?? '/', inv.dir?.text ?? '.');
    const pkg = nearestPkgDir(dir);
    if (pkg === null)
        return null;
    const checkout = checkoutRoots(ctx).filter((r) => isUnder(pkg, r)).sort((a, b) => b.length - a.length)[0];
    if (checkout === undefined)
        return `${pkg} is outside this project`;
    if (!existsSync(join(checkout, WORKSPACE_FILE)))
        return null;
    for (let d = dir; d !== checkout && isUnder(d, checkout); d = dirname(d)) {
        if (existsSync(join(d, WORKSPACE_FILE)))
            return `${relative(checkout, join(d, WORKSPACE_FILE))} takes the place of the one at the root`;
    }
    // From here, these run in the packages of the workspace only.
    if (inv.recursive || inv.filters.length > 0 || inv.workspaceRoot)
        return null;
    return inWorkspace(checkout, pkg) ? null : `the workspace does not list ${relative(checkout, pkg)}, so its settings do not count there`;
}
export function checkPackages(cmd, ctx) {
    const name = cmd.name;
    if (name === null)
        return;
    const at = where(cmd);
    const args = cmd.argv.slice(1);
    // An open warning can be about a setting that only a commit made here has (D18), and an install would use it.
    const hold = () => {
        const ids = ctx.supplyWarnings;
        if (ids.length === 0)
            return;
        add(ctx, 'G-N2-unacknowledged', 'ask', `supply-chain settings changed, and Manuel has not acknowledged it (${ids.length === 1 ? 'warning' : 'warnings'} ${ids.join(', ')}); until then every install asks${at}. In his own terminal: \`${ctx.cli} status\`, and then \`${ctx.cli} ack ${ids.join(' ')}\`.`);
    };
    const ask = (msg) => {
        add(ctx, 'G-R5-install', 'ask', `${msg}; installing packages or tools needs Manuel, and every new package an entry in docs/dependencies.md${at}.`);
        hold();
    };
    const denyN1 = (msg) => add(ctx, 'G-N1-supply-chain-cmd', 'deny', `${msg}; supply-chain exceptions are Manuel's (N1)${at}.`);
    const denyRegistry = (msg) => add(ctx, 'G-N1-registry-write', 'deny', `${msg}; agents never publish or touch registry credentials${at}.`);
    if (pmOf(name) === 'pnpm' || pmOf(name) === 'pnpx') {
        const inv = parsePnpm(pmOf(name) === 'pnpx' ? [lit('dlx'), ...args] : args);
        // When a package script replaces pnpm's own command, only the options before the word
        // are pnpm's, and the script's commands are checked on their own.
        const script = scriptReplaces(inv, cmd.cwd);
        const own = script ? inv.opts.slice(0, inv.beforeCount) : inv.opts;
        for (const o of own) {
            if (badFlag(o.word.text, 'pnpm') || PNPM_BAD_OPTIONS.has(o.key))
                denyN1(`pnpm ${o.word.raw} changes a supply-chain setting for this command`);
        }
        const skips = runsCode(inv, script) ? skipsSettings(inv, own, cmd, ctx) : null;
        if (skips !== null)
            ask(`pnpm ${inv.sub?.raw ?? ''} can install packages before it runs anything: ${skips}`);
        if (script)
            return;
        const v = judgePnpm(inv);
        if (v.act === 'deny' && v.rule === 'registry')
            denyRegistry(`pnpm ${inv.sub?.raw ?? ''} ${v.why}`);
        else if (v.act === 'deny')
            denyN1(v.why);
        else if (v.act === 'ask' && v.install)
            ask(v.why);
        else if (v.act === 'ask')
            add(ctx, 'G-R5-install', 'ask', `${v.why}; this change needs Manuel${at}.`);
        else if (v.install === true)
            hold();
        return;
    }
    if (PM_NAMES.has(name) && name !== 'corepack') {
        const inv = parsePm(name, args);
        // The option is judged by its full name, not as it was typed (npm --regist is --registry).
        for (const o of inv.opts) {
            if (badFlag(o.value === null ? o.key : `${o.key}=${o.value.text}`, inv.pm))
                denyN1(`${name} ${o.word.raw} changes a supply-chain setting for this command`);
        }
        const pm = inv.pm;
        if (pm === 'npx' || pm === 'bunx') {
            ask(`${name} downloads and runs a package`);
            return;
        }
        // npm 11 dropped hook; older versions still have it.
        const sub = inv.command ?? (pm === 'npm' && inv.sub?.text === 'hook' ? 'hook' : null);
        const second = inv.positional[1]?.text;
        if (inv.sub === null) {
            if (pm === 'yarn' && inv.opts.length === 0)
                ask('a bare yarn installs every dependency');
            return;
        }
        if (sub === null)
            return;
        if (pm === 'npm' && ['approve-scripts', 'install-scripts', 'deny-scripts'].includes(sub)) {
            denyN1(`npm ${sub} changes which packages may run install scripts`);
            return;
        }
        if (pm === 'npm' && sub === 'audit' && second === 'fix')
            ask('npm audit fix installs packages');
        if ((sub === 'config' || (pm === 'npm' && sub === 'set')) && (sub === 'set' || ['set', 'delete', 'edit', 'fix', 'unset', 'rm'].includes(second ?? ''))) {
            denyN1(`${name} ${sub} ${sub === 'set' ? '' : second ?? ''} writes package-manager settings`);
            return;
        }
        // yarn 2+ groups its registry commands under `yarn npm`.
        const reg = pm === 'yarn' && sub === 'npm' ? second : sub;
        // Only a lone --help prints help for certain; after another option it may be its value.
        const help = inv.opts.length === 1 && inv.opts[0]?.word.text === '--help';
        if (reg !== undefined && REGISTRY_SUBS[pm]?.has(reg) === true && !help) {
            denyRegistry(`${name} ${reg} writes to a package registry or uses its credentials`);
            return;
        }
        if (pm === 'npm' && sub === 'pkg' && ['set', 'delete', 'fix'].includes(second ?? '')) {
            ask(`npm pkg ${second ?? ''} edits package.json`);
            return;
        }
        if (INSTALL_SUBS[pm]?.has(sub) === true)
            ask(`${name} ${sub} installs, removes or updates packages`);
        return;
    }
    const rule = OTHER_INSTALLERS[name];
    if (rule === undefined)
        return;
    const first = args.find((a) => !a.text.startsWith('-') || name === 'dpkg');
    if (rule === 'any') {
        if (args.length > 0 && !args.every((a) => ['--version', '-V', '--help', '-h'].includes(a.text)))
            ask(`${name} installs or changes packages`);
        return;
    }
    if (name === 'dpkg') {
        if (args.some((a) => rule.has(a.text)))
            ask('dpkg installs or removes packages');
        return;
    }
    if (first !== undefined && (first.dynamic || rule.has(first.text)))
        ask(`${name} ${first.raw} installs or changes packages or tools`);
}
const DANGER_ENV = new Set([
    'PATH', 'BASH_ENV', 'ENV', 'NODE_OPTIONS', 'NODE_PATH', 'IFS', 'PROMPT_COMMAND', 'SHELLOPTS', 'BASHOPTS', 'PS4',
    'HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'ZDOTDIR', 'PYTHONPATH', 'PYTHONSTARTUP', 'PYTHONHOME',
    'PERL5LIB', 'PERL5OPT', 'PERLLIB', 'RUBYOPT', 'RUBYLIB', 'GH_REPO', 'GH_HOST', 'GH_TOKEN', 'GITHUB_TOKEN',
    'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_CONFIG_DIR', 'SSH_ASKPASS', 'SUDO_ASKPASS', 'LESSOPEN',
    'LESSCLOSE', 'CLAUDE_PROJECT_DIR', 'CLAUDE_CONFIG_DIR', 'COREPACK_HOME', 'COREPACK_NPM_REGISTRY', 'PNPM_HOME',
]);
const SAFE_VALUE_ENV = new Set(['GIT_PAGER', 'PAGER', 'GH_PAGER', 'MANPAGER', 'GIT_EDITOR', 'GIT_SEQUENCE_EDITOR', 'EDITOR', 'VISUAL']);
const SAFE_VALUES = new Set(['', 'cat', 'less', 'less -R', 'less -FRX', 'more', 'true', ':']);
const GIT_SAFE = new Set([
    'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_AUTHOR_DATE', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL',
    'GIT_COMMITTER_DATE', 'GIT_TERMINAL_PROMPT', 'GIT_TRACE', 'GIT_TRACE2', 'GIT_TRACE_PERFORMANCE', 'GIT_TRACE_SETUP',
    'GIT_TRACE_PACKET', 'GIT_CURL_VERBOSE', 'GIT_OPTIONAL_LOCKS', 'GIT_ADVICE', 'GIT_MERGE_AUTOEDIT', 'GIT_FLUSH',
    'GIT_PROGRESS_DELAY', 'GIT_LFS_SKIP_SMUDGE',
]);
/** Variables that make a package manager read other settings files, or that set its proxy and certificates. */
const PM_ENV = new Set([
    'HOME', 'XDG_CONFIG_HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'PROXY', 'NODE_EXTRA_CA_CERTS',
    'NODE_TLS_REJECT_UNAUTHORIZED', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
]);
/**
 * Variable assignments: on the command, via env/export/declare, or standalone. runsPm: the
 * same call runs a package manager, which an exported variable would reach.
 */
export function checkEnv(cmd, runsPm, ctx) {
    const at = where(cmd);
    const pairs = cmd.assigns.map((a) => ({ name: a.name, value: a.value }));
    if (cmd.name !== null && ['export', 'declare', 'typeset', 'local', 'readonly', 'env', 'cross-env'].includes(cmd.name)) {
        for (const w of cmd.argv.slice(1)) {
            const m = /^([A-Za-z_][A-Za-z0-9_]*)\+?=/.exec(w.text);
            if (m !== null && m[1] !== undefined)
                pairs.push({ name: m[1], value: { ...w, text: w.text.slice(m[0].length) } });
        }
    }
    for (const { name, value } of pairs) {
        const up = name.toUpperCase();
        if (/^(NPM|PNPM|YARN|BUN)_CONFIG_/.test(up)) {
            add(ctx, 'G-N1-supply-chain-cmd', 'deny', `${name} changes package-manager settings for the command; supply-chain exceptions are Manuel's (N1)${at}.`);
            add(ctx, 'G-R2-env', 'ask', `${name} changes how the package manager runs${at}.`);
            continue;
        }
        if (runsPm && PM_ENV.has(up)) {
            add(ctx, 'G-N1-supply-chain-cmd', 'deny', `${name} changes which settings files, proxy or certificates the package manager uses; supply-chain exceptions are Manuel's (N1)${at}.`);
        }
        let risky;
        if (SAFE_VALUE_ENV.has(name))
            risky = value.dynamic || !SAFE_VALUES.has(value.text.trim());
        else if (GIT_SAFE.has(name))
            risky = false;
        else
            risky = name.startsWith('GIT_') || DANGER_ENV.has(name) || /^(LD|DYLD)_/.test(name);
        if (risky)
            add(ctx, 'G-R2-env', 'ask', `setting ${name} can change which programs run or what git and the guard see${at}.`);
    }
}
/** Shell aliases (git aliases are in git.ts). */
export function checkAlias(cmd, ctx) {
    const at = where(cmd);
    if (cmd.name === 'alias' && cmd.argv.slice(1).some((w) => w.text.includes('=') || w.dynamic)) {
        add(ctx, 'G-R2-alias', 'deny', `alias defines a shell alias, which would hide the real command${at}.`);
    }
    if (cmd.name === 'shopt' && cmd.argv.some((w) => w.text === 'expand_aliases') && !cmd.argv.some((w) => w.text === '-u')) {
        add(ctx, 'G-R2-alias', 'deny', `shopt -s expand_aliases turns on shell aliases${at}.`);
    }
}
