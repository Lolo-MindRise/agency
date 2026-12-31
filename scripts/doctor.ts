// The machine doctor, second part: doctor.sh starts it with the Node of .nvmrc.
//
//   sh scripts/doctor.sh [--names]
//
// It imports only Node's own modules and files of this repository, so it works before `pnpm install`.
//   doctor/checks.txt     the areas and checks, in order
//   doctor/collect.ts     finds the facts, through look.ts (the disk) and programs.ts (programs)
//   doctor/judge.ts       says what they mean, with the fixes of commands.ts
//   doctor/print.ts       prints them
// Plan 0004, section 8.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { collect, type Place } from './doctor/collect.ts';
import { examine } from './doctor/judge.ts';
import { disk, type Look } from './doctor/look.ts';
import { exitCode, parseChecks, render } from './doctor/print.ts';
import { starter, type Start } from './doctor/programs.ts';

export interface Run {
  args: readonly string[];
  place: Place;
  look: Look;
  start: Start;
  /** Whether the output goes to a screen, and not to a file or another program. */
  screen: boolean;
  print: (text: string) => void;
  complain: (text: string) => void;
}

/** A path as one word for the shell, with ~ for the home folder. */
export function shellWord(path: string, home: string): string {
  const quote = (s: string): string => (/^[A-Za-z0-9._/-]*$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);
  return path.startsWith(`${home}/`) ? `~/${quote(path.slice(home.length + 1))}` : quote(path);
}

export function doctor(run: Run): number {
  const { place, look } = run;
  const refuse = (why: string): number => {
    run.complain(`doctor: ${why}\n`);
    return 2;
  };
  // doctor.sh has looked too. This is for whoever starts this file by itself.
  if (['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID'].some((n) => place.env[n] !== undefined)) {
    return refuse('not inside Claude Code. Open a terminal of your own and run it there: sh scripts/doctor.sh');
  }
  if (run.args.length > 1 || (run.args.length === 1 && run.args[0] !== '--names')) return refuse('usage: sh scripts/doctor.sh [--names]');
  if (/\p{C}/u.test(place.repo + place.home)) return refuse('the name of a folder above the repository has a control character. Rename it first');
  const names = run.args.includes('--names');
  if (names && !run.screen) return refuse('--names shows private names, so it works only on the screen, not into a file or another program');

  const list = look.text(join(place.repo, 'scripts/doctor/checks.txt'));
  if (!list.got || list.value === null) return refuse('scripts/doctor/checks.txt cannot be read');
  const { facts, node, pnpm } = collect(place, look, run.start);
  const distro = place.env.WSL_DISTRO_NAME ?? '';
  const me = {
    uid: place.uid, gid: place.gid, repo: shellWord(place.repo, place.home), node, pnpm, now: Date.now(), names,
    distro: /^[A-Za-z0-9._-]+$/.test(distro) ? distro : '',
  };
  const lines = examine(facts, me, parseChecks(list.value));
  run.print(render(lines, me));
  return exitCode(lines);
}

function main(): number {
  const complain = (text: string): void => void process.stderr.write(text);
  // Only doctor.sh starts Node so that it can neither write a file nor open a connection.
  if (process.permission === undefined || process.permission.has('fs.write')) {
    complain('doctor: start it with sh scripts/doctor.sh\n');
    return 2;
  }
  try {
    const uid = process.getuid?.() ?? -1;
    // The repository's path has no links in it, so the home folder's may not have any either.
    const home = disk.real(homedir());
    if (!home.got || home.value === null) throw new Error('no home folder');
    const place: Place = {
      root: '', home: home.value, repo: join(import.meta.dirname, '..'), uid, gid: process.getgid?.() ?? -1, env: process.env, platform: process.platform,
      node: { path: process.execPath, version: process.version.slice(1) },
    };
    return doctor({ args: process.argv.slice(2), place, look: disk, start: starter(place), screen: process.stdout.isTTY === true, print: (text) => void process.stdout.write(text), complain });
  } catch {
    // The error could quote what it was reading.
    complain('doctor: it stopped because of a fault of its own, so nothing is known. Tell the agent\n');
    return 1;
  }
}

if (import.meta.main) process.exitCode = main();
