// Compares the guard's pnpm tables (core/hooks/guard/shell/pnpm.ts) with the pinned pnpm:
// the commands, aliases, subcommands and options its help lists, and the behaviour the
// guard relies on. A pnpm update that adds or changes any of them fails here, so somebody
// decides what the guard answers before the update merges.
//
// Only help pages and harmless echo scripts run, in a temporary folder with its own HOME.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { PNPM_COMMANDS, PNPM_FLAGS, PNPM_UNLISTED, PNPM_VALUES, type PnpmCommand } from '../../core/hooks/guard/shell/pnpm.ts';
import { writeFiles } from './lib/fixture.ts';
import { REPO_ROOT } from './lib/run-guard.ts';

const root = mkdtempSync(join(tmpdir(), 'guard-pnpm-'));
const project = join(root, 'project');
const home = join(root, 'home');
after(() => rmSync(root, { recursive: true, force: true }));

interface Run {
  ok: boolean;
  out: string;
}

function pnpm(args: readonly string[], cwd: string = home): Promise<Run> {
  return new Promise((resolve) => {
    execFile('pnpm', [...args], { cwd, env: { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8' }, timeout: 30_000 }, (err, stdout, stderr) => {
      resolve({ ok: err === null, out: `${stdout}\n${stderr}` });
    });
  });
}

/** The entries of a help page's `Commands:` block: each name with its aliases, sorted. */
function commandsIn(help: string): string[][] {
  const block = /^Commands:\n((?: .*\n|\n(?= ))*)/m.exec(help)?.[1] ?? '';
  const out: string[][] = [];
  for (const line of block.split('\n')) {
    const m = /^ {2}([a-z][\w-]*)(?: |$)/.exec(line);
    if (m === null || m[1] === undefined) continue;
    const aliases = /\[alias(?:es)?: ([^\]]+)\]\s*$/.exec(line)?.[1]?.split(', ') ?? [];
    out.push([m[1], ...aliases].sort());
  }
  return out;
}

/** The options a help page lists, as key → whether the next word is its value. */
function optionsIn(help: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  let last = false;
  const at = help.search(/^Options:$/m);
  for (const line of at < 0 ? [] : help.slice(at).split('\n')) {
    const m = /^ {2,6}(-\w)?(?:, )?(--[\w-]+)?(.*)$/.exec(line);
    if (m !== null && (m[1] !== undefined || m[2] !== undefined)) {
      last = /^ <[^>]+>/.test(m[3] ?? '');
      for (const k of [m[1], m[2]]) if (k !== undefined) out.set(k, last);
      continue;
    }
    for (const a of /^\s+\[alias(?:es)?: (--[^\]]+)\]/.exec(line)?.[1]?.split(', ') ?? []) out.set(a, last);
  }
  return out;
}

const commands: PnpmCommand[] = [...new Set(PNPM_COMMANDS.values())];
const sorted = (list: Iterable<string>): string[] => [...list].sort();
let top = '';
const pages = new Map<string, string>();

before(async () => {
  mkdirSync(home);
  writeFiles(project, {
    'package.json': JSON.stringify({
      name: 'root', private: true,
      scripts: Object.fromEntries(
        ['hello', 'start', 'stop', 'restart', 'ci', 'list', 'root', 'prefix', 'peers', ...commands.filter((c) => c.scriptWins === true).flatMap((c) => c.names)]
          .map((n) => [n, `echo ROOT-${n}`]),
      ),
    }),
    'pnpm-workspace.yaml': 'packages:\n  - sub\n',
    'sub/package.json': JSON.stringify({ name: 'sub', private: true, scripts: { hello: 'echo SUB-hello' } }),
    'node_modules/.bin/guard-probe-tool': '#!/bin/sh\necho "TOOL-ran in ${PWD##*/} with $*"\n',
  });
  chmodSync(join(project, 'node_modules/.bin/guard-probe-tool'), 0o755);
  top = (await pnpm(['--help'])).out;
  const names = commandsIn(top).map((c) => c[0] ?? '').concat(commands.map((c) => c.names[0] ?? ''));
  const todo = [...new Set(names)].filter((n) => n !== 'help');
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let n = todo.pop(); n !== undefined; n = todo.pop()) pages.set(n, (await pnpm(['help', n])).out);
  }));
});

describe('pnpm tables against pnpm help', () => {
  test('the pnpm that runs is the pinned one', async () => {
    const pin = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { packageManager: string }).packageManager;
    assert.equal(`pnpm@${(await pnpm(['--version'])).out.trim()}`, pin);
  });

  test('the guard knows every command and alias, and no other', () => {
    const listed = commandsIn(top);
    assert.ok(listed.length > 80, `only ${String(listed.length)} commands read from pnpm --help; has its format changed?`);
    const key = (names: readonly string[]): string => sorted(names).join(' ');
    assert.deepEqual(sorted(commands.map((c) => key(c.names))), sorted(listed.map(key)));
  });

  test('the guard knows every subcommand that help lists', () => {
    // These describe their subcommands in prose only; an unknown one asks.
    const prose = ['env', 'runtime', 'shim'];
    for (const c of commands) {
      const name = c.names[0] ?? '';
      const listed = commandsIn(pages.get(name) ?? '').flat().filter((s) => s !== 'help');
      if (c.kind !== 'nested') assert.deepEqual(listed, [], `pnpm ${name} has subcommands, but the guard's table does not`);
      else if (prose.includes(name)) assert.deepEqual(listed, [], `pnpm ${name} now lists its subcommands: take it out of the prose list`);
      else assert.deepEqual(sorted(Object.keys(c.subs ?? {})), sorted(listed), `subcommands of pnpm ${name}`);
    }
  });

  test('the guard knows every option, and whether the next word is its value', () => {
    const values = new Set<string>();
    const flags = new Set<string>();
    for (const page of [top, ...pages.values()]) for (const [k, takes] of optionsIn(page)) (takes ? values : flags).add(k);
    assert.ok(values.size > 60 && flags.size > 60, 'too few options read from the help pages; has their format changed?');
    assert.deepEqual([...values].filter((k) => flags.has(k)), [], 'options with a value in one command and none in another: the parser reads them one way only');
    assert.deepEqual(sorted(PNPM_VALUES), sorted(values), 'options with a value');
    assert.deepEqual(sorted(PNPM_FLAGS), sorted(flags), 'options without a value');
  });
});

describe('pnpm behaviour the guard relies on', { concurrency: 8 }, () => {
  const runs = (args: string[], want: string[], not: string[] = []): void => {
    test(`pnpm ${args.join(' ')} → ${want.join(', ')}`, async () => {
      const { out } = await pnpm(args, project);
      // Echoed output only: pnpm also prints the command line it runs, after a `$`.
      const lines = out.split('\n').filter((l) => !l.includes('$')).join('\n');
      for (const w of want) assert.ok(lines.includes(w), `no ${w} in:\n${out}`);
      for (const w of not) assert.ok(!lines.includes(w), `unexpected ${w} in:\n${out}`);
    });
  };

  // An unknown word runs the script of that name, else any program of that name.
  runs(['hello'], ['ROOT-hello']);
  runs(['guard-probe-tool'], ['TOOL-ran']);
  runs(['pm', 'guard-probe-tool'], ['TOOL-ran']);
  // The fallback is exec: the same folder, and the arguments untouched.
  const bin = join(project, 'node_modules/.bin/guard-probe-tool');
  for (const exec of [[], ['exec']]) {
    runs([...exec, 'guard-probe-tool', '-C', 'sub', '--filter', 'x'], ['TOOL-ran in project with -C sub --filter x']);
    runs(['-C', 'sub', ...exec, bin, 'a'], ['TOOL-ran in sub with a']);
    runs(['--filter', 'sub', ...exec, bin, 'a'], ['TOOL-ran in sub with a']);
  }
  test('pnpm run never falls back to a program', async () => {
    const r = await pnpm(['run', 'guard-probe-tool'], project);
    assert.equal(r.ok, false);
    assert.ok(!r.out.includes('TOOL-ran'));
  });
  runs(['run', '/^hel/'], ['ROOT-hello']);
  runs(['/^hel/'], ['ROOT-hello']);

  // Options after a script name go to the script; before it, to pnpm.
  runs(['hello', '-C', 'sub'], ['ROOT-hello -C sub']);
  runs(['hello', '--filter', 'sub'], ['ROOT-hello --filter sub']);
  runs(['run', 'hello', '-C', 'sub'], ['ROOT-hello -C sub']);
  runs(['start', '--filter', 'sub'], ['ROOT-start --filter sub']);
  runs(['-Csub', 'hello'], ['SUB-hello'], ['ROOT']);
  runs(['-C=sub', 'hello'], ['SUB-hello'], ['ROOT']);
  runs(['run', '--filter', 'sub', 'hello'], ['SUB-hello'], ['ROOT']);

  // Prefixes and options that select packages.
  for (const p of [...(PNPM_COMMANDS.get('recursive')?.names ?? []), '--parallel', '-r']) runs([p, 'hello'], ['SUB-hello'], ['ROOT']);
  runs(['--recursive=false', 'hello'], ['ROOT-hello'], ['SUB']);
  runs(['pm', 'hello'], ['ROOT-hello']);
  runs(['-r', '--include-workspace-root', 'hello'], ['SUB-hello', 'ROOT-hello']);

  // Same-named scripts: only for the commands marked scriptWins. `setup` is left out: if it
  // ever stopped preferring the script, this test would set up pnpm for real.
  runs(['restart'], ['ROOT-stop', 'ROOT-restart', 'ROOT-start']);
  for (const n of commands.filter((c) => c.scriptWins === true).flatMap((c) => c.names)) if (n !== 'setup') runs([n], [`ROOT-${n}`]);
  runs(['pm', 'tasks'], [], ['ROOT-tasks']);
  for (const n of ['list', 'root', 'prefix', 'peers']) runs([n], [], [`ROOT-${n}`]);

  // Options that no help page lists.
  for (const o of PNPM_UNLISTED.values) runs([o, 'list', 'hello'], ['ROOT-hello']);
  for (const o of PNPM_UNLISTED.flags) runs([o, 'hello'], ['ROOT-hello']);
});
