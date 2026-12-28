import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../src/env.mjs';
import { appPlace, isOurs, makeApp, openApp } from '../scripts/app.mjs';

test('the app goes to the Applications folder of the Mac, or to that of the user where only an administrator may write there', () => {
  const at = mayWrite => appPlace({ platform: 'darwin', env: {}, home: '/Users/jane', mayWrite: dir => dir === '/Applications' && mayWrite });
  assert.equal(at(true), '/Applications/Table Sniper.app');
  assert.equal(at(false), '/Users/jane/Applications/Table Sniper.app');
});

test('on Windows it goes to the Start menu of the user, and elsewhere there is no app', () => {
  assert.equal(appPlace({ platform: 'win32', env: { APPDATA: 'C:\\Users\\Jane\\AppData\\Roaming' } }),
    'C:\\Users\\Jane\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Table Sniper.lnk');
  assert.equal(appPlace({ platform: 'win32', env: {} }), null);
  assert.equal(appPlace({ platform: 'linux', env: {}, home: '/home/jane' }), null);
});

// A folder in a place that no script expects: a space, an apostrophe, a dollar sign, an ampersand and letters that are not English.
function botFolder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-app-'));
  const root = path.join(dir, "Jane's $HOME & レストラン", 'table-sniper');
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'scripts', 'icon'), path.join(root, 'scripts', 'icon'), { recursive: true });
  return { dir, root };
}

const MAC = { skip: process.platform !== 'darwin' && 'it is for a Mac', timeout: 30_000 };

// The app for a stand-in of the bot. scripts/open-dashboard.mjs there ends with 0 for a bot that runs, or says that it was told to wait.
// Next to it are stand-ins for the commands that open or show something: opened lists what they were given, one line for each. click
// opens the app as the Mac does.
function macApp(t, { running = false, node = process.execPath } = {}) {
  const { dir, root } = botFolder(t);
  const [file, bin, log] = [path.join(dir, 'Table Sniper.app'), path.join(dir, 'bin'), path.join(dir, 'opened.txt')];
  fs.writeFileSync(path.join(root, 'scripts', 'open-dashboard.mjs'), `import fs from 'node:fs';
if (process.argv[2] === '--wait') fs.appendFileSync(${JSON.stringify(log)}, 'waited for the bot\\n');
else process.exit(${running ? 0 : 1});`);
  fs.writeFileSync(path.join(root, 'start.command'), '#!/bin/bash\necho "$0" "$@"\n', { mode: 0o755 });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'open'), `#!/bin/sh\necho open "$@" >> '${log}'\n`, { mode: 0o755 });
  const words = path.join(dir, 'osascript.txt');
  fs.writeFileSync(path.join(bin, 'osascript'), `#!/bin/sh\nprintf '%s\\0' "$@" > '${words}'\n`, { mode: 0o755 });
  makeApp({ platform: 'darwin', file, root, node });
  return { dir, root, file, bin,
    click: (PATH = `${bin}:/usr/bin:/bin`) => spawnSync(path.join(file, 'Contents', 'MacOS', 'Table Sniper'), { env: { PATH }, encoding: 'utf8', timeout: 10_000 }),
    opened: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trimEnd().split('\n') : []),
    osascript: () => fs.readFileSync(words, 'utf8').split('\0').slice(0, -1) };
}

test('the app is one a Mac can open: with a name, a program, an icon, and no picture in the Dock while it works', MAC, t => {
  const { file } = macApp(t);
  const plist = path.join(file, 'Contents', 'Info.plist');
  const { status, stdout } = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' });
  assert.equal(status, 0, stdout);
  const info = JSON.parse(stdout);
  assert.deepEqual([info.CFBundleName, info.CFBundlePackageType, info.CFBundleIdentifier, info.LSUIElement],
    ['Table Sniper', 'APPL', 'io.github.lucasksjang.table-sniper', true]);
  assert.equal(info.LSArchitecturePriority[0], 'arm64', 'a Mac without Rosetta offers to install that otherwise');
  fs.accessSync(path.join(file, 'Contents', 'MacOS', info.CFBundleExecutable), fs.constants.X_OK);
  assert.equal(fs.readFileSync(path.join(file, 'Contents', 'Resources', `${info.CFBundleIconFile}.icns`), 'latin1').slice(0, 4), 'icns');
});

test('a click opens the dashboard of a bot that runs, and nothing else', MAC, t => {
  const app = macApp(t, { running: true });
  const { status, stdout, stderr } = app.click();
  assert.deepEqual([status, stdout, stderr, app.opened()], [0, '', '', []]);
});

// It stays until the bot runs, so that a second click on it does not open a second window: a Mac does not start an app twice.
test('a click starts a bot that does not run in a Terminal window, and tells it to open the dashboard', MAC, t => {
  const app = macApp(t);
  assert.equal(app.click().stderr, '');
  const [opened, waited] = app.opened();
  const command = opened.slice('open '.length);
  assert.equal(path.basename(command), 'Table Sniper.command');
  assert.equal(waited, 'waited for the bot');
  const { stdout, stderr } = spawnSync(command, { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
  assert.deepEqual([stdout, stderr], [`${path.join(app.root, 'start.command')} --open\n`, '']);
});

test('a Node that has moved since is looked for, and without any the start file says what is missing', MAC, t => {
  const gone = macApp(t, { running: true, node: '/nowhere/node' });
  fs.symlinkSync(process.execPath, path.join(gone.bin, 'node'));
  assert.deepEqual([gone.click().status, gone.opened()], [0, []]);
  fs.rmSync(path.join(gone.bin, 'node'));
  if (spawnSync('/bin/sh', ['-c', 'PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin command -v node']).status === 0) return; // this Mac has one there
  gone.click();
  assert.match(gone.opened()[0], /^open .*Table Sniper\.command$/);
});

test('when the folder of the bot is gone, a click says so and names it', MAC, t => {
  const app = macApp(t);
  fs.rmSync(app.root, { recursive: true });
  assert.equal(app.click().status, 1);
  assert.deepEqual(app.opened(), []);
  // The Mac's own osascript runs these lines, but the two texts are given back and not shown.
  const quiet = app.osascript().map(word => word.replace(/^display alert (.+) message (.+)$/, 'return $1 & linefeed & $2'));
  assert.ok(quiet.some(word => word.startsWith('return ')) && !quiet.some(word => word.includes('display')), quiet.join('\n'));
  const { stdout, stderr } = spawnSync('/usr/bin/osascript', quiet, { encoding: 'utf8' });
  assert.equal(stderr, '');
  const [title, text] = stdout.trimEnd().split('\n');
  assert.equal(title, "Table Sniper can't find its folder.");
  assert.equal(text, `The folder was here: ${app.root}. If you moved it, move it back there, and then open Table Sniper again.`);
});

test('made again, the app opens the new folder, and an app of the same name that is not ours stays as it is', MAC, t => {
  const app = macApp(t);
  const moved = path.join(app.dir, 'moved');
  fs.renameSync(app.root, moved);
  fs.writeFileSync(path.join(app.file, 'Contents', 'old.txt'), 'from an earlier version');
  makeApp({ platform: 'darwin', file: app.file, root: moved, node: process.execPath });
  app.click();
  assert.equal(spawnSync(app.opened()[0].slice('open '.length), { encoding: 'utf8' }).stdout, `${path.join(moved, 'start.command')} --open\n`);
  assert.equal(fs.existsSync(path.join(app.file, 'Contents', 'old.txt')), false);
  assert.deepEqual(fs.readdirSync(app.dir).filter(name => name.includes('Table Sniper')), ['Table Sniper.app'], 'nothing is left next to it');

  assert.equal(isOurs({ platform: 'darwin', file: app.file }), true);
  const plist = path.join(app.file, 'Contents', 'Info.plist');
  fs.writeFileSync(plist, fs.readFileSync(plist, 'utf8').replace('io.github.lucasksjang.table-sniper', 'com.example.snooker'));
  assert.equal(isOurs({ platform: 'darwin', file: app.file }), false);
  assert.throws(() => makeApp({ platform: 'darwin', file: app.file, root: moved, node: process.execPath }), /another app called Table Sniper/i);
  assert.match(fs.readFileSync(plist, 'utf8'), /com\.example\.snooker/);
});

// Opening one for real would start a bot on this computer (keep-out.mjs does not let a test do it).
test('the setup opens the app as a click does, and says whether the Mac took it', () => {
  const file = '/Applications/Table Sniper.app';
  for (const [answer, took] of [[{ status: 0 }, true], [{ status: 1 }, false], [{ status: null, error: new Error('spawn open ENOENT') }, false]]) {
    const calls = [];
    assert.equal(openApp({ platform: 'darwin', file, run: (...args) => { calls.push(args.slice(0, 2)); return answer; } }), took);
    assert.deepEqual(calls, [['open', [file]]]);
  }
  if (process.platform === 'darwin') assert.throws(() => openApp({ file: '/nowhere/Table Sniper.app' }), /a test must not open/);
});

test('the app is made in a folder that is not there yet', MAC, t => {
  const { dir, root } = botFolder(t);
  const file = path.join(dir, 'Applications', 'Table Sniper.app');
  assert.equal(isOurs({ platform: 'darwin', file }), false);
  makeApp({ platform: 'darwin', file, root, node: process.execPath });
  assert.ok(fs.existsSync(path.join(file, 'Contents', 'Info.plist')));
});

// The shortcut is opened as the Start menu opens it. Its window closes by itself, because the stand-in for start.bat ends at once.
const WINDOWS = { skip: process.platform !== 'win32' && 'it is for the Start menu of Windows', timeout: 60_000 };
test('the shortcut starts start.bat in its folder, with --open and an icon of its own', WINDOWS, async t => {
  const { dir, root } = botFolder(t);
  const file = path.join(dir, 'Start メニュー', 'Table Sniper.lnk');
  fs.writeFileSync(path.join(root, 'start.bat'), '@echo %*> "%~dp0given.txt"\r\n');
  assert.equal(isOurs({ platform: 'win32', file }), false);
  makeApp({ platform: 'win32', file, root });
  assert.equal(isOurs({ platform: 'win32', file }), true);
  const given = path.join(root, 'given.txt');
  const click = async () => {
    fs.rmSync(given, { force: true });
    assert.equal(openApp({ platform: 'win32', file }), true);
    for (const end = Date.now() + 15_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 100))) {
      try { const text = fs.readFileSync(given, 'utf8'); if (text) return text.trim(); } catch { /* not yet */ }
    }
    return null;
  };
  assert.equal(await click(), '--open');
  assert.ok(fs.readFileSync(file).includes(Buffer.from(path.join(root, 'scripts', 'icon', 'table-sniper.ico'), 'utf16le')));
  makeApp({ platform: 'win32', file, root }); // the setup can run more than once
  assert.equal(await click(), '--open');
  fs.writeFileSync(file, 'the shortcut of another program');
  assert.equal(isOurs({ platform: 'win32', file }), false);
  assert.throws(() => makeApp({ platform: 'win32', file, root }), /another shortcut called Table Sniper/i);
  assert.equal(fs.readFileSync(file, 'utf8'), 'the shortcut of another program');
});

test('npm run app makes the app and says how to open it', { skip: !['darwin', 'win32'].includes(process.platform) && 'there is none here', timeout: 60_000 }, () => {
  const apps = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-app-'));
  const [, ...words] = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts.app.split(' ');
  const { status, stdout, stderr } = spawnSync(process.execPath, words, { cwd: ROOT, env: { ...process.env, TS_APPS_DIR: apps }, encoding: 'utf8' });
  assert.deepEqual([status, stderr], [0, '']);
  const [name] = fs.readdirSync(apps);
  assert.match(name, /^Table Sniper\.(app|lnk)$/);
  assert.ok(stdout.includes(path.join(apps, name)) && stdout.includes('table sniper'), stdout);
});
