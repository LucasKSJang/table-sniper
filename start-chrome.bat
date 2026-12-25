@echo off
rem Starts the dedicated table-sniper Chrome: separate profile, DevTools on 127.0.0.1:9286 (TS_CDP_PORT).
rem If it is already running, it only says so. The flags live in scripts\start-chrome.mjs.
rem Any argument (start.bat passes one) means the caller shows the error and pauses; started alone, this pauses itself.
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
node "%~dp0scripts\start-chrome.mjs"
if errorlevel 1 goto :stop
goto :eof

:stop
if "%~1"=="" pause
exit /b 1
