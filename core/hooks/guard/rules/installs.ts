// Installs with pnpm (G-N2-unverified-install, D29): a frozen install passes only when what it
// installs from matches GitHub's main or a state that Manuel approved. Anything else asks, and
// the prompt names what differs. That prompt is what makes an approval possible at all, so an
// answer counts only when the prompt was complete and a person gave it.
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compareStates, fullText, printsOf, readCheckout, shortText, stateOf, type Checkout, type Difference } from '../post/install.ts';
import type { Analysis, Cmd } from '../shell/analyze.ts';
import { targetsOf } from '../shell/effects.ts';
import { nearestPkgDir, parsePm, PM_NAMES, pmOf } from '../shell/pm.ts';
import { judgePnpm, parsePnpm, PNPM_COMMANDS } from '../shell/pnpm.ts';
import { checkoutRoots, where, type RuleCtx } from './context.ts';
import { scriptReplaces } from './packages.ts';

export const INSTALL_RULE = 'G-N2-unverified-install';

/** The permission modes in which a person answers a prompt. One that is not here approves nothing. */
export const PERSON_MODES: ReadonlySet<unknown> = new Set(['default', 'acceptEdits', 'plan']);

/** The pnpm commands that install the project, by their first name. The others ask anyway, and use no lockfile of it. */
const PROJECT_INSTALLS: ReadonlySet<string> = new Set([
  'install', 'ci', 'fetch', 'prune', 'add', 'update', 'remove', 'install-test', 'link', 'unlink', 'import', 'dedupe',
  'patch-commit', 'patch-remove',
]);

/** Commands that change no file, so they may share a call with an install. */
const QUIET: ReadonlySet<string> = new Set([
  'cd', 'pwd', 'ls', 'echo', 'printf', 'true', 'false', ':', 'test', '[', 'cat', 'head', 'tail', 'grep', 'wc', 'date', 'set', 'export', 'exit',
]);

interface Found {
  cmd: Cmd;
  name: string;
  /** It installs what the lockfile says and changes nothing that is compared. */
  frozen: boolean;
  /** The folder it runs in; null when the guard cannot tell. */
  dir: string | null;
}

function installOf(cmd: Cmd): Found | null {
  if (cmd.name === null || pmOf(cmd.name) !== 'pnpm') return null;
  const inv = parsePnpm(cmd.argv.slice(1));
  const command = inv.sub === null || inv.sub.dynamic ? undefined : PNPM_COMMANDS.get(inv.sub.text)?.names[0];
  if (command === undefined || !PROJECT_INSTALLS.has(command) || scriptReplaces(inv, cmd.cwd)) return null;
  const v = judgePnpm(inv);
  const frozen = v.act === 'pass' && v.install === true;
  if (!frozen && (v.act !== 'ask' || !v.install || inv.opts.some((o) => o.key === '-g' || o.key === '--global'))) return null;
  // With these it uses another lockfile, and without the workspace other settings too.
  const known = cmd.cwd !== null && inv.dir?.dynamic !== true && !inv.opts.some((o) => o.key === '--ignore-workspace' || o.key === '--lockfile-dir');
  return { cmd, frozen, name: `pnpm ${inv.sub?.raw ?? ''}`, dir: known ? resolve(cmd.cwd ?? '/', inv.dir?.text ?? '.') : null };
}

/** True for a command that cannot change what an install in the same call uses. */
function quiet(cmd: Cmd): boolean {
  if (targetsOf(cmd).some((t) => t.path !== '/dev/null')) return false;
  if (cmd.name === null) return cmd.argv.length === 0;
  if (QUIET.has(cmd.name)) return true;
  if (!PM_NAMES.has(cmd.name)) return false;
  // What a package script or `exec` runs is in the list of commands itself.
  const inv = parsePm(cmd.name, cmd.argv.slice(1));
  if (inv.pm !== 'pnpm') return inv.command === 'run';
  const known = inv.sub === null ? undefined : PNPM_COMMANDS.get(inv.sub.text);
  return known === undefined || ['run', 'script', 'exec'].includes(known.kind);
}

/** The project that pnpm installs from a folder: its workspace, or else its package. */
function projectOf(dir: string): string | null {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, 'pnpm-workspace.yaml'))) return d;
    if (dirname(d) === d) return nearestPkgDir(dir);
  }
}

/** How a checkout differs from main on GitHub: null when it does not, undefined when main cannot be read. */
function againstMain(c: Checkout, ctx: RuleCtx): Difference | null | undefined {
  let last: Difference | undefined;
  for (const branch of ctx.config.protectedBranches) {
    if (/[*?]/.test(branch)) continue;
    for (const read of ctx.github.commits(branch)) {
      let readable = true;
      const main = stateOf((rel) => {
        const b = readable ? read(rel, c.read(rel)) : null;
        if (b === undefined) readable = false;
        return b ?? null;
      }, c.places);
      if (!readable) continue;
      const d = compareStates(main, c.state);
      if (d === null) return null;
      last = d;
    }
  }
  return last;
}

export function checkInstalls(a: Analysis, ctx: RuleCtx): void {
  const found = a.cmds.map(installOf).filter((f) => f !== null);
  const first = found[0];
  // A call that is denied does not run, so there is nothing to compare.
  if (first === undefined || ctx.out.some((f) => f.decision === 'deny')) return;
  const frozen = found.every((f) => f.frozen);
  const what = `${first.name}${where(first.cmd)}`;
  const ask = (message: string): void => {
    ctx.out.push({ rule: INSTALL_RULE,decision: 'ask', message, whole: true });
  };
  const unknown = (why: string): void => {
    // The others ask anyway, for what they do.
    if (found.some((f) => f.frozen)) ask(`${what}: ${why}, so the guard cannot tell what it would install. Your answer does not count as an approval.`);
  };

  const dirs = new Set(found.map((f) => f.dir));
  const dir = first.dir;
  if (dirs.size > 1) return unknown('this call installs in more than one folder');
  if (dir === null) return unknown('the folder, or the lockfile it uses, is only known when it runs');
  const root = projectOf(dir);
  const top = root === null ? null : ctx.git.toplevel(root);
  if (root === null || top === null || !checkoutRoots(ctx).includes(top)) return unknown('the folder is not in a checkout of this project');

  const c = readCheckout(top, root, nearestPkgDir(dir) ?? root);
  const others = a.cmds.filter((cmd) => installOf(cmd) === null && !quiet(cmd));
  const alone = others.length === 0;
  const run = { top, root, also: nearestPkgDir(dir) ?? root, print: c.state.print, prints: printsOf(c.state), frozen };
  const approved = c.state.blocked === null && ctx.installs.approved(c.state.print);
  const d = approved ? null : againstMain(c, ctx);
  if (d === null) {
    if (!alone && frozen) return unknown(`${[...new Set(others.map((o) => o.name ?? 'a command'))].join(', ')} in the same call can change it first; run the install as a call of its own`);
    if (frozen) ctx.install = { ...run, approves: false };
    return;
  }

  const lead = frozen ? `${what} installs something that is not on GitHub's main and that Manuel has not approved` : `before ${what} does anything, the project already differs from GitHub's main, and Manuel has not approved that`;
  if (d === undefined) {
    const why = ctx.github.trusted ? 'GitHub could not be reached' : "guard.json changed and Manuel has not acknowledged it, so the guard does not trust the repository it names";
    ask(`${frozen ? `${what}: Manuel has not approved what it installs` : `${what}: Manuel has not approved what the project already has`}, and ${why}, so the guard cannot compare it with main or say what differs. Your answer does not count as an approval.`);
    if (frozen) ctx.install = { ...run, approves: false };
    return;
  }
  const { text, complete } = shortText(d);
  const id = ctx.installs.keepList(fullText(d));
  const reasons = [
    ...(ctx.person ? [] : ['in this permission mode the guard cannot know that a person answers']),
    ...(alone ? [] : ['other commands in the same call can change it first']),
    ...(d.unclear.length === 0 ? [] : ['the guard cannot say all that differs']),
    ...(complete ? [] : ['this prompt does not show everything that needs a look']),
  ];
  const approves = reasons.length === 0;
  const then = approves
    ? `If you allow it and it runs, exactly this content counts as approved, in every checkout of the project${frozen ? '' : '; what the command itself changes does not'}.`
    : `Your answer does not count as an approval, and the next install asks again: ${reasons.join('; ')}.`;
  ask(`${lead}. What differs from main:\n${text}The whole list (this only prints it): \`${ctx.cli} install ${id}\`\n${then}`);
  ctx.install = { ...run, approves };
}
