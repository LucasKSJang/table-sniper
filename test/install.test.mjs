import './keep-out.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ROOT } from '../src/env.mjs';
import { keepAwakeCommand } from '../src/run.mjs';

// The line of the README that installs the bot, run for real by the shell of this computer. A small server here stands in for GitHub and
// for nodejs.org, and its archives hold stand-ins for the bot, for Node and for npm. Each stand-in writes down that it was called. The home
// folder is a temporary one, with a name that no script expects. Windows runs no script files as it comes (Restricted), and so it is here.
const WINDOWS = process.platform === 'win32';
const HERE = { skip: !['darwin', 'win32'].includes(process.platform) && 'it is for a Mac and for Windows', timeout: 180_000 };
const MAC = { ...HERE, skip: process.platform !== 'darwin' && 'it is for a Mac' };

const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-install-')));
const gives = new Map(); // what the server gives, by its path
const asked = []; // the paths it was asked for
let server;
let base;

function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text, { mode: name.endsWith('bin/node') ? 0o755 : 0o644 });
  }
}

// An archive of a folder called top with these files in it. more(folder) adds what is no text.
function archive(name, top, files, more = () => {}) {
  const dir = fs.mkdtempSync(path.join(temp, 'archive-'));
  write(path.join(dir, top), files);
  more(path.join(dir, top));
  const file = path.join(temp, name);
  const tar = WINDOWS ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : '/usr/bin/tar';
  const how = WINDOWS ? ['-a', '--options', 'zip:compression=store'] : [name.endsWith('.xz') ? '-J' : '-z'];
  const { status, stderr } = spawnSync(tar, [...how, '-cf', file, '-C', dir, top], { encoding: 'utf8' });
  assert.equal(status, 0, stderr);
  return fs.readFileSync(file);
}

const CALLED = "import fs from 'node:fs';\nconst called = what => fs.appendFileSync(process.env.TS_TEST_LOG, JSON.stringify(what) + '\\n');\n";
const bot = version => ({
  'version.txt': version,
  '.env.example': '# the settings',
  'start.command': '',
  'start.bat': '',
  'src/run.mjs': `import { spawn } from 'node:child_process';
const awake = JSON.parse(process.env.TS_TEST_AWAKE ?? 'null');
if (awake) spawn(awake.cmd, awake.args, { stdio: 'ignore', windowsHide: true });
setTimeout(() => {}, 120_000);`,
  'scripts/keepawake.ps1': 'param($ParentPid) Start-Sleep 120',
  [`docs/${version}.md`]: 'the guide',
  'package.json': JSON.stringify({ name: 'table-sniper', version }),
  'scripts/setup.mjs': `${CALLED}called({ setup: process.argv.slice(2), folder: process.cwd(), node: process.env.TS_TEST_NODE ?? process.execPath,
    version: fs.readFileSync('version.txt', 'utf8'), packages: fs.existsSync('node_modules/playwright-core') });`,
});
const NPM = `const fs = require('node:fs');
fs.appendFileSync(process.env.TS_TEST_LOG, JSON.stringify({ npm: process.argv.slice(2) }) + '\\n');
if (process.env.TS_TEST_NPM === 'fails') { console.error('npm error: there is no network'); process.exit(1); }
fs.mkdirSync('node_modules/playwright-core', { recursive: true });`;

// The Node of nodejs.org, by its version. It is a small program that names that version and hands everything else to the Node that runs
// this: a script on a Mac, and on Windows made with the compiler that each one has.
function nodeArchive(version, name) {
  const [, system, arch] = /-(darwin|win)-(\w+)\./.exec(name);
  const top = `node-${version}-${system}-${arch}`;
  if (WINDOWS) {
    return archive(name, top, { 'README.md': version, 'node_modules/npm/bin/npm-cli.js': NPM }, dir => {
      const source = path.join(temp, 'node.cs');
      fs.writeFileSync(source, `using System; using System.Diagnostics; using System.Linq;
class Node { static int Main(string[] args) {
  if (args[0] == "-p") { Console.WriteLine("${version}${arch}"); return 0; }
  Environment.SetEnvironmentVariable("TS_TEST_NODE", Process.GetCurrentProcess().MainModule.FileName);
  var words = string.Join(" ", args.Select(word => "\\"" + word + "\\""));
  using (var node = Process.Start(new ProcessStartInfo(@"${process.execPath}", words) { UseShellExecute = false })) { node.WaitForExit(); return node.ExitCode; }
} }`);
      const csc = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
      const { status, stdout } = spawnSync(csc, ['/nologo', '/codepage:65001', `/out:${path.join(dir, 'node.exe')}`, source], { encoding: 'utf8' });
      assert.equal(status, 0, stdout);
    });
  }
  return archive(name, top, { 'README.md': version, 'include/node/node.h': '', 'lib/node_modules/npm/bin/npm-cli.js': NPM,
    'bin/node': `#!/bin/bash\n[ "$1" != -p ] || { echo '${version}${arch}'; exit; }\nTS_TEST_NODE="$0" exec '${process.execPath}' "$@"\n` });
}

const sha256 = data => createHash('sha256').update(data).digest('hex');
const OLD_NODE = 'v24.90.1';
const NEW_NODE = 'v24.99.2';
const namesOf = version => (WINDOWS ? ['win-x64.zip', 'win-arm64.zip'] : ['darwin-arm64.tar.xz', 'darwin-x64.tar.xz']).map(end => `node-${version}-${end}`);

before(async () => {
  if (HERE.skip) return;
  const end = WINDOWS ? 'zip' : 'tar.gz';
  for (const version of ['one', 'two']) gives.set(`/${version}`, archive(`${version}.${end}`, 'table-sniper-main', bot(version)));
  gives.set('/not-the-bot', archive(`other.${end}`, 'other-main', { 'README.md': 'something else' }));
  for (const version of [OLD_NODE, NEW_NODE]) {
    const list = [`${'0'.repeat(64)}  node-${version}-headers.tar.gz`];
    for (const name of namesOf(version)) {
      const data = nodeArchive(version, name);
      list.push(`${sha256(data)}  ${name}`);
      for (const where of ['node', 'damaged']) gives.set(`/${where}/${version}/${name}`, data);
    }
    gives.set(`/node/${version}/SHASUMS256.txt`, list.join('\n'));
    gives.set(`/damaged/${version}/SHASUMS256.txt`, list.join('\n').replace(/^[0-9a-f]{64}/gm, sum => sum.replaceAll(/./g, c => (c === 'a' ? 'b' : 'a'))));
  }
  server = http.createServer((req, res) => {
    asked.push(req.url);
    const script = ['/install.sh', '/install.ps1'].includes(req.url);
    const data = script ? fs.readFileSync(path.join(ROOT, req.url)) : gives.get(req.url);
    if (data === 'never') return;
    res.writeHead(data ? 200 : 404, { 'content-type': script || req.url.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'application/octet-stream' }).end(data);
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); server?.closeAllConnections(); });

// A person's computer: a home folder, and what is in it. paste runs the line there. Its answers are typed one after another, each once the
// installer has said the words before it.
function person() {
  const home = path.join(fs.mkdtempSync(path.join(temp, 'person-')), WINDOWS ? "Jane's & %HOME% レストラン" : "Jane's $HOME & レストラン");
  const folder = path.join(home, 'table-sniper');
  const log = path.join(home, '..', 'called.txt');
  fs.mkdirSync(home);
  fs.writeFileSync(log, '');
  const system = WINDOWS ? [path.join(process.env.SystemRoot, 'System32'), path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0')] : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const paste = async ({ version = 'one', node = `node/${OLD_NODE}`, from = base, env = {}, answers = [], programs = [], stopAt } = {}) => {
    asked.length = 0;
    fs.writeFileSync(log, '');
    const line = lineFor(process.platform).replace(PUBLIC, base);
    const [file, ...args] = WINDOWS ? [process.env.ComSpec, '/d', '/s', '/c', `"${line.replace('powershell ', `${POWERSHELL} `)}"`] : ['/bin/zsh', '-fc', line];
    const child = spawn(file, args, { cwd: home, detached: Boolean(stopAt), windowsVerbatimArguments: true, env: { ...process.env, PATH: [...programs, ...system].join(path.delimiter),
      HOME: home, USERPROFILE: home, TS_TEST_LOG: log, TS_INSTALL_CODE: `${from}/${version}`, TS_INSTALL_NODE: `${from}/${node}`, ...env } });
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { said += text; });
    const ended = once(child, 'close');
    child.stdin.on('error', () => {});
    for (const [words, answer] of answers) {
      while (!plain(said).includes(words) && child.exitCode === null) await sleep(20);
      await answer?.();
      child.stdin.write('\n');
      said += '\n[Return]\n';
    }
    if (stopAt) { // Ctrl+C goes to every program that the terminal runs then
      while (!asked.some(url => stopAt.test(url)) && child.exitCode === null) await sleep(20);
      process.kill(-child.pid, 'SIGINT');
    }
    child.stdin.end();
    const [code] = await ended;
    return { code, said: plain(said), called: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(text => JSON.parse(text)) };
  };
  return { home, folder, paste, read: name => fs.readFileSync(path.join(folder, name), 'utf8'), has: name => fs.existsSync(path.join(folder, name)) };
}
const plain = text => text.replace(/\s+/g, ' ');
// Without None, PowerShell takes what comes through a pipe for itself. From a keyboard nothing comes that way.
const POWERSHELL = 'powershell -ExecutionPolicy Restricted -InputFormat None';
// A path as it was said. Windows has letters of one language only for a pipe, and all of them for its window.
const says = (said, words) => new RegExp(words.split(/[^ -~]+/).map(part => RegExp.escape(part)).join('.{1,20}')).test(said);

const PUBLIC = 'https://raw.githubusercontent.com/LucasKSJang/table-sniper/main';
const lineFor = platform => {
  const file = platform === 'win32' ? 'install.ps1' : 'install.sh';
  return fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').split('\n').find(line => line.includes(`${PUBLIC}/${file}`) && /^(powershell|\/bin\/bash) -c /.test(line));
};

// What is in a home folder. Every user folder of Windows has an AppData, and PowerShell makes one here for itself.
const names = home => fs.readdirSync(home).filter(name => name !== 'AppData');
// The same with every file in it, as name and content, to see whether something has changed.
const inside = home => Object.fromEntries(names(home).flatMap(name => fs.readdirSync(path.join(home, name), { recursive: true, withFileTypes: true }))
  .filter(e => e.isFile()).map(e => path.join(e.parentPath, e.name)).map(file => [path.relative(home, file), sha256(fs.readFileSync(file))]));

test('the line in the README is the one that each script names at its top, and the guide has the same', () => {
  for (const [platform, file] of [['darwin', 'install.sh'], ['win32', 'install.ps1']]) {
    const line = lineFor(platform);
    assert.ok(line, `the README has a line with ${file}`);
    for (const other of [file, 'docs/SETUP.md']) assert.ok(fs.readFileSync(path.join(ROOT, other), 'utf8').includes(line), other);
  }
});

test('the first run puts the bot into a folder of its own, with a Node and the packages, and goes on with the setup', HERE, async () => {
  const jane = person();
  const { code, said, called } = await jane.paste();
  assert.equal(code, 0, said);
  assert.ok(says(said, `Installing table-sniper in this folder: ${jane.folder}`), said);
  assert.deepEqual([jane.read('version.txt'), jane.read('.env.example'), jane.read(path.join('.node', 'README.md'))], ['one', '# the settings', OLD_NODE]);
  const [npm, setup] = called;
  assert.deepEqual(npm.npm.slice(0, 2), ['ci', '--ignore-scripts'], 'no package runs a program of its own');
  assert.deepEqual([setup.setup, setup.folder, setup.version, setup.packages], [['--installed'], jane.folder, 'one', true]);
  assert.equal(path.resolve(jane.folder, setup.node), path.join(jane.folder, '.node', WINDOWS ? 'node.exe' : 'bin/node'), "the setup runs with the bot's own Node");
  assert.deepEqual(names(jane.home), ['table-sniper'], 'nothing is left next to it');
  assert.equal(jane.has('.node/include'), false, 'what only a compiler needs is left out');
});

test('an empty folder of that name is no obstacle', HERE, async () => {
  const jane = person();
  fs.mkdirSync(jane.folder);
  const { code, said } = await jane.paste();
  assert.deepEqual([code, jane.read('version.txt')], [0, 'one'], said);
});

const HERS = { 'data/rules.json': '{"restaurants":[]}', 'data/shots/table.png': 'a picture', '.env': 'NTFY_TOPIC=hers\n', 'chrome-profile/Default/Cookies': 'her login', 'notes.txt': 'her own' };

test('a second run updates the bot and leaves alone what is hers, and Node comes again only when there is a newer one', HERE, async () => {
  const jane = person();
  await jane.paste();
  write(jane.folder, HERS);
  const second = await jane.paste({ version: 'two' });
  assert.equal(second.code, 0, second.said);
  assert.ok(says(second.said, `Updating table-sniper in this folder: ${jane.folder} Your restaurants and settings stay as they are.`), second.said);
  assert.deepEqual([jane.read('version.txt'), jane.has('docs/two.md'), jane.has('docs/one.md')], ['two', true, false]);
  assert.deepEqual(Object.keys(HERS).map(jane.read), Object.values(HERS));
  assert.deepEqual(asked.filter(url => /node-v/.test(url)), [], 'the Node that is there is the newest');
  assert.deepEqual(second.called.at(-1).setup, ['--installed']);
  assert.equal(second.called.at(-1).packages, true);

  const third = await jane.paste({ version: 'two', node: `node/${NEW_NODE}` });
  assert.equal(third.code, 0, third.said);
  assert.equal(jane.read(path.join('.node', 'README.md')), NEW_NODE);
  assert.deepEqual(Object.keys(HERS).map(jane.read), Object.values(HERS));
  assert.deepEqual(names(jane.home), ['table-sniper'], 'nothing is left next to it');
});

// The copy that GitHub's own button downloads has no .git, and no Node of its own either.
test('a copy that came as a ZIP is updated too', HERE, async () => {
  const jane = person();
  write(jane.folder, { ...bot('one'), ...HERS });
  const { code, said } = await jane.paste({ version: 'two' });
  assert.deepEqual([code, jane.read('version.txt'), jane.read('.env'), jane.has('.node')], [0, 'two', HERS['.env'], true], said);
});

test('whatever goes wrong on the way, nothing is installed, and an installed bot stays as it was', HERE, async () => {
  const closed = net.createServer().listen(0, '127.0.0.1');
  await once(closed, 'listening');
  const nowhere = `http://127.0.0.1:${closed.address().port}`;
  await new Promise(resolve => closed.close(resolve));
  const jane = person();
  await jane.paste();
  write(jane.folder, HERS);
  const before = inside(jane.home);
  for (const [what, how, words] of [
    ['no connection', { from: nowhere }, /table-sniper could not be downloaded.* Check the internet connection, and then paste the line again\./],
    ['a Node that is damaged', { node: `damaged/${NEW_NODE}` }, /Node arrived damaged\. Paste the line again\./],
    ['no Node for this computer', { node: 'missing' }, /Node could not be downloaded/],
    ['no code', { version: 'missing' }, /table-sniper could not be downloaded/],
    ['an archive with something else in it', { version: 'not-the-bot' }, /table-sniper arrived damaged/],
    ['no packages', { env: { TS_TEST_NPM: 'fails' } }, /npm error: there is no network.* The packages could not be downloaded/],
  ]) {
    const fresh = person();
    const first = await fresh.paste(how);
    assert.match(first.said, words, what);
    assert.ok(first.said.trimEnd().endsWith('Nothing was installed.'), `${what}: ${first.said}`);
    assert.deepEqual([first.code, names(fresh.home), first.called.some(call => call.setup)], [1, [], false], what);
    const later = await jane.paste({ version: 'two', ...how });
    assert.match(later.said, words, what);
    assert.ok(later.said.trimEnd().endsWith('Your table-sniper is as it was.'), `${what}: ${later.said}`);
    assert.deepEqual([later.code, inside(jane.home), later.called.some(call => call.setup)], [1, before, false], what);
  }
});

test('a folder that the line did not make stays as it is', HERE, async () => {
  for (const [files, words] of [
    [{ 'notes.txt': 'about a game' }, /There is already a folder with that name.* Give it another name, and then paste the line again\./],
    [{ 'src/run.mjs': 'her own', 'start.command': 'her own', 'start.bat': 'her own' }, /There is already a folder with that name/],
    [{ ...bot('one'), '.git/HEAD': 'ref: refs/heads/main' }, /You got this table-sniper with Git.* git pull npm ci /],
  ]) {
    const jane = person();
    write(jane.folder, files);
    const before = inside(jane.home);
    const { code, said, called } = await jane.paste({ version: 'two' });
    assert.match(said, words);
    assert.ok(says(said, jane.folder), said);
    assert.deepEqual([code, inside(jane.home), called], [1, before, []], said);
    assert.deepEqual(asked.length, 1, 'only the script itself was downloaded');
  }
});

// The bot as the start file runs it, with the Node of its folder or with another one: someone who had the bot before this line did has
// that. It is what stays there while the bot waits to start again after a crash: on Windows, the script that keeps the computer awake
// alone names the folder then.
async function runs(t, folder, node) {
  const env = { ...process.env, ...(WINDOWS && { TS_TEST_AWAKE: JSON.stringify(keepAwakeCommand('win32', 0, folder)) }) };
  const child = spawn(node, [path.join('src', 'run.mjs')], { cwd: folder, env, stdio: 'ignore' });
  await once(child, 'spawn');
  const close = async () => {
    if (child.exitCode !== null || child.signalCode) return;
    // The stand-in for the bot's own Node on Windows has started another program. Without it, Windows ends the script that keeps the
    // computer awake together with its node.
    if (WINDOWS && node !== process.execPath) spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)]);
    else child.kill('SIGKILL');
    await once(child, 'exit');
    if (WINDOWS) await sleep(500);
  };
  t.after(close);
  return close;
}

test('a bot that runs is not updated under its feet: the line waits until it is closed', HERE, async t => {
  const jane = person();
  await jane.paste();
  const own = path.join(jane.folder, '.node', WINDOWS ? 'node.exe' : 'bin/node');
  const RUNNING = `table-sniper is running. Close its ${WINDOWS ? 'window, and then press Enter' : 'Terminal window, and then press Return'} here.`;
  for (const [node, before, after] of [[own, 'one', 'two'], [process.execPath, 'two', 'one']]) {
    const close = await runs(t, jane.folder, node);
    const refused = await jane.paste({ version: after }); // with nobody there to press a key
    assert.ok(refused.said.includes(RUNNING), refused.said);
    assert.ok(refused.said.trimEnd().endsWith('table-sniper is still running, so it was not updated. Your table-sniper is as it was.'), refused.said);
    assert.deepEqual([refused.code, jane.read('version.txt')], [1, before]);
    const done = await jane.paste({ version: after, answers: [[RUNNING], [`[Return] ${RUNNING}`, close]] });
    assert.deepEqual([done.code, jane.read('version.txt')], [0, after], done.said);
  }
});

// Something keeps one of its files where it is: on a Mac a file that is locked, on Windows a program that works in one of its folders.
test('when the new version cannot be put in place, the old one is whole again', HERE, async t => {
  const jane = person();
  await jane.paste();
  write(jane.folder, HERS);
  const locked = path.join(jane.folder, 'version.txt');
  const child = WINDOWS && spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120_000)'], { cwd: path.join(jane.folder, 'scripts'), stdio: 'ignore' });
  if (child) await once(child, 'spawn');
  else spawnSync('/usr/bin/chflags', ['uchg', locked]);
  const free = async () => { if (child) { child.kill(); await once(child, 'exit'); } else spawnSync('/usr/bin/chflags', ['nouchg', locked]); };
  let freed = false;
  t.after(() => freed || free());
  const before = inside(jane.home);
  const { code, said, called } = await jane.paste({ version: 'two', node: `node/${NEW_NODE}` });
  assert.match(said, WINDOWS ? /The new version could not be put in place\. .* Close every window that is open in that folder, and then paste the line again\. Your table-sniper is as it was\. $/
    : /The new version could not be put in place\. The line above says why\. Once that is fixed, paste the line again\. Your table-sniper is as it was\. $/);
  assert.deepEqual([code, inside(jane.home), called.some(call => call.setup)], [1, before, false], said);
  await free();
  freed = true;
  const again = await jane.paste({ version: 'two' });
  assert.deepEqual([again.code, jane.read('version.txt')], [0, 'two'], again.said);
});

// The power goes, or someone ends the program: then one name can be on its way, out of the folder and not yet back in it.
test('an update that was cut off in the middle is made whole by the next one', HERE, async () => {
  for (const name of ['package.json', 'src', 'start.command', 'start.bat', '.node', 'node_modules']) {
    const jane = person();
    await jane.paste();
    write(jane.folder, HERS);
    fs.rmSync(path.join(jane.folder, name), { recursive: true });
    const { code, said } = await jane.paste({ version: 'two' });
    assert.ok(says(said, `Updating table-sniper in this folder: ${jane.folder}`), `${name}: ${said}`);
    assert.deepEqual([code, jane.read('version.txt'), jane.has(name)], [0, 'two', true], `${name}: ${said}`);
    assert.deepEqual(Object.keys(HERS).map(jane.read), Object.values(HERS), name);
  }
});

test('what a run left behind that was cut off goes with a later one, and not what another run is working with', HERE, async () => {
  const jane = person();
  const [old, young] = ['aB3dE6', 'xY9zW1'].map(end => `.table-sniper-install-${WINDOWS ? parseInt(end, 36) : end}`);
  for (const name of [old, young]) write(path.join(jane.home, name), { 'new/.node/README.md': OLD_NODE, 'old/README.md': 'the bot' });
  const hers = ['.table-sniper-backup', '.table-sniper-install-backup', '.table-sniper-install-123456'];
  for (const name of hers) write(path.join(jane.home, name), { 'data/rules.json': '{"restaurants":[]}' });
  const before = new Date(Date.now() - 25 * 3_600_000);
  for (const name of [old, ...hers]) fs.utimesSync(path.join(jane.home, name), before, before);
  const { code, said } = await jane.paste();
  assert.deepEqual([code, names(jane.home).sort()], [0, [young, ...hers, 'table-sniper'].sort()], said);
});

// A closed window, Ctrl+C or a computer that is switched off: each move sends all three first. On Windows only a real window can show
// this.
test('nothing stops an update once it moves files', MAC, async () => {
  const jane = person();
  await jane.paste();
  const programs = path.join(jane.home, '..', 'programs');
  write(programs, { mv: '#!/bin/sh\nkill -INT $PPID\nkill -HUP $PPID\nkill -TERM $PPID\nexec /bin/mv "$@"\n' });
  fs.chmodSync(path.join(programs, 'mv'), 0o755);
  const { code, said } = await jane.paste({ version: 'two', programs: [programs] });
  assert.deepEqual([code, jane.read('version.txt'), jane.has('docs/two.md'), names(jane.home)], [0, 'two', true, ['table-sniper']], said);
});

// Whatever goes wrong then goes wrong because of that: a download that ends early, or an archive that cannot be unpacked. The program that
// tells how much room there is stands for the disk here.
test('a full disk is told as that, and nothing else is', MAC, async () => {
  const cut = namesOf(OLD_NODE).map(name => [name, gives.get(`/node/${OLD_NODE}/${name}`).subarray(0, 300)]);
  for (const [name, data] of cut) gives.set(`/cut/${OLD_NODE}/${name}`, data);
  gives.set(`/cut/${OLD_NODE}/SHASUMS256.txt`, cut.map(([name, data]) => `${sha256(data)}  ${name}`).join('\n'));
  for (const [room, words] of [['12', () => /The disk of this Mac is full\. Make some room on it, and then paste the line again\./], ['50000000', other => other]]) {
    for (const [how, other] of [
      [{ version: 'missing' }, /table-sniper could not be downloaded/],
      [{ version: 'not-the-bot' }, /table-sniper arrived damaged/],
      [{ node: 'missing' }, /Node could not be downloaded/],
      [{ node: `cut/${OLD_NODE}` }, /tar: .* Node arrived damaged/],
    ]) {
      const jane = person();
      const programs = path.join(jane.home, '..', 'programs');
      write(programs, { df: `#!/bin/sh\necho "Filesystem 1024-blocks Used Available Capacity Mounted on"\necho "/dev/disk3s5 971350180 1 ${room} 99% /System/Volumes/Data"\n` });
      fs.chmodSync(path.join(programs, 'df'), 0o755);
      const { code, said } = await jane.paste({ ...how, programs: [programs] });
      assert.match(said, words(other));
      assert.ok(said.trimEnd().endsWith('Nothing was installed.'), said);
      assert.deepEqual([code, names(jane.home)], [1, []]);
    }
  }
});

test('another system, an old macOS and sudo are refused before anything is downloaded', MAC, async () => {
  for (const [program, prints, words] of [
    ['uname', 'Linux', /This line is for a Mac\./],
    ['id', '0', /Paste the line again without sudo\./],
    ['sw_vers', '13.4.1', /table-sniper needs macOS 13\.5 or newer, and this Mac has 13\.4\.1\./],
    ['sw_vers', '12.7', /this Mac has 12\.7\./],
  ]) {
    const jane = person();
    const programs = path.join(jane.home, '..', 'programs');
    write(programs, { [program]: `#!/bin/sh\necho ${prints}\n` });
    fs.chmodSync(path.join(programs, program), 0o755);
    const { code, said } = await jane.paste({ programs: [programs] });
    assert.match(said, words);
    assert.ok(said.trimEnd().endsWith('Nothing was installed.'), said);
    assert.deepEqual([code, names(jane.home), asked.length], [1, [], 1], prints);
  }
  for (const version of ['13.5', '14.0', '27.0']) {
    const jane = person();
    const programs = path.join(jane.home, '..', 'programs');
    write(programs, { sw_vers: `#!/bin/sh\necho ${version}\n` });
    fs.chmodSync(path.join(programs, 'sw_vers'), 0o755);
    assert.equal((await jane.paste({ programs: [programs] })).code, 0, version);
  }
});

test('Ctrl+C on the way leaves everything as it was', MAC, async () => {
  const jane = person();
  gives.set(`/slow/${OLD_NODE}/SHASUMS256.txt`, gives.get(`/node/${OLD_NODE}/SHASUMS256.txt`)); // and then a Node that never comes
  for (const name of namesOf(OLD_NODE)) gives.set(`/slow/${OLD_NODE}/${name}`, 'never');
  const { code, said } = await jane.paste({ node: `slow/${OLD_NODE}`, stopAt: /-darwin-/ });
  assert.deepEqual([code, names(jane.home)], [1, []], said);
  assert.ok(said.trimEnd().endsWith('Nothing was installed.'), said);
});

test('a script that arrives cut off does nothing at all', HERE, () => {
  const text = fs.readFileSync(path.join(ROOT, WINDOWS ? 'install.ps1' : 'install.sh'), 'utf8').trimEnd();
  const end = text.lastIndexOf('\n');
  const jane = person();
  const env = { ...process.env, HOME: jane.home, USERPROFILE: jane.home };
  for (const cut of [0.3, 0.5, 0.7, 0.95].map(part => Math.floor(end * part)).concat(end)) {
    const { stdout } = WINDOWS ? spawnSync(`${POWERSHELL} -c "$env:TS_TEST_CUT | iex"`, { shell: true, env: { ...env, TS_TEST_CUT: text.slice(0, cut) }, encoding: 'utf8', timeout: 30_000 })
      : spawnSync('/bin/bash', ['-c', text.slice(0, cut)], { env, encoding: 'utf8', timeout: 10_000 });
    assert.doesNotMatch(stdout, /table-sniper in this folder/, `cut at ${cut}`);
    assert.deepEqual(names(jane.home), [], `cut at ${cut}`);
  }
});
