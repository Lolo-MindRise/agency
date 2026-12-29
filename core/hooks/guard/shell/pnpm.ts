// What pnpm 12 does with a command line: its commands, its options, and what the guard
// answers for each command. Built from `pnpm --help` and `pnpm help <command>` of the
// pinned version (packageManager in package.json); tests/guard/pnpm.test.ts compares the
// tables with that help and the behaviour below with the real pnpm, so an update that
// changes either fails CI.
//
// How pnpm reads a line (checked against 12.30.1):
//   - `recursive`, `multi` and `m` before a command are -r; `pm` forces pnpm's own command.
//   - A word that is not a command runs the package script of that name, or every script
//     matching /pattern/. With no such script pnpm falls back to exec: it runs any program
//     of that name from node_modules/.bin or PATH.
//   - A same-named script replaces a few of pnpm's own commands (`scriptWins`).
//   - What follows a script name, options included, goes to the script.
import type { PmInv } from './pm.ts';
import { DYN, isShortGroup, shortGroup, type RWord } from './words.ts';

/** Options with a value, in any command. None of them is a flag in another command. */
export const PNPM_VALUES: readonly string[] = [
  // global
  '--env-file', '-C', '--dir', '--store-dir', '--state-dir', '--npmrc-auth-file', '--userconfig', '--workspace-packages',
  '--registry', '--https-proxy', '--http-proxy', '--no-proxy', '--reporter', '--loglevel', '-F', '--filter',
  '--filter-prod', '--test-pattern', '--changed-files-ignore-pattern', '--workspace-concurrency',
  // install and its relatives
  '--cpu', '--os', '--libc', '--lockfile-dir', '--merge-git-branch-lockfiles-branch-pattern', '--network-concurrency',
  '--fetch-timeout', '--fetch-warn-timeout-ms', '--fetch-min-speed-ki-bps', '--user-agent', '--pnpr-server', '--node-linker',
  '--allow-build', '--save-prefix', '--save-catalog-name', '--package', '--tag', '--depth',
  // the rest
  '--location', '--capability', '--audit-level', '--ignore', '--format', '--sort-by', '--find-by', '--which', '--out',
  '--sbom-format', '--sbom-type', '--sbom-spec-version', '--sbom-authors', '--sbom-supplier', '--search-limit', '--editor',
  '--bump', '--summary', '--preid', '--release-notes', '-m', '--message', '--tag-version-prefix', '--pack-destination',
  '--pack-gzip-level', '--entry', '-t', '--target', '--runtime', '-o', '--output-dir', '--output-name', '--init-type', '-d',
  '--edit-dir', '--patches-dir', '--base', '--repo', '--branch', '--interval', '--report-to', '--access', '--otp',
  '--publish-wait-timeout', '--new-version', '--publication-name', '--publish-branch', '--cidr', '--scope',
];

/** Options without a value (or with one that can only be attached), in any command. */
export const PNPM_FLAGS: readonly string[] = [
  // global
  '-v', '--version', '-y', '--yes', '--ignore-workspace', '--color', '--no-progress', '--stream', '--aggregate-output',
  '--use-stderr', '-r', '--recursive', '-w', '--workspace-root', '--fail-if-no-match', '--no-fail-if-no-match',
  '--include-workspace-root', '--no-include-workspace-root', '--sort', '--no-sort', '--reverse', '--parallel', '-h', '--help',
  // install and its relatives
  '-P', '--prod', '--production', '-D', '--dev', '--optional', '--no-optional', '--ignore-scripts', '--no-ignore-scripts',
  '--ignore-pnpmfile', '--offline', '--no-offline', '--prefer-offline', '--no-prefer-offline', '--frozen-lockfile',
  '--no-frozen-lockfile', '--lockfile-only', '--fix-lockfile', '--prefer-frozen-lockfile', '--no-prefer-frozen-lockfile',
  '--ignore-manifest-check', '--auto-dedupe', '--no-auto-dedupe', '--merge-git-branch-lockfiles', '--trust-lockfile',
  '--no-trust-lockfile', '--update-checksums', '--dry-run', '--force', '--no-runtime', '--frozen-store', '--no-frozen-store',
  '--save-prod', '--save-dev', '-O', '--save-optional', '--save-build', '--save-tool', '--save-peer', '--no-save-peer',
  '--save-types', '--no-save-types', '-E', '--save-exact', '--tilde', '--save-catalog', '--config', '--workspace', '-g',
  '--global', '--ignore-workspace-root-check', '-L', '--latest', '--peer', '--patches', '-i', '--interactive', '--long',
  '--include-github-actions', '--no-save', '--changeset', '--no-changeset', '--check', '--hard', '--pending', '--legacy',
  '--ignore-existing', '-l', '--lockfile',
  // the rest
  '--json', '-s', '--sequential', '--if-present', '-c', '--shell-mode', '--all', '--ignore-registry-errors', '--fix',
  '--no-add-release-age-exclusions', '--ignore-unfixable', '--compatible', '--no-table', '--notes', '--exclude-peers',
  '--parseable', '-p', '--only-projects', '--ranges', '--split', '--benchmark', '--allow-same-version', '--no-git-checks',
  '--no-git-tag-version', '--no-commit-hooks', '--sign-git-tag', '--skip-manifest-obfuscation', '--bare',
  '--init-package-manager', '--no-init-package-manager', '-f', '--no-modify-path', '--no-cache', '--full', '--watch', '--once',
  '--report', '--batch', '--provenance', '--embed-readme', '--no-release-notes', '--report-summary', '--read-only',
];

/** Options pnpm accepts although no help page lists them (each tried on 12.30.1). */
export const PNPM_UNLISTED: { values: readonly string[]; flags: readonly string[] } = {
  values: ['--cache-dir', '--modules-dir', '--virtual-store-dir', '--global-dir', '--resume-from'],
  flags: ['--silent', '--bail', '--no-bail', '--no-color', '--progress', '--shamefully-hoist'],
};

const VALUES: readonly string[] = [...PNPM_VALUES, ...PNPM_UNLISTED.values];
const FLAGS: ReadonlySet<string> = new Set([...PNPM_FLAGS, ...PNPM_UNLISTED.flags]);
/** Flags that change which packages a command runs in. */
const SELECTING_FLAGS: ReadonlySet<string> = new Set(['--recursive', '--parallel', '--workspace-root', '--include-workspace-root', '--ignore-workspace']);

/** Which packages a command line reaches. */
export type Selection = Pick<PmInv, 'dir' | 'filters' | 'recursive' | 'workspaceRoot' | 'includeRoot'>;

export interface PnpmInv extends PmInv {
  /** The packages selected by the options before the command word alone, and their count in opts. */
  before: Selection;
  beforeCount: number;
  /** `pnpm pm <command>`: a same-named script does not replace the command. */
  forced: boolean;
  /** The words after the command word. */
  rest: RWord[];
}

export type Verdict =
  /** `install`: it installs what the lockfile says, so it asks while a supply-chain warning is open. */
  | { act: 'pass'; install?: true }
  /** `install`: the message ends with the reminder about docs/dependencies.md. */
  | { act: 'ask'; why: string; install: boolean }
  | { act: 'deny'; rule: 'settings' | 'registry'; why: string };

const PASS: Verdict = { act: 'pass' };
const FROZEN: Verdict = { act: 'pass', install: true };
const installs = (why: string): Verdict => ({ act: 'ask', why, install: true });
const changes = (why: string): Verdict => ({ act: 'ask', why, install: false });
const settings = (why: string): Verdict => ({ act: 'deny', rule: 'settings', why });
const registry: Verdict = { act: 'deny', rule: 'registry', why: 'writes to a package registry or uses its credentials' };

/**
 *   plain   pnpm's own command; its options can be anywhere after it
 *   nested  the same, and the next word is a subcommand
 *   run     options, then a script name; the rest goes to the script
 *   script  a script of that name; everything after it goes to the script
 *   exec    options, then a program; the rest goes to the program
 *   with    a pnpm version, then a whole pnpm command line
 */
export type PnpmKind = 'plain' | 'nested' | 'run' | 'script' | 'exec' | 'with';

export interface PnpmCommand {
  /** The name in `pnpm --help`, then its aliases. */
  names: readonly string[];
  kind: PnpmKind;
  /** A package script of the same name runs instead (unless `pnpm pm`). */
  scriptWins?: true;
  /** Subcommands and their verdicts. An unknown one asks. */
  subs?: Readonly<Record<string, Verdict>>;
  /** The verdict; for `nested`, the one without a subcommand (default pass). */
  verdict?: Verdict | ((inv: PnpmInv) => Verdict);
}

function has(inv: PnpmInv, ...keys: string[]): boolean {
  return inv.opts.some((o) => keys.includes(o.key));
}

/** Options that let an install change the lockfile, or use another one, despite --frozen-lockfile. */
const THAWS: readonly string[] = [
  '--no-frozen-lockfile', '--fix-lockfile', '--lockfile-only', '--force', '--resolution-only', '--update-checksums',
  '--ignore-manifest-check', '--merge-git-branch-lockfiles', '--merge-git-branch-lockfiles-branch-pattern', '--lockfile-dir',
];

/**
 * Options that build another node_modules than the project's settings do: packages can then
 * import what they do not declare, so what passes here fails in CI. Only the plain frozen
 * install is exempt from asking (ADR-0002).
 */
const LAYOUT: readonly string[] = ['--node-linker', '--shamefully-hoist', '--modules-dir', '--virtual-store-dir'];

function install(inv: PnpmInv): Verdict {
  const name = inv.sub?.text ?? 'install';
  const extra = inv.positional.slice(1);
  if (extra.length > 0) return installs(`pnpm ${name} ${extra.map((e) => e.raw).join(' ')} adds packages`);
  const thaw = inv.opts.find((o) => THAWS.includes(o.key));
  if (thaw !== undefined) return installs(`pnpm ${name} ${thaw.word.raw} can change the lockfile or install from another one`);
  const layout = inv.opts.find((o) => LAYOUT.includes(o.key));
  if (layout !== undefined) return installs(`pnpm ${name} ${layout.word.raw} builds node_modules differently from the project's settings`);
  const isCi = PNPM_COMMANDS.get(name)?.names[0] === 'ci';
  const frozen = isCi || inv.opts.some((o) => o.key === '--frozen-lockfile' && o.value === null);
  const melted = inv.opts.some((o) => o.key === '--frozen-lockfile' && o.value !== null);
  return frozen && !melted ? FROZEN : installs(`pnpm ${name} without --frozen-lockfile can change the lockfile`);
}

function audit(inv: PnpmInv): Verdict {
  const o = inv.opts.find((x) => ['--fix', '--ignore', '--ignore-unfixable', '--interactive', '-i'].includes(x.key));
  if (o !== undefined) return settings(`pnpm audit ${o.key} writes overrides, release-age exclusions or ignored advisories to pnpm-workspace.yaml`);
  return inv.positional.some((w) => w.dynamic) ? changes('pnpm audit with words only known at run time, which could be --fix') : PASS;
}

/** `config get` prints values; the registry's credentials are not for agents. */
function configGet(inv: PnpmInv): Verdict {
  return inv.positional.some((w) => /_auth|_password|token/i.test(w.text)) ? registry : PASS;
}

function clean(inv: PnpmInv): Verdict {
  return has(inv, '-l', '--lockfile', '--lockfile-dir') || inv.positional.length > 1
    ? changes(`pnpm ${inv.sub?.text ?? ''} with these options also deletes the lockfile`)
    : PASS;
}

const COMMANDS: readonly PnpmCommand[] = [
  // Running scripts and programs: the analyzer follows them.
  { names: ['run', 'run-script'], kind: 'run' },
  { names: ['test', 't', 'tst'], kind: 'script' },
  { names: ['start'], kind: 'script' },
  { names: ['stop'], kind: 'script' },
  { names: ['restart'], kind: 'plain' },
  { names: ['exec'], kind: 'exec' },
  { names: ['recursive', 'multi', 'm'], kind: 'plain' },

  // Read-only.
  { names: ['outdated'], kind: 'plain' },
  { names: ['audit'], kind: 'plain', verdict: audit },
  { names: ['list', 'ls'], kind: 'plain' },
  { names: ['ll', 'la'], kind: 'plain' },
  { names: ['licenses', 'licences'], kind: 'plain' },
  { names: ['fund'], kind: 'plain' },
  { names: ['why'], kind: 'plain' },
  { names: ['view', 'info', 'show', 'v'], kind: 'plain' },
  { names: ['sbom'], kind: 'plain' },
  { names: ['whoami'], kind: 'plain' },
  { names: ['stars'], kind: 'plain' },
  { names: ['ping'], kind: 'plain' },
  { names: ['doctor'], kind: 'plain' },
  { names: ['search', 's', 'se', 'find'], kind: 'plain' },
  { names: ['peers'], kind: 'plain' },
  { names: ['tasks'], kind: 'nested', scriptWins: true, subs: { status: PASS } },
  { names: ['completion'], kind: 'plain' },
  { names: ['find-hash'], kind: 'plain' },
  { names: ['bin'], kind: 'plain' },
  { names: ['root'], kind: 'plain' },
  { names: ['prefix'], kind: 'plain' },
  { names: ['get'], kind: 'plain', verdict: configGet },
  { names: ['cat-file'], kind: 'plain' },
  { names: ['cat-index'], kind: 'plain' },
  { names: ['ignored-builds'], kind: 'plain' },
  { names: ['docs', 'home'], kind: 'plain' },
  { names: ['repo'], kind: 'plain' },
  { names: ['bugs', 'issues'], kind: 'plain' },
  { names: ['help'], kind: 'plain' },

  // Local files that git or a frozen install can bring back.
  { names: ['install', 'i'], kind: 'plain', verdict: install },
  { names: ['ci', 'clean-install', 'ic', 'install-clean'], kind: 'plain', verdict: install },
  { names: ['fetch'], kind: 'plain', verdict: FROZEN },
  { names: ['prune'], kind: 'plain', verdict: FROZEN },
  { names: ['clean'], kind: 'plain', scriptWins: true, verdict: clean },
  { names: ['purge'], kind: 'plain', scriptWins: true, verdict: clean },
  { names: ['init'], kind: 'plain' },
  { names: ['change'], kind: 'plain' },
  {
    names: ['pack'], kind: 'plain',
    verdict: (inv) => (inv.positional.length > 1 ? installs('pnpm pack with a package spec downloads that package') : PASS),
  },

  // Installs, dependency changes and package.json changes.
  { names: ['add'], kind: 'plain', verdict: installs('pnpm add installs packages') },
  { names: ['update', 'up', 'upgrade'], kind: 'plain', verdict: installs('pnpm update updates packages') },
  { names: ['remove', 'uninstall', 'rm', 'un', 'uni'], kind: 'plain', verdict: installs('pnpm remove removes packages') },
  { names: ['install-test', 'it'], kind: 'plain', verdict: installs('pnpm install-test installs packages') },
  { names: ['link', 'ln'], kind: 'plain', verdict: installs('pnpm link changes dependencies') },
  { names: ['unlink', 'dislink'], kind: 'plain', verdict: installs('pnpm unlink changes dependencies') },
  { names: ['import'], kind: 'plain', verdict: installs('pnpm import writes the lockfile') },
  { names: ['dedupe'], kind: 'plain', verdict: installs('pnpm dedupe changes the lockfile') },
  { names: ['rebuild'], kind: 'plain', scriptWins: true, verdict: installs("pnpm rebuild runs packages' build scripts") },
  { names: ['rb'], kind: 'plain', scriptWins: true, verdict: installs("pnpm rb runs packages' build scripts") },
  { names: ['dlx'], kind: 'exec', verdict: installs('pnpm dlx downloads and runs a package') },
  { names: ['create'], kind: 'plain', verdict: installs('pnpm create downloads and runs a package') },
  { names: ['patch'], kind: 'plain', verdict: installs('pnpm patch changes a dependency') },
  { names: ['patch-commit'], kind: 'plain', verdict: installs('pnpm patch-commit changes a dependency') },
  { names: ['patch-remove'], kind: 'plain', verdict: installs('pnpm patch-remove changes a dependency') },
  { names: ['deploy'], kind: 'plain', scriptWins: true, verdict: installs('pnpm deploy installs a package into another folder') },
  { names: ['setup'], kind: 'plain', scriptWins: true, verdict: installs('pnpm setup installs pnpm and edits shell startup files') },
  { names: ['self-update'], kind: 'plain', verdict: installs('pnpm self-update changes the pnpm version') },
  { names: ['with'], kind: 'with', verdict: installs('pnpm with runs another pnpm version than packageManager') },
  { names: ['pack-app'], kind: 'plain', verdict: installs('pnpm pack-app downloads runtimes and writes executables') },
  { names: ['catalog'], kind: 'nested', subs: { migrate: installs('pnpm catalog migrate rewrites dependency versions') } },
  {
    names: ['runtime', 'rt'], kind: 'nested', verdict: installs('pnpm runtime installs runtimes'),
    subs: { set: installs('pnpm runtime set installs a runtime'), unset: installs('pnpm runtime unset removes a runtime') },
  },
  {
    names: ['env'], kind: 'nested',
    subs: {
      list: PASS, ls: PASS, use: installs('pnpm env use installs a Node version'), add: installs('pnpm env add installs a Node version'),
      remove: installs('pnpm env remove removes a Node version'), rm: installs('pnpm env rm removes a Node version'),
    },
  },
  {
    names: ['shim'], kind: 'nested',
    subs: { ls: PASS, list: PASS, add: installs('pnpm shim add puts a program on PATH'), rm: installs('pnpm shim rm removes a program from PATH') },
  },
  {
    names: ['store'], kind: 'nested',
    subs: { status: PASS, path: PASS, add: installs('pnpm store add downloads packages'), prune: changes('pnpm store prune deletes packages from the shared store') },
  },
  {
    names: ['cache'], kind: 'nested',
    subs: {
      list: PASS, 'list-registries': PASS, path: PASS, view: PASS,
      delete: changes('pnpm cache delete deletes cached metadata'), prune: changes('pnpm cache prune deletes cached metadata'),
    },
  },
  {
    names: ['pkg'], kind: 'nested',
    subs: {
      get: PASS, set: changes('pnpm pkg set edits package.json'), delete: changes('pnpm pkg delete edits package.json'),
      fix: changes('pnpm pkg fix edits package.json'),
    },
  },
  { names: ['set-script', 'ss'], kind: 'plain', verdict: changes('pnpm set-script changes a script in package.json') },
  { names: ['version'], kind: 'plain', verdict: changes('pnpm version changes package versions, and can commit and tag') },
  {
    names: ['lane'], kind: 'plain',
    verdict: (inv) => (inv.positional.length > 1 ? changes('pnpm lane moves packages to another release lane') : PASS),
  },
  { names: ['pipeline'], kind: 'plain', verdict: installs('pnpm pipeline installs and runs a list of scripts the guard does not follow') },
  { names: ['edit'], kind: 'plain', verdict: changes('pnpm edit starts an editor on an installed package') },

  // Supply-chain settings (N1).
  {
    names: ['config', 'c'], kind: 'nested', verdict: configGet,
    subs: { get: PASS, list: PASS, set: settings('pnpm config set writes package-manager settings'), delete: settings('pnpm config delete writes package-manager settings') },
  },
  { names: ['set'], kind: 'plain', verdict: settings('pnpm set writes package-manager settings') },
  {
    names: ['permissions'], kind: 'nested',
    subs: { list: PASS, ls: PASS, approve: settings('pnpm permissions approve lets packages run install scripts or add agent skills') },
  },
  { names: ['approve'], kind: 'plain', verdict: settings('pnpm approve lets packages run install scripts or add agent skills') },
  { names: ['approve-builds'], kind: 'plain', verdict: settings('pnpm approve-builds lets packages run install scripts') },

  // Registry writes and credentials: denied whole, their read-only subcommands included
  // (pnpm view shows a package's tags and owners).
  { names: ['publish'], kind: 'plain', verdict: registry },
  { names: ['stage'], kind: 'plain', verdict: registry },
  { names: ['unpublish'], kind: 'plain', verdict: registry },
  { names: ['deprecate'], kind: 'plain', verdict: registry },
  { names: ['undeprecate'], kind: 'plain', verdict: registry },
  { names: ['dist-tag', 'dist-tags'], kind: 'plain', verdict: registry },
  { names: ['owner', 'owners'], kind: 'plain', verdict: registry },
  { names: ['access'], kind: 'plain', verdict: registry },
  { names: ['team'], kind: 'plain', verdict: registry },
  { names: ['token'], kind: 'plain', verdict: registry },
  { names: ['profile'], kind: 'plain', verdict: registry },
  { names: ['login', 'adduser'], kind: 'plain', verdict: registry },
  { names: ['logout'], kind: 'plain', verdict: registry },
  { names: ['star'], kind: 'plain', verdict: registry },
  { names: ['unstar'], kind: 'plain', verdict: registry },
];

/** Every command and alias of pnpm 12. */
export const PNPM_COMMANDS: ReadonlyMap<string, PnpmCommand> = new Map(COMMANDS.flatMap((c) => c.names.map((n) => [n, c] as const)));

const RECURSIVE: ReadonlySet<string> = new Set(PNPM_COMMANDS.get('recursive')?.names);

export function parsePnpm(args: readonly RWord[]): PnpmInv {
  const inv: PnpmInv = {
    pm: 'pnpm', command: null, positional: [], sub: null, subIndex: args.length, filters: [], dir: null, recursive: false,
    workspaceRoot: false, includeRoot: false, opts: [], before: { dir: null, filters: [], recursive: false, workspaceRoot: false, includeRoot: false },
    beforeCount: 0, forced: false, unknown: null, rest: [], inner: [],
  };
  const isOption = (w: RWord): boolean => w.text.startsWith('-') && w.text.length > 1 && w.text[1] !== DYN && w.text !== '--';
  const record = (key: string, value: RWord | null, word: RWord): void => {
    inv.opts.push({ key, value, word });
    if (value !== null && (key === '--filter' || key === '-F' || key === '--filter-prod')) inv.filters.push(value);
    if (value !== null && (key === '--dir' || key === '-C')) inv.dir = value;
    // --recursive=false turns the flag off; nobody needs that form, so it asks.
    if (value !== null && value.text !== 'true' && SELECTING_FLAGS.has(key)) inv.unknown ??= word;
    if (key === '-r' || key === '--recursive' || key === '--parallel') inv.recursive = true;
    if (key === '-w' || key === '--workspace-root') inv.workspaceRoot = true;
    if (key === '--include-workspace-root') inv.includeRoot = true;
  };
  /**
   * Reads the option at args[i]; returns the index after it and its value. `guessing` is set
   * where an unknown option matters: its value would be read as the next command word.
   */
  const option = (i: number, guessing: boolean): number => {
    const w = args[i];
    if (w === undefined) return i + 1;
    const next = args[i + 1];
    if (w.text.startsWith('--')) {
      const eq = w.text.indexOf('=');
      const key = eq > 0 ? w.text.slice(0, eq) : w.text;
      if (eq > 0) {
        const text = w.text.slice(eq + 1);
        record(key, { ...w, text, dynamic: text.includes(DYN) }, w);
        return i + 1;
      }
      if (VALUES.includes(key)) {
        record(key, next ?? null, w);
        return i + 2;
      }
      if (guessing && !FLAGS.has(key) && !key.startsWith('--config.')) inv.unknown ??= w;
      record(key, null, w);
      return i + 1;
    }
    const g = isShortGroup(w) ? shortGroup(w.text, VALUES) : { flags: [], opt: null, attached: null, takesNext: false };
    for (const f of g.flags) {
      if (guessing && !FLAGS.has(f)) inv.unknown ??= w;
      record(f, null, w);
    }
    if (g.opt === null) {
      if (guessing && g.flags.length < w.text.length - 1) inv.unknown ??= w; // a letter known only at run time
      return i + 1;
    }
    // pnpm reads -C=dir as -C dir.
    const attached = g.attached === null ? null : g.attached.replace(/^=/, '');
    record(g.opt, attached === null ? (next ?? null) : { ...w, text: attached, dynamic: attached.includes(DYN) }, w);
    return g.takesNext ? i + 2 : i + 1;
  };

  // The command word, after pnpm's options and the recursive and pm prefixes.
  let i = 0;
  for (; i < args.length; i++) {
    const w = args[i];
    if (w === undefined || w.text === '--') continue;
    if (isOption(w)) {
      i = option(i, true) - 1;
      continue;
    }
    if (RECURSIVE.has(w.text)) inv.recursive = true;
    else if (w.text === 'pm') inv.forced = true;
    else break;
  }
  inv.before = { dir: inv.dir, filters: [...inv.filters], recursive: inv.recursive, workspaceRoot: inv.workspaceRoot, includeRoot: inv.includeRoot };
  inv.beforeCount = inv.opts.length;
  const sub = args[i];
  if (sub === undefined) return inv;
  inv.sub = sub;
  inv.command = sub.dynamic ? null : sub.text;
  inv.subIndex = i;
  inv.positional.push(sub);
  inv.rest = args.slice(i + 1);

  const kind = sub.dynamic ? undefined : PNPM_COMMANDS.get(sub.text)?.kind;
  if (kind === undefined || kind === 'script') return inv;
  if (kind === 'run' || kind === 'exec' || kind === 'with') {
    let k = i + 1;
    for (let w = args[k]; w !== undefined && w.text !== '--' && isOption(w); w = args[k]) k = option(k, true);
    if (args[k]?.text === '--') k++;
    inv.inner = args.slice(k);
    return inv;
  }
  for (let k = i + 1; k < args.length; ) {
    const w = args[k];
    if (w === undefined) break;
    if (w.text === '--') {
      inv.positional.push(...args.slice(k + 1));
      break;
    }
    if (isOption(w)) k = option(k, kind === 'nested' && inv.positional.length < 2);
    else {
      inv.positional.push(w);
      k++;
    }
  }
  return inv;
}

/** What the guard answers for a pnpm command, apart from its options and what it runs. */
export function judgePnpm(inv: PnpmInv): Verdict {
  const cmd = inv.sub === null || inv.sub.dynamic ? undefined : PNPM_COMMANDS.get(inv.sub.text);
  if (cmd === undefined) return PASS;
  // Only a lone --help prints help for certain; further on it may be an argument.
  if (inv.rest.length === 1 && (inv.rest[0]?.text === '--help' || inv.rest[0]?.text === '-h')) return PASS;
  const own = typeof cmd.verdict === 'function' ? cmd.verdict(inv) : (cmd.verdict ?? PASS);
  if (cmd.kind !== 'nested') return own;
  const second = inv.positional[1];
  if (second === undefined || second.text === 'help') return own;
  const name = `pnpm ${inv.sub?.text ?? ''} ${second.raw}`;
  if (second.dynamic) return changes(`${name}: the subcommand is only known at run time`);
  const found = cmd.subs !== undefined && Object.hasOwn(cmd.subs, second.text) ? cmd.subs[second.text] : undefined;
  if (found === undefined) return changes(`${name}: the guard does not know this subcommand`);
  return found.act === 'pass' ? own : found;
}

/**
 * The scripts a script name stands for. pnpm reads /pattern/ as a regular expression over
 * the script names; null means the pattern cannot be read.
 */
export function scriptNames(word: string, scripts: Readonly<Record<string, string>>): string[] | null {
  const m = /^\/(.+)\/$/.exec(word);
  if (m === null || m[1] === undefined) return Object.hasOwn(scripts, word) ? [word] : [];
  try {
    const re = new RegExp(m[1]);
    return Object.keys(scripts).filter((s) => re.test(s));
  } catch {
    return null;
  }
}
