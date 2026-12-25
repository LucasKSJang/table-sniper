import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getEventListeners } from 'node:events';
import { runLoop } from '../src/main.mjs';
import { createMachine } from '../src/machine.mjs';
import { createStore } from '../src/store.mjs';
import { createFakeAdapter } from '../src/platforms/adapter.mjs';
import { newRestaurant } from '../src/adding.mjs';
import { withRelease } from '../src/dashboard/board.mjs';
import { zonedParts, zonedToDate } from '../src/time.mjs';
import { PRESETS, seededDir } from './rules-fixtures.mjs';

// A restaurant that is watched slowly naps for about ten minutes between two checks. When the time of its release is entered
// meanwhile, the bot wakes for it (src/main.mjs, nap). Everything else waits for the end of the nap, as it always has.

// Two restaurants as a pasted link adds them, switched on. With the clock's rand of 0.5 they nap for ten minutes exactly.
const on = found => ({ ...newRestaurant(found, new Set()), enabled: true });
const RESY = on({ platform: 'resy', name: 'Lilia', resy: { venueId: 418, slug: 'lilia', location: 'new-york-ny' } });
const DOORDASH = on({ platform: 'doordash', name: 'Quillfish NYC', doordash: { slug: 'quillfishny', storeId: '22222222-2222-4222-8222-222222222222' } });
const PATIENT = withRelease({ ...RESY, schedule: { ...RESY.schedule, fastIntervalSec: { min: 120, max: 120 } } }, '09:53', 30);
const at = hms => zonedToDate(`2026-12-22T${hms.slice(0, 5)}`).getTime() + Number(hms.slice(6) || 0) * 1000;
const clock = ms => { const p = zonedParts(new Date(ms)); return `${p.timeStr}:${String(p.seconds).padStart(2, '0')}`; };

// One restaurant's loop with the real machine and store, from one time to another on a clock of its own. meanwhile: what
// happens while the loop sleeps, by its time. answer: what a check finds, or a function that gives it. Both get the bot. The run
// answers when the loop looked whether to check (ticks), the checks it made as [time, dates], how long it slept each time (naps),
// what it logged, and the times of its checks.
async function run({ restaurant = RESY, from, until, meanwhile = {}, answer = { status: 'ok', httpStatus: 200, slots: [], ms: 5 }, state = null, others = [] }) {
  const root = createStore(seededDir('ts-nap-', { version: 2, pauses: [], restaurants: [restaurant, ...others] }));
  const { id } = restaurant;
  let t = at(from);
  const seen = { ticks: [], checks: [], naps: [], events: [] };
  const store = { ...root.forRestaurant(id), appendEvent: e => seen.events.push([clock(t), e.kind]) };
  if (state) store.writeState(state);
  const adapter = createFakeAdapter({ listSlots: ({ dates }) => { seen.checks.push([clock(t), dates]); return typeof answer === 'function' ? answer(bot) : answer; } });
  const machine = createMachine({ adapter, store, notifier: { send: async () => ({}) }, now: () => new Date(t), rand: () => 0.5 });
  machine.init();
  const bot = { root, passes: ms => { t += ms; }, change: fn => assert.deepEqual(root.writeRules({ ...root.readRules(), restaurants: root.readRules().restaurants.map(x => (x.id === id ? fn(x) : x)) }, 'dashboard').errors ?? [], []) };
  const due = Object.entries(meanwhile).map(([hms, what]) => [at(hms), what]).sort(([a], [b]) => a - b);
  const entry = { id, ref: { current: null }, store, machine: { ...machine, tick: () => { seen.ticks.push(clock(t)); return machine.tick(); } } };
  await runLoop({ entry, notifier: { send: async () => {} }, fake: true, makeFake: () => adapter, now: () => t,
    sleep: async ms => {
      const end = t + ms;
      seen.naps.push(ms);
      while (due.length && due[0][0] <= end) { const [when, what] = due.shift(); t = when; what(bot); }
      t = end;
    },
    exists: () => t < at(until), enabled: () => root.readRules().restaurants.find(x => x.id === id).enabled });
  return { ...seen, times: seen.checks.map(([hms]) => hms).filter((x, i, all) => x !== all[i - 1]) };
}
const save = (time, days = 30) => bot => bot.change(x => withRelease(x, time, days));

test('a release that is entered during a nap is not slept through: the bot checks as its minutes begin', async () => {
  for (const restaurant of [RESY, DOORDASH]) {
    const { times, checks } = await run({ restaurant, from: '09:51:20', until: '10:00:00', meanwhile: { '09:52:10': save('10:00') } });
    assert.deepEqual(times.slice(0, 2), ['09:51:20', '09:58:00'], restaurant.name); // the nap was to last until 10:01:20
    assert.ok(times.length > 5, `${restaurant.name} is watched fast from then on: ${times}`);
    const [, dates] = checks.find(([hms]) => hms === '09:58:00');
    assert.deepEqual([dates.at(-1), dates.length], ['2027-01-21', restaurant === RESY ? 31 : 1], restaurant.name);
  }
});

test('at night, when the bot rests, it wakes for a release that is entered then as well', async () => {
  const { ticks, times } = await run({ from: '04:40:00', until: '04:50:00', meanwhile: { '04:41:10': save('04:50') } });
  assert.deepEqual([ticks.slice(0, 2), times[0]], [['04:40:00', '04:48:00'], '04:48:00']); // it was to look again at 04:55
});

test('entered while its minutes run, the bot checks within half a minute, whichever of the two is new', async () => {
  for (const days of [30, 14]) { // the bot looks 14 days ahead already
    const { times } = await run({ from: '09:55:00', until: '10:00:00', meanwhile: { '09:59:10': save('10:00', days) } });
    assert.deepEqual(times.slice(0, 2), ['09:55:00', '09:59:30'], `${days} days`);
  }
  // Only the number of days put right, in the minutes of a release that is watched with long naps.
  const { checks } = await run({ restaurant: PATIENT, from: '09:51:30', until: '09:53:00', meanwhile: { '09:52:10': save('09:53', 21) } });
  assert.deepEqual(checks.map(([hms, dates]) => [hms, dates.at(-1)]), [['09:51:30', '2027-01-21'], ['09:52:30', '2027-01-12']]);
});

test('entered when its minutes are over, it changes nothing: the next ones are tomorrow', async () => {
  const { times } = await run({ from: '10:03:00', until: '10:14:00', meanwhile: { '10:06:00': save('10:00') } });
  assert.deepEqual(times, ['10:03:00', '10:13:00']);
});

test('entered while a check is under way, it counts for the nap after that check', async () => {
  let first = true;
  const answer = bot => {
    bot.passes(20_000);
    if (first) save('10:00')(bot);
    first = false;
    return { status: 'ok', httpStatus: 200, slots: [], ms: 20_000 };
  };
  const { times } = await run({ from: '09:51:00', until: '10:00:00', answer });
  assert.deepEqual(times.slice(0, 2), ['09:51:00', '09:58:00']);
});

// The same day with a change on the way and without: all that the loop does has to be the same in both.
const same = async (what, day, change, without = []) => {
  const all = changes => ({ ...day, meanwhile: { '09:52:10': bot => changes.forEach(f => f(bot)) } });
  const before = await run(all(without));
  assert.deepEqual(await run(all([...without, change])), before, what);
  return before;
};

test('a release that is moved away again during the nap wakes nobody', async () => {
  const gone = { '09:52:10': save('10:00'), '09:55:40': save('17:00') };
  assert.deepEqual((await run({ from: '09:51:00', until: '10:12:00', meanwhile: gone })).times, ['09:51:00', '10:01:00', '10:11:00']);
  // One that the last check knew of: the nap was to end as its minutes begin, and does.
  const known = { restaurant: withRelease(RESY, '10:00', 30), from: '09:53:00', until: '10:10:00' };
  assert.deepEqual((await run({ ...known, meanwhile: { '09:54:00': save('17:00') } })).times, ['09:53:00', '09:58:00', '10:08:00']);
});

// A machine at a time of its own, whose check can be watched while it is out: during gets { opened, bot, set } with each search.
async function check({ restaurant = RESY, from, during = () => {} }) {
  const root = createStore(seededDir('ts-nap-', { version: 2, pauses: [], restaurants: [restaurant] }));
  let t = at(from);
  const set = hms => { t = at(hms); };
  const bot = { root, change: fn => assert.deepEqual(root.writeRules({ ...root.readRules(), restaurants: root.readRules().restaurants.map(fn) }, 'dashboard').errors ?? [], []) };
  const adapter = createFakeAdapter({ listSlots: ({ opened }) => { during({ opened, bot, set }); return { status: 'ok', httpStatus: 200, slots: [], ms: 5 }; } });
  const machine = createMachine({ adapter, store: root.forRestaurant(restaurant.id), notifier: { send: async () => ({}) }, now: () => new Date(t), rand: () => 0.5 });
  machine.init();
  await machine.tick();
  return { machine, bot, set };
}
const pauseFrom = (from, to) => bot => bot.root.writeRules({ ...bot.root.readRules(), pauses: [{ id: 'p1', from: `2026-12-22T${from}`, to: to && `2026-12-22T${to}`, source: 'dashboard' }] }, 'dashboard');

// On DoorDash a check waits minutes for its turns, behind the fast checks of another restaurant.
test('a check that is out can be asked at any moment whether a release that was entered meanwhile has begun', async () => {
  const said = [];
  await check({ restaurant: DOORDASH, from: '09:57:00', during: ({ opened, bot, set }) => {
    if (said.length) return; // one search is enough
    const ask = what => said.push([what, opened()]);
    ask('nothing entered');
    save('10:00')(bot);
    ask('entered');
    set('09:58:00');
    ask('begun');
    bot.change(x => ({ ...x, enabled: false }));
    ask('switched off');
    bot.change(x => ({ ...x, enabled: true }));
    pauseFrom('09:50', null)(bot);
    ask('paused');
    pauseFrom('09:50', '09:55')(bot);
    fs.writeFileSync(path.join(bot.root.dir, 'rules.json'), '{"version": 2, "restau');
    ask('unreadable');
  } });
  assert.deepEqual(said, [['nothing entered', false], ['entered', false], ['begun', true], ['switched off', false], ['paused', false], ['unreadable', false]]);
});

test('the next check is told as the earlier one when a release that was entered since comes first', async () => {
  const next = m => clock(Date.parse(m.status().nextTickAt));
  const { machine, bot, set } = await check({ from: '09:51:00' });
  const planned = machine.status().nextTickAt;
  assert.equal(next(machine), '10:01:00');
  bot.change(x => ({ ...x, name: 'Lilia Grill', schedule: { ...x.schedule, slow: { ...x.schedule.slow, everyMin: 1 } } })); // counts from the next check on
  assert.equal(machine.status().nextTickAt, planned);
  save('10:00')(bot);
  assert.equal(next(machine), '09:58:00');
  save('17:00')(bot);
  assert.equal(machine.status().nextTickAt, planned); // later than planned, it changes nothing
  save('10:00')(bot);
  set('09:59:10');
  assert.equal(next(machine), '09:59:10'); // its minutes run: within half a minute, and the panel shows minutes
  pauseFrom('09:50', null)(bot);
  assert.equal(machine.status().nextTickAt, planned);
  // Nothing is expected of a restaurant that rests after a refusal, and none is invented.
  const off = await check({ from: '09:51:00' });
  off.bot.root.writeRestaurantState('lilia', { nextTickAt: null });
  save('10:00')(off.bot);
  assert.equal(off.machine.status().nextTickAt, null);
});

test('no other change of the settings ends a nap', async () => {
  const other = { ...structuredClone(PRESETS.oresh), enabled: false };
  const changes = {
    'its name, its wanted times and its mode': bot => bot.change(x => ({ ...x, name: 'Lilia Grill', wants: [{ days: ['thu'], timeFrom: null, timeTo: null }], testMode: false })),
    'its rules, and the switch for every restaurant': bot => {
      bot.change(x => ({ ...x, rules: [{ id: 'r1', type: 'exclude', dateFrom: '2027-01-01', dateTo: '2027-01-02', timeFrom: null, timeTo: null, note: '' }] }));
      bot.root.writeRules({ ...bot.root.readRules(), alertSameTableAgain: false }, 'dashboard');
    },
    'the time of another restaurant': bot => bot.root.writeRules({ ...bot.root.readRules(), restaurants: bot.root.readRules().restaurants.map(x => (x.id === 'oresh' ? withRelease(x, '10:03', 7) : x)) }, 'dashboard'),
  };
  for (const restaurant of [RESY, withRelease(RESY, '17:00', 14)]) {
    const faster = bot => bot.change(x => ({ ...x, schedule: { ...x.schedule, fastIntervalSec: { min: 20, max: 30 } } }));
    for (const [what, change] of Object.entries({ ...changes, 'how fast it is watched': faster })) await same(what, { restaurant, others: [other], from: '09:51:00', until: '10:00:00' }, change);
  }
  // It counts most in the minutes of a release that is watched with long naps: there a window is open, whatever was changed.
  for (const [what, change] of Object.entries(changes)) {
    const { times } = await same(what, { restaurant: PATIENT, others: [other], from: '09:51:30', until: '09:57:00' }, change);
    assert.deepEqual(times, ['09:51:30', '09:53:30', '09:55:30'], what);
  }
  // The same schedule in another order is no change, also in the minutes of a release that is watched with long naps.
  const turned = bot => bot.change(x => ({ ...x, schedule: Object.fromEntries(Object.entries(x.schedule).reverse()) }));
  assert.deepEqual((await same('the order', { restaurant: PATIENT, from: '09:51:30', until: '09:57:00' }, turned)).times, ['09:51:30', '09:53:30', '09:55:30']);
  // Slower or faster watching counts from the next check on.
  const { times } = await run({ from: '09:51:00', until: '10:04:00', meanwhile: { '09:52:10': bot => bot.change(x => ({ ...x, schedule: { ...x.schedule, slow: { ...x.schedule.slow, everyMin: 1 } } })) } });
  assert.deepEqual(times, ['09:51:00', '10:01:00', '10:02:00', '10:03:00']);
});

test('a restaurant that is off, paused, booked or resting after a refusal is not woken, nor one whose check failed', async () => {
  const pause = (from, to) => bot => bot.root.writeRules({ ...bot.root.readRules(), pauses: [{ id: 'p1', from: `2026-12-22T${from}`, to: to && `2026-12-22T${to}`, source: 'dashboard' }] }, 'dashboard');
  // Entered at 09:52:10, the minutes of a release at 09:54 run already: a loop that did not mind would look at 09:52:20.
  const day = { from: '09:51:50', until: '10:05:00' };
  const now = save('09:54');
  await same('switched off', day, now, [bot => bot.change(x => ({ ...x, enabled: false }))]);
  await same('paused', day, now, [pause('09:50', null)]);
  await same('to be paused by then', day, save('10:00'), [pause('09:57', '10:30')]);
  const slot = { date: '2026-12-31', time: '19:00', partySize: 2 };
  await same('booked', { ...day, state: { booked: { at: '2026-12-20T15:00:00Z', slot, reservationId: null, via: 'confirm' } } }, now);
  const refused = await same('refused', { ...day, answer: { status: 'rate_limited', httpStatus: 429, slots: [], ms: 5, retryAfterSec: 15 * 60 } }, now);
  assert.deepEqual(refused.times, ['09:51:50']); // no call before its time is up
  await same('failed', { from: '09:51:50', until: '09:52:50', answer: () => { throw new Error('The page did not load'); } }, now);
  // A pause that is over before the release, or ends in its minutes, holds nothing up.
  for (const [end, woken] of [['09:57', '09:58:00'], ['09:58', '09:58:00'], ['10:00', '10:00:20']]) {
    const { times } = await run({ ...day, meanwhile: { '09:52:10': pause('09:52', end), '09:53:10': save('10:00') } });
    assert.deepEqual(times.slice(0, 2), ['09:51:50', woken]);
  }
});

test('rules that cannot be read in the middle of a nap change nothing', async () => {
  const broken = {};
  const file = bot => path.join(bot.root.dir, 'rules.json');
  const spoil = bot => { broken.text = fs.readFileSync(file(bot), 'utf8'); fs.writeFileSync(file(bot), '{"version": 2, "restau'); };
  const mend = bot => fs.writeFileSync(file(bot), broken.text);
  const day = { from: '09:51:00', until: '10:12:00' };
  assert.deepEqual(await run({ ...day, meanwhile: { '09:52:10': spoil, '09:57:40': mend } }), await run(day));
  const { times } = await run({ from: '09:51:00', until: '10:00:00', meanwhile: { '09:52:10': spoil, '09:54:40': mend, '09:55:10': save('10:00') } });
  assert.deepEqual(times.slice(0, 2), ['09:51:00', '09:58:00']);
  // Unreadable just as a check begins, which then reads them all the same: the loop does not know what the check went by, and sleeps as before.
  const naps = [];
  let reads = 0;
  const store = { appendEvent: () => {}, readRules: () => { if (reads++ === 0) throw new Error('rules.json is busy'); return withRelease(RESY, '10:00', 30); } };
  const entry = { id: 'lilia', ref: { current: null }, store, machine: { tick: async () => ({ delayMs: 10 * 60_000, phase: 'watching' }) } };
  await runLoop({ entry, notifier: { send: async () => {} }, fake: true, now: () => at('09:59:00'), sleep: async ms => { naps.push(ms); }, exists: () => naps.length < 1 });
  assert.deepEqual(naps, [10 * 60_000]);
});

test('a nap that nothing changes lasts as long as before, in slices of at most half a minute', async () => {
  const { naps, ticks } = await run({ from: '09:51:00', until: '10:12:00' });
  assert.deepEqual([naps, ticks], [Array(60).fill(30_000), ['09:51:00', '10:01:00', '10:11:00']]);
  // The loop's other sleeps are still one each: here the minute it waits after a booking.
  const booked = { at: '2026-12-20T15:00:00Z', slot: { date: '2026-12-31', time: '19:00', partySize: 2 }, reservationId: null, via: 'confirm' };
  assert.deepEqual((await run({ from: '09:51:00', until: '09:54:00', state: { booked } })).naps, [60_000, 60_000, 60_000]);
});

// One timer runs on while the computer sleeps, and is over when it wakes. Slices that only counted would nap on from there.
test('a computer that slept in the middle of a nap finds it over when it wakes', async t => {
  let slept = 0;
  t.mock.method(performance, 'now', () => slept);
  const naps = [];
  const root = createStore(seededDir('ts-nap-', { version: 2, pauses: [], restaurants: [RESY] }));
  let ticks = 0;
  const entry = { id: 'lilia', ref: { current: null }, store: root.forRestaurant('lilia'), machine: { tick: async () => { ticks++; return { delayMs: 10 * 60_000, phase: 'watching' }; } } };
  await runLoop({ entry, notifier: { send: async () => {} }, fake: true, now: () => at('09:51:00'), exists: () => ticks < 2,
    sleep: async ms => { naps.push(ms); slept += ticks === 1 && naps.length === 3 ? 3_600_000 : ms; } }); // an hour asleep
  assert.deepEqual(naps, [30_000, 30_000, 30_000, ...Array(20).fill(30_000)]); // over after the third slice, and the next one is whole
});

test('a loop in a nap ends at once when its restaurant is removed, and its slices leave no listener behind', { timeout: 20_000 }, async t => {
  const root = createStore(seededDir('ts-nap-', { version: 2, pauses: [], restaurants: [RESY] }));
  const store = root.forRestaurant('lilia');
  let listed = true;
  t.after(() => { listed = false; });
  const entry = { id: 'lilia', ref: { current: null }, store, machine: { tick: async () => ({ delayMs: 15 * 60_000, phase: 'watching' }) } };
  const ended = runLoop({ entry, notifier: { send: async () => {} }, fake: true, exists: () => listed });
  await new Promise(r => setTimeout(r, 50)); // it naps now
  assert.equal(getEventListeners(store.removed, 'abort').length, 1);
  root.forgetRestaurant('lilia');
  await Promise.race([ended, new Promise((_, no) => setTimeout(() => no(new Error('the loop still runs')), 1000).unref())]);
  assert.equal(root.readEvents().at(-1).kind, 'loop_stopped');
  assert.equal(getEventListeners(store.removed, 'abort').length, 0);
  // Not after what is left of its slices: the third is its last.
  assert.equal((await run({ from: '09:51:00', until: '10:05:00', meanwhile: { '09:52:10': bot => bot.root.forgetRestaurant('lilia') } })).naps.length, 3);
});
