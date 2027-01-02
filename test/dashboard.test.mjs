import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createStore, DEFAULT_STATE } from '../src/store.mjs';
import { createDashboard } from '../src/dashboard/server.mjs';
import { catalogEntry, fromCatalog, restaurantLink } from '../src/catalog.mjs';
import { ROSTER_MAX } from '../src/rules.mjs';
import { EIGHTYSIX, PRESETS, baseRules, seededDir } from './rules-fixtures.mjs';

function req(port, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

async function start({ timeZone, channels, chats, lookup, rules, now, status = () => [{ id: 'eightysix', phase: 'watching' }] } = {}) {
  const store = createStore(seededDir('ts-dash-', rules));
  const cleared = [];
  const fleet = {
    status,
    clearBooked: id => { if (id !== 'eightysix') return false; cleared.push(id); return true; },
  };
  const dash = createDashboard({ store, fleet, port: 0, token: 'tok', lookup, ...(timeZone ? { timeZone } : {}), ...(channels ? { channels } : {}), ...(chats ? { chats } : {}), ...(now ? { now } : {}) });
  const port = await dash.listen();
  // Writes carry the current rules revision, as the page does.
  const currentRev = async () => (await req(port, { path: '/api/rules', headers: { 'x-dashboard-token': 'tok' } })).headers['x-rules-rev'];
  const write = async (method, p, body, origin = `http://127.0.0.1:${port}`, rev) =>
    req(port, { method, path: p, body, headers: { 'x-dashboard-token': 'tok', origin, 'content-type': 'application/json',
      'x-rules-rev': rev ?? await currentRev() ?? '' } });
  return { store, dash, port, write, currentRev, cleared };
}
const testModeOff = r => { const n = structuredClone(r); n.restaurants[0].testMode = false; return n; };

test('the page is served with the session token', async () => {
  const { port, dash } = await start();
  const r = await req(port);
  assert.equal(r.status, 200);
  assert.match(r.body, /const TOKEN = 'tok'/);
  assert.match(r.body, /const ON_MAX = Number\('5'\)/); // the cap the server checks (2026-12-05)
  await dash.close();
});

test('API calls need the token, and status lists every restaurant', async () => {
  const { port, dash } = await start();
  assert.equal((await req(port, { path: '/api/status' })).status, 403);
  const ok = await req(port, { path: '/api/status', headers: { 'x-dashboard-token': 'tok' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body), [{ id: 'eightysix', phase: 'watching' }]);
  await dash.close();
});

// The URL parser refuses the paths '//' and '/\' (a slash, then a backslash), and the throw stopped the bot; any web page
// open on the computer could send one. Now they are a 400, and the bot keeps answering.
test('a path the URL parser refuses is a 400, and the bot keeps answering', async () => {
  const { port, dash } = await start();
  try {
    for (const p of ['//', '/\\']) {
      const r = await req(port, { path: p, headers: { 'x-dashboard-token': 'tok' } });
      assert.equal(r.status, 400, p);
      assert.deepEqual(JSON.parse(r.body), { error: 'bad path' }, p);
    }
    assert.equal((await req(port)).status, 200);
  } finally {
    await dash.close();
  }
});

// A throw no route answers becomes a 500 instead of an unhandled rejection, which would stop the bot.
test('a throw the routes do not answer is a 500, and the bot keeps answering', async () => {
  const faults = [
    () => [{ id: 'eightysix', checks: 1n }], // a status that cannot be written as JSON
    () => { throw null; }, // nothing the route's own catch can read
  ];
  for (const status of faults) {
    const { port, dash } = await start({ status });
    try {
      const r = await req(port, { path: '/api/status', headers: { 'x-dashboard-token': 'tok' } });
      assert.equal(r.status, 500);
      assert.equal(typeof JSON.parse(r.body).error, 'string');
      assert.equal((await req(port)).status, 200);
    } finally {
      await dash.close();
    }
  }
});

test('a foreign Host header is refused (DNS rebinding)', async () => {
  const { port, dash } = await start();
  const r = await req(port, { path: '/api/status', headers: { host: 'evil.example', 'x-dashboard-token': 'tok' } });
  assert.equal(r.status, 421);
  await dash.close();
});

test('writes need a same-origin Origin header (CSRF)', async () => {
  const { dash, store, write } = await start();
  const body = JSON.stringify(testModeOff(store.readRules()));
  assert.equal((await write('PUT', '/api/rules', body, 'https://evil.example')).status, 403);
  assert.equal(store.readRules().restaurants[0].testMode, true);
  assert.equal((await write('PUT', '/api/rules', body)).status, 200);
  assert.equal(store.readRules().restaurants[0].testMode, false);
  await dash.close();
});

test('invalid rules come back as a list of errors and change nothing', async () => {
  const { dash, store, write } = await start();
  const bad = store.readRules();
  bad.restaurants[0].partySize = 9;
  const r = await write('PUT', '/api/rules', JSON.stringify(bad));
  assert.equal(r.status, 400);
  assert.ok(JSON.parse(r.body).errors.some(e => e.includes('partySize')));
  assert.equal(store.readRules().restaurants[0].partySize, 2);
  assert.equal((await write('PUT', '/api/rules', '{not json')).status, 400);
  await dash.close();
});

test('switching on a sixth restaurant is refused with words the user can act on', async () => {
  const { port, dash, write, store } = await start();
  const r = store.readRules();
  for (let i = 1; i <= 5; i++) {
    r.restaurants.push({ ...structuredClone(PRESETS.carbone), id: `c${i}`, name: `C${i}`, enabled: true,
      schedule: { ...PRESETS.carbone.schedule, fastWindows: [{ start: `0${i}:00`, end: `0${i}:05` }], fastIntervalSec: { min: 12, max: 15 } } });
  }
  const res = await write('PUT', '/api/rules', JSON.stringify(r));
  assert.equal(res.status, 400);
  assert.deepEqual(JSON.parse(res.body).errors, ['Up to 5 restaurants can be on at once. Switch one off first.']);
  r.restaurants[1].enabled = false;
  assert.equal((await write('PUT', '/api/rules', JSON.stringify(r))).status, 200);
  await dash.close();
});

// The reset goes through the fleet, for one named restaurant.
test('reset-booked clears one restaurant through the fleet, and refuses an unknown one', async () => {
  const { dash, write, cleared } = await start();
  assert.equal((await write('POST', '/api/reset-booked', JSON.stringify({ restaurant: 'eightysix' }))).status, 200);
  assert.deepEqual(cleared, ['eightysix']);
  assert.equal((await write('POST', '/api/reset-booked', JSON.stringify({ restaurant: 'nope' }))).status, 400);
  assert.equal((await write('POST', '/api/reset-booked', '')).status, 400);
  await dash.close();
});

test('an oversized body is refused with 413', async () => {
  const { dash, write } = await start();
  assert.equal((await write('PUT', '/api/rules', 'x'.repeat(300 * 1024))).status, 413);
  await dash.close();
});

test('report is per restaurant, and events are JSON', async () => {
  const { port, dash, store } = await start();
  store.appendObservation({ at: '2026-10-12T13:00:00Z', status: 'ok', dates: ['2026-10-26'], slots: [{ date: '2026-10-26', time: '19:00' }] });
  const get = p => req(port, { path: p, headers: { 'x-dashboard-token': 'tok' } });
  assert.equal(JSON.parse((await get('/api/report?restaurant=eightysix')).body).appearances, 1);
  assert.equal(JSON.parse((await get('/api/report')).body).appearances, 1); // defaults to the first restaurant
  assert.equal((await get('/api/report?restaurant=nope')).status, 404);
  assert.ok(Array.isArray(JSON.parse((await get('/api/events?limit=5')).body)));
  await dash.close();
});

// A login that is out is written at every check, and half a day of that would push earlier links out of the page.
test('events that only repeat take no room, and the limit counts the others', async t => {
  const { port, dash, store } = await start();
  t.after(() => dash.close());
  const at = minute => new Date(Date.parse('2026-12-22T12:00:00Z') + minute * 60_000).toISOString(); // from 07:00 in New York on
  const alert = (minute, time) => ({ at: at(minute), kind: 'slot_alert', restaurant: 'eightysix', slot: { date: '2026-12-26', time, partySize: 2 } });
  const get = async (query = '') => JSON.parse((await req(port, { path: `/api/events${query}`, headers: { 'x-dashboard-token': 'tok' } })).body);
  const written = [alert(0, '19:30'), alert(1, '20:00'), { at: at(2), kind: 'restaurant_added', restaurant: 'lilia' }];
  for (let m = 3; m < 703; m++) written.push({ at: at(m), kind: 'logged_out', restaurant: m % 2 ? 'carbone' : 'lilia' });
  for (const e of written) store.appendEvent(e);
  const news = [...written.slice(0, 3), ...written.slice(-2)]; // the newest logout of each restaurant, in the order of the log
  assert.deepEqual(await get('?limit=200'), news);
  assert.deepEqual(await get(), news);
  assert.deepEqual(await get('?limit=3'), news.slice(-3));
  assert.deepEqual(store.readEvents(Infinity), written); // the log keeps them all: the evening summary reads it
  // Never more than 500, whatever is asked for, and 50 where nothing is.
  for (let i = 0; i < 600; i++) store.appendEvent({ at: at(710 + i), kind: 'held', restaurant: 'lilia', slot: { date: '2026-12-26', time: '19:30', partySize: i } });
  for (const [query, count] of [['?limit=9999', 500], ['', 50], ['?limit=no', 50], ['?limit=-5', 1]]) assert.equal((await get(query)).length, count, query);
  assert.equal((await get('?limit=1'))[0].slot.partySize, 599);
});

test('a second dashboard on the same port fails with EADDRINUSE (single-instance lock)', async () => {
  const { port, dash, store } = await start();
  const second = createDashboard({ store, fleet: { status: () => [] }, port });
  await assert.rejects(() => second.listen(), { code: 'EADDRINUSE' });
  await dash.close();
});

// A stale page must not overwrite rules changed from a chat app or another tab.
test('rules writes need the current revision: missing is 428, stale is 409', async () => {
  const { dash, store, write, currentRev } = await start();
  try {
    const rev = await currentRev();
    assert.match(rev, /^[0-9a-f]{16}$/);
    const r = store.readRules();
    r.pauses.push({ id: 'p1', from: '2026-10-12T12:00', to: null, source: 'telegram' }); // a change made elsewhere
    assert.equal(store.writeRules(r, 'telegram').ok, true);
    const stale = await write('PUT', '/api/rules', JSON.stringify({ ...r, pauses: [] }), undefined, rev);
    assert.equal(stale.status, 409);
    assert.equal(store.readRules().pauses.length, 1);
    const missing = await write('PUT', '/api/rules', JSON.stringify(r), undefined, '');
    assert.equal(missing.status, 428);
    assert.equal((await write('PUT', '/api/rules', JSON.stringify(testModeOff(r)))).status, 200);
  } finally {
    await dash.close();
  }
});

test('saving one restaurant from the page leaves the other one untouched', async () => {
  const { dash, store, write } = await start();
  try {
    const r = store.readRules();
    r.restaurants.push(structuredClone(PRESETS.carbone));
    assert.equal(store.writeRules(r, 'dashboard').ok, true);
    const next = store.readRules();
    next.restaurants[0].partySize = 4;
    assert.equal((await write('PUT', '/api/rules', JSON.stringify(next))).status, 200);
    assert.deepEqual(store.readRules().restaurants[1], PRESETS.carbone);
    assert.equal(store.readRules().restaurants[0].partySize, 4);
  } finally {
    await dash.close();
  }
});

// The panels, Settings and the setup save through the same check.
test('a save with an unknown time zone is refused and changes nothing', async () => {
  const { dash, store, write } = await start();
  try {
    const r = await write('PUT', '/api/rules', JSON.stringify({ ...store.readRules(), timeZone: 'Mars/Phobos' }));
    assert.equal(r.status, 400);
    assert.deepEqual(JSON.parse(r.body), { errors: ["That isn't a time zone name, like America/New_York or Europe/London."] });
    assert.equal(store.readRules().timeZone, undefined);
  } finally {
    await dash.close();
  }
});

test('the page is served in the configured time zone, New York unless told otherwise', async () => {
  const tokyo = await start({ timeZone: 'Asia/Tokyo' });
  try {
    const t = await req(tokyo.port);
    assert.match(t.body, /const TIME_ZONE = 'Asia\/Tokyo';/);
    assert.match(t.body, /All times are Tokyo time/);
    assert.doesNotMatch(t.body, /__TIME_ZONE__|__ZONE_CITY__/);
  } finally { await tokyo.dash.close(); }
  const ny = await start();
  try {
    const n = await req(ny.port);
    assert.match(n.body, /const TIME_ZONE = 'America\/New_York';/);
    assert.match(n.body, /All times are New York time/);
  } finally { await ny.dash.close(); }
});

// chats: those among the alert apps that take commands. Someone can have changed the rules there, and in no other.
test('a stale save names only the apps that take commands', async () => {
  const stale = async (channels, chats) => {
    const { dash, write } = await start({ channels, chats });
    try {
      const r = await write('PUT', '/api/rules', '{}', undefined, 'not-the-current-rev');
      assert.equal(r.status, 409);
      return JSON.parse(r.body).errors[0];
    } finally { dash.close?.(); }
  };
  assert.equal(await stale(['telegram', 'slack'], ['telegram']),
    'The rules changed meanwhile, from Telegram or another tab. The latest rules are loaded now; please make your change again.');
  assert.equal(await stale(['slack', 'discord', 'ntfy']),
    'The rules changed meanwhile, from another tab. The latest rules are loaded now; please make your change again.');
  assert.equal(await stale(['telegram', 'slack', 'discord', 'ntfy'], ['telegram', 'discord']),
    'The rules changed meanwhile, from Telegram, Discord or another tab. The latest rules are loaded now; please make your change again.');
});

// The dashboard decides and hands off through the fleet, in the chat apps' words.
async function startDeciding(answers = {}) {
  const store = createStore(seededDir('ts-dash-'));
  const calls = [];
  const fleet = {
    status: () => [],
    decide: (holdId, decision) => { calls.push(['decide', holdId, decision]); return answers.decide ?? 'accepted'; },
    handoff: async (holdId, booked) => { calls.push(['handoff', holdId, booked]); return answers.handoff ?? 'accepted'; },
  };
  const dash = createDashboard({ store, fleet, port: 0, token: 'tok' });
  const port = await dash.listen();
  const post = (p, body, { token = 'tok', origin = `http://127.0.0.1:${port}` } = {}) => req(port, { method: 'POST', path: p, body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { ...(token ? { 'x-dashboard-token': token } : {}), origin, 'content-type': 'application/json' } });
  return { dash, port, post, calls };
}

test('POST /api/decide passes the decision on and answers in the chat\'s words', async () => {
  const ok = await startDeciding();
  const r = await ok.post('/api/decide', { holdId: 'h1', decision: 'confirm' });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { result: 'accepted', text: 'Confirming now.' });
  assert.deepEqual(ok.calls, [['decide', 'h1', 'confirm']]);
  await ok.dash.close();
  const gone = await startDeciding({ decide: 'unknown' });
  assert.deepEqual(JSON.parse((await gone.post('/api/decide', { holdId: 'h1', decision: 'manual' })).body),
    { result: 'unknown', text: 'That table was already released.' });
  await gone.dash.close();
});

test('POST /api/handoff records the answer', async () => {
  const ok = await startDeciding();
  const r = await ok.post('/api/handoff', { holdId: 'h2', booked: true });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), { result: 'accepted', text: 'Recorded as booked.' });
  assert.deepEqual(ok.calls, [['handoff', 'h2', true]]);
  await ok.dash.close();
  const locked = await startDeciding({ handoff: 'locked' });
  assert.deepEqual(JSON.parse((await locked.post('/api/handoff', { holdId: 'h2', booked: false })).body),
    { result: 'locked', text: "A booking is still recorded for this restaurant. To start watching again, tap [Watch again] under the bot's answer, or press 'Forget this booking' on the dashboard." });
  await locked.dash.close();
});

test('decide and handoff refuse a bad body, a missing token and a foreign Origin', async () => {
  const { dash, post, calls } = await startDeciding();
  const errors = async (p, body) => { const r = await post(p, body); assert.equal(r.status, 400); return JSON.parse(r.body).errors; };
  assert.deepEqual(await errors('/api/decide', 'not json'), ['The request body is not valid JSON.']);
  assert.deepEqual(await errors('/api/decide', { decision: 'confirm' }), ['holdId is missing.']);
  assert.deepEqual(await errors('/api/decide', { holdId: '', decision: 'confirm' }), ['holdId is missing.']);
  assert.deepEqual(await errors('/api/decide', { holdId: 'h1', decision: 'yes' }), ['decision must be confirm, cancel or manual.']);
  assert.deepEqual(await errors('/api/handoff', '{'), ['The request body is not valid JSON.']);
  assert.deepEqual(await errors('/api/handoff', { booked: true }), ['holdId is missing.']);
  assert.deepEqual(await errors('/api/handoff', { holdId: 'h2', booked: 'true' }), ['booked must be true or false.']);
  for (const p of ['/api/decide', '/api/handoff']) {
    const body = p === '/api/decide' ? { holdId: 'h1', decision: 'confirm' } : { holdId: 'h2', booked: true };
    assert.equal((await post(p, body, { token: null })).status, 403);
    assert.equal((await post(p, body, { origin: 'http://evil.test' })).status, 403);
  }
  assert.deepEqual(calls, []);
  await dash.close();
});

// The token-bearing writes of the Claude Desktop extension, and adding a restaurant from a link.
const json = r => JSON.parse(r.body);
const settle = () => new Promise(r => setImmediate(r));
// A wait that gives up after ms, so a test whose lookup is never asked, or whose caller is never seen hanging up, fails
// instead of keeping its dashboard open and stalling the run.
const within = (p, ms = 2000) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('no answer in time')), ms).unref())]);
async function until(cond, ms = 2000) {
  for (const end = Date.now() + ms; !cond();) {
    if (Date.now() > end) throw new Error('it never happened');
    await new Promise(r => setTimeout(r, 5));
  }
}
// A POST with the token and no Origin header, as the extension sends it.
const post = (port, p, body, headers = {}) => req(port, { method: 'POST', path: p, body: typeof body === 'string' ? body : JSON.stringify(body),
  headers: { 'x-dashboard-token': 'tok', 'content-type': 'application/json', ...headers } });
// A lookup that records each call (the parsed link and the options) and answers with answer(parsed, options).
function fakeLookup(answer) {
  const calls = [];
  return { calls, resolve: async (parsed, options) => { calls.push([parsed, options]); return answer(parsed, options); } };
}
// A lookup that answers only when the test calls answer(result); called resolves once it was asked, and signal is the
// signal it got.
function heldLookup() {
  const held = { calls: 0 };
  held.called = new Promise(r => { held.onCall = r; });
  held.resolve = (parsed, { signal } = {}) => new Promise(r => { held.calls++; held.signal = signal; held.answer = r; held.onCall(); });
  return held;
}
// Restaurants that the catalog does not have: one on Resy and two of one DoorDash page, all invented.
const MARROWBYS_LINK = 'https://resy.com/cities/new-york-ny/venues/marrowbys';
const MARROWBYS = { platform: 'resy', name: "Marrowby's", resy: { venueId: 900001, slug: 'marrowbys', location: 'new-york-ny' }, robotCheck: false };
const MARROWBYS_ADDED = {
  id: 'marrowbys', name: "Marrowby's", enabled: false, testMode: true, linkOnly: true, platform: 'resy',
  resy: { venueId: 900001, slug: 'marrowbys', location: 'new-york-ny' }, partySize: 2, daysAhead: 14, preferredTime: '19:00',
  wants: [], rules: [], schedule: { fastWindows: [], fastOffsetsDays: [], fastIntervalSec: { min: 12, max: 15 },
    slow: { from: '07:00', to: '01:00', everyMin: 10 } } };
const QUILLFISH_LINK = 'https://www.doordash.com/reservations/r/quillfishny';
const QUILLFISH = '22222222-2222-4222-8222-222222222222';
const STEAK = '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
const QUILLFISH_CHOICES = [{ storeId: QUILLFISH, name: 'Quillfish NYC' }, { storeId: STEAK, name: 'Quillfish Steak' }];
// The quillfishny page serves two restaurants and neither is its own: with no store id the lookup answers the choice.
const quillfishLookup = () => fakeLookup((parsed, { storeId }) => (storeId
  ? { ok: true, found: { platform: 'doordash', name: QUILLFISH_CHOICES.find(c => c.storeId === storeId).name, doordash: { slug: 'quillfishny', storeId }, robotCheck: false } }
  : { ok: true, choices: QUILLFISH_CHOICES }));
const LISTED = { reason: 'listed', errors: ['That restaurant is already on the list.'] };
const withCarbone = () => ({ ...baseRules(), restaurants: [structuredClone(EIGHTYSIX), structuredClone(PRESETS.carbone)] });

test('a save is answered with the new revision, so the next one needs no read in between', async () => {
  const { port, dash, store, currentRev } = await start();
  try {
    const put = (rev, change) => req(port, { method: 'PUT', path: '/api/rules', body: JSON.stringify(change(store.readRules())),
      headers: { 'x-dashboard-token': 'tok', 'content-type': 'application/json', 'x-rules-rev': rev } });
    const before = await currentRev();
    const saved = await put(before, testModeOff);
    assert.deepEqual([saved.status, saved.headers['x-rules-rev'] === before, saved.headers['x-rules-rev'] === await currentRev()], [200, false, true]);
    assert.equal((await put(saved.headers['x-rules-rev'], r => ({ ...r, timeZone: 'Asia/Tokyo' }))).status, 200);
    const refused = await put(before, r => r);
    assert.deepEqual([refused.status, refused.headers['x-rules-rev']], [409, undefined]);
  } finally {
    await dash.close();
  }
});

test('a write with the token and no Origin is accepted; Origin null and a foreign Origin are refused', async () => {
  const { port, dash, store, currentRev } = await start();
  try {
    const put = async (headers, change = r => r) => req(port, { method: 'PUT', path: '/api/rules', body: JSON.stringify(change(store.readRules())),
      headers: { 'content-type': 'application/json', 'x-rules-rev': await currentRev(), ...headers } });
    assert.equal((await put({ 'x-dashboard-token': 'tok', origin: 'null' }, testModeOff)).status, 403);
    assert.equal((await put({ 'x-dashboard-token': 'tok', origin: 'https://evil.example' }, testModeOff)).status, 403);
    assert.equal((await put({ 'x-dashboard-token': 'tok', origin: `http://127.0.0.1:${port + 1}` }, testModeOff)).status, 403);
    assert.equal((await put({}, testModeOff)).status, 403); // no Origin and no token: the token stays the secret
    assert.equal(store.readRules().restaurants[0].testMode, true);
    assert.equal((await put({ 'x-dashboard-token': 'tok' }, testModeOff)).status, 200);
    assert.equal(store.readRules().restaurants[0].testMode, false);
    assert.equal((await put({ 'x-dashboard-token': 'tok', origin: `http://localhost:${port}` })).status, 200);
  } finally {
    await dash.close();
  }
  const deciding = await startDeciding();
  try {
    const decide = headers => req(deciding.port, { method: 'POST', path: '/api/decide', body: JSON.stringify({ holdId: 'h1', decision: 'confirm' }),
      headers: { 'x-dashboard-token': 'tok', 'content-type': 'application/json', ...headers } });
    assert.equal((await decide({ origin: 'null' })).status, 403);
    const r = await decide({});
    assert.equal(r.status, 200);
    assert.deepEqual(json(r), { result: 'accepted', text: 'Confirming now.' });
    assert.deepEqual(deciding.calls, [['decide', 'h1', 'confirm']]);
  } finally {
    await deciding.dash.close();
  }
});

test('GET /api/catalog lists the catalog and the id each has on the list', async () => {
  const { port, dash } = await start({ rules: withCarbone() });
  try {
    assert.equal((await req(port, { path: '/api/catalog' })).status, 403);
    const r = await req(port, { path: '/api/catalog', headers: { 'x-dashboard-token': 'tok' } });
    assert.equal(r.status, 200);
    const { restaurants } = json(r);
    assert.equal(restaurants.length, 14);
    const listed = Object.fromEntries(restaurants.map(e => [e.id, e.listed]));
    assert.deepEqual([listed.eightysix, listed.carbone, listed.lilia], ['eightysix', 'carbone', null]);
    const lilia = catalogEntry('lilia');
    assert.deepEqual(restaurants.find(e => e.id === 'lilia'), { id: 'lilia', name: 'Lilia', about: 'Italian · Williamsburg', platform: 'resy',
      link: restaurantLink(lilia), partySizes: lilia.partySizes, daysAhead: lilia.daysAhead, releases: lilia.schedule.fastWindows, robotCheck: false, listed: null });
    assert.equal(restaurants.find(e => e.id === 'torrisi').robotCheck, true);
  } finally {
    await dash.close();
  }
});

test('a pasted link is added off, links only and in test mode, through the rules write', async () => {
  const lookup = fakeLookup(() => ({ ok: true, found: MARROWBYS }));
  const { port, dash, store } = await start({ lookup });
  try {
    const r = await post(port, '/api/restaurants', { link: `${MARROWBYS_LINK}?date=2027-01-21&seats=2` });
    assert.equal(r.status, 201);
    assert.deepEqual(json(r), { ok: true, restaurant: MARROWBYS_ADDED });
    const list = store.readRules().restaurants;
    assert.deepEqual([list.length, list.at(-1)], [2, MARROWBYS_ADDED]);
    const last = store.readEvents(1)[0];
    assert.deepEqual([last.kind, last.source], ['rules_changed', 'dashboard']);
    assert.deepEqual(lookup.calls.map(([parsed, o]) => [parsed, o.storeId]), [[{ platform: 'resy', location: 'new-york-ny', slug: 'marrowbys' }, undefined]]);
    await settle();
    assert.equal(lookup.calls[0][1].signal.aborted, false); // a caller who got the answer never gave up
  } finally {
    await dash.close();
  }
});

test('a catalog restaurant is added from the catalog, with no lookup', async () => {
  let calls = 0;
  const lookup = { resolve: () => { calls++; throw new Error('a catalog restaurant needs no lookup'); } };
  const { port, dash, store } = await start({ lookup });
  try {
    // From the page, which sends its Origin.
    const r = await post(port, '/api/restaurants', { link: restaurantLink(catalogEntry('lilia')) }, { origin: `http://127.0.0.1:${port}` });
    assert.equal(r.status, 201);
    const { restaurant } = json(r);
    assert.equal(restaurant.id, 'lilia');
    assert.deepEqual(restaurant.schedule.fastWindows, catalogEntry('lilia').schedule.fastWindows);
    assert.deepEqual(restaurant, fromCatalog(catalogEntry('lilia'), { id: 'lilia' }));
    assert.deepEqual(store.readRules().restaurants.at(-1), restaurant);
  } finally {
    await dash.close();
  }
  // Another restaurant on the list already has the id: the catalog's id is made unique the same way.
  const other = { ...structuredClone(PRESETS.carbone), id: 'lilia', name: 'Lilia Bar', enabled: false, resy: { venueId: 999999, slug: 'lilia-bar', location: 'new-york-ny' } };
  const taken = await start({ lookup, rules: { ...baseRules(), restaurants: [structuredClone(EIGHTYSIX), other] } });
  try {
    const r = await post(taken.port, '/api/restaurants', { link: 'https://resy.com/cities/new-york-ny/venues/lilia' });
    assert.equal(r.status, 201);
    assert.equal(json(r).restaurant.id, 'lilia-2');
  } finally {
    await taken.dash.close();
  }
  assert.equal(calls, 0);
});

// The catalog's release times are New York times. In a bot that schedules in another zone they would be read as that
// zone's, so a catalog restaurant is added there with no fast window, as a pasted one is.
test('outside New York a catalog restaurant is added with no fast window; in New York it keeps the catalog\'s', async () => {
  const oresh = fromCatalog(catalogEntry('oresh'), { id: 'oresh' });
  const noFast = x => ({ ...x, schedule: { ...x.schedule, fastWindows: [], fastOffsetsDays: [] } });
  // timeZone: the zone the dashboard is given (main gives the one the bot started in); saved: the rules' timeZone.
  const added = async ({ timeZone, saved, link = restaurantLink(catalogEntry('oresh')), lookup }) => {
    const { port, dash, store } = await start({ timeZone, lookup, rules: { ...baseRules(), ...(saved ? { timeZone: saved } : {}) } });
    try {
      const r = await post(port, '/api/restaurants', { link });
      assert.equal(r.status, 201, `${timeZone} ${saved}`);
      assert.deepEqual(store.readRules().restaurants.at(-1), json(r).restaurant);
      return json(r).restaurant;
    } finally {
      await dash.close();
    }
  };
  assert.deepEqual(oresh.schedule.fastWindows, [{ start: '09:58', end: '10:10' }]);
  assert.deepEqual(oresh.schedule.fastOffsetsDays, [7]);
  assert.deepEqual(await added({ timeZone: 'Europe/London' }), noFast(oresh));
  assert.deepEqual(await added({ timeZone: 'America/New_York' }), oresh);
  // By another name it is the same zone, and one that only has New York's time is another.
  assert.deepEqual([await added({ timeZone: 'US/Eastern' }), await added({ saved: 'US/Eastern' })], [oresh, oresh]);
  assert.deepEqual(await added({ timeZone: 'America/Toronto' }), noFast(oresh));
  // None given: the zone the rules name, and none named is New York.
  assert.deepEqual(await added({ saved: 'Europe/London' }), noFast(oresh));
  assert.deepEqual(await added({ saved: 'America/New_York' }), oresh);
  assert.deepEqual(await added({}), oresh);
  // The zone given wins: a zone saved while the bot runs takes effect at its next start.
  assert.deepEqual(await added({ timeZone: 'America/New_York', saved: 'Europe/London' }), oresh);
  assert.deepEqual(await added({ timeZone: 'Europe/London', saved: 'America/New_York' }), noFast(oresh));
  // A looked-up venue that is a catalog restaurant: Carbone under another slug.
  const carbone = fakeLookup(() => ({ ok: true, found: { platform: 'resy', name: 'Carbone', resy: { venueId: 6194, slug: 'carbone-nyc', location: 'new-york-ny' }, robotCheck: false } }));
  const asCarbone = fromCatalog(catalogEntry('carbone'), { id: 'carbone' });
  const lookedUp = { link: 'https://resy.com/cities/new-york-ny/venues/carbone-nyc', lookup: carbone };
  assert.deepEqual(await added({ ...lookedUp, timeZone: 'Asia/Tokyo' }), noFast(asCarbone));
  assert.deepEqual(await added({ ...lookedUp, timeZone: 'America/New_York' }), asCarbone);
  assert.equal(carbone.calls.length, 2);
});

test('a DoorDash page with several restaurants comes back as a choice, and the choice is added', async () => {
  const choices = QUILLFISH_CHOICES;
  const lookup = quillfishLookup();
  const { port, dash, store } = await start({ lookup });
  try {
    const first = await post(port, '/api/restaurants', { link: QUILLFISH_LINK });
    assert.equal(first.status, 200);
    assert.deepEqual(json(first), { choices });
    assert.equal(store.readRules().restaurants.length, 1);
    const second = await post(port, '/api/restaurants', { link: QUILLFISH_LINK, storeId: QUILLFISH });
    assert.equal(second.status, 201);
    const { restaurant } = json(second);
    assert.deepEqual([restaurant.id, restaurant.name, restaurant.platform, restaurant.doordash],
      ['quillfishnyc', 'Quillfish NYC', 'doordash', { slug: 'quillfishny', storeId: QUILLFISH }]);
    assert.deepEqual(restaurant.schedule.fastIntervalSec, { min: 25, max: 30 });
    assert.deepEqual(store.readRules().restaurants.at(-1), restaurant);
    assert.deepEqual(lookup.calls.map(([, o]) => o.storeId), [undefined, QUILLFISH]);
  } finally {
    await dash.close();
  }
});

// Carbone and The Eighty Six are catalog restaurants, which the catalog's ids refuse with no lookup too; Marrowby's is not,
// so only the list's record of its link refuses it before a lookup.
test('the same restaurant pasted again is refused as already listed, whatever the link\'s form', async () => {
  const lookup = fakeLookup(() => ({ ok: true, found: { platform: 'resy', name: 'Carbone', resy: { venueId: 6194, slug: 'carbone-nyc', location: 'new-york-ny' }, robotCheck: false } }));
  const rules = withCarbone();
  rules.restaurants.push(structuredClone(MARROWBYS_ADDED));
  const { port, dash, store } = await start({ lookup, rules });
  try {
    for (const [link, id] of [['https://resy.com/cities/new-york-ny/venues/carbone?date=2027-01-21&seats=2', 'carbone'],
      ['RESY.COM/cities/new-york-ny/venues/carbone/', 'carbone'], [`${MARROWBYS_LINK}?date=2027-01-21&seats=2`, 'marrowbys'],
      ['RESY.COM/cities/new-york-ny/venues/marrowbys/', 'marrowbys']]) {
      const r = await post(port, '/api/restaurants', { link });
      assert.equal(r.status, 409, link);
      assert.deepEqual(json(r), { ...LISTED, id });
    }
    // A DoorDash page's link names no listed restaurant by itself; the catalog entry it names is refused by its store id.
    for (const link of ['https://www.doordash.com/reservations/r/theeightysix', 'www.doordash.com/reservations/r/theeightysix?party-size=2']) {
      const r = await post(port, '/api/restaurants', { link });
      assert.equal(r.status, 409, link);
      assert.deepEqual(json(r), { ...LISTED, id: 'eightysix' });
    }
    assert.equal(lookup.calls.length, 0);
    // A looked-up venue under another slug, with Carbone's venue id.
    const looked = await post(port, '/api/restaurants', { link: 'https://resy.com/cities/new-york-ny/venues/carbone-nyc' });
    assert.equal(looked.status, 409);
    assert.deepEqual(json(looked), { ...LISTED, id: 'carbone' });
    assert.equal(lookup.calls.length, 1);
    // The catalog's link for Carbone, listed under another form of its link: refused by its ids, with no lookup.
    const r = store.readRules();
    r.restaurants[1].resy.slug = 'carbone-old';
    assert.equal(store.writeRules(r, 'dashboard').ok, true);
    const catalog = await post(port, '/api/restaurants', { link: restaurantLink(catalogEntry('carbone')) });
    assert.deepEqual([catalog.status, json(catalog).id], [409, 'carbone']);
    assert.equal(lookup.calls.length, 1);
    assert.deepEqual(store.readRules().restaurants.map(x => x.id), ['eightysix', 'carbone', 'marrowbys']);
  } finally {
    await dash.close();
  }
});

// The restaurants of one DoorDash page share its slug, so the page's link alone never says which of them is listed: it
// comes back as the same choice, and only the choice already listed is refused.
test('a page whose restaurant is listed still offers its other restaurants, and only the listed one is refused', async () => {
  const lookup = quillfishLookup();
  const { port, dash, store } = await start({ lookup });
  try {
    assert.equal((await post(port, '/api/restaurants', { link: QUILLFISH_LINK, storeId: QUILLFISH })).status, 201);
    assert.equal(lookup.calls.length, 1);
    const again = await post(port, '/api/restaurants', { link: QUILLFISH_LINK });
    assert.equal(again.status, 200);
    assert.deepEqual(json(again), { choices: QUILLFISH_CHOICES });
    assert.equal(lookup.calls.length, 2);
    const steak = await post(port, '/api/restaurants', { link: QUILLFISH_LINK, storeId: STEAK });
    assert.equal(steak.status, 201);
    assert.deepEqual([json(steak).restaurant.id, json(steak).restaurant.doordash], ['quillfishsteak', { slug: 'quillfishny', storeId: STEAK }]);
    assert.equal(lookup.calls.length, 3);
    const listed = await post(port, '/api/restaurants', { link: QUILLFISH_LINK, storeId: QUILLFISH });
    assert.equal(listed.status, 409);
    assert.deepEqual(json(listed), { ...LISTED, id: 'quillfishnyc' });
    const listedLookup = await post(port, '/api/lookup', { link: QUILLFISH_LINK, storeId: QUILLFISH });
    assert.equal(listedLookup.status, 200);
    assert.deepEqual(json(listedLookup), { found: { platform: 'doordash', name: 'Quillfish NYC', doordash: { slug: 'quillfishny', storeId: QUILLFISH } }, listed: 'quillfishnyc' });
    assert.equal(lookup.calls.length, 3); // a choice already listed needs no lookup
    const looked = await post(port, '/api/lookup', { link: QUILLFISH_LINK });
    assert.equal(looked.status, 200);
    assert.deepEqual(json(looked), { choices: QUILLFISH_CHOICES });
    assert.deepEqual(store.readRules().restaurants.map(x => x.id), ['eightysix', 'quillfishnyc', 'quillfishsteak']);
  } finally {
    await dash.close();
  }
});

test('a listed DoorDash restaurant pasted again as its page is looked up, then refused by its store id', async () => {
  const HARBOR = { platform: 'doordash', name: 'Harbor Lights', doordash: { slug: 'harborlights', storeId: '3e9d8c7b-6a5f-4e4d-9c3b-2a1f0e9d8c7b' }, robotCheck: false };
  const lookup = fakeLookup(() => ({ ok: true, found: HARBOR }));
  const { port, dash, store } = await start({ lookup });
  try {
    const link = 'https://www.doordash.com/reservations/r/harborlights';
    assert.equal((await post(port, '/api/restaurants', { link })).status, 201);
    const again = await post(port, '/api/restaurants', { link: `${link}?party-size=2` });
    assert.equal(again.status, 409);
    assert.deepEqual(json(again), { ...LISTED, id: 'harborlights' });
    assert.equal(lookup.calls.length, 2);
    const looked = await post(port, '/api/lookup', { link });
    assert.equal(looked.status, 200);
    assert.deepEqual(json(looked), { found: { platform: 'doordash', name: 'Harbor Lights', doordash: HARBOR.doordash }, listed: 'harborlights' });
    assert.equal(lookup.calls.length, 3);
    assert.deepEqual(store.readRules().restaurants.map(x => x.id), ['eightysix', 'harborlights']);
  } finally {
    await dash.close();
  }
});

// A double tap, or the page and the extension together.
test('two adds of one link at once add it once', { timeout: 10_000 }, async () => {
  const waiting = [];
  const answerAll = () => waiting.forEach(answer => answer({ ok: true, found: MARROWBYS }));
  const lookup = { resolve: () => new Promise(r => {
    waiting.push(r);
    // Both adds are past their first read of the rules before either is answered; then both are answered on the next tick.
    // A lone call is answered after a second, so the test fails instead of waiting for good.
    if (waiting.length === 2) setImmediate(answerAll);
    else setTimeout(answerAll, 1000).unref();
  }) };
  const { port, dash, store } = await start({ lookup });
  try {
    const answers = await Promise.all([post(port, '/api/restaurants', { link: MARROWBYS_LINK }), post(port, '/api/restaurants', { link: MARROWBYS_LINK })]);
    assert.equal(waiting.length, 2);
    assert.deepEqual(answers.map(a => a.status).sort(), [201, 409]);
    assert.deepEqual(json(answers.find(a => a.status === 409)), { ...LISTED, id: 'marrowbys' });
    assert.deepEqual(store.readRules().restaurants.map(x => x.id), ['eightysix', 'marrowbys']);
  } finally {
    await dash.close();
  }
});

// A chat command or a save on the page during the minute a DoorDash lookup can take.
test('an add after a slow lookup keeps a change made meanwhile', { timeout: 10_000 }, async () => {
  const held = heldLookup();
  const { port, dash, store } = await start({ lookup: held });
  try {
    const pending = post(port, '/api/restaurants', { link: MARROWBYS_LINK });
    await within(held.called);
    const r = store.readRules();
    r.restaurants[0].testMode = false;
    assert.equal(store.writeRules(r, 'telegram').ok, true);
    held.answer({ ok: true, found: MARROWBYS });
    assert.equal((await pending).status, 201);
    const after = store.readRules().restaurants;
    assert.equal(after[0].testMode, false);
    assert.deepEqual(after.map(x => x.id), ['eightysix', 'marrowbys']);
  } finally {
    await dash.close();
  }
});

// The page closes, or Claude's tool call times out.
test('a caller who hangs up before the lookup ends adds nothing', { timeout: 10_000 }, async () => {
  const held = heldLookup();
  const { port, dash, store } = await start({ lookup: held });
  try {
    const rulesFile = path.join(store.dir, 'rules.json');
    const before = fs.readFileSync(rulesFile);
    const events = store.readEvents(500).length;
    const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/restaurants',
      headers: { 'x-dashboard-token': 'tok', 'content-type': 'application/json' } });
    r.on('error', () => {}); // the hang-up resets the connection
    r.end(JSON.stringify({ link: MARROWBYS_LINK }));
    await within(held.called);
    r.destroy();
    await until(() => held.signal.aborted);
    // This lookup ignores the signal and answers found, as one whose call was already out could.
    held.answer({ ok: true, found: MARROWBYS });
    await settle();
    await settle();
    assert.equal(store.readRules().restaurants.length, 1);
    assert.ok(fs.readFileSync(rulesFile).equals(before), 'rules.json is untouched');
    assert.equal(store.readEvents(500).length, events);
    assert.equal(held.signal.aborted, true);
  } finally {
    await dash.close();
  }
});

test('lookup failures come back with their status and words', async () => {
  const cases = [
    [MARROWBYS_LINK, { reason: 'no_chrome' }, 503, ["The bot could not reach its Chrome to look the restaurant up. Check that the bot's Chrome is open, then try again."]],
    // Over an hour: the DoorDash quiet rule alone refuses lookups for up to half an hour around each fast window.
    [MARROWBYS_LINK, { reason: 'busy' }, 503, ['The bot is busy watching for tables right now. Try again later; around a release time this can take over an hour.']],
    [QUILLFISH_LINK, { reason: 'rate_limited', retryAfterSec: 120 }, 429, ["DoorDash is limiting the bot's requests right now. Try again in 2 minutes."]],
    [MARROWBYS_LINK, { reason: 'rate_limited' }, 429, ["Resy is limiting the bot's requests right now. Try again in a few minutes."]],
    [MARROWBYS_LINK, { reason: 'challenge' }, 502, ['Resy asked for a robot check, which the bot never solves, so it could not look the restaurant up. Try again later.']],
    [QUILLFISH_LINK, { reason: 'refused' }, 502, ["DoorDash refused the bot's request, so it could not look the restaurant up. Try again later."]],
    [MARROWBYS_LINK, { reason: 'not_found' }, 404, ['Resy has no restaurant at that link.']],
    [QUILLFISH_LINK, { reason: 'unreadable' }, 502, ["The bot could not tell from DoorDash's answer which restaurant that link is."]],
    [MARROWBYS_LINK, { reason: 'error' }, 502, ['Something went wrong while looking the restaurant up. Try again in a few minutes.']],
  ];
  let next;
  const lookup = fakeLookup(() => ({ ok: false, ...next }));
  const { port, dash, store } = await start({ lookup });
  try {
    for (const [link, answer, status, errors] of cases) {
      next = answer;
      for (const p of ['/api/restaurants', '/api/lookup']) {
        const r = await post(port, p, { link });
        assert.equal(r.status, status, `${p} ${answer.reason}`);
        assert.deepEqual(json(r), { reason: answer.reason, errors, ...(answer.retryAfterSec ? { retryAfterSec: answer.retryAfterSec } : {}) });
      }
    }
    assert.equal(lookup.calls.length, cases.length * 2);
    // A reason the lookup never gives, such as one only an add gives, is the lookup going wrong.
    for (const reason of ['invalid', 'listed', 'list_full', 'not_a_link', 'older_link', 'toString', undefined]) {
      next = { reason };
      for (const p of ['/api/restaurants', '/api/lookup']) {
        const r = await post(port, p, { link: MARROWBYS_LINK });
        assert.equal(r.status, 502, `${p} ${reason}`);
        assert.deepEqual(json(r), { reason: 'error', errors: cases.at(-1)[3] });
      }
    }
    assert.equal(store.readRules().restaurants.length, 1);
  } finally {
    await dash.close();
  }
  const none = await start({ lookup: null });
  try {
    const r = await post(none.port, '/api/restaurants', { link: MARROWBYS_LINK });
    assert.equal(r.status, 503);
    assert.deepEqual(json(r), { reason: 'no_chrome', errors: cases[0][3] });
  } finally {
    await none.dash.close();
  }
});

// A restaurant built from a platform's answer that the rules refuse (an odd slug or store id) means the answer did not say
// which restaurant the link is; the rules' own words are not for the person who pasted it.
test('a looked-up restaurant the rules refuse answers unreadable and adds nothing; a catalog one keeps the rules\' words', async () => {
  let found;
  const lookup = fakeLookup(() => ({ ok: true, found }));
  const { port, dash, store } = await start({ lookup });
  try {
    const doordashWords = ["The bot could not tell from DoorDash's answer which restaurant that link is."];
    const odd = [
      [QUILLFISH_LINK, { platform: 'doordash', name: 'Quillfish NYC', doordash: { slug: 'quillfish_ny.v2', storeId: QUILLFISH }, robotCheck: false }, doordashWords],
      [QUILLFISH_LINK, { platform: 'doordash', name: 'Quillfish NYC', doordash: { slug: 'quillfishny', storeId: 'store-22222222' }, robotCheck: false }, doordashWords],
      [MARROWBYS_LINK, { ...MARROWBYS, resy: { ...MARROWBYS.resy, location: 'New_York' } }, ["The bot could not tell from Resy's answer which restaurant that link is."]],
    ];
    for (const [link, answer, errors] of odd) {
      found = answer;
      const r = await post(port, '/api/restaurants', { link });
      assert.equal(r.status, 502, JSON.stringify(answer));
      assert.deepEqual(json(r), { reason: 'unreadable', errors });
    }
    assert.equal(lookup.calls.length, odd.length);
    assert.deepEqual(store.readRules().restaurants.map(x => x.id), ['eightysix']);
    // The catalog is pinned valid (test/catalog.test.mjs): were the rules to refuse a catalog restaurant, their words say why.
    store.writeRules = () => ({ ok: false, errors: ['lilia: schedule: a catalog bug'] });
    const catalog = await post(port, '/api/restaurants', { link: restaurantLink(catalogEntry('lilia')) });
    assert.equal(catalog.status, 400);
    assert.deepEqual(json(catalog), { reason: 'invalid', errors: ['lilia: schedule: a catalog bug'] });
  } finally {
    await dash.close();
  }
});

// A store whose id the add route refuses could never be picked, and a store's name is the platform's text, which reaches
// Claude's tool result.
test('choices leave out stores the add route refuses and are named in at most 40 characters; none left answers unreadable', async () => {
  const refusedIds = ['store-7', STEAK.toUpperCase(), `${QUILLFISH}0`];
  let choices;
  const lookup = fakeLookup(() => ({ ok: true, choices }));
  const { port, dash, store } = await start({ lookup });
  try {
    choices = [{ storeId: QUILLFISH, name: 'Quillfish NYC' }, { storeId: refusedIds[0], name: 'Quillfish Bar' }, { storeId: refusedIds[1], name: 'Quillfish Roof' },
      { storeId: STEAK, name: '  Quillfish Steak at the Harbor Warehouse Rooftop Terrace' }, { storeId: refusedIds[2], name: 'Quillfish Cellar' }];
    for (const p of ['/api/restaurants', '/api/lookup']) {
      const r = await post(port, p, { link: QUILLFISH_LINK });
      assert.equal(r.status, 200, p);
      assert.deepEqual(json(r), { choices: [{ storeId: QUILLFISH, name: 'Quillfish NYC' }, { storeId: STEAK, name: 'Quillfish Steak at the Harbor Warehouse' }] });
    }
    // Each store left out is one the add route refuses to take as the choice.
    for (const storeId of refusedIds) {
      const r = await post(port, '/api/restaurants', { link: QUILLFISH_LINK, storeId });
      assert.deepEqual([r.status, json(r)], [400, { reason: 'invalid', errors: ['storeId must be a DoorDash store id.'] }], storeId);
    }
    choices = [{ storeId: refusedIds[0], name: 'Quillfish Bar' }, { storeId: refusedIds[2], name: 'Quillfish Cellar' }];
    for (const p of ['/api/restaurants', '/api/lookup']) {
      const r = await post(port, p, { link: QUILLFISH_LINK });
      assert.equal(r.status, 502, p);
      assert.deepEqual(json(r), { reason: 'unreadable', errors: ["The bot could not tell from DoorDash's answer which restaurant that link is."] });
    }
    assert.equal(lookup.calls.length, 4);
    assert.equal(store.readRules().restaurants.length, 1);
  } finally {
    await dash.close();
  }
});

test('refused before any lookup: not a link, an older Resy link, a full list, a bad body', async () => {
  const lookup = fakeLookup(() => ({ ok: true, found: MARROWBYS }));
  const { port, dash } = await start({ lookup });
  try {
    for (const p of ['/api/restaurants', '/api/lookup']) {
      const notLink = await post(port, p, { link: 'https://www.opentable.com/r/carbone-new-york' });
      assert.equal(notLink.status, 400);
      assert.deepEqual(json(notLink), { reason: 'not_a_link', errors: ["This link doesn't lead to a page where you book a table on Resy or DoorDash, the two sites the bot works with. Open the restaurant's booking page there, copy the address from the bar at the top of your browser and paste it here."] });
      for (const link of ['https://resy.com/cities/ny/carbone', 'resy.com/cities/ny/carbone?date=2027-01-21&seats=2']) {
        const older = await post(port, p, { link });
        assert.equal(older.status, 400, link);
        assert.deepEqual(json(older), { reason: 'older_link',
          errors: ['That is an older kind of Resy link. Open it in your browser, then copy the address from there and paste it here.'] });
      }
      for (const [body, errors] of [['{not json', ['The request body is not valid JSON.']], [{ link: 5 }, ['The request needs a link.']],
        [{}, ['The request needs a link.']], [{ link: QUILLFISH_LINK, storeId: 'x' }, ['storeId must be a DoorDash store id.']]]) {
        const r = await post(port, p, body);
        assert.equal(r.status, 400, `${p} ${JSON.stringify(body)}`);
        assert.deepEqual(json(r), { reason: 'invalid', errors });
      }
      // Every new route needs the token, and a present Origin must be the dashboard's.
      const noToken = await req(port, { method: 'POST', path: p, body: JSON.stringify({ link: MARROWBYS_LINK }), headers: { 'content-type': 'application/json' } });
      assert.equal(noToken.status, 403);
      assert.equal((await post(port, p, { link: MARROWBYS_LINK }, { origin: 'null' })).status, 403);
    }
  } finally {
    await dash.close();
  }
  const full = baseRules();
  for (let i = 1; i < ROSTER_MAX; i++) full.restaurants.push({ ...structuredClone(PRESETS.carbone), id: `c${i}`, name: `C${i}`, enabled: false });
  const fullList = await start({ lookup, rules: full });
  try {
    for (const link of [MARROWBYS_LINK, restaurantLink(catalogEntry('lilia'))]) {
      const r = await post(fullList.port, '/api/restaurants', { link });
      assert.equal(r.status, 400, link);
      assert.deepEqual(json(r), { reason: 'list_full', errors: [`The list already holds ${ROSTER_MAX} restaurants, the most it can hold.`] });
    }
    assert.equal(fullList.store.readRules().restaurants.length, ROSTER_MAX);
  } finally {
    await fullList.dash.close();
  }
  assert.equal(lookup.calls.length, 0);
});

test('an unexpected failure in the catalog and add routes answers in plain words, never with its own message', async () => {
  const failure = { reason: 'error', errors: ['Something went wrong in the bot; try again in a few minutes.'] };
  const { port, dash, store } = await start({ lookup: fakeLookup(() => ({ ok: true, found: MARROWBYS })) });
  try {
    store.writeRules = () => { throw new Error('ENOSPC: no space left on device, write /private/data/rules.json'); };
    const added = await post(port, '/api/restaurants', { link: restaurantLink(catalogEntry('lilia')) });
    assert.equal(added.status, 502);
    assert.deepEqual(json(added), failure);
    store.readRules = () => { throw new SyntaxError('Unexpected end of JSON input'); };
    const answers = [await req(port, { path: '/api/catalog', headers: { 'x-dashboard-token': 'tok' } }),
      await post(port, '/api/lookup', { link: MARROWBYS_LINK }), await post(port, '/api/restaurants', { link: MARROWBYS_LINK })];
    for (const r of answers) {
      assert.equal(r.status, 502);
      assert.deepEqual(json(r), failure);
    }
  } finally {
    await dash.close();
  }
});

test('POST /api/lookup changes nothing', async () => {
  const lookup = fakeLookup(() => ({ ok: true, found: MARROWBYS }));
  const { port, dash, store, currentRev } = await start({ lookup, rules: withCarbone() });
  try {
    const rev = await currentRev();
    const events = store.readEvents(500).length;
    const marrowbys = await post(port, '/api/lookup', { link: MARROWBYS_LINK });
    assert.equal(marrowbys.status, 200);
    assert.deepEqual(json(marrowbys), { found: MARROWBYS, listed: null });
    const carbone = await post(port, '/api/lookup', { link: 'https://resy.com/cities/new-york-ny/venues/carbone' });
    assert.equal(carbone.status, 200);
    assert.deepEqual(json(carbone), { found: { platform: 'resy', name: 'Carbone', resy: { venueId: 6194, slug: 'carbone', location: 'new-york-ny' } }, listed: 'carbone' });
    // A catalog restaurant that is not on the list is found in the catalog, with no lookup.
    const lilia = await post(port, '/api/lookup', { link: restaurantLink(catalogEntry('lilia')) });
    assert.deepEqual(json(lilia), { found: { platform: 'resy', name: 'Lilia', resy: { venueId: 418, slug: 'lilia', location: 'new-york-ny' }, robotCheck: false }, listed: null });
    assert.equal(lookup.calls.length, 1);
    assert.equal(await currentRev(), rev);
    assert.equal(store.readEvents(500).length, events);
    assert.deepEqual(store.readRules().restaurants.map(x => x.id), ['eightysix', 'carbone']);
  } finally {
    await dash.close();
  }
});

const get = (port, p) => req(port, { path: p, headers: { 'x-dashboard-token': 'tok' } });

test('serves the listed assets with their types', async () => {
  const { port, dash } = await start();
  try {
    const want = [['/assets/doto.woff2', 'font/woff2', 'max-age=86400'], ['/assets/OFL.txt', 'text/plain; charset=utf-8', 'max-age=86400'],
      ['/assets/plate-1.jpg', 'image/jpeg', 'max-age=86400'], ['/assets/plate-2.jpg', 'image/jpeg', 'max-age=86400'],
      ['/assets/plate-3.jpg', 'image/jpeg', 'max-age=86400'], ['/board.mjs', 'text/javascript; charset=utf-8', 'no-cache'],
      ['/glass.mjs', 'text/javascript; charset=utf-8', 'no-cache']];
    for (const [p, type, cache] of want) {
      const r = await req(port, { path: p }); // no token: they are not the API
      assert.equal(r.status, 200, p);
      assert.equal(r.headers['content-type'], type, p);
      assert.equal(r.headers['cache-control'], cache, p);
    }
    const plate = await new Promise(resolve => http.get({ host: '127.0.0.1', port, path: '/assets/plate-1.jpg' }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    }));
    assert.deepEqual(plate, fs.readFileSync(new URL('../src/dashboard/assets/plate-1.jpg', import.meta.url)));
  } finally {
    await dash.close();
  }
});

test('refuses any other path', async () => {
  const { port, dash } = await start();
  try {
    for (const p of ['/assets/../server.mjs', '/assets/x.jpg', '/assets/%2e%2e/rules.json', '/assets/', '/server.mjs', '/demo.mjs', '/assets/doto.woff2/x']) {
      assert.equal((await req(port, { path: p })).status, 404, p);
    }
    assert.equal((await req(port, { method: 'POST', path: '/board.mjs' })).status, 404);
  } finally {
    await dash.close();
  }
});

test('GET /api/board counts the list and names the channels', async () => {
  const rules = baseRules();
  rules.restaurants.push({ ...structuredClone(PRESETS.carbone), enabled: false });
  const { port, dash, store } = await start({ rules, channels: ['telegram'], now: () => new Date('2026-12-20T13:30:00Z') });
  try {
    assert.equal((await req(port, { path: '/api/board' })).status, 403);
    const b = JSON.parse((await get(port, '/api/board')).body);
    assert.equal(b.rosterCount, store.readRules().restaurants.length);
    assert.equal(b.rosterCount, 2);
    assert.equal(b.onCount, 1);
    assert.deepEqual(b.channels, ['Telegram']);
    assert.deepEqual(b.nextDrop, { id: 'eightysix', name: 'The Eighty Six', at: '2026-12-20T14:00:00.000Z', from: '2026-12-20T13:58:00.000Z', pause: null });
    assert.equal(b.week.length, 7);
  } finally {
    await dash.close();
  }
});

test('GET /api/board counts down only where the bot checks: no table booked there, and no login missing', async () => {
  const rules = baseRules();
  rules.restaurants.push({ ...structuredClone(PRESETS.carbone), enabled: true });
  let said = [];
  const { port, dash } = await start({ rules, status: () => said, now: () => new Date('2026-12-20T13:30:00Z') });
  const drop = async (...statuses) => {
    said = statuses.map(([id, phase, booked = null]) => ({ id, phase, booked }));
    const { nextDrop, unwatched } = JSON.parse((await get(port, '/api/board')).body);
    return [nextDrop?.id ?? null, unwatched];
  };
  const TABLE = { slot: { date: '2026-12-25', time: '19:00' } };
  try {
    assert.deepEqual(await drop(), ['eightysix', false]); // nothing is known of either yet
    assert.deepEqual(await drop(['eightysix', 'watching'], ['carbone', 'watching']), ['eightysix', false]);
    assert.deepEqual(await drop(['eightysix', 'booked', TABLE], ['carbone', 'watching']), ['carbone', false]);
    assert.deepEqual(await drop(['eightysix', 'starting', TABLE], ['carbone', 'watching']), ['carbone', false]); // just after a start
    assert.deepEqual(await drop(['eightysix', 'logged_out'], ['carbone', 'watching']), ['carbone', false]);
    assert.deepEqual(await drop(['eightysix', 'logged_out'], ['carbone', 'booked', TABLE]), [null, true]);
  } finally {
    await dash.close();
  }
});

// Only the pause in force counted, so one planned for later in Settings hid nothing: the page promised fast checks all the same.
test('GET /api/board says whether a pause holds at the next drop, and until when', async () => {
  const [at, from] = ['2026-12-20T14:00:00.000Z', '2026-12-20T13:58:00.000Z']; // 9:00 in New York, with checks from 8:58 on, and it is 8:30
  const p = (from, to) => ({ id: `p${from}`, from: `2026-12-20T${from}`, to: to && `2026-12-20T${to}`, source: 'dashboard' });
  const cases = [ // the pauses, until when the bot is paused now, and until when at the drop (undefined: it is not)
    [[], undefined, undefined],
    [[p('08:00', '10:30')], '2026-12-20T15:30:00.000Z', '2026-12-20T15:30:00.000Z'],
    [[p('08:50', '10:30')], undefined, '2026-12-20T15:30:00.000Z'],
    [[p('09:00', null)], undefined, null],
    [[p('08:59', null)], undefined, null], // the bot has begun to check fast by then, and stops before the tables are out
    [[p('08:00', '08:45'), p('08:50', '09:10')], '2026-12-20T13:45:00.000Z', '2026-12-20T14:10:00.000Z'],
    [[p('08:00', '09:00')], '2026-12-20T14:00:00.000Z', undefined],
    [[p('09:01', null)], undefined, undefined],
  ];
  const says = until => (until === undefined ? null : { until });
  for (const [pauses, now, then] of cases) {
    const { port, dash } = await start({ rules: { ...baseRules(), pauses }, now: () => new Date('2026-12-20T13:30:00Z') });
    try {
      const { nextDrop, pause } = JSON.parse((await get(port, '/api/board')).body);
      assert.deepEqual([nextDrop, pause], [{ id: 'eightysix', name: 'The Eighty Six', at, from, pause: says(then) }, says(now)], JSON.stringify(pauses));
    } finally {
      await dash.close();
    }
  }
});

// The line under each name on the page (src/about.mjs). A list written before restaurants had one shows the catalog's.
test("GET /api/board gives each listed restaurant's cuisine and neighborhood: its own, else the catalog's", async () => {
  const carbone = { ...structuredClone(PRESETS.carbone), enabled: false, about: 'Red sauce · The Village' };
  const oresh = { ...structuredClone(PRESETS.oresh), enabled: false, about: '' };
  const rules = { ...baseRules(), restaurants: [structuredClone(EIGHTYSIX), carbone, oresh, structuredClone(MARROWBYS_ADDED)] };
  const { port, dash, store } = await start({ rules });
  try {
    // Or'esh's is emptied, so it shows none; Marrowby's has none, and the catalog does not know it.
    assert.deepEqual(JSON.parse((await get(port, '/api/board')).body).about, { eightysix: 'Steakhouse · West Village', carbone: 'Red sauce · The Village' });
    assert.deepEqual(store.readRules(), rules); // the list itself is left as it was
  } finally {
    await dash.close();
  }
});

test("the board's week counts each table once a day", async () => {
  const now = new Date('2026-12-20T17:00:00Z'); // noon in New York
  const { port, dash, store } = await start({ now: () => now });
  try {
    const at = (iso, restaurant, slots) => store.appendObservation({ at: iso, restaurant, mode: 'fast', status: 'ok', slots });
    const a = { date: '2026-12-27', time: '19:00', partySize: 2 };
    const b = { date: '2026-12-27', time: '20:30', partySize: 2 };
    at('2026-12-20T14:00:00Z', 'eightysix', [a]);
    at('2026-12-20T14:00:03Z', 'eightysix', [a, b]); // the same table again today: still one
    at('2026-12-19T14:00:00Z', 'eightysix', [a]); // seen yesterday too: counts there
    at('2026-12-20T14:00:00Z', 'gone', [a, b]); // no longer on the list
    at('2026-12-20T14:00:00Z', 'eightysix', []); // nothing open
    at('2026-12-01T14:00:00Z', 'eightysix', [a]); // older than the week
    const week = JSON.parse((await get(port, '/api/board')).body).week;
    assert.deepEqual(week.map(d => d.date), ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
    assert.deepEqual(week.map(d => d.count), [0, 0, 0, 0, 0, 1, 2]);
    // The answer is kept for 5 minutes: a new observation shows after that, not before.
    at('2026-12-20T15:00:00Z', 'eightysix', [{ date: '2026-12-28', time: '19:00', partySize: 2 }]);
    assert.equal(JSON.parse((await get(port, '/api/board')).body).week[6].count, 2);
  } finally {
    await dash.close();
  }
});

test('POST /api/pause adds one pause, POST /api/resume clears the active ones', async () => {
  const { port, dash, store, write } = await start({ now: () => new Date('2026-12-20T13:30:00Z') });
  try {
    const bad = await write('POST', '/api/pause', JSON.stringify({ kind: 'week' }));
    assert.equal(bad.status, 400);
    assert.equal(store.readRules().pauses.length, 0);
    assert.equal((await write('POST', '/api/pause', JSON.stringify({ kind: '1h' }), 'https://evil.example')).status, 403);
    const hour = await write('POST', '/api/pause', JSON.stringify({ kind: '1h' }));
    assert.equal(hour.status, 200);
    const { pause, text } = JSON.parse(hour.body);
    assert.deepEqual([pause.from, pause.to, pause.source], ['2026-12-20T08:30', '2026-12-20T09:30', 'dashboard']);
    assert.equal(text, '⏸ Paused until Sun 12/20 9:30 AM (New York time).'); // the chat's own reply
    const inf = JSON.parse((await write('POST', '/api/pause', JSON.stringify({ kind: 'inf' }))).body);
    assert.equal(inf.text, '⏸ Paused until you resume.');
    assert.equal(store.readRules().pauses.length, 2);
    const resumed = await write('POST', '/api/resume', '');
    assert.equal(resumed.status, 200);
    assert.deepEqual(JSON.parse(resumed.body), { resumed: 2, text: '▶ Watching again.' });
    assert.equal(store.readRules().pauses.length, 0);
    assert.deepEqual(JSON.parse((await write('POST', '/api/resume', '')).body), { resumed: 0, text: 'Nothing is paused right now.' });
    assert.ok(store.readEvents(50).some(e => e.kind === 'rules_changed' && e.source === 'dashboard'));
  } finally {
    await dash.close();
  }
});

// The page read the pause from the statuses, so with an empty list, which has none, it never knew and each click added another.
test('GET /api/board says whether the bot is paused and until when, with an empty list too', async () => {
  for (const restaurants of [baseRules().restaurants, []]) {
    const { port, dash, write } = await start({ rules: { ...baseRules(), restaurants }, now: () => new Date('2026-12-20T13:30:00Z') });
    try {
      const pause = async () => json(await get(port, '/api/board')).pause;
      assert.equal(await pause(), null);
      await write('POST', '/api/pause', JSON.stringify({ kind: '1h' }));
      assert.deepEqual(await pause(), { until: '2026-12-20T14:30:00.000Z' });
      await write('POST', '/api/pause', JSON.stringify({ kind: 'inf' })); // from the chat, say
      assert.deepEqual(await pause(), { until: null });
      await write('POST', '/api/resume', '');
      assert.equal(await pause(), null);
    } finally {
      await dash.close();
    }
  }
  // In the zone the bot runs in, as its pauses are: 7 am in Tokyo.
  const { port, dash, write } = await start({ timeZone: 'Asia/Tokyo', now: () => new Date('2026-12-20T13:30:00Z') });
  try {
    await write('POST', '/api/pause', JSON.stringify({ kind: '7am' }));
    assert.deepEqual(json(await get(port, '/api/board')).pause, { until: '2026-12-20T22:00:00.000Z' });
  } finally {
    await dash.close();
  }
});

test('a pause or resume without the token is refused', async () => {
  const { port, dash } = await start();
  try {
    assert.equal((await req(port, { method: 'POST', path: '/api/pause', body: '{"kind":"inf"}' })).status, 403);
    assert.equal((await req(port, { method: 'POST', path: '/api/resume' })).status, 403);
  } finally {
    await dash.close();
  }
});

test('a rules change made while a pause body is on its way is kept', async () => {
  const { port, dash, store } = await start({ now: () => new Date('2026-12-20T13:30:00Z') });
  try {
    const body = JSON.stringify({ kind: 'inf' });
    const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/pause',
      headers: { 'x-dashboard-token': 'tok', origin: `http://127.0.0.1:${port}`, 'content-length': Buffer.byteLength(body) } });
    const done = new Promise((resolve, reject) => { r.on('response', res => { res.resume(); res.on('end', () => resolve(res.statusCode)); }); r.on('error', reject); });
    r.flushHeaders();
    await new Promise(resolve => setTimeout(resolve, 100)); // the server is now waiting for the body
    const changed = store.readRules();
    changed.restaurants[0].name = 'Renamed meanwhile';
    assert.ok(store.writeRules(changed, 'telegram').ok);
    r.end(body);
    assert.equal(await done, 200);
    const after = store.readRules();
    assert.equal(after.restaurants[0].name, 'Renamed meanwhile');
    assert.equal(after.pauses.length, 1);
  } finally {
    await dash.close();
  }
});

const twoRules = () => ({ ...baseRules(), restaurants: [structuredClone(EIGHTYSIX), { ...structuredClone(PRESETS.carbone), enabled: false }] });

test('a switched-off restaurant is removed, one that is on is refused', async () => {
  const { dash, store, write } = await start({ rules: twoRules() });
  try {
    const on = await write('DELETE', '/api/restaurants/eightysix');
    assert.equal(on.status, 409);
    assert.deepEqual(JSON.parse(on.body), { reason: 'on', errors: ['Switch The Eighty Six off before removing it.'] });
    assert.equal((await write('DELETE', '/api/restaurants/nope')).status, 404);
    assert.deepEqual(JSON.parse((await write('DELETE', '/api/restaurants/nope')).body),
      { reason: 'not_found', errors: ['That restaurant is not on the list.'] });
    assert.equal(store.readRules().restaurants.length, 2);
    const gone = await write('DELETE', '/api/restaurants/carbone');
    assert.equal(gone.status, 200);
    assert.deepEqual(JSON.parse(gone.body), { ok: true, removed: 'carbone', name: 'Carbone' }); // the name too, for the extension's answer
    assert.deepEqual(store.readRules().restaurants.map(x => x.id), ['eightysix']);
    const last = store.readEvents(50).at(-1);
    assert.deepEqual([last.kind, last.source], ['rules_changed', 'dashboard']);
  } finally {
    await dash.close();
  }
});

// A restaurant removed while its table waits for an answer would leave a "Book it" tap that fails with the bot's internal
// words and never releases the table.
test('a restaurant with a table waiting for an answer is not removed', async () => {
  const slot = { date: '2026-12-26', time: '19:30', partySize: 2 };
  const waiting = [
    { awaiting: { holdId: 'h1', slot, deadline: '2099-01-01T12:00:00Z', choices: ['confirm', 'cancel'] }, hold: null },
    { awaiting: null, hold: { id: 'h1', slot, expiresAt: null } },
  ];
  for (const pending of waiting) {
    const status = () => [{ id: 'eightysix', phase: 'watching', awaiting: null, hold: null }, { id: 'carbone', phase: 'holding', ...pending }];
    const { dash, store, write } = await start({ rules: twoRules(), status });
    try {
      const r = await write('DELETE', '/api/restaurants/carbone');
      assert.equal(r.status, 409);
      assert.deepEqual(JSON.parse(r.body), { reason: 'pending',
        errors: ['Carbone has a table waiting for your answer. Answer it first, then remove the restaurant.'] });
      assert.deepEqual(store.readRules().restaurants.map(x => x.id), ['eightysix', 'carbone']);
    } finally {
      await dash.close();
    }
  }
  // While the hold is still being opened there is no hold to tell of yet, and nothing to answer.
  const opening = () => [{ id: 'eightysix', phase: 'watching' }, { id: 'carbone', phase: 'disabled', awaiting: null, hold: null, holding: true }];
  const early = await start({ rules: twoRules(), status: opening });
  try {
    const r = await early.write('DELETE', '/api/restaurants/carbone');
    assert.equal(r.status, 409);
    assert.deepEqual(JSON.parse(r.body), { reason: 'pending', errors: ['The bot is working on a table at Carbone right now. Try again in a minute or two.'] });
    assert.deepEqual(early.store.readRules().restaurants.map(x => x.id), ['eightysix', 'carbone']);
  } finally {
    await early.dash.close();
  }
  // Another restaurant's hold does not stop it.
  const other = () => [{ id: 'eightysix', phase: 'holding', awaiting: { holdId: 'h2' }, hold: { id: 'h2' } }, { id: 'carbone', phase: 'disabled', awaiting: null, hold: null }];
  const { dash, write } = await start({ rules: twoRules(), status: other });
  try {
    assert.equal((await write('DELETE', '/api/restaurants/carbone')).status, 200);
  } finally {
    await dash.close();
  }
});

// The record of a removed restaurant would stay in state.json and sent-links.json, so added again it would come back
// "Booked", backing off or silent about the tables it had linked.
const RECORD = { booked: { at: '2026-12-20T15:00:00.000Z', slot: { date: '2099-01-02', time: '19:00', partySize: 2 } },
  backoff: { until: '2099-01-01T00:00:00.000Z', reason: 'blocked', step: 3 } };
const LINKS = { '2099-01-02 19:00 2': { seat: '', misses: 0, seenAt: 1_000, lookedAt: 2_000 } };
const CARBONE_LINK = restaurantLink(catalogEntry('carbone'));
function leaveRecords(store, ...ids) {
  for (const id of ids) {
    const s = store.forRestaurant(id);
    s.writeState({ ...RECORD, lastTickAt: id });
    s.writeSentLinks(LINKS);
    s.appendEvent({ kind: 'booked', slot: RECORD.booked.slot });
    s.appendObservation({ at: '2026-12-20T15:00:00.000Z', slots: [RECORD.booked.slot] });
  }
}
const FILES = ['rules.json', 'state.json', 'sent-links.json', 'events.jsonl', 'observations.jsonl'];
const filesOf = store => FILES.map(name => fs.readFileSync(path.join(store.dir, name), 'utf8'));

test('a removed restaurant leaves no state and no sent links behind, and added again it starts clean', async () => {
  const { port, dash, store, write } = await start({ rules: twoRules() });
  try {
    leaveRecords(store, 'eightysix', 'carbone');
    const loops = store.forRestaurant('carbone'); // what the bot's loop for Carbone writes through
    const others = { state: store.readStates().restaurants.eightysix, links: store.readSentLinks().restaurants.eightysix };
    const left = () => ({ state: store.readStates().restaurants, links: store.readSentLinks().restaurants });
    const [, , , events, observations] = filesOf(store);
    assert.equal((await write('DELETE', '/api/restaurants/carbone')).status, 200);
    assert.deepEqual(left(), { state: { eightysix: others.state }, links: { eightysix: others.links } });
    assert.ok(filesOf(store)[3].startsWith(events)); // the logs stay
    assert.equal(filesOf(store)[4], observations);
    // The loop is in the middle of a check, which ends in a block, and Carbone is added again before that.
    loops.writeState({ backoff: RECORD.backoff });
    assert.equal((await post(port, '/api/restaurants', { link: CARBONE_LINK })).status, 201);
    loops.writeSentLinks(LINKS);
    assert.deepEqual(left(), { state: { eightysix: others.state }, links: { eightysix: others.links } });
    const again = store.forRestaurant('carbone');
    assert.deepEqual([again.readState(), again.readSentLinks()], [DEFAULT_STATE, {}]);
  } finally {
    await dash.close();
  }
});

test('a removal that is refused changes nothing', async () => {
  const waiting = [{ id: 'eightysix', awaiting: null, hold: null }, { id: 'carbone', awaiting: { holdId: 'h1' }, hold: null }];
  const { port, dash, store, write } = await start({ rules: twoRules(), status: () => waiting });
  try {
    leaveRecords(store, 'eightysix', 'carbone');
    const views = ['eightysix', 'carbone'].map(id => store.forRestaurant(id));
    const before = filesOf(store);
    const refusals = [
      [409, () => write('DELETE', '/api/restaurants/eightysix')], // switched on
      [409, () => write('DELETE', '/api/restaurants/carbone')], // its table waits for an answer
      [404, () => write('DELETE', '/api/restaurants/nope')],
      [403, () => write('DELETE', '/api/restaurants/carbone', undefined, 'https://evil.example')],
      [403, () => req(port, { method: 'DELETE', path: '/api/restaurants/carbone' })], // no token
    ];
    for (const [status, run] of refusals) {
      assert.equal((await run()).status, status, String(run));
      assert.deepEqual(filesOf(store), before, String(run));
    }
    assert.deepEqual(views.map(v => v.removed.aborted), [false, false]); // their loops go on
  } finally {
    await dash.close();
  }
});

// Taken out of rules.json by hand, or by a save through the rules API, a restaurant keeps its record: only the dashboard's
// Remove drops it. Adding it on the dashboard drops whatever is there.
test('a restaurant that left the list another way starts clean too when it is added', async () => {
  const { port, dash, store, write } = await start({ rules: twoRules() });
  try {
    leaveRecords(store, 'eightysix', 'carbone');
    const loops = store.forRestaurant('carbone');
    assert.equal((await write('PUT', '/api/rules', JSON.stringify(baseRules()))).status, 200);
    assert.ok(store.readStates().restaurants.carbone.booked);
    assert.equal((await post(port, '/api/restaurants', { link: CARBONE_LINK })).status, 201);
    assert.deepEqual([store.readStates(), store.readSentLinks()].map(x => Object.keys(x.restaurants)), [['eightysix'], ['eightysix']]);
    loops.writeState(RECORD); // the loop from before, still at its check
    assert.deepEqual(Object.keys(store.readStates().restaurants), ['eightysix']);
  } finally {
    await dash.close();
  }
});

// The new one's own record goes, and no other: with the catalog's id in its place, the booking of the one on the list would go.
test('a second restaurant by a listed one\'s id drops only what is left under its own, and the listed one keeps its booking', async () => {
  const listed = { ...structuredClone(PRESETS.oresh), id: 'carbone', name: 'Carbone', enabled: false }; // another Carbone, on DoorDash
  const { port, dash, store } = await start({ rules: { ...baseRules(), restaurants: [listed] } });
  try {
    leaveRecords(store, 'carbone', 'carbone-2'); // carbone-2 was on the list once
    const its = store.forRestaurant('carbone');
    its.writeState({ hold: { id: 'h1', slot: RECORD.booked.slot, expiresAt: '2099-01-01T00:00:00.000Z' } }); // it holds a table, too, which is its own affair
    const before = [its.readState(), its.readSentLinks()];
    const added = await post(port, '/api/restaurants', { link: CARBONE_LINK });
    assert.deepEqual([added.status, json(added).restaurant.id], [201, 'carbone-2']);
    assert.deepEqual([its.readState(), its.readSentLinks(), its.removed.aborted], [...before, false]);
    assert.deepEqual([store.readStates(), store.readSentLinks()].map(x => Object.keys(x.restaurants)), [['carbone'], ['carbone']]);
  } finally {
    await dash.close();
  }
});

// Taken out of rules.json by hand while the bot holds a table there, a restaurant can still be booked: its lock comes with the
// answer. Added at that moment it would start clean and lose the lock.
test('a restaurant is not added while a table held from before may still be booked there', async () => {
  let now = Date.parse('2026-12-21T17:00:00Z');
  const { port, dash, store } = await start({ now: () => new Date(now) });
  try {
    const its = store.forRestaurant('carbone');
    its.writeState({ hold: { id: 'h1', slot: RECORD.booked.slot, expiresAt: '2026-12-21T17:05:00.000Z' } });
    its.writeSentLinks(LINKS);
    const files = () => FILES.slice(0, 3).map(name => fs.readFileSync(path.join(store.dir, name), 'utf8'));
    const before = files();
    const refused = await post(port, '/api/restaurants', { link: CARBONE_LINK });
    assert.equal(refused.status, 409);
    assert.deepEqual(json(refused), { reason: 'pending', errors: ['The bot still holds a table at that restaurant from before it left the list. Try again in a few minutes.'] });
    assert.deepEqual([files(), its.removed.aborted], [before, false]);
    now += 5 * 60_000; // it has lapsed
    assert.equal((await post(port, '/api/restaurants', { link: CARBONE_LINK })).status, 201);
    assert.deepEqual([store.readStates(), store.readSentLinks()].map(x => x.restaurants), [{}, {}]);
    // A hold whose end the platform did not give says nothing about now, and must not keep the restaurant out for good.
    const other = store.forRestaurant('lilia');
    other.writeState({ hold: { id: 'h2', slot: RECORD.booked.slot, expiresAt: null } });
    assert.equal((await post(port, '/api/restaurants', { link: 'https://resy.com/cities/new-york-ny/venues/lilia' })).status, 201);
  } finally {
    await dash.close();
  }
});

test('a record that cannot be dropped does not undo the removal, and keeps the restaurant from being added again until it can', async () => {
  const { port, dash, store, write } = await start({ rules: twoRules() });
  const file = path.join(store.dir, 'state.json');
  try {
    leaveRecords(store, 'eightysix', 'carbone');
    const saved = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, saved.slice(0, -5)); // broken by hand: it cannot be read, so nothing can be taken out of it
    assert.deepEqual(json(await write('DELETE', '/api/restaurants/carbone')), { ok: true, removed: 'carbone', name: 'Carbone' });
    const ids = () => store.readRules().restaurants.map(x => x.id);
    assert.deepEqual(ids(), ['eightysix']);
    const refused = await post(port, '/api/restaurants', { link: CARBONE_LINK });
    assert.deepEqual([refused.status, json(refused).reason, ids()], [502, 'error', ['eightysix']]);
    fs.writeFileSync(file, saved); // repaired, Carbone's old record with it
    assert.equal((await post(port, '/api/restaurants', { link: CARBONE_LINK })).status, 201);
    assert.deepEqual(Object.keys(store.readStates().restaurants), ['eightysix']);
  } finally {
    await dash.close();
  }
});

test('the last restaurant can be removed', async () => {
  const rules = baseRules();
  rules.restaurants[0].enabled = false;
  const { dash, store, write } = await start({ rules });
  try {
    assert.equal((await write('DELETE', '/api/restaurants/eightysix')).status, 200);
    assert.deepEqual(store.readRules().restaurants, []);
  } finally {
    await dash.close();
  }
});

test('a DELETE with a foreign Origin is refused', async () => {
  const { port, dash, store, write } = await start({ rules: twoRules() });
  try {
    assert.equal((await write('DELETE', '/api/restaurants/carbone', undefined, 'https://evil.example')).status, 403);
    assert.equal((await write('DELETE', '/api/restaurants/carbone', undefined, 'null')).status, 403);
    assert.equal((await req(port, { method: 'DELETE', path: '/api/restaurants/carbone' })).status, 403); // no token
    assert.equal(store.readRules().restaurants.length, 2);
  } finally {
    await dash.close();
  }
});

test('a DELETE with a bad id never throws out of the handler', async () => {
  const { dash, store, write } = await start({ rules: twoRules() });
  try {
    for (const bad of ['%E0%A4%A', '%', '%ZZ', 'carbone%2F', 'Carbone', 'carbone/', '', 'carb%6Fne%00']) {
      const r = await write('DELETE', `/api/restaurants/${bad}`);
      assert.equal(r.status, 404, bad);
      assert.equal(JSON.parse(r.body).reason, 'not_found', bad);
    }
    assert.equal(store.readRules().restaurants.length, 2);
    // The bot is still answering.
    assert.equal((await write('DELETE', '/api/restaurants/carb%6Fne')).status, 200); // an escaped id is read as it is spelled
  } finally {
    await dash.close();
  }
});

test('the report of an empty list is empty', async () => {
  const { port, dash } = await start({ rules: { ...baseRules(), restaurants: [] } });
  try {
    const get = p => req(port, { path: p, headers: { 'x-dashboard-token': 'tok' } });
    const all = await get('/api/report');
    assert.equal(all.status, 200);
    assert.equal(JSON.parse(all.body).ticks, 0);
    assert.equal((await get('/api/report?restaurant=carbone')).status, 404);
  } finally {
    await dash.close();
  }
});
