import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { loadEnv } from '../src/main.mjs';
import { createStore } from '../src/store.mjs';
import { zonedParts } from '../src/time.mjs';
import { EIGHTYSIX, PRESETS, seededDir } from './rules-fixtures.mjs';
import { CHANNEL_ENV_KEYS } from '../src/channels/index.mjs';

const MAIN = fileURLToPath(new URL('../src/main.mjs', import.meta.url));
const PORT = 18000 + Math.floor(Math.random() * 1000);

// No bot started here sends a real alert. keep-out.mjs put an empty TS_ENV_FILE in process.env, so none reads the checkout's
// .env, and every channel key is blanked, in case the shell that runs the tests holds a real one.
const BLANK_CHANNELS = Object.fromEntries(CHANNEL_ENV_KEYS.map(k => [k, '']));

function startMain(dataDir, extraEnv = {}, args = [MAIN, '--fake']) {
  const bot = spawn(process.execPath, args, {
    env: { ...process.env, TS_DATA_DIR: dataDir, TS_DASHBOARD_PORT: String(PORT), ...BLANK_CHANNELS, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  bot.said = ''; // why it stopped, if it does
  bot.stderr.on('data', c => { bot.said += c; });
  return bot;
}

function get(p, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: p, headers }, res => {
      let d = '';
      res.on('data', c => { d += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: d, headers: res.headers }));
    }).on('error', reject);
  });
}

// A write to the dashboard with no Origin header, as the Claude Desktop extension sends it.
const post = (p, body, headers) => write('POST', p, body, headers);
function write(method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: { 'content-type': 'application/json', ...headers } }, res => {
      let d = '';
      res.on('data', c => { d += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function waitForDashboard(bot) {
  for (let i = 0; i < 100 && bot.exitCode === null; i++) {
    try { const r = await get('/'); if (r.status === 200) return r; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(bot.exitCode === null ? 'dashboard never came up' : `the bot stopped: ${bot.said}`);
}

test('loadEnv reads KEY=value lines and ignores comments and junk', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-env-')), '.env');
  fs.writeFileSync(f, '# comment\nTELEGRAM_BOT_TOKEN=abc:def\r\nTELEGRAM_CHAT_ID = 42\n\nBROKEN\n');
  assert.deepEqual(loadEnv(f), { TELEGRAM_BOT_TOKEN: 'abc:def', TELEGRAM_CHAT_ID: '42' });
  assert.deepEqual(loadEnv(`${f}.missing`), {});
});

// Every restaurant in rules.json gets a machine.
test('fake mode serves the dashboard for every restaurant, and a second instance exits with code 2', async () => {
  const dir = seededDir('ts-main-');
  const seed = createStore(dir);
  const r = seed.readRules();
  r.restaurants.push({ ...structuredClone(PRESETS.carbone), enabled: true });
  assert.equal(seed.writeRules(r, 'dashboard').ok, true);
  const first = startMain(dir);
  try {
    const page = await waitForDashboard(first);
    const token = /const TOKEN = '([0-9a-f]+)'/.exec(page.body)[1];
    const st = JSON.parse((await get('/api/status', { 'x-dashboard-token': token })).body);
    assert.deepEqual(st.map(s => s.id), ['eightysix', 'carbone']);
    for (const s of st) assert.ok(['starting', 'idle', 'watching', 'watching_fast'].includes(s.phase), s.phase);
    // The Claude Desktop extension finds the bot by its token file, which only the user can read. The token is
    // compared, never printed.
    const tokenFile = path.join(dir, 'dashboard-token.json');
    const text = fs.readFileSync(tokenFile, 'utf8');
    let saved;
    try { saved = JSON.parse(text); } catch { assert.fail('the token file is not JSON'); } // a parse error would quote the token
    assert.deepEqual(Object.keys(saved), ['url', 'token']);
    assert.equal(saved.url, `http://127.0.0.1:${PORT}`);
    assert.ok(saved.token === token, 'the token file holds the token of the page');
    assert.ok(text.endsWith('"}\n'), 'the token file is one line of JSON and a newline');
    if (process.platform !== 'win32') assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
    // A catalog restaurant is added with no Chrome, from a request with the token and no Origin.
    const added = await post('/api/restaurants', { link: 'https://resy.com/cities/new-york-ny/venues/lilia' }, { 'x-dashboard-token': token });
    assert.equal(added.status, 201);
    assert.equal(JSON.parse(added.body).restaurant.id, 'lilia');
    const written = fs.readFileSync(tokenFile);
    const second = startMain(dir);
    const code = await new Promise(res => second.on('exit', res));
    assert.equal(code, 2);
    assert.ok(fs.readFileSync(tokenFile).equals(written), 'the refused second start left the token file alone');
  } finally {
    // On a Mac the killed bot frees the port a moment later: the next test listens on it (it failed 2 runs in 3).
    const gone = first.exitCode === null && first.signalCode === null ? new Promise(res => first.once('exit', res)) : null;
    first.kill();
    await gone;
  }
});

test('fake mode runs with an empty list', async () => {
  const dir = seededDir('ts-main-', { version: 2, pauses: [], restaurants: [] });
  const bot = startMain(dir);
  let stderr = '';
  bot.stderr.on('data', c => { stderr += c; });
  try {
    const page = await waitForDashboard(bot);
    const token = /const TOKEN = '([0-9a-f]+)'/.exec(page.body)[1];
    assert.deepEqual(JSON.parse((await get('/api/status', { 'x-dashboard-token': token })).body), []);
    assert.equal(JSON.parse((await get('/api/board', { 'x-dashboard-token': token })).body).rosterCount, 0);
    await new Promise(r => setTimeout(r, 3000));
    assert.equal(bot.exitCode, null, `the bot exited: ${stderr}`);
    const events = fs.existsSync(path.join(dir, 'events.jsonl')) ? fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8') : '';
    assert.ok(!events.includes('tick_error'), events);
    assert.ok(!/error/i.test(stderr), stderr);
  } finally {
    const gone = bot.exitCode === null && bot.signalCode === null ? new Promise(res => bot.once('exit', res)) : null;
    bot.kill();
    await gone;
  }
});

// The zone is read once, at start.
test('the bot takes its time zone from rules.json at start and keeps it until the next start', async () => {
  const dir = seededDir('ts-main-tz-');
  const seed = createStore(dir);
  assert.equal(seed.writeRules({ ...seed.readRules(), timeZone: 'Asia/Tokyo' }, 'dashboard').ok, true);
  const bot = startMain(dir);
  try {
    const page = await waitForDashboard(bot);
    assert.match(page.body, /const TIME_ZONE = 'Asia\/Tokyo';/);
    assert.match(page.body, /All times are Tokyo time/);
    assert.equal(seed.writeRules({ ...seed.readRules(), timeZone: 'Europe/London' }, 'dashboard').ok, true);
    assert.match((await get('/')).body, /const TIME_ZONE = 'Asia\/Tokyo';/);
    // A catalog restaurant added now is scheduled in Tokyo too, so it gets none of the catalog's New York release times,
    // though the rules saved meanwhile name no zone, which is New York.
    const saved = seed.readRules();
    delete saved.timeZone;
    assert.equal(seed.writeRules(saved, 'dashboard').ok, true);
    const token = /const TOKEN = '([0-9a-f]+)'/.exec(page.body)[1];
    const added = await post('/api/restaurants', { link: 'https://www.doordash.com/reservations/r/450wbroadway' }, { 'x-dashboard-token': token });
    assert.equal(added.status, 201);
    const { schedule } = JSON.parse(added.body).restaurant;
    assert.deepEqual([schedule.fastWindows, schedule.fastOffsetsDays], [[], []]);
  } finally {
    // As in the test above: wait until the killed bot frees the port.
    const gone = bot.exitCode === null && bot.signalCode === null ? new Promise(res => bot.once('exit', res)) : null;
    bot.kill();
    await gone;
  }
});

// Anonymous watching and the slot's link reach the live wiring.
import { delegating, attachDoorDash } from '../src/main.mjs';

// A stand-in for the bot's one link to its Chrome (browser.mjs createChromeLink, 2026-12-12): the connection,
// the tabs it opened in the watch window and in the normal window, and the connections an attach dropped.
function linkTo(browser, { watchTab = () => ({ on: () => {}, url: () => 'about:blank', close: async () => {} }),
  normalTab = ({ context }) => context.newPage() } = {}) {
  const link = { watchTabs: [], normalTabs: [], dropped: [],
    inNormalContext: async ({ page }) => !page.foreign, // a tab marked foreign is another connection's
    browser: async () => browser,
    drop: b => { link.dropped.push(b); },
    watchTab: async b => { assert.equal(b, browser); const t = await watchTab(); link.watchTabs.push(t); return t; },
    normalTab: async o => { assert.equal(o.browser, browser); const t = await normalTab(o); link.normalTabs.push(t); return t; },
  };
  return link;
}

test('the forwarding adapter exposes slotLink and fails clearly while Chrome is down', () => {
  const ref = { current: null };
  const a = delegating(ref);
  assert.throws(() => a.slotLink({ url: '/x' }), /not connected/);
  ref.current = { slotLink: s => `https://www.doordash.com${s.url}`, targetUrl: () => 't' };
  assert.equal(a.slotLink({ url: '/x' }), 'https://www.doordash.com/x');
});

test('attachDoorDash watches from its tab in the watch window, not the logged-in tab', async () => {
  const fetches = [];
  const mkPage = name => ({
    on: () => {},
    url: () => 'https://www.doordash.com/reservations/r/theeightysix',
    evaluate: async (_fn, arg) => { fetches.push([name, arg.url]); return { status: 200, text: '{}', ms: 1 }; },
  });
  const loggedIn = mkPage('logged-in');
  const browser = { on: () => {}, contexts: () => [{ pages: () => [loggedIn] }] };
  const link = linkTo(browser, { watchTab: () => mkPage('anon') });
  const store = { readRules: () => ({ target: { slug: 'theeightysix', storeId: 'a0b42bce-c259-483a-bf70-1729bbc3d5e4' } }), appendEvent: () => {} };
  const { adapter } = await attachDoorDash({ store, link });
  await adapter.listSlots({ dates: ['2026-10-12'], partySize: 2 });
  assert.equal(link.watchTabs.length, 1);
  assert.deepEqual(fetches.map(f => f[0]), ['anon']);
});

// The watch window's session cookie is shared, so its renewal state is too.
test("the bot's DoorDash restaurants share one watch session, as they share the pacer", async () => {
  const mkPage = () => ({ on: () => {}, url: () => 'https://www.doordash.com/reservations/r/theeightysix',
    evaluate: async () => ({ status: 200, text: '{}', ms: 1 }) });
  const browser = { on: () => {}, contexts: () => [{ pages: () => [mkPage()] }] };
  const link = linkTo(browser, { watchTab: () => mkPage() });
  const store = { readRules: () => ({ target: { slug: 'theeightysix', storeId: 'a0b42bce-c259-483a-bf70-1729bbc3d5e4' } }), appendEvent: () => {} };
  const { adapter } = await attachDoorDash({ store, link });
  await adapter.listSlots({ dates: ['2026-10-12'], partySize: 2, ownWindowAt: 123 });
  assert.deepEqual(DOORDASH_WATCH.windows.get('theeightysix a0b42bce-c259-483a-bf70-1729bbc3d5e4'), { fastUntil: 0, ownWindowAt: 123 });
});

// Silent stalls and lost tabs must surface and heal.
import { createFailureAlarm } from '../src/main.mjs';

test('three failed ticks in a row raise one alarm, and a good tick resets the count', async () => {
  const sent = [];
  const alarm = createFailureAlarm({ notifier: { send: async k => { sent.push(k); } }, threshold: 3 });
  assert.equal(await alarm.fail(new Error('a')), false);
  assert.equal(await alarm.fail(new Error('b')), false);
  assert.equal(sent.length, 0);
  assert.equal(await alarm.fail(new Error('c')), true);
  assert.deepEqual(sent, ['tickErrors']);
  alarm.ok();
  await alarm.fail(new Error('d'));
  await alarm.fail(new Error('e'));
  assert.equal(sent.length, 1);
});

function tabWorld() {
  const handlers = [];
  const mkPage = name => ({
    name,
    on: (ev, fn) => { handlers.push({ name, ev, fn }); },
    url: () => 'https://www.doordash.com/reservations/r/theeightysix',
    evaluate: async () => ({ status: 200, text: '{}', ms: 1 }),
  });
  let closedTabs = 0;
  const main = mkPage('main');
  const context = { pages: () => [main], newPage: async () => mkPage('main3') };
  const browser = { on: () => {}, isConnected: () => true, contexts: () => [context] };
  const link = linkTo(browser, { watchTab: () => ({ ...mkPage('anon'), close: async () => { closedTabs++; } }) });
  const store = { readRules: () => ({ target: { slug: 'theeightysix', storeId: 'x' } }), appendEvent: () => {} };
  return { handlers, mkPage, main, context, browser, link, store, closed: () => closedTabs };
}

test('a closed or crashed bot tab drops the adapter once, so the loop re-attaches', async () => {
  let lost = 0;
  const a = tabWorld();
  await attachDoorDash({ store: a.store, link: a.link, onLost: () => { lost++; } });
  a.handlers.find(h => h.name === 'main' && h.ev === 'close').fn();
  a.handlers.find(h => h.name === 'anon' && h.ev === 'close').fn(); // same attachment: no second re-attach
  assert.equal(lost, 1);
  const b = tabWorld();
  await attachDoorDash({ store: b.store, link: b.link, onLost: () => { lost++; } });
  b.handlers.find(h => h.name === 'anon' && h.ev === 'crash').fn();
  assert.equal(lost, 2);
});

test('re-attaching opens the new watch tab before closing the old one, and ignores the old tabs', async () => {
  const w = tabWorld();
  const order = [];
  let n = 0;
  w.link.watchTab = async () => {
    const name = `anon${++n}`;
    order.push(`open ${name}`);
    return { ...w.mkPage(name), close: async () => { order.push(`close ${name}`); } };
  };
  let lost = 0;
  const first = await attachDoorDash({ store: w.store, link: w.link, onLost: () => { lost++; } });
  await attachDoorDash({ store: w.store, link: w.link, onLost: () => { lost++; }, previous: first });
  // The watch window never empties, so Chrome never closes it and opens a new one.
  assert.deepEqual(order, ['open anon1', 'open anon2', 'close anon1']);
  w.handlers.find(h => h.name === 'main' && h.ev === 'close').fn(); // tabs of the replaced attachment
  w.handlers.find(h => h.name === 'anon1' && h.ev === 'close').fn();
  assert.equal(lost, 0);
});

// findConfirm was once missing from the forwarding adapter, so test mode reported no button
// (2026-10-12). Every method of the adapter contract must be forwarded.
import { createFakeAdapter } from '../src/platforms/adapter.mjs';

test('the forwarding adapter forwards every method of the adapter contract', () => {
  const contract = Object.keys(createFakeAdapter()).filter(k => k !== 'calls').sort();
  const forwarded = Object.keys(delegating({ current: null })).sort();
  assert.deepEqual(forwarded, contract);
});

// A start refused by the port lock, while a v1 bot still runs, must leave the v1 files exactly as they are,
// and the running bot's token file too, or the extension would carry a dead token.
test('a start refused by the port lock leaves rules.json, state.json and the token file untouched', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-main-'));
  const v1Rules = { version: 1,
    target: { platform: 'doordash', slug: 'theeightysix', storeId: 'a0b42bce-c259-483a-bf70-1729bbc3d5e4', name: 'The Eighty Six' },
    partySize: 2, daysAhead: 14, preferredTime: '19:00', testMode: false, rules: [], pauses: [],
    schedule: { fastWindows: [{ start: '08:58', end: '09:05' }], fastOffsetsDays: [0, 14], fastIntervalSec: { min: 3, max: 4.5 },
      slow: { from: '07:00', to: '01:00', everyMin: 10 } } };
  const v1State = { booked: null, hold: null, backoff: null, holdCooldownUntil: '2026-10-12T22:30:00.000Z' };
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify(v1Rules));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(v1State));
  const tokenText = `{"url":"http://127.0.0.1:${PORT}","token":"${'5a'.repeat(24)}"}\n`;
  fs.writeFileSync(path.join(dir, 'dashboard-token.json'), tokenText, { mode: 0o600 });
  const blocker = http.createServer().listen(PORT, '127.0.0.1');
  await new Promise(res => blocker.once('listening', res));
  try {
    const code = await new Promise(res => startMain(dir).on('exit', res));
    assert.equal(code, 2);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'rules.json'), 'utf8')), v1Rules);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')), v1State);
    assert.equal(fs.existsSync(path.join(dir, 'rules.v1.bak.json')), false);
    assert.ok(fs.readFileSync(path.join(dir, 'dashboard-token.json')).equals(Buffer.from(tokenText)), 'the token file is untouched');
  } finally {
    await new Promise(res => blocker.close(res));
  }
});

// A stack trace makes a typing mistake look like a fault of the bot. The code tells run.mjs not to start it again.
test('a setting the bot cannot use stops it with one sentence, and a code of its own', { timeout: 20_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-main-'));
  const folder = path.join(dir, 'a-file', 'data');
  fs.writeFileSync(path.dirname(folder), '');
  const noPort = key => `${key} must be a port number from 1024 to 65535`;
  for (const [settings, sentence] of [
    [{ TS_CDP_PORT: '928' }, noPort('TS_CDP_PORT')],
    [{ TS_DASHBOARD_PORT: 'abc' }, noPort('TS_DASHBOARD_PORT')], [{ TS_DASHBOARD_PORT: '80' }, noPort('TS_DASHBOARD_PORT')],
    [{ TS_CDP_PORT: String(PORT) }, `TS_DASHBOARD_PORT and TS_CDP_PORT must be different, and both are ${PORT}`],
    [{ TS_DATA_DIR: folder, TS_CDP_PORT: '928' }, `TS_DATA_DIR names ${folder}, and the bot cannot keep its files there`],
  ]) {
    const bot = startMain(dir, settings);
    t.after(() => bot.kill('SIGKILL'));
    let out = '';
    bot.stdout.on('data', c => { out += c; });
    const code = await new Promise(res => bot.on('close', res));
    assert.deepEqual([code, out, bot.said], [3, '', `${sentence}\n`]);
  }
});

// The extension's file cannot be written (a folder holds its name): the bot runs on and says so in one event, and the
// token shows up nowhere, not in the events, not in the bot's output, not in a file left behind.
test('a token file that cannot be written costs the extension, not the bot, and the token is never logged', async () => {
  const dir = seededDir('ts-main-');
  fs.mkdirSync(path.join(dir, 'dashboard-token.json'));
  fs.writeFileSync(path.join(dir, 'dashboard-token.json', 'keep'), '');
  const bot = startMain(dir);
  let output = '';
  bot.stdout.on('data', c => { output += c; });
  bot.stderr.on('data', c => { output += c; });
  try {
    const page = await waitForDashboard(bot);
    const token = /const TOKEN = '([0-9a-f]+)'/.exec(page.body)[1];
    assert.equal((await get('/api/status', { 'x-dashboard-token': token })).status, 200);
    const store = createStore(dir);
    const failed = () => store.readEvents(500).filter(e => e.kind === 'token_file_failed');
    for (let i = 0; i < 50 && failed().length === 0; i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(failed().length, 1);
    assert.deepEqual(Object.keys(failed()[0]).sort(), ['at', 'error', 'kind']);
    // Compared, never printed: no 12 characters of the token in a row are in the events or in the output.
    const events = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8');
    for (let i = 0; i + 12 <= token.length; i++) {
      assert.ok(!events.includes(token.slice(i, i + 12)), 'no part of the token is in the events');
      assert.ok(!output.includes(token.slice(i, i + 12)), "no part of the token is in the bot's output");
    }
    assert.deepEqual(fs.readdirSync(dir).filter(f => f.startsWith('dashboard-token.json.')), []);
  } finally {
    const gone = bot.exitCode === null && bot.signalCode === null ? new Promise(res => bot.once('exit', res)) : null;
    bot.kill();
    await gone;
  }
});

// A restaurant removed from rules.json while the bot runs.
import { runLoop } from '../src/main.mjs';

test('a restaurant loop stops once the restaurant is gone from the rules', async () => {
  const events = [];
  let ticks = 0;
  let left = 3;
  const entry = { id: 'carbone', ref: { current: null }, store: { appendEvent: e => events.push(e) },
    machine: { tick: async () => { ticks++; return { delayMs: 0, phase: 'watching' }; } } };
  await runLoop({ entry, notifier: { send: async () => {} }, fake: true, sleep: async () => {}, exists: () => left-- > 0 });
  assert.equal(ticks, 3);
  assert.equal(events.at(-1).kind, 'loop_stopped');
});

// The links a restaurant sent are kept on disk, and one removed and added again starts fresh, as one switched off and
// on does.
import { createMachine } from '../src/machine.mjs';

test('a restaurant removed from the rules forgets the links it sent', async () => {
  const root = createStore(seededDir('ts-main-'));
  const store = root.forRestaurant('eightysix');
  const at = Date.now();
  store.writeSentLinks({ '2099-01-01 19:00 2': { seat: 's1', misses: 0, seenAt: at, lookedAt: at } });
  const machine = createMachine({ adapter: createFakeAdapter({}), store, notifier: { send: async () => ({}) } });
  machine.init();
  const entry = { id: 'eightysix', ref: { current: null }, store, machine };
  await runLoop({ entry, notifier: { send: async () => {} }, fake: true, sleep: async () => {}, exists: () => false });
  assert.deepEqual(root.readSentLinks().restaurants, {});
  assert.equal(store.readEvents().at(-1).kind, 'loop_stopped');
});

test('a restaurant loop attaches through its platform and attaches again after a lost tab', async () => {
  const attached = [];
  let left = 2;
  const entry = { id: 'eightysix', ref: { current: null }, store: { appendEvent: () => {} },
    machine: { tick: async () => { entry.ref.current = null; return { delayMs: 0 }; } } }; // the tab is lost after each tick
  await runLoop({ entry, notifier: { send: async () => {} }, sleep: async () => {}, exists: () => left-- > 0,
    attach: async ({ previous }) => { attached.push(previous ? 'again' : 'first'); return { adapter: {} }; } });
  assert.deepEqual(attached, ['first', 'again']);
});

// A switched-off restaurant opens no tabs and makes no calls; switched on, it starts within 10 seconds;
// switched off, it closes its tabs at its next check.
import { OFF_CHECK_MS, createRoster } from '../src/main.mjs';

test('a switched-off restaurant opens no tabs, and attaches within 10 seconds of being switched on', async () => {
  let t = 0;
  let on = false;
  const attached = [];
  const seen = [];
  const entry = { id: 'humm', ref: { current: null }, store: { appendEvent: () => {} },
    machine: { tick: async () => { seen.push('tick'); return { delayMs: 60_000 }; }, off: () => { seen.push('off'); } } };
  await runLoop({ entry, notifier: { send: async () => {} }, heal: async () => [], now: () => t,
    sleep: async ms => { t += ms; if (t >= 25_000) on = true; }, enabled: () => on, exists: () => t < 100_000,
    attach: async () => { attached.push(t); return { adapter: {}, close: async () => {} }; } });
  assert.equal(OFF_CHECK_MS, 10_000);
  assert.deepEqual(attached, [30_000]);
  // The last: the loop ends as the restaurant is gone from the rules, and its links go.
  assert.deepEqual(seen, ['off', 'off', 'off', 'tick', 'tick', 'off']);
});

test('a restaurant switched off closes its tabs at its next check, once, and stops checking', async () => {
  let t = 0;
  let on = true;
  let closed = 0;
  let ticks = 0;
  const events = [];
  const entry = { id: 'torrisi', ref: { current: null }, store: { appendEvent: e => events.push(e.kind) },
    machine: { tick: async () => { ticks++; return { delayMs: 60_000 }; }, off: () => {} } };
  await runLoop({ entry, notifier: { send: async () => {} }, heal: async () => [], now: () => t,
    sleep: async ms => { t += ms; if (t >= 60_000) on = false; }, enabled: () => on, exists: () => t < 100_000,
    attach: async () => ({ adapter: {}, close: async () => { closed++; } }) });
  assert.deepEqual([ticks, closed, entry.ref.current], [1, 1, null]);
  assert.deepEqual(events.filter(k => k === 'tabs_closed'), ['tabs_closed']);
});

test('closing an attachment closes its watch tab and its booking tab, and is not a lost tab', async () => {
  const w = tabWorld();
  const closedPages = [];
  let lost = 0;
  const main = { ...w.mkPage('main'), close: async () => { closedPages.push('main'); } };
  const blank = { ...w.mkPage('blank'), url: () => 'about:blank' }; // start-chrome's tab
  main.context = () => ({ pages: () => [main, blank] });
  w.context.pages = () => [main, blank];
  const a = await attachDoorDash({ store: w.store, link: w.link, onLost: () => { lost++; } });
  await a.close();
  assert.equal(w.closed(), 1);
  assert.deepEqual(closedPages, ['main']);
  w.handlers.find(h => h.name === 'main' && h.ev === 'close').fn(); // Chrome reports the tab it closed
  assert.equal(lost, 0);
});

test('the last tab of the normal window stays open, blank, so the window and the bot Chrome do too', async () => {
  const w = tabWorld();
  let closedMain = 0;
  const went = [];
  const main = { ...w.mkPage('main'), close: async () => { closedMain++; }, goto: async u => { went.push(u); } };
  main.context = () => ({ pages: () => [main] });
  w.context.pages = () => [main];
  const a = await attachDoorDash({ store: w.store, link: w.link });
  await a.close();
  assert.deepEqual([w.closed(), closedMain, went], [1, 0, ['about:blank']]);
});

// Two restaurants switched off at the same moment each saw the other's booking tab and both closed theirs:
// the normal window, where the user logs in, closed (2026-12-05). A booking tab now closes only while a tab
// of another site stays open there, which no loop closes.
const doorDashStore = slug => ({ readRules: () => ({ target: { slug, storeId: 'x' } }), appendEvent: () => {} });
function normalWindow(w, slugs, others = []) {
  const closed = [];
  const blanked = [];
  const tabs = slugs.map(slug => ({ ...w.mkPage(slug), url: () => `https://www.doordash.com/reservations/r/${slug}`,
    close: async () => { await null; closed.push(slug); }, goto: async u => { blanked.push(`${slug} ${u}`); } }));
  const rest = others.map(url => ({ ...w.mkPage(url), url: () => url }));
  const all = [...tabs, ...rest];
  for (const t of tabs) t.context = () => ({ pages: () => [...all] });
  w.context.pages = () => [...all];
  const attach = () => Promise.all(slugs.map(slug => attachDoorDash({ store: doorDashStore(slug), link: w.link })));
  return { tabs, others: rest, closed, blanked, attach };
}

test('two booking tabs switched off at the same moment never close the normal window', async () => {
  const n = normalWindow(tabWorld(), ['theeightysix', '450wbroadway'], ['https://resy.com/cities/new-york-ny/venues/carbone']); // bot sites only
  const [A, B] = await n.attach();
  await Promise.all([A.close(), B.close()]);
  assert.deepEqual(n.closed, []);
  assert.deepEqual(n.blanked.sort(), ['450wbroadway about:blank', 'theeightysix about:blank']);
  const m = normalWindow(tabWorld(), ['theeightysix', '450wbroadway'], ['about:blank']);
  const [C, D] = await m.attach();
  await Promise.all([C.close(), D.close()]);
  assert.deepEqual(m.closed.sort(), ['450wbroadway', 'theeightysix']); // the blank tab stays, so the window does
});

test('when the tabs of the normal window cannot be read, the booking tab is blanked, not closed', async () => {
  const n = normalWindow(tabWorld(), ['theeightysix'], ['about:blank']);
  n.tabs[0].context = () => { throw new Error('Target page, context or browser has been closed'); };
  const [a] = await n.attach();
  await a.close();
  assert.deepEqual([n.closed, n.blanked], [[], ['theeightysix about:blank']]);
});

// Playwright lists another connection's tabs with the normal window's; one of them is no tab of the normal
// window that keeps it open.
test('a tab of another connection never keeps the normal window open: the booking tab is blanked, not closed', async () => {
  const n = normalWindow(tabWorld(), ['theeightysix'], ['about:blank']);
  n.others[0].foreign = true;
  const [a] = await n.attach();
  await a.close();
  assert.deepEqual([n.closed, n.blanked], [[], ['theeightysix about:blank']]);
});

test('a tab whose context cannot be read never keeps the normal window open', async () => {
  const w = tabWorld();
  const n = normalWindow(w, ['theeightysix'], ['about:blank']);
  w.link.inNormalContext = async ({ page }) => { if (page === n.others[0]) throw new Error('reading a tab: no answer in 30 s'); return true; };
  const [a] = await n.attach();
  await a.close();
  assert.deepEqual([n.closed, n.blanked], [[], ['theeightysix about:blank']]);
});

// Every switch-on once opened a new connection to the bot Chrome and kept the old one, and every attach added a listener to
// the connection that nothing took off (2026-12-05).
test('a restaurant switched off and on again attaches afresh: its tabs closed, the connection stays with the link', async () => {
  let t = 0;
  const seen = [];
  let closed = 0;
  const entry = { id: 'humm', ref: { current: null }, store: { appendEvent: () => {} },
    machine: { tick: async () => ({ delayMs: 60_000 }), off: () => {} } };
  await runLoop({ entry, notifier: { send: async () => {} }, heal: async () => [], now: () => t,
    sleep: async ms => { t += ms; }, enabled: () => !(t >= 60_000 && t < 90_000), exists: () => t < 200_000,
    attach: async ({ previous: p }) => { seen.push([p, closed]); return { adapter: {}, watchPage: {}, dispose: () => {}, close: async () => { closed++; } }; } });
  assert.deepEqual(seen, [[null, 0], [null, 1]]); // switched on again: the first tabs were closed, and nothing is carried over
});

test('closing or replacing an attachment takes its listeners off the connection and the tab', async () => {
  const w = tabWorld();
  const listening = () => { const l = []; return { l, on: (ev, fn) => { l.push([ev, fn]); }, off: (ev, fn) => { const i = l.findIndex(([e, f]) => e === ev && f === fn); if (i >= 0) l.splice(i, 1); } }; };
  const onBrowser = listening();
  Object.assign(w.browser, { on: onBrowser.on, off: onBrowser.off });
  const onTab = listening();
  const n = normalWindow(w, ['theeightysix'], ['about:blank']);
  Object.assign(n.tabs[0], { on: onTab.on, off: onTab.off });
  const store = doorDashStore('theeightysix');
  let a = await attachDoorDash({ store, link: w.link });
  assert.deepEqual([onBrowser.l.length, onTab.l.length], [1, 2]); // disconnected; close and crash
  for (let i = 0; i < 3; i++) a = await attachDoorDash({ store, link: w.link, previous: a });
  assert.deepEqual([onBrowser.l.length, onTab.l.length], [1, 2]); // only the current attachment listens
  await a.close();
  assert.deepEqual([onBrowser.l.length, onTab.l.length], [0, 0]);
});

test('a restaurant taken out of the rules closes its tabs as its loop ends', async () => {
  let left = 1;
  let closed = 0;
  const entry = { id: 'tatiana', ref: { current: null }, store: { appendEvent: () => {} }, machine: { tick: async () => ({ delayMs: 0 }) } };
  await runLoop({ entry, notifier: { send: async () => {} }, heal: async () => [], sleep: async () => {}, exists: () => left-- > 0,
    attach: async () => ({ adapter: {}, close: async () => { closed++; } }) });
  assert.equal(closed, 1);
});

test('restaurants added while the bot runs get a loop at the next check, and a removed one can come back', async () => {
  const entries = [];
  const started = [];
  const finish = {};
  const roster = createRoster({ entries, makeEntry: x => ({ id: x.id }),
    startLoop: e => { started.push(e.id); return new Promise(r => { finish[e.id] = r; }); } });
  roster.sync([{ id: 'a' }]);
  roster.sync([{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual([started, entries.map(e => e.id)], [['a', 'b'], ['a', 'b']]);
  finish.b(); // b was taken out of the rules and its loop ended
  await new Promise(r => setImmediate(r));
  assert.deepEqual(entries.map(e => e.id), ['a']);
  roster.sync([{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(started, ['a', 'b', 'b']);
});

// A restaurant removed on the dashboard and added back while its loop runs on would keep that loop, and the machine in it: the
// lock of a booking, the last error, the links it had sent. The loop sees only that the id is on the list, and the roster only
// that the id has an entry. It can take long to look again: a restaurant can be removed as soon as it is switched off, and its
// loop may then be in a nap of 15 minutes or in a check that waits its turn.
import { getEventListeners } from 'node:events';
import { createFleet } from '../src/fleet.mjs';
import { fromCatalog, catalogEntry } from '../src/catalog.mjs';

test('a loop ends at once when its restaurant is removed, also when the same restaurant is back, whatever nap it is in', { timeout: 60_000 }, async t => {
  const naps = {
    'between checks': { fake: true, machine: { tick: async () => ({ delayMs: 15 * 60_000 }) } },
    'switched off': { enabled: () => false, machine: { off: () => {} } },
    'after an attach that failed': { attach: async () => { throw new Error('the Chrome is closed'); }, machine: {} },
  };
  for (const [what, { machine, ...o }] of Object.entries(naps)) {
    const root = createStore(seededDir('ts-main-'));
    const entry = { id: 'eightysix', ref: { current: null }, store: root.forRestaurant('eightysix'), machine };
    let listed = true; // the id is on the list all the while
    t.after(() => { listed = false; });
    const ended = runLoop({ entry, notifier: { send: async () => {} }, exists: () => listed, ...o });
    await new Promise(r => setTimeout(r, 50)); // it naps now
    root.forgetRestaurant('eightysix');
    const late = new Promise((_, no) => setTimeout(() => no(new Error(`${what}: the loop still runs`)), 1000).unref());
    await Promise.race([ended, late]);
    assert.equal(root.readEvents().at(-1).kind, 'loop_stopped', what);
  }
});

// A loop naps every few seconds for weeks, and each nap listens for the removal.
test('the naps of a loop leave no listener behind', async () => {
  const { signal: removed } = new AbortController();
  let laps = 20;
  const entry = { id: 'humm', ref: { current: null }, store: { removed, appendEvent: () => {} }, machine: { tick: async () => ({ delayMs: 0 }) } };
  await runLoop({ entry, notifier: { send: async () => {} }, fake: true, exists: () => laps-- > 0 });
  assert.equal(getEventListeners(removed, 'abort').length, 0);
});

// The parts as main() wires them, at noon: the roster, the loops, the real machine and store, and an adapter of the test's own.
function botOf(rules, adapter) {
  const root = createStore(seededDir('ts-main-', rules));
  const entries = [];
  const machines = [];
  const list = () => root.readRules().restaurants;
  const roster = createRoster({ entries,
    makeEntry: x => {
      const store = root.forRestaurant(x.id);
      const ref = { current: null };
      const machine = createMachine({ adapter: delegating(ref), store, notifier: { send: async () => ({}) }, now: () => new Date('2026-12-21T17:00:00Z'), rand: () => 0.5 });
      machine.init();
      machines.push(machine);
      return { id: x.id, platform: x.platform, store, ref, machine };
    },
    startLoop: e => runLoop({ entry: e, notifier: { send: async () => {} }, fake: true, makeFake: () => adapter,
      exists: () => list().some(x => x.id === e.id), enabled: () => list().find(x => x.id === e.id)?.enabled !== false }) });
  return { root, entries, machines, fleet: createFleet(entries), sync: () => roster.sync(list()),
    write: restaurants => assert.equal(root.writeRules({ ...root.readRules(), restaurants }, 'dashboard').ok, true) };
}
async function until(what, cond) {
  for (let i = 0; !cond(); i++) {
    if (i > 500) assert.fail(`never happened: ${what}`);
    await new Promise(r => setTimeout(r, 10));
  }
}
const TABLE = { date: '2026-12-26', time: '19:00', partySize: 2, seatingId: 's1', url: '/x' };
const BOOKS = { ...structuredClone(PRESETS.oresh), enabled: true, testMode: false, partySizes: [2],
  rules: [{ id: 'r1', type: 'auto', dateFrom: '2026-12-01', dateTo: '2099-01-01', timeFrom: null, timeTo: null, maxChargeUsd: null }] };
const ADDED = fromCatalog(catalogEntry('oresh')); // as the dashboard adds it: off, links only, in test mode
const CLEAN = { phase: 'disabled', booked: null, backoff: null, lastError: null, lastOkAt: null, lastTickAt: null, awaiting: null, handoffs: [] };
const shown = s => Object.fromEntries(Object.keys(CLEAN).map(k => [k, s[k]]));

test('a restaurant removed after a booking and added back at once is not Booked: it gets a loop and a machine of its own', async t => {
  const bot = botOf({ version: 2, pauses: [], restaurants: [BOOKS] }, createFakeAdapter({
    listSlots: { status: 'ok', httpStatus: 200, slots: [TABLE], ms: 1 }, hold: { ok: true, hold: { id: 'h1', expiresAt: null, slot: null } } }));
  t.after(() => bot.root.forgetRestaurant('oresh')); // the loop ends with the test
  bot.sync();
  await until('a booking in this run, whose lock is in memory too', () => bot.fleet.status()[0].booked?.reservationId === 'res-1');
  bot.write([]);
  bot.root.forgetRestaurant('oresh');
  bot.write([ADDED]);
  assert.deepEqual(bot.fleet.status().map(shown), []); // nothing of the old one shows while its loop ends
  await until('the end of the old loop', () => bot.entries.length === 0);
  bot.sync();
  assert.deepEqual(bot.fleet.status().map(shown), [CLEAN]);
  assert.deepEqual([bot.machines.length, bot.entries.length, bot.entries[0].machine === bot.machines[1]], [2, 1, true]);
  assert.deepEqual(bot.root.readStates().restaurants, {});
});

test('a check that ends after its restaurant was removed and added back leaves the new one alone, which waits for it', async t => {
  // The table search ends in a table to link and a back-off; the login check before it, in a robot check, which backs off too.
  const ends = { listSlots: { status: 'rate_limited', httpStatus: 429, slots: [TABLE], ms: 1 }, checkSession: 'challenge' };
  for (const [call, ending] of Object.entries(ends)) {
    let answer;
    const answered = new Promise(r => { answer = r; });
    const adapter = createFakeAdapter({ [call]: () => answered });
    const bot = botOf({ version: 2, pauses: [], restaurants: [{ ...BOOKS, linkOnly: true, rules: [] }] }, adapter);
    t.after(() => bot.root.forgetRestaurant('oresh'));
    bot.sync();
    await until(`a check that waits for ${call}`, () => adapter.calls.some(([name]) => name === call));
    bot.write([]);
    bot.root.forgetRestaurant('oresh');
    bot.write([ADDED]);
    bot.sync();
    assert.equal(bot.machines.length, 1, call); // one loop at a time for a restaurant: they would share its booking tab
    answer(ending);
    await until('the end of the old loop', () => bot.entries.length === 0);
    assert.deepEqual([bot.root.readStates(), bot.root.readSentLinks()].map(x => x.restaurants), [{}, {}], call);
    bot.sync();
    assert.deepEqual([bot.machines.length, bot.fleet.status().map(shown)], [2, [CLEAN]], call);
  }
});

import { attachResy, ATTACH } from '../src/main.mjs';
import { RESY_SILENCE, RESY_REREADS } from '../src/platforms/resy.mjs';

test('attachResy reads the calendar from its tab in the watch window, not the logged-in tab', async () => {
  const fetches = [];
  const mkPage = name => ({
    on: () => {},
    url: () => 'https://resy.com/cities/new-york-ny/venues/carbone', // the booking tab shows the venue (2026-10-18)
    evaluate: async (_fn, arg) => { fetches.push([name, arg.url]); return { status: 200, text: JSON.stringify({ scheduled: [] }), ms: 1 }; },
  });
  const loggedIn = mkPage('logged-in');
  const browser = { on: () => {}, contexts: () => [{ pages: () => [loggedIn] }] };
  const link = linkTo(browser, { watchTab: () => mkPage('anon') });
  const store = { readRules: () => ({ target: { platform: 'resy', name: 'Carbone', venueId: 6194, slug: 'carbone', location: 'new-york-ny' } }), appendEvent: () => {} };
  const { adapter } = await attachResy({ store, link });
  const r = await adapter.listSlots({ dates: ['2026-10-13', '2026-11-13'], partySize: 2 });
  assert.equal(r.status, 'ok');
  assert.equal(link.watchTabs.length, 1);
  assert.deepEqual(fetches.map(f => f[0]), ['anon']);
  assert.match(fetches[0][1], /venue_id=6194&num_seats=2&start_date=2026-10-13&end_date=2026-11-13/);
  assert.equal(ATTACH.resy, attachResy);
});

test('what Resy leaves unanswered at one restaurant counts for the others too', async t => {
  t.after(() => { RESY_SILENCE.finds = 0; });
  const page = { on: () => {}, url: () => 'https://resy.com/cities/new-york-ny/venues/carbone',
    evaluate: async (_fn, arg) => (new URL(arg.url).pathname === '/4/find' ? { status: 0, text: '', ms: 1 }
      : { status: 200, text: JSON.stringify({ scheduled: [{ date: '2026-10-17', inventory: { reservation: 'available' } }] }), ms: 1 }) };
  const attach = () => attachResy({ store: carboneStore, link: linkTo({ on: () => {}, contexts: () => [{ pages: () => [page] }] }, { watchTab: () => page }) });
  const [first, second] = [await attach(), await attach()];
  const unanswered = async ({ adapter }) => (await adapter.listSlots({ dates: ['2026-10-17'], partySize: 2 })).unanswered;
  assert.deepEqual([await unanswered(first), await unanswered(first), await unanswered(second)], [[], [], ['2026-10-17']]);
});

test('all Resy restaurants of the bot share the re-reads of an hour', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-14T13:00:00Z') });
  RESY_REREADS.longer(Date.now());
  t.mock.timers.tick(3_600_000); // those that another test used are back
  let finds = 0;
  const page = { on: () => {}, url: () => 'https://resy.com/cities/new-york-ny/venues/carbone',
    evaluate: async (_fn, arg) => {
      if (new URL(arg.url).pathname !== '/4/find') return { status: 200, text: JSON.stringify({ scheduled: [{ date: '2026-10-17', inventory: { reservation: 'available' } }] }), ms: 1 };
      finds += 1;
      return { status: 200, text: JSON.stringify({ results: { venues: [{ slots: [{ date: { start: '2026-10-17 19:00:00' }, config: { type: 'Dining Room', token: 'rgs://x' } }] }] } }), ms: 1 };
    } };
  const attach = () => attachResy({ store: carboneStore, link: linkTo({ on: () => {}, contexts: () => [{ pages: () => [page] }] }, { watchTab: () => page }) });
  const two = [await attach(), await attach()];
  const check = async () => {
    finds = 0;
    for (const { adapter } of two) await adapter.listSlots({ dates: ['2026-10-17'], partySize: 2 });
    return finds;
  };
  assert.equal(await check(), 2);
  t.mock.timers.tick(61_000);
  assert.equal(await check(), 2);
  t.mock.timers.tick(61_000);
  for (let i = 0; i < 60; i++) RESY_REREADS.take(Date.now()); // as if other restaurants had used them up
  assert.equal(await check(), 0);
});

// 2026-10-18: the bot's booking tabs stayed blank until a slot came, and a blank tab cannot be found
// again by its address, so every re-attach opened another one. A new booking tab shows the restaurant.
function chromeWithBlankTab() {
  const tabs = [];
  const mkTab = (url = 'about:blank') => {
    const t = { url: () => t.at, at: url, gotos: [], on: () => {}, goto: async u => { t.gotos.push(u); t.at = u; } };
    tabs.push(t);
    return t;
  };
  const context = { pages: () => tabs, newPage: async () => { throw new Error('Playwright newPage brings the bot Chrome to the front'); } };
  const browser = { on: () => {}, isConnected: () => true, contexts: () => [context] };
  const link = linkTo(browser, { normalTab: () => mkTab() });
  return { tabs, mkTab, browser, context, link };
}
const carboneStore = { readRules: () => ({ target: { platform: 'resy', name: 'Carbone', venueId: 6194, slug: 'carbone', location: 'new-york-ny' } }), appendEvent: () => {} };
const eightySixStore = { readRules: () => ({ target: { slug: 'theeightysix', storeId: 'a0b42bce-c259-483a-bf70-1729bbc3d5e4' } }), appendEvent: () => {} };

test('a new booking tab opens in the background and shows the restaurant page instead of staying blank', async () => {
  const c = chromeWithBlankTab();
  await attachResy({ store: carboneStore, link: c.link });
  await attachDoorDash({ store: eightySixStore, link: c.link });
  assert.deepEqual(c.tabs.map(t => t.gotos), [
    ['https://resy.com/cities/new-york-ny/venues/carbone'],
    ['https://www.doordash.com/reservations/r/theeightysix'],
  ]);
  assert.equal(c.link.normalTabs.length, 2);
});

test('a booking tab already on the site is left where it is', async () => {
  const c = chromeWithBlankTab();
  const tab = c.mkTab('https://resy.com/cities/new-york-ny/venues/carbone?date=2026-10-21&seats=2');
  await attachResy({ store: carboneStore, link: c.link });
  assert.deepEqual(tab.gotos, []);
  assert.equal(c.tabs.length, 1);
});

test('re-attaching finds the booking tab again instead of opening another blank one', async () => {
  const c = chromeWithBlankTab();
  const first = await attachResy({ store: carboneStore, link: c.link });
  await attachResy({ store: carboneStore, link: c.link, previous: first });
  await attachResy({ store: carboneStore, link: c.link });
  assert.equal(c.tabs.length, 1);
});

// Two DoorDash restaurants each get their own booking tab, and share one pacer and one rest after a 429.
import { DOORDASH_COOLDOWN, DOORDASH_WATCH } from '../src/platforms/doordash.mjs';
const oreshStore = { readRules: () => ({ target: { slug: '450wbroadway', storeId: '0128c310-5d6e-4cac-95a2-291a356f7dca' } }), appendEvent: () => {} };

test('two DoorDash restaurants each get their own booking tab', async () => {
  const c = chromeWithBlankTab();
  await attachDoorDash({ store: eightySixStore, link: c.link });
  await attachDoorDash({ store: oreshStore, link: c.link });
  await attachDoorDash({ store: eightySixStore, link: c.link }); // a reconnect reuses its tab
  assert.deepEqual(c.tabs.map(t => t.at), ['https://www.doordash.com/reservations/r/theeightysix', 'https://www.doordash.com/reservations/r/450wbroadway']);
});

test('a 429 for one DoorDash restaurant makes the other wait without calling', async () => {
  DOORDASH_COOLDOWN.until = 0;
  const c = chromeWithBlankTab();
  const fetched = [];
  let n = 0;
  c.link.watchTab = async () => {
    const who = ++n === 1 ? 'eightysix' : 'oresh';
    return { on: () => {}, url: () => 'https://www.doordash.com/', goto: async () => {}, close: async () => {},
      evaluate: async () => { fetched.push(who); return who === 'eightysix' ? { status: 429, text: '', ms: 1, retryAfter: '120' } : { status: 200, text: '{}', ms: 1 }; } };
  };
  try {
    const a = await attachDoorDash({ store: eightySixStore, link: c.link });
    const b = await attachDoorDash({ store: oreshStore, link: c.link });
    assert.equal((await a.adapter.listSlots({ dates: ['2026-10-22'], partySize: 2 })).status, 'rate_limited');
    assert.equal((await b.adapter.listSlots({ dates: ['2026-10-22'], partySize: 2 })).status, 'rate_limited');
    assert.deepEqual(fetched, ['eightysix']);
  } finally {
    DOORDASH_COOLDOWN.until = 0;
  }
});

// Windows can leave a renderer of the bot Chrome suspended after a standby (seen live), and then no
// attach finishes although Chrome answers, not even after a fresh start of the bot. So every attach
// first closes the tabs that stopped answering, a failed attach is logged, the next try opens a fresh
// connection, and a Chrome alert goes out once for the whole bot, not once per restaurant.
test('after a failed attach the old watch tab is closed, the next try starts afresh, and the failure is logged', async () => {
  const events = [];
  const previousSeen = [];
  let oldTabClosed = 0;
  let n = 0;
  let t = 0;
  const entry = { id: 'eightysix', ref: { current: null }, store: { appendEvent: e => events.push(e) },
    machine: { tick: async () => { entry.ref.current = null; return { delayMs: 0 }; } } }; // the tab is lost after each tick
  const first = { adapter: {}, watchPage: { close: async () => { oldTabClosed++; } } };
  await runLoop({ entry, notifier: { send: async () => {} }, sleep: async ms => { t += ms; }, now: () => t,
    chromeUp: async () => true, heal: async () => [], exists: () => n < 3,
    attach: async ({ previous }) => {
      previousSeen.push(previous);
      n++;
      if (n === 2) throw new Error('Target page, context or browser has been closed');
      return n === 1 ? first : { adapter: {} };
    } });
  assert.deepEqual(previousSeen, [null, first, null]);
  assert.equal(oldTabClosed, 1);
  assert.deepEqual(events.filter(e => e.kind === 'attach_failed').map(e => e.error), ['Target page, context or browser has been closed']);
});

// A failed attach takes the old attachment's listeners off as well.
test('a failed re-attach takes the old attachment\'s listeners off', async () => {
  let disposed = 0;
  let n = 0;
  const entry = { id: 'eightysix', ref: { current: null }, store: { appendEvent: () => {} },
    machine: { tick: async () => { entry.ref.current = null; return { delayMs: 0 }; } } }; // the tab is lost after each tick
  await runLoop({ entry, notifier: { send: async () => {} }, sleep: async () => {}, heal: async () => [], chromeUp: async () => true,
    exists: () => n < 2,
    attach: async () => {
      n++;
      if (n === 2) throw new Error('rules.json could not be read');
      return { adapter: {}, watchPage: { close: async () => {} }, dispose: () => { disposed++; } };
    } });
  assert.equal(disposed, 1);
});

test('an attach that fails after connecting drops the connection, so the next try never goes through it', async () => {
  const c = chromeWithBlankTab();
  c.link.watchTab = async () => { throw new Error('Target page, context or browser has been closed'); };
  await assert.rejects(attachDoorDash({ store: eightySixStore, link: c.link }), /has been closed/);
  assert.deepEqual(c.link.dropped, [c.browser]);
});

// A test run whose attach fell back on a connection of its own once reached the live bot Chrome (2026-12-12). An
// attach goes through the link it is given, or nowhere.
test('an attach without a link fails instead of connecting to a Chrome by itself', async () => {
  await assert.rejects(attachDoorDash({ store: eightySixStore }), /needs the bot's link/);
  await assert.rejects(attachResy({ store: carboneStore }), /needs the bot's link/);
});

test('attaching to a Chrome with no window says how to start the bot Chrome, and drops the connection', async () => {
  const browser = { on: () => {}, contexts: () => [] };
  const link = linkTo(browser);
  const hint = 'no browser context (is the bot Chrome running? Opening Table Sniper starts it)';
  await assert.rejects(attachDoorDash({ store: eightySixStore, link }), e => e.message.includes(hint));
  assert.deepEqual(link.dropped, [browser]);
});

// A DoorDash watch tab shows the restaurant's page, and Playwright lists another connection's tabs with
// the normal window's, so the booking tab was picked by its address alone.
test('a tab of another connection at the restaurant\'s page is never taken for its booking tab', async () => {
  const c = chromeWithBlankTab();
  const anon = c.mkTab('https://www.doordash.com/reservations/r/theeightysix');
  anon.foreign = true;
  await attachDoorDash({ store: eightySixStore, link: c.link });
  assert.equal(c.link.normalTabs.length, 1);
  assert.deepEqual(c.link.normalTabs[0].gotos, ['https://www.doordash.com/reservations/r/theeightysix']);
  assert.deepEqual(anon.gotos, []);
});

// A tab whose context could not be read once was passed over, and a second booking tab opened at the same
// address. It is read again; one that still cannot be read is not taken.
test('a booking tab whose context cannot be read the first time is still found', async () => {
  const c = chromeWithBlankTab();
  const tab = c.mkTab('https://www.doordash.com/reservations/r/theeightysix');
  let reads = 0;
  c.link.inNormalContext = async () => { if (++reads === 1) throw new Error('reading a tab: no answer in 30 s'); return true; };
  await attachDoorDash({ store: eightySixStore, link: c.link });
  assert.deepEqual([c.link.normalTabs.length, tab.gotos, reads], [0, [], 2]);
});

test('a tab whose context cannot be read at all is not taken for the booking tab', async () => {
  const c = chromeWithBlankTab();
  c.mkTab('https://www.doordash.com/reservations/r/theeightysix');
  c.link.inNormalContext = async () => { throw new Error('reading a tab: no answer in 30 s'); };
  await attachDoorDash({ store: eightySixStore, link: c.link });
  assert.equal(c.link.normalTabs.length, 1);
});

test('the session check opens its own tab through the link, so it comes in the background', async () => {
  const c = chromeWithBlankTab();
  c.mkTab('https://www.doordash.com/reservations/r/theeightysix');
  const opened = [];
  c.link.normalTab = async ({ context }) => {
    assert.equal(context, c.context);
    opened.push('opened');
    return { url: () => 'https://www.doordash.com/orders', goto: async () => {}, title: async () => '', frames: () => [], close: async () => { opened.push('closed'); } };
  };
  const { adapter } = await attachDoorDash({ store: eightySixStore, link: c.link });
  assert.equal(await adapter.checkSession(), 'ok');
  assert.deepEqual(opened, ['opened', 'closed']);
});

test('every attach first closes the tabs that stopped answering', async () => {
  const order = [];
  let left = 2;
  const entry = { id: 'eightysix', ref: { current: null }, store: { appendEvent: () => {} },
    machine: { tick: async () => { entry.ref.current = null; return { delayMs: 0 }; } } }; // the tab is lost after each tick
  await runLoop({ entry, notifier: { send: async () => {} }, sleep: async () => {}, exists: () => left-- > 0,
    heal: async () => { order.push('heal'); return []; },
    attach: async () => { order.push('attach'); return { adapter: {} }; } });
  assert.deepEqual(order, ['heal', 'attach', 'heal', 'attach']);
});

test('when Chrome answers but attaching keeps failing, one alert for the whole bot asks to restart the bot Chrome', async () => {
  let t = 0;
  const perRestaurant = [];
  const fleet = [];
  const entry = { id: 'eightysix', ref: { current: null }, store: { appendEvent: () => {} }, machine: { tick: async () => ({ delayMs: 0 }) } };
  await runLoop({ entry, notifier: { send: async kind => { perRestaurant.push(kind); } },
    chromeNotifier: { send: async (kind, text) => { fleet.push({ kind, text, at: t }); } },
    sleep: async ms => { t += ms; }, now: () => t, chromeUp: async () => true, heal: async () => [], exists: () => t < 20 * 60_000,
    attach: async () => { throw new Error('browserType.connectOverCDP: Timeout 30000ms exceeded.'); } });
  assert.deepEqual(perRestaurant, []);
  assert.ok(fleet.length > 0 && fleet.every(f => f.kind === 'chromeStuck'));
  assert.ok(fleet[0].at > 5 * 60_000);
  assert.match(fleet[0].text, /Close all of its windows/);
});

test('when Chrome itself is down, one alert for the whole bot asks for Table Sniper after 5 minutes, and a failing heal never stops an attach', async () => {
  let t = 0;
  let attempts = 0;
  const perRestaurant = [];
  const fleet = [];
  const entry = { id: 'eightysix', ref: { current: null }, store: { appendEvent: () => {} }, machine: { tick: async () => ({ delayMs: 0 }) } };
  await runLoop({ entry, notifier: { send: async kind => { perRestaurant.push(kind); } }, chromeNotifier: { send: async kind => { fleet.push(kind); } },
    sleep: async ms => { t += ms; }, now: () => t, chromeUp: async () => false, exists: () => t < 20 * 60_000,
    heal: async () => { throw new Error('fetch failed'); },
    attach: async () => { attempts++; throw new Error('connect ECONNREFUSED 127.0.0.1:9286'); } });
  assert.deepEqual(perRestaurant, []);
  assert.ok(fleet.length > 0 && fleet.every(k => k === 'chromeDown'));
  assert.equal(attempts, 40);
});

// Only a check told of a booking that was left without a message. A restaurant that is switched off, or whose Chrome is not there, makes
// none: a bot started without its Chrome said for hours only that Chrome is missing, and nothing of the table.
test('a booking that nobody has heard of is told also while the restaurant is off or Chrome is not there, at most once a minute', async () => {
  for (const [what, more] of [
    ['switched off', { enabled: () => false }],
    ['no Chrome', { chromeUp: async () => false, heal: async () => [], chromeNotifier: { send: async () => {} }, attach: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:9286'); } }],
  ]) {
    let t = 0;
    const tries = [];
    const entry = { id: 'eightysix', ref: { current: null }, store: { appendEvent: () => {} },
      machine: { off: () => {}, tick: async () => ({ delayMs: 0 }), tellBooked: async () => { tries.push(t); if (tries.length === 2) throw new Error('disk trouble'); } } };
    await runLoop({ entry, notifier: { send: async () => {} }, sleep: async ms => { t += ms; }, now: () => t, exists: () => t < 5 * 60_000, ...more });
    assert.deepEqual(tries, [0, 1, 2, 3, 4].map(minute => minute * 60_000), what);
  }
});

// The loop above has a made-up machine, and the machine's own tests have no loop.
test('the real machine tells such a booking in the real loop, until a chat app takes it', async () => {
  const NOW = Date.parse('2026-10-14T16:00:00Z');
  const slot = { date: '2026-10-20', time: '19:00', partySize: 2 };
  for (const [what, more] of [
    ['switched off', { enabled: () => false }],
    ['no Chrome', { chromeUp: async () => false, heal: async () => [], attach: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:9286'); } }],
  ]) {
    const store = createStore(seededDir('ts-loop-')).forRestaurant('eightysix');
    store.writeState({ booked: { at: new Date(NOW).toISOString(), slot, reservationId: 'r1', via: 'auto', unsent: { kind: 'booked', text: 'Booked!' } } });
    let t = 0;
    const tries = [];
    const notifier = { send: async kind => {
      if (kind !== 'booked') return {};
      tries.push(t / 60_000);
      return tries.length === 3 ? {} : null;
    } };
    const machine = createMachine({ adapter: createFakeAdapter(), store, notifier, now: () => new Date(NOW + t), rand: () => 0.5 });
    machine.init();
    await runLoop({ entry: { id: 'eightysix', ref: { current: null }, store, machine }, notifier, chromeNotifier: { send: async () => {} },
      sleep: async ms => { t += ms; }, now: () => t, exists: () => t < 6 * 60_000, ...more });
    assert.deepEqual([tries, store.readState().booked.slot, store.readState().booked.unsent], [[0, 1, 2], slot, undefined], what);
  }
});

import { createHealer } from '../src/main.mjs';

test('restaurants that attach at the same time share one pass over the tabs, and closed tabs are logged once', async () => {
  let runs = 0;
  let finish;
  const events = [];
  const heal = createHealer({ closeDead: () => { runs++; return new Promise(r => { finish = r; }); }, log: e => events.push(e) });
  const together = [heal(), heal(), heal()];
  finish([{ id: 'B', url: 'https://www.doordash.com/reservations/r/450wbroadway' }]);
  await Promise.all(together);
  assert.equal(runs, 1);
  assert.deepEqual(events, [{ kind: 'dead_tabs_closed', tabs: ['https://www.doordash.com/reservations/r/450wbroadway'] }]);
  const later = heal();
  finish([]);
  assert.deepEqual(await later, []);
  assert.equal(runs, 2);
  assert.equal(events.length, 1);
});

import { isChromeUp } from '../src/main.mjs';

// As in browser.test.mjs. isChromeUp answers false when Chrome does not, so a missing port must come out as an error, not
// as a Chrome that is down.
test('every Chrome call needs a port', async t => {
  const reached = [];
  t.mock.method(globalThis, 'fetch', async url => { reached.push(url); return { ok: true }; });
  await assert.rejects(isChromeUp(), { message: 'port is required' });
  assert.deepEqual(reached, []);
  assert.equal(await isChromeUp(9399), true);
  assert.deepEqual(reached, ['http://127.0.0.1:9399/json/version']);
});

// A tab that closed before attachTabs added its listeners never fires 'close', and a loss while
// attaching was overwritten when the loop stored the new adapter. Either way the bot kept a dead
// booking tab, and every hold would have failed on it.
test('a booking tab that closed before the bot finished attaching is reported lost', async () => {
  const c = chromeWithBlankTab();
  const tab = c.mkTab('https://www.doordash.com/reservations/r/theeightysix');
  tab.isClosed = () => true;
  let lost = 0;
  await attachDoorDash({ store: eightySixStore, link: c.link, onLost: () => { lost++; } });
  assert.equal(lost, 1);
});

test('a bot tab lost while attaching makes the loop attach again instead of keeping a dead adapter', async () => {
  const seen = [];
  const events = [];
  let n = 0;
  let t = 0;
  const entry = { id: 'oresh', ref: { current: null }, store: { appendEvent: e => events.push(e) },
    machine: { tick: async () => { seen.push(entry.ref.current); return { delayMs: 0 }; } } };
  await runLoop({ entry, notifier: { send: async () => {} }, sleep: async ms => { t += ms; }, now: () => t, heal: async () => [],
    exists: () => seen.length < 1,
    attach: async ({ onLost }) => {
      n++;
      if (n === 1) { onLost(); return { adapter: 'dead' }; }
      return { adapter: 'fresh' };
    } });
  assert.deepEqual(seen, ['fresh']);
  assert.equal(n, 2);
  assert.ok(events.some(e => e.kind === 'attach_failed'));
});

// playwright-core 1.64 sends newPage, newContext and close with no timeout, so one call that Chrome
// never answers would stall a restaurant's loop while the others run, and it would log nothing.
import { findStalled } from '../src/main.mjs';

test('attaching gives up on a watch tab Chrome never opens, so the loop can report it', { timeout: 5000 }, async () => {
  const c = chromeWithBlankTab();
  c.link.watchTab = () => new Promise(() => {});
  await assert.rejects(attachDoorDash({ store: eightySixStore, link: c.link, limitMs: 20 }), /no answer/);
});

test('a tab Chrome opens after the attach gave up on it is closed, so no blank tab stays behind', { timeout: 5000 }, async () => {
  for (const which of ['normalTab', 'watchTab']) {
    const c = chromeWithBlankTab();
    let open;
    let closed = 0;
    c.link[which] = () => new Promise(r => { open = r; });
    await assert.rejects(attachDoorDash({ store: eightySixStore, link: c.link, limitMs: 20 }), /no answer/);
    open({ url: () => 'about:blank', on: () => {}, goto: async () => {}, close: async () => { closed++; } });
    await new Promise(r => setImmediate(r));
    assert.equal(closed, 1, which);
  }
});

// A booking tab that is still blank cannot be found again by its address: it shows the restaurant before the
// watch tab is asked for, so an attach that fails there leaves no blank tab for the next one to miss.
test('the booking tab shows the restaurant before the watch tab is opened', async () => {
  const c = chromeWithBlankTab();
  c.link.watchTab = async () => { throw new Error('new watch tab: no answer in 30000 ms'); };
  await assert.rejects(attachDoorDash({ store: eightySixStore, link: c.link }), /no answer/);
  assert.deepEqual(c.tabs.map(t => t.at), ['https://www.doordash.com/reservations/r/theeightysix']);
});

// The old watch tab of a connection that hangs held the new attachment for 30 s.
test('re-attaching does not wait for an old watch tab that never closes', { timeout: 5000 }, async () => {
  const c = chromeWithBlankTab();
  const first = await attachDoorDash({ store: eightySixStore, link: c.link });
  first.watchPage.close = () => new Promise(() => {});
  const again = await attachDoorDash({ store: eightySixStore, link: c.link, previous: first });
  assert.ok(again.adapter);
});

test('a loop that has not moved for 30 minutes counts as stalled', () => {
  const at = Date.parse('2026-11-20T12:00:00Z');
  const entries = [{ id: 'eightysix', beat: at - 5 * 60_000 }, { id: 'oresh', beat: at - 31 * 60_000 }, { id: 'carbone' }];
  assert.deepEqual(findStalled(entries, at).map(e => e.id), ['oresh']);
});

test('runLoop marks each step, so a stall can be told from a long sleep', async () => {
  const beats = [];
  let t = 0;
  let left = 1;
  const entry = { id: 'oresh', ref: { current: null }, store: { appendEvent: () => {} },
    machine: { tick: async () => { beats.push(['tick', entry.beat]); t += 1000; return { delayMs: 900_000 }; } } };
  await runLoop({ entry, notifier: { send: async () => {} }, now: () => t, heal: async () => [],
    sleep: async ms => { beats.push(['sleep', entry.beat]); t += ms; },
    exists: () => left-- > 0,
    attach: async () => { t += 2000; return { adapter: 'a' }; } });
  assert.deepEqual(beats, [['tick', 2000], ['sleep', 3000]]);
  assert.equal(entry.beat, null); // a loop that ended (restaurant removed) is not a stall
});

// Without this, the watchdog would restart the bot whenever the computer wakes from a long sleep, before
// the loops have run again. A sleeping computer is not a stalled loop.
import { createWatchdog, stallExit } from '../src/main.mjs';

test('the watchdog ignores time the computer slept, and still catches a loop that stalls once awake', () => {
  let t = 0;
  const fired = [];
  const dog = createWatchdog({ entries: [{ id: 'oresh', beat: 0 }], now: () => t, onStall: list => fired.push(list.map(s => [s.entry.id, s.minutes])) });
  dog.check();
  t = 40 * 60_000;
  dog.check(); // woke after 40 minutes asleep
  for (t = 41 * 60_000; t <= 69 * 60_000; t += 60_000) dog.check();
  assert.deepEqual(fired, []);
  t = 71 * 60_000;
  dog.check();
  assert.deepEqual(fired, [[['oresh', 31]]]);
});

test('the watchdog fires once for a loop stalled while the computer was awake', () => {
  let t = 0;
  const fired = [];
  const dog = createWatchdog({ entries: [{ id: 'eightysix', beat: 0 }], now: () => t, onStall: list => fired.push(list.length) });
  for (; t <= 35 * 60_000; t += 60_000) dog.check();
  assert.deepEqual(fired, [1]);
});

// After the stalled-loop alert the bot exits once every app has had it, but waits a minute at most. The watchdog fires
// only once, so a delivery that never settles would otherwise keep a stalled bot up for good.
test('the stalled-loop exit stops listening and exits once every app has had the alert', async () => {
  const steps = [];
  let allSent;
  const notifier = {
    send: async (kind, text) => { steps.push(`${kind}: ${text}`); return ['telegram']; },
    idle: () => new Promise(resolve => { allSent = resolve; }),
  };
  const exiting = stallExit({ notifier, text: 'stalled', abort: () => steps.push('abort'), exit: code => steps.push(`exit ${code}`),
    setTimer: () => {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(steps, ['crashed: stalled']); // a slower app is still sending
  allSent();
  await exiting;
  assert.deepEqual(steps, ['crashed: stalled', 'abort', 'exit 1']);
});

test('the stalled-loop exit stops waiting for a slow app after a minute', { timeout: 5000 }, async () => {
  const steps = [];
  let limitPassed;
  const notifier = { send: async () => ['telegram'], idle: () => new Promise(() => {}) }; // a delivery that never settles
  const exiting = stallExit({ notifier, text: 'stalled', abort: () => steps.push('abort'), exit: code => steps.push(`exit ${code}`),
    setTimer: (fn, ms) => { steps.push(`limit ${ms} ms`); limitPassed = fn; } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(steps, ['limit 60000 ms']);
  limitPassed();
  await exiting;
  assert.deepEqual(steps, ['limit 60000 ms', 'abort', 'exit 1']);
});

import { othersBooked } from '../src/main.mjs';

// One DoorDash booking turns the other DoorDash restaurants' auto rules into asks.
test('a DoorDash restaurant sees another DoorDash restaurant booked, but not a Resy one or itself', () => {
  const e = (id, platform, booked) => ({ id, platform, machine: { isBooked: () => booked } });
  const list = [e('eightysix', 'doordash', false), e('oresh', 'doordash', true), e('carbone', 'resy', true)];
  assert.equal(othersBooked(list, list[0]), true);
  assert.equal(othersBooked(list, list[1]), false);
  assert.equal(othersBooked(list, list[2]), false);
  assert.equal(othersBooked([e('eightysix', 'doordash', false), e('carbone', 'resy', true)], { id: 'eightysix', platform: 'doordash' }), false);
});

// An unlock waits while another restaurant of the DoorDash group has an auto rule running, switched off or
// not, so the bot never books two of them by itself.
import { othersHaveAuto } from '../src/main.mjs';

test('a DoorDash restaurant counts the auto rules still running at the other DoorDash restaurants', () => {
  const rule = (type, dateTo) => ({ id: 'a', type, dateFrom: '2026-10-01', dateTo, timeFrom: null, timeTo: null, maxChargeUsd: null, note: '' });
  const e = (id, platform, rules, enabled = true) => ({ id, platform, store: { readRules: () => ({ enabled, rules }) } });
  const list = [e('eightysix', 'doordash', [rule('auto', '2026-12-31')]), e('oresh', 'doordash', [rule('exclude', '2026-12-31'), rule('auto', '2026-10-20')], false),
    e('carbone', 'resy', [rule('auto', '2026-12-31')])];
  assert.equal(othersHaveAuto(list, list[0], '2026-10-13'), true); // Or'esh's rule runs to 10/20, though Or'esh is off
  assert.equal(othersHaveAuto(list, list[0], '2026-10-21'), false); // it has ended; an exclude rule does not count
  assert.equal(othersHaveAuto(list, list[1], '2026-10-13'), true); // The Eighty Six's own rule
  assert.equal(othersHaveAuto(list, list[2], '2026-10-13'), false); // the Resy restaurants are no group
  const broken = [e('eightysix', 'doordash', []), { id: 'oresh', platform: 'doordash', store: { readRules: () => { throw new Error('mid-write'); } } }];
  assert.equal(othersHaveAuto(broken, broken[0], '2026-10-13'), true); // unreadable for a moment: stay locked this time
  // Removed on the dashboard, Or'esh cannot be read either while its loop ends, but it has no rules any more: nothing holds the lock.
  const root = createStore(seededDir('ts-main-', { version: 2, pauses: [], restaurants: [{ ...structuredClone(PRESETS.oresh), rules: [rule('auto', '2026-12-31')] }] }));
  const left = [e('eightysix', 'doordash', []), { id: 'oresh', platform: 'doordash', store: root.forRestaurant('oresh') }];
  assert.equal(othersHaveAuto(left, left[0], '2026-10-13'), true);
  root.forgetRestaurant('oresh');
  assert.equal(othersHaveAuto(left, left[0], '2026-10-13'), false);
});

// A restaurant lookup (src/lookup.mjs) adds calls and a tab, so it waits while a restaurant watches fast or holds a
// table, and while a restaurant on its own platform backs off after a block or a robot check.
import { lookupBusy } from '../src/main.mjs';

test('a lookup waits while a restaurant watches fast or holds a table, or one on its platform backs off', () => {
  const fleet = (...rows) => ({ status: () => rows.map(([platform, phase], i) => ({ id: `r${i}`, platform, phase })) });
  const calm = fleet(['resy', 'watching'], ['doordash', 'idle'], ['resy', 'disabled'], ['doordash', 'booked'], ['resy', 'paused'],
    ['doordash', 'starting'], ['resy', 'logged_out']);
  for (const platform of ['resy', 'doordash']) {
    assert.equal(lookupBusy(calm)(platform), false, platform);
    assert.equal(lookupBusy(fleet(['resy', 'watching'], ['resy', 'watching_fast']))(platform), true, platform);
    assert.equal(lookupBusy(fleet(['doordash', 'watching'], ['doordash', 'holding']))(platform), true, platform);
  }
  assert.equal(lookupBusy(fleet(['resy', 'backoff']))('resy'), true);
  assert.equal(lookupBusy(fleet(['resy', 'backoff']))('doordash'), false);
  assert.equal(lookupBusy(fleet(['doordash', 'backoff']))('doordash'), true);
  assert.equal(lookupBusy(fleet(['doordash', 'backoff']))('resy'), false);
});

test('a loop logs when its restaurant is switched on or off, but not when it starts', async () => {
  let t = 0;
  const events = [];
  const entry = { id: 'humm', ref: { current: null }, store: { appendEvent: e => events.push(e.kind) },
    machine: { tick: async () => ({ delayMs: 60_000 }), off: () => {} } };
  await runLoop({ entry, notifier: { send: async () => {} }, heal: async () => [], now: () => t,
    sleep: async ms => { t += ms; }, enabled: () => !(t >= 60_000 && t < 90_000), exists: () => t < 200_000,
    attach: async () => ({ adapter: {}, close: async () => {} }) });
  assert.deepEqual(events.filter(k => k.startsWith('switched')), ['switched_off', 'switched_on']);
});

test('a restaurant added while the bot runs is reported, so the daily summary counts it from then', () => {
  const added = [];
  const roster = createRoster({ entries: [], makeEntry: x => ({ id: x.id }), startLoop: () => new Promise(() => {}), onAdded: e => added.push(e.id) });
  roster.sync([{ id: 'a' }]); // the bot's start: nothing is added
  roster.sync([{ id: 'a' }, { id: 'b' }]);
  assert.deepEqual(added, ['b']);
});

// Through the real link, five restaurants attaching at once share one minimized watch window, a tab each, and
// one restaurant's attach that fails leaves the others' tabs where they are.
import { createChromeLink } from '../src/browser.mjs';
import { botChrome } from './fake-chrome.mjs';

test('five restaurants attach at once through one link, and one failed attach leaves the others watching', async () => {
  const c = botChrome();
  c.normal.add('LOGIN');
  let connects = 0;
  const link = createChromeLink({ port: 9399, connect: async () => { connects++; return c.browser; } });
  const slugs = ['theeightysix', '450wbroadway', 'thecornerstore', 'one', 'two'];
  let lost = 0;
  const attached = await Promise.all(slugs.map(slug => attachDoorDash({ store: doorDashStore(slug), link, onLost: () => { lost++; } })));
  assert.deepEqual(c.made, ['C1']);
  assert.equal(c.contexts.get('C1').pages().length, 5);
  assert.deepEqual(c.opened().filter(o => o.browserContextId === 'C1').map(o => o.windowState ?? '-'), ['minimized', '-', '-', '-', '-']);
  assert.deepEqual(c.normal.pages().map(p => p.url()).sort(), ['about:blank', ...slugs.map(x => `https://www.doordash.com/reservations/r/${x}`)].sort());
  const send = c.session.send;
  c.session.send = async (method, params) => {
    if (method === 'Target.createTarget' && params.browserContextId === 'C1') throw new Error('Target page, context or browser has been closed');
    return send(method, params);
  };
  await assert.rejects(attachDoorDash({ store: doorDashStore('three'), link }), /has been closed/);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(lost, 0);
  assert.ok(attached.every(a => !a.watchPage.isClosed()));
  await link.browser();
  assert.equal(connects, 2); // the next try connects anew
});

// Closed, both windows of the bot Chrome stay away until each restaurant attaches again at its next look (2026-12-27).
test('with both windows of the bot Chrome closed, five restaurants attach again in turn into one minimized window each for booking and watching', async () => {
  const c = botChrome();
  c.normal.add('LOGIN');
  const link = createChromeLink({ port: 9399, connect: async () => c.browser });
  const slugs = ['theeightysix', '450wbroadway', 'thecornerstore', 'one', 'two'];
  const attached = [];
  for (const slug of slugs) attached.push(await attachDoorDash({ store: doorDashStore(slug), link }));
  const before = c.opened().length;
  for (const tab of [...c.normal.pages(), ...c.contexts.get('C1').pages()]) await tab.close();
  for (const [i, slug] of slugs.entries()) await attachDoorDash({ store: doorDashStore(slug), link, previous: attached[i] });
  // A tab for booking, then one for watching, each in the background. No context named is Chrome's default, the normal one.
  assert.deepEqual(c.opened().slice(before).map(o => [o.browserContextId ?? 'NORMAL', o.background, o.windowState ?? '-']), [
    ['NORMAL', true, 'minimized'], ['C1', true, 'minimized'],
    ...slugs.slice(1).flatMap(() => [['NORMAL', true, '-'], ['C1', true, '-']]),
  ]);
  assert.deepEqual(c.normal.pages().map(p => p.url()), slugs.map(x => `https://www.doordash.com/reservations/r/${x}`));
});

test('main sends its start message to the channels in .env', async () => {
  const TOPIC = 'invented_topic_0123456789_abcdefghijk';
  const posts = [];
  const ntfy = http.createServer((req, res) => {
    let d = '';
    req.on('data', c => { d += c; });
    req.on('end', () => { posts.push(JSON.parse(d)); res.end('{}'); });
  });
  await new Promise(r => ntfy.listen(0, '127.0.0.1', r));
  const bot = startMain(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-main-ntfy-')),
    { NTFY_TOPIC: TOPIC, NTFY_SERVER: `http://127.0.0.1:${ntfy.address().port}` });
  try {
    await waitForDashboard(bot);
    for (let i = 0; i < 100 && !posts.length; i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(posts[0]?.topic, TOPIC);
    assert.equal(posts[0]?.title, 'table-sniper');
  } finally {
    const gone = bot.exitCode === null && bot.signalCode === null ? new Promise(res => bot.once('exit', res)) : null;
    bot.kill();
    await gone;
    ntfy.close();
  }
});

// Telegram takes commands, and Slack only brings the alerts. offline.mjs prints each request instead of sending it.
test('main tells the dashboard which of the apps the rules can have been changed from', async () => {
  const bot = startMain(seededDir('ts-main-chats-'), { TELEGRAM_BOT_TOKEN: '123456789:invented', TELEGRAM_CHAT_ID: '42',
    SLACK_WEBHOOK_URL: ['https://hooks.slack.com/services', 'TINVENTED', 'BINVENTED', 'anInventedSecretOfSlack0'].join('/') },
  ['--import', new URL('./offline.mjs', import.meta.url).href, MAIN, '--fake']);
  try {
    const token = /const TOKEN = '([0-9a-f]+)'/.exec((await waitForDashboard(bot)).body)[1];
    const headers = { 'x-dashboard-token': token };
    assert.deepEqual(JSON.parse((await get('/api/board', headers)).body).channels, ['Telegram', 'Slack']);
    const stale = await write('PUT', '/api/rules', {}, { ...headers, 'x-rules-rev': 'an-older-one' });
    assert.equal(stale.status, 409);
    assert.match(JSON.parse(stale.body).errors[0], /meanwhile, from Telegram or another tab\./);
  } finally {
    await stop(bot);
  }
});

// The program at another time of day, with the minute of its timers a tenth of a second long.
const startedAt = iso => ['--import', `data:text/javascript,${encodeURIComponent(`(${ms => {
  const Real = Date;
  const ahead = ms - Real.now();
  globalThis.Date = class extends Real {
    constructor(...args) { super(...(args.length ? args : [Real.now() + ahead])); }
    static now() { return Real.now() + ahead; }
  };
  const every = setInterval;
  globalThis.setInterval = (f, gap, ...rest) => every(f, gap === 60_000 ? 100 : gap, ...rest);
}})(${Date.parse(iso)})`)}`, MAIN, '--fake'];

test('the bot sends its summary in the evening, and a restart sends no second one', async () => {
  const posts = [];
  const ntfy = http.createServer((req, res) => {
    let d = '';
    req.on('data', c => { d += c; });
    req.on('end', () => { posts.push(JSON.parse(d)); res.end('{}'); });
  });
  await new Promise(r => ntfy.listen(0, '127.0.0.1', r));
  const dir = seededDir('ts-main-digest-');
  const summaries = () => posts.filter(p => p.message.startsWith('📊 Daily summary')).length;
  const evening = async (iso, meanwhile) => {
    const bot = startMain(dir, { NTFY_TOPIC: 'invented_topic_0123456789_abcdefghijk', NTFY_SERVER: `http://127.0.0.1:${ntfy.address().port}` }, startedAt(iso));
    try { await waitForDashboard(bot); await meanwhile(); } finally { await stop(bot); }
  };
  try {
    // The bot notes its summary once the app has taken it. Stopped before that, it would send it again, and rightly so.
    const store = createStore(dir);
    const noted = () => store.readEvents(Infinity).some(e => e.kind === 'digest');
    await evening('2026-12-23T03:10:00Z', async () => { for (let i = 0; i < 100 && !noted(); i++) await new Promise(r => setTimeout(r, 100)); }); // 22:10 in New York
    assert.equal(summaries(), 1);
    for (let i = 0; i < 900; i++) store.appendEvent({ at: new Date(Date.parse('2026-12-23T03:12:00Z') + i * 4_000).toISOString(), kind: 'list_error', restaurant: 'eightysix', http: 500 });
    await evening('2026-12-23T04:20:00Z', () => new Promise(r => setTimeout(r, 1_500))); // 23:20, for a quarter of an hour
    assert.equal(summaries(), 1);
  } finally {
    ntfy.close();
  }
});

// Ends a bot and waits until it is gone, so the next test can listen on its port.
async function stop(bot) {
  const gone = bot.exitCode === null && bot.signalCode === null ? new Promise(res => bot.once('exit', res)) : null;
  bot.kill();
  await gone;
}

// The settings come from .env as well as from the environment (src/env.mjs); TS_ENV_FILE names a file of the test's own in
// its place. startMain gives the port in the environment too, so a bot that missed the one in the file never starts on
// 8686, the live bot's.
test('main uses TS_DATA_DIR from the env file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-main-env-'));
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, `TS_DATA_DIR=${path.join(dir, 'data')}\nTS_DASHBOARD_PORT=${PORT}\n`);
  const bot = startMain(undefined, { TS_ENV_FILE: file }); // no TS_DATA_DIR in its environment
  try {
    await waitForDashboard(bot);
    assert.ok(fs.existsSync(path.join(dir, 'data', 'rules.json')), 'the bot keeps its data in the folder the file names');
  } finally {
    await stop(bot);
  }
});

// The whole way, in the bot itself: a restaurant with slow checks is switched off, removed and added back within a minute,
// while its loop is in the nap of about 10 minutes that follows a sweep.
test('in the running bot, a restaurant removed and added back starts clean within seconds', { timeout: 60_000 }, async () => {
  const [from, to] = [-1, 1].map(hours => zonedParts(new Date(Date.now() + hours * 3_600_000)).timeStr); // whatever the hour it runs at
  const slowly = { ...structuredClone(EIGHTYSIX), schedule: { ...structuredClone(EIGHTYSIX.schedule), fastWindows: [], slow: { from, to, everyMin: 10 } } };
  const dir = seededDir('ts-main-again-', { version: 2, pauses: [], restaurants: [slowly] });
  const bot = startMain(dir);
  try {
    const token = { 'x-dashboard-token': /const TOKEN = '([0-9a-f]+)'/.exec((await waitForDashboard(bot)).body)[1] };
    const status = async () => JSON.parse((await get('/api/status', token)).body);
    const statusOnce = async cond => { // the first status that will do, or the last one after 20 s
      for (let i = 0; ; i++) {
        const all = await status();
        if (cond(all) || i >= 200) return all;
        await new Promise(r => setTimeout(r, 100));
      }
    };
    const [before] = await statusOnce(([s]) => s?.lastOkAt && Date.parse(s.nextTickAt) - Date.now() > 60_000);
    assert.ok(Date.parse(before.nextTickAt) - Date.now() > 60_000, 'its sweep is done, and the loop naps');
    const rules = await get('/api/rules', token);
    const off = { ...JSON.parse(rules.body), restaurants: [{ ...slowly, enabled: false }] };
    assert.equal((await write('PUT', '/api/rules', off, { ...token, 'x-rules-rev': rules.headers['x-rules-rev'] })).status, 200);
    assert.equal((await write('DELETE', '/api/restaurants/eightysix', undefined, token)).status, 200);
    assert.deepEqual(createStore(dir).readStates().restaurants, {});
    const added = await post('/api/restaurants', { link: 'https://www.doordash.com/reservations/r/theeightysix' }, token);
    assert.deepEqual([added.status, JSON.parse(added.body).restaurant.id], [201, 'eightysix']);
    const [after] = await statusOnce(all => all.length === 1 && all[0].lastOkAt === null);
    assert.deepEqual([after?.id, after?.phase, after?.lastTickAt, after?.lastOkAt], ['eightysix', 'disabled', null, null]);
    assert.deepEqual(createStore(dir).readStates().restaurants, {});
  } finally {
    await stop(bot);
  }
});

// With two bots on one computer, the port says which Chrome a restaurant connected to.
test('chrome_connected carries the port of the bot Chrome', async () => {
  const dir = seededDir('ts-main-port-');
  const bot = startMain(dir, { TS_CDP_PORT: '9399' });
  try {
    await waitForDashboard(bot);
    const connected = () => createStore(dir).readEvents(500).filter(e => e.kind === 'chrome_connected');
    for (let i = 0; i < 50 && !connected().length; i++) await new Promise(r => setTimeout(r, 100));
    assert.deepEqual(connected().map(e => [e.restaurant, e.fake, e.port]), [['eightysix', true, 9399]]);
  } finally {
    await stop(bot);
  }
});

// Not in fake mode: the loop attaches for real. A heal that fails is passed over in silence, so one that never got the port
// would show nowhere else. offline.mjs prints each request instead of sending it, so nothing reaches a Chrome.
test('main reaches its Chrome only on TS_CDP_PORT: to close dead tabs, to connect, and to see whether it is up', async () => {
  const dir = seededDir('ts-main-cdp-');
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, 'TS_CDP_PORT=9399\n');
  const bot = startMain(dir, { TS_ENV_FILE: file, TS_CDP_PORT: undefined }, ['--import', new URL('./offline.mjs', import.meta.url).href, MAIN]);
  let out = '';
  bot.stdout.on('data', c => { out += c; });
  const asked = () => [...new Set([...out.matchAll(/^request: (.+)\n/gm)].map(m => m[1]))].sort();
  try {
    for (let i = 0; i < 100 && asked().length < 3 && bot.exitCode === null; i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(bot.exitCode, null, `the bot stopped: ${bot.said}`);
    assert.deepEqual(asked(), ['http://127.0.0.1:9399', 'http://127.0.0.1:9399/json/list', 'http://127.0.0.1:9399/json/version']);
  } finally {
    await stop(bot);
  }
});
