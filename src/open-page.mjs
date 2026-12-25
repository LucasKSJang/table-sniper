// Opens a page in the browser the person uses every day, and says whether a bot runs whose dashboard that could be.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const runCommand = async (file, args) => (await execute(file, args, { timeout: 10_000 })).stdout; // never hidden: on Windows the browser would open hidden too

// Asks the Mac which app opens a web address.
const EVERYDAY_BROWSER = 'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("http://127.0.0.1")).path.js';

// The bot's own Chrome is a second Google Chrome next to the everyday one, and a Mac gives an address to either of them. So the
// everyday one is started once more with the address: it hands that to the one that is open, by its profile, and ends.
async function macArgs(url, run) {
  let browser = '';
  try { browser = (await run('osascript', ['-l', 'JavaScript', '-e', EVERYDAY_BROWSER])).trim(); } catch { /* then it is opened the plain way */ }
  return path.posix.basename(browser) === 'Google Chrome.app' ? ['-na', browser, '--args', url] : [url];
}

// Answers whether a browser took the page. It never throws: the bot runs on without one.
export async function openPage(url, { platform = process.platform, run = runCommand } = {}) {
  try {
    if (platform === 'win32') await run('rundll32.exe', ['url.dll,FileProtocolHandler', url]);
    else await run('open', platform === 'darwin' ? await macArgs(url, run) : [url]);
    return true;
  } catch {
    return false;
  }
}

// Another program can be at this port, so the page has to be the bot's own.
export async function isRunning(port, { ms = 3000 } = {}) {
  try {
    const page = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(ms) });
    return page.ok && (await page.text()).includes('<title>table-sniper</title>');
  } catch {
    return false;
  }
}
