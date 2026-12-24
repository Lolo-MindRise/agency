// GitHub: gh pr merge, gh api and curl writes, GitHub settings, credentials, MCP tools (R1).
import { execFileSync } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { pathOf } from "../shell/words.js";
import { isUnder } from "../state.js";
import { globToRegExp } from "../config.js";
import { GH_CONFIG_DIR_NAMES, ghConfigDirs, TOKEN_PATH_TEXT } from "../ghpaths.js";
import { add, inProject, isProtectedBranch, where } from "./context.js";
const SENSITIVE_API = /(^|\/)(merges|pulls\/[^/]+\/merge|git\/refs|git\/tags|refs|protection|rulesets?|secrets|variables|environments|hooks|keys|collaborators|invitations|teams|transfer|releases|deployments|actions\/permissions|branches\/[^/]+\/rename|pages|autolinks|interactions|git-receive-pack)(\/|$|\?)/;
const REPO_ROOT_API = /^\/?repos\/[^/]+\/[^/]+\/?$/;
/** A github.com host (or subdomain) in a word. */
const GITHUB_HOST = /(^|[^A-Za-z0-9.-])([A-Za-z0-9-]+\.)*github\.com(?![A-Za-z0-9-])/i;
/** owner/name after github.com in a URL or an scp-style remote. */
const GITHUB_REPO_URL = /(?:^|[^A-Za-z0-9.-])github\.com[/:]([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+)/gi;
/** gh commands that read or act across repositories, not within this one. */
const CROSS_REPO_GH = new Set([
    'search', 'status', 'org', 'project', 'codespace', 'cs', 'extension', 'extensions', 'ext', 'attestation', 'copilot', 'agent-task',
]);
/** gh top-level commands; anything else is an extension or an alias. */
const KNOWN_GH = new Set([
    'auth', 'browse', 'gist', 'issue', 'org', 'pr', 'project', 'release', 'repo', 'cache', 'run', 'workflow', 'alias', 'api',
    'attestation', 'completion', 'config', 'extension', 'extensions', 'ext', 'gpg-key', 'label', 'ruleset', 'search', 'secret',
    'ssh-key', 'status', 'variable', 'codespace', 'cs', 'help', 'version', 'accessibility', 'preview', 'licenses',
]);
/** HTTP and socket clients the guard knows; agents use gh for GitHub. */
const HTTP_CLIENTS = new Set([
    'curl', 'curlie', 'wget', 'wget2', 'http', 'https', 'httpie', 'xh', 'xhs', 'aria2c', 'axel', 'lynx', 'w3m',
    'links', 'elinks', 'nc', 'ncat', 'netcat', 'socat', 'telnet', 'openssl',
]);
const TOKEN_VARS = /\$\{?(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)\b/;
function positionals(args, values) {
    const out = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === undefined)
            break;
        if (a.text.startsWith('-') && !a.dynamic) {
            if (values.includes(a.text))
                i++;
            continue;
        }
        out.push(a);
    }
    return out;
}
function hasFlag(args, ...flags) {
    return args.some((a) => flags.some((f) => a.text === f || a.text.startsWith(`${f}=`)));
}
export function checkGh(cmd, a, ctx) {
    if (cmd.name !== 'gh')
        return;
    const args = cmd.argv.slice(1);
    const at = where(cmd);
    const pos = positionals(args, ['-R', '--repo', '-b', '--body', '-t', '--title', '--subject', '-F', '--body-file', '-q', '--jq', '-X', '--method', '-f', '-H', '--header', '--input', '--hostname']);
    const [g, s] = [pos[0]?.text, pos[1]?.text];
    const deny = (msg) => add(ctx, 'G-R1-github-write', 'deny', msg + at + '.');
    scope(args, g, s, pos, ctx, at);
    switch (g) {
        case 'pr':
            if (s === 'merge')
                prMerge(cmd, a, ctx);
            else if (s === 'review' && hasFlag(args, '--approve', '-a'))
                deny('gh pr review --approve approves a PR; reviews that count are Manuel\'s');
            return;
        case 'api':
            api(cmd, args.slice(args.findIndex((w) => w.text === 'api') + 1), ctx, at);
            return;
        case 'repo':
            if (s !== undefined && ['sync', 'edit', 'delete', 'rename', 'archive', 'unarchive', 'deploy-key', 'set-default'].includes(s)) {
                deny(`gh repo ${s} changes the repository or its branches`);
            }
            return;
        case 'secret':
        case 'variable':
            if (s !== 'list' && s !== 'get')
                deny(`gh ${g} ${s ?? ''} changes repository ${g}s`);
            return;
        case 'release':
            if (s !== undefined && ['create', 'delete', 'edit', 'upload', 'delete-asset'].includes(s))
                deny(`gh release ${s} publishes or changes a release`);
            return;
        case 'ruleset':
            if (s !== undefined && !['list', 'ls', 'view', 'check'].includes(s))
                deny(`gh ruleset ${s} changes branch rules`);
            return;
        case 'ssh-key':
        case 'gpg-key':
            if (s === 'add' || s === 'delete')
                deny(`gh ${g} ${s} changes account keys`);
            return;
        case 'auth':
            if (s === 'status' && !hasFlag(args, '-t', '--show-token'))
                return;
            add(ctx, 'G-R1-credentials', 'deny', `gh auth ${s ?? ''} reads or changes the GitHub login; agents never touch tokens${at}.`);
            return;
    }
}
/** owner/name, lower-cased, from a --repo value: owner/name, HOST/owner/name or a URL. */
function repoFromValue(value) {
    let v = value.trim().replace(/^[a-z]+:\/\//i, '').replace(/^[^@/]+@/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
    v = v.replace(/^github\.com[:/]/i, '');
    const parts = v.split('/');
    if (parts.length === 3 && parts[0]?.includes('.') === true)
        return null; // another host
    if (parts.length !== 2 || parts.some((p) => p === ''))
        return null;
    return v.toLowerCase();
}
function scope(args, g, s, pos, ctx, at) {
    const own = ctx.config.githubRepo.toLowerCase();
    const ask = (msg) => add(ctx, 'G-R1-gh-scope', 'ask', `${msg}; the gh token reaches every repository Manuel can see, so gh outside ${ctx.config.githubRepo} needs Manuel${at}.`);
    if (g === 'gist') {
        ask('gh gist reads or publishes gists');
        return;
    }
    if (g !== undefined && CROSS_REPO_GH.has(g)) {
        ask(`gh ${g} works across repositories`);
        return;
    }
    if (g === 'repo' && s !== undefined && ['list', 'ls', 'fork', 'create', 'new'].includes(s)) {
        ask(`gh repo ${s} works on repositories other than this one`);
        return;
    }
    if (g === 'label' && s === 'clone') {
        ask('gh label clone copies labels from another repository');
        return;
    }
    if (args.some((w) => w.text === '--owner' || w.text.startsWith('--owner=')))
        ask('gh --owner works on another account\'s repositories');
    if (g !== undefined && !KNOWN_GH.has(g)) {
        ask(`gh ${g} is not a gh command the guard knows; it may be an extension or an alias`);
        return;
    }
    for (let i = 0; i < args.length; i++) {
        const w = args[i];
        if (w === undefined)
            break;
        let value;
        if (w.text === '-R' || w.text === '--repo')
            value = args[i + 1];
        else if (w.text.startsWith('--repo='))
            value = { ...w, text: w.text.slice(7) };
        else if (/^-R./.test(w.text))
            value = { ...w, text: w.text.slice(2) };
        else
            continue;
        if (value === undefined || value.dynamic || value.glob) {
            ask(`gh ${w.raw} names a repository only known at run time`);
            continue;
        }
        const repo = repoFromValue(value.text);
        if (repo !== own)
            ask(`gh ${w.raw} ${value === args[i + 1] ? value.raw : ''} targets ${value.text}`);
    }
    for (const w of args) {
        if (/gist\.github\.com/i.test(w.text))
            ask(`${w.raw} is a gist`);
        for (const repo of githubReposIn(w.text))
            if (repo !== own)
                ask(`${w.raw} names the repository ${repo}`);
    }
    // gh repo <sub> [owner/]name: the positional names the repository.
    const target = pos[2];
    if (g === 'repo' && s !== undefined && target !== undefined && !/github\.com/i.test(target.text)) {
        if (target.dynamic || target.glob || repoFromValue(target.text) !== own)
            ask(`gh repo ${s} ${target.raw} works on a repository other than this one`);
    }
}
function prMerge(cmd, a, ctx) {
    const at = where(cmd);
    const deny = (msg) => add(ctx, 'G-R1-pr-merge', 'deny', msg + at + '.');
    const args = cmd.argv.slice(1);
    const k = args.findIndex((w) => w.text === 'merge');
    const rest = args.slice(k + 1);
    if (hasFlag(rest, '--auto'))
        deny('gh pr merge --auto merges later, after the guard has stopped watching');
    if (hasFlag(rest, '--admin'))
        deny('gh pr merge --admin bypasses branch protection');
    if (hasFlag(rest, '-R', '--repo'))
        deny('gh pr merge -R merges in another repository; merge from this checkout');
    const others = a.cmds.filter((c) => c.argv.length > 0 && c !== cmd).length;
    if (others > 0) {
        deny('gh pr merge must be the only command in the call, so the base the guard checks is the base that gets merged');
        return;
    }
    const target = positionals(rest, ['-b', '--body', '-t', '--subject', '-F', '--body-file', '--match-head-commit', '-A', '--author-email', '-R', '--repo'])[0];
    if (target?.dynamic === true) {
        deny(`the guard cannot tell which PR ${target.raw} is`);
        return;
    }
    if (cmd.cwd === null) {
        deny('the guard cannot tell which repository this runs in');
        return;
    }
    let base;
    let number = target?.text ?? 'for this branch';
    try {
        const out = execFileSync('gh', ['pr', 'view', ...(target === undefined ? [] : [target.text]), '--json', 'number,baseRefName'], {
            cwd: cmd.cwd,
            env: ctx.env.env,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 4000,
        });
        const json = JSON.parse(out);
        if (typeof json.baseRefName !== 'string')
            throw new Error('no baseRefName in the answer');
        base = json.baseRefName;
        if (typeof json.number === 'number')
            number = `#${String(json.number)}`;
    }
    catch (e) {
        const why = e instanceof Error ? e.message.split('\n')[0] ?? 'error' : 'error';
        deny(`the guard could not read the PR's base branch (${why.slice(0, 120)}), so it refuses the merge`);
        return;
    }
    if (!base.startsWith('integration/')) {
        deny(`PR ${number} targets ${base}; agents merge only into integration/** and only Manuel merges into ${isProtectedBranch(ctx, base) ? base : 'other branches'}`);
        return;
    }
    add(ctx, 'G-R1-pr-merge', 'ask', `PR ${number} targets ${base}. Until phase 3 checks the required checks and guard-mutation before a merge, every gh pr merge needs Manuel's OK${at}.`);
}
function ownEndpoint(ep, cmd, ctx) {
    const e = ep.replace(/^\//, '');
    if (/(^|\/)\.\.?(\/|\?|$)|%2e|%2f|%5c|\\/i.test(e))
        return false;
    const own = `repos/${ctx.config.githubRepo}`.toLowerCase();
    const lower = e.toLowerCase();
    if (lower === own || lower.startsWith(`${own}/`) || lower.startsWith(`${own}?`))
        return true;
    // {owner}/{repo} are filled in from the checkout's remote, which the sandbox keeps
    // agents from changing (.git/config is write-denied).
    return /^repos\/\{owner\}\/\{repo\}(\/|\?|$)/.test(e) && cmd.cwd !== null && inProject(cmd.cwd, ctx);
}
function api(cmd, args, ctx, at) {
    let method = null;
    let hostname = null;
    let body = false;
    let endpoint = null;
    const queries = [];
    const values = ['-H', '--header', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview'];
    for (let i = 0; i < args.length; i++) {
        const w = args[i];
        if (w === undefined)
            break;
        const t = w.text;
        const next = args[i + 1];
        if (t === '-X' || t === '--method') {
            method = (next?.text ?? '').toUpperCase();
            i++;
        }
        else if (t.startsWith('--method='))
            method = t.slice(9).toUpperCase();
        else if (t.startsWith('-X'))
            method = t.slice(2).toUpperCase();
        else if (['-f', '--raw-field', '-F', '--field'].includes(t)) {
            body = true;
            if (next !== undefined && next.text.startsWith('query='))
                queries.push(next);
            i++;
        }
        else if (/^--(raw-field|field)=/.test(t)) {
            body = true;
            const v = t.slice(t.indexOf('=') + 1);
            if (v.startsWith('query='))
                queries.push({ ...w, text: v });
        }
        else if (t === '--input' || t.startsWith('--input=')) {
            body = true;
            if (t === '--input')
                i++;
        }
        else if (t === '--hostname' || t.startsWith('--hostname=')) {
            hostname = t === '--hostname' ? (next?.text ?? '') : t.slice(11);
            if (t === '--hostname')
                i++;
        }
        else if (values.includes(t))
            i++;
        else if (t.startsWith('-') && !w.dynamic)
            continue;
        else
            endpoint ??= w;
    }
    if (endpoint === null)
        return;
    const ep = endpoint.text;
    const m = method ?? (body ? 'POST' : 'GET');
    const ownGet = (m === 'GET' || m === 'HEAD') && !endpoint.dynamic && (hostname === null || hostname.toLowerCase() === 'github.com') && ownEndpoint(ep, cmd, ctx);
    if (!ownGet) {
        add(ctx, 'G-R1-gh-scope', 'ask', `gh api ${m} ${endpoint.raw}: agents may only read ${ctx.config.githubRepo} through gh api without asking; the gh token reaches every repository Manuel can see${at}.`);
    }
    if (ep === 'graphql' || ep.endsWith('/graphql')) {
        const mutation = queries.some((q) => q.dynamic || /\bmutation\b/i.test(q.text) || q.text.startsWith('query=@')) ||
            (queries.length === 0 && body) || args.some((w) => w.text === '--input');
        if (mutation)
            add(ctx, 'G-R1-github-write', 'deny', `gh api graphql runs a mutation (or one the guard cannot read); mutations can merge or change protection${at}.`);
        return;
    }
    if (m === 'GET' || m === 'HEAD')
        return;
    if (endpoint.dynamic) {
        add(ctx, 'G-R1-gh-api-write', 'ask', `gh api ${m} to an endpoint only known at run time${at}.`);
        return;
    }
    if (SENSITIVE_API.test(ep) || (REPO_ROOT_API.test(ep) && (m === 'PATCH' || m === 'DELETE' || m === 'PUT'))) {
        add(ctx, 'G-R1-github-write', 'deny', `gh api ${m} ${ep} can merge, move branches or change repository settings; that is Manuel's${at}.`);
    }
    else
        add(ctx, 'G-R1-gh-api-write', 'ask', `gh api ${m} ${ep} writes to GitHub${at}.`);
}
/** HTTP clients other than gh: any call to github.com asks; curl and wget writes to GitHub are checked like gh api. */
export function checkHttp(cmd, ctx) {
    if (cmd.name === null || !HTTP_CLIENTS.has(cmd.name))
        return;
    const args = cmd.argv.slice(1);
    const at0 = where(cmd);
    const hit = args.find((w) => GITHUB_HOST.test(w.text));
    if (hit !== undefined) {
        add(ctx, 'G-R1-github-http', 'ask', `${cmd.name} ${hit.raw} reaches GitHub outside gh; agents use gh for GitHub${at0}.`);
    }
    else {
        // A host only known at run time could be GitHub. Option values (-o "$f") are fine.
        const unseen = args.find((w, i) => w.dynamic && !w.text.startsWith('-') && (i === 0 || !(args[i - 1]?.text ?? '').startsWith('-') || args[i - 1]?.text === '--url'));
        if (unseen !== undefined)
            add(ctx, 'G-R1-github-http', 'ask', `${cmd.name} ${unseen.raw}: the guard cannot see which host this reaches${at0}.`);
    }
    if (cmd.name !== 'curl' && cmd.name !== 'wget')
        return;
    const urls = args.filter((w) => /(^|[/@.])(api\.|uploads\.)?github\.com(\/|:|$)/i.test(w.text) || /^https?:\/\/github\.com/i.test(w.text));
    if (urls.length === 0)
        return;
    let method = 'GET';
    for (let i = 0; i < args.length; i++) {
        const t = args[i]?.text ?? '';
        const next = args[i + 1]?.text ?? '';
        if (cmd.name === 'curl') {
            if (t === '-X' || t === '--request')
                method = next.toUpperCase();
            else if (t.startsWith('-X') && t.length > 2)
                method = t.slice(2).toUpperCase();
            else if (t.startsWith('--request='))
                method = t.slice(10).toUpperCase();
            else if (/^(-d|--data.*|-F|--form.*|--json|-T|--upload-file)$/.test(t) || /^-d./.test(t)) {
                if (method === 'GET')
                    method = t === '-T' || t === '--upload-file' ? 'PUT' : 'POST';
            }
        }
        else if (t.startsWith('--method='))
            method = t.slice(9).toUpperCase();
        else if (t === '--method')
            method = next.toUpperCase();
        else if (/^--(post|body)-(data|file)/.test(t) && method === 'GET')
            method = 'POST';
    }
    if (args.some((w) => w.text === '-G' || w.text === '--get'))
        method = 'GET';
    if (method === 'GET' || method === 'HEAD')
        return;
    const at = where(cmd);
    const sensitive = urls.some((u) => u.dynamic || SENSITIVE_API.test(u.text.replace(/^[a-z]+:\/\/[^/]+/i, '')));
    if (sensitive)
        add(ctx, 'G-R1-github-write', 'deny', `${cmd.name} ${method} to GitHub can merge, move branches or change settings; that is Manuel's${at}.`);
    else
        add(ctx, 'G-R1-gh-api-write', 'ask', `${cmd.name} ${method} writes to GitHub${at}.`);
}
/** owner/name (lower-cased) of every github.com repository URL in a word. */
export function githubReposIn(text) {
    return [...text.matchAll(GITHUB_REPO_URL)].map((m) => `${m[1] ?? ''}/${(m[2] ?? '').replace(/\.git$/i, '')}`.toLowerCase());
}
/** Commands, tool inputs and scripts that mention a gh config folder or hosts.yml. */
export function mentionsTokenPath(text) {
    return TOKEN_PATH_TEXT.test(text);
}
/**
 * The token-path check for Read, Grep, Glob and the edit tools: every path field, and a
 * Glob pattern or Grep glob joined to the path it applies to, as text and as a pattern.
 * Returns the text that names or can match a gh config folder, or null.
 */
export function toolTokenPath(tool, input, home, cwd) {
    const str = (v) => (typeof v === 'string' && v !== '' ? v : null);
    const expand = (p) => (p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p);
    const base = str(input.path);
    // Glob's pattern is a path pattern; Grep's pattern is a content regex and its glob is the path pattern.
    const pathPattern = str(tool === 'Glob' ? input.pattern : tool === 'Grep' ? input.glob : undefined);
    const texts = [str(input.file_path), str(input.notebook_path), base, pathPattern].filter((t) => t !== null);
    if (pathPattern !== null && base !== null && !isAbsolute(expand(pathPattern)))
        texts.push(`${base}/${pathPattern}`);
    const targets = ghConfigDirs(home).flatMap((d) => [d, join(d, 'hosts.yml'), join(d, 'config.yml')]);
    for (const t of texts) {
        if (mentionsTokenPath(t))
            return t;
        if (!/[*?[{]/.test(t))
            continue;
        const p = expand(t);
        const re = globToRegExp(isAbsolute(p) ? p : join(cwd, p));
        if (targets.some((x) => re.test(x) || re.test(`${x}/`)))
            return t;
    }
    return null;
}
/** The same check on what the analyzer resolved: unquoted words, globs and the working folder. */
export function checkTokenPath(cmd, ctx) {
    const ghDirs = ghConfigDirs(ctx.env.home);
    const targets = ghDirs.flatMap((d) => [d, join(d, 'hosts.yml'), join(d, 'config.yml')]);
    const inGhDir = (p) => ghDirs.find((d) => isUnder(p, d));
    const words = [...cmd.argv, ...cmd.redirs.map((r) => r.target), ...cmd.assigns.map((x) => x.value)];
    const ask = (what) => add(ctx, 'G-R1-gh-token-path', 'ask', `${what}; ~/.config/gh and ~/.config/gh-agency hold gh tokens, and agents never read tokens${where(cmd)}.`);
    // Paths are matched against the folder the text names, which may not exist on this
    // machine: the decision must not depend on whether a gh folder is there.
    const base = cmd.textCwd;
    const inside = (cmd.cwd !== null ? inGhDir(cmd.cwd) : undefined) ?? (base !== null ? inGhDir(base) : undefined);
    if (inside !== undefined) {
        ask(`${cmd.name ?? 'this command'} runs inside ${inside}`);
        return;
    }
    // A cd into a gh folder asks by itself, whatever follows it.
    if (cmd.name === 'cd' || cmd.name === 'pushd') {
        for (const a of cmd.argv.slice(1)) {
            const p = a.dynamic ? null : pathOf(a, base);
            if (p !== null && inGhDir(p) !== undefined) {
                ask(`${cmd.name} ${a.raw} enters a gh config folder`);
                return;
            }
        }
    }
    // The folder split over two words, as in tar -C ~/.config gh.
    const configDir = join(ctx.env.home, '.config');
    const namesGhDir = (w) => GH_CONFIG_DIR_NAMES.some((n) => w.text === n || w.text.startsWith(`${n}/`));
    if (words.some((w) => pathOf(w, base) === configDir) && words.some(namesGhDir)) {
        ask(`${cmd.name ?? 'this command'} names ~/.config and a gh config folder`);
        return;
    }
    for (const w of words) {
        if (mentionsTokenPath(w.text)) {
            ask(`${w.raw} names a gh config folder`);
            return;
        }
        if (!w.glob && !w.dynamic)
            continue;
        const p = pathOf(w, base);
        if (p === null) {
            // A relative glob in a folder the guard cannot name could be a gh config folder.
            if (w.glob && !w.dynamic) {
                ask(`${w.raw} is a glob in a folder the guard cannot tell, which could be a gh config folder`);
                return;
            }
            continue;
        }
        const re = globToRegExp(p);
        if (targets.some((t) => re.test(t))) {
            ask(`${w.raw} can match a gh config folder`);
            return;
        }
    }
}
/** Paths that hold GitHub or git credentials. */
export function secretPaths(home) {
    return [
        ...ghConfigDirs(home),
        join(home, '.git-credentials'),
        join(home, '.config', 'git', 'credentials'),
        join(home, '.netrc'),
        join(home, '.npmrc'),
        join(home, '.ssh'),
    ];
}
export function isSecretPath(path, ctx) {
    return secretPaths(ctx.env.home).some((s) => isUnder(path, s));
}
/** Any command that reads a credential file or prints a token variable. */
export function checkSecrets(cmd, ctx) {
    const at = where(cmd);
    const words = [...cmd.argv.slice(1), ...cmd.redirs.map((r) => r.target), ...cmd.assigns.map((x) => x.value)];
    for (const w of words) {
        if (TOKEN_VARS.test(w.raw)) {
            add(ctx, 'G-R1-credentials', 'deny', `${w.raw} reads a GitHub token; agents never touch tokens${at}.`);
            return;
        }
        const candidates = [w.text];
        const eq = w.text.indexOf('=');
        if (eq > 0)
            candidates.push(w.text.slice(eq + 1));
        for (const c of candidates) {
            if (!c.includes('/') && !c.startsWith('.'))
                continue;
            const p = pathOf({ ...w, text: c }, cmd.cwd);
            if (p !== null && isSecretPath(p, ctx)) {
                add(ctx, 'G-R1-credentials', 'deny', `${cmd.name ?? 'this command'} touches ${w.raw}, which holds credentials; agents never read tokens${at}.`);
                return;
            }
        }
    }
    if (cmd.name === 'printenv' && cmd.argv.some((w) => /^(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN)$/.test(w.text))) {
        add(ctx, 'G-R1-credentials', 'deny', `printenv would print a GitHub token${at}.`);
    }
}
/** MCP tools that merge, approve, change protection or write to a protected branch. */
export function checkMcp(tool, input, ctx) {
    const name = tool.split('__').slice(2).join('__').toLowerCase().replace(/[^a-z]/g, '');
    const deny = (msg) => add(ctx, 'G-R1-mcp-github-write', 'deny', `${tool}: ${msg}.`);
    if (name.includes('merge'))
        return deny('merging is Manuel\'s, or gh pr merge into integration/** only');
    if (name.includes('approve') || (name.includes('review') && JSON.stringify(input).toUpperCase().includes('APPROVE'))) {
        return deny('approving reviews is Manuel\'s');
    }
    if (/protection|ruleset|secret|variable|deploykey|collaborator|webhook|transfer|deleterepo|updaterepo/.test(name)) {
        return deny('this changes repository settings, which are Manuel\'s');
    }
    for (const key of ['branch', 'ref', 'base_branch']) {
        const v = input[key];
        if (typeof v === 'string') {
            const b = v.replace(/^refs\/heads\//, '');
            if (isProtectedBranch(ctx, b))
                return deny(`this writes to ${b}; only Manuel updates main`);
        }
    }
}
