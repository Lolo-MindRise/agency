// The folders under ~/.config that hold gh tokens, shared by the shell analyzer (script
// text) and the GitHub rules (commands, tool paths, globs, cd), so the two never drift.
//
// - gh: Manuel's own gh login, with a broad token.
// - gh-agency: the agents' fine-grained token limited to this repository, used through
//   GH_CONFIG_DIR (plan 0003, section 6).
import { join } from 'node:path';

export const GH_CONFIG_DIR_NAMES: readonly string[] = ['gh', 'gh-agency'];

/** Mentions of a gh config folder or of a gh token file, as text. */
export const TOKEN_PATH_TEXT = /\.config\/gh(?:-agency)?(?![A-Za-z0-9_.-])|hosts\.ya?ml/i;

/** A shell word that expands the variable that names the agents' token folder. */
export const TOKEN_VAR = /\$\{?[!#]?GH_CONFIG_DIR\b/;

/** Code that reads that variable from its environment. The bare name is not enough: docs and tests use it. */
export const TOKEN_VAR_CODE = /(?:\benv|environ|getenv)\W{0,8}(?:get\W{0,4})?GH_CONFIG_DIR\b|\bGH_CONFIG_DIR\b[^;\n]{0,80}\b(?:process\.env|Deno\.env|Bun\.env)\b/i;

/** Inline code that names ~/.config itself, the folder above the token folders. */
export const CONFIG_DIR_TEXT = /(?:^|[/'"`~\s])\.config\/?(?=['"`\s)]|$)/;

/** The absolute gh config folders under a home folder. */
export function ghConfigDirs(home: string): string[] {
  return GH_CONFIG_DIR_NAMES.map((n) => join(home, '.config', n));
}
