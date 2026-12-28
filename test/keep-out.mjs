// Keeps the tests out of this checkout's own data folder and .env. A checkout can be the one a person's bot runs from, and
// a bot that misses its settings falls back on exactly these two: a test's fake bot would write over the real list, state
// and token, or read the real ones. Here, opening either fails instead, and so does the folder the Claude Desktop
// extension falls back on.
// npm test loads this into every test file. A test file that starts a program, or that reads the settings itself, also
// imports it, so it holds when that file is run alone. Every program started from there gets it too (NODE_OPTIONS), with
// an empty TS_ENV_FILE, so a program finds no settings in a file but those its test puts there.
// The Table Sniper app of this computer is kept out in the same way: TS_APPS_DIR names a temporary folder for the apps a test makes. And
// on a Mac a program that starts the command "open" itself, as the bot's do, opens nothing for real, since opening that app would start a
// bot. A shell that a test starts can still open things.
// It also takes away the temporary folders of a test file when that file ends.
import childProcess from 'node:child_process';
import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = path.resolve(import.meta.dirname, '..');
const APPS = ['/Applications/Table Sniper.app', path.join(os.homedir(), 'Applications', 'Table Sniper.app'),
  path.join(process.env.APPDATA ?? os.homedir(), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Table Sniper.lnk')];
const CLOSED = [path.join(ROOT, 'data'), path.join(ROOT, '.env'), path.join(os.homedir(), 'table-sniper', 'data'), ...APPS.map(app => path.resolve(app))];
const TAKES_TWO_PATHS = /^(rename|copyFile|cp|link|symlink)/;

// The temporary folders that a test file made go when its process ends, whether its tests passed or not: a run would leave some 700
// of them otherwise. They are those that mkdtemp gave to this very process, and nothing else. Of a link in one only the link goes. A
// program that a test starts has to clear away its own, and this leaves them, so that a test can see when it does not.
const isTestFile = /\.test\.mjs$/.test(process.argv[1] ?? '');
const made = [];
const note = dir => made.push(path.resolve(dir)); // whole, since the process may work in another folder by then
const { rmSync } = fs;
process.on('exit', () => {
  for (const dir of made) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    } catch { /* something still uses it, so it stays */ }
  }
});

function check(target) {
  if (typeof target !== 'string' && !Buffer.isBuffer(target) && !(target instanceof URL)) return; // the number of an open file
  const file = path.resolve(target instanceof URL ? fileURLToPath(target) : String(target));
  if (CLOSED.some(closed => file === closed || file.startsWith(closed + path.sep))) throw new Error(`a test must not open ${file}`);
}

for (const api of [fs, promises]) {
  for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(api))) {
    if (typeof value !== 'function') continue;
    api[name] = new Proxy(value, {
      apply(fn, self, args) {
        check(args[0]);
        if (TAKES_TWO_PATHS.test(name)) check(args[1]);
        const result = Reflect.apply(fn, self, args);
        if (isTestFile && name === 'mkdtempSync') note(result);
        if (isTestFile && name === 'mkdtemp' && api === promises) result.then(note, () => {});
        return result;
      },
    });
  }
}

// A Mac opens an app or a page with this command. A test that needs one puts its own in front of it on the PATH.
const REAL_OPEN = '/usr/bin/open';
function checkCommand(file, args, options) {
  if (process.platform !== 'darwin' || path.basename(file) !== 'open') return;
  const dirs = file === 'open' ? ((options?.env ?? process.env).PATH ?? '/usr/bin:/bin').split(path.delimiter) : [path.dirname(file)];
  if (dirs.map(dir => path.join(dir, 'open')).find(at => fs.existsSync(at)) === REAL_OPEN) throw new Error(`a test must not open ${args.join(' ')}`);
}
const checked = run => (file, args, ...rest) => {
  checkCommand(file, Array.isArray(args) ? args : [], Array.isArray(args) ? rest[0] : args);
  return run(file, args, ...rest);
};
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const run = childProcess[name];
  childProcess[name] = checked(run);
  if (run[promisify.custom]) childProcess[name][promisify.custom] = checked(run[promisify.custom]);
}
syncBuiltinESMExports(); // for import { readFile } from 'node:fs/promises' and the like

if (!process.env.NODE_OPTIONS?.includes(import.meta.url)) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --import=${import.meta.url}`.trim();
}
const ownFolder = name => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  note(dir);
  return dir;
};
if (process.env.TS_ENV_FILE === undefined) {
  process.env.TS_ENV_FILE = path.join(ownFolder('ts-env-'), '.env');
  fs.writeFileSync(process.env.TS_ENV_FILE, '');
}
if (process.env.TS_APPS_DIR === undefined) process.env.TS_APPS_DIR = ownFolder('ts-apps-');
