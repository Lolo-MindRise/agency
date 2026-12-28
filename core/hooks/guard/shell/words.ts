// Turns parsed words into the text a command would receive. Expansions the guard cannot
// know (variables, command substitutions) become DYN; unquoted glob characters set glob.
import { isAbsolute, normalize, resolve } from 'node:path';
import type { Word } from './parser.ts';

/** Stands for text that only exists at run time. */
export const DYN = '\u0000';

export interface RWord {
  text: string;
  dynamic: boolean;
  glob: boolean;
  raw: string;
}

export interface WordEnv {
  home: string;
  cwd: string | null;
}

const GLOB = /[*?]|\[[^\]]*\]|\{[^{}]*(,|\.\.)[^{}]*\}/;

export function resolveWord(w: Word, env: WordEnv): RWord {
  let text = '';
  let dynamic = false;
  let glob = false;
  for (const p of w.parts) {
    if (p.k === 'lit') {
      // bash also expands a ~ after the = of an argument that reads as an assignment (export D=~/x).
      text += p === w.parts[0] && !p.quoted ? p.text.replace(/^([A-Za-z_]\w*=)~(?=\/|$)/, (_, name: string) => name + env.home) : p.text;
      if (!p.quoted && GLOB.test(p.text)) glob = true;
    } else if (p.k === 'tilde') text += env.home;
    else if (p.k === 'var' && p.name === 'HOME') text += env.home;
    else if (p.k === 'var' && p.name === 'PWD' && env.cwd !== null) text += env.cwd;
    else {
      text += DYN;
      dynamic = true;
    }
  }
  return { text, dynamic, glob, raw: w.raw };
}

export function lit(text: string): RWord {
  return { text, dynamic: false, glob: false, raw: text };
}

export function exact(w: RWord): boolean {
  return !w.dynamic && !w.glob;
}

/**
 * The absolute path a word names, or null when the base folder is unknown. Run-time
 * parts become `*`, so the result can still be matched as a pattern.
 */
export function pathOf(w: RWord, cwd: string | null): string | null {
  const text = w.text.replaceAll(DYN, '*');
  if (isAbsolute(text)) return normalize(text);
  if (cwd === null) return null;
  return resolve(cwd, text);
}

/**
 * True for a word that reads as a short-option group (`-so`, `-o.env`, `-o"$F"`): a dash,
 * then a known first letter. A word whose first letter is only known at run time is not.
 */
export function isShortGroup(w: RWord): boolean {
  const t = w.text;
  return t.length > 1 && t.startsWith('-') && !t.startsWith('--') && t[1] !== DYN;
}

export interface ShortGroup {
  /** The letters before the one that takes a value, each as `-x`. */
  flags: string[];
  /** The letter that takes a value, as `-x`, or null. */
  opt: string | null;
  /** The value attached to it (`-o.env`), or null. */
  attached: string | null;
  /** True when the value is the next word (`-so .env`). */
  takesNext: boolean;
}

/**
 * Reads a short-option group the way getopt does: letters up to the first one that takes
 * a value, whose value is the rest of the word or, when nothing is left, the next word.
 * `optional` letters take only an attached value (`sed -i.bak`), never the next word. A
 * letter only known at run time ends the group: the guard cannot tell what follows it.
 */
export function shortGroup(text: string, values: readonly string[], optional: readonly string[] = []): ShortGroup {
  const flags: string[] = [];
  for (let j = 1; j < text.length; j++) {
    const ch = text[j] ?? '';
    if (ch === DYN) break;
    const o = `-${ch}`;
    if (values.includes(o) || optional.includes(o)) {
      const rest = text.slice(j + 1);
      return { flags, opt: o, attached: rest === '' ? null : rest, takesNext: rest === '' && values.includes(o) };
    }
    flags.push(o);
  }
  return { flags, opt: null, attached: null, takesNext: false };
}

/** The options a program knows, each written with its dashes. */
export interface OptSpec {
  /** Options that take a value: attached, after `=`, or the next word. */
  values: readonly string[];
  /** Options without a value. */
  flags: readonly string[];
  /** Options whose value can only be attached or after `=`. */
  optional?: readonly string[];
}

/**
 * How a program reads options:
 *   getopt  GNU getopt_long: any unique start of a long option stands for it
 *   git     the same, and every long option has a --no- form
 *   pflag   gh: long options are spelled out, and -X=PUT is -X PUT
 */
export type OptStyle = 'getopt' | 'git' | 'pflag';

export interface ReadOpt {
  /** The option spelled out, without its value: `--force`, `-R`. */
  key: string;
  value: RWord | null;
  /** The word it was written in. */
  word: RWord;
}

export interface ReadArgs {
  opts: ReadOpt[];
  positional: RWord[];
  /** The index in the argument list of each positional. */
  at: number[];
  /** The first option the program's spec does not know, or null. It is read as a flag. */
  unknown: RWord | null;
}

/** The option a long option word stands for, or null when it is unknown or ambiguous. */
export function longOption(key: string, spec: OptSpec, style: OptStyle): string | null {
  const known = [...spec.values, ...spec.flags, ...(spec.optional ?? [])].filter((o) => o.startsWith('--'));
  if (known.includes(key)) return key;
  if (style === 'pflag') return null;
  const hits = known.filter((o) => o.startsWith(key));
  if (hits.length === 1) return hits[0] ?? null;
  if (style !== 'git' || hits.length > 1 || !key.startsWith('--no-')) return null;
  const positive = longOption(`--${key.slice(5)}`, spec, style);
  return positive === null ? null : `--no-${positive.slice(2)}`;
}

/** A word cut out of another one: its text may be known when the whole word is not. */
export function part(w: RWord, text: string): RWord {
  return { ...w, text, dynamic: text.includes(DYN) };
}

/**
 * Reads a program's arguments the way the program does. With `stop`, options end at the
 * first operand, as in programs that run the rest of the line as a command.
 */
export function readArgs(args: readonly RWord[], spec: OptSpec, style: OptStyle, stop = false): ReadArgs {
  const out: ReadArgs = { opts: [], positional: [], at: [], unknown: null };
  const operand = (w: RWord, i: number): void => {
    out.positional.push(w);
    out.at.push(i);
  };
  const optional = spec.optional ?? [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === undefined) break;
    const t = a.text;
    const rest = (from: number): void => args.slice(from).forEach((w, k) => operand(w, from + k));
    if (t === '--') {
      rest(i + 1);
      break;
    }
    if (!t.startsWith('-') || t === '-') {
      if (stop) {
        rest(i);
        break;
      }
      operand(a, i);
      continue;
    }
    if (t.startsWith('--')) {
      const eq = t.indexOf('=');
      const typed = eq > 0 ? t.slice(0, eq) : t;
      const key = typed.includes(DYN) ? null : longOption(typed, spec, style);
      const attached = eq > 0 ? part(a, t.slice(eq + 1)) : null;
      if (key === null) out.unknown ??= a;
      if (key !== null && attached === null && spec.values.includes(key)) {
        out.opts.push({ key, value: args[i + 1] ?? null, word: a });
        i++;
      } else out.opts.push({ key: key ?? typed, value: attached, word: a });
      continue;
    }
    for (let j = 1; j < t.length; j++) {
      const key = `-${t[j] ?? ''}`;
      const after = t.slice(j + 1);
      const value = after === '' ? null : part(a, style === 'pflag' ? after.replace(/^=/, '') : after);
      if (key.includes(DYN)) {
        out.unknown ??= a;
        break;
      }
      if (spec.values.includes(key)) {
        out.opts.push({ key, value: value ?? args[i + 1] ?? null, word: a });
        if (value === null) i++;
        break;
      }
      if (optional.includes(key) || (style === 'pflag' && after.startsWith('='))) {
        if (!optional.includes(key) && !spec.flags.includes(key)) out.unknown ??= a;
        out.opts.push({ key, value, word: a });
        break;
      }
      if (!spec.flags.includes(key)) out.unknown ??= a;
      out.opts.push({ key, value: null, word: a });
    }
  }
  return out;
}

/** The folder part of a path pattern before its first wildcard. */
export function literalPrefix(path: string): string {
  const star = path.search(/[*?[{]/);
  if (star < 0) return path;
  const cut = path.lastIndexOf('/', star);
  return cut <= 0 ? '/' : path.slice(0, cut);
}
