import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/store.mjs';
import { createMachine } from '../src/machine.mjs';
import { runLoop } from '../src/main.mjs';
import { createDoorDashAdapter, createPacer } from '../src/platforms/doordash.mjs';

// How soon a table is told depends on the loop, the machine, the order of the dates and the queue that all DoorDash restaurants share.
// Here they run together through an afternoon for three restaurants. Only the clock and DoorDash itself are made up.
const MIN = 60_000;
const at = time => Date.parse(`2027-01-14T${time}:00-05:00`);
const dayAfter = n => new Date(Date.parse('2027-01-14T00:00:00Z') + n * 24 * 60 * MIN).toISOString().slice(0, 10);
const RESTAURANTS = [
  { id: 'heron', partySizes: [1, 2, 3], daysAhead: 14, fastWindows: [{ start: '16:58', end: '17:05' }], fastOffsetsDays: [0, 14] },
  { id: 'larder', partySizes: [2, 3], daysAhead: 7, fastWindows: [], fastOffsetsDays: [] },
  { id: 'walrus', partySizes: [2, 3], daysAhead: 14, fastWindows: [], fastOffsetsDays: [] },
].map(({ id, partySizes, daysAhead, fastWindows, fastOffsetsDays }, i) => ({ id, name: id, platform: 'doordash', enabled: true, testMode: true, linkOnly: true,
  doordash: { slug: id, storeId: `${i}${i}${i}${i}${i}${i}${i}${i}-0000-4000-8000-000000000000` }, partySize: partySizes[0], partySizes, daysAhead, preferredTime: '19:00', wants: [], rules: [],
  schedule: { fastWindows, fastOffsetsDays, fastIntervalSec: { min: 25, max: 30 }, slow: { from: '07:00', to: '01:00', everyMin: 1 } } }));

// tables: { id, date, size, time, from, to }, open between those two times. → every call and every table that was told, with its time.
async function afternoon({ from, to, tables }) {
  let now = from;
  let timers = [];
  const sleep = ms => new Promise(wake => timers.push({ at: now + ms, wake }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-rounds-'));
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ version: 2, pauses: [], restaurants: RESTAURANTS }));
  const store = createStore(dir);
  const pace = createPacer({ now: () => now, sleep });
  const calls = [];
  const told = [];
  const page = ({ id, doordash: { storeId } }) => ({
    url: () => 'https://www.doordash.com/', goto: async () => ({ status: () => 200 }), title: async () => 'DoorDash', frames: () => [],
    evaluate: async (_fn, { url }) => {
      const q = new URL(url, 'https://www.doordash.com').searchParams;
      const call = { id, date: q.get('reservation.date'), size: Number(q.get('reservation.party_size')), at: now };
      calls.push(call);
      await sleep(700);
      const open = tables.filter(x => x.id === id && x.date === call.date && x.size === call.size && x.from <= call.at && call.at < x.to);
      for (const x of open) x.seenAt ??= now;
      return { status: 200, ms: 700, text: open.map(x => `"/dineout/reservation/checkout?reservation_store_id=${storeId}&date=${x.date}&time=${x.time.replace(':', '%3A')}&party_size=${x.size}&seating_id=s"`).join(' ') };
    },
  });
  const loops = RESTAURANTS.map(x => {
    const own = store.forRestaurant(x.id);
    const adapter = createDoorDashAdapter({ page: page(x), getTarget: () => x.doordash, pace, cooldown: { until: 0 }, now: () => now });
    adapter.checkSession = async () => 'ok';
    const notifier = { send: async (kind, text) => { if (kind === 'slotAlert') told.push({ id: x.id, text, at: now }); return ['telegram']; } };
    const machine = createMachine({ adapter, store: own, notifier, now: () => new Date(now), rand: () => 0.5 });
    machine.init();
    const entry = { id: x.id, name: () => x.id, platform: 'doordash', store: own, ref: { current: null }, machine, notifier };
    return runLoop({ entry, notifier, attach: async () => ({ adapter, close: async () => {} }), sleep, now: () => now, exists: () => now < to, chromePort: 1, chromeUp: async () => true });
  });
  let over = false;
  Promise.all(loops).then(() => { over = true; });
  while (!over) {
    for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r));
    const next = Math.min(...timers.map(x => x.at));
    const due = timers.filter(x => x.at === next);
    timers = timers.filter(x => x.at !== next);
    now = Math.max(now, Number.isFinite(next) ? next : now);
    for (const x of due) x.wake();
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { calls, told };
}

test('three DoorDash restaurants: today and tomorrow every few minutes, a table told as it is seen, and a release window watched from its start', async () => {
  const [from, opens, to] = [at('14:30'), at('16:58'), at('17:06')];
  const tables = [['heron', 0, 1, '17:00', '15:03'], ['larder', 1, 3, '18:30', '15:20'], ['walrus', 0, 2, '19:45', '15:41'], ['heron', 1, 3, '20:15', '16:10'], ['walrus', 9, 2, '19:00', '15:00']]
    .map(([id, ahead, size, time, open]) => ({ id, date: dayAfter(ahead), size, time, from: at(open), to: at(open) + (ahead > 1 ? 50 : 7) * MIN }));
  const { calls, told } = await afternoon({ from, to, tables });

  // The dates come round in time, without more calls than DoorDash allows.
  const longest = { near: 0, later: 0 };
  for (const x of RESTAURANTS) {
    for (let ahead = 0; ahead <= x.daysAhead; ahead++) {
      for (const size of x.partySizes) {
        const looks = [from, ...calls.filter(c => c.id === x.id && c.date === dayAfter(ahead) && c.size === size && c.at < opens).map(c => c.at), opens];
        const which = ahead <= 1 ? 'near' : 'later';
        longest[which] = Math.max(longest[which], ...looks.slice(1).map((look, i) => look - looks[i]));
      }
    }
  }
  assert.ok(longest.near <= 7 * MIN, `today or tomorrow was not looked at for ${longest.near / MIN} minutes`);
  assert.ok(longest.later <= 45 * MIN, `a later date was not looked at for ${longest.later / MIN} minutes`);
  for (const c of calls) assert.ok(calls.filter(o => o.at > c.at - 10 * MIN && o.at <= c.at).length <= 54, 'at most 5 calls a minute, and 4 at once');

  // Each table is told once, as soon as DoorDash has shown it, and not when the check it was seen in is over.
  assert.equal(told.length, tables.length);
  for (const x of tables) {
    const mine = told.filter(m => m.id === x.id && m.text.includes(`date=${x.date}`) && m.text.includes(`party_size=${x.size}`));
    assert.deepEqual(mine.map(m => m.at), [x.seenAt], `${x.id} ${x.date}`);
    assert.ok(x.seenAt < x.to);
  }

  // The restaurant with a release goes over to it at once: its first check there does not wait for the ordinary one to end.
  const release = calls.find(c => c.id === 'heron' && c.date === dayAfter(14) && c.at >= opens);
  assert.ok(release.at - opens <= 30_000, `the new date was first asked for ${(release.at - opens) / 1000} s into the window`);
});
