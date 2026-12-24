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

/** The folder part of a path pattern before its first wildcard. */
export function literalPrefix(path: string): string {
  const star = path.search(/[*?[{]/);
  if (star < 0) return path;
  const cut = path.lastIndexOf('/', star);
  return cut <= 0 ? '/' : path.slice(0, cut);
}
