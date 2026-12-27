import { isDate, isTime, zonedToDate, isValidTimeZone, NOT_A_TIME_ZONE, DEFAULT_TIME_ZONE } from './time.mjs';
import { LIMITS, validateSchedule, fastCallsPerMin, fastMinutes, hhmm, untilNewFastMs } from './schedule.mjs';
import { ABOUT_MAX } from './about.mjs';
import { clock12 } from './dashboard/board.mjs';

// A long list to switch restaurants on and off from, but no more than five watched at once: each Resy
// restaurant adds calls, and those on DoorDash share one pacer.
export const ROSTER_MAX = 20;
export const ON_MAX = 5;
export const TOO_MANY_ON = `Up to ${ON_MAX} restaurants can be on at once. Switch one off first.`;

// What each booking platform means for the rest of the bot.
// capPerMin: what the fast checks of its restaurants may come to in a minute, by their schedules.
// callsPerTick: availability calls one fast check makes (null: one per checked date).
// allDates: every check covers today..daysAhead (Resy reads them all from one calendar call).
// canHold: false for a platform the bot can only send links for.
// holdIsReal: false for Resy, whose booking window holds nothing: other diners can still book the
// table, so the approval says so. handoff: the approval offers [📱 I'll book it].
// slowMinMin: the shortest slow interval in minutes. A Resy check is one calendar call plus at most
// three anonymous finds; DoorDash checks every date one call at a time.
export const PLATFORMS = {
  // How often DoorDash is asked is up to the pacer that all its restaurants share, 5 calls a minute for all of
  // them together (src/platforms/doordash.mjs), whatever capPerMin and the intervals allow. So its slow sweep
  // may run every minute too.
  // datesPerTick: a slow check reads this many dates, so a table seen early is held at once, and today and tomorrow come round
  // again while the later dates go on (src/sweep.mjs).
  doordash: { label: 'DoorDash', capPerMin: 40, callsPerTick: null, allDates: false, canHold: true, holdIsReal: true, handoff: false, slowMinMin: 1, datesPerTick: 2 },
  resy: { label: 'Resy', capPerMin: 30, callsPerTick: 1, allDates: true, canHold: true, holdIsReal: false, handoff: true, slowMinMin: 1 },
};
export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
// Rules, state and log lines from when the bot knew only one restaurant (version 1) belong to this one.
export const LEGACY_ID = 'eightysix';

// The party sizes a restaurant watches: partySizes when set (2026-10-22), else its single partySize.
export const partySizesOf = x => (Array.isArray(x?.partySizes) ? x.partySizes : [x?.partySize]);

// Auto rules that can still book a table: their last date is today or later.
export const autoRulesLeft = (view, today) => (view?.rules ?? []).some(r => r?.type === 'auto' && r.dateTo >= today);

const ID_RE = /^[a-z0-9-]{1,20}$/;
const SLUG_RE = /^[a-z0-9-]+$/;
const isDateTime = s =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) && isDate(s.slice(0, 10)) && isTime(s.slice(11));

// The one zone for the whole bot: the file's timeZone, or New York when it names none.
export function timeZoneOf(rules) { return rules.timeZone ?? DEFAULT_TIME_ZONE; }

export function validateRules(r) {
  if (!r || typeof r !== 'object') return { ok: false, errors: ['rules must be an object'] };
  const e = [];
  if (r.version !== 2) e.push('version must be 2');
  for (const key of ['alertSameTableAgain', 'alertDashPassTables']) if (r[key] !== undefined && typeof r[key] !== 'boolean') e.push(`${key} must be true or false`);
  if (r.timeZone !== undefined && !isValidTimeZone(r.timeZone)) e.push(NOT_A_TIME_ZONE);
  const ids = new Set(); // rule and pause ids are unique across the whole file
  const checkId = (x, p, sink) => {
    if (typeof x?.id !== 'string' || !x.id) sink.push(`${p}: id required`);
    else if (ids.has(x.id)) sink.push(`${p}: duplicate id ${x.id}`);
    else ids.add(x.id);
  };

  if (!Array.isArray(r.pauses)) e.push('pauses must be a list');
  else r.pauses.forEach((x, i) => {
    const p = `pauses[${i}]`;
    checkId(x, p, e);
    if (!isDateTime(x?.from)) e.push(`${p}: from must be YYYY-MM-DDTHH:MM`);
    if (!(x?.to === null || isDateTime(x?.to))) e.push(`${p}: to must be YYYY-MM-DDTHH:MM or null`);
    else if (isDateTime(x?.from) && x.to !== null && x.to <= x.from) e.push(`${p}: to must be after from`);
    if (!['dashboard', 'telegram', 'discord'].includes(x?.source)) e.push(`${p}: source must be dashboard, telegram or discord`);
  });

  if (!Array.isArray(r.restaurants) || r.restaurants.length > ROSTER_MAX) {
    e.push(`restaurants must be a list of at most ${ROSTER_MAX}`);
  } else {
    if (r.restaurants.filter(x => x?.enabled === true).length > ON_MAX) e.push(TOO_MANY_ON);
    const rids = new Set();
    r.restaurants.forEach((x, i) => {
      const valid = ID_RE.test(x?.id ?? '');
      if (!valid) e.push(`restaurants[${i}]: id must be 1-20 lowercase letters, digits or -`);
      else if (rids.has(x.id)) e.push(`restaurants[${i}]: duplicate id ${x.id}`);
      else rids.add(x.id);
      const name = valid ? x.id : `restaurants[${i}]`;
      e.push(...restaurantErrors(x, checkId).map(m => `${name}: ${m}`));
    });
    e.push(...platformBudgetErrors(r.restaurants));
  }
  return e.length ? { ok: false, errors: e } : { ok: true, value: r };
}

function restaurantErrors(x, checkId) {
  if (!x || typeof x !== 'object') return ['must be an object'];
  const e = [];
  if (typeof x.name !== 'string' || !x.name.trim() || x.name.length > 40) e.push('name must be 1-40 characters');
  // The line under the name (src/about.mjs); an empty one shows nothing.
  if (x.about !== undefined && !(typeof x.about === 'string' && x.about.length <= ABOUT_MAX && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(x.about))) {
    e.push(`about must be one line of at most ${ABOUT_MAX} characters`);
  }
  if (typeof x.enabled !== 'boolean') e.push('enabled must be true or false');
  if (typeof x.testMode !== 'boolean') e.push('testMode must be true or false');
  if (x.linkOnly !== undefined && typeof x.linkOnly !== 'boolean') e.push('linkOnly must be true or false');
  if (x.robotCheck !== undefined && typeof x.robotCheck !== 'boolean') e.push('robotCheck must be true or false');
  const pf = PLATFORMS[x.platform];
  if (!pf) e.push('platform must be doordash or resy');
  else if (x.platform === 'doordash') {
    if (!SLUG_RE.test(x.doordash?.slug ?? '') || !/^[0-9a-f-]{36}$/.test(x.doordash?.storeId ?? '')) {
      e.push('doordash needs a lowercase slug and a 36-char storeId');
    }
  } else if (!Number.isInteger(x.resy?.venueId) || x.resy.venueId < 1 || !SLUG_RE.test(x.resy?.slug ?? '') || !SLUG_RE.test(x.resy?.location ?? '')) {
    e.push('resy needs a venueId, a lowercase slug and a lowercase location');
  }
  if (!Number.isInteger(x.partySize) || x.partySize < 1 || x.partySize > 8) e.push('partySize must be 1-8');
  if (x.partySizes !== undefined) {
    const ps = x.partySizes;
    const valid = Array.isArray(ps) && ps.length >= 1 && ps.length <= 3 && new Set(ps).size === ps.length
      && ps.every(n => Number.isInteger(n) && n >= 1 && n <= 8);
    if (!valid) e.push('partySizes must be 1-3 different whole numbers 1-8');
    else if (ps[0] !== x.partySize) e.push('partySizes must start with partySize');
  }
  if (!Number.isInteger(x.daysAhead) || x.daysAhead < 0 || x.daysAhead > LIMITS.daysMax) e.push(`daysAhead must be 0-${LIMITS.daysMax}`);
  if (!isTime(x.preferredTime)) e.push('preferredTime must be HH:MM');

  if (!Array.isArray(x.wants) || x.wants.length > 10) e.push('wants must be a list of at most 10');
  else x.wants.forEach((w, i) => {
    const p = `wants[${i}]`;
    if (!Array.isArray(w?.days) || !w.days.length || !w.days.every(d => DAYS.includes(d)) || new Set(w.days).size !== w.days.length) {
      e.push(`${p}: days must be distinct names from ${DAYS.join(',')}`);
    }
    const allDay = w?.timeFrom === null && w?.timeTo === null;
    if (!allDay && !(isTime(w?.timeFrom) && isTime(w?.timeTo) && w.timeFrom <= w.timeTo)) {
      e.push(`${p}: times must be HH:MM with timeFrom <= timeTo, or both null`);
    }
  });

  if (!Array.isArray(x.rules)) e.push('rules must be a list');
  else x.rules.forEach((y, i) => {
    const p = `rules[${i}]`;
    checkId(y, p, e);
    if (!['auto', 'exclude'].includes(y?.type)) e.push(`${p}: type must be auto or exclude`);
    if (!isDate(y?.dateFrom) || !isDate(y?.dateTo) || y.dateTo < y.dateFrom) e.push(`${p}: dates must be YYYY-MM-DD with dateFrom <= dateTo`);
    const allDay = y?.timeFrom === null && y?.timeTo === null;
    if (!allDay && !(isTime(y?.timeFrom) && isTime(y?.timeTo) && y.timeFrom <= y.timeTo)) {
      e.push(`${p}: times must be HH:MM with timeFrom <= timeTo, or both null`);
    }
    if (y?.type === 'auto' && !(y.maxChargeUsd === null || (typeof y.maxChargeUsd === 'number' && y.maxChargeUsd >= 0))) {
      e.push(`${p}: maxChargeUsd must be null or >= 0`);
    }
  });

  const opts = pf ? { callsPerTick: callsPerFastTick(x, pf), capPerMin: pf.capPerMin, slowMinMin: pf.slowMinMin } : {};
  e.push(...validateSchedule(x.schedule, opts).map(m => `schedule: ${m}`));
  return e;
}

// Availability calls one fast check makes: one per date (DoorDash) or one calendar (Resy), for every
// party size the restaurant watches.
function callsPerFastTick(x, pf) {
  const sizes = Array.isArray(x?.partySizes) && x.partySizes.length ? x.partySizes.length : 1;
  const perSize = pf.callsPerTick ?? (Array.isArray(x?.schedule?.fastOffsetsDays) ? new Set(x.schedule.fastOffsetsDays).size : 0);
  return perSize * sizes;
}

// Restaurants on one platform share its capPerMin, but only while their fast windows overlap: one at 9:00
// and one at 10:00 never add up (2026-12-05). The error names the first minute over the limit and the
// restaurants watching fast then. A restaurant that is over it by itself has an error of its own
// (validateSchedule).
const andList = new Intl.ListFormat('en-GB', { type: 'conjunction' });
function platformBudgetErrors(restaurants) {
  const e = [];
  for (const [platform, pf] of Object.entries(PLATFORMS)) {
    const on = restaurants.filter(x => x?.platform === platform && x.enabled === true);
    if (on.length < 2) continue;
    const perMin = new Array(1440).fill(0);
    const who = Array.from({ length: 1440 }, () => []);
    for (const x of on) {
      const rate = fastCallsPerMin(x.schedule, callsPerFastTick(x, pf));
      const windows = x.schedule?.fastWindows;
      if (!rate || !Array.isArray(windows) || !windows.every(w => isTime(w?.start) && isTime(w?.end))) continue;
      fastMinutes(windows).forEach((covered, m) => { if (covered) { perMin[m] += rate; who[m].push(String(x.name)); } });
    }
    const over = m => perMin[m] > pf.capPerMin && who[m].length > 1;
    const first = perMin.findIndex((_, m) => over(m) && !over((m + 1439) % 1440));
    const m = first >= 0 ? first : perMin.findIndex((_, i) => over(i));
    if (m >= 0) {
      e.push(`${andList.format(who[m])} put out new tables at about the same time. To watch them all from ${clock12(hhmm(m))} on, the bot would have to check ${pf.label} ${perMin[m]} times a minute, and the limit is ${pf.capPerMin}. Switch one of them off, or choose fewer party sizes.`);
    }
  }
  return e;
}

// v1 had one top-level target; v2 keeps the same values as the first restaurant.
export function migrateRules(v1) {
  const t = v1?.target ?? {};
  return {
    version: 2,
    pauses: v1?.pauses ?? [],
    restaurants: [{
      id: !t.slug || t.slug === 'theeightysix' ? LEGACY_ID : String(t.slug).slice(0, 20),
      name: t.name, enabled: true, testMode: v1?.testMode,
      platform: 'doordash', doordash: { slug: t.slug, storeId: t.storeId },
      partySize: v1?.partySize, daysAhead: v1?.daysAhead, preferredTime: v1?.preferredTime,
      wants: [], rules: v1?.rules ?? [], schedule: v1?.schedule,
    }],
  };
}

// One restaurant's settings in the v1 shape plus the shared pauses. The machine reads only this
// shape, so it runs unchanged per restaurant. linkOnly: the bot watches and sends links, and the user
// books there: the bot never holds or books. Two switches are for every restaurant, on unless the file says false.
// alertSameTableAgain (2026-12-20): on, a table that went away and came back, or is still open after a long gap, is
// linked again; off, each table is linked once until its date has passed. alertDashPassTables (2026-12-27): off, the
// tables that only DashPass members can book are not told.
export function restaurantView(v2, id) {
  const x = v2?.restaurants?.find(r => r.id === id);
  if (!x) return null;
  const pf = PLATFORMS[x.platform];
  return {
    id: x.id, name: x.name, ...(x.about === undefined ? {} : { about: x.about }),
    enabled: x.enabled, platform: x.platform, linkOnly: x.linkOnly === true,
    platformLabel: pf.label, canHold: pf.canHold && x.linkOnly !== true, holdIsReal: pf.holdIsReal, handoff: pf.handoff,
    watchAllDates: pf.allDates, slowMinMin: pf.slowMinMin, datesPerTick: pf.datesPerTick ?? null,
    target: { platform: x.platform, name: x.name, ...x[x.platform] },
    partySize: x.partySize, partySizes: partySizesOf(x), daysAhead: x.daysAhead, preferredTime: x.preferredTime, testMode: x.testMode,
    wants: x.wants, rules: x.rules, pauses: v2.pauses, schedule: x.schedule,
    alertSameTableAgain: v2.alertSameTableAgain !== false, alertDashPassTables: v2.alertDashPassTables !== false,
  };
}

// Writes an edited view back. The id and the platform never change through a view.
export function mergeView(v2, id, view) {
  const { platform: _platform, name, ...config } = view.target ?? {};
  return {
    ...v2,
    pauses: view.pauses,
    restaurants: v2.restaurants.map(x => (x.id !== id ? x : {
      ...x,
      name: name ?? x.name, enabled: view.enabled, testMode: view.testMode,
      [x.platform]: { ...x[x.platform], ...config },
      ...sizeFields(x, view),
      daysAhead: view.daysAhead, preferredTime: view.preferredTime,
      wants: view.wants, rules: view.rules, schedule: view.schedule,
    })),
  };
}

// A view's partySizes count only when they agree with its partySize: a caller that changed just the
// partySize (an older edit path) gets that one size, not the sizes the view was read with.
function sizeFields(x, view) {
  const sizes = Array.isArray(view.partySizes) && view.partySizes[0] === view.partySize ? view.partySizes : [view.partySize];
  return Array.isArray(x.partySizes) || sizes.length > 1 ? { partySize: sizes[0], partySizes: sizes } : { partySize: sizes[0] };
}

export function updateRestaurant(v2, id, fn) {
  return { ...v2, restaurants: v2.restaurants.map(x => (x.id === id ? fn(x) : x)) };
}

const dayOf = date => DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];

// A slot counts only inside one of the restaurant's wanted weekday/time windows. No windows means any time.
// Both ends are included.
export function wantsMatch(slot, wants) {
  if (!wants?.length) return true;
  const day = dayOf(slot.date);
  return wants.some(w => w.days.includes(day) && (w.timeFrom === null || (slot.time >= w.timeFrom && slot.time <= w.timeTo)));
}

// For a date whose times are not known yet: could a table on it be wanted at all? No, when no window is open on its weekday, or
// when an exclude rule without times covers it.
export function wantsDay(date, { wants, rules }) {
  if (rules.some(r => r.type === 'exclude' && (r.timeFrom ?? null) === null && matches({ date }, r))) return false;
  if (!wants?.length) return true;
  return wants.some(w => w.days.includes(dayOf(date)));
}

export function matches(slot, rule) {
  if (slot.date < rule.dateFrom || slot.date > rule.dateTo) return false;
  if (rule.timeFrom === null || rule.timeFrom === undefined) return true;
  return slot.time >= rule.timeFrom && slot.time <= rule.timeTo;
}

// What decides comes in this order: outside the wanted windows > exclude > auto > approve.
export function modeFor(slot, rules) {
  if (!wantsMatch(slot, rules.wants)) return { mode: 'skip', ruleId: 'wants', maxChargeUsd: null };
  const ex = rules.rules.find(r => r.type === 'exclude' && matches(slot, r));
  if (ex) return { mode: 'skip', ruleId: ex.id, maxChargeUsd: null };
  const au = rules.rules.find(r => r.type === 'auto' && matches(slot, r));
  if (au) return { mode: 'auto', ruleId: au.id, maxChargeUsd: au.maxChargeUsd };
  return { mode: 'approve', ruleId: null, maxChargeUsd: null };
}

// chargeNowUsd: null for a price that could not be read. It may be more than any cap, so then the bot asks.
export function autoAllowed(decision, chargeNowUsd) {
  return decision.mode === 'auto' && (decision.maxChargeUsd === null || (chargeNowUsd !== null && chargeNowUsd <= decision.maxChargeUsd));
}

// The one test for "is this pause on at time t (ms)": the bot, the chat and the dashboard all go through it.
export function pauseActiveAt(p, t, zone) {
  return zonedToDate(p.from, zone).getTime() <= t && (p.to === null || t < zonedToDate(p.to, zone).getTime());
}

export function activePause(rules, now) {
  const t = now.getTime();
  return rules.pauses.find(p => pauseActiveAt(p, t)) ?? null;
}

// In how many ms a fast window of a restaurant is open that was entered since known, its settings as they were then: 0 while it
// is. Infinity when there is none, and when the restaurant is off or paused by then.
export function newWindowInMs(known, rules, at) {
  if (rules.enabled === false) return Infinity;
  const ms = untilNewFastMs(new Date(at), known, rules);
  return activePause(rules, new Date(at + ms)) ? Infinity : ms;
}

export function newId(prefix) {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
