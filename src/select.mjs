import { toMinutes } from './time.mjs';

export function rankSlots(slots, preferredTime) {
  const pref = toMinutes(preferredTime);
  return [...slots].sort((a, b) =>
    a.date.localeCompare(b.date)
    || Math.abs(toMinutes(a.time) - pref) - Math.abs(toMinutes(b.time) - pref)
    || a.time.localeCompare(b.time));
}
