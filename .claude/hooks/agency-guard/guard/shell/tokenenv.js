// Ways to run a command without GH_CONFIG_DIR, the variable that gives gh the agents' token
// (ghpaths.ts). Without it, or with an empty value, gh uses Manuel's own login. Assignments
// (`GH_CONFIG_DIR= gh`, `export GH_CONFIG_DIR=`) are in checkEnv (rules/packages.ts).
import { DYN } from "./words.js";
const NAME = 'GH_CONFIG_DIR';
/** Builtins that give a new value to the variables named in their arguments, or change what they are. */
const SETTERS = new Set([
    'export', 'declare', 'typeset', 'local', 'readonly', 'read', 'mapfile', 'readarray', 'getopts', 'set', 'setenv',
]);
/** The variable itself, or its element 0, which is the same. */
function names(text) {
    return text === NAME || text.startsWith(`${NAME}[`);
}
/** How a wrapper starts its command without the variable, or null. `seen` has the options it read. */
export function wrapperDrops(name, seen) {
    // sudoers decides what -E keeps, so it does not count.
    if (name === 'sudo' || name === 'doas')
        return `${name} resets the environment`;
    for (const { opt, value } of seen) {
        if (name === 'env' && ['-', '-i', '--ignore-environment'].includes(opt))
            return `env ${opt} empties the environment`;
        if (name === 'exec' && opt === '-c')
            return 'exec -c empties the environment';
        const unsets = name === 'env' ? ['-u', '--unset'] : name === 'strace' ? ['-E', '--env'] : [];
        if (!unsets.includes(opt) || value === null)
            continue;
        const variable = value.text.split('=')[0] ?? '';
        if (variable === NAME)
            return `${name} ${opt} changes or removes ${NAME}`;
        if (variable.includes(DYN))
            return `${name} ${opt} changes or removes a variable that is only known at run time, which can be ${NAME}`;
    }
    return null;
}
/** How a shell builtin takes the variable away or gives it another value, or null. */
export function builtinDrops(name, args) {
    const flags = args.filter((a) => /^[-+]\w/.test(a.text)).map((a) => a.text);
    const says = `${name} changes or removes ${NAME}`;
    if (name === 'unset' || name === 'unsetenv') {
        if (flags.some((f) => /^-\w*f/.test(f)))
            return null; // functions
        if (args.some((a) => names(a.text)))
            return says;
        // -m is zsh's: the names are patterns.
        if (args.some((a) => a.dynamic) || flags.some((f) => /^-\w*m/.test(f)))
            return `${name} removes variables that are only known at run time, which can include ${NAME}`;
        return null;
    }
    if (name === 'printf') {
        // -v NAME or -vNAME, always first.
        const [first = '', second = ''] = args.map((a) => a.text);
        if (!first.startsWith('-v'))
            return null;
        return names(first === '-v' ? second : first.slice(2)) ? says : null;
    }
    if (name === 'let')
        return args.some((a) => a.text.includes(NAME)) ? says : null;
    if (!SETTERS.has(name))
        return null;
    // -aNAME is -a NAME, and declare -n x=NAME makes x another name for it.
    if (args.some((a) => names(a.text.replace(/^-\w*?(?=GH_)/, '')) || a.text.endsWith(`=${NAME}`)))
        return says;
    if (name === 'export' && flags.some((f) => /^-\w*n/.test(f)) && args.some((a) => a.dynamic))
        return `export -n hides a variable that is only known at run time, which can be ${NAME}`;
    return null;
}
/** Whether a loop variable or an arithmetic command, as written, names the variable. */
export function statementDrops(sets) {
    return sets.includes(NAME);
}
