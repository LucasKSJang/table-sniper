#!/bin/bash
# Installs table-sniper on a Mac, and updates it later. This line in Terminal does either:
#
#   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/LucasKSJang/table-sniper/main/install.sh)"
#
# It makes a folder called table-sniper in your home folder and puts the bot there, together with a Node of its own from nodejs.org (.node).
# It needs no password and no other program. Then it starts the setup, which asks its questions and makes the Table Sniper app.
# Everything is downloaded and put together in a hidden folder next to that one first, and Node is checked against the checksum on nodejs.org.
# So if something goes wrong on the way, things stay as they were. An update leaves data, .env and chrome-profile alone, which hold what is yours.
# The twin for Windows is install.ps1. TS_INSTALL_DIR, TS_INSTALL_CODE and TS_INSTALL_NODE are for the tests, which name places of their own.

# Each word is a line, because Terminal breaks a longer one in the middle of a word.
say() { printf '%s\n' "$@"; }
stop() { printf '\n'; say "$@" ${kept:+"$kept"}; exit 1; } >&2

# A download with a bar that shows how far it is. What goes wrong, curl says itself.
get() { curl -fL --progress-bar --retry 3 -o "$2" "$1"; }
offline() { full; stop "$1 could not be downloaded. The line above says why." 'Check the internet connection, and then paste the line again.'; }
damaged() { full; stop "$1 arrived damaged. Paste the line again."; }
unpack() { # on a full disk, tar says so for each file. The first time is enough
  local why
  why="$(/usr/bin/tar -xf "$1" -C "$2" --strip-components 1 "${@:3}" 2>&1)" || { say "${why%%$'\n'*}" >&2; return 1; }
}

# Whatever goes wrong on a full disk goes wrong because of that. A few kilobytes are always left.
full() {
  [ "$(df -Pk "$work" | awk 'NR == 2 { print $4 }')" -lt 10240 ] 2>/dev/null || return
  stop 'The disk of this Mac is full.' 'Make some room on it, and then paste the line again.'
}

# package.json tells the bot's folder from any other. An update that was cut off in the middle can have left the folder without it, and
# then it is the only one with a Node next to the bot.
is_bot() {
  if [ -e "$folder/package.json" ]; then grep -q '"name": *"table-sniper"' "$folder/package.json"
  else [ -f "$folder/src/run.mjs" ] && [ -x "$folder/.node/bin/node" ]; fi
}

# The bot is a node that works in this folder, whichever Node it has.
wait_for_bot() {
  while [ -n "$(/usr/sbin/lsof -t -a -c node -d cwd "$folder" 2>/dev/null)" ]; do
    printf '\n%s\n%s ' 'table-sniper is running.' 'Close its Terminal window, and then press Return here.'
    read -r _ || stop 'table-sniper is still running, so it was not updated.'
  done
}

# Puts everything new in the place of what is there under the same name. When something cannot be moved, all of it goes back.
swap() {
  local path name moved=()
  shopt -s dotglob nullglob
  mkdir "$work/old" || return 1
  for path in "$work/new"/*; do
    name="${path##*/}"
    case "$name" in data | .env | chrome-profile) continue ;; esac
    if [ ! -e "$folder/$name" ] || mv "$folder/$name" "$work/old/"; then
      moved+=("$name")
      mv "$path" "$folder/" && continue
    fi
    for name in "${moved[@]}"; do [ ! -e "$folder/$name" ] || mv "$folder/$name" "$work/new/"; done
    for path in "$work/old"/*; do mv "$path" "$folder/"; done
    return 1
  done
}

# A script that arrives cut off does nothing, because all of it is in functions, and the last line calls the first of them.
main() {
  folder="${TS_INSTALL_DIR:-$HOME/table-sniper}"
  local code="${TS_INSTALL_CODE:-https://github.com/LucasKSJang/table-sniper/archive/refs/heads/main.tar.gz}"
  local from="${TS_INSTALL_NODE:-https://nodejs.org/dist/latest-v24.x}" # the newest Node 24
  kept='Nothing was installed.'

  [ "$(uname -s)" = Darwin ] || stop 'This line is for a Mac. The one for Windows is on this page:' 'https://github.com/LucasKSJang/table-sniper'
  [ "$(id -u)" != 0 ] || stop 'Paste the line again without sudo. table-sniper needs no password.'
  local macos major minor
  macos="$(sw_vers -productVersion)"
  IFS=. read -r major minor _ <<<"$macos"
  [ "$major" -gt 13 ] || { [ "$major" = 13 ] && [ "${minor:-0}" -ge 5 ]; } \
    || stop "table-sniper needs macOS 13.5 or newer, and this Mac has $macos."

  local update=
  if is_bot; then
    update=1
    kept='Nothing was changed.'
    [ ! -e "$folder/.git" ] || stop 'You got this table-sniper with Git, so update it in its folder with these lines:' "  cd \"$folder\"" '  git pull' '  npm ci'
    kept='Your table-sniper is as it was.'
    say 'Updating table-sniper in this folder:' "  $folder" 'Your restaurants and settings stay as they are.'
    wait_for_bot
  elif [ -n "$(ls -A "$folder" 2>/dev/null)" ]; then
    kept='Nothing was changed.'
    stop 'There is already a folder with that name, and it holds something else:' "  $folder" 'Give it another name, and then paste the line again.'
  else
    say 'Installing table-sniper in this folder:' "  $folder" 'This takes a minute or two.'
  fi

  local home old
  home="$(dirname "$folder")"
  # What a run left behind that was cut off. One that is at work right now is younger than a day.
  for old in "$home"/.table-sniper-install-??????; do
    [ ! -d "$old/new" ] || [ -z "$(find "$old" -maxdepth 0 -mmin +1440)" ] || rm -rf "$old"
  done
  work="$(mktemp -d "$home/.table-sniper-install-XXXXXX")" || stop 'No folder could be made there. The line above says why.'
  trap 'rm -rf "$work"' EXIT
  trap stop HUP INT TERM
  local new="$work/new"
  mkdir "$new"

  say '' 'Getting table-sniper.'
  get "$code" "$work/code.tar.gz" || offline table-sniper
  unpack "$work/code.tar.gz" "$new" && [ -f "$new/scripts/setup.mjs" ] || damaged table-sniper

  local arch=x64 sum name version node="$folder/.node"
  [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" != 1 ] || arch=arm64 # uname would say x86_64 in a Terminal that runs under Rosetta
  curl -fsSL --retry 3 -o "$work/sums" "$from/SHASUMS256.txt" || offline Node
  read -r sum name < <(grep -E "^[0-9a-f]{64}  node-v24\.[0-9]+\.[0-9]+-darwin-$arch\.tar\.xz$" "$work/sums")
  [ -n "$name" ] || damaged 'The list of versions of Node'
  version="${name#node-}"
  version="${version%-darwin-*}"
  if [ "$("$node/bin/node" -p 'process.version + process.arch' 2>/dev/null)" != "$version$arch" ]; then
    node="$new/.node"
    say 'Getting Node, the program that runs the bot.'
    get "$from/$name" "$work/node.tar.xz" || offline Node
    [ "$(shasum -a 256 "$work/node.tar.xz" | cut -c 1-64)" = "$sum" ] || damaged Node
    mkdir "$node"
    unpack "$work/node.tar.xz" "$node" --exclude '*/include' || damaged Node
  fi

  say 'Getting the packages that the bot needs.'
  (cd "$new" && "$node/bin/node" "$node/lib/node_modules/npm/bin/npm-cli.js" ci --ignore-scripts --no-audit --no-fund \
    --no-update-notifier --cache "$work/npm" >/dev/null) || offline 'The packages'

  wait_for_bot
  trap '' HUP INT TERM # from here on it takes a moment, and stopping in the middle would leave half of each
  if [ -n "$update" ]; then
    swap || stop 'The new version could not be put in place. The line above says why.' 'Once that is fixed, paste the line again.'
  else
    { [ ! -d "$folder" ] || rmdir "$folder"; } && mv "$new" "$folder" || stop 'The folder could not be put in place. The line above says why.'
  fi
  rm -rf "$work"
  trap - EXIT HUP INT TERM
  say ''
  cd "$folder" && exec .node/bin/node -- scripts/setup.mjs --installed
}

main
