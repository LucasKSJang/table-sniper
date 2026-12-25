import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runLoop } from '../src/main.mjs';
import { createMachine } from '../src/machine.mjs';
import { createNotifier } from '../src/notifier.mjs';
import { createStore } from '../src/store.mjs';
import { createFakeAdapter } from '../src/platforms/adapter.mjs';
import { newRestaurant } from '../src/adding.mjs';
import { newsOf, ticketsFrom, tickerLines } from '../src/dashboard/board.mjs';
import { EIGHTYSIX, seededDir } from './rules-fixtures.mjs';

// The page gets the last 200 events that say something new (/api/events). While something is wrong a bot writes the same again at
// every check, and those repeats left no room for the links of the day.

const LINKS_ONLY = { ...newRestaurant({ platform: 'resy', name: 'Lilia', resy: { venueId: 418, slug: 'lilia', location: 'new-york-ny' } }, new Set()), enabled: true };
const HOLDS = { ...EIGHTYSIX, linkOnly: false };
const HOUR = 3_600_000;
const NINE = Date.parse('2026-12-22T14:00:00Z'); // 09:00 in New York
const TABLE = { date: '2026-12-26', time: '19:30', partySize: 2, seatingId: 's1', url: '/dineout/reservation/checkout?x=1' };
const answer = (status, more = {}) => ({ status, httpStatus: 200, slots: [], ms: 5, ...more });
const never = async () => { throw new Error('no route to host'); };

// What the loop of one restaurant writes from nine in the morning on, with the real machine, store and notifier on a clock of its own.
async function written({ restaurant, plan, hours, deliver = async () => {} }) {
  const root = createStore(seededDir('ts-events-', { version: 2, pauses: [], restaurants: [restaurant] }));
  let t = NINE;
  const events = [];
  const store = { ...root.forRestaurant(restaurant.id), appendEvent: e => events.push({ at: new Date(t).toISOString(), restaurant: restaurant.id, ...e }) };
  const notifier = createNotifier({ channels: [{ name: 'telegram', photos: true, send: deliver }], now: () => t, log: e => events.push({ at: new Date(t).toISOString(), ...e }) });
  const adapter = createFakeAdapter(plan);
  const sleep = async ms => { t += Math.max(1, ms); };
  const machine = createMachine({ adapter, store, notifier, now: () => new Date(t), rand: () => 0.5, sleep });
  machine.init();
  await runLoop({ entry: { id: restaurant.id, ref: { current: null }, store, machine }, notifier, fake: true, makeFake: () => adapter, now: () => t, sleep, exists: () => t < NINE + hours * HOUR });
  return events;
}

const TROUBLES = {
  'its login is out': { restaurant: HOLDS, plan: { checkSession: 'logged_out' } },
  'its login is out, and it only sends links': { restaurant: LINKS_ONLY, plan: { checkSession: 'logged_out' } },
  'its login cannot be read': { restaurant: LINKS_ONLY, plan: { checkSession: never } },
  'every search asks for a login': { restaurant: HOLDS, plan: { listSlots: answer('logged_out', { httpStatus: 401, watchTab: true }) } },
  'every search fails': { restaurant: HOLDS, plan: { listSlots: answer('error', { httpStatus: 500 }) } },
  'every check fails': { restaurant: HOLDS, plan: { listSlots: never } },
  'the platform asks it to slow down': { restaurant: HOLDS, plan: { listSlots: answer('rate_limited', { httpStatus: 429 }) } },
  'the platform refuses it': { restaurant: HOLDS, plan: { listSlots: answer('blocked', { httpStatus: 403 }) } },
  'its alerts do not get through': { restaurant: LINKS_ONLY, plan: { listSlots: answer('ok', { slots: [TABLE] }) }, deliver: never },
  'its holds are turned down': { restaurant: HOLDS, plan: { listSlots: answer('ok', { slots: [TABLE] }), hold: { ok: false, reason: 'error', detail: 'HTTP 500' } } },
};
for (const [what, trouble] of Object.entries(TROUBLES)) {
  test(`however long it lasts, it takes no more room among the events: ${what}`, async t => {
    t.mock.method(console, 'error', () => {}); // the loop prints each check that fails, a thousand of them here
    const kinds = events => [...new Set(events.map(e => e.kind))];
    const hours = async n => { const all = await written({ ...trouble, hours: n }); return { all, news: newsOf(all, 500) }; };
    const [short, long] = [await hours(5), await hours(11)];
    assert.ok(long.all.length > short.all.length, `it goes on writing: ${kinds(long.all)}`);
    assert.deepEqual(long.news.map(e => e.kind).sort(), short.news.map(e => e.kind).sort());
    assert.ok(long.news.length <= 12, `${long.news.length} of ${long.all.length} are left: ${long.news.map(e => e.kind)}`);
    // What the page shows of them stays the same: a ticket and a line are placed by their newest event.
    const now = NINE + 11 * HOUR;
    assert.deepEqual(tickerLines(long.news, now), tickerLines(long.all, now));
    assert.deepEqual(ticketsFrom([], long.news, now), ticketsFrom([], long.all, now));
  });
}
