// The roles: agents write them in core/agents and core/skills, and only Manuel copies them to
// .claude/agents and .claude/skills, where Claude Code loads them (ADR-0004).
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { isRecord, same, without, type Json } from './common.ts';
import { declarations } from './extensions.ts';

/** The folders of core/ that have an installed copy in .claude/. */
const FOLDERS = ['agents', 'skills'];
/** Texts for people and for Claude, which a review reads; everything else in the first lines is pinned. */
const FREE = ['description', 'argument-hint'];

/** path -> content of every file in the role folders below dir. */
export function roleFiles(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string): void => {
    let st;
    try {
      st = lstatSync(join(dir, rel));
    } catch {
      return;
    }
    if (st.isSymbolicLink()) out[rel] = `link to ${readlinkSync(join(dir, rel))}`;
    else if (st.isDirectory()) for (const name of readdirSync(join(dir, rel)).sort()) walk(`${rel}/${name}`);
    // The sandbox puts empty files at protected paths that do not exist.
    else if (st.isFile() && st.size > 0) out[rel] = readFileSync(join(dir, rel), 'utf8');
  };
  FOLDERS.forEach(walk);
  return out;
}

/** What Manuel still has to install, or what is installed and is not in core/. */
export function notInstalled(core: Record<string, string>, active: Record<string, string>): string[] {
  return [
    ...without(Object.keys(core), Object.keys(active)).map((f) => `.claude/${f} is missing: Manuel copies it from core/${f}`),
    ...without(Object.keys(active), Object.keys(core)).map((f) => `.claude/${f} has no source in core/`),
    ...Object.keys(core).filter((f) => active[f] !== undefined && active[f] !== core[f]).map((f) => `.claude/${f} differs from core/${f}`),
  ];
}

/** What a role's first lines set, without the free texts; null when they cannot be read. */
function settingsOf(text: string): Json | null {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1];
  if (front === undefined) return null;
  try {
    const fields = parse(front) as unknown;
    return isRecord(fields) ? Object.fromEntries(Object.entries(fields).filter(([k]) => !FREE.includes(k))) : null;
  } catch {
    return null;
  }
}

/** Every role sets exactly what the baseline says: name, model, effort, tools and turn limit. */
export function pinned(files: Record<string, string>, baseline: Record<string, Json>): string[] {
  return [
    ...without(Object.keys(baseline), Object.keys(files)).map((f) => `core/${f} is gone`),
    ...Object.entries(files).flatMap(([f, text]) => {
      if (baseline[f] === undefined) return [`core/${f} is not in the baseline`];
      const now = settingsOf(text);
      const wrong = same(now, baseline[f]) ? [] : [`core/${f} must set ${JSON.stringify(baseline[f])} (now: ${JSON.stringify(now)})`];
      return [...wrong, ...declarations(`.claude/${f}`, text)];
    }),
  ];
}
