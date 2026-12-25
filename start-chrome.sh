#!/bin/bash
# Starts the dedicated table-sniper Chrome on a Mac: its own profile, DevTools on 127.0.0.1:9286 (TS_CDP_PORT).
# Does nothing if it is already running. The flags live in scripts/start-chrome.mjs. The Windows twin is start-chrome.bat.
DIR="$(cd "$(dirname "$0")" && pwd)"
export PATH="$DIR/.node/bin:$PATH:/opt/homebrew/bin:/usr/local/bin" # .node is there when install.sh was used
stop() { echo "$1" >&2; exit 1; }
command -v node >/dev/null || stop "Node was not found. Get Node 24 or newer from nodejs.org, then start this again."
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' \
  || stop "table-sniper needs Node 24 or newer. Get it from nodejs.org, then start this again."
exec node "$DIR/scripts/start-chrome.mjs"
