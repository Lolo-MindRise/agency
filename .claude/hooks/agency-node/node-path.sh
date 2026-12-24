#!/bin/sh
# SessionStart hook (agency): put the Node version that .nvmrc names first on PATH for
# this session's Bash commands, through CLAUDE_ENV_FILE. It does not touch the nvm
# default. Fails closed: if that version is not installed, node, npm, npx, pnpm and
# corepack are replaced in the session by functions that refuse to run, so no command
# silently falls back to another Node.
set -u

dir="${CLAUDE_PROJECT_DIR:-}"
envfile="${CLAUDE_ENV_FILE:-}"
if [ -z "$dir" ] || [ -z "$envfile" ]; then
  echo "agency node-path: CLAUDE_PROJECT_DIR or CLAUDE_ENV_FILE is not set; Node is not pinned." >&2
  exit 1
fi

want=$(tr -d ' \t\r\n' < "$dir/.nvmrc" 2>/dev/null)
case "$want" in
  '') want='' ;;
  v*) ;;
  *) want="v$want" ;;
esac
# Only a plain version (v1.2.3) is accepted: no aliases such as lts/* or node.
if ! printf '%s' "$want" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'; then
  bad="'.nvmrc' must name an exact version such as 26.15.1"
elif [ ! -x "$HOME/.nvm/versions/node/$want/bin/node" ]; then
  bad="Node $want from .nvmrc is not installed under ~/.nvm; Manuel installs it (nvm install $want)"
else
  bad=''
fi

if [ -n "$bad" ]; then
  {
    for t in node npm npx pnpm corepack; do
      printf '%s() { echo "agency: %s" >&2; return 127; }\n' "$t" "$bad"
    done
  } >> "$envfile"
  echo "agency node-path: $bad. Node commands are disabled in this session." >&2
  exit 1
fi

printf 'export PATH="%s:$PATH"\n' "$HOME/.nvm/versions/node/$want/bin" >> "$envfile"
exit 0
