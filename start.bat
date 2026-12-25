@echo off
rem table-sniper: start the bot Chrome if needed, then the bot with auto-restart. The Table Sniper shortcut in the Start menu passes
rem --open: when the bot runs already, its dashboard opens and this window closes. Otherwise the dashboard opens with the bot.
cd /d "%~dp0"
rem .node is there when install.ps1 was used.
set "PATH=%~dp0.node;%PATH%"
where node >nul 2>&1
if errorlevel 1 (
  echo Node was not found. Get Node 24 or newer from nodejs.org, then start this again.
  goto :stop
)
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
if errorlevel 1 (
  echo table-sniper needs Node 24 or newer. Get it from nodejs.org, then start this again.
  goto :stop
)
if "%~1"=="--open" (
  node scripts\open-dashboard.mjs
  if not errorlevel 1 goto :eof
)
if not exist "node_modules\playwright-core" (
  call npm ci --no-audit --no-fund
  if errorlevel 1 (
    echo npm ci failed; see the lines above.
    goto :stop
  )
)
call "%~dp0start-chrome.bat" fromstart
if errorlevel 1 (
  echo The bot Chrome did not start; see the line above.
  goto :stop
)
timeout /t 3 /nobreak >nul
node src\run.mjs %*
rem Every code but 0 means trouble, and one from a crash inside Node is negative. The window stays open for what was said last.
if %errorlevel% neq 0 goto :stop
rem Code 0 means that the bot was running already. What it said about that stays for ten seconds. Node does the waiting, because
rem timeout does not wait when the input is no keyboard.
echo It closes by itself in 10 seconds.
node -e "setTimeout(() => {}, 10000)"
goto :eof

:stop
pause
exit /b 1
