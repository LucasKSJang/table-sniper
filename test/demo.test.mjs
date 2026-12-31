import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createStore } from '../src/store.mjs';
import { validateRules, modeFor, partySizesOf } from '../src/rules.mjs';
import { catalogEntry } from '../src/catalog.mjs';
import { summarize } from '../src/report.mjs';
import { zonedParts, addDays } from '../src/time.mjs';
import { createDashboard } from '../src/dashboard/server.mjs';
import { modeOf } from '../src/dashboard/board.mjs';
import { seedDemo, demoFleet, DEMO_WANTS, demoRules } from '../src/dashboard/demo.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/demo.mjs', import.meta.url));
const SRC_DEMO = fileURLToPath(new URL('../src/dashboard/demo.mjs', import.meta.url));
const NOW = new Date('2026-12-21T15:20:00Z');

const freshDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ts-demotest-'));
// The demo makes a temporary folder of its own, and here it goes into one of the test's. On Windows child.kill() ends a program
// before it can clear anything away.
const demoEnv = (tmp, settings) => ({ ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp, ...settings });

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

const get = (port, p, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, headers }, res => {
    let d = '';
    res.on('data', c => { d += c; });
    res.on('end', () => resolve({ status: res.statusCode, body: d }));
  }).on('error', reject);
});

test('seeded demo data validates and is invented', () => {
  const dir = freshDir();
  seedDemo(dir, NOW);
  const store = createStore(dir);
  const rules = store.readRules();
  assert.equal(validateRules(rules).ok, true);
  assert.equal(rules.restaurants.length, 14);
  const on = rules.restaurants.filter(x => x.enabled);
  assert.equal(on.length, 5);
  const today = zonedParts(NOW).dateStr;
  for (const x of rules.restaurants) {
    assert.deepEqual(x.wants, x.enabled ? DEMO_WANTS : []);
    assert.deepEqual(x.rules, x.enabled ? demoRules(today, x.id) : []);
  }
  assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir())));
  // The fast window 35 minutes ahead belongs to a restaurant that is on.
  const target = zonedParts(new Date(NOW.getTime() + 35 * 60_000)).timeStr;
  assert.ok(on.some(x => x.schedule.fastWindows.some(w => w.start === target)), `a window starts at ${target}`);
  // The state, events and observations
  const st = demoFleet(store, NOW).status();
  assert.equal(st.filter(s => s.awaiting).length, 1);
  assert.equal(st.filter(s => s.handoffs.length).length, 1);
  assert.equal(st.filter(s => s.booked).length, 1);
  const alerts = store.readEvents(500).filter(e => e.kind === 'slot_alert' && NOW.getTime() - Date.parse(e.at) < 3_600_000);
  assert.equal(alerts.length, 1);
  const days = new Set(store.readObservations().filter(o => o.slots.length).map(o => zonedParts(new Date(o.at)).dateStr));
  assert.ok(days.size >= 5, `tables on ${days.size} dates`);
  for (const d of days) assert.ok(d >= addDays(today, -7) && d <= today, d);
  for (const x of on) assert.ok(summarize(store.forRestaurant(x.id).readObservations()).appearances > 0, x.id);
});

// "Checks and tables seen" in a panel has to fit what stands above it about the release time.
test('the demo shows tables at a release only where there is one, and elsewhere tables for the same evening', () => {
  const dir = freshDir();
  seedDemo(dir, NOW);
  const store = createStore(dir);
  for (const x of store.readRules().restaurants.filter(r => r.enabled)) {
    const released = catalogEntry(x.id).schedule.fastWindows.length > 0;
    const checks = store.forRestaurant(x.id).readObservations();
    assert.deepEqual([...new Set(checks.map(o => o.mode))], [released ? 'fast' : 'slow'], x.id);
    assert.deepEqual(Object.keys(summarize(checks).byOffset), [String(released ? x.daysAhead : 0)], x.id);
  }
});

test('seeded rules validate for any time of day', () => {
  for (const iso of ['2026-12-21T00:10:00Z', '2026-12-21T04:40:00Z', '2026-12-21T12:00:00Z', '2026-12-21T23:50:00Z']) {
    const dir = freshDir();
    seedDemo(dir, new Date(iso));
    assert.equal(validateRules(createStore(dir).readRules()).ok, true, iso);
  }
});

// The pictures in the README come from this data, so a row never says something else than its ticket: a restaurant on Links
// only holds nothing, books nothing and hands nothing over, and nothing is booked for real in test mode. No table is further ahead
// than the restaurant looks, and none is seen at a restaurant that rests with a booking.
test('each restaurant shows only what the bot does in its mode, whatever day it is', () => {
  for (let day = 0; day < 7; day++) {
    const now = new Date(NOW.getTime() + day * 86_400_000);
    const today = zonedParts(now).dateStr;
    const dir = freshDir();
    seedDemo(dir, now);
    const store = createStore(dir);
    const rules = Object.fromEntries(store.readRules().restaurants.map(x => [x.id, x]));
    const seen = { asked: 0, booked: 0, linked: 0 };
    const isWatched = (x, slot, at) => {
      assert.ok(partySizesOf(x).includes(slot.partySize), `${today}: ${x.name} watches for ${slot.partySize}`);
      const seen = zonedParts(new Date(at)).dateStr;
      assert.ok(slot.date <= addDays(seen, x.daysAhead), `${today}: ${x.name} looks ${x.daysAhead} days ahead, and saw ${slot.date} on ${seen}`);
    };
    for (const s of demoFleet(store).status()) {
      const x = rules[s.id];
      for (const { slot, at = now } of [s.awaiting, ...s.handoffs].filter(Boolean)) {
        assert.equal(modeOf(x, today), 'hold', `${today}: ${x.name} asks first`);
        assert.equal(modeFor(slot, x).mode, 'approve', `${today}: the table at ${x.name} is one the bot asks about`);
        isWatched(x, slot, at);
        seen.asked += 1;
      }
      if (s.booked) {
        assert.equal(modeOf(x, today), 'book', `${today}: ${x.name} is booked by a rule`);
        assert.deepEqual([s.booked.via, modeFor(s.booked.slot, x).mode, x.testMode], ['auto', 'auto', false], `${today}: ${x.name}`);
        assert.ok(s.lastTickAt <= s.booked.at, 'a booked restaurant is not checked any more');
        assert.deepEqual(store.forRestaurant(x.id).readObservations().filter(o => o.at > s.booked.at), [], `${today}: no check of ${x.name} after its booking`);
        isWatched(x, s.booked.slot, s.booked.at);
        seen.booked += 1;
      }
    }
    for (const e of store.readEvents(500).filter(e => e.kind === 'slot_alert')) {
      const x = rules[e.restaurant];
      assert.equal(modeOf(x, today), 'links', `${today}: ${x.name} sends a link and nothing else`);
      assert.notEqual(modeFor(e.slot, x).mode, 'skip', `${today}: a link for a table at ${x.name} that is wanted`);
      isWatched(x, e.slot, e.at);
      seen.linked += 1;
    }
    assert.deepEqual(seen, { asked: 2, booked: 1, linked: 2 }, today);
  }
});

test('the demo fleet answers accepted and clears the entry', async () => {
  const dir = freshDir();
  seedDemo(dir, NOW);
  const fleet = demoFleet(createStore(dir), NOW);
  const [a] = fleet.status().filter(s => s.awaiting);
  assert.equal(fleet.decide('nope', 'confirm'), 'unknown');
  assert.equal(fleet.decide(a.awaiting.holdId, 'confirm'), 'accepted');
  assert.equal(fleet.status().filter(s => s.awaiting).length, 0);
  const [h] = fleet.status().filter(s => s.handoffs.length);
  assert.equal(await fleet.handoff(h.handoffs[0].holdId, true), 'accepted');
  assert.equal(fleet.status().filter(s => s.handoffs.length).length, 0);
  assert.equal(fleet.clearBooked('nope'), false);
});

test('the demo data works with the real dashboard', async () => {
  const dir = freshDir();
  seedDemo(dir, NOW);
  const store = createStore(dir);
  const dash = createDashboard({ store, fleet: demoFleet(store, NOW), port: 0, token: 'tok', channels: ['telegram'] });
  const port = await dash.listen();
  try {
    const h = { 'x-dashboard-token': 'tok' };
    const first = store.readRules().restaurants.find(x => x.enabled).id;
    assert.equal((await get(port, `/api/report?restaurant=${first}`, h)).status, 200);
    assert.ok(JSON.parse((await get(port, '/api/events', h)).body).length > 0);
    assert.equal((await get(port, '/api/catalog', h)).status, 200);
  } finally { await dash.close(); }
});

test('the demo pauses as the bot does: its statuses and its board say the same', async () => {
  const dir = freshDir();
  seedDemo(dir, new Date());
  const store = createStore(dir);
  const dash = createDashboard({ store, fleet: demoFleet(store), port: 0, token: 'tok' });
  const port = await dash.listen();
  try {
    const read = async p => JSON.parse((await get(port, p, { 'x-dashboard-token': 'tok' })).body);
    const paused = async () => { const all = await read('/api/status'); return [Boolean((await read('/api/board')).pause), all.every(s => s.pause), all.filter(s => s.phase === 'paused').length]; };
    assert.deepEqual(await paused(), [false, false, 0]);
    const rules = store.readRules();
    store.writeRules({ ...rules, pauses: [{ id: 'p1', from: '2026-01-01T00:00', to: null, source: 'dashboard' }] }, 'dashboard');
    assert.deepEqual(await paused(), [true, true, 4]); // of the five switched on, one is booked, which it says first
  } finally { await dash.close(); }
});

test('demo serves the board', async () => {
  const [port, tmp] = [await freePort(), freshDir()];
  const child = spawn(process.execPath, [SCRIPT], { env: demoEnv(tmp, { TS_DEMO_PORT: String(port) }), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', c => { out += c; });
  try {
    for (let i = 0; i < 100 && !out.includes(`http://127.0.0.1:${port}`); i++) await new Promise(r => setTimeout(r, 100));
    assert.match(out, new RegExp(`http://127\\.0\\.0\\.1:${port}`));
    const page = await get(port, '/');
    assert.equal(page.status, 200);
    const token = /const TOKEN = '([0-9a-f]+)'/.exec(page.body)[1];
    const st = JSON.parse((await get(port, '/api/status', { 'x-dashboard-token': token })).body);
    assert.equal(st.filter(s => s.awaiting).length, 1);
    assert.equal(st.filter(s => s.handoffs.length).length, 1);
    assert.equal(st.filter(s => s.booked).length, 1);
    assert.equal(fs.readdirSync(tmp).length, 1);
    const gone = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await gone;
    if (process.platform !== 'win32') assert.deepEqual(fs.readdirSync(tmp), [], 'it takes its folder with it');
  } finally { child.kill(); }
});

// A plain argument, because no shell of Windows takes a setting in front of a command. It goes before TS_DEMO_PORT.
test('the demo takes its port as an argument', async () => {
  const [port, other] = [await freePort(), await freePort()];
  const child = spawn(process.execPath, [SCRIPT, String(port)], { env: demoEnv(freshDir(), { TS_DEMO_PORT: String(other) }), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', c => { out += c; });
  try {
    for (let i = 0; i < 100 && !out.includes('http://'); i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(out, `Demo dashboard (invented data): http://127.0.0.1:${port}\n`);
    assert.equal((await get(port, '/')).status, 200);
  } finally { child.kill(); }
});

test('the demo says so when its port is taken, and leaves no folder behind', async () => {
  const other = net.createServer();
  await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
  const { port } = other.address();
  const tmp = freshDir();
  try {
    for (const [args, settings] of [[[String(port)], {}], [[], { TS_DEMO_PORT: String(port) }]]) {
      const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: demoEnv(tmp, settings), timeout: 10_000 });
      assert.deepEqual([r.status, r.stdout, r.stderr], [1, '',
        `Port ${port} is in use, perhaps by another demo. Close that one, or type npm run demo ${port + 1} to use another port.\n`]);
      assert.deepEqual(fs.readdirSync(tmp), []);
    }
  } finally { other.close(); }
});

test('a port that is none is answered with one sentence, and nothing is left behind', () => {
  const tmp = freshDir();
  const says = (args, settings = { TS_DEMO_PORT: '' }) => { const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: demoEnv(tmp, settings), timeout: 10_000 }); return [r.status, r.stdout, r.stderr]; };
  const sentence = but => [1, '', `The demo needs a port number from 1024 to 65535, for example npm run demo 8691, but ${but}.\n`];
  for (const typed of ['8691x', 'eight', '80', '65536', '8691.5', '-1', '0']) assert.deepEqual(says([typed]), sentence(`you typed ${typed}`));
  assert.deepEqual(says([], { TS_DEMO_PORT: '8691x' }), sentence('TS_DEMO_PORT is 8691x'));
  assert.deepEqual(says(['8691x'], { TS_DEMO_PORT: '8692' }), sentence('you typed 8691x')); // what is typed goes first, right or wrong
  assert.deepEqual(fs.readdirSync(tmp), []);
});

test('the demo touches no Chrome or channel module', () => {
  for (const f of [SCRIPT, SRC_DEMO]) {
    const text = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(text, /browser\.mjs/, f);
    assert.doesNotMatch(text, /channels\//, f);
  }
});
