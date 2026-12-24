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

/** The absolute gh config folders under a home folder. */
export function ghConfigDirs(home: string): string[] {
  return GH_CONFIG_DIR_NAMES.map((n) => join(home, '.config', n));
}
