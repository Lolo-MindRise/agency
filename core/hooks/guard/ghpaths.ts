// The folders that hold gh tokens and the App's private key, shared by the shell analyzer
// (script text) and the GitHub rules (commands, tool paths, globs, cd), so the two never drift.
//
// - ~/.config/gh: Manuel's own gh login, with a broad token.
// - ~/.config/gh-agency: the scoped token that agents used before the GitHub App (plan 0003,
//   section 6). Kept after it is retired: another machine can still have one.
// - /run/agency-gh: the GitHub App's current token, which agents use through GH_CONFIG_DIR
//   (ADR-0003).
// - /etc/agency-app: the App's private key. Only root can read it; the guard is a second layer.
import { join } from 'node:path';

const GH_CONFIG_DIR_NAMES: readonly string[] = ['gh', 'gh-agency'];

/** Where the agents' GH_CONFIG_DIR must point. */
export const AGENT_TOKEN_DIR = '/run/agency-gh';

/** /var/run is a link to /run. */
const APP_TOKEN_DIRS: readonly string[] = [AGENT_TOKEN_DIR, '/var/run/agency-gh'];

export const APP_KEY_DIR = '/etc/agency-app';

/** What the messages call these folders. */
export const TOKEN_DIRS_LABEL = '~/.config/gh, ~/.config/gh-agency and /run/agency-gh';

/** Mentions of a gh config folder or of a gh token file, as text. */
export const TOKEN_PATH_TEXT = /(?:\.config\/gh(?:-agency)?|\brun\/agency-gh)(?![A-Za-z0-9_.-])|hosts\.ya?ml/i;

/** A shell word that expands the variable that names the agents' token folder. */
export const TOKEN_VAR = /\$\{?[!#]?GH_CONFIG_DIR\b/;

/** Code that reads that variable from its environment, or takes it out. The bare name is not enough: docs and tests use it. */
export const TOKEN_VAR_CODE = /(?:\benv|environb?|getenv|unsetenv|putenv|setenv)\W{0,8}(?:(?:get|pop|delete|fetch|setdefault)\W{0,4})?GH_CONFIG_DIR\b|\bGH_CONFIG_DIR\b[^;\n]{0,80}\b(?:process\.env|Deno\.env|Bun\.env)\b/i;

/** Inline code that names ~/.config or /run itself, the folders above the token folders. */
export const CONFIG_DIR_TEXT = /(?:(?:^|[/'"`~\s])\.config|(?:^|['"`\s])(?:\/var)?\/run)\/?(?=['"`\s)]|$)/;

/** The absolute folders that hold gh tokens, given a home folder. */
export function ghConfigDirs(home: string): string[] {
  return [...GH_CONFIG_DIR_NAMES.map((n) => join(home, '.config', n)), ...APP_TOKEN_DIRS];
}
