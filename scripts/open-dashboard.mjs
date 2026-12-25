// What the Table Sniper app asks first: does the bot run already? If so, this starts the bot's own Chrome again in case it was
// closed, opens the dashboard and ends with 0. Without a running bot it ends with 1 and says nothing: the app then opens the start
// file, and that one says what is wrong when the bot cannot start. After that it asks once more, with --wait.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ROOT, dashboardPort, loadSettings, ranAsProgram } from '../src/env.mjs';
import { isRunning, openPage } from '../src/open-page.mjs';

// The bot's Chrome first: its window opens in front, and the dashboard should be what the person sees.
export async function showRunning(port, { startChrome, openPage: open }) {
  if (!await isRunning(port)) return false;
  startChrome();
  return open(`http://127.0.0.1:${port}`);
}

// Waits until the bot runs and its page has had a moment to open, or until it is clear that something is wrong. A click has work to do
// from then on.
export async function waitForBot(port, { ms = 20_000, page = 2000 } = {}) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    if (await isRunning(port)) {
      await sleep(page);
      return true;
    }
  }
  return false;
}

if (ranAsProgram(import.meta.url, process.argv[1])) {
  const startChrome = () => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'start-chrome.mjs')], { stdio: 'inherit' });
  let runs = false;
  try {
    const port = dashboardPort(loadSettings());
    runs = process.argv.includes('--wait') ? await waitForBot(port) : await showRunning(port, { startChrome, openPage });
  } catch { /* a setting the bot itself complains about */ }
  process.exit(runs ? 0 : 1);
}
