// Wall-clock helpers for one IANA time zone. Every schedule and rule time in table-sniper is read in
// the run's zone: New York unless setTimeZone() names another at start. Never the computer's own zone.
export const DEFAULT_TIME_ZONE = 'America/New_York';
const DAY_MS = 86_400_000;
const ZONE_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;

let zone = DEFAULT_TIME_ZONE;

const formatters = new Map();
function formatterFor(timeZone) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

// An IANA name, kept as written. Offsets such as +09:00 are refused: no daylight saving, no city.
export function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !ZONE_SHAPE.test(timeZone)) return false;
  try { formatterFor(timeZone); return true; } catch { return false; }
}

// What the person reads whose zone is refused, wherever they gave it: on the dashboard, in the setup or in rules.json.
export const NOT_A_TIME_ZONE = "That isn't a time zone name, like America/New_York or Europe/London.";

// Whether two names stand for one zone: US/Eastern is America/New_York by its old name. A zone that only has the same time
// today, such as America/Toronto, is another one.
export const sameZone = (a, b) => formatterFor(a).resolvedOptions().timeZone === formatterFor(b).resolvedOptions().timeZone;

export function setTimeZone(timeZone) {
  if (!isValidTimeZone(timeZone)) throw new Error(`unknown time zone: ${timeZone}`);
  zone = timeZone;
}

export function getTimeZone() {
  return zone;
}

const UTC_NAMES = /^(Etc\/)?(UTC|UCT|GMT|GMT0|GMT[+-]0|Greenwich|Universal|Zulu)$/;
const ETC_OFFSET = /^Etc\/GMT([+-])(\d{1,2})$/;

export function zoneCity(timeZone = getTimeZone()) {
  if (UTC_NAMES.test(timeZone)) return 'UTC';
  const off = ETC_OFFSET.exec(timeZone);
  if (off) return `UTC${off[1] === '-' ? '+' : '-'}${Number(off[2])}`; // POSIX sign is reversed
  return timeZone.slice(timeZone.lastIndexOf('/') + 1).replaceAll('_', ' ');
}

export function zonedParts(date, timeZone = getTimeZone()) {
  const p = Object.fromEntries(formatterFor(timeZone).formatToParts(date).filter(x => x.type !== 'literal').map(x => [x.type, x.value]));
  return {
    dateStr: `${p.year.padStart(4, '0')}-${p.month}-${p.day}`,
    timeStr: `${p.hour}:${p.minute}`,
    minutes: Number(p.hour) * 60 + Number(p.minute),
    seconds: Number(p.second),
  };
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isTime(s) {
  return typeof s === 'string' && TIME_RE.test(s);
}

export function toMinutes(hhmm) {
  const m = TIME_RE.exec(hhmm ?? '');
  if (!m) throw new Error(`bad time: ${hhmm}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function isDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// The evening a table belongs to. A restaurant's evening runs past midnight, so a table before six in the morning belongs to the day
// before its date, and a platform may list it there. What is no date stays what it is: it can come from a page or from a file.
const EVENING_ENDS = '06:00';
export const eveningOf = ({ date, time }) => (isDate(date) && isTime(time) && time < EVENING_ENDS ? addDays(date, -1) : date);

export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

// The zone's offset at an instant: its wall clock read as if it were UTC, minus the instant (whole seconds).
const offsetMs = (ms, timeZone) => {
  const p = zonedParts(new Date(ms), timeZone);
  const [y, mo, d] = p.dateStr.split('-').map(Number);
  const wall = new Date(0);
  wall.setUTCFullYear(y, mo - 1, d); // not Date.UTC: it maps years 0-99 to 1900-1999
  wall.setUTCHours(0, p.minutes, p.seconds, 0);
  return wall.getTime() - Math.floor(ms / 1000) * 1000;
};

export function zonedToDate(local, timeZone = getTimeZone()) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(local ?? '');
  if (!m || !isDate(m[1]) || !isTime(m[2])) throw new Error(`bad datetime: ${local}`);
  const [, date, time] = m;
  const asUtc = Date.parse(`${date}T${time}:00Z`);
  // No zone switches twice within two days, so the offsets a day before and a day after are the only candidates.
  const before = asUtc - offsetMs(asUtc - DAY_MS, timeZone);
  const after = asUtc - offsetMs(asUtc + DAY_MS, timeZone);
  const fits = [before, after].filter(t => {
    const p = zonedParts(new Date(t), timeZone);
    return p.dateStr === date && p.timeStr === time;
  });
  return new Date(fits.length ? Math.min(...fits) : before); // repeated time: the first; skipped time: the offset before the gap
}
