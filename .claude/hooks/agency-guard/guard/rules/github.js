// GitHub: gh pr merge, gh api and curl writes, GitHub settings, credentials, MCP tools (R1).
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { GH_API, GH_AUTH_STATUS, GH_CONFIG, GH_PR_MERGE, GH_PR_REVIEW, isHelp, isOn, lastValue, parseGh } from "../shell/ghargs.js";
import { DYN, part, pathOf, readArgs } from "../shell/words.js";
import { isUnder } from "../state.js";
import { APP_KEY_DIR, ghConfigDirs } from "../ghpaths.js";
import { add, inProject, isProtectedBranch, where } from "./context.js";
/** pulls/N/merge[^/?]* also covers merge-async, GitHub's second merge endpoint. */
const SENSITIVE_API = /(^|\/)(merges|pulls\/[^/]+\/merge[^/?]*|git\/refs|git\/tags|refs|protection|rulesets?|secrets|variables|environments|hooks|keys|collaborators|invitations|teams|transfer|releases|deployments|actions\/permissions|branches\/[^/]+\/rename|pages|autolinks|interactions|git-receive-pack)(\/|$|\?)/;
/** The endpoints that create or submit a PR review. */
const REVIEWS_API = /(^|\/)pulls\/[^/]+\/reviews(\/|$|\?)/;
const APPROVE_QUERY = /[?&]event=approve/i;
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
export function checkGh(cmd, a, ctx) {
    if (cmd.name !== 'gh')
        return;
    const inv = parseGh(cmd.argv.slice(1));
    const args = inv.args;
    const at = where(cmd);
    const g = inv.group ?? undefined;
    const s = inv.sub ?? undefined;
    const pos = positionals(args, ['-R', '--repo', '-b', '--body', '-t', '--title', '--subject', '-F', '--body-file', '-q', '--jq', '-X', '--method', '-f', '-H', '--header', '--input', '--hostname', '--json']);
    const deny = (msg) => add(ctx, 'G-R1-github-write', 'deny', msg + at + '.');
    if (inv.runtime !== null)
        add(ctx, 'G-R2-opaque', 'ask', `gh ${inv.runtime.raw} is a command only known at run time${at}.`);
    scope(args, g, s, pos, ctx, at);
    // gh COMMAND --help prints help and does nothing else.
    if (args.length > 0 && args.every((w) => w.text === '--help'))
        return;
    switch (g) {
        case 'pr':
            if (s === 'merge')
                prMerge(cmd, args, a, ctx);
            else if (s === 'review')
                prReview(args, ctx, at);
            return;
        case 'api':
            api(cmd, args, ctx, at);
            return;
        case 'config':
            if (s === 'get' || s === 'set')
                ghConfig(s, args, ctx, at);
            return;
        case 'repo':
            if (s === 'autolink' && pos[0] !== undefined && !['list', 'ls', 'view'].includes(pos[0].text))
                deny(`gh repo autolink ${pos[0].raw} changes the repository's settings`);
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
            if (s !== undefined && !['view', 'list', 'ls', 'download', 'verify', 'verify-asset'].includes(s))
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
            if (s === 'status') {
                const { opts, positional, unknown } = readArgs(args, GH_AUTH_STATUS, 'pflag');
                if (!isOn(opts, '-t', '--show-token')) {
                    const odd = unknown ?? positional[0];
                    if (odd !== undefined)
                        add(ctx, 'G-R1-credentials', 'ask', `gh auth status ${odd.raw}: the guard cannot tell whether this shows the token${at}.`);
                    return;
                }
            }
            add(ctx, 'G-R1-credentials', 'deny', `gh auth ${s ?? ''} reads or changes the GitHub login; agents never touch tokens${at}.`);
            return;
    }
}
function prReview(args, ctx, at) {
    if (isHelp(args, GH_PR_REVIEW))
        return;
    const { opts, positional, unknown } = readArgs(args, GH_PR_REVIEW, 'pflag');
    if (isOn(opts, '-a') || isOn(opts, '--approve')) {
        add(ctx, 'G-R1-github-write', 'deny', `gh pr review --approve approves a PR; reviews that count are Manuel's${at}.`);
        return;
    }
    const odd = unknown ?? positional.find((w) => w.text.startsWith(DYN));
    if (odd !== undefined)
        add(ctx, 'G-R1-github-write', 'ask', `gh pr review ${odd.raw}: the guard cannot tell whether this approves the PR${at}.`);
}
/** gh config get can print the login's token. */
function ghConfig(s, args, ctx, at) {
    const { positional, unknown } = readArgs(args, GH_CONFIG, 'pflag');
    const key = positional[0];
    if (key !== undefined && /oauth|token/i.test(key.text)) {
        add(ctx, 'G-R1-credentials', 'deny', `gh config ${s} ${key.raw} reads or changes a GitHub token; agents never touch tokens${at}.`);
        return;
    }
    const odd = unknown ?? (key?.dynamic === true ? key : null);
    if (odd !== null)
        add(ctx, 'G-R1-credentials', 'ask', `gh config ${s} ${odd.raw}: the guard cannot tell whether this is the token${at}.`);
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
    const ask = (msg) => add(ctx, 'G-R1-gh-scope', 'ask', `${msg}; agents work only in ${ctx.config.githubRepo}, so gh outside it needs Manuel${at}.`);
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
        const group = /^-[A-Za-z]+?R=?(.*)$/s.exec(w.text);
        if (w.text === '-R' || w.text === '--repo')
            value = args[i + 1];
        else if (w.text.startsWith('--repo='))
            value = part(w, w.text.slice(7));
        else if (/^-R./.test(w.text))
            value = part(w, w.text.replace(/^-R=?/, ''));
        else if (group !== null) {
            // -wR owner/name. The R may belong to another option's value, so only what reads as a repository counts.
            value = group[1] === '' ? args[i + 1] : part(w, group[1] ?? '');
            if (value === undefined || (!value.dynamic && repoFromValue(value.text) === null))
                continue;
        }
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
    const target = pos[0];
    if (g === 'repo' && s !== undefined && !['autolink', 'deploy-key', 'gitignore', 'license'].includes(s) && target !== undefined && !/github\.com/i.test(target.text)) {
        if (target.dynamic || target.glob || repoFromValue(target.text) !== own)
            ask(`gh repo ${s} ${target.raw} works on a repository other than this one`);
    }
}
function prMerge(cmd, args, a, ctx) {
    const at = where(cmd);
    const deny = (msg) => add(ctx, 'G-R1-pr-merge', 'deny', msg + at + '.');
    if (isHelp(args, GH_PR_MERGE))
        return;
    const { opts, positional, unknown } = readArgs(args, GH_PR_MERGE, 'pflag');
    if (unknown !== null)
        deny(`the guard does not know the gh pr merge option ${unknown.raw}, so it cannot tell what gets merged`);
    if (isOn(opts, '--auto'))
        deny('gh pr merge --auto merges later, after the guard has stopped watching');
    if (isOn(opts, '--admin'))
        deny('gh pr merge --admin bypasses branch protection');
    if (opts.some((o) => o.key === '-R' || o.key === '--repo'))
        deny('gh pr merge -R merges in another repository; merge from this checkout');
    const others = a.cmds.filter((c) => c.argv.length > 0 && c !== cmd).length;
    if (others > 0) {
        deny('gh pr merge must be the only command in the call, so the base the guard checks is the base that gets merged');
        return;
    }
    const target = positional[0];
    const unclear = positional.find((w) => w.dynamic);
    if (unclear !== undefined) {
        deny(`the guard cannot tell which PR ${unclear.raw} is`);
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
/** The path of an API endpoint, without a host and with %2F and the like decoded. */
function endpointPath(ep) {
    const path = ep.replace(/^[a-z]+:\/\/[^/]+/i, '');
    try {
        return decodeURIComponent(path);
    }
    catch {
        return path;
    }
}
const FIELD_OPTIONS = ['-f', '--raw-field', '-F', '--field'];
function api(cmd, args, ctx, at) {
    if (isHelp(args, GH_API))
        return;
    const { opts, positional, unknown } = readArgs(args, GH_API, 'pflag');
    // A run-time word that is not an option's value could be an option itself.
    const loose = args.find((w) => /^-{0,2}\u0000/.test(w.text) && !opts.some((o) => o.value === w));
    const endpoint = positional.find((w) => w !== loose) ?? positional[0];
    if (endpoint === undefined)
        return;
    const ep = endpoint.text;
    const given = lastValue(opts, '-X', '--method');
    const body = opts.some((o) => ['-f', '--raw-field', '-F', '--field', '--input'].includes(o.key));
    const m = given === null ? (body ? 'POST' : 'GET') : given.dynamic ? 'with a method only known at run time' : given.text.toUpperCase();
    const override = opts.some((o) => ['-H', '--header'].includes(o.key) && (o.value === null || /^(\u0000|[^:]*method)/i.test(o.value.text)));
    // Only a call that is certainly a GET counts as a read.
    const reads = (m === 'GET' || m === 'HEAD') && unknown === null && loose === undefined && !override && positional.length === 1;
    const how = reads || (m !== 'GET' && m !== 'HEAD') ? m : `${m} with ${(unknown ?? loose)?.raw ?? (override ? 'a method header' : 'extra words')}, which the guard cannot tell is a read,`;
    const hostname = lastValue(opts, '--hostname')?.text ?? null;
    const ownGet = reads && !endpoint.dynamic && (hostname === null || hostname.toLowerCase() === 'github.com') && ownEndpoint(ep, cmd, ctx);
    if (!ownGet) {
        add(ctx, 'G-R1-gh-scope', 'ask', `gh api ${how} ${endpoint.raw}: agents may only read ${ctx.config.githubRepo} through gh api without asking${at}.`);
    }
    if (ep === 'graphql' || ep.endsWith('/graphql')) {
        const queries = opts.flatMap((o) => (['-f', '--raw-field', '-F', '--field'].includes(o.key) && o.value?.text.startsWith('query=') === true ? [o.value] : []));
        const mutation = queries.some((q) => q.dynamic || /\bmutation\b/i.test(q.text) || q.text.startsWith('query=@')) ||
            (queries.length === 0 && body) || opts.some((o) => o.key === '--input') || unknown !== null || loose !== undefined;
        if (mutation)
            add(ctx, 'G-R1-github-write', 'deny', `gh api graphql runs a mutation (or one the guard cannot read); mutations can merge or change protection${at}.`);
        return;
    }
    if (reads)
        return;
    const paths = positional.map((w) => endpointPath(w.text));
    if (paths.some((p) => SENSITIVE_API.test(p) || (REPO_ROOT_API.test(p) && m !== 'POST' && m !== 'GET' && m !== 'HEAD'))) {
        add(ctx, 'G-R1-github-write', 'deny', `gh api ${how} ${ep} can merge, move branches or change repository settings; that is Manuel's${at}.`);
    }
    else if (paths.some((p) => REVIEWS_API.test(p)) && (paths.some((p) => APPROVE_QUERY.test(p)) || opts.some((o) => FIELD_OPTIONS.includes(o.key) && /^event=approve/i.test(o.value?.text ?? '')))) {
        add(ctx, 'G-R1-github-write', 'deny', `gh api ${how} ${ep} approves a PR; reviews that count are Manuel's${at}.`);
    }
    else if (endpoint.dynamic)
        add(ctx, 'G-R1-gh-api-write', 'ask', `gh api ${how} to an endpoint only known at run time${at}.`);
    else
        add(ctx, 'G-R1-gh-api-write', 'ask', `gh api ${how} ${ep} writes to GitHub${at}.`);
}
/** HTTP clients other than gh: any call to github.com asks; curl and wget writes to GitHub are checked like gh api. */
export function checkHttp(cmd, ctx) {
    if (cmd.name === null || !HTTP_CLIENTS.has(cmd.name))
        return;
    const args = cmd.argv.slice(1);
    const at0 = where(cmd);
    const hit = args.find((w) => GITHUB_HOST.test(w.text));
    if (hit !== undefined) {
        add(ctx, 'G-R1-github-http', 'ask', `${cmd.name} ${hit.raw} reaches GitHub outside gh${at0}.`);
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
    const approves = urls.some((u) => REVIEWS_API.test(u.text)) && args.some((w) => /\bapprove\b/i.test(w.text));
    if (sensitive)
        add(ctx, 'G-R1-github-write', 'deny', `${cmd.name} ${method} to GitHub can merge, move branches or change settings; that is Manuel's${at}.`);
    else if (approves)
        add(ctx, 'G-R1-github-write', 'deny', `${cmd.name} ${method} to GitHub approves a PR; reviews that count are Manuel's${at}.`);
    else
        add(ctx, 'G-R1-gh-api-write', 'ask', `${cmd.name} ${method} writes to GitHub${at}.`);
}
/** owner/name (lower-cased) of every github.com repository URL in a word. */
export function githubReposIn(text) {
    return [...text.matchAll(GITHUB_REPO_URL)].map((m) => `${m[1] ?? ''}/${(m[2] ?? '').replace(/\.git$/i, '')}`.toLowerCase());
}
/** Paths that hold GitHub or git credentials. */
export function secretPaths(home) {
    return [
        ...ghConfigDirs(home),
        APP_KEY_DIR,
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
