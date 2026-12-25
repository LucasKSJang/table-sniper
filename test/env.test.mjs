import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, ranAsProgram, loadEnv, loadSettings, resolveSetting, canKeepFiles, cdpPort, chromeProfile, dashboardPort, settingProblem } from '../src/env.mjs';
import { dataDir } from '../src/store.mjs';

// Sets this process's environment for one test and puts it back after; undefined takes a variable out.
function setEnv(t, vars) {
  const before = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
  const apply = values => {
    for (const [k, v] of Object.entries(values)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  t.after(() => apply(before));
  apply(vars);
}

// A folder that stands in for the repo's root, with an .env of its own.
function rootWithEnv(text) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-settings-'));
  fs.writeFileSync(path.join(root, '.env'), text);
  return root;
}

test('the program check holds from a symlinked folder, and not for another file', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-link-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'real'));
  fs.writeFileSync(path.join(dir, 'real', 'a.mjs'), '');
  fs.writeFileSync(path.join(dir, 'real', 'b.mjs'), '');
  fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'link'), 'junction');
  const url = pathToFileURL(fs.realpathSync(path.join(dir, 'real', 'a.mjs'))).href;
  assert.equal(ranAsProgram(url, path.join(dir, 'link', 'a.mjs')), true);
  assert.equal(ranAsProgram(url, path.join(dir, 'link', 'b.mjs')), false);
  assert.equal(ranAsProgram(url, undefined), false);
});

test('loadSettings lets process.env win over .env', t => {
  const root = rootWithEnv('TS_CDP_PORT=9300\n');
  setEnv(t, { TS_ENV_FILE: undefined, TS_CDP_PORT: undefined });
  assert.equal(loadSettings(root).TS_CDP_PORT, '9300');
  process.env.TS_CDP_PORT = '9301';
  assert.equal(loadSettings(root).TS_CDP_PORT, '9301');
});

test("loadSettings reads the file TS_ENV_FILE names in place of the root's .env", t => {
  const root = rootWithEnv('TS_CDP_PORT=9300\n');
  const file = path.join(root, 'test.env');
  fs.writeFileSync(file, 'TS_DASHBOARD_PORT=8700\n');
  setEnv(t, { TS_ENV_FILE: file, TS_CDP_PORT: undefined, TS_DASHBOARD_PORT: undefined });
  const settings = loadSettings(root);
  assert.equal(settings.TS_DASHBOARD_PORT, '8700');
  assert.equal(settings.TS_CDP_PORT, undefined);
});

test('a value in quotes means what is inside them', () => {
  const root = rootWithEnv([
    'DOUBLE="9287"',
    "SINGLE='9287'",
    'SPACES="~/my bot data"',
    'PADDED = " a "  ',
    'EMPTY=""',
    `TWICE='"a"'`,
    'INSIDE=my "bot" data',
    'ONLY_FIRST="9287',
    'ONLY_LAST=9287"',
    `MIXED="9287'`,
    'ONE="',
  ].join('\n'));
  assert.deepEqual(loadEnv(path.join(root, '.env')), {
    DOUBLE: '9287', SINGLE: '9287', SPACES: '~/my bot data', PADDED: ' a ', EMPTY: '', TWICE: '"a"',
    INSIDE: 'my "bot" data', ONLY_FIRST: '"9287', ONLY_LAST: '9287"', MIXED: `"9287'`, ONE: '"',
  });
});

test('quotes around a setting change neither the folder nor the port it names', () => {
  const settings = loadEnv(path.join(rootWithEnv('TS_DATA_DIR="~/my bot data"\nTS_CDP_PORT=\'9287\'\nTS_CHROME_PROFILE=""\n'), '.env'));
  assert.equal(dataDir(settings), path.join(os.homedir(), 'my bot data'));
  assert.equal(cdpPort(settings), 9287);
  assert.equal(chromeProfile(settings), path.join(ROOT, 'chrome-profile'));
});

test('resolves a relative TS_DATA_DIR against the repo root and expands ~', t => {
  // Run from another folder: npm test starts in the repo root, where the wrong answer would be the right one.
  const cwd = process.cwd();
  t.after(() => process.chdir(cwd));
  process.chdir(os.tmpdir());
  assert.equal(ROOT, path.resolve(import.meta.dirname, '..'));
  assert.equal(dataDir({ TS_DATA_DIR: '../d' }), path.resolve(ROOT, '../d'));
  assert.equal(dataDir({ TS_DATA_DIR: '~/d' }), path.join(os.homedir(), 'd'));
  assert.equal(dataDir({}), path.join(ROOT, 'data'));
  const absolute = path.join(os.tmpdir(), 'd');
  assert.equal(dataDir({ TS_DATA_DIR: absolute }), absolute);
});

test('~ alone is the home folder, and ~\\ works like ~/', () => {
  assert.equal(resolveSetting('~'), os.homedir());
  assert.equal(resolveSetting('~\\d'), path.join(os.homedir(), 'd'));
  assert.equal(resolveSetting('~d'), path.join(ROOT, '~d')); // a folder of that name
});

test('cdpPort reads TS_CDP_PORT, defaults to 9286, refuses junk', () => {
  assert.equal(cdpPort({}), 9286);
  assert.equal(cdpPort({ TS_CDP_PORT: '9287' }), 9287);
  assert.equal(cdpPort({ TS_CDP_PORT: '1024' }), 1024);
  assert.equal(cdpPort({ TS_CDP_PORT: '65535' }), 65535);
  for (const junk of ['80', '1023', '65536', '70000', 'abc', '9286.5']) {
    assert.throws(() => cdpPort({ TS_CDP_PORT: junk }), { message: 'TS_CDP_PORT must be a port number from 1024 to 65535' }, junk);
  }
});

test('dashboardPort reads TS_DASHBOARD_PORT, defaults to 8686, refuses junk by its name', () => {
  assert.deepEqual([{}, { TS_DASHBOARD_PORT: '' }, { TS_DASHBOARD_PORT: '8700' }, { TS_DASHBOARD_PORT: '8700 ' }].map(dashboardPort), [8686, 8686, 8700, 8700]);
  for (const junk of ['0', '80', '65536', 'abc', '8686.5']) {
    assert.throws(() => dashboardPort({ TS_DASHBOARD_PORT: junk }), { message: 'TS_DASHBOARD_PORT must be a port number from 1024 to 65535' }, junk);
  }
});

// The supervisor says it on the phone, so it must be the sentence the bot itself stopped with: main asks for the dashboard's port first.
test('settingProblem gives the sentence the bot stops with, or nothing', () => {
  assert.equal(settingProblem({}), null);
  assert.equal(settingProblem({ TS_CDP_PORT: '9287', TS_DASHBOARD_PORT: '8700' }), null);
  assert.equal(settingProblem({ TS_CDP_PORT: '928' }), 'TS_CDP_PORT must be a port number from 1024 to 65535');
  assert.equal(settingProblem({ TS_CDP_PORT: '928', TS_DASHBOARD_PORT: 'abc' }), 'TS_DASHBOARD_PORT must be a port number from 1024 to 65535');
});

// With one number for both, Chrome took the dashboard's port, and the bot said that it was already running.
test('the two ports must be different, whichever of them is set', () => {
  for (const [env, port] of [[{ TS_CDP_PORT: '8686' }, 8686], [{ TS_DASHBOARD_PORT: '9286' }, 9286], [{ TS_CDP_PORT: '8700', TS_DASHBOARD_PORT: '8700 ' }, 8700]]) {
    const message = `TS_DASHBOARD_PORT and TS_CDP_PORT must be different, and both are ${port}`;
    assert.equal(settingProblem(env), message);
    assert.throws(() => cdpPort(env), { message }); // all that the start script asks for
  }
  assert.equal(cdpPort({ TS_DASHBOARD_PORT: 'abc' }), 9286, 'the bot says what is wrong with that one, and tells the phone');
});

// On Windows a disk that is not connected is a letter that no disk has.
const onNoDisk = () => `${[...'QRSTUVWXYZ'].find(letter => !fs.existsSync(`${letter}:\\`))}:\\table-sniper`;

// The setup writes nothing before the last yes, so it cannot find out as the bot does, by making the folder. Both must come to the same
// verdict.
test('canKeepFiles comes to the verdict of the bot, and makes nothing', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-keep-'));
  const [file, half, there, closed, noEntry, link] = ['a-file', 'half', 'there', 'closed', 'no-entry', 'link'].map(name => path.join(dir, name));
  t.after(() => { for (const f of [closed, noEntry]) fs.chmodSync(f, 0o700); fs.rmSync(dir, { recursive: true, force: true }); });
  for (const folder of [half, path.join(there, 'shots'), path.join(closed, 'shots'), path.join(noEntry, 'shots')]) fs.mkdirSync(folder, { recursive: true });
  for (const f of [file, path.join(half, 'shots')]) fs.writeFileSync(f, '');
  const refused = [file, path.join(file, 'data'), half];
  if (process.platform === 'win32') {
    refused.push(onNoDisk());
  } else {
    fs.symlinkSync(path.join(dir, 'away'), link); // to a disk that is not connected, say
    fs.chmodSync(closed, 0o500);
    fs.chmodSync(noEntry, 0o600);
    refused.push(link, path.join(link, 'data'));
    if (process.getuid() !== 0) refused.push(closed, path.join(closed, 'data'), noEntry, path.join(noEntry, 'data'));
  }
  const usable = [dir, there, path.join(dir, 'made'), path.join(dir, 'made', 'data')];
  const inside = () => fs.readdirSync(dir).flatMap(name => { try { return [name, ...fs.readdirSync(path.join(dir, name))]; } catch { return [name]; } });
  const before = inside();
  const verdicts = [...refused, ...usable].map(folder => [folder, canKeepFiles(folder)]);
  assert.deepEqual(verdicts, [...refused.map(folder => [folder, false]), ...usable.map(folder => [folder, true])]);
  assert.deepEqual(inside(), before);
  assert.deepEqual([...refused, ...usable].map(folder => [folder, settingProblem({ TS_DATA_DIR: folder }) === null]), verdicts);
});

// Without this the bot crashed ten times over a disk that was not connected. The bot's own folder is no setting, so trouble
// with that one is no setting's fault.
test('settingProblem names a data folder in which the bot cannot keep its files', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-env-'));
  const [file, half, closed, noEntry, made] = ['a-file', 'half', 'closed', 'no-entry', 'made'].map(name => path.join(dir, name));
  t.after(() => { for (const f of [closed, noEntry]) fs.chmodSync(f, 0o700); fs.rmSync(dir, { recursive: true, force: true }); });
  for (const folder of [half, path.join(closed, 'shots'), path.join(noEntry, 'shots')]) fs.mkdirSync(folder, { recursive: true });
  for (const f of [file, path.join(half, 'shots')]) fs.writeFileSync(f, '');
  fs.chmodSync(closed, 0o500);
  fs.chmodSync(noEntry, 0o600); // as .env.example asks for the file, not for the folder
  const refused = [file, path.join(file, 'data'), half];
  // A disk that is not connected is a place like closed on a Mac, where nobody but the system makes a folder in /Volumes.
  if (process.platform === 'win32') refused.push(onNoDisk());
  else if (process.getuid() !== 0) refused.push(closed, path.join(closed, 'data'), noEntry);
  const sentence = folder => `TS_DATA_DIR names ${folder}, and the bot cannot keep its files there`;
  for (const folder of refused) assert.equal(settingProblem({ TS_DATA_DIR: folder }), sentence(folder));
  assert.equal(settingProblem({ TS_DATA_DIR: path.relative(ROOT, file), TS_CDP_PORT: '928' }), sentence(file), 'the whole path, and first, as main asks');
  assert.equal(settingProblem({ TS_DATA_DIR: path.join(made, 'data') }), null, 'one that is not there yet is made');
  assert.equal(settingProblem({ TS_DATA_DIR: '' }), null);
  assert.equal(fs.existsSync(path.join(ROOT, 'shots')), false);
});

test("chromeProfile defaults to the repo's chrome-profile", () => {
  assert.equal(chromeProfile({}), path.join(ROOT, 'chrome-profile'));
  assert.equal(chromeProfile({ TS_CHROME_PROFILE: '~/bot profile' }), path.join(os.homedir(), 'bot profile'));
  const root = path.join(os.tmpdir(), 'elsewhere');
  assert.equal(chromeProfile({}, root), path.join(root, 'chrome-profile'));
  assert.equal(chromeProfile({ TS_CHROME_PROFILE: 'profiles/bot' }, root), path.join(root, 'profiles', 'bot'));
});

test('a setting left empty in .env keeps its default', () => {
  assert.equal(dataDir({ TS_DATA_DIR: '' }), path.join(ROOT, 'data'));
  assert.equal(cdpPort({ TS_CDP_PORT: '' }), 9286);
  assert.equal(chromeProfile({ TS_CHROME_PROFILE: '' }), path.join(ROOT, 'chrome-profile'));
});

// Without these, someone who moves the folder finds a list they never made, and Claude Desktop no bot.
test('.env.example says what moving the data folder takes', () => {
  const text = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8').replaceAll('\n# ', ' ');
  const about = /The folder for your restaurant list.*? TS_DATA_DIR=data/.exec(text)?.[0];
  assert.match(about, /starts a new list in an empty folder and does not move the old one, so move the folder's files/);
  assert.match(about, /Claude Desktop extension has a setting of its own for this folder/);
});

// It is the first thing someone sees who sets the bot up by hand, and .env then holds a token that others could read.
test('.env.example begins with the easy way, and with what .env needs from someone who makes it by hand', () => {
  const [first, ...more] = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8').split('\n\n')[0].split('\n');
  assert.match(first, /npm run setup .* writes \.env for you/);
  const byHand = more.join(' ').replaceAll('# ', '');
  for (const text of ['copy this file to .env', 'holds secrets', 'never share it or commit it', 'chmod 600 .env']) assert.ok(byHand.includes(text), text);
});
