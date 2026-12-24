#!/bin/sh
# agency guard: Claude Code hook entry point. Fails closed.
#
# Claude Code treats a hook that exits with any code other than 0 or 2 as a
# non-blocking error and runs the tool anyway. This wrapper turns every failure
# (no node, a crash, a missing file) into exit 2, which blocks the call.
# It uses only shell builtins, so it works even with an empty PATH.

fail() {
  echo "[guard G-FC-wrapper / FC] $1. The call is blocked; tell Manuel." >&2
  exit 2
}

case "$0" in
  */*) dir=${0%/*} ;;
  *) dir=. ;;
esac
[ -n "${1:-}" ] || fail "no mode given"
case "$1" in
  pre) ;;
  *) fail "unknown mode '$1'" ;;
esac
command -v node >/dev/null 2>&1 || fail "node was not found on PATH"

if [ -f "$dir/guard/main.js" ]; then
  entry="$dir/guard/main.js"
elif [ -f "$dir/guard/main.ts" ]; then
  entry="$dir/guard/main.ts"
else
  fail "the guard files are missing next to $0"
fi

node "$entry" "$1"
rc=$?
[ "$rc" -eq 0 ] || fail "the guard exited with code $rc"
exit 0
