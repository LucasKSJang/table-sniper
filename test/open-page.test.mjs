import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../src/env.mjs';
import { EXIT_ALREADY_RUNNING } from '../src/main.mjs';
import { isRunning, openPage } from '../src/open-page.mjs';
import { showRunning, waitForBot } from '../scripts/open-dashboard.mjs';

const URL = 'http://127.0.0.1:8686';
const CHROME = '/Applications/Google Chrome.app';

// Opens the page on a computer whose everyday browser is this one; browser null: the question itself fails. Gives back what was run
// after that question, and the answer.
async function opened(platform, browser, { fails = false } = {}) {
  const ran = [];
  const ok = await openPage(URL, { platform, run: async (file, args) => {
    if (file === 'osascript') {
      if (browser === null) throw new Error('no answer');
      return `${browser}\n`;
    }
    ran.push([file, ...args]);
    if (fails) throw new Error('no browser');
    return '';
  } });
  return { ran, ok };
}

// The bot's Chrome is a second Google Chrome next to the everyday one. "open" alone gives an address to either of the two, and in
// the bot's own the dashboard would sit between the tabs the bot works in.
test("on a Mac whose browser is Chrome, the page goes to the everyday Chrome and not to the bot's", async () => {
  assert.deepEqual(await opened('darwin', CHROME), { ran: [['open', '-na', CHROME, '--args', URL]], ok: true });
});

test('on a Mac with any other browser, or when nobody knows which, the page is simply opened', async () => {
  for (const browser of ['/Applications/Safari.app', '/Applications/Google Chrome Beta.app', '', null]) {
    assert.deepEqual(await opened('darwin', browser), { ran: [['open', URL]], ok: true }, String(browser));
  }
});

test('on Windows the page goes to the everyday browser', async () => {
  assert.deepEqual(await opened('win32'), { ran: [['rundll32.exe', 'url.dll,FileProtocolHandler', URL]], ok: true });
});

test('a browser that does not open is no reason for the bot to stop', async () => {
  for (const platform of ['darwin', 'win32']) assert.equal((await opened(platform, CHROME, { fails: true })).ok, false, platform);
});

async function serve(t, answer) {
  const server = http.createServer(answer);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return server.address().port;
}
const PAGE = fs.readFileSync(path.join(ROOT, 'src', 'dashboard', 'index.html'), 'utf8');
const dashboard = t => serve(t, (req, res) => res.end(PAGE));

test('the bot runs when its own page is at the port, and nothing else counts for it', { timeout: 20_000 }, async t => {
  assert.equal(await isRunning(await dashboard(t)), true);
  assert.equal(await isRunning(await serve(t, (req, res) => res.end('<title>Another program</title>'))), false);
  assert.equal(await isRunning(await serve(t, (req, res) => { res.statusCode = 500; res.end(PAGE); })), false);
  assert.equal(await isRunning(await serve(t, () => {}), { ms: 200 }), false, 'a program that never answers');
  const closed = http.createServer();
  closed.listen(0, '127.0.0.1');
  await once(closed, 'listening');
  const { port } = closed.address();
  await new Promise(resolve => closed.close(resolve));
  assert.equal(await isRunning(port), false, 'nobody there');
});

// The bot's Chrome comes first: its window opens in front, and the dashboard should be what the person sees.
test("for a running bot its Chrome is started again if it was closed, and then the dashboard opens", async t => {
  const did = [];
  const act = { startChrome: () => did.push('Chrome'), openPage: async url => { did.push(url); return true; } };
  const port = await dashboard(t);
  assert.equal(await showRunning(port, act), true);
  assert.deepEqual(did, ['Chrome', `http://127.0.0.1:${port}`]);
});

test('without a running bot nothing is opened', async t => {
  const did = [];
  const act = { startChrome: () => did.push('Chrome'), openPage: async url => { did.push(url); return true; } };
  assert.equal(await showRunning(await serve(t, (req, res) => res.end('something else')), act), false);
  assert.deepEqual(did, []);
});

// While the app waits, a Mac does not start it again. So it waits no longer than the bot needs: after that, a click has work to do.
test('the app waits until the bot runs, and not for ever', { timeout: 20_000 }, async t => {
  const wait = async (port, ms) => { const from = Date.now(); await waitForBot(port, { ms, page: 0 }); return Date.now() - from; };
  let answers = 0;
  const port = await serve(t, (req, res) => { answers += 1; res.statusCode = answers < 3 ? 503 : 200; res.end(PAGE); });
  assert.ok(await wait(port, 15_000) < 5000);
  assert.equal(answers, 3);
  const other = await serve(t, (req, res) => res.end('something else'));
  const took = await wait(other, 600);
  assert.ok(took >= 600 && took < 5000, String(took));
});

// The program itself, on a Mac: only there can a test put its own "open" in front of the real one.
const MAC = { skip: process.platform !== 'darwin' && 'it needs the open command of a Mac', timeout: 20_000 };
function macWith(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-open-'));
  const log = path.join(dir, 'opened.txt');
  for (const [name, text] of [['open', `echo "$@" >> '${log}'`], ['osascript', `echo '${CHROME}'`]]) {
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  }
  return { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, opened: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '') };
}

test('open-dashboard.mjs ends with 0 once the dashboard is open, and with 1 and no words when no bot answers', MAC, async t => {
  const mac = macWith(t);
  const bot = await dashboard(t);
  const chrome = await serve(t, (req, res) => res.end('{}')); // the bot's own Chrome, which is open
  const run = async (env, ...args) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'open-dashboard.mjs'), ...args], { env: { ...mac.env, ...env } });
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', text => { said += text; });
    const [code] = await once(child, 'close');
    return [code, said];
  };
  assert.deepEqual(await run({ TS_DASHBOARD_PORT: String(chrome), TS_CDP_PORT: '19286' }), [1, '']);
  assert.deepEqual(await run({ TS_DASHBOARD_PORT: 'no port' }), [1, ''], 'the bot itself says what is wrong with a setting');
  assert.equal(mac.opened(), '');
  assert.deepEqual(await run({ TS_DASHBOARD_PORT: String(bot) }, '--wait'), [0, '']);
  assert.equal(mac.opened(), '', 'it only waits: the bot opens the page');
  assert.deepEqual(await run({ TS_DASHBOARD_PORT: String(bot), TS_CDP_PORT: String(chrome) }), [0, '']);
  assert.equal(mac.opened(), `-na ${CHROME} --args http://127.0.0.1:${bot}\n`);
});

function startBot(t, mac, args, port) {
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'main.mjs'), '--fake', ...args],
    { env: { ...mac.env, TS_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ts-open-')), TS_DASHBOARD_PORT: String(port) } });
  t.after(() => child.kill('SIGKILL'));
  const bot = { child, said: '', ended: once(child, 'close').then(([code]) => code) };
  for (const stream of [child.stdout, child.stderr]) stream.on('data', text => { bot.said += text; });
  return bot;
}
async function waitFor(isSo, bot) {
  while (!isSo()) {
    assert.equal(bot.child.exitCode, null, bot.said);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test('a bot started with --open shows its dashboard by itself, and one started without it does not', MAC, async t => {
  const mac = macWith(t);
  for (const args of [[], ['--open']]) {
    const port = 19_000 + Math.floor(Math.random() * 1000);
    const bot = startBot(t, mac, args, port);
    await waitFor(() => bot.said.includes('dashboard: '), bot);
    if (args.length) await waitFor(mac.opened, bot);
    else await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(mac.opened(), args.length ? `-na ${CHROME} --args http://127.0.0.1:${port}\n` : '');
    bot.child.kill('SIGKILL');
  }
});

// The app asks first whether a bot runs. Where it cannot ask, because its Node is gone, or asks too early, it starts another one.
test('a bot started with --open while another one runs shows the dashboard of that one, and ends', MAC, async t => {
  const mac = macWith(t);
  const port = await dashboard(t);
  assert.equal(await startBot(t, mac, [], port).ended, EXIT_ALREADY_RUNNING);
  assert.equal(await startBot(t, mac, ['--open'], await serve(t, (req, res) => res.end('another program'))).ended, EXIT_ALREADY_RUNNING);
  assert.equal(mac.opened(), '');
  assert.equal(await startBot(t, mac, ['--open'], port).ended, EXIT_ALREADY_RUNNING);
  assert.equal(mac.opened(), `-na ${CHROME} --args http://127.0.0.1:${port}\n`);
});

test('the Mac says which browser is the everyday one', MAC, () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'open-page.mjs'), 'utf8').match(/const EVERYDAY_BROWSER = '(.*)';/)[1];
  const { status, stdout } = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', source], { encoding: 'utf8' });
  assert.equal(status, 0);
  assert.match(stdout, /^\/.+\.app\n$/);
});
