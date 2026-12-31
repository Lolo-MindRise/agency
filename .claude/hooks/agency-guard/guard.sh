#!/bin/sh
# agency guard: Claude Code hook entry point. Fails closed.
#
# Claude Code treats a hook that exits with any code other than 0 or 2 as a
# non-blocking error and runs the tool anyway. This wrapper turns every failure
# (no node, a crash, a missing file) into exit 2, which blocks the call.
# After a call (post) there is nothing left to block, so it sets the tripwire, which
# blocks every later call: core/hooks/guard/post/store.ts reads the same file.
# When a turn ends (turn-end: Interrupt, Stop, SubagentStop) it does the same, but exits 1:
# exit 2 on Stop and SubagentStop sends Claude back to work.
# It uses only shell builtins, so it works even with an empty PATH.

fail() {
  case "${mode:-}" in
    post | turn-end)
      trip "[guard G-FC-wrapper / FC] $1, so nobody knows what the last call changed."
      echo "[guard G-FC-wrapper / FC] $1. The post-check could not run. Until Manuel looks at it, only the Read, Grep and Glob tools work (no command, not even ls) in every agent of this project. Stop and tell him." >&2
      ;;
    *) echo "[guard G-FC-wrapper / FC] $1. The call is blocked; tell Manuel." >&2 ;;
  esac
  [ "${mode:-}" = turn-end ] && exit 1
  exit 2
}

# Writes the tripwire: tripped/<project folder, with % for each />. The pre call has
# created the folder. Without a file of its own, the project uses all-projects.
trip() {
  case "${XDG_STATE_HOME:-}" in
    /*) tripped=$XDG_STATE_HOME/agency-guard/tripped ;;
    *) tripped=${HOME:-}/.local/state/agency-guard/tripped ;;
  esac
  rest=${CLAUDE_PROJECT_DIR:-}
  name=
  while :; do
    case "$rest" in
      */*) name=$name${rest%%/*}% rest=${rest#*/} ;;
      *) break ;;
    esac
  done
  name=$name$rest
  [ -n "$name" ] || name=all-projects
  for file in "$tripped/$name" "$tripped/all-projects"; do
    [ -s "$file" ] && return 0
    { echo "$1" >"$file"; } 2>/dev/null && return 0
  done
  echo "[guard G-FC-wrapper / FC] the tripwire could not be written in $tripped" >&2
}

case "$0" in
  */*) dir=${0%/*} ;;
  *) dir=. ;;
esac
[ -n "${1:-}" ] || fail "no mode given"
mode=$1
run=$mode
case "$mode" in
  pre | post) ;;
  turn-end) run=post ;; # the guard tells these events apart by their name
  *) fail "unknown mode '$mode'" ;;
esac
command -v node >/dev/null 2>&1 || fail "node was not found on PATH"

if [ -f "$dir/guard/main.js" ]; then
  entry="$dir/guard/main.js"
elif [ -f "$dir/guard/main.ts" ]; then
  entry="$dir/guard/main.ts"
else
  fail "the guard files are missing next to $0"
fi

node "$entry" "$run"
rc=$?
[ "$rc" -eq 0 ] || fail "the guard exited with code $rc"
exit 0
