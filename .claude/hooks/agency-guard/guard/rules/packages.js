import { PM_NAMES, parsePm } from "../shell/pm.js";
import { add, where } from "./context.js";
/** Supply-chain settings, lower-cased without dashes or underscores. */
export const SUPPLY_CHAIN_KEYS = new Set([
    'registry', 'registries', 'minimumreleaseage', 'minimumreleaseageexclude', 'onlybuiltdependencies',
    'onlybuiltdependenciesfile', 'neverbuiltdependencies', 'ignoredbuiltdependencies', 'allowbuilds', 'allowbuild',
    'dangerouslyallowallbuilds', 'overrides', 'patcheddependencies', 'packageextensions', 'trustpolicy',
    'trustpolicyexclude', 'trustpolicyignoreafter', 'strictdepbuilds', 'verifystoreintegrity', 'ignorescripts',
    'unsafeperm', 'scriptshell', 'nodeoptions', 'userconfig', 'globalconfig', 'pnpmfile', 'globalpnpmfile',
    'ignorepnpmfile', 'allowedunsafebuilds', 'storedir', 'cachedir',
]);
/** Keys where only a loosening value (false / no-) is a problem. */
const LOOSEN_ONLY = new Set(['ignorescripts', 'strictdepbuilds', 'verifystoreintegrity']);
export function normKey(k) {
    return k.toLowerCase().replace(/[-_]/g, '');
}
export function isSupplyChainKey(k) {
    const n = normKey(k);
    return SUPPLY_CHAIN_KEYS.has(n) || n.endsWith(':registry');
}
/** A --flag that changes a supply-chain setting for one command. */
function badFlag(t) {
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
    let neg = false;
    if (key.startsWith('no-')) {
        neg = true;
        key = key.slice(3);
    }
    const n = normKey(key);
    if (!isSupplyChainKey(key))
        return false;
    if (LOOSEN_ONLY.has(n))
        return neg || value === 'false';
    return true;
}
const INSTALL_SUBS = {
    pnpm: new Set(['add', 'update', 'up', 'upgrade', 'remove', 'rm', 'un', 'uninstall', 'link', 'ln', 'unlink', 'import',
        'rebuild', 'rb', 'dlx', 'create', 'setup', 'self-update', 'patch', 'patch-commit', 'patch-remove', 'dedupe',
        'install-test', 'it', 'add-test', 'env', 'runtime']),
    npm: new Set(['install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add',
        'ci', 'clean-install', 'ic', 'install-clean', 'isntall-clean', 'update', 'up', 'upgrade', 'udpate', 'uninstall',
        'un', 'unlink', 'remove', 'rm', 'r', 'exec', 'x', 'link', 'ln', 'rebuild', 'rb', 'dedupe', 'ddp', 'prune', 'init',
        'create', 'innit', 'install-test', 'it', 'install-ci-test', 'cit']),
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
export function checkPackages(cmd, ctx) {
    const name = cmd.name;
    if (name === null)
        return;
    const at = where(cmd);
    const args = cmd.argv.slice(1);
    const ask = (msg) => add(ctx, 'G-R5-install', 'ask', `${msg}; installing packages or tools needs Manuel, and every new package an entry in docs/dependencies.md${at}.`);
    const denyN1 = (msg) => add(ctx, 'G-N1-supply-chain-cmd', 'deny', `${msg}; supply-chain exceptions are Manuel's (N1)${at}.`);
    if (PM_NAMES.has(name) && name !== 'corepack') {
        const inv = parsePm(name, args);
        for (const o of inv.options)
            if (badFlag(o.text))
                denyN1(`${name} ${o.raw} changes a supply-chain setting for this command`);
        const pm = inv.pm;
        if (pm === 'npx' || pm === 'pnpx' || pm === 'bunx') {
            ask(`${name} downloads and runs a package`);
            return;
        }
        const sub = inv.sub?.text ?? null;
        const second = inv.positional[1]?.text;
        if (sub === null) {
            if (pm === 'yarn' && inv.options.length === 0)
                ask('a bare yarn installs every dependency');
            return;
        }
        if ((sub === 'config' || sub === 'c' || (pm === 'npm' && sub === 'set')) && (sub === 'set' || ['set', 'delete', 'edit', 'fix', 'unset', 'rm'].includes(second ?? ''))) {
            denyN1(`${name} ${sub} ${sub === 'set' ? '' : second ?? ''} writes package-manager settings`);
            return;
        }
        if (pm === 'pnpm' && sub === 'approve-builds') {
            denyN1('pnpm approve-builds lets packages run install scripts');
            return;
        }
        if (pm === 'pnpm' && (sub === 'install' || sub === 'i')) {
            const extra = inv.positional.slice(1);
            const texts = inv.options.map((o) => o.text);
            const frozen = texts.includes('--frozen-lockfile') &&
                !texts.some((t) => t === '--no-frozen-lockfile' || t.startsWith('--frozen-lockfile=') || t === '--fix-lockfile' || t === '--lockfile-only' || t === '--force' || t === '--resolution-only');
            if (extra.length > 0)
                ask(`pnpm ${sub} ${extra.map((e) => e.raw).join(' ')} adds packages`);
            else if (!frozen)
                ask(`pnpm ${sub} without --frozen-lockfile can change the lockfile`);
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
/** Variable assignments: on the command, via env/export/declare, or standalone. */
export function checkEnv(cmd, ctx) {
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
