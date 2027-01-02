// The board's logic: plain data in, plain data out, no DOM. The page loads this file with a dynamic
// import('/board.mjs'), so it is a browser module: no import statements and no Node globals. What the chat says as well comes
// from here too (src/messages.mjs, src/commands.mjs, src/digest.mjs).
// Slot dates and times are wall-clock strings in the bot's zone; they are never read through the browser's zone.

const DAY_MS = 86_400_000;
const POLL_MISSES_MS = 15_000; // three missed 5 s polls
export const MAX_TICKETS = 4;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const nameOf = x => x?.name ?? x?.id ?? 'this restaurant';
const andList = new Intl.ListFormat('en-GB', { type: 'conjunction' }); // "A, B and C"
// The same test as autoRulesLeft in src/rules.mjs, which this file cannot import.
const isActiveAuto = (r, today) => r?.type === 'auto' && r.dateTo >= today;
const activeAutoRules = (x, today) => (x?.rules ?? []).filter(r => isActiveAuto(r, today));

// The word for what the bot is doing at a restaurant, given its status. Resy holds nothing (holdIsReal: false in src/rules.mjs), so
// nothing there says that a table is held, and a booking whose result the bot could not read may be none, so nothing calls it
// booked. now: for a status read a while ago, whose table may have lapsed since; without it, a table that waits still does.
const PHASE = { starting: 'Starting', idle: 'Resting', watching: 'Watching', watching_fast: 'Fast watching', holding: 'Holding a table',
  paused: 'Paused', backoff: 'Backing off', logged_out: 'Login needed', booked: 'Booked', disabled: 'Off',
  removed: 'Removed from the list' };
export const CHECK_BOOKING = 'Check booking';
export const RESY_WAITS = 'Waiting';
export const waitsForAnswer = (s, now = 0) => Boolean(s.awaiting) && Date.parse(s.awaiting.deadline) > now;
export function phaseWord(s, now) {
  if (s.phase === 'holding' && s.platform === 'resy') return waitsForAnswer(s, now) ? RESY_WAITS : 'Working on it';
  if (s.phase === 'booked' && s.booked?.uncertain) return CHECK_BOOKING;
  return PHASE[s.phase] ?? s.phase;
}
// What stands before the table being held or booked, in the panel and in the chat.
export const tableLabel = s => (s.platform === 'resy' ? 'Booking window' : 'Held table');
export const bookingLabel = s => (s.booked.uncertain ? CHECK_BOOKING : 'Booked');

export function modeOf(restaurant, today) {
  if (restaurant?.linkOnly) return 'links';
  return activeAutoRules(restaurant, today).length > 0 ? 'book' : 'hold';
}

export function modeChange(restaurant, target, today) {
  if (target === 'links') return { patch: { linkOnly: true } };
  const active = activeAutoRules(restaurant, today).length;
  if (target === 'hold') {
    if (active === 0) return { patch: { linkOnly: false } };
    const name = nameOf(restaurant);
    return {
      patch: { linkOnly: false, rules: restaurant.rules.filter(r => !isActiveAuto(r, today)) },
      confirm: active === 1
        ? `This deletes the 1 auto-book rule of ${name}. Delete it?`
        : `This deletes the ${active} auto-book rules of ${name}. Delete them?`,
    };
  }
  // 'book': the mode changes once a rule is saved.
  if (active === 0) return { openRuleForm: true };
  // Auto rules kept from before can book for real again, so with test mode off the switch asks first.
  if (restaurant.testMode !== false) return { patch: { linkOnly: false } };
  return { patch: { linkOnly: false }, confirm: `${booksByItself(restaurant, today)} Switch to Book under my rule?` };
}

export function testModeChange(restaurant, on, today) {
  if (on) return { patch: { testMode: true } };
  const confirm = modeOf(restaurant, today) === 'book' ? `${booksByItself(restaurant, today)} Turn test mode off?`
    : `With test mode off, the bot presses the final reservation button for real. Turn it off for ${nameOf(restaurant)}?`;
  return { patch: { testMode: false }, confirm };
}

// How both questions begin where a yes makes the bot book by itself, under the auto rules that are still active.
function booksByItself(restaurant, today) {
  const active = activeAutoRules(restaurant, today).length;
  const rules = active === 1 ? 'your auto-book rule' : `any of your ${active} auto-book rules`;
  return `With test mode off, the bot books and pays without asking when a table at ${nameOf(restaurant)} matches ${rules}.`;
}

// The party sizes in what a person typed: "2", "2, 4", "2 or 4", and "4-6" for 4, 5 and 6. The limits are the bot's (src/rules.mjs).
export function readSizes(text) {
  const parts = String(text).toLowerCase().replace(/\b(?:people|persons?)\b/g, ' ').replace(/(\d)\s*(?:-|–|\bto\b)\s*(?=\d)/g, '$1-')
    .replace(/\b(?:and|or)\b|[,;/&]/g, ' ').split(/\s+/).filter(Boolean);
  const sizes = new Set();
  for (const part of parts) {
    const [, from, to = from] = /^([1-8])(?:-([1-8]))?$/.exec(part) ?? [];
    if (!from || to < from) { sizes.clear(); break; }
    for (let n = Number(from); n <= Number(to); n++) sizes.add(n);
  }
  if (!sizes.size) return { problem: 'Enter how many people come, from 1 to 8. For more than one size, put a comma between them, such as 2, 4.' };
  return sizes.size > 3 ? { problem: 'The bot can look for up to 3 party sizes at once. Leave some of them out.' } : { sizes: [...sizes] };
}

// A rule's days and times in words: "on Sun, Dec 27", "from Mon, Dec 28 to Wed, Mar 31 between 12:00 PM and 5:30 PM".
const dayWords = date => fmtDay(date).replace(' ', ', ');
const whenWords = r => (r.dateFrom === r.dateTo ? `on ${dayWords(r.dateFrom)}` : `from ${dayWords(r.dateFrom)} to ${dayWords(r.dateTo)}`)
  + (r.timeFrom ? ` between ${clock12(r.timeFrom)} and ${clock12(r.timeTo)}` : '');

// A rule about to be added to a restaurant, which is given as it will be saved: the question that comes first when the bot then
// books and pays by itself, and what the page says once the rule is saved, which is what the rule does. So a rule of the wrong
// kind, or for the wrong day, shows. already: the restaurant has this very rule, so there is nothing to save, and the page says that.
export function ruleChange(restaurant, rule, today) {
  const waits = isActiveAuto(rule, today) ? ruleWaits(restaurant) : null;
  if ((restaurant.rules ?? []).some(r => r.id !== rule.id && sameRule(r, rule))) {
    return { already: true, done: `This restaurant already has that rule, so it wasn't added again.${waits ? ` ${waits}` : ''}` };
  }
  if (rule.dateTo < today) return { done: 'The rule is saved, but its days are over.' };
  const tables = `tables at ${nameOf(restaurant)} ${whenWords(rule)}`;
  if (rule.type !== 'auto') return { done: `The rule is saved. The bot leaves out ${tables}.` };
  if (waits) return { done: `The rule is saved. ${waits}` };
  return {
    confirm: `Once this rule is added, the bot books and pays for ${tables} without asking. Add it?`,
    done: `The rule is saved. The bot books and pays for ${tables} without asking${restaurant.enabled === false ? ' once it is on' : ''}.`,
  };
}

// Two rules are the same when all that a person enters is, the note included.
const entered = (rule, k) => (rule[k] === '' ? null : rule[k] ?? null);
const sameRule = (a, b) => ['type', 'dateFrom', 'dateTo', 'timeFrom', 'timeTo', 'maxChargeUsd', 'note'].every(k => entered(a, k) === entered(b, k));

// What still keeps the auto-book rules of a restaurant from booking by themselves, as a sentence; null when nothing does. where: the
// place of the switch, for a reader who does not have the page open.
export function ruleWaits(restaurant, where = '') {
  if (restaurant.linkOnly) return `It starts to work when you switch ${nameOf(restaurant)} to Book under my rule${where}.`;
  if (restaurant.testMode !== false) return 'Test mode is on, so the bot stops just before the final button.';
  return null;
}

// Which rules book again without a question once the bot has no booking at a restaurant any more: whether its own do, and the
// sentence that names the others. On DoorDash the rules of all the others ask first while one restaurant is booked (othersBooked in
// src/main.mjs), so another booking there keeps every one of them asking. others: the rest of the list, each with booked, whether
// the bot has a booking there.
function booksAgain(restaurant, today, others) {
  const group = restaurant.platform === 'doordash' ? others.filter(o => o.platform === 'doordash') : [];
  const books = x => !group.some(o => o.booked) && modeOf(x, today) === 'book' && x.testMode === false;
  const theirs = group.filter(o => o.enabled && books(o)).map(nameOf);
  return { own: books(restaurant), theirs: theirs.length > 0 && `The auto-book rules at ${andList.format(theirs)} then book by themselves again.` };
}

// The question before the bot forgets a booking. platform: its name, where the reservation itself is cancelled.
export function forgetQuestion(restaurant, platform, today, others = []) {
  const name = nameOf(restaurant);
  const on = restaurant.enabled !== false;
  const { own, theirs } = booksAgain(restaurant, today, others);
  return [
    `The bot forgets this booking and watches ${name} for tables again${on ? '' : ' once it is on'}.`,
    `The reservation itself stays as it is, so cancel that at ${platform} if you don't want it.`,
    own && `An auto-book rule still covers days to come, so the bot may ${on ? 'then book another table by itself' : `book another table by itself once ${name} is on`}.`,
    theirs,
    'Forget it?',
  ].filter(Boolean).join(' ');
}

// The question before a restaurant leaves the list, and the bot's booking there with it. restaurant: with booked, like the others.
export const removeQuestion = (restaurant, today, others) => [
  `Remove ${nameOf(restaurant)} from the list?`,
  'Its wanted times and rules go with it, and so does any booking the bot has recorded.',
  restaurant.booked && booksAgain(restaurant, today, others).theirs,
  'A reservation you have at the restaurant stays.',
].filter(Boolean).join(' ');

const namesFrom = (statuses, given) => ({ ...given, ...Object.fromEntries((statuses ?? []).map(s => [s.id, s.name ?? s.id])) });
const atMs = at => { const t = Date.parse(at); return Number.isNaN(t) ? 0 : t; };

// Tickets: the holds first, the one that lapses first in front, so the cap of four never drops it; then the hand-offs and
// the rest, newest first; at most four, or max (the page takes them all and cuts after its own front rule).
// today is the date in the bot's time zone: a booked, found or sent table whose own date has passed is no ticket any more.
// A hold or a hand-off waits for an answer whatever its date. given: { <id>: name }, for restaurants without a status.
export function ticketsFrom(statuses, events, now, max = MAX_TICKETS, today = null, given = {}) {
  const names = namesFrom(statuses, given);
  const nm = id => names[id] ?? id;
  const holds = [];
  const handoffs = [];
  const rest = [];
  const fromSlot = (kind, id, s, extra, at) => ({
    t: { kind, restaurantId: id, name: nm(id), date: s.date, time: s.time, party: s.partySize, ...extra }, at,
  });

  for (const st of statuses ?? []) {
    const a = st.awaiting;
    if (a && atMs(a.deadline) > now) holds.push(fromSlot('held', st.id, a.slot, { holdId: a.holdId, choices: a.choices }, atMs(a.deadline)));
    for (const h of st.handoffs ?? []) handoffs.push(fromSlot('asked', st.id, h.slot, { holdId: h.holdId }, atMs(h.at)));
    // uncertain: the bot pressed the final button and could not read the result.
    if (st.booked?.slot) rest.push(fromSlot('booked', st.id, st.booked.slot, { uncertain: st.booked.uncertain === true }, atMs(st.booked.at)));
  }
  for (const e of events ?? []) {
    const at = atMs(e.at);
    if (now - at >= DAY_MS) continue;
    if (e.kind === 'slot_alert' && e.slot) rest.push(fromSlot('sent', e.restaurant, e.slot, { link: e.link }, at));
    else if (e.kind === 'day_open') {
      rest.push(fromSlot('sent', e.restaurant, { date: e.date, time: null, partySize: e.partySizes?.[0] }, {}, at));
    } else if (e.kind === 'slot_found' && e.slot) rest.push(fromSlot('found', e.restaurant, e.slot, {}, at));
  }
  const newest = (a, b) => b.at - a.at;
  const soonest = (a, b) => a.at - b.at;
  const urgent = [...holds.sort(soonest), ...handoffs.sort(newest)];
  const slotId = t => `${t.restaurantId}|${t.date}|${t.time}|${t.party}`;
  // A table already held, asked about or booked needs no found or sent ticket of its own.
  const taken = new Set([...urgent, ...rest.filter(x => x.t.kind === 'booked')].map(x => slotId(x.t)));
  const seen = new Set();
  const others = rest.sort(newest).filter(({ t }) => {
    if (today && t.date && t.date < today) return false;
    if ((t.kind === 'found' || t.kind === 'sent') && taken.has(slotId(t))) return false;
    const key = `${t.kind}|${slotId(t)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return [...urgent, ...others].slice(0, max).map(x => x.t);
}

// "Fri Dec 25": the weekday from the date's own parts, read in UTC so no browser zone can shift it.
export function fmtDay(date) {
  const [y, m, d] = String(date).split('-').map(Number);
  if (!y || !m || !d) return String(date);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${MONTHS[m - 1]} ${d}`;
}
// A booking can be known by its day alone (src/messages.mjs fmtWhen).
const fmtSlot = s => `${fmtDay(s.date)}${s.time ? ` at ${clock12(s.time)}` : ''}${s.partySize ? ` for ${s.partySize}` : ''}`;
// '19:30' as '7:30 PM', with its seconds where it has them. Whatever else it is given stays as it is.
export function clock12(time) {
  const [, h, rest] = /^(\d{1,2})(:\d{2}(?::\d{2})?)$/.exec(time) ?? [];
  return h ? `${h % 12 || 12}${rest} ${h < 12 ? 'AM' : 'PM'}` : String(time);
}
// From one time to another: '9:58–10:05 AM', and '11:58 PM–12:05 AM' where noon or midnight lies between them.
export function clockRange(from, to, between = '–') {
  const [a, b] = [clock12(from), clock12(to)];
  return `${from <= to && a.slice(-2) === b.slice(-2) ? a.slice(0, -3) : a}${between}${b}`;
}

// The days and times that a restaurant is wanted for (its wants), in a few words: 'Any day, any time', 'Fri and Sat, 6:00–10:00 PM'.
const WANT_DAYS = [...WEEKDAYS.slice(1), WEEKDAYS[0]]; // from Monday on, as the page lists them
function daysText(days) {
  const at = WANT_DAYS.flatMap((d, i) => (days.includes(d.toLowerCase()) ? [i] : []));
  if (at.length === 7) return 'Any day';
  const [first, last] = [at[0], at.at(-1)].map(i => WANT_DAYS[i]);
  return at.length > 2 && at.at(-1) - at[0] === at.length - 1 ? `${first} to ${last}` : andList.format(at.map(i => WANT_DAYS[i]));
}
export function wantsText(wants) {
  if (!wants?.length) return 'Any day, any time';
  const said = wants.slice(0, 2).map(w => `${daysText(w.days)}, ${w.timeFrom === null ? 'any time' : clockRange(w.timeFrom, w.timeTo)}`);
  return [...said, ...(wants.length > 2 ? [`${wants.length - 2} more`] : [])].join(' · ');
}

// The words before and after the restaurant's name.
const LINES = {
  slot_alert: e => ['A table opened at ', `, and a link was sent: ${fmtSlot(e.slot)}.`],
  day_open: e => ['', ` has tables open on ${fmtDay(e.date)}, and a link was sent.`],
  held: e => ['The bot is working on a table at ', `: ${fmtSlot(e.slot)}.`],
  handoff: e => ['The bot left a table at ', ` for you to book yourself: ${fmtSlot(e.slot)}.`],
  booked: e => ['A table is booked at ', `: ${fmtSlot(e.slot)}.`],
  booking_uncertain: () => ['The booking at ', ' is unclear, so please check your reservations.'],
  // Said of a login that ran out and of one that was never there. Links need none (linksOnly).
  logged_out: e => ["The bot isn't logged in for ", e.linksOnly ? ". Links keep coming, because they don't need a login."
    : ". It doesn't watch for tables there until you log in using the bot's Chrome."],
  challenge: () => ['', ' showed a puzzle check or a block page, so the bot has stopped and will try again later.'],
  blocked: () => ['', " refused the bot's requests, so the bot is resting before it tries again."],
  rate_limited: () => ['', ' asked the bot to slow down, so the bot is resting before it tries again.'],
};

// What an event tells: its kind, its restaurant and, where it has one, its table or day. Of events that tell the same, the page shows
// the newest.
const toldBy = e => {
  const s = e.slot ?? (e.kind === 'day_open' ? { date: e.date, partySize: e.partySizes?.[0] } : null);
  return `${e.kind}|${e.restaurant}|${s ? `${s.date}|${s.time}|${s.partySize}` : ''}`;
};

// The last events that tell something new, oldest first and at most max (/api/events). A login that is out, a search that fails and an
// alert that does not get through are written again at every check, and the repeats would leave no room for the links of the day.
export function newsOf(events, max) {
  const told = new Set();
  const news = [];
  for (let i = events.length - 1; i >= 0 && news.length < max; i--) {
    const what = toldBy(events[i]);
    if (told.has(what)) continue;
    told.add(what);
    news.push(events[i]);
  }
  return news.reverse();
}

// The strip of recent events: one line for what is told, placed by its newest event, the newest first. It holds the last day, as the
// tickets do: most lines speak of the present, and "is resting" would still be there a week later. A login that is back ends the line
// that asked for it. Kinds not in LINES (tick_error, list_error, session_check_failed...) are hidden.
// Each line comes as { before, name, after }, so the page can set the name apart. About 19 seconds pass before a line has gone by, so
// thirty are enough: with more of them, the newest would come round too seldom.
const MAX_LINES = 30;
export function tickerItems(events, now, names = {}) {
  const seen = new Set();
  return (events ?? [])
    .map((e, i) => ({ e, i, at: atMs(e.at) }))
    .filter(x => now - x.at < DAY_MS && (LINES[x.e.kind] || x.e.kind === 'logged_in'))
    .sort((a, b) => b.at - a.at || b.i - a.i)
    .filter(({ e }) => {
      const back = e.kind === 'logged_in';
      const what = toldBy(back ? { ...e, kind: 'logged_out' } : e);
      if (seen.has(what)) return false;
      seen.add(what);
      return !back;
    })
    .slice(0, MAX_LINES)
    .map(({ e }) => {
      const [before, after] = LINES[e.kind](e);
      return { before, name: names[e.restaurant] ?? e.restaurant, after };
    });
}
export const tickerLines = (events, now, names) => tickerItems(events, now, names).map(x => `${x.before}${x.name}${x.after}`);

// Seven days ending today, from /api/board's week. A missing date counts 0.
export function weekBars(week, today) {
  const counts = new Map((week ?? []).map(w => [w.date, w.count]));
  const [y, m, d] = today.split('-').map(Number);
  return Array.from({ length: 7 }, (_, i) => {
    const date = new Date(Date.UTC(y, m - 1, d - (6 - i))).toISOString().slice(0, 10);
    return { date, count: counts.get(date) ?? 0 };
  });
}

export function offlineLine(lastOkMs, now) {
  return now - lastOkMs >= POLL_MISSES_MS ? "The bot isn't answering. This page reconnects by itself." : null;
}

export function footerLine(channels) {
  const base = 'table-sniper runs on your own computer.';
  const list = channels ?? [];
  if (list.length === 0) return `${base} No alert app is set up yet, so alerts only print in the bot's window. To add one, start the setup again, as the setup guide explains.`;
  const joined = list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  return `${base} Alerts go to ${joined}.`;
}

// When a restaurant puts out new tables, as the panel asks it: a time of day, and how many days ahead the tables are. For the
// bot that is a fast window from two minutes before the time to five minutes after it. On DoorDash it is also the one date to
// check then; on Resy each check reads every date up to daysAhead.
const DAY_MINUTES = 1440;
const minutesOf = hm => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
function clockAt(minutes) {
  const m = (minutes + DAY_MINUTES) % DAY_MINUTES;
  return [Math.floor(m / 60), m % 60].map(n => String(n).padStart(2, '0')).join(':');
}
const minutesAfter = (w, time) => (minutesOf(w.end) - minutesOf(time) + DAY_MINUTES) % DAY_MINUTES;
// The time that a fast window is there for, or null when it does not look like a release. The seven minutes that a save writes
// do, at any time. A longer window, as Or'esh has in the built-in list, does only around a full five minutes: 08:55-09:05,
// typed by hand, stands for no release at 08:57.
function releaseTime(w) {
  const time = clockAt(minutesOf(w.start) + 2);
  const after = minutesAfter(w, time);
  return after === 5 || (after > 5 && after <= 10 && minutesOf(time) % 5 === 0) ? time : null;
}
// The time a window is shown by, in the list, the countdown and the setup: when its tables come out, or its start when it stands
// for no release. People know a restaurant's release as 10 AM, and 9:58 looked like a mistake.
export const dropTime = w => releaseTime(w) ?? w.start;
// How many days ahead the furthest date is that the fast windows are for; null on DoorDash when they have none, since the bot
// then checks nothing in them.
function releaseDays(x) {
  if (x.platform === 'resy') return x.daysAhead;
  const dates = x.schedule.fastOffsetsDays;
  return dates.length ? Math.max(...dates) : null;
}
// What the panel's two fields show: { time, days }, both empty while the bot does not know, or null when they cannot say it,
// because there are several windows, one that is no release, or a date past the days that the bot looks ahead.
export function releaseOf(x) {
  const windows = x.schedule.fastWindows;
  const days = releaseDays(x);
  if (!windows.length || days === null) return { time: '', days: '' };
  const time = windows.length === 1 && days <= x.daysAhead ? releaseTime(windows[0]) : null;
  return time && { time, days };
}
// The restaurant with that release. What the fields showed already changes nothing, and a time that stays keeps its window.
export function withRelease(x, time, days) {
  const now = releaseOf(x);
  if (now?.time === time && now.days === days) return x;
  const { schedule } = x;
  const at = minutesOf(time);
  return { ...x, daysAhead: days, schedule: { ...schedule,
    fastWindows: now?.time === time ? schedule.fastWindows : [{ start: clockAt(at - 2), end: clockAt(at + 5) }],
    fastOffsetsDays: x.platform === 'resy' ? schedule.fastOffsetsDays : [days] } };
}
// Why what stands in the two fields cannot be saved, as a sentence, or null. The bot has the last word (src/rules.mjs), and
// this limit is its own (LIMITS.daysMax in src/schedule.mjs), which this file cannot import.
const DAYS_MAX = 45;
export function releaseProblem(time, days) {
  if (!time) return 'Enter the whole time, such as 10:00 AM.'; // also with AM or PM left open, which a browser gives as no time
  if (!/^\d+$/.test(days)) return 'Enter the days ahead as a whole number, such as 30.';
  return Number(days) > DAYS_MAX ? `The bot can look at most ${DAYS_MAX} days ahead.` : null;
}
// What the page says when the settings were saved without what stood in the two fields. instead: the labels of the fields further
// down that were changed as well, and counted.
export const savedWithout = instead => `Saved, except for what you entered under "When new tables come out", because you also changed ${andList.format(instead)} further down. Enter it there again and press its Save button.`;
// How things stand with it, in one or two sentences. platform: its label. now: { date, hm } on the bot's clock. Until its
// minutes are over, the next release is today's. The time stands there with AM or PM, so that one typed for the other shows.
export function releaseLine(x, platform, now) {
  const windows = x.schedule.fastWindows;
  const release = releaseOf(x);
  // Some restaurants announce no time, so the fields may stay empty for good.
  if (release?.time === '') {
    return `The bot doesn't know when ${nameOf(x)} puts out new tables. If its website or its page on ${platform} lists a time, enter it above. If not, leave both fields empty. `
      + (x.enabled ? 'The bot keeps checking for tables either way.' : 'Either way, the bot checks for tables once the restaurant is switched on.');
  }
  if (!release) {
    const times = windows.map(releaseTime);
    const when = times.every(Boolean) ? `at ${andList.format(times.map(t => clock12(t)))}` : andList.format(windows.map(w => `between ${clock12(w.start)} and ${clock12(w.end)}`));
    const days = releaseDays(x);
    const ahead = n => `${n} ${n === 1 ? 'day' : 'days'} ahead`;
    const says = `${nameOf(x)} puts out new tables ${when}, ${days === 0 ? 'for the same day' : ahead(days)}`;
    if (days <= x.daysAhead) return `${says}. You can change that under Watching schedule.`;
    return `${says}, but the bot looks only ${x.daysAhead === 0 ? 'at today' : ahead(x.daysAhead)} and doesn't see them. You can change that with Days ahead, further down under Settings.`;
  }
  const [w] = windows;
  const over = minutesOf(now.hm) >= minutesOf(release.time) + minutesAfter(w, release.time);
  const [y, m, d] = now.date.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + release.days + (over ? 1 : 0))).toISOString().slice(0, 10);
  const day = fmtDay(date).replace(' ', ', '); // "Thu, Jan 21", as on the tickets
  // The bot's own test for a date that is left out: wantsDay in src/rules.mjs.
  const leftOut = x.rules.some(r => r.type === 'exclude' && (r.timeFrom ?? null) === null && r.dateFrom <= date && date <= r.dateTo);
  return `${x.enabled ? 'The' : 'Once you switch it on in the list, the'} bot checks often around ${clock12(release.time)} (${clockRange(w.start, w.end, ' to ')}), when tables for ${day} come out.${leftOut ? ' An Exclude rule leaves that date out.' : ''}`;
}
