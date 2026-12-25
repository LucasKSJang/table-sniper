import { zonedParts, zonedToDate, addDays, zoneCity, getTimeZone } from './time.mjs';
import { newId, pauseActiveAt } from './rules.mjs';
import { fmtWhen } from './messages.mjs';

// A pause stops every restaurant. kind: '1h' | '7am' | 'inf'; source: 'telegram', 'dashboard' and so on.
// Returns null for any other kind.
export function pauseFor(kind, now, source, zone = getTimeZone()) {
  const p = zonedParts(now, zone);
  let to = null;
  if (kind === '1h') {
    const q = zonedParts(new Date(now.getTime() + 3_600_000), zone);
    to = `${q.dateStr}T${q.timeStr}`;
  } else if (kind === '7am') {
    to = `${p.minutes < 420 ? p.dateStr : addDays(p.dateStr, 1)}T07:00`;
  } else if (kind !== 'inf') {
    return null;
  }
  return { id: newId('p'), from: `${p.dateStr}T${p.timeStr}`, to, source };
}

// Drops every pause that is active at `now`. resumed: how many it dropped.
export function resumeAll(rules, now, zone = getTimeZone()) {
  const t = now.getTime();
  const keep = rules.pauses.filter(p => !pauseActiveAt(p, t, zone));
  return { rules: { ...rules, pauses: keep }, resumed: rules.pauses.length - keep.length };
}

// Whether the bot is paused at `now`, and until when: null, or { until }, an ISO time, or null for a pause that only a resume
// ends. Pauses can overlap, and one can begin where another ends: until is when the last of them lets go.
export function pauseState(rules, now, zone = getTimeZone()) {
  let until = now.getTime();
  const next = () => rules.pauses.find(p => pauseActiveAt(p, until, zone));
  let pause = next();
  if (!pause) return null;
  for (; pause; pause = next()) {
    if (pause.to === null) return { until: null };
    until = zonedToDate(pause.to, zone).getTime();
  }
  return { until: new Date(until).toISOString() };
}

// The chat's words for the same actions, shared by the chat and the dashboard.
export const pauseText = (pause, zone = getTimeZone()) =>
  (pause.to ? `⏸ Paused until ${fmtWhen(...pause.to.split('T'))} (${zoneCity(zone)} time).` : '⏸ Paused until you resume.');
export const resumeText = resumed => (resumed ? '▶ Watching again.' : 'Nothing is paused right now.');
