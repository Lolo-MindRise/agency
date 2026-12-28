// Compares the guard's option tables with the programs it runs next to: node
// (core/hooks/guard/shell/node.ts), npm (shell/npm.ts) and git (shell/gitargs.ts). A missing
// option makes the guard read its value as something else, so a new version that adds one
// fails here, before anybody relies on the new version.
//
// Only help output and npm's own definition files are read; nothing runs in a project.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { GIT_BUILTINS, PUSH_SPEC } from '../../core/hooks/guard/shell/gitargs.ts';
import { NODE_VALUES } from '../../core/hooks/guard/shell/node.ts';
import { NPM_ALIASES, NPM_COMMANDS, NPM_FLAGS, NPM_SHORT, NPM_VALUES, npmCommand, readNpm } from '../../core/hooks/guard/shell/npm.ts';
import { lit } from '../../core/hooks/guard/shell/words.ts';

describe('node', () => {
  test('every option node shows with a value is in NODE_VALUES', () => {
    const help = execFileSync(process.execPath, ['--help'], { encoding: 'utf8' });
    const shown = new Set<string>();
    for (const line of help.split('\n')) {
      const m = /^ {2}(-\S.*?)(?: {2,}|$)/.exec(line);
      // "-C, --conditions=..." lists every name of the option; "[=...]" is an optional value.
      if (m?.[1] === undefined || !/[^[]=\.\.\./.test(m[1])) continue;
      for (const o of m[1].matchAll(/(?:^|, )(--?[\w-]+)/g)) shown.add(o[1] ?? '');
    }
    assert.ok(shown.size > 40, `only ${String(shown.size)} options found: the help page has another format`);
    // The analyzer reads -e itself, and asks on the config files: their value only follows an =.
    const apart = ['-e', '--eval', '--experimental-config-file', '--experimental-default-config-file', '--config-file'];
    assert.deepEqual([...shown].filter((o) => !NODE_VALUES.includes(o) && !apart.includes(o)), []);
  });
});

describe('npm', () => {
  const root = dirname(dirname(realpathSync(join(dirname(process.execPath), 'npm'))));
  const require = createRequire(join(root, 'package.json'));
  const skip = existsSync(join(root, 'lib/utils/cmd-list.js')) ? false : 'npm is not installed next to node';

  test('commands and aliases', { skip }, () => {
    const list = require('./lib/utils/cmd-list.js') as { commands: string[]; aliases: Record<string, string> };
    assert.deepEqual(list.commands.filter((c) => !NPM_COMMANDS.includes(c)), []);
    // An alias can lead to another alias; what counts is the command at the end.
    const end = (a: string): string => (list.aliases[a] === undefined ? a : end(list.aliases[a]));
    for (const a of Object.keys(list.aliases)) assert.equal(NPM_ALIASES[a], end(a), a);
  });

  test('options and short names', { skip }, () => {
    const defs = require('@npmcli/config/lib/definitions') as {
      definitions: Record<string, { type: unknown }>; shorthands: Record<string, string[]>;
    };
    const missing: string[] = [];
    for (const [name, { type }] of Object.entries(defs.definitions)) {
      const types = [type].flat();
      const flag = types.every((t) => t === Boolean || typeof t === 'boolean' || t === null);
      if (!(flag ? NPM_FLAGS : [...NPM_VALUES, ...NPM_FLAGS]).includes(name)) missing.push(name);
    }
    assert.deepEqual(missing, []);
    for (const [short, words] of Object.entries(defs.shorthands)) {
      assert.equal(NPM_SHORT[short], words.join('=').replace(/^--/, ''), short);
    }
  });

  test('words are read the way npm reads them', () => {
    const read = (...words: string[]): string => {
      const r = readNpm(words.map(lit));
      return `${r.opts.map((o) => `${o.key}=${o.value?.text ?? ''}`).join(' ')} | ${r.positional.map((w) => w.text).join(' ')} | ${r.unknown.map((u) => u.word.text).join(' ')}`;
    };
    assert.equal(read('--scope', '@x', 'publish'), '--scope=@x | publish | ');
    assert.equal(read('-scope', '@x', 'publish'), '--scope=@x | publish | ');
    assert.equal(read('-gf', 'x'), '--global= --force= | x | ');
    assert.equal(read('--audit', 'false', 'ci'), '--audit=false | ci | ');
    assert.equal(read('--frob', 'x'), '--frob= | x | --frob');
    assert.equal(read('run', 'a', '--', '--frob'), ' | run a --frob | ');
    assert.deepEqual(['publis', 'unpub', 'distTag', 'isntall', 'x', 'frob', 'p'].map(npmCommand), ['publish', 'unpublish', 'dist-tag', 'install', 'exec', null, null]);
  });
});

describe('git', () => {
  // git is not pinned like node and npm: a newer one on the machine must not break the suite
  // by itself. The guard asks on an option it does not know, so the difference is safe.
  const [major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(execFileSync('git', ['--version'], { encoding: 'utf8' })) ?? []).slice(1).map(Number);
  const newer = major > 2 || (major === 2 && minor > 53) ? 'git is newer than the table (2.53): check PUSH_SPEC' : false;

  test('every option of git push is in PUSH_SPEC', { skip: newer }, () => {
    // -h prints the usage and ends with status 129.
    let usage = '';
    try {
      usage = execFileSync('git', ['push', '-h'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const { stdout, stderr } = e as { stdout: string; stderr: string };
      usage = stdout + stderr;
    }
    const known = [...PUSH_SPEC.values, ...PUSH_SPEC.flags, ...(PUSH_SPEC.optional ?? [])];
    const shown = [...usage.matchAll(/^ {4}(?:(-\w), )?(--(?:\[no-\])?[\w-]+)/gm)].flatMap((m) => [m[1], m[2]?.replace('[no-]', '')]).filter((o): o is string => o !== undefined);
    assert.ok(shown.length > 20, 'the usage text has another format');
    assert.deepEqual(shown.filter((o) => !known.includes(o)), []);
  });

  test('no command in GIT_BUILTINS runs another git command the guard would miss', () => {
    // These come with git but run programs, serve repositories or send mail.
    for (const c of ['subtree', 'daemon', 'instaweb', 'send-email', 'http-backend', 'shell', 'p4', 'svn']) assert.ok(!GIT_BUILTINS.has(c), c);
  });
});
