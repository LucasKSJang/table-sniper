import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../src/env.mjs';
import { msg } from '../src/messages.mjs';
import { botArgs, shouldRestart } from '../src/run.mjs';

test('the supervisor allows at most 10 starts per rolling hour', () => {
  const now = 10_000_000;
  assert.equal(shouldRestart(Array(9).fill(now - 1000), now), true);
  assert.equal(shouldRestart(Array(10).fill(now - 1000), now), false);
  assert.equal(shouldRestart(Array(10).fill(now - 3_700_000), now), true);
});

// The icon has the dashboard opened. After a crash the bot starts again by itself, perhaps while the person is doing something else.
test('the dashboard is opened at the first start only', () => {
  assert.deepEqual(botArgs(['--open', '--fake'], 1), ['--open', '--fake']);
  assert.deepEqual(botArgs(['--open', '--fake'], 2), ['--fake']);
});

// The bot keeps its computer awake until it exits.
test('keep-awake runs caffeinate on a Mac and the PowerShell script on Windows, each tied to the bot', async () => {
  const { keepAwakeCommand } = await import('../src/run.mjs');
  assert.deepEqual(keepAwakeCommand('darwin', 4321, '/opt/table-sniper'), { cmd: 'caffeinate', args: ['-i', '-s', '-w', '4321'] });
  const win = keepAwakeCommand('win32', 4321, 'C:\\table-sniper');
  assert.equal(win.cmd, 'powershell.exe');
  assert.deepEqual(win.args.slice(-2), ['-ParentPid', '4321']);
  assert.ok(win.args.some(a => a.endsWith('keepawake.ps1')));
  assert.equal(keepAwakeCommand('linux', 4321, '/srv'), null);
});

// In the console window of Windows 10 a click selects text, and a program that writes there then waits for a key: one click stopped the
// bot. keepawake.ps1 takes the click out of the window of its program. The program here has a hidden console of its own, gives it the
// mode that Windows 10 gives a window, and says that mode again and again.
const SAYS_ITS_MODE = [
  "$kernel = Add-Type -PassThru -Namespace Test -Name Kernel -MemberDefinition @'",
  '[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);',
  '[DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr input, out uint mode);',
  '[DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr input, uint mode);',
  "'@",
  "$window = $kernel::CreateFileW('CONIN$', [uint32]3221225472, 3, [IntPtr]::Zero, 3, 0, [IntPtr]::Zero)",
  '[void]$kernel::SetConsoleMode($window, 0x1f7)',
  'while ($true) { $mode = [uint32]0; [void]$kernel::GetConsoleMode($window, [ref]$mode); [Console]::Out.WriteLine($mode.ToString("x")); Start-Sleep -Milliseconds 100 }',
];
test('keepawake.ps1 takes the clicks out of the window of its program, and changes nothing else there', { timeout: 60_000, skip: process.platform !== 'win32' && 'it is for the consoles of Windows' }, async t => {
  const script = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-mode-')), 'says-its-mode.ps1');
  fs.writeFileSync(script, SAYS_ITS_MODE.join('\r\n'));
  const powershell = (...args) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ...args], { windowsHide: true });
    t.after(() => child.kill());
    child.said = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { child.said += text; });
    return child;
  };
  const program = powershell(script);
  const mode = () => program.said.split('\r\n').at(-2); // the last whole line
  const comes = async want => {
    for (const end = Date.now() + 25_000; mode() !== want; await new Promise(resolve => setTimeout(resolve, 50))) if (Date.now() > end) return;
  };
  await comes('1f7');
  assert.equal(mode(), '1f7', `as Windows 10 has it: 40 selects with a click, and 10 hands it to the program. ${program.said}`);
  const keepAwake = powershell(path.join(ROOT, 'scripts', 'keepawake.ps1'), '-ParentPid', String(program.pid));
  await comes('1a7');
  assert.deepEqual([mode(), keepAwake.exitCode], ['1a7', null], keepAwake.said);
});

test('the crash alert goes to the channels set up', async () => {
  const { crashedAlert } = await import('../src/run.mjs');
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { status: 200, statusText: '', text: async () => '{}' };
  };
  const sent = await crashedAlert({ NTFY_TOPIC: 'invented_topic_0123456789_abcdefghijk' }, { fetchImpl });
  assert.deepEqual(sent, ['ntfy']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.message, msg.crashed());
});

test('the crash alert finds its channels in the env file', async t => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-run-')), '.env');
  fs.writeFileSync(file, 'NTFY_TOPIC=invented_topic_0123456789_abcdefghijk\n');
  const before = process.env.TS_ENV_FILE;
  t.after(() => { if (before === undefined) delete process.env.TS_ENV_FILE; else process.env.TS_ENV_FILE = before; });
  process.env.TS_ENV_FILE = file;
  const { crashedAlert } = await import('../src/run.mjs');
  const fetchImpl = async () => ({ status: 200, statusText: '', text: async () => '{}' });
  assert.deepEqual(await crashedAlert(undefined, { fetchImpl }), ['ntfy']);
});

// The supervisor itself, with a bot in fake mode. Its folder, its port and its .env are its own, and its alerts go to a server
// on this computer. from: the folder it is started in. said is all it printed.
async function supervisor(t, { settings = {}, rules, from = ROOT } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-run-'));
  const alerts = [];
  const ntfy = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    alerts.push(JSON.parse(body).message);
    res.end('{}');
  });
  ntfy.listen(0, '127.0.0.1');
  await once(ntfy, 'listening');
  const env = { NTFY_TOPIC: 'invented_topic_0123456789_abcdefghijk', NTFY_SERVER: `http://127.0.0.1:${ntfy.address().port}`,
    TS_DATA_DIR: path.join(dir, 'data'), TS_DASHBOARD_PORT: String(19_000 + Math.floor(Math.random() * 1000)), ...settings };
  fs.writeFileSync(path.join(dir, '.env'), Object.entries(env).map(([key, value]) => `${key}=${value}\n`).join(''));
  if (rules) {
    fs.mkdirSync(env.TS_DATA_DIR);
    fs.writeFileSync(path.join(env.TS_DATA_DIR, 'rules.json'), rules);
  }
  const own = Object.entries(process.env).filter(([key]) => key === 'TS_APPS_DIR' || !/^(TS|TELEGRAM|SLACK|DISCORD|NTFY)_/.test(key)); // keep-out.mjs would make another folder
  const child = spawn(process.execPath, [path.join(from, 'src', 'run.mjs'), '--fake'],
    { env: { ...Object.fromEntries(own), TS_ENV_FILE: path.join(dir, '.env') }, detached: process.platform !== 'win32' });
  const run = { child, alerts, port: Number(env.TS_DASHBOARD_PORT), said: '' };
  for (const stream of [child.stdout, child.stderr]) stream.on('data', text => { run.said += text; });
  run.ended = once(child, 'close').then(([code]) => code);
  // The bot goes with its supervisor. One that lives on, because a test failed, holds its output, and this file would never end.
  t.after(() => {
    try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL'); } catch { /* both have ended */ }
    for (const stream of [child.stdout, child.stderr]) stream.destroy();
    ntfy.close();
  });
  return run;
}

test('a setting the bot cannot use ends the supervisor: it says what to do, and tells the phone once', { timeout: 20_000 }, async t => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-run-')), 'a-file');
  fs.writeFileSync(file, '');
  const port = String(19_000 + Math.floor(Math.random() * 1000));
  for (const [settings, sentence] of [
    [{ TS_CDP_PORT: '928' }, 'TS_CDP_PORT must be a port number from 1024 to 65535'],
    [{ TS_DASHBOARD_PORT: 'abc' }, 'TS_DASHBOARD_PORT must be a port number from 1024 to 65535'],
    [{ TS_DASHBOARD_PORT: port, TS_CDP_PORT: port }, `TS_DASHBOARD_PORT and TS_CDP_PORT must be different, and both are ${port}`],
    [{ TS_DATA_DIR: file }, `TS_DATA_DIR names ${file}, and the bot cannot keep its files there`],
  ]) {
    const run = await supervisor(t, { settings });
    assert.equal(await run.ended, 3);
    // No word of changing .env: the setting can come from the environment, and a disk only has to be connected.
    assert.equal(run.said, [sentence, 'The bot does not start until that is put right. Start it again then.',
      'Settings come from .env or from environment variables.', ''].join('\n'));
    assert.deepEqual(run.alerts, [msg.badSetting(sentence)]);
  }
});

// The bot's folder can be reached through a link: a symbolic one, or a junction on Windows. Node gives a program its real place, so
// one that compared that with the path as typed took itself for a module and ended without a word, with code 0.
test('each program runs when it is started through a link to its folder', { timeout: 20_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-run-'));
  const link = path.join(dir, 'bot');
  fs.symlinkSync(ROOT, link, 'junction');
  t.after(() => fs.unlinkSync(link));
  const sentence = 'TS_CDP_PORT must be a port number from 1024 to 65535'; // it stops them at once
  const run = await supervisor(t, { settings: { TS_CDP_PORT: '928' }, from: link });
  assert.equal(await run.ended, 3);
  assert.ok(run.said.startsWith(`${sentence}\n`), run.said);
  const env = { ...process.env, TS_DATA_DIR: path.join(dir, 'data'), TS_DASHBOARD_PORT: '19000', TS_CDP_PORT: '928' };
  const start = (...args) => { const r = spawnSync(process.execPath, [path.join(link, 'src', args[0]), ...args.slice(1)], { env, encoding: 'utf8', timeout: 10_000 }); return [r.status, r.stdout, r.stderr]; };
  assert.deepEqual(start('main.mjs', '--fake'), [3, '', `${sentence}\n`]);
  const [status, report] = start('report.mjs');
  assert.deepEqual([status, Object.values(JSON.parse(report))[0].ticks], [0, 0]);
});

// They told a person without Node to type brew install node. Who has no Node has no brew either.
const NO_NODE = 'Node was not found. Get Node 24 or newer from nodejs.org, then start this again.';
const OLD_NODE = 'table-sniper needs Node 24 or newer. Get it from nodejs.org, then start this again.';
test('each start file says where to get Node when it is missing or too old', () => {
  for (const name of ['start.command', 'start-chrome.sh', 'start.bat', 'start-chrome.bat']) {
    const text = fs.readFileSync(path.join(ROOT, name), 'utf8');
    for (const sentence of [NO_NODE, OLD_NODE]) assert.equal(text.split(sentence).length, 2, `${name}: ${sentence}`);
    assert.doesNotMatch(text, /\bbrew\b/, name);
  }
});

// cmd can lose its way in a .bat file whose lines end in LF alone, and bash cannot run a script with CRLF ones. Git gives everyone
// each file as it is here (.gitattributes), whatever their own Git is set to. The files for Windows are plain ASCII too, because
// cmd and Windows PowerShell read them in the code page of the computer.
test('the files for Windows have its line ends and nothing but ASCII, and the start files of the Mac have no CR', () => {
  const text = name => fs.readFileSync(path.join(ROOT, name), 'latin1');
  for (const name of ['start.bat', 'start-chrome.bat', 'install.ps1', 'scripts/keepawake.ps1', 'scripts/shortcut.ps1']) {
    assert.doesNotMatch(text(name), /(?<!\r)\n/, name);
    assert.doesNotMatch(text(name), /[^\t\r\n -~]/, name);
  }
  for (const name of ['start.command', 'start-chrome.sh', 'install.sh']) assert.doesNotMatch(text(name), /\r/, name);
});

// Each file stands alone in a folder, so one that finds Node goes no further than what is missing there.
test('the start files of the Mac stop with that sentence, and go on with a Node that is new enough', { skip: process.platform === 'win32' ? 'they are for bash' : false }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-start-'));
  const bin = path.join(dir, 'bin'); // the only programs there are: no Node, or one that calls itself another version
  fs.mkdirSync(bin);
  fs.symlinkSync('/usr/bin/dirname', path.join(bin, 'dirname'));
  const node = version => {
    fs.rmSync(path.join(bin, 'node'), { force: true });
    if (!version) return;
    fs.writeFileSync(path.join(dir, 'version.mjs'), `Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '${version}' } });`);
    fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\nexec '${process.execPath}' --import '${path.join(dir, 'version.mjs')}' "$@"\n`, { mode: 0o755 });
  };
  for (const [name, next] of [['start.command', /^npm ci failed; see the lines above\.$/m], ['start-chrome.sh', /Cannot find module .*start-chrome\.mjs/]]) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, fs.readFileSync(path.join(ROOT, name), 'utf8').replace(':/opt/homebrew/bin:/usr/local/bin', ''));
    const says = version => {
      node(version);
      const r = spawnSync('/bin/bash', [file], { env: { PATH: bin }, input: '\n', encoding: 'utf8', timeout: 10_000 });
      return [r.status, r.stdout, r.stderr];
    };
    assert.deepEqual(says(null), [1, '', `${NO_NODE}\n`], name);
    for (const version of ['22.21.1', '9.11.2']) assert.deepEqual(says(version), [1, '', `${OLD_NODE}\n`], `${name}, ${version}`);
    for (const version of ['24.0.0', '100.0.0']) assert.match(says(version)[2], next, `${name}, ${version}`);
  }
});

// The Table Sniper app passes --open, which is for the bot. A double click passes nothing.
// The setup ran with the Node that the terminal finds first. An older one in another place must not take over afterwards.
test('start.command hands what it was given to the bot, and starts it with the Node of the terminal', { skip: process.platform === 'win32' ? 'it is for bash' : false }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-start-'));
  for (const folder of ['bin', 'src', 'scripts', path.join('node_modules', 'playwright-core')]) fs.mkdirSync(path.join(dir, folder), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bin', 'node'), `#!/bin/sh\nOF_THE_TERMINAL=yes exec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'bin', 'sleep'), '#!/bin/sh\n', { mode: 0o755 });
  for (const name of ['start.command', 'start-chrome.sh']) fs.copyFileSync(path.join(ROOT, name), path.join(dir, name));
  fs.writeFileSync(path.join(dir, 'scripts', 'start-chrome.mjs'), 'console.log(process.env.OF_THE_TERMINAL);');
  fs.writeFileSync(path.join(dir, 'src', 'run.mjs'), 'console.log(process.env.OF_THE_TERMINAL, JSON.stringify(process.argv.slice(2)));');
  const given = (...args) => spawnSync('/bin/bash', [path.join(dir, 'start.command'), ...args],
    { env: { PATH: `${path.join(dir, 'bin')}:/usr/bin:/bin` }, encoding: 'utf8', timeout: 10_000 }).stdout;
  assert.equal(given(), 'yes\nyes []\n');
  assert.equal(given('--open'), 'yes\nyes ["--open"]\n');
  // The line that installs the bot gives it a Node of its own, which goes before any other on the computer.
  fs.mkdirSync(path.join(dir, '.node', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.node', 'bin', 'node'), `#!/bin/sh\nOF_THE_TERMINAL=no exec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  assert.equal(given(), 'no\nno []\n');
  assert.equal(spawnSync('/bin/bash', [path.join(dir, 'start-chrome.sh')], { cwd: '/', env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 10_000 }).stdout, 'no\n');
});

// The same for the files of Windows, with cmd itself. A double click gives it the whole path in quotes, and it starts in a folder
// of its own. What pause says is in the language of the computer.
const CMD = { skip: process.platform !== 'win32' && 'they are for cmd' };
function cmdFolder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts start-')); // with a space, as many a user name has one
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* a link to this very Node, which runs and takes no room */ } });
  const bin = path.join(dir, 'bin'); // a Node, and no npm: that would look for a package.json in the folders above
  fs.mkdirSync(bin);
  const node = path.join(bin, 'node.exe');
  try { fs.linkSync(process.execPath, node); } catch { fs.copyFileSync(process.execPath, node); }
  const open = (name, { arg = '', path: found = bin, env = {} } = {}) => {
    const { SystemRoot, ComSpec, PATHEXT } = process.env;
    const r = spawnSync(ComSpec, ['/d', '/s', '/c', `""${path.join(dir, name)}" ${arg}"`], { cwd: os.tmpdir(), windowsVerbatimArguments: true,
      env: { SystemRoot, ComSpec, PATHEXT, PATH: `${found};${path.join(SystemRoot, 'System32')}`, ...env }, input: '\r\n', encoding: 'utf8', timeout: 20_000 });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  return { dir, open };
}

test('the start files of Windows stop with that sentence and wait for a key, and go on with a Node that is new enough', CMD, t => {
  const { dir, open } = cmdFolder(t);
  const version = path.join(dir, 'version.mjs');
  const env = { NODE_OPTIONS: `--import=${pathToFileURL(version)}` };
  const FILES = [['start.bat', /^npm ci failed; see the lines above\.\r$/m], ['start-chrome.bat', /Cannot find module .*start-chrome\.mjs/]];
  for (const [name, next] of FILES) {
    fs.copyFileSync(path.join(ROOT, name), path.join(dir, name));
    const says = number => {
      fs.writeFileSync(version, `Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '${number}' } });`);
      return open(name, { env });
    };
    for (const [what, came, sentence] of [['no Node', open(name, { path: dir }), NO_NODE], ['22.21.1', says('22.21.1'), OLD_NODE], ['9.11.2', says('9.11.2'), OLD_NODE]]) {
      const [first, ...pause] = came.out.split('\r\n');
      assert.deepEqual([came.status, first, came.err], [1, sentence, ''], `${name}, ${what}`);
      assert.notEqual(pause.join('').trim(), '', `${name}, ${what}: it waits for a key`);
    }
    for (const number of ['24.0.0', '100.0.0']) { const { out, err } = says(number); assert.match(out + err, next, `${name}, ${number}`); }
  }
  assert.equal(open('start-chrome.bat', { path: dir, arg: 'fromstart' }).out, `${NO_NODE}\r\n`, 'called by start.bat, it leaves the waiting to that one');
  // The line that installs the bot gives it a Node of its own, which goes before any other on the computer.
  fs.renameSync(path.join(dir, 'bin'), path.join(dir, '.node'));
  fs.rmSync(version);
  for (const [name, next] of FILES) { const { out, err } = open(name, { path: dir }); assert.match(out + err, next, `${name}, with its own Node`); }
});

// The window of start.bat closes with the file, and with it goes what the bot said last. A crash inside Node has a negative code,
// which "if errorlevel 1" does not see. The one good end is that of a second bot, and its words were gone before anyone could read
// them.
test('on Windows the window of the bot stays open after every end but a good one, and after that one for ten seconds', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'start.bat'), 'utf8'),
    /\r?\nnode src\\run\.mjs %\*\r?\n(rem .*\r?\n)*if %errorlevel% neq 0 goto :stop\r?\n(rem .*\r?\n)*echo It closes by itself in 10 seconds\.\r?\nnode -e "setTimeout\(\(\) => \{\}, 10000\)"\r?\ngoto :eof\r?\n\r?\n:stop\r?\npause\r?\n/);
});

// The real start.bat, with a stand-in for the bot that ends as it is told. Its input is a pipe here, with which the timeout command
// of Windows does not wait at all.
test('start.bat waits for a key after every end but a good one, and ten seconds after that one', CMD, t => {
  const { dir, open } = cmdFolder(t);
  fs.copyFileSync(path.join(ROOT, 'start.bat'), path.join(dir, 'start.bat'));
  fs.writeFileSync(path.join(dir, 'start-chrome.bat'), '@exit /b 0\r\n');
  for (const folder of ['src', path.join('node_modules', 'playwright-core')]) fs.mkdirSync(path.join(dir, folder), { recursive: true });
  for (const [code, waits] of [[0, false], [1, true], [3, true], [-1073741819, true]]) {
    fs.writeFileSync(path.join(dir, 'src', 'run.mjs'), `process.stdout.write('last words. '); process.exit(${code});`);
    const began = Date.now();
    const { status, out } = open('start.bat');
    const seconds = (Date.now() - began) / 1000;
    assert.equal(status, waits ? 1 : 0, `code ${code}`);
    assert.match(out, waits ? /^last words\. (?!It closes)\S/ : /^last words\. It closes by itself in 10 seconds\.\r\n$/, `code ${code}`);
    assert.equal(seconds >= 10, !waits, `code ${code} took ${seconds} s`);
  }
});

// The shortcut in the Start menu passes --open. scripts/open-dashboard.mjs ends with 0 when the bot runs already and its dashboard
// is open: then there is nothing to start, and the window closes.
test('start.bat --open starts a bot only when none is running, and hands --open to it', CMD, t => {
  const { dir, open } = cmdFolder(t);
  fs.copyFileSync(path.join(ROOT, 'start.bat'), path.join(dir, 'start.bat'));
  fs.writeFileSync(path.join(dir, 'start-chrome.bat'), '@echo Chrome\r\n@exit /b 0\r\n');
  for (const folder of ['src', 'scripts', path.join('node_modules', 'playwright-core')]) fs.mkdirSync(path.join(dir, folder), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'run.mjs'), 'console.log(JSON.stringify(process.argv.slice(2))); process.exit(3);'); // 3: no wait of ten seconds
  const runs = code => fs.writeFileSync(path.join(dir, 'scripts', 'open-dashboard.mjs'), `console.log('asked'); process.exit(${code});`);
  const lines = arg => { const { status, out } = open('start.bat', { arg }); return [status, ...out.split(/\r?\n/).filter(line => /^(asked|Chrome|\[)/.test(line))]; };
  runs(0);
  assert.deepEqual(lines('--open'), [0, 'asked']);
  assert.deepEqual(lines(''), [1, 'Chrome', '[]'], 'a double click does not ask');
  runs(1);
  assert.deepEqual(lines('--open'), [1, 'asked', 'Chrome', '["--open"]']);
});

test('any other end of the bot goes on as before: a crash is restarted, and a second bot is told so', { timeout: 20_000 }, async t => {
  const crashes = await supervisor(t, { rules: '{ broken' });
  while (!crashes.said.includes('restarting')) await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(crashes.said, /rules\.json is not valid JSON[^]*\n +at [^]*\nmain\.mjs exited with code 1; restarting in 30 s\n$/, 'with its stack trace');
  assert.deepEqual([crashes.child.exitCode, crashes.alerts], [null, []]);

  const taken = http.createServer();
  taken.listen(0, '127.0.0.1');
  await once(taken, 'listening');
  t.after(() => taken.close());
  const second = await supervisor(t, { settings: { TS_DASHBOARD_PORT: String(taken.address().port) } });
  assert.equal(await second.ended, 0);
  assert.match(second.said, /^table-sniper is already running \(port \d+ is taken\)\. Exiting\.\nAnother table-sniper is already running\. This window can be closed\.\n$/);
  assert.deepEqual(second.alerts, []);
});
