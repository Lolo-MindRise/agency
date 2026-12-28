// How npm 11 reads its command line. npm accepts any unique start of a command or option,
// one dash or two before a long option, and a true or false after a flag, so its words
// cannot be compared as written. tests/guard/options.test.ts compares these tables with the
// installed npm.
import { DYN, part, type ReadOpt, type RWord } from './words.ts';

/** npm's commands. */
export const NPM_COMMANDS: readonly string[] = (
  'access adduser approve-scripts audit bugs cache ci completion config dedupe deny-scripts deprecate diff dist-tag docs ' +
  'doctor edit exec explain explore find-dupes fund get help help-search init install install-ci-test install-scripts ' +
  'install-test link ll login logout ls org outdated owner pack ping pkg prefix profile prune publish query rebuild repo ' +
  'restart root run sbom search set shrinkwrap stage star stars start stop team test token trust undeprecate uninstall ' +
  'unpublish unstar update version view whoami'
).split(' ');

/** Other names npm gives them, its typos included. */
export const NPM_ALIASES: Readonly<Record<string, string>> = {
  author: 'owner', home: 'docs', issues: 'bugs', info: 'view', show: 'view', find: 'search', add: 'install',
  unlink: 'uninstall', remove: 'uninstall', rm: 'uninstall', r: 'uninstall', un: 'uninstall', rb: 'rebuild', list: 'ls',
  ln: 'link', create: 'init', i: 'install', it: 'install-test', cit: 'install-ci-test', u: 'update', up: 'update',
  c: 'config', s: 'search', se: 'search', tst: 'test', t: 'test', ddp: 'dedupe', v: 'view', 'run-script': 'run',
  'clean-install': 'ci', 'clean-install-test': 'install-ci-test', x: 'exec', why: 'explain', la: 'll', verison: 'version',
  ic: 'ci', innit: 'init', in: 'install', ins: 'install', inst: 'install', insta: 'install', instal: 'install',
  isnt: 'install', isnta: 'install', isntal: 'install', isntall: 'install', 'install-clean': 'ci', 'isntall-clean': 'ci',
  hlep: 'help', 'dist-tags': 'dist-tag', upgrade: 'update', udpate: 'update', rum: 'run', sit: 'install-ci-test',
  urn: 'run', ogr: 'org', 'add-user': 'adduser',
};

/** Options that take a value. */
export const NPM_VALUES: readonly string[] = (
  '_auth access allow-directory allow-file allow-git allow-remote allow-scripts also audit-level auth-type before browser ca ' +
  'cache cache-max cache-min cafile call cert cidr cpu depth diff diff-dst-prefix diff-src-prefix diff-unified editor ' +
  'expect-result-count expires fetch-retries fetch-retry-factor fetch-retry-maxtimeout fetch-retry-mintimeout ' +
  'fetch-timeout git globalconfig heading https-proxy include init-author-email init-author-name init-author-url ' +
  'init-license init-module init-type init-version init.author.email init.author.name init.author.url init.license ' +
  'init.module init.version install-strategy key libc local-address location lockfile-version loglevel logs-dir logs-max ' +
  'name maxsockets message min-release-age min-release-age-exclude node-gyp node-options noproxy omit only orgs os otp ' +
  'package pack-destination packages prefix preid provenance-file proxy registry replace-registry-host save-prefix ' +
  'sbom-format sbom-type scope scopes packages-and-scopes-permission orgs-permission password token-description ' +
  'script-shell searchexclude searchlimit searchopts searchstaleness shell tag tag-version-prefix umask user-agent ' +
  'userconfig viewer which workspace'
).split(' ');

/** Options without a value; npm also reads a true or false after one. */
export const NPM_FLAGS: readonly string[] = (
  'all allow-same-version audit bin-links bypass-2fa color commit-hooks dangerously-allow-all-scripts description dev ' +
  'diff-ignore-all-space diff-name-only diff-no-prefix diff-text dry-run engine-strict expect-results force ' +
  'foreground-scripts format-package-lock fund git-tag-version global global-style if-present ignore-scripts ' +
  'include-staged include-workspace-root include-attestations init-private install-links json legacy-bundling ' +
  'legacy-peer-deps link long offline omit-lockfile-registry-resolved optional package-lock package-lock-only parseable ' +
  'allow-scripts-pending allow-scripts-pin prefer-dedupe prefer-offline prefer-online production progress provenance ' +
  'read-only rebuild-bundle save save-bundle save-dev save-exact save-optional save-peer save-prod packages-all ' +
  'shrinkwrap sign-git-commit sign-git-tag strict-peer-deps strict-allow-scripts strict-ssl timing unicode ' +
  'update-notifier usage version versions workspaces workspaces-update yes'
).split(' ');

/** Short names: the option they stand for, with its value when it is part of the name. */
export const NPM_SHORT: Readonly<Record<string, string>> = {
  'enjoy-by': 'before', d: 'loglevel=info', dd: 'loglevel=verbose', ddd: 'loglevel=silly', quiet: 'loglevel=warn',
  q: 'loglevel=warn', s: 'loglevel=silent', silent: 'loglevel=silent', verbose: 'loglevel=verbose', desc: 'description',
  help: 'usage', local: 'no-global', n: 'no-yes', no: 'no-yes', porcelain: 'parseable', readonly: 'read-only',
  reg: 'registry', iwr: 'include-workspace-root', ws: 'workspaces', a: 'all', c: 'call', f: 'force', g: 'global',
  L: 'location', l: 'long', m: 'message', p: 'parseable', C: 'prefix', S: 'save', B: 'save-bundle', D: 'save-dev',
  E: 'save-exact', O: 'save-optional', P: 'save-prod', '?': 'usage', H: 'usage', h: 'usage', v: 'version',
  w: 'workspace', y: 'yes',
};

const NAMES: ReadonlySet<string> = new Set([...NPM_VALUES, ...NPM_FLAGS]);

/** The only name that starts like this, or null. */
function unique(start: string, names: Iterable<string>): string | null {
  const hits = [...names].filter((n) => n.startsWith(start));
  return start !== '' && hits.length === 1 ? (hits[0] ?? null) : null;
}

/** The command npm runs for a word, or null when npm does not know it. */
export function npmCommand(word: string): string | null {
  const w = word.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
  const own = (n: string | null): string | null =>
    n === null ? null : NPM_COMMANDS.includes(n) ? n : Object.hasOwn(NPM_ALIASES, n) ? (NPM_ALIASES[n] ?? null) : null;
  return own(w) ?? own(unique(w, [...NPM_COMMANDS, ...Object.keys(NPM_ALIASES)]));
}

/** The options a word without its dashes and value stands for, or null when npm knows none. */
function npmOptions(name: string): string[] | null {
  const short = (n: string): string[] => (Object.hasOwn(NPM_SHORT, n) ? [NPM_SHORT[n] ?? ''] : []);
  if (NAMES.has(name)) return [name];
  if (short(name).length > 0) return short(name);
  if (name !== '' && [...name].every((c) => short(c).length > 0)) return [...name].flatMap(short);
  if (name.startsWith('no-')) {
    const positive = name.slice(3);
    const full = NAMES.has(positive) ? positive : unique(positive, NAMES);
    return full === null ? null : [`no-${full}`];
  }
  const full = unique(name, NAMES);
  if (full !== null) return [full];
  const nick = unique(name, Object.keys(NPM_SHORT));
  return nick === null ? null : short(nick);
}

export interface NpmLine {
  opts: ReadOpt[];
  positional: RWord[];
  /** The index of each positional in the argument list. */
  at: number[];
  /** Options npm does not know, or whose reading is a guess, with their index. */
  unknown: { word: RWord; at: number }[];
}

/** Reads npm's options and words; every option key is spelled out, as `--registry` or `--no-audit`. */
export function readNpm(args: readonly RWord[]): NpmLine {
  const out: NpmLine = { opts: [], positional: [], at: [], unknown: [] };
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (w === undefined) break;
    const t = w.text;
    if (t === '--') {
      args.slice(i + 1).forEach((x, k) => {
        out.positional.push(x);
        out.at.push(i + 1 + k);
      });
      break;
    }
    if (!t.startsWith('-') || t === '-') {
      out.positional.push(w);
      out.at.push(i);
      continue;
    }
    const body = t.replace(/^-+/, '');
    const eq = body.indexOf('=');
    const name = eq < 0 ? body : body.slice(0, eq);
    const names = name.includes(DYN) ? null : npmOptions(name);
    if (names === null) out.unknown.push({ word: w, at: i });
    const next = args[i + 1];
    (names ?? [name]).forEach((n, k, list) => {
      const at = n.indexOf('=');
      if (at > 0) {
        out.opts.push({ key: `--${n.slice(0, at)}`, value: { ...w, text: n.slice(at + 1), dynamic: false }, word: w });
        return;
      }
      let value: RWord | null = null;
      if (k === list.length - 1) {
        if (eq >= 0) value = part(w, body.slice(eq + 1));
        else if (NPM_VALUES.includes(n)) {
          // npm leaves a word that starts with a dash to the next option, for most of them.
          if (next?.text.startsWith('-') === true && next.text.length > 1) out.unknown.push({ word: w, at: i });
          else {
            value = next ?? null;
            i++;
          }
        } else if (next !== undefined && (next.text === 'true' || next.text === 'false' || (n === 'color' && next.text === 'always'))) {
          value = next;
          i++;
        }
      }
      out.opts.push({ key: `--${n}`, value, word: w });
    });
  }
  return out;
}

/**
 * Where the command of an npx line starts: npx reads up to the first word that is neither
 * an option nor the value of one, and leaves the rest to that command. Returns the length
 * when there is none.
 */
export function npxCommandAt(args: readonly RWord[]): number {
  for (let i = 0; i < args.length; i++) {
    const t = args[i]?.text ?? '';
    if (t === '--' || !t.startsWith('-')) return i;
    const body = t.replace(/^-+/, '');
    if (body.includes('=')) continue;
    const full = body === 'p' ? 'package' : Object.hasOwn(NPM_SHORT, body) ? (NPM_SHORT[body] ?? '') : body;
    if (full.includes('=') || NPM_FLAGS.includes(full) || full === 'no-install') continue;
    if (['package', 'cache', 'userconfig', 'call', 'shell'].includes(full) || !(args[i + 1]?.text ?? '').startsWith('-')) i++;
  }
  return args.length;
}
