import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { chromeCommand, hasChrome, startChrome } from '../scripts/start-chrome.mjs';

const FLAGS = [
  '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', 'about:blank',
];
const WIN_ENV = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\Jane\\AppData\\Local' };
const CHROME_MISSING = 'Google Chrome did not start. Is it installed? Get it from google.com/chrome.';
const NOT_FOUND = 'Google Chrome was not found. Install it from google.com/chrome.';

test('on a Mac, Chrome opens with the bot\'s own profile and port', () => {
  assert.deepEqual(chromeCommand({ platform: 'darwin', env: {}, root: '/r', exists: () => false }), {
    file: 'open',
    args: ['-na', 'Google Chrome', '--args', '--remote-debugging-port=9286', `--user-data-dir=${path.resolve('/r', 'chrome-profile')}`, ...FLAGS],
  });
});

test('win32 picks the first chrome.exe that exists', () => {
  const local = 'C:\\Users\\Jane\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
  const cmd = chromeCommand({ platform: 'win32', env: WIN_ENV, root: 'C:\\r', exists: f => f === local });
  assert.equal(cmd.file, local);
  assert.ok(cmd.args.includes('--remote-debugging-port=9286'));
  const first = chromeCommand({ platform: 'win32', env: WIN_ENV, root: 'C:\\r', exists: () => true });
  assert.equal(first.file, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
});

test('win32 looks in all three folders', () => {
  const looked = [];
  assert.throws(() => chromeCommand({ platform: 'win32', env: WIN_ENV, root: 'C:\\r', exists: f => { looked.push(f); return false; } }));
  assert.deepEqual(looked, [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Users\\Jane\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe',
  ]);
});

test('win32 finds the folders when a shell passes their names in capitals', () => {
  const env = { PROGRAMFILES: 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)', LocalAppData: 'C:\\Users\\Jane\\AppData\\Local' };
  const cmd = chromeCommand({ platform: 'win32', env, root: 'C:\\r', exists: f => f.startsWith('C:\\Users\\Jane') });
  assert.equal(cmd.file, 'C:\\Users\\Jane\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe');
});

test('keeps a profile path with spaces as one argument', () => {
  const profile = 'C:\\Users\\Jane Doe\\ts profile';
  const { args } = chromeCommand({ platform: 'win32', env: { ...WIN_ENV, TS_CHROME_PROFILE: profile }, root: 'C:\\r', exists: () => true });
  const found = args.filter(a => a.startsWith('--user-data-dir='));
  assert.equal(found.length, 1);
  assert.ok(found[0].endsWith(profile));
});

test('uses TS_CDP_PORT', () => {
  const { args } = chromeCommand({ platform: 'darwin', env: { TS_CDP_PORT: '9287' }, root: '/r', exists: () => false });
  assert.ok(args.includes('--remote-debugging-port=9287'));
});

test('throws when no Chrome is installed on Windows', () => {
  assert.throws(() => chromeCommand({ platform: 'win32', env: WIN_ENV, root: 'C:\\r', exists: () => false }), { message: NOT_FOUND });
});

test('the setup can ask whether Chrome is on this computer', () => {
  const mac = found => hasChrome({ platform: 'darwin', env: {}, home: '/Users/jane', exists: file => file === found });
  assert.deepEqual(['/Applications/Google Chrome.app', '/Users/jane/Applications/Google Chrome.app', '/Applications/Safari.app'].map(mac), [true, true, false]);
  const windows = found => hasChrome({ platform: 'win32', env: { ...WIN_ENV, TS_CDP_PORT: 'no number' }, exists: file => file.startsWith(found) });
  assert.deepEqual(['C:\\Program Files\\', 'C:\\Program Files (x86)', 'C:\\Users\\Jane', 'D:'].map(windows), [true, true, true, false]);
});

// A run with everything faked: no Chrome starts and no port is asked. The clock moves only when the run sleeps.
function rig({ platform = 'darwin', env = {}, answers = [], onSpawn } = {}) {
  const out = { spawned: [], lines: [], asked: [], time: 0 };
  const deps = {
    platform, env, root: '/r', exists: () => true,
    spawn: (file, args, opts) => {
      out.spawned.push({ file, args, opts });
      const c = new EventEmitter();
      c.unref = () => {};
      if (onSpawn) queueMicrotask(() => onSpawn(c));
      return c;
    },
    answers: async port => { out.asked.push(port); return answers[out.asked.length - 1] ?? false; },
    sleep: async ms => { out.time += ms; },
    now: () => out.time,
    log: line => out.lines.push(line),
  };
  return { out, deps };
}

test('does nothing when the port already answers', async () => {
  const { out, deps } = rig({ answers: [true] });
  assert.equal(await startChrome(deps), 0);
  assert.equal(out.spawned.length, 0);
  assert.deepEqual(out.asked, [9286]);
  assert.deepEqual(out.lines, []);
});

// Someone who types start-chrome.bat a second time sees no new window, and would not know why.
test('a running Chrome is left alone on Windows, which says so, even when chrome.exe is not where we look', async () => {
  const { out, deps } = rig({ platform: 'win32', env: WIN_ENV, answers: [true] });
  deps.exists = () => false;
  assert.equal(await startChrome(deps), 0);
  assert.deepEqual(out.lines, ["The bot's Chrome is already open."]);
  assert.equal(out.spawned.length, 0);
});

test('the address asked is the one cdpPort gives, even for "9287 " with cmd\'s trailing space', async () => {
  const { out, deps } = rig({ env: { TS_CDP_PORT: '9287 ' }, answers: [true] });
  assert.equal(await startChrome(deps), 0);
  assert.deepEqual(out.asked, [9287]);
});

test('spawns detached with stdio ignored, then waits for the port', async () => {
  const { out, deps } = rig({ answers: [false, false, false, true] });
  assert.equal(await startChrome(deps), 0);
  assert.equal(out.spawned.length, 1);
  assert.equal(out.spawned[0].file, 'open');
  assert.deepEqual(out.spawned[0].opts, { detached: true, stdio: 'ignore' });
  assert.deepEqual(out.lines, []);
});

test('open exiting 0 before the address answers is not a failure', async () => {
  const { out, deps } = rig({ answers: [false, false, false, true], onSpawn: c => c.emit('exit', 0) });
  assert.equal(await startChrome(deps), 0);
  assert.deepEqual(out.lines, []);
});

test('a second chrome.exe that exits with an error while the first came up is a success', async () => {
  const { out, deps } = rig({ platform: 'win32', env: WIN_ENV, answers: [false, true], onSpawn: c => c.emit('exit', 1) });
  assert.equal(await startChrome(deps), 0);
  assert.deepEqual(out.lines, []);
});

test('a Chrome that has not answered after 10 seconds is said so, and the bot still starts', async () => {
  const { out, deps } = rig({ env: { TS_CDP_PORT: '9287' } });
  assert.equal(await startChrome(deps), 0);
  assert.ok(out.time >= 10000 && out.time < 11000);
  assert.equal(out.lines.length, 1);
  assert.match(out.lines[0], /http:\/\/127\.0\.0\.1:9287/);
  assert.match(out.lines[0], /starts anyway/);
  assert.match(out.lines[0], /close it and start again/);
});

test('fails at once when open exits with an error', async () => {
  const { out, deps } = rig({ onSpawn: c => c.emit('exit', 1) });
  assert.equal(await startChrome(deps), 1);
  assert.ok(out.time < 1000);
  assert.deepEqual(out.lines, [CHROME_MISSING]);
});

test('fails at once when the program cannot be started', async () => {
  const { out, deps } = rig({ platform: 'win32', env: WIN_ENV, onSpawn: c => c.emit('error', new Error('spawn EACCES')) });
  assert.equal(await startChrome(deps), 1);
  assert.ok(out.time < 1000);
  assert.equal(out.lines.length, 1);
  assert.match(out.lines[0], /Google Chrome did not start/);
});

test('a bad port prints one plain sentence and returns 1 without asking or starting', async () => {
  for (const [port, sentence] of [['80', 'TS_CDP_PORT must be a port number from 1024 to 65535'],
    ['8686', 'TS_DASHBOARD_PORT and TS_CDP_PORT must be different, and both are 8686']]) {
    const { out, deps } = rig({ env: { TS_CDP_PORT: port }, answers: [true] });
    assert.equal(await startChrome(deps), 1);
    assert.deepEqual(out.lines, [sentence]);
    assert.deepEqual(out.asked, []);
    assert.equal(out.spawned.length, 0);
  }
});

test('a missing Chrome on Windows prints its sentence alone', async () => {
  const { out, deps } = rig({ platform: 'win32', env: WIN_ENV });
  deps.exists = () => false;
  assert.equal(await startChrome(deps), 1);
  assert.deepEqual(out.lines, [NOT_FOUND]);
});
