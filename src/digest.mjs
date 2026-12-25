import { zonedParts, toMinutes } from './time.mjs';
import { fmtDate, HOST } from './messages.mjs';
import { PLATFORMS } from './rules.mjs';
import { fastWindowAt, inRange, sameWindow } from './schedule.mjs';
import { CHECK_BOOKING } from './dashboard/board.mjs';

// Once a day the bot says what it watched. A bot that is stuck says nothing, and that silence reads as "no
// tables". A summary that does not come is the alarm.
export const DIGEST_AT = '22:00';
const DAY_MS = 86_400_000;
const MIN_MS = 60_000;
// How long a check covers the minutes after it. Slow checks come every 10 minutes unless a restaurant has another interval, by chance up to
// a fifth later (planTick in src/schedule.mjs), and each takes a moment itself. So a longer interval covers more. A quarter of an hour is
// the least, since another restaurant's fast window can hold a check for up to 12 minutes, however short the interval.
const coverMs = ({ slow }) => Math.max(15, 1.2 * slow.everyMin + 3) * MIN_MS;
const GAP_SHOWN_MIN = 30; // shorter gaps (a restart, a held tick) are not worth a line

// Once per date in the bot's zone, from 22:00 until midnight. A bot that is not running then sends none that day.
export function digestDue(now, lastSentDate) {
  const p = zonedParts(now);
  return p.minutes >= toMinutes(DIGEST_AT) && p.dateStr !== lastSentDate;
}

export function lastDigestDate(events) {
  const e = [...events].reverse().find(x => x.kind === 'digest' && x.sent);
  return e ? zonedParts(new Date(e.at)).dateStr : null;
}

const clock = ms => { const [h, m] = zonedParts(new Date(ms)).timeStr.split(':'); return `${Number(h)}:${m}`; };
const duration = min => (min >= 60 ? `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}` : `${min} min`);
const count = x => x.toLocaleString('en-US');
const plural = (n, one, many) => `${count(n)} ${n === 1 ? one : many}`;

// Walks the 24 hours minute by minute: watched minutes no check covered (the computer asleep or off, or the bot paused, resting or
// waiting for a login), and every fast window that ran its course in that time, with the fast checks begun in it. before: when the
// last check before these hours began, which covers their first minutes.
function coverage(obs, schedule, from, to, before = null) {
  const cover = coverMs(schedule);
  const times = obs.map(o => Date.parse(o.at)).sort((a, b) => a - b);
  if (before !== null) times.unshift(before);
  const fastTimes = obs.filter(o => o.mode === 'fast').map(o => Date.parse(o.at));
  const windows = [];
  let i = -1, gapMin = 0, run = null, longest = null, open = null;
  const closeRun = () => { if (run && (!longest || run.len > longest.len)) longest = run; run = null; };
  const closeWindow = end => {
    if (open) windows.push({ w: open.w, end, n: fastTimes.filter(t => t >= open.start && t < end).length });
    open = null;
  };
  for (let t = from; t < to; t += MIN_MS) {
    while (i + 1 < times.length && times[i + 1] < t + MIN_MS) i++;
    const { minutes } = zonedParts(new Date(t));
    const w = fastWindowAt(minutes, schedule);
    if (open && open.w !== w) closeWindow(t);
    if (w && !open) open = { w, start: t };
    const watched = Boolean(w) || inRange(minutes, schedule.slow.from, schedule.slow.to);
    if (watched && !(i >= 0 && t - times[i] < cover)) {
      gapMin++;
      run ??= { start: t, len: 0 };
      run.len++;
    } else {
      closeRun();
    }
  }
  closeRun();
  return { gapMin, longest, windows }; // a window still open at `to` has not run its course: left out
}

const hourOf = w => Number(w.end.slice(0, 2));
const hourName = h => (h === 0 ? 'midnight' : h === 12 ? 'noon' : h < 12 ? `${h} am` : `${h - 12} pm`);

// A restaurant is watched from its last switch-on, unlock, reset or addition in the 24 hours: the hours before
// are no gap the computer made. A bot restart is none of these, so its downtime still shows.
const RESUMED = new Set(['switched_on', 'booked_over', 'booked_reset', 'restaurant_added']);
function resumedAt(events, id, from, to) {
  let last = null;
  for (const e of events ?? []) {
    if (e?.restaurant !== id || !RESUMED.has(e.kind)) continue;
    const t = Date.parse(e.at);
    if (t >= from && t < to && (last === null || t > last)) last = t;
  }
  return last;
}

// The fast windows of a restaurant that ran their course between from and to, each with its fast checks, as the rules were at the time:
// a change of them names those that it brings and takes away (store.mjs writeRules). One that was entered when it was over could not be
// watched, and does not count. One that was taken away only afterwards does.
function windowsRun(x, obs, events, from, to) {
  const changes = (events ?? []).filter(e => e?.kind === 'rules_changed' && Date.parse(e.at) > from)
    .map(e => ({ at: Date.parse(e.at), entered: e.entered?.[x.id] ?? [], removed: e.removed?.[x.id] ?? [] }));
  const there = (fastWindows, until) => coverage(obs, { ...x.schedule, fastWindows }, from, to).windows
    .filter(({ w, end }) => end <= until && !changes.some(c => c.at >= end && c.at < until && c.entered.some(v => sameWindow(v, w))));
  return [...there(x.schedule.fastWindows, Infinity), ...changes.filter(c => c.removed.length).flatMap(c => there(c.removed, c.at))]
    .sort((a, b) => a.end - b.end);
}

function restaurantLine(x, st, obs, events, from, to, before) {
  if (st?.booked) {
    const when = `(${fmtDate(st.booked.slot.date)} ${st.booked.slot.time})`;
    return `• ${x.name}: ${st.booked.uncertain ? `${CHECK_BOOKING} ${when}, resting meanwhile` : `booked, so resting ${when}`}`;
  }
  const mine = obs.filter(o => o.restaurant === x.id);
  const tables = new Set(mine.flatMap(o => o.slots ?? []).map(s => `${s.date} ${s.time} ${s.partySize}`));
  const withCount = mine.filter(o => typeof o.counted === 'number');
  const doordash = withCount.reduce((s, o) => s + o.counted, 0);
  let seen = tables.size ? `${plural(tables.size, 'table', 'tables')} found` : '0 tables';
  if (!tables.size && withCount.length) seen += doordash ? ` (DoorDash counted ${count(doordash)})` : ' (DoorDash counted 0 too)';
  const first = [plural(mine.length, 'check', 'checks'), seen];
  const bad = mine.filter(o => o.status !== 'ok');
  const refused = bad.filter(o => o.status === 'rate_limited' || o.status === 'blocked').length;
  const { label } = PLATFORMS[x.platform];
  if (bad.length) first.push(`${plural(bad.length, 'error', 'errors')}${refused ? ` (${plural(refused, 'refusal', 'refusals')} by ${label})` : ''}`);
  const { gapMin, longest } = coverage(mine, x.schedule, from, to, before);
  const windows = windowsRun(x, mine, events, from, to);
  const second = [];
  if (windows.length) second.push(`Fast watching: ${windows.map(({ w, n }) => `${n ? plural(n, 'check', 'checks') : 'missed'} at ${hourName(hourOf(w))}`).join(' · ')}`);
  if (gapMin >= GAP_SHOWN_MIN) {
    second.push(`Unwatched: ${duration(gapMin)} (longest ${clock(longest.start)}–${clock(longest.start + longest.len * MIN_MS)})`);
  }
  return `• ${x.name}: ${first.join(', ')}${second.length ? `\n  ${second.join(' / ')}` : ''}`;
}

// rules: the v2 rules file; observations and events: the logs (the last 24 hours are used); states: per restaurant;
// host: the computer the bot runs on (messages.mjs hostFor).
export function buildDigest({ now, rules, observations, events, states, host = HOST }) {
  const to = now.getTime() - (now.getTime() % MIN_MS);
  const from = to - DAY_MS;
  const recent = observations.filter(o => { const t = Date.parse(o.at); return t >= from && t < to; });
  const before = new Map(); // each restaurant's last check before these hours
  for (const o of observations) {
    const t = Date.parse(o.at);
    if (t < from && !(before.get(o.restaurant) > t)) before.set(o.restaurant, t);
  }
  const lines = ['📊 Daily summary (last 24 hours)'];
  // 2026-12-05: the restaurants switched on; the others are counted in one line.
  const on = rules.restaurants.filter(x => x.enabled !== false);
  for (const x of on) {
    const back = resumedAt(events, x.id, from, to);
    const start = back === null ? from : from + Math.ceil((back - from) / MIN_MS) * MIN_MS; // on the minute grid
    lines.push(restaurantLine(x, states?.[x.id], recent, events, start, to, before.get(x.id)));
  }
  if (!rules.restaurants.length) lines.push('No restaurants are on the list yet.');
  if (on.length < rules.restaurants.length) lines.push(`${plural(rules.restaurants.length - on.length, 'restaurant is', 'restaurants are')} switched off and left out.`);

  const today = zonedParts(now).dateStr;
  const groups = new Map();
  for (const x of rules.restaurants) {
    if (x.enabled === false || states?.[x.id]?.booked) continue;
    for (const r of x.rules ?? []) {
      if (r.type !== 'auto' || r.dateTo < today) continue;
      const key = `through ${fmtDate(r.dateTo)}, ${r.timeFrom === null ? 'all day' : `${r.timeFrom}–${r.timeTo}`}`;
      groups.set(key, [...(groups.get(key) ?? []), x.name]);
    }
  }
  for (const [key, names] of groups) lines.push(`Auto-book: ${[...new Set(names)].join(', ')} · ${key}`);

  const restarts = new Set(events.filter(e => e.kind === 'loop_stalled' && Date.parse(e.at) >= from).map(e => e.at.slice(0, 16))).size;
  if (restarts) lines.push(`The bot found itself stuck and restarted ${plural(restarts, 'time', 'times')}.`);
  if (lines.some(l => l.includes('Unwatched:'))) lines.push(`Unwatched time is when the ${host.computer} was off or asleep, or the bot was paused, resting or waiting for a login.`);
  lines.push('If this summary does not come around 10 pm each night, the bot has stopped.');
  return lines.join('\n');
}

// Sends the summary at most once an evening. main.mjs asks each minute, so one that no channel took is offered again until midnight. The
// last one is found in all the events, also after a restart: a search that fails is written at every check, and a few hundred lines
// can cover less than an hour.
export function createDailyDigest({ store, notifier, now = () => new Date() }) {
  let last = lastDigestDate(store.readEvents(Infinity));
  let sending = false;
  return async () => {
    const at = now();
    if (sending || !digestDue(at, last)) return;
    sending = true;
    try {
      const text = digestFrom(store, at);
      if (await notifier.send('digest', text)) {
        last = zonedParts(at).dateStr;
        store.appendEvent({ at: at.toISOString(), kind: 'digest', sent: true }); // the evening it was for, though midnight may be past
      }
    } catch (err) {
      console.error('daily summary failed:', err?.message ?? err);
    } finally {
      sending = false;
    }
  };
}

// The summary from the bot's own files. It reads every event: while a login is out, the last few hundred cover some hours only.
export const digestFrom = (store, now) => buildDigest({ now, rules: store.readRules(), observations: store.readObservations(),
  events: store.readEvents(Infinity), states: store.readStates().restaurants });
