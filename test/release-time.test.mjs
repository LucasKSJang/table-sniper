import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as board from '../src/dashboard/board.mjs';
import { newRestaurant } from '../src/adding.mjs';
import { CATALOG, fromCatalog } from '../src/catalog.mjs';
import { validateRules, wantsDay } from '../src/rules.mjs';
import { LIMITS, planTick } from '../src/schedule.mjs';
import { addDays, zonedToDate } from '../src/time.mjs';

// The panel's question "When new tables come out", as plain functions (src/dashboard/board.mjs). How the page asks it is in
// dashboard-page.test.mjs.

// Two restaurants as a pasted link adds them, and the built-in ones by their ids.
const RESY = newRestaurant({ platform: 'resy', name: 'Lilia', resy: { venueId: 418, slug: 'lilia', location: 'new-york-ny' } }, new Set());
const DOORDASH = newRestaurant({ platform: 'doordash', name: 'Quillfish NYC', doordash: { slug: 'quillfishny', storeId: '22222222-2222-4222-8222-222222222222' } }, new Set());
const BUILT_IN = Object.fromEntries(CATALOG.map(e => [e.id, fromCatalog(e)]));
const watched = (x, fastWindows, extra = {}) => ({ ...x, schedule: { ...x.schedule, fastWindows, ...extra } });
// A restaurant with three times a day, which is more than one time and one number can say.
const THREE_TIMES = watched(BUILT_IN.eightysix, [['08:58', '09:05'], ['16:58', '17:05'], ['23:58', '00:05']].map(([start, end]) => ({ start, end })), { fastOffsetsDays: [0, 14] });
const refusals = (...restaurants) => validateRules({ version: 2, pauses: [], restaurants }).errors ?? [];
const everyMinute = Array.from({ length: 1440 }, (_, m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);

test('a time and a number of days become the fast window and the days ahead, on DoorDash the dates to check too, and nothing else changes', () => {
  const before = structuredClone([RESY, DOORDASH]);
  assert.deepEqual(board.withRelease(RESY, '10:00', 30),
    { ...RESY, daysAhead: 30, schedule: { ...RESY.schedule, fastWindows: [{ start: '09:58', end: '10:05' }] } });
  assert.deepEqual(board.withRelease(DOORDASH, '10:00', 30),
    { ...DOORDASH, daysAhead: 30, schedule: { ...DOORDASH.schedule, fastWindows: [{ start: '09:58', end: '10:05' }], fastOffsetsDays: [30] } });
  // Whatever was there before, here three windows and two dates. Resy reads no such dates.
  const busy = { ...THREE_TIMES, linkOnly: false, wants: [{ days: ['fri'], timeFrom: '18:00', timeTo: '21:00' }], about: 'Grill · Chelsea' };
  assert.deepEqual(board.withRelease(busy, '17:30', 0),
    { ...busy, daysAhead: 0, schedule: { ...busy.schedule, fastWindows: [{ start: '17:28', end: '17:35' }], fastOffsetsDays: [0] } });
  assert.deepEqual(board.withRelease(watched(RESY, [], { fastOffsetsDays: [3] }), '10:00', 30).schedule.fastOffsetsDays, [3]);
  assert.deepEqual([RESY, DOORDASH], before); // what it was given stays as it was
});

test('a release around midnight has its window across it, as the built-in list writes it', () => {
  const windowOf = time => board.withRelease(RESY, time, 30).schedule.fastWindows;
  assert.deepEqual(windowOf('00:00'), BUILT_IN.strakers.schedule.fastWindows);
  assert.deepEqual(windowOf('00:00'), [{ start: '23:58', end: '00:05' }]);
  assert.deepEqual(windowOf('00:01'), [{ start: '23:59', end: '00:06' }]);
  assert.deepEqual(windowOf('00:02'), [{ start: '00:00', end: '00:07' }]);
  assert.deepEqual(windowOf('23:59'), [{ start: '23:57', end: '00:04' }]);
});

const NOT_SET = { time: '', days: '' };
const oneWindow = (start, end, x = RESY) => board.releaseOf(watched(x, [{ start, end }]));

test('one window around a time is a release at that time, and the built-in list reads so', () => {
  assert.deepEqual(Object.fromEntries(CATALOG.map(e => [e.id, board.releaseOf(BUILT_IN[e.id])])), {
    eightysix: NOT_SET, // it doesn't announce a time, as The Corner Store doesn't
    oresh: { time: '10:00', days: 7 },
    cornerstore: NOT_SET,
    strakers: { time: '00:00', days: 14 },
    torrisi: { time: '10:00', days: 30 },
    '4charles': { time: '09:00', days: 20 },
    carbone: { time: '10:00', days: 30 },
    tatiana: { time: '12:00', days: 27 },
    humm: { time: '12:00', days: 21 },
    monkeybar: { time: '09:00', days: 20 },
    bungalow: { time: '11:00', days: 20 },
    ramenbyra: { time: '09:00', days: 31 }, // on the 1st and the 15th, the furthest for the 15th of the next month
    ambassadors: NOT_SET, // the whole next month at once, on no day it announces
    fourhorsemen: { time: '07:00', days: 29 },
    lilia: { time: '10:00', days: 27 },
  });
  assert.deepEqual([RESY, DOORDASH, THREE_TIMES].map(board.releaseOf), [NOT_SET, NOT_SET, null]);
});

test('a window that ends five to ten minutes after the time reads as a release, a longer one than Save writes only at a full five minutes', () => {
  assert.equal(oneWindow('09:58', '10:04'), null);
  for (const end of ['10:05', '10:06', '10:09', '10:10']) assert.deepEqual(oneWindow('09:58', end), { time: '10:00', days: 14 }, end);
  assert.equal(oneWindow('09:58', '10:11'), null);
  assert.deepEqual(oneWindow('23:58', '00:10'), { time: '00:00', days: 14 });
  // Typed by hand with other margins, a window says nothing of 08:57, 11:52 or 12:33.
  for (const [start, end] of [['08:55', '09:05'], ['11:50', '12:02'], ['12:31', '12:43'], ['09:30', '09:45'], ['10:00', '10:05']]) assert.equal(oneWindow(start, end), null, start);
  // The seven minutes that Save writes are read back at any time, so an odd one can be put right again.
  assert.deepEqual(oneWindow('12:31', '12:38'), { time: '12:33', days: 14 });
});

test('whatever is saved reads back the same, the bot accepts it, and saved once more it changes nothing', () => {
  for (const x of [RESY, DOORDASH, THREE_TIMES]) {
    for (const [i, time] of everyMinute.entries()) {
      const days = i % 46;
      const saved = board.withRelease(x, time, days);
      assert.deepEqual(board.releaseOf(saved), { time, days }, `${x.name} at ${time}`);
      assert.deepEqual(board.withRelease(saved, time, days), saved, `${x.name} at ${time}`);
      assert.deepEqual(refusals({ ...saved, enabled: true }), [], `${x.name} at ${time}`);
    }
  }
});

test('saving what the fields show changes nothing, in the built-in list and where the dates were set by hand', () => {
  const byHand = watched({ ...DOORDASH, daysAhead: 21 }, [{ start: '09:58', end: '10:05' }], { fastOffsetsDays: [0, 14] });
  assert.deepEqual(board.releaseOf(byHand), { time: '10:00', days: 14 });
  let asked = 0;
  for (const x of [...Object.values(BUILT_IN), THREE_TIMES, byHand]) {
    const release = board.releaseOf(x);
    if (!release?.time) continue;
    asked += 1;
    assert.deepEqual(board.withRelease(x, release.time, release.days), x, x.name);
  }
  assert.equal(asked, 13);
  // Another number of days leaves the window as it is, which is longer than usual at Or'esh.
  assert.deepEqual(board.withRelease(BUILT_IN.oresh, '10:00', 14).schedule, { ...BUILT_IN.oresh.schedule, fastOffsetsDays: [14] });
  assert.deepEqual(board.withRelease(BUILT_IN.oresh, '11:00', 7).schedule.fastWindows, [{ start: '10:58', end: '11:05' }]);
});

// On DoorDash the bot checks in a fast window only the dates it is given, and none past the days ahead.
test('on DoorDash a window without a date to check is not set, and saving fills in both', () => {
  const half = watched(DOORDASH, [{ start: '09:58', end: '10:05' }]);
  assert.deepEqual(half.schedule.fastOffsetsDays, []);
  assert.deepEqual(board.releaseOf(half), NOT_SET);
  assert.deepEqual(board.withRelease(half, '10:00', 14).schedule.fastOffsetsDays, [14]);
  assert.deepEqual(board.releaseOf(watched(THREE_TIMES, THREE_TIMES.schedule.fastWindows, { fastOffsetsDays: [] })), NOT_SET);
  // Told to look less far ahead than the tables come out, it has two numbers of days, and the two fields can show only one.
  assert.equal(board.releaseOf({ ...BUILT_IN.oresh, daysAhead: 3 }), null);
  // Resy reads every date at once, whatever its list of dates says.
  assert.deepEqual(oneWindow('09:58', '10:05'), { time: '10:00', days: 14 });
  assert.deepEqual(board.releaseOf(watched(RESY, [{ start: '09:58', end: '10:05' }], { fastOffsetsDays: [3] })), { time: '10:00', days: 14 });
});

test('a time that is not whole, or a number that the bot cannot use, is said in a sentence', () => {
  const problems = days => ['', '10:00'].map(time => board.releaseProblem(time, days));
  const time = 'Enter the whole time, such as 10:00 AM.';
  const number = 'Enter the days ahead as a whole number, such as 30.';
  for (const days of ['', ' ', '-5', '2.5', '1e1']) assert.deepEqual(problems(days), [time, number], JSON.stringify(days)); // an empty field is no 0
  for (const days of ['0', '1', '30', String(LIMITS.daysMax)]) assert.deepEqual(problems(days), [time, null], days);
  for (const days of [String(LIMITS.daysMax + 1), '300']) assert.deepEqual(problems(days), [time, `The bot can look at most ${LIMITS.daysMax} days ahead.`], days);
  assert.equal(LIMITS.daysMax, 45);
});

const MORNING = { date: '2026-12-22', hm: '09:00' }; // a Tuesday
const lineOf = (x, now = MORNING) => board.releaseLine(x, { resy: 'Resy', doordash: 'DoorDash' }[x.platform], now);
const on = x => ({ ...x, enabled: true });

test('the line says that the bot does not know, or from when to when it checks and for which date', () => {
  // Some restaurants announce no time at all, so the person learns that the fields may stay empty.
  assert.equal(lineOf(RESY), "The bot doesn't know when Lilia puts out new tables. If its website or its page on Resy lists a time, enter it above. If not, leave both fields empty. Either way, the bot checks for tables once the restaurant is switched on.");
  assert.equal(lineOf(on(DOORDASH)), "The bot doesn't know when Quillfish NYC puts out new tables. If its website or its page on DoorDash lists a time, enter it above. If not, leave both fields empty. The bot keeps checking for tables either way.");
  const saved = board.withRelease(RESY, '10:00', 30);
  assert.equal(lineOf(on(saved)), 'The bot checks often around 10:00 AM (9:58 to 10:05 AM), when tables for Thu, Jan 21 come out.');
  // A restaurant that is off is not checked at all, and a new one starts so.
  assert.equal(lineOf(saved), 'Once you switch it on in the list, the bot checks often around 10:00 AM (9:58 to 10:05 AM), when tables for Thu, Jan 21 come out.');
  assert.equal(lineOf(on(BUILT_IN.oresh)), 'The bot checks often around 10:00 AM (9:58 to 10:10 AM), when tables for Tue, Dec 29 come out.');
});

test('the line has the time as a person types it, so that PM for AM shows', () => {
  const says = time => / often (around .+?), when /.exec(lineOf(board.withRelease(RESY, time, 30)))?.[1];
  assert.deepEqual(['22:00', '00:00', '12:00', '12:30', '09:05'].map(says), ['around 10:00 PM (9:58 to 10:05 PM)', 'around 12:00 AM (11:58 PM to 12:05 AM)', 'around 12:00 PM (11:58 AM to 12:05 PM)',
    'around 12:30 PM (12:28 to 12:35 PM)', 'around 9:05 AM (9:03 to 9:10 AM)']);
});

test("until its minutes are over, the next release is today's", () => {
  const dates = (time, ...clock) => clock.map(hm => / for (.+) come out\.$/.exec(lineOf(board.withRelease(RESY, time, 30), { date: '2026-12-22', hm }))?.[1]);
  assert.deepEqual(dates('10:00', '00:00', '09:57', '10:00', '10:04', '10:05', '23:59'), ['Thu, Jan 21', 'Thu, Jan 21', 'Thu, Jan 21', 'Thu, Jan 21', 'Fri, Jan 22', 'Fri, Jan 22']);
  assert.deepEqual(dates('00:00', '00:00', '00:04', '00:05', '23:58', '23:59'), ['Thu, Jan 21', 'Thu, Jan 21', 'Fri, Jan 22', 'Fri, Jan 22', 'Fri, Jan 22']);
  assert.deepEqual(dates('23:58', '00:02', '23:57', '23:59'), ['Thu, Jan 21', 'Thu, Jan 21', 'Thu, Jan 21']);
});

test('the date in the line is the one that the bot looks for from the release until its minutes are over', () => {
  for (const x of [RESY, DOORDASH]) {
    for (const time of ['00:00', '07:00', '10:00', '12:33', '23:30', '23:58']) {
      const saved = board.withRelease(x, time, 30);
      const from = everyMinute.indexOf(time);
      for (let m = from; m < from + 5; m++) {
        const now = { date: addDays('2026-12-22', Math.floor(m / 1440)), hm: everyMinute[m % 1440] };
        const plan = planTick(zonedToDate(`${now.date}T${now.hm}`), saved.schedule, saved.daysAhead, () => 0, { allDates: x.platform === 'resy' });
        assert.equal(plan.mode, 'fast', `${time} at ${now.hm}`);
        assert.ok(lineOf(on(saved), now).endsWith(`tables for ${board.fmtDay(plan.dates.at(-1)).replace(' ', ', ')} come out.`), `${time} at ${now.hm}`);
      }
    }
  }
});

test('what the two fields cannot show is said with its own times and number', () => {
  const change = 'You can change that under Watching schedule.';
  assert.equal(lineOf(THREE_TIMES), `The Eighty Six puts out new tables at 9:00 AM, 5:00 PM and 12:00 AM, 14 days ahead. ${change}`);
  const by = (days, ...windows) => lineOf({ ...watched(RESY, windows.map(([start, end]) => ({ start, end }))), daysAhead: days });
  assert.equal(by(30, ['08:55', '09:05']), `Lilia puts out new tables between 8:55 AM and 9:05 AM, 30 days ahead. ${change}`);
  assert.equal(by(1, ['09:58', '10:05'], ['16:58', '17:05']), `Lilia puts out new tables at 10:00 AM and 5:00 PM, 1 day ahead. ${change}`);
  assert.equal(by(0, ['09:58', '10:05'], ['11:50', '12:02']), `Lilia puts out new tables between 9:58 AM and 10:05 AM and between 11:50 AM and 12:02 PM, for the same day. ${change}`);
});

test('a bot that looks less far ahead than the tables come out is said to miss them, with the place where that is changed', () => {
  const says = (x, days) => lineOf(on({ ...x, daysAhead: days }));
  const place = 'You can change that with Days ahead, further down under Settings.'; // the page has another Settings, at the top
  assert.equal(says(BUILT_IN.oresh, 3), `Or'esh puts out new tables at 10:00 AM, 7 days ahead, but the bot looks only 3 days ahead and doesn't see them. ${place}`);
  assert.equal(says(BUILT_IN.oresh, 1), `Or'esh puts out new tables at 10:00 AM, 7 days ahead, but the bot looks only 1 day ahead and doesn't see them. ${place}`);
  assert.equal(says(BUILT_IN.oresh, 0), `Or'esh puts out new tables at 10:00 AM, 7 days ahead, but the bot looks only at today and doesn't see them. ${place}`);
  assert.equal(says(THREE_TIMES, 7), `The Eighty Six puts out new tables at 9:00 AM, 5:00 PM and 12:00 AM, 14 days ahead, but the bot looks only 7 days ahead and doesn't see them. ${place}`);
});

// The bot leaves a date out that an Exclude rule covers for the whole day (src/rules.mjs wantsDay).
test('the line says when an Exclude rule leaves out the very date whose tables come out next', () => {
  const saved = board.withRelease(RESY, '10:00', 30); // on the 22nd for January 21
  const says = rule => lineOf({ ...saved, rules: [{ id: 'r1', type: 'exclude', dateFrom: '2027-01-21', dateTo: '2027-01-21', timeFrom: null, timeTo: null, ...rule }] });
  const line = lineOf(saved);
  const out = `${line} An Exclude rule leaves that date out.`;
  assert.equal(says({}), out);
  assert.equal(says({ dateFrom: '2026-12-30', dateTo: '2027-03-31' }), out);
  for (const other of [{ timeFrom: '17:00', timeTo: '19:00' }, { dateFrom: '2027-01-22', dateTo: '2027-01-31' }, { dateFrom: '2026-12-22', dateTo: '2027-01-20' }, { type: 'auto', maxChargeUsd: null }]) assert.equal(says(other), line, JSON.stringify(other));
  // It is the same test as the bot's own, for each day that comes out next.
  const rules = [{ id: 'r1', type: 'exclude', dateFrom: '2027-01-20', dateTo: '2027-01-23', timeFrom: null, timeTo: null }];
  for (let i = 0; i < 6; i++) {
    const now = { date: addDays('2026-12-19', i), hm: '09:00' };
    assert.equal(lineOf({ ...saved, rules }, now).endsWith('An Exclude rule leaves that date out.'), !wantsDay(addDays(now.date, 30), { wants: [], rules }), now.date);
  }
});
