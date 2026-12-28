// Makes the Table Sniper app: a small one in the Applications folder of a Mac, or a shortcut in the Start menu of Windows. Either way a
// person finds it by searching for "table sniper". It opens the dashboard of a bot that runs, and starts one that does not.
// The app is made here, on the person's own computer, and only points to this folder. So there is nothing to download, neither system
// warns about it, and git pull updates what it starts. The setup makes it, and npm run app makes it again, for a folder that moved.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, ranAsProgram } from '../src/env.mjs';
import { hostFor } from '../src/messages.mjs';

const BUNDLE_ID = 'io.github.lucasksjang.table-sniper';
const ICONS = path.join('scripts', 'icon');

function mayWriteTo(dir) {
  try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; }
}

// Where this computer looks for apps, or null where there is none to make. TS_APPS_DIR is for tests only: a folder in place of that.
export function appPlace({ platform = process.platform, env = process.env, home = os.homedir(), mayWrite = mayWriteTo } = {}) {
  if (platform === 'darwin') {
    return path.posix.join(env.TS_APPS_DIR || (mayWrite('/Applications') ? '/Applications' : path.posix.join(home, 'Applications')), 'Table Sniper.app');
  }
  if (platform !== 'win32' || !(env.TS_APPS_DIR || env.APPDATA)) return null;
  return path.win32.join(env.TS_APPS_DIR || path.win32.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), 'Table Sniper.lnk');
}

// A text as one word of a shell script, whatever is in it.
const word = text => `'${text.replaceAll("'", "'\\''")}'`;

// Without LSArchitecturePriority a Mac takes an app without a compiled program for one that needs Rosetta, and offers to install that.
// LSUIElement keeps the app out of the Dock for the moment that it works.
const infoPlist = version => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleName</key><string>Table Sniper</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>Table Sniper</string>
  <key>CFBundleIconFile</key><string>table-sniper</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSUIElement</key><true/>
  <key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>
</dict>
</plist>
`;

const program = ({ root, node }) => `#!/bin/bash
# The Table Sniper app, made by scripts/app.mjs in the folder below. It shows the dashboard of a bot that runs. Without one, it opens a
# Terminal window that starts the bot, and the bot opens its dashboard.
folder=${word(root)}
node=${word(node)}
if [ ! -f "$folder/start.command" ]; then
  osascript -e 'on run argv' -e 'display alert (item 1 of argv) message (item 2 of argv)' -e 'end run' \\
    "Table Sniper can't find its folder." \\
    "The folder was here: $folder. If you moved it, move it back there, and then open Table Sniper again."
  exit 1
fi
[ -x "$node" ] || node="$(PATH="$PATH:/opt/homebrew/bin:/usr/local/bin" command -v node)"
"$node" "$folder/scripts/open-dashboard.mjs" && exit
open "\${0%/MacOS/*}/Resources/Table Sniper.command"
# A Mac does not start an app twice. So while the bot is starting, a second click opens no second window.
"$node" "$folder/scripts/open-dashboard.mjs" --wait
`;

const inTerminal = root => `#!/bin/bash
# The Table Sniper app opens this in a Terminal window.
exec ${word(path.join(root, 'start.command'))} --open
`;

// Whether the app at file is one that this has made. A Mac's says so by its name for the system, and a shortcut by the icon it names.
export function isOurs({ platform = process.platform, file }) {
  try {
    return platform === 'darwin' ? fs.readFileSync(path.join(file, 'Contents', 'Info.plist'), 'utf8').includes(`>${BUNDLE_ID}<`)
      : fs.readFileSync(file).includes(Buffer.from('table-sniper.ico', 'utf16le'));
  } catch {
    return false;
  }
}

// Made next to its place and then moved there whole, so that nobody finds half an app.
function makeMacApp({ file, root, node }) {
  if (fs.existsSync(file) && !isOurs({ platform: 'darwin', file })) throw new Error(`There is another app called Table Sniper already: ${file}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const dir = fs.mkdtempSync(path.join(path.dirname(file), '.table-sniper-'));
  try {
    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const app = path.join(dir, 'Table Sniper.app');
    for (const folder of ['MacOS', 'Resources']) fs.mkdirSync(path.join(app, 'Contents', folder), { recursive: true });
    fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), infoPlist(version));
    fs.writeFileSync(path.join(app, 'Contents', 'MacOS', 'Table Sniper'), program({ root, node }), { mode: 0o755 });
    fs.writeFileSync(path.join(app, 'Contents', 'Resources', 'Table Sniper.command'), inTerminal(root), { mode: 0o755 });
    fs.copyFileSync(path.join(root, ICONS, 'table-sniper.icns'), path.join(app, 'Contents', 'Resources', 'table-sniper.icns'));
    fs.rmSync(file, { recursive: true, force: true });
    fs.renameSync(app, file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeShortcut({ file, root }) {
  const icon = path.join(root, ICONS, 'table-sniper.ico');
  if (fs.existsSync(file) && !isOurs({ platform: 'win32', file })) throw new Error(`There is another shortcut called Table Sniper already: ${file}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { status, stderr, error } = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'scripts', 'shortcut.ps1'),
    '-Shortcut', file, '-Folder', root, '-Icon', icon], { encoding: 'utf8', windowsHide: true });
  if (error || status !== 0) throw new Error(`Windows did not make the shortcut. ${error?.message ?? stderr.trim().split(/\r?\n/)[0]}`);
}

// Opens the app as a click on it does, and says whether the computer took it. The bot's window gets no pipe of this process: on Windows
// this would then wait for as long as the bot runs.
export function openApp({ platform = process.platform, file, run = spawnSync }) {
  const [program, args] = platform === 'darwin' ? ['open', [file]] : [process.env.ComSpec, ['/d', '/s', '/c', `"start "" "${file}""`]];
  return run(program, args, { stdio: 'ignore', windowsVerbatimArguments: true }).status === 0;
}

// file: its place (appPlace). root: the folder of the bot it starts. node: the Node a Mac's app asks first; the Start menu's shortcut
// opens start.bat, which looks for its own.
export function makeApp({ platform = process.platform, file, root = ROOT, node = process.execPath }) {
  if (platform === 'darwin') makeMacApp({ file, root, node });
  else makeShortcut({ file, root });
}

if (ranAsProgram(import.meta.url, process.argv[1])) {
  const file = appPlace();
  try {
    if (!file) throw new Error('There is a Table Sniper app for a Mac and for Windows only. Type npm start to start the bot.');
    makeApp({ file });
    console.log(`The Table Sniper app is ready. ${hostFor(process.platform).search}\nIt is here: ${file}`);
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
