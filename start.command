#!/bin/bash
# table-sniper on a Mac: double-click this in Finder. Starts the bot Chrome if needed, then the bot, which
# restarts itself if it stops. Closing this Terminal window stops the bot. The Windows twin is start.bat.
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
stop() { echo "$1" >&2; read -r -p "Press Return to close this window." _; exit 1; }
command -v node >/dev/null || stop "Node was not found. Get Node 24 or newer from nodejs.org, then start this again."
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' \
  || stop "table-sniper needs Node 24 or newer. Get it from nodejs.org, then start this again."
if [ ! -d node_modules/playwright-core ]; then
  npm ci --no-audit --no-fund || stop "npm ci failed; see the lines above."
fi
./start-chrome.sh || stop "The bot Chrome did not start; see the line above."
sleep 3
exec node src/run.mjs
