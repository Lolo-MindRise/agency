// git: pushes and commits that reach main (R1), aliases and -c (R2), worktree bases (R8),
// and commands that drop untracked files or stage everything (N3).
import { basename } from 'node:path';
import { hasOption, parseGit, PUSH_SPEC, splitArgs } from "../shell/gitargs.js";
import { DYN, pathOf, readArgs } from "../shell/words.js";
import { isUnder } from "../state.js";
import { add, branchAt, isProtectedBranch, where } from "./context.js";
import { githubReposIn } from "./github.js";
const RISKY_CONFIG = /^(core\.(hookspath|pager|sshcommand|fsmonitor|editor|askpass|gitproxy|worktree)|credential\..*|include\..*|includeif\..*|filter\..*|diff\..*\.(textconv|command)|merge\..*\.driver|sequence\.editor|gpg\..*|protocol\..*|url\..*|remote\..*|branch\..*\.(pushremote|remote|merge)|push\..*|init\.templatedir|uploadpack\..*|receive\..*|http\..*|safe\.directory|pager\..*|interactive\.difffilter|instaweb\..*|web\.browser|browser\..*|mergetool\..*|difftool\..*|man\..*|help\.browser|submodule\..*|alias\..*)$/;
export function checkGit(cmd, a, ctx) {
    if (cmd.name !== 'git')
        return;
    const inv = parseGit(cmd.argv.slice(1), cmd.cwd);
    const at = where(cmd);
    for (const c of inv.configs) {
        if (c.key.startsWith('alias.'))
            add(ctx, 'G-R2-alias', 'deny', `git ${c.raw} defines a git alias, which would hide the real command${at}.`);
        else
            add(ctx, 'G-R2-git-c', 'ask', `git ${c.raw} changes git settings for this one command${at}.`);
    }
    for (const r of inv.redirects)
        add(ctx, 'G-R2-git-c', 'ask', `git ${r} points git at another repository or program${at}.`);
    const sub = inv.sub;
    if (sub === null || sub.dynamic)
        return;
    const s = sub.text;
    if (s === 'credential' || s.startsWith('credential-')) {
        add(ctx, 'G-R1-credentials', 'deny', `git ${s} reads or stores GitHub credentials; agents never touch tokens${at}.`);
        return;
    }
    gitScope(inv, s, ctx, at);
    const plumbing = plumbingWrite(s, inv.args);
    if (plumbing !== null) {
        add(ctx, 'G-R2-git-plumbing', 'ask', `git ${s} ${plumbing}. Plumbing like this can build a commit or move origin/main without touching the files, which the post-check trusts, so it needs Manuel: use git add, commit, fetch or switch${at}.`);
    }
    switch (s) {
        case 'push':
            push(cmd, inv, ctx);
            return;
        case 'send-pack':
        case 'http-push':
            add(ctx, 'G-R1-push-unresolved', 'ask', `git ${s} pushes without git push, which the guard does not check${at}.`);
            return;
        case 'clone': {
            const { options } = splitArgs(inv.args, CLONE_VALUES);
            if (hasOption(options, 'c', ['--config']))
                add(ctx, 'G-R2-git-c', 'ask', `git clone --config changes git settings in the new repository${at}.`);
            return;
        }
        case 'commit':
        case 'merge':
        case 'cherry-pick':
        case 'revert':
        case 'am':
        case 'pull':
        case 'rebase':
            commitOnMain(cmd, inv, s, ctx);
            return;
        case 'config':
            gitConfig(inv, ctx, at);
            return;
        case 'worktree':
            worktree(cmd, inv, ctx);
            return;
        case 'clean':
            clean(inv, ctx, at);
            return;
        case 'add':
        case 'stage':
            addAll(inv, ctx, at);
            return;
        case 'stash': {
            const { options } = splitArgs(inv.args, ['-m', '--message', '--pathspec-from-file']);
            if (hasOption(options, 'ua', ['--include-untracked', '--all'])) {
                add(ctx, 'G-N3-untracked', 'ask', `git stash ${options.map((o) => o.text).join(' ')} also stashes untracked or ignored files, which can lose them${at}.`);
            }
            return;
        }
        case 'checkout':
        case 'switch': {
            const { options } = splitArgs(inv.args, ['-b', '-B', '-c', '-C', '--orphan', '--conflict']);
            if (hasOption(options, 'f', ['--force', '--discard-changes'])) {
                add(ctx, 'G-N3-untracked', 'ask', `git ${s} --force throws away local changes and can overwrite untracked files${at}.`);
            }
            return;
        }
    }
}
/** Plumbing with no harmless form: what each one writes. */
const PLUMBING = {
    'commit-tree': 'makes a commit from any tree',
    'write-tree': 'makes a tree from the index',
    mktree: 'makes a tree from text',
    mktag: 'makes a tag object from text',
    'read-tree': 'replaces the index',
    'update-ref': 'moves or deletes any ref',
    'fast-import': 'makes commits and moves refs from a stream',
    'unpack-objects': 'adds objects from a pack',
    'index-pack': 'adds objects from a pack',
    'fetch-pack': 'adds objects from another repository',
    'checkout-index': 'writes the index over the files',
    'merge-index': 'runs a program that changes the index',
    'filter-branch': 'rewrites commits',
    replay: 'makes commits and moves refs',
};
const REFRESH = new Set(['-q', '--refresh', '--really-refresh', '--unmerged', '--ignore-missing', '--ignore-submodules']);
/** What a git command writes to the objects, the index or the refs behind the files' back, or null (D18). */
function plumbingWrite(s, args) {
    const always = Object.hasOwn(PLUMBING, s) ? PLUMBING[s] : undefined;
    if (always !== undefined)
        return always;
    const first = args[0]?.text;
    switch (s) {
        case 'hash-object': {
            const { options, positional } = splitArgs(args, ['-t', '--path']);
            // A word only known at run time could be -w.
            return hasOption(options, 'w', []) || positional.some((w) => w.dynamic && /^[-\0]/.test(w.text)) ? 'writes objects' : null;
        }
        case 'update-index':
            return args.every((w) => REFRESH.has(w.text)) ? null : 'changes the index';
        case 'symbolic-ref': {
            const { options, positional } = splitArgs(args, ['-m']);
            return positional.length > 1 || hasOption(options, 'd', ['--delete']) ? 'changes a ref' : null;
        }
        case 'replace': {
            const { options } = splitArgs(args, ['--format']);
            return args.length === 0 || hasOption(options, 'l', ['--list']) ? null : 'makes git read one object as another';
        }
        case 'refs':
            return first === undefined || ['list', 'exists', 'verify'].includes(first) ? null : 'changes how refs are kept';
        case 'reflog':
            return first !== undefined && ['delete', 'expire', 'drop', 'write'].includes(first) ? 'changes the record of what refs were' : null;
        case 'bundle':
            return first === 'unbundle' ? 'adds objects from a bundle' : null;
        case 'apply':
            return hasOption(splitArgs(args).options, '', ['--cached']) ? 'changes the index and not the files' : null;
        case 'fetch':
        case 'pull':
            return fetchInto(s, args);
        default:
            return null;
    }
}
/** A fetch that writes something other than the remote's own branch into refs/remotes. */
function fetchInto(s, args) {
    const { options, positional } = splitArgs(args, NETWORK_VALUES[s]);
    const map = options.findIndex((o) => o.text.startsWith('--refmap'));
    if (map >= 0 && `${options[map]?.text ?? ''}${options[map + 1]?.text ?? ''}`.includes(':'))
        return '--refmap chooses which refs a branch is written to';
    const remote = positional[0]?.text ?? '';
    for (const spec of positional.slice(1)) {
        const t = spec.text.replace(/^\+/, '');
        const colon = t.indexOf(':');
        if (colon < 0)
            continue;
        const dst = t.slice(colon + 1).replace(/^remotes\//, 'refs/remotes/');
        const src = t.slice(0, colon).replace(/^(refs\/)?heads\//, '');
        if (dst.startsWith('refs/remotes/') && dst !== `refs/remotes/${remote}/${src}`)
            return `${spec.raw} writes another branch into ${dst.replaceAll(DYN, '?')}`;
    }
    return null;
}
/** git subcommands that reach a remote; the first positionals they take as a URL. */
const NETWORK_SUBS = { clone: 1, fetch: 1, pull: 1, push: 1, 'ls-remote': 1, remote: 3, submodule: 2 };
const CLONE_VALUES = [
    '-b', '--branch', '-o', '--origin', '-c', '--config', '-u', '--upload-pack', '-j', '--jobs', '--depth', '--reference',
    '--reference-if-able', '--separate-git-dir', '--template', '--filter', '--server-option', '--shallow-since',
    '--shallow-exclude', '--revision', '--ref-format', '--bundle-uri',
];
const FETCH_VALUES = [
    '-o', '--server-option', '-j', '--jobs', '--depth', '--deepen', '--shallow-since', '--shallow-exclude', '--upload-pack',
    '--refmap', '--negotiation-tip', '--filter', '--submodule-prefix',
];
/** The options of each of them that take the next word. The same letter can be a flag in another one. */
const NETWORK_VALUES = {
    clone: CLONE_VALUES,
    fetch: FETCH_VALUES,
    pull: [...FETCH_VALUES, '-s', '--strategy', '-X', '--strategy-option', '--cleanup'],
    push: PUSH_SPEC.values,
    'ls-remote': ['--upload-pack', '--exec', '-o', '--server-option', '--sort'],
    remote: ['-t', '--track', '-m', '--master'],
    submodule: ['-b', '--branch', '--name', '--reference', '--depth', '--ref-format'],
};
/**
 * git clone, fetch, pull, ls-remote, push, remote add/set-url and submodule add with the
 * URL of another GitHub repository: git uses the same gh token as gh.
 */
function gitScope(inv, s, ctx, at) {
    const reach = NETWORK_SUBS[s];
    if (reach === undefined)
        return;
    const own = ctx.config.githubRepo.toLowerCase();
    const { positional } = splitArgs(inv.args, NETWORK_VALUES[s]);
    const action = positional[0]?.text;
    if (s === 'remote' && action !== 'add' && action !== 'set-url')
        return;
    if (s === 'submodule' && action !== 'add')
        return;
    const ask = (msg) => add(ctx, 'G-R1-git-scope', 'ask', `${msg}; agents work only in ${ctx.config.githubRepo}, so git outside it needs Manuel${at}.`);
    // Where the URL can be: clone/ls-remote/fetch/pull/push take it first; remote add|set-url
    // takes it third (after the name), submodule add second.
    const candidates = positional.slice(0, reach);
    for (const w of positional) {
        for (const repo of githubReposIn(w.text))
            if (repo !== own)
                ask(`git ${s} ${w.raw} names the repository ${repo}`);
    }
    for (const w of candidates) {
        if (w.dynamic)
            ask(`git ${s} ${w.raw}: the guard cannot see which repository this reaches`);
    }
}
function push(cmd, inv, ctx) {
    const at = where(cmd);
    const deny = (rule, msg) => add(ctx, rule, 'deny', msg + at + '.');
    const ask = (rule, msg) => add(ctx, rule, 'ask', msg + at + '.');
    const { opts, positional, unknown } = readArgs(inv.args, PUSH_SPEC, 'git');
    const given = (...keys) => opts.some((o) => keys.includes(o.key));
    const all = given('--all', '--branches');
    const mirror = given('--mirror');
    const tags = given('--tags', '--follow-tags');
    const del = given('--delete', '-d');
    const prune = given('--prune');
    const force = given('--force', '-f', '--force-with-lease', '--force-if-includes');
    for (const o of opts) {
        if (['--repo', '--receive-pack', '--exec'].includes(o.key)) {
            ask('G-R1-push-unresolved', `git push ${o.word.raw} changes where or how the push goes, which the guard cannot check`);
        }
    }
    if (unknown !== null) {
        ask('G-R1-push-unresolved', `git push ${unknown.raw}: the guard does not know this option, so it cannot tell where the push goes`);
    }
    const cur = branchAt(cmd, inv.cwd, ctx);
    const root = cur.root;
    const refs = root === null ? { heads: new Set(), tags: new Set() } : ctx.git.refs(root);
    if (mirror)
        deny('G-R1-push-main', 'git push --mirror pushes every branch, main included; only Manuel updates main');
    if (all) {
        const hit = [...refs.heads].filter((b) => isProtectedBranch(ctx, b));
        if (hit.length > 0 || refs.heads.size === 0)
            deny('G-R1-push-main', `git push --all would push ${hit.join(', ') || 'every branch'}; only Manuel updates main`);
    }
    if (tags)
        deny('G-R1-tags', 'pushing tags publishes releases, which is Manuel\'s call');
    if (force)
        ask('G-R1-force-push', 'a force push rewrites the remote branch');
    if (prune)
        ask('G-R1-delete-remote-branch', 'git push --prune deletes remote branches');
    const remote = positional[0];
    const specs = positional.slice(1);
    if (specs.length === 0 && !all && !mirror && !tags) {
        if (!cur.known) {
            ask('G-R1-push-unresolved', 'an earlier command on this line may switch branches, so the guard cannot tell which branch this push sends');
            return;
        }
        if (cur.branch === null) {
            if (root !== null)
                ask('G-R1-push-unresolved', 'HEAD is detached, so the guard cannot tell where this push goes');
            return;
        }
        if (isProtectedBranch(ctx, cur.branch)) {
            deny('G-R1-push-main', `this pushes the current branch, ${cur.branch}; only Manuel updates main. Push a feature branch and open a PR`);
            return;
        }
        const up = root === null ? null : ctx.git.upstream(root, cur.branch);
        if (up !== null && isProtectedBranch(ctx, up.branch)) {
            deny('G-R1-push-main', `${cur.branch} tracks ${up.remote}/${up.branch}, so this push would update ${up.branch}`);
            return;
        }
        if (remote === undefined && up === null) {
            ask('G-R1-push-unresolved', `${cur.branch} has no upstream, so the guard cannot tell where a bare git push goes`);
            return;
        }
        if (root !== null) {
            const cfg = ctx.git.config(root);
            const pushDefault = cfg.get('push.default')?.at(-1);
            const remotePush = [...cfg.keys()].some((k) => /^remote\..*\.push$/.test(k));
            if (pushDefault === 'matching' || remotePush) {
                ask('G-R1-push-unresolved', 'the git config makes a bare push update more than the current branch');
            }
        }
        return;
    }
    for (let k = 0; k < specs.length; k++) {
        const spec = specs[k];
        if (spec === undefined)
            continue;
        let t = spec.text;
        if (t === 'tag') {
            deny('G-R1-tags', `git push ${remote?.raw ?? ''} tag ${specs[k + 1]?.raw ?? ''} pushes a tag; releases are Manuel's call`);
            k++;
            continue;
        }
        if (t.startsWith('+')) {
            ask('G-R1-force-push', `the refspec ${spec.raw} force-pushes`);
            t = t.slice(1);
        }
        if (t === ':') {
            const hit = [...refs.heads].filter((b) => isProtectedBranch(ctx, b));
            if (hit.length > 0 || refs.heads.size === 0)
                deny('G-R1-push-main', `the refspec ${spec.raw} pushes every branch the remote also has, ${hit.join(', ') || 'main'} included; only Manuel updates main`);
            else
                ask('G-R1-push-unresolved', `the refspec ${spec.raw} pushes every branch the remote also has`);
            continue;
        }
        const colon = t.indexOf(':');
        const src = colon < 0 ? t : t.slice(0, colon);
        const dst = colon < 0 ? null : t.slice(colon + 1);
        if (spec.dynamic || spec.glob) {
            if (dst !== null && !dst.includes(DYN) && !spec.glob) {
                classify(dst, src, true, del, spec.raw);
                continue;
            }
            ask('G-R1-push-unresolved', `the guard cannot tell where the refspec ${spec.raw} pushes`);
            continue;
        }
        const isDelete = del || (colon >= 0 && src === '');
        classify(dst !== null && dst !== '' ? dst : src, src, dst !== null && dst !== '', isDelete, spec.raw);
    }
    function classify(given, src, explicitDst, isDelete, raw) {
        // git finds heads/main and tags/v1 under refs/.
        const name = /^(heads|tags)\//.test(given) ? `refs/${given}` : given;
        if (name.includes('*')) {
            if (name.startsWith('refs/tags/'))
                deny('G-R1-tags', `the refspec ${raw} pushes every tag`);
            else
                deny('G-R1-push-main', `the wildcard refspec ${raw} reaches main; only Manuel updates main`);
            return;
        }
        let kind;
        let ref = name;
        if (name.startsWith('refs/heads/')) {
            kind = 'branch';
            ref = name.slice(11);
        }
        else if (name.startsWith('refs/tags/')) {
            kind = 'tag';
            ref = name.slice(10);
        }
        else if (name.startsWith('refs/'))
            kind = 'other';
        else if (name === 'HEAD' || name === '@') {
            // As a destination it is the remote's HEAD, not the branch checked out here.
            if (explicitDst || !cur.known || cur.branch === null) {
                ask('G-R1-push-unresolved', `the guard cannot tell which branch ${raw} pushes`);
                return;
            }
            kind = 'branch';
            ref = cur.branch;
        }
        else if (!explicitDst && !refs.heads.has(name) && refs.tags.has(name))
            kind = 'tag';
        else if (explicitDst && refs.tags.has(src) && !refs.heads.has(name))
            kind = 'tag';
        else
            kind = 'branch';
        if (kind === 'tag') {
            deny('G-R1-tags', `${raw} pushes the tag ${ref}; releases are Manuel's call`);
            return;
        }
        if (kind === 'other') {
            ask('G-R1-push-unresolved', `${raw} pushes to ${name}, which is not a branch the guard knows`);
            return;
        }
        if (isProtectedBranch(ctx, ref)) {
            deny('G-R1-push-main', `${raw} ${isDelete ? 'deletes' : 'updates'} ${ref}; only Manuel updates main. Push a feature branch and open a PR`);
            return;
        }
        if (isDelete)
            ask('G-R1-delete-remote-branch', `${raw} deletes the remote branch ${ref}`);
    }
}
function commitOnMain(cmd, inv, sub, ctx) {
    const { options } = splitArgs(inv.args, ['-m', '--message', '-F', '--file', '-C', '-c', '-s', '--strategy', '-X', '--strategy-option']);
    const texts = options.map((o) => o.text);
    if (texts.some((t) => ['--abort', '--quit', '--skip', '--show-current-patch'].includes(t)))
        return;
    if (sub === 'pull' && texts.includes('--ff-only'))
        return;
    const cur = branchAt(cmd, inv.cwd, ctx);
    const at = where(cmd);
    if (!cur.known) {
        add(ctx, 'G-R1-commit-main', 'ask', `an earlier command on this line may switch branches, so the guard cannot tell whether git ${sub} runs on main${at}.`);
        return;
    }
    if (cur.branch !== null && isProtectedBranch(ctx, cur.branch)) {
        add(ctx, 'G-R1-commit-main', 'deny', `git ${sub} would change ${cur.branch}, a protected branch; only Manuel updates main. Work on a feature branch${at}.`);
    }
}
function gitConfig(inv, ctx, at) {
    const { options, positional } = splitArgs(inv.args, ['--file', '-f', '--blob', '--type', '--default', '--comment', '--value']);
    const texts = options.map((o) => o.text);
    const verbs = ['set', 'unset', 'rename-section', 'remove-section', 'edit', 'get', 'list'];
    const verb = positional[0] !== undefined && verbs.includes(positional[0].text) ? positional[0].text : null;
    const keys = verb === null ? positional : positional.slice(1);
    const readOnly = verb === 'get' || verb === 'list' ||
        texts.some((t) => ['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list', '-l', '--get-color', '--get-colorbool'].includes(t)) ||
        (verb === null && keys.length === 1 && !texts.some((t) => ['--add', '--replace-all', '--unset', '--unset-all', '--rename-section', '--remove-section', '--edit', '-e'].includes(t)));
    if (readOnly)
        return;
    if (verb === 'edit' || texts.includes('--edit') || texts.includes('-e')) {
        add(ctx, 'G-R2-git-c', 'ask', `git config --edit opens the git config in an editor${at}.`);
        return;
    }
    const key = keys[0];
    if (key === undefined)
        return;
    if (key.dynamic) {
        add(ctx, 'G-R2-git-c', 'ask', `git config writes a setting whose name is only known at run time${at}.`);
        return;
    }
    const k = key.text.toLowerCase();
    if (k.startsWith('alias.'))
        add(ctx, 'G-R2-alias', 'deny', `git config ${key.raw} defines a git alias, which would hide the real command${at}.`);
    else if (RISKY_CONFIG.test(k))
        add(ctx, 'G-R2-git-c', 'ask', `git config ${key.raw} changes how git runs programs, pushes or authenticates${at}.`);
}
function worktree(cmd, inv, ctx) {
    const at = where(cmd);
    const action = inv.args[0]?.text;
    if (action === 'remove') {
        const { options } = splitArgs(inv.args.slice(1));
        if (hasOption(options, 'f', ['--force'])) {
            add(ctx, 'G-N3-untracked', 'ask', `git worktree remove --force deletes the worktree with any untracked or ignored files in it${at}.`);
        }
        return;
    }
    if (action !== 'add')
        return;
    const { options, positional } = splitArgs(inv.args.slice(1), ['-b', '-B', '--orphan', '--reason']);
    if (options.some((o) => o.text === '--orphan'))
        return;
    const cur = branchAt(cmd, inv.cwd, ctx);
    const path = positional[0];
    const base = positional[1];
    const current = cur.known ? cur.branch : null;
    const deny = (msg) => add(ctx, 'G-R8-worktree-base', 'deny', `${msg}; worktrees must branch from the current branch (${current ?? 'unknown'}) or HEAD${at}.`);
    if (base === undefined) {
        const newBranch = hasOption(options, 'bBd', ['--detach']);
        if (newBranch || path === undefined || path.dynamic || cur.root === null)
            return;
        const name = basename(path.text);
        if (ctx.git.refs(cur.root).heads.has(name) && name !== current)
            deny(`git worktree add ${path.raw} checks out the existing branch ${name}`);
        return;
    }
    if (base.dynamic || base.glob) {
        deny(`the guard cannot tell which commit ${base.raw} is`);
        return;
    }
    const ok = base.text === 'HEAD' || base.text === '@' || (current !== null && base.text === current);
    if (!ok)
        deny(`git worktree add starts from ${base.raw}`);
}
function clean(inv, ctx, at) {
    const { options } = splitArgs(inv.args, ['-e', '--exclude']);
    const force = hasOption(options, 'f', ['--force']);
    const dry = hasOption(options, 'n', ['--dry-run']);
    if (dry && !force)
        return;
    add(ctx, 'G-N3-git-clean', 'ask', `git clean deletes untracked${hasOption(options, 'xX', []) ? ' and ignored' : ''} files, and git cannot bring them back${at}.`);
}
function addAll(inv, ctx, at) {
    const { options, positional, afterDashDash } = splitArgs(inv.args, ['--chmod', '--pathspec-from-file']);
    const ask = (why) => add(ctx, 'G-N3-git-add-all', 'ask', `${why}, so placeholders and stray files could get in${at}.`);
    if (hasOption(options, 'Af', ['--all', '--no-ignore-removal', '--force'])) {
        ask(`git add ${options.map((o) => o.text).join(' ')} stages everything or forces ignored files`);
        return;
    }
    if (options.some((o) => o.text.startsWith('--pathspec-from-file'))) {
        ask('git add --pathspec-from-file stages paths the guard cannot see');
        return;
    }
    const root = inv.cwd === null ? null : ctx.git.toplevel(inv.cwd);
    for (const p of [...positional, ...(afterDashDash ?? [])]) {
        if (p.dynamic || p.glob || /[*?[]/.test(p.text) || p.text.startsWith(':')) {
            ask(`git add ${p.raw} is a pattern that can match everything`);
            return;
        }
        const abs = pathOf(p, inv.cwd);
        if (abs === null || root === null || isUnder(root, abs)) {
            ask(`git add ${p.raw} stages the whole checkout`);
            return;
        }
    }
}
