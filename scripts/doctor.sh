#!/bin/sh
# The machine doctor: says what is right on this computer, what is not, and how to fix it.
# It changes nothing. Run it in your own terminal, never inside Claude Code:
#
#   sh scripts/doctor.sh           shows private folders as a number
#   sh scripts/doctor.sh --names   shows their names too, on your screen
#
# This first part is plain POSIX shell, because a new computer has no Node yet. It uses only
# what the shell has built in, so it starts no program but Node and needs no temporary file.
# With the Node of .nvmrc it goes on with doctor.ts. Without it, it prints the same list, and
# what only Node can look at is NOT CHECKED.
set -u

refuse() {
  printf 'doctor: %s\n' "$1" >&2
  exit 2
}

# Inside Claude Code only a part of the computer is visible, and the output describes all of it.
if [ -n "${CLAUDECODE+x}${CLAUDE_CODE_ENTRYPOINT+x}${CLAUDE_CODE_SESSION_ID+x}" ]; then
  refuse 'not inside Claude Code. Open a terminal of your own and run it there: sh scripts/doctor.sh'
fi
case "$#:${1:-}" in
  0: | 1:--names) ;;
  *) refuse 'usage: sh scripts/doctor.sh [--names]' ;;
esac
case "${HOME:-}" in
  /*) ;;
  *) refuse 'the variable HOME does not name your home folder' ;;
esac

case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
CDPATH='' cd -P -- "$here/.." || refuse 'the folder of the repository cannot be opened'
repo=$(pwd -P)
list="$repo/scripts/doctor/checks.txt"
[ -r "$list" ] || refuse 'scripts/doctor/checks.txt cannot be read'

# Only an exact version, as in .claude/hooks/agency-node/node-path.sh, where agents get their Node.
want=''
{ read -r want < "$repo/.nvmrc"; } 2>/dev/null || :
want=${want#v}
case "$want" in
  *[!0-9.]* | .* | *. | *..* | *.*.*.*) want='' ;;
  *.*.*) ;;
  *) want='' ;;
esac

broken=''
if [ -n "$want" ] && [ -x "$HOME/.nvm/versions/node/v$want/bin/node" ]; then
  node="$HOME/.nvm/versions/node/v$want/bin/node"
  # These make Node load code or write files.
  unset NODE_OPTIONS NODE_PATH NODE_V8_COVERAGE NODE_COMPILE_CACHE NODE_REDIRECT_WARNINGS NODE_REPL_EXTERNAL_MODULE \
    NODE_DEBUG NODE_DEBUG_NATIVE NODE_EXTRA_CA_CERTS NODE_ICU_DATA OPENSSL_CONF OPENSSL_MODULES SSLKEYLOGFILE \
    LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT
  # With --permission, Node itself refuses to write a file or open a connection. The programs that
  # doctor.ts starts are not bound by it: scripts/doctor/programs.ts is their list.
  "$node" --no-warnings --permission '--allow-fs-read=*' --allow-child-process "$repo/scripts/doctor.ts" "$@"
  code=$?
  case "$code" in
    0 | 1 | 2) exit "$code" ;;
  esac
  broken=$code
fi

# From here on: no Node. The texts and commands are those of scripts/doctor/.
n_ok=0 n_missing=0 n_wrong=0 n_hand=0 n_not=0 first='' part='' area=''

row() { # mark, text
  printf '  %-12s %s: %s\n' "$1" "$title" "$2"
  case "$1" in
    ok) n_ok=$((n_ok + 1)) ;;
    MISSING) n_missing=$((n_missing + 1)) ;;
    WRONG) n_wrong=$((n_wrong + 1)) ;;
    'BY HAND') n_hand=$((n_hand + 1)) ;;
    *) n_not=$((n_not + 1)) ;;
  esac
  case "$1" in
    MISSING | WRONG) [ -n "$first" ] || first="$title (part $part, $area)" ;;
  esac
}
say() { printf '               %s\n' "$1"; }
# Commands and texts start at the left edge, as in print.ts, so that they can be copied as they are.
run() { printf '%s\n' "$1"; }
guide() { say "Guide: docs/runbooks/new-computer.md, part $part ($area)"; }

wsl_restart() {
  say 'Then in PowerShell in Windows, not here. It restarts WSL and closes every Ubuntu window:'
  run 'wsl --shutdown'
}

later() {
  row 'NOT CHECKED' 'the doctor needs Node for this. First do what the line "Node" says (part 2, Tools)'
}

tool() { # program, package
  found=$(command -v "$1")
  case "$found" in
    /mnt/*) row WRONG 'this one is a Windows program. Install it in Ubuntu too' ;;
    /*)
      later
      return
      ;;
    *) row MISSING 'it is not installed' ;;
  esac
  say 'In this terminal:'
  case "$1" in
    claude) run 'curl -fsSL https://claude.ai/install.sh | bash' ;;
    bwrap | socat) run 'sudo apt install bubblewrap socat' ;;
    *) run "sudo apt update && sudo apt install $2" ;;
  esac
  guide
}

look() {
  kernel=''
  { read -r kernel < /proc/sys/kernel/osrelease; } 2>/dev/null || :
  case "$1" in
    linux)
      case "$kernel" in
        '')
          row WRONG 'this is neither Linux nor WSL2, and the agents need one of them'
          say 'On Windows: in PowerShell in Windows, not here. It may ask to restart the computer:'
          run 'wsl --install -d Ubuntu'
          guide
          ;;
        *-Microsoft)
          row WRONG 'this is WSL1, which cannot run the sandbox'
          distro=${WSL_DISTRO_NAME:-}
          case "$distro" in
            '' | *[!A-Za-z0-9._-]*)
              distro=Ubuntu
              say 'In PowerShell in Windows, not here. If its name is not Ubuntu, use the one that this shows:'
              run 'wsl --list --verbose'
              ;;
          esac
          say 'In PowerShell in Windows, not here. It stops this Ubuntu and closes its windows:'
          run "wsl --set-version $distro 2"
          guide
          ;;
        *) row ok "Linux $kernel" ;;
      esac
      ;;
    systemd)
      if [ -d /run/systemd/system ]; then
        later
      else
        row WRONG 'systemd does not run, and the token and the lock folders need it'
        say 'On WSL, in this terminal: open the file.'
        run 'sudo nano /etc/wsl.conf'
        say 'The text to put in:'
        printf '[boot]\nsystemd=true\n'
        wsl_restart
        guide
      fi
      ;;
    folder)
      case "$repo" in
        /mnt/*)
          row WRONG 'it is on a Windows disk, where file modes do not work. Clone it again in your home folder'
          say 'In this terminal:'
          run 'git clone https://github.com/Lolo-MindRise/agency.git ~/own/agency'
          guide
          ;;
        *) row ok 'yes' ;;
      esac
      ;;
    node)
      if [ -z "$want" ]; then
        row 'NOT CHECKED' '.nvmrc does not name an exact version. First bring that file back'
        say 'In this terminal, in the folder of the repository:'
        run 'git restore .nvmrc package.json'
      elif [ -n "$broken" ]; then
        row WRONG "Node $want is there, but it stopped with code $broken"
        say 'In this terminal. It takes that Node away and installs it again:'
        run "nvm uninstall $want"
        run "nvm install $want"
      else
        row MISSING "Node $want is not installed in ~/.nvm, where the agents look for it"
        if [ -s "$HOME/.nvm/nvm.sh" ]; then
          say 'In this terminal:'
        else
          say 'In this terminal, once curl is there. This installs nvm:'
          run 'curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.6/install.sh | bash'
          say 'Then in a new terminal:'
        fi
        run "nvm install $want"
      fi
      guide
      ;;
    git | gh | jq | openssl | curl) tool "$1" "$1" ;;
    claude | bwrap | socat) tool "$1" '' ;;
    *) later ;;
  esac
}

printf 'The machine doctor. It changes nothing.\n'
while read -r kind id title; do
  case "$kind" in
    area)
      part=$id area=$title
      printf '\n%s. %s\n' "$part" "$area"
      ;;
    check) look "$id" ;;
  esac
done < "$list"

printf '\nResult: %s ok, %s MISSING, %s WRONG, %s BY HAND, %s NOT CHECKED\n' "$n_ok" "$n_missing" "$n_wrong" "$n_hand" "$n_not"
printf 'Do this first: %s. Then run the doctor again: sh scripts/doctor.sh\n' "${first:-Node (part 2, Tools)}"
exit 1
