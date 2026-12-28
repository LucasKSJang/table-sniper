import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const GUARD = path.join(import.meta.dirname, 'keep-out.mjs');

// The ways in a program of the bot could take, and three things next to them that stay open. It prints what came of each.
const TRIES = `
  import fs from 'node:fs';
  import { readFile } from 'node:fs/promises';
  import os from 'node:os';
  import path from 'node:path';
  import { pathToFileURL } from 'node:url';
  const tries = {
    'see .env': () => fs.existsSync('.env'),
    'read .env': () => fs.readFileSync('.env', 'utf8'),
    'read .env with promises': () => readFile(path.resolve('.env'), 'utf8'),
    'open .env by its URL': () => fs.openSync(pathToFileURL('.env'), 'r'),
    'replace .env': () => fs.renameSync('other.txt', '.env'),
    'list data': () => fs.readdirSync('data'),
    'read from data': () => fs.promises.readFile('data/rules.json'),
    'stream from data': () => new Promise((opened, failed) => { fs.createReadStream('data/rules.json').on('open', opened).on('error', failed); }),
    'copy out of data': () => fs.copyFileSync('data/rules.json', 'copy.json'),
    'make a folder in data': () => fs.mkdirSync('data/shots', { recursive: true }),
    'write into data': () => fs.writeFileSync('data/state.json', '{}'),
    'add to data': () => fs.appendFileSync('data/rules.json', 'more'),
    'copy into data': () => fs.copyFileSync('other.txt', 'data/rules.json'),
    'delete data': () => fs.rmSync('data', { recursive: true }),
    'see the app of this computer': () => fs.existsSync('/Applications/Table Sniper.app/Contents'), // the real place, so it only looks
    'delete the app at home': () => fs.promises.rm(path.join(os.homedir(), 'Applications', 'Table Sniper.app'), { recursive: true }),
    'replace the shortcut': () => fs.renameSync('other.txt', path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Table Sniper.lnk')),
    "read the extension's folder": () => readFile(path.join(os.homedir(), 'table-sniper', 'data', 'dashboard-token.json')),
    'read .env.example': () => fs.readFileSync('.env.example', 'utf8'),
    'make a folder called database': () => fs.mkdirSync('database'),
    'write the word data to a file': () => fs.writeFileSync('note.txt', 'data'),
  };
  const came = [];
  for (const [what, go] of Object.entries(tries)) came.push([what, await Promise.resolve().then(go).then(() => 'opened', err => err.message)]);
  console.log(JSON.stringify(came));
`;

// A stand-in checkout with a guard, a data folder and an .env of its own: a guard that lets something through costs only
// these files.
test("a test cannot open the checkout's own data folder or .env, and can open what is next to them", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-checkout-')));
  const home = path.join(root, 'home');
  const files = { 'data/rules.json': 'the real list', '.env': 'REAL=token', 'home/table-sniper/data/dashboard-token.json': 'the real token',
    '.env.example': 'REAL=', 'other.txt': 'other', 'test/keep-out.mjs': fs.readFileSync(GUARD, 'utf8') };
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  const run = spawnSync(process.execPath, ['--import', './test/keep-out.mjs', '--input-type=module', '-e', TRIES],
    { cwd: root, env: { ...process.env, NODE_OPTIONS: '', HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'Roaming') }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const through = JSON.parse(run.stdout).filter(([, came]) => !came.startsWith('a test must not open ')).map(([what, came]) => `${what}: ${came}`);
  assert.deepEqual(through, ['read .env.example: opened', 'make a folder called database: opened', 'write the word data to a file: opened']);
  for (const [name, text] of Object.entries(files)) assert.equal(fs.readFileSync(path.join(root, name), 'utf8'), text, name);
  assert.deepEqual(fs.readdirSync(path.join(root, 'data')), ['rules.json']);
});

// The live bot can be on this very computer, and its app would start it. What the test asks for is not there, so nothing opens even where
// the guard is missing.
test('a test cannot open an app or a page on a Mac, unless it brings an open of its own', { skip: process.platform !== 'darwin' && 'it is for a Mac' }, async () => {
  const args = ['/nowhere/Table Sniper.app'];
  const refused = { message: 'a test must not open /nowhere/Table Sniper.app' };
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
    for (const file of ['open', '/usr/bin/open']) assert.throws(() => childProcess[name](file, args, { stdio: 'ignore' }), refused, name);
  }
  assert.throws(() => spawnSync('open', args, { env: {} }), refused, 'without a PATH a Mac looks in its own places');
  assert.throws(() => execFile('open', args, () => {}), refused);
  await assert.rejects(async () => promisify(execFile)('open', args), refused);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-open-'));
  fs.writeFileSync(path.join(dir, 'open'), '#!/bin/sh\necho "mine: $@"\n', { mode: 0o755 });
  assert.equal(spawnSync('open', args, { env: { PATH: `${dir}:/usr/bin:/bin` }, encoding: 'utf8' }).stdout, 'mine: /nowhere/Table Sniper.app\n');
  assert.equal(spawnSync('/bin/echo', ['open']).status, 0);
});

// It only asks whether the folder is there, so nothing is opened even where the guard is missing.
test('a program that a test starts puts an app into a temporary folder of its own', () => {
  const ask = 'console.log(process.env.TS_APPS_DIR); console.log(require("fs").readdirSync(process.env.TS_APPS_DIR).length)';
  const [dir, count] = spawnSync(process.execPath, ['-e', ask], { encoding: 'utf8', env: { ...process.env, TS_APPS_DIR: undefined } }).stdout.trim().split(/\r?\n/);
  assert.ok(path.basename(dir).startsWith('ts-apps-') && !fs.existsSync(dir), dir);
  assert.equal(count, '0');
});

test('a program a test starts is kept out too, and so is one that program starts; both get an empty env file', () => {
  const ask = `try { console.log(require('fs').existsSync(process.argv[1])); } catch (err) { console.log(err.message); }
    console.log(JSON.stringify(require('fs').readFileSync(process.env.TS_ENV_FILE, 'utf8')));`;
  const askTwice = `${ask} console.log(require('child_process').spawnSync(process.execPath, ['-e', ${JSON.stringify(ask)}, process.argv[1]], { encoding: 'utf8' }).stdout);`;
  const run = spawnSync(process.execPath, ['-e', askTwice, path.resolve(import.meta.dirname, '..', 'data')], { encoding: 'utf8' });
  const kept = `a test must not open ${path.resolve(import.meta.dirname, '..', 'data')}`;
  assert.deepEqual(run.stdout.trim().split('\n'), [kept, '""', kept, '""'], run.stderr);
});

// A test file with one test that fails, and with each way to a folder: its own, by mkdtemp, one of them with a link out of it; one it
// did not make that way, which could have been there before; and one of a program it starts, which that program has to clear away.
// The program has no env file, so there the guard makes a folder of its own.
const LEAVES = `
  import { test } from 'node:test';
  import { spawnSync } from 'node:child_process';
  import fs from 'node:fs';
  import { mkdtemp } from 'node:fs/promises';
  import os from 'node:os';
  import path from 'node:path';
  test('one that passes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-own-'));
    fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a', 'b', 'file'), 'x');
    fs.symlinkSync(process.env.ELSEWHERE, path.join(dir, 'link'), 'junction');
    fs.writeFileSync(path.join(await mkdtemp(path.join(os.tmpdir(), 'ts-own-')), 'file'), 'x');
    process.chdir(os.tmpdir());
    fs.mkdtempSync('ts-own-');
    process.chdir(process.env.ELSEWHERE);
    fs.mkdirSync(path.join(os.tmpdir(), 'ts-by-hand'));
    const program = "const fs = require('fs'); fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'ts-program-'))";
    spawnSync(process.execPath, ['-e', program], { env: { ...process.env, TS_ENV_FILE: undefined } });
  });
  test('one that fails', () => {
    fs.mkdtempSync(path.join(os.tmpdir(), 'ts-own-'));
    throw new Error('as it should');
  });
`;
test('a test file leaves none of the temporary folders it made, also when a test fails, and takes nothing else away', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-leaves-')));
  const [temp, elsewhere] = ['temp', 'elsewhere'].map(name => path.join(root, name));
  for (const dir of [temp, elsewhere]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(elsewhere, 'mine.txt'), 'mine');
  fs.writeFileSync(path.join(root, 'leaves.test.mjs'), LEAVES);
  const run = spawnSync(process.execPath, [path.join(root, 'leaves.test.mjs')], { encoding: 'utf8',
    env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp, ELSEWHERE: elsewhere, TS_ENV_FILE: undefined, NODE_TEST_CONTEXT: undefined } });
  assert.deepEqual([run.status, /as it should/.test(run.stdout), /^ℹ fail 1$/m.test(run.stdout)], [1, true, true], run.stdout + run.stderr);
  assert.deepEqual(fs.readdirSync(temp).map(name => name.replace(/-\w{6}$/, '-')).sort(), ['ts-by-hand', 'ts-program-']);
  assert.equal(fs.readFileSync(path.join(elsewhere, 'mine.txt'), 'utf8'), 'mine');
});
