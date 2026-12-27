import { isDeepStrictEqual } from 'node:util';
import { zonedParts, toMinutes, addDays, isTime, zonedToDate, getTimeZone } from './time.mjs';
import { dropTime } from './dashboard/board.mjs';

// The schedule that the tests start from, a DoorDash restaurant's. fastIntervalSec is only the wait between two checks: how
// often DoorDash is asked is up to the pacer that all its restaurants share, 5 calls a minute for all of them together
// (src/platforms/doordash.mjs). The catalog's restaurants wait longer between two checks.
export const DEFAULT_SCHEDULE = {
  fastWindows: [
    { start: '08:58', end: '09:05' },
    { start: '16:58', end: '17:05' },
    { start: '23:58', end: '00:05' },
  ],
  // Today and +14, where new tables are the likeliest. +7 is still covered by the slow sweep.
  fastOffsetsDays: [0, 14],
  fastIntervalSec: { min: 3, max: 4.5 },
  slow: { from: '07:00', to: '01:00', everyMin: 10 },
};

// Limits of a restaurant's schedule, which the dashboard cannot go past. fastCallsPerMinMax caps what its own fast
// interval may come to, on either platform (PLATFORMS in src/rules.mjs has a lower one for Resy). DoorDash is asked far
// less often than that: its pacer lets 5 calls a minute through, for all restaurants together
// (src/platforms/doordash.mjs).
export const LIMITS = {
  fastMinSec: 1.5, fastWindowMaxMin: 15, fastTotalMaxMin: 60, fastOffsetsMax: 5, slowMinMin: 3, idleMaxMs: 15 * 60_000,
  fastCallsPerMinMax: 40, daysMax: 45,
};

const DAY_SEC = 86_400;

function spanMinutes(start, end) {
  const s = toMinutes(start), e = toMinutes(end);
  return e > s ? e - s : e + 1440 - s;
}

export function inRange(minutes, start, end) {
  const s = toMinutes(start), e = toMinutes(end);
  return s <= e ? minutes >= s && minutes < e : minutes >= s || minutes < e;
}

export const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// For each minute of the day (0-1439): whether one of the windows covers it, across midnight.
export function fastMinutes(windows) {
  const on = new Array(1440).fill(false);
  for (const w of windows) {
    const from = toMinutes(w.start);
    const len = spanMinutes(w.start, w.end);
    for (let i = 0; i < len; i++) on[(from + i) % 1440] = true;
  }
  return on;
}

// The union of all fast windows as runs of consecutive minutes, across midnight, so that adjacent
// or overlapping windows count as one run.
function fastRuns(windows) {
  const on = fastMinutes(windows);
  const total = on.filter(Boolean).length;
  if (total === 1440) return { total, runs: [{ start: 0, len: 1440 }] };
  const firstOff = on.indexOf(false);
  const runs = [];
  for (let i = 0; i < 1440;) {
    const m = (firstOff + i) % 1440;
    if (!on[m]) { i++; continue; }
    let len = 0;
    while (on[(m + len) % 1440]) len++;
    runs.push({ start: m, len });
    i += len;
  }
  return { total, runs };
}

// callsPerTick: availability calls one fast check makes. DoorDash makes one per checked date (the
// default); Resy reads every date from one calendar call (1). capPerMin is the platform's limit.
// slowMinMin: the platform's floor for the slow interval (PLATFORMS in src/rules.mjs).
export function validateSchedule(s, { callsPerTick = null, capPerMin = LIMITS.fastCallsPerMinMax, slowMinMin = LIMITS.slowMinMin } = {}) {
  if (!s || typeof s !== 'object') return ['schedule must be an object'];
  const errors = [];
  if (!Array.isArray(s.fastWindows)) errors.push('fastWindows must be a list');
  else {
    s.fastWindows.forEach((w, i) => {
      if (!isTime(w?.start) || !isTime(w?.end)) errors.push(`fastWindows[${i}]: start/end must be HH:MM`);
    });
    if (s.fastWindows.every(w => isTime(w?.start) && isTime(w?.end))) {
      const { total, runs } = fastRuns(s.fastWindows);
      for (const r of runs) {
        if (r.len > LIMITS.fastWindowMaxMin) {
          errors.push(`fast watching runs ${r.len} minutes in a row from ${hhmm(r.start)} (limit ${LIMITS.fastWindowMaxMin})`);
        }
      }
      if (total > LIMITS.fastTotalMaxMin) errors.push(`fast watching totals ${total} minutes a day (limit ${LIMITS.fastTotalMaxMin})`);
    }
  }
  if (!Array.isArray(s.fastOffsetsDays) || s.fastOffsetsDays.length > LIMITS.fastOffsetsMax
    || !s.fastOffsetsDays.every(n => Number.isInteger(n) && n >= 0 && n <= LIMITS.daysMax)) {
    errors.push(`fastOffsetsDays must be at most ${LIMITS.fastOffsetsMax} whole numbers 0-${LIMITS.daysMax}`);
  }
  if (!intervalOk(s.fastIntervalSec)) errors.push(`fastIntervalSec: min >= ${LIMITS.fastMinSec} and max >= min`);
  const perMin = fastCallsPerMin(s, callsPerTick);
  if (perMin !== null && perMin > capPerMin) {
    errors.push(`fast watching would make ${perMin} calls a minute (limit ${capPerMin}): check fewer dates or wait longer between checks`);
  }
  if (!s.slow || !isTime(s.slow.from) || !isTime(s.slow.to)) errors.push('slow.from/to must be HH:MM');
  if (!s.slow || typeof s.slow.everyMin !== 'number' || s.slow.everyMin < slowMinMin) {
    errors.push(`slow.everyMin must be >= ${slowMinMin}`);
  }
  return errors;
}

function intervalOk(fi) {
  return Boolean(fi) && typeof fi.min === 'number' && typeof fi.max === 'number' && fi.min >= LIMITS.fastMinSec && fi.max >= fi.min;
}

// Availability calls a minute at the fastest allowed pace; null while the interval is invalid or
// a check makes no calls.
export function fastCallsPerMin(s, callsPerTick = null) {
  if (!intervalOk(s?.fastIntervalSec)) return null;
  const calls = callsPerTick ?? (Array.isArray(s.fastOffsetsDays) ? new Set(s.fastOffsetsDays).size : 0);
  return calls > 0 ? Math.round((calls * 60) / s.fastIntervalSec.min) : null;
}

export const sameWindow = (a, b) => a.start === b.start && a.end === b.end;

export function fastWindowAt(minutes, schedule) {
  return schedule.fastWindows.find(w => inRange(minutes, w.start, w.end)) ?? null;
}

function secondsUntil(startHHMM, secOfDay) {
  return (((toMinutes(startHHMM) * 60 - secOfDay) % DAY_SEC) + DAY_SEC) % DAY_SEC || DAY_SEC;
}

// In how many ms a fast window is open that came with a change of a restaurant's settings, from before to after: 0 while it is.
// Infinity when they look at the same times and as many days ahead, or have no window at all.
export function untilNewFastMs(now, before, after) {
  if (isDeepStrictEqual([before.schedule, before.daysAhead], [after.schedule, after.daysAhead])) return Infinity;
  const { minutes, seconds } = zonedParts(now);
  if (fastWindowAt(minutes, after.schedule)) return 0;
  return Math.min(...after.schedule.fastWindows.map(w => secondsUntil(w.start, minutes * 60 + seconds))) * 1000;
}

export function planTick(now, schedule, daysAhead, rand = Math.random, { allDates = false, slowMinMin = LIMITS.slowMinMin } = {}) {
  const { dateStr, minutes, seconds } = zonedParts(now);
  const secOfDay = minutes * 60 + seconds;
  const window = fastWindowAt(minutes, schedule);
  if (window) {
    const offsets = allDates
      ? Array.from({ length: daysAhead + 1 }, (_, i) => i)
      : [...new Set(schedule.fastOffsetsDays)].filter(d => d <= daysAhead).sort((a, b) => a - b);
    const { min, max } = schedule.fastIntervalSec;
    // endsInMs: the shared DoorDash pacer holds other restaurants' slow checks until then (2026-10-30).
    return { mode: 'fast', window, dates: offsets.map(d => addDays(dateStr, d)), delayMs: Math.round((min + rand() * (max - min)) * 1000),
      endsInMs: secondsUntil(window.end, secOfDay) * 1000 };
  }
  const untilFastMs = schedule.fastWindows.length
    ? Math.min(...schedule.fastWindows.map(w => secondsUntil(w.start, secOfDay))) * 1000
    : Infinity;
  if (inRange(minutes, schedule.slow.from, schedule.slow.to)) {
    const dates = Array.from({ length: daysAhead + 1 }, (_, i) => addDays(dateStr, i));
    // Jitter never goes below the platform's floor; waking early for a fast window is fine.
    const jittered = Math.max(slowMinMin * 60_000, Math.round(schedule.slow.everyMin * 60_000 * (0.8 + rand() * 0.4)));
    // fastInMs: a slow check gives up what it has not asked for by then, so that the checks of that window can begin.
    return { mode: 'slow', window: null, dates, delayMs: Math.min(jittered, untilFastMs), fastInMs: untilFastMs };
  }
  const untilSlowMs = secondsUntil(schedule.slow.from, secOfDay) * 1000;
  return { mode: 'idle', window: null, dates: [], delayMs: Math.min(untilFastMs, untilSlowMs, LIMITS.idleMaxMs) };
}

export function missedFastWindow(from, to, schedule) {
  const start = Math.max(from.getTime(), to.getTime() - 86_400_000);
  for (let t = start; t < to.getTime(); t += 60_000) {
    const w = fastWindowAt(zonedParts(new Date(t)).minutes, schedule);
    if (w) return w;
  }
  return null;
}

// The next release among the restaurants switched on: only one that is still ahead, so a countdown to it never runs below zero.
// counts: whether a restaurant is to be counted.
// at: when the tables come out, or the start of a window that stands for no release (dropTime). from: when its fast window
// starts, which for a release at midnight is the evening before, so yesterday's windows count too.
// → { id, name, at, from (ISO, UTC) } | null
export function nextDrop(rules, now, zone = getTimeZone(), counts = () => true) {
  const today = zonedParts(now, zone).dateStr;
  let best = null;
  for (const x of rules.restaurants) {
    if (x.enabled !== true || !counts(x)) continue;
    for (const w of x.schedule?.fastWindows ?? []) {
      const lead = ((toMinutes(dropTime(w)) - toMinutes(w.start) + 1440) % 1440) * 60_000;
      for (const days of [-1, 0, 1]) {
        const from = zonedToDate(`${addDays(today, days)}T${w.start}`, zone).getTime();
        const at = from + lead;
        if (at >= now.getTime() && (!best || at < best.at)) best = { id: x.id, name: x.name, at, from };
      }
    }
  }
  return best && { ...best, at: new Date(best.at).toISOString(), from: new Date(best.from).toISOString() };
}
