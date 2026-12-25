// Starts the bot's own Chrome (its own profile, DevTools on 127.0.0.1:<TS_CDP_PORT>) on macOS and Windows. When it is already
// running, nothing is started. start-chrome.sh and start-chrome.bat see that there is a Node, and call this.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, ranAsProgram, loadSettings, cdpPort, chromeProfile } from '../src/env.mjs';

const WAIT_MS = 10000;
const STEP_MS = 250;
const MAC_MISSING = 'Google Chrome did not start. Is it installed? Get it from google.com/chrome.';

// A setting's value by name, whatever its capitals: Git Bash hands Windows variables over as PROGRAMFILES, and a plain
// object from loadSettings() does not fold names the way Windows does.
function named(env, name) {
  const key = Object.keys(env).find(k => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

// Where Chrome is on Windows, or undefined.
function windowsChrome({ env, exists }) {
  const tail = path.win32.join('Google', 'Chrome', 'Application', 'chrome.exe');
  return ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].map(name => named(env, name))
    .filter(Boolean).map(dir => path.win32.join(dir, tail)).find(exists);
}

// Whether Google Chrome is on this computer, for the setup to say so before the bot needs it.
export function hasChrome({ platform = process.platform, env = process.env, home = os.homedir(), exists = fs.existsSync } = {}) {
  if (platform === 'win32') return Boolean(windowsChrome({ env, exists }));
  return ['/Applications', path.posix.join(home, 'Applications')].some(dir => exists(path.posix.join(dir, 'Google Chrome.app')));
}

// The program and arguments that start the bot's Chrome. `exists` is fs.existsSync, passed in so a test needs no Chrome.
export function chromeCommand({ platform, env, root, exists }) {
  const flags = [
    `--remote-debugging-port=${cdpPort(env)}`,
    `--user-data-dir=${chromeProfile(env, root)}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', 'about:blank',
  ];
  // -n: a separate Chrome next to the one you use every day; its own profile keeps the logins apart.
  if (platform === 'darwin') return { file: 'open', args: ['-na', 'Google Chrome', '--args', ...flags] };
  const file = windowsChrome({ env, exists });
  if (!file) throw new Error('Google Chrome was not found. Install it from google.com/chrome.');
  return { file, args: flags };
}

// Returns the exit code; every message goes to `log`. Everything that touches the machine comes in as an argument, so
// a test can run all of this with fakes and start nothing. Exit 1 only when Chrome could not be started at all: the bot
// can start from a Login Item with nobody watching, retries by itself and alerts the user's phone, so a slow Chrome is no
// reason to keep it from starting.
export async function startChrome({ platform, env, root, exists, spawn, answers, sleep, now, log }) {
  let port;
  try {
    port = cdpPort(env);
  } catch (err) {
    log(err.message);
    return 1;
  }
  if (await answers(port)) {
    if (platform === 'win32') log("The bot's Chrome is already open."); // on a Mac this stays silent, as it always was
    return 0;
  }
  let cmd;
  try {
    cmd = chromeCommand({ platform, env, root, exists });
  } catch (err) {
    log(err.message);
    return 1;
  }

  const startFailedMessage = platform === 'darwin' ? MAC_MISSING : 'Google Chrome did not start.';
  let failed = false;
  const child = spawn(cmd.file, cmd.args, { detached: true, stdio: 'ignore' });
  child.on('error', () => { failed = true; });
  child.on('exit', code => { if (code) failed = true; });
  child.unref();

  const deadline = now() + WAIT_MS;
  while (now() < deadline) {
    await sleep(STEP_MS);
    if (await answers(port)) return 0; // asked first: a second chrome.exe may exit with an error while the first is up
    if (failed) {
      log(startFailedMessage);
      return 1;
    }
  }
  log(`Chrome has not answered at http://127.0.0.1:${port} yet. The bot starts anyway and keeps trying. If the bot's Chrome was already open with other settings, close it and start again.`);
  return 0;
}

if (ranAsProgram(import.meta.url, process.argv[1])) {
  const env = loadSettings();
  const code = await startChrome({
    platform: process.platform, env, root: ROOT, exists: fs.existsSync, spawn,
    answers: port => fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) }).then(r => r.ok, () => false),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    now: Date.now,
    log: line => console.error(line),
  });
  process.exit(code);
}
