// How gh reads its command line: cobra finds the command words first, then pflag reads
// every other word as an argument of that command, options before the command word included.
import { DYN, readArgs } from "./words.js";
/** Commands without subcommands: their first word is an argument. */
const LEAVES = new Set([
    'api', 'browse', 'status', 'completion', 'help', 'version', 'licenses', 'accessibility', 'copilot',
]);
export function parseGh(args) {
    const inv = { group: null, sub: null, args: [], runtime: null };
    const taken = new Set();
    let i = 0;
    const command = () => {
        for (; i < args.length; i++) {
            const w = args[i];
            if (w === undefined || w.text === '--')
                return null;
            const t = w.text;
            if (/^-{0,2}\u0000/.test(t) || (t.includes(DYN) && !t.startsWith('-'))) {
                inv.runtime = w;
                return null;
            }
            if (t === '')
                continue;
            if (!t.startsWith('-')) {
                taken.add(i);
                i++;
                return t;
            }
            if (t.includes('=') || t === '--help' || t === '--version')
                continue;
            // cobra takes the word after an option it does not know as its value.
            if (t.startsWith('--') || t.length === 2)
                i++;
        }
        return null;
    };
    inv.group = command();
    if (inv.group !== null && !LEAVES.has(inv.group))
        inv.sub = command();
    inv.args = args.filter((_, k) => !taken.has(k));
    return inv;
}
/** True when a flag is on: the last one wins, and --auto=false turns it off. */
export function isOn(opts, ...keys) {
    const last = opts.filter((o) => keys.includes(o.key)).at(-1);
    return last !== undefined && !/^(0|f|false)$/i.test(last.value?.text ?? '');
}
/** The value of the last of these options, or null. */
export function lastValue(opts, ...keys) {
    return opts.filter((o) => keys.includes(o.key)).at(-1)?.value ?? null;
}
export const GH_API = {
    values: ['-H', '--header', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview', '-X', '--method',
        '-f', '--raw-field', '-F', '--field', '--input'],
    flags: ['-i', '--include', '--paginate', '--silent', '--verbose', '--slurp', '--help', '-h'],
};
export const GH_PR_REVIEW = {
    values: ['-b', '--body', '-F', '--body-file', '-R', '--repo'],
    flags: ['-a', '--approve', '-c', '--comment', '-r', '--request-changes', '--help', '-h'],
};
export const GH_PR_MERGE = {
    values: ['-b', '--body', '-F', '--body-file', '-t', '--subject', '-A', '--author-email', '--match-head-commit', '-R', '--repo'],
    flags: ['--admin', '--auto', '--disable-auto', '-d', '--delete-branch', '-m', '--merge', '-r', '--rebase', '-s', '--squash', '--help', '-h'],
};
export const GH_AUTH_STATUS = {
    values: ['-h', '--hostname', '--json', '-q', '--jq', '--template'],
    flags: ['-t', '--show-token', '-a', '--active', '--help'],
};
export const GH_CONFIG = { values: ['-h', '--host'], flags: ['--help'] };
/** True for a call that only prints help: gh reads every option first, and refuses unknown ones. */
export function isHelp(args, spec) {
    if (args.some((w) => w.dynamic))
        return false;
    const r = readArgs(args, spec, 'pflag');
    return r.unknown === null && (isOn(r.opts, '--help') || (spec.flags.includes('-h') && isOn(r.opts, '-h')));
}
