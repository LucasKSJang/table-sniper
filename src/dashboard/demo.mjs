// Demo mode: invented data for the real dashboard, used for the README's screenshots. Nothing here is a real booking,
// wanted time or rule, and nothing here starts Chrome or sends an alert: seedDemo writes the data folder's four files, and
// demoFleet answers the dashboard from them.
import fs from 'node:fs';
import path from 'node:path';
import { CATALOG, fromCatalog } from '../catalog.mjs';
import { DEFAULT_STATE } from '../store.mjs';
import { activePause } from '../rules.mjs';
import { zonedParts, zonedToDate, addDays } from '../time.mjs';

const MIN = 60_000;
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// The five restaurants switched on, and what each one shows.
const ON = ['eightysix', 'oresh', 'carbone', 'tatiana', 'fourhorsemen'];
const AWAITING = 'oresh';
const HANDOFF = 'carbone';
const BOOKED = 'tatiana';
const ALERTED = 'eightysix';
const FAST = 'fourhorsemen';
// The bot asks first at two of them and has booked by a rule at the third, so these three are off Links only and have test
// mode off. The other two are as every restaurant starts.
const ASKING = [AWAITING, HANDOFF];
const HOLDING = [...ASKING, BOOKED];

// The invented wishes: Friday and Saturday evenings, and an early Sunday dinner.
export const DEMO_WANTS = [
  { days: ['fri', 'sat'], timeFrom: '18:00', timeTo: '22:00' },
  { days: ['sun'], timeFrom: '16:30', timeTo: '19:30' },
];

// An auto rule for one week, but not where the bot asks first, and an exclude rule for one day, both counted from today. The
// week has the Friday of the demo's booking in it. Rule ids are unique across the file, so each carries its restaurant's id.
export const demoRules = (today, id) => [
  ...(ASKING.includes(id) ? []
    : [{ id: `${id}-auto`, type: 'auto', dateFrom: addDays(today, 5), dateTo: addDays(today, 11), timeFrom: '19:00', timeTo: '20:00', maxChargeUsd: 25 }]),
  { id: `${id}-skip`, type: 'exclude', dateFrom: addDays(today, 21), dateTo: addDays(today, 21), timeFrom: null, timeTo: null },
];

const dayName = date => DAY_NAMES[new Date(`${date}T00:00:00Z`).getUTCDay()];
// The first date at least `minAhead` days after `from` that falls on one of these weekdays.
function nextOn(from, days, minAhead) {
  let d = addDays(from, minAhead);
  while (!days.includes(dayName(d))) d = addDays(d, 1);
  return d;
}
const iso = ms => new Date(ms).toISOString();
const plusMinutes = (hhmm, plus) => {
  const m = (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) + plus) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

export function seedDemo(dir, now) {
  fs.mkdirSync(dir, { recursive: true });
  const nowMs = now.getTime();
  const today = zonedParts(now).dateStr;
  const fastStart = zonedParts(new Date(Math.round((nowMs + 35 * MIN) / MIN) * MIN)).timeStr;
  const fastEnd = plusMinutes(fastStart, 7);

  const restaurants = CATALOG.map(entry => {
    const mayHold = HOLDING.includes(entry.id);
    const x = fromCatalog(entry, ON.includes(entry.id) ? { enabled: true, linkOnly: !mayHold, testMode: !mayHold, partySize: 2, partySizes: [2],
      wants: structuredClone(DEMO_WANTS), rules: demoRules(today, entry.id) } : {});
    if (entry.id === FAST) Object.assign(x, { partySizes: [2, 4], schedule: { ...x.schedule, fastWindows: [{ start: fastStart, end: fastEnd }], fastOffsetsDays: [] } });
    return x;
  });
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ version: 2, pauses: [], restaurants }, null, 2));

  // State: the dashboard's status comes from here, awaiting and hand-offs included.
  const weekend = ['fri', 'sat'];
  const states = {};
  for (const id of ON) {
    states[id] = { ...structuredClone(DEFAULT_STATE), lastTickAt: iso(nowMs - 12_000), nextTickAt: iso(nowMs + 18_000), awaiting: null, handoffs: [] };
  }
  states[AWAITING].awaiting = {
    holdId: 'demo-hold-1', slot: { date: nextOn(today, weekend, 2), time: '19:30', partySize: 2 }, // at most the 7 days that Or'esh looks ahead
    deadline: iso(nowMs + 4 * MIN), choices: ['confirm', 'cancel'],
  };
  states[HANDOFF].handoffs = [{ holdId: 'demo-hold-2', slot: { date: nextOn(today, ['sat'], 6), time: '20:00', partySize: 2 }, at: iso(nowMs - 12 * MIN) }];
  const bookedAt = iso(nowMs - 2 * 86_400_000); // its last check: a booked restaurant rests
  states[BOOKED] = {
    ...states[BOOKED], lastTickAt: bookedAt, nextTickAt: null,
    booked: { at: bookedAt, slot: { date: nextOn(today, ['fri'], 5), time: '19:00', partySize: 2 }, reservationId: null, via: 'auto' },
  };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ restaurants: states }, null, 2));

  // Events: one table link in the last hour, older ones before it.
  const events = [
    { at: bookedAt, kind: 'booked', restaurant: BOOKED, slot: states[BOOKED].booked.slot, reservationId: null, via: 'auto' },
    { at: iso(nowMs - 26 * 3_600_000), kind: 'slot_alert', restaurant: FAST, slot: { date: nextOn(today, ['sat'], 8), time: '19:15', partySize: 2 } },
    { at: iso(nowMs - 18 * MIN), kind: 'slot_alert', restaurant: ALERTED, slot: { date: nextOn(today, weekend, 4), time: '20:30', partySize: 2 } },
  ];
  fs.writeFileSync(path.join(dir, 'events.jsonl'), events.map(e => `${JSON.stringify(e)}\n`).join(''));

  // Observations: seven days back, each restaurant checked around its release time. Tables open at the release and go
  // within minutes, except on two days, so most dates show some. Where no time is announced, a table for the same evening
  // comes back around noon.
  const observations = [];
  for (const x of restaurants.filter(r => r.enabled)) {
    const release = CATALOG.find(e => e.id === x.id).schedule.fastWindows[0]?.start;
    const last = x.id === BOOKED ? Date.parse(bookedAt) : nowMs;
    for (let back = 7; back >= 0; back--) {
      const day = addDays(today, -back);
      const dates = [addDays(day, release ? x.daysAhead : 0)];
      const bare = back === 3 || back === 5;
      const base = zonedToDate(`${day}T${release ?? '11:48'}`).getTime() + 2 * MIN;
      const steps = release ? [[0, []], [4_000, bare ? [] : ['19:30', '20:00']], [90_000, bare ? [] : ['20:00']], [20 * MIN, []]]
        : [[0, []], [10 * MIN, bare ? [] : ['21:15']], [20 * MIN, []]];
      for (const [offset, times] of steps) {
        if (base + offset > last) continue;
        observations.push({
          restaurant: x.id, at: iso(base + offset), mode: release ? 'fast' : 'slow', dates, status: 'ok', http: 200, ms: 180 + (offset % 90),
          slots: times.map(time => ({ date: dates[0], time, partySize: 2 })),
        });
      }
    }
  }
  observations.sort((a, b) => a.at.localeCompare(b.at));
  fs.writeFileSync(path.join(dir, 'observations.jsonl'), observations.map(o => `${JSON.stringify(o)}\n`).join(''));
}

// The fleet the dashboard expects, answering from the seeded state. A tap on a button answers 'accepted' and clears the
// entry in the demo's own state; nothing is held or booked.
export function demoFleet(store) {
  const statusOf = (rule, s, pause) => ({
    awaiting: s.awaiting ?? null, handoffs: s.handoffs ?? [],
    id: rule.id, name: rule.name, platform: rule.platform, enabled: rule.enabled,
    phase: !rule.enabled ? 'disabled' : s.booked ? 'booked' : pause ? 'paused' : 'watching',
    testMode: rule.testMode, linkOnly: rule.linkOnly === true, target: rule.name,
    lastTickAt: s.lastTickAt, nextTickAt: s.nextTickAt, hold: null, booked: s.booked ?? null, backoff: null,
    lastError: null, lastErrorAt: null, lastOkAt: s.lastTickAt, pause, holdCooldownUntil: null, watchingLoggedOut: false,
  });
  const owner = (field, holdId) => {
    const all = store.readStates().restaurants;
    const id = Object.keys(all).find(k => [].concat(all[k][field] ?? []).some(h => h.holdId === holdId));
    return id ? { id, state: all[id] } : null;
  };
  return {
    ids: () => store.readRules().restaurants.map(r => r.id),
    status() {
      const states = store.readStates().restaurants;
      const rules = store.readRules();
      const pause = activePause(rules, new Date());
      return rules.restaurants.map(r => statusOf(r, { ...structuredClone(DEFAULT_STATE), ...(states[r.id] ?? {}) }, pause));
    },
    decide(holdId) {
      const found = owner('awaiting', holdId);
      if (!found) return 'unknown';
      store.writeRestaurantState(found.id, { awaiting: null });
      return 'accepted';
    },
    async handoff(holdId) {
      const found = owner('handoffs', holdId);
      if (!found) return 'unknown';
      store.writeRestaurantState(found.id, { handoffs: found.state.handoffs.filter(h => h.holdId !== holdId) });
      return 'accepted';
    },
    clearBooked(id) {
      if (!store.readRules().restaurants.some(r => r.id === id)) return false;
      store.writeRestaurantState(id, { booked: null });
      return true;
    },
  };
}
