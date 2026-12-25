import { ranAsProgram, loadSettings } from './env.mjs';
import { zonedParts, daysBetween, eveningOf, setTimeZone } from './time.mjs';
import { timeZoneOf } from './rules.mjs';
import { createStore, dataDir } from './store.mjs';

// A slot "appears" when it is visible for a checked date and was not visible
// the last time that same date was checked.
export function summarize(observations) {
  const byHour = {};
  const byOffset = {};
  const appearances = [];
  const visible = new Map();
  let ticks = 0;
  let withSlots = 0;
  const opens = []; // when the calendar's last released date moved: a new date opened
  let lastHorizon = null;
  for (const o of observations) {
    ticks++;
    if (o.status !== 'ok') continue;
    if (o.horizon) {
      if (lastHorizon !== null && o.horizon > lastHorizon) {
        const q = zonedParts(new Date(o.at));
        opens.push({ at: o.at, local: `${q.dateStr} ${q.timeStr}`, horizon: o.horizon });
      }
      lastHorizon = o.horizon;
    }
    const slots = o.slots ?? [];
    if (slots.length) withSlots++;
    const p = zonedParts(new Date(o.at));
    // The tables by the day they stand under: their own date or, for one after midnight, its evening where the check did not ask for
    // that date.
    const byDay = new Map((o.dates ?? []).map(d => [d, new Map()]));
    for (const s of slots) byDay.get(byDay.has(s.date) ? s.date : eveningOf(s))?.set(`${s.date} ${s.time}`, s);
    for (const [d, now] of byDay) {
      const before = visible.get(d) ?? new Map();
      for (const [key, s] of now) {
        if (before.has(key)) continue;
        const hour = p.timeStr.slice(0, 2);
        byHour[hour] = (byHour[hour] ?? 0) + 1;
        const off = daysBetween(p.dateStr, d);
        byOffset[off] = (byOffset[off] ?? 0) + 1;
        appearances.push({ at: o.at, local: `${p.dateStr} ${p.timeStr}`, date: s.date, time: s.time });
      }
      visible.set(d, now);
    }
  }
  return { ticks, withSlots, appearances: appearances.length, byHour, byOffset, recent: appearances.slice(-20), opens: opens.slice(-10) };
}

if (ranAsProgram(import.meta.url, process.argv[1])) {
  const store = createStore(dataDir(loadSettings()));
  setTimeZone(timeZoneOf(store.readRules()));
  const ids = process.argv[2] ? [process.argv[2]] : store.readRules().restaurants.map(x => x.id);
  console.log(JSON.stringify(Object.fromEntries(ids.map(id => [id, summarize(store.forRestaurant(id).readObservations())])), null, 2));
}
