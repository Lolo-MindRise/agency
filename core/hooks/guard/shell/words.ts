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
      text += p.text;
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

/** The folder part of a path pattern before its first wildcard. */
export function literalPrefix(path: string): string {
  const star = path.search(/[*?[{]/);
  if (star < 0) return path;
  const cut = path.lastIndexOf('/', star);
  return cut <= 0 ? '/' : path.slice(0, cut);
}
