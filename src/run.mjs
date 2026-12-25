import { spawn } from 'node:child_process';
import path from 'node:path';
import { ROOT, ranAsProgram, loadSettings, settingProblem } from './env.mjs';
import { EXIT_ALREADY_RUNNING, EXIT_BAD_SETTING } from './main.mjs';
import { sendOnce } from './channels/index.mjs';
import { msg } from './messages.mjs';

const RESTART_DELAY_MS = 30_000;

export function shouldRestart(startTimes, now, max = 10) {
  return startTimes.filter(t => now - t < 3_600_000).length < max;
}

// What the bot is started with. Its dashboard opens with the first start only (--open), not each time it comes back after a crash.
export const botArgs = (args, start) => args.filter(arg => start === 1 || arg !== '--open');

// Keeps the computer from idle-sleeping while the bot runs, and ends with it. On a Mac: -i no idle sleep, -s no
// system sleep while on power, -w until the process pid exits.
export function keepAwakeCommand(platform, pid, root) {
  if (platform === 'win32') {
    return { cmd: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts', 'keepawake.ps1'), '-ParentPid', String(pid)] };
  }
  if (platform === 'darwin') return { cmd: 'caffeinate', args: ['-i', '-s', '-w', String(pid)] };
  return null;
}

function keepAwake() {
  const c = keepAwakeCommand(process.platform, process.pid, ROOT);
  if (!c) return null;
  const child = spawn(c.cmd, c.args, { stdio: 'ignore', windowsHide: true });
  child.on('error', e => console.error(`keep-awake did not start: ${e.message}`)); // the bot runs on without it
  return child;
}

export async function crashedAlert(env = loadSettings(), deps = {}) {
  return sendOnce(env, 'crashed', msg.crashed(), deps);
}

const starts = [];
function launch() {
  const now = Date.now();
  if (!shouldRestart(starts, now)) {
    console.error('main.mjs stopped 10 times within an hour; giving up.');
    crashedAlert().finally(() => process.exit(1));
    return;
  }
  starts.push(now);
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'main.mjs'), ...botArgs(process.argv.slice(2), starts.length)], { stdio: 'inherit' });
  child.on('exit', code => {
    if (code === EXIT_ALREADY_RUNNING) {
      console.error('Another table-sniper is already running. This window can be closed.');
      process.exit(0);
    }
    if (code === EXIT_BAD_SETTING) {
      const env = loadSettings();
      const problem = settingProblem(env);
      if (problem) { // the same setting would stop it again; one that was put right this very moment is started below
        console.error('The bot does not start until that is put right. Start it again then.\nSettings come from .env or from environment variables.');
        sendOnce(env, 'crashed', msg.badSetting(problem)).finally(() => process.exit(EXIT_BAD_SETTING));
        return;
      }
    }
    console.error(`main.mjs exited with code ${code}; restarting in 30 s`);
    setTimeout(launch, RESTART_DELAY_MS);
  });
}

if (ranAsProgram(import.meta.url, process.argv[1])) {
  keepAwake();
  launch();
}
