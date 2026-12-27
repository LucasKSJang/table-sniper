import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateRules, migrateRules, restaurantView, mergeView, updateRestaurant,
  activePause, modeFor, autoAllowed, matches, newId, wantsMatch, wantsDay, timeZoneOf } from '../src/rules.mjs';
import { PRESETS, baseRules } from './rules-fixtures.mjs';
import { fastWindowAt } from '../src/schedule.mjs';
import { setTimeZone, DEFAULT_TIME_ZONE } from '../src/time.mjs';
const inZone = (t, zone) => { setTimeZone(zone); t.after(() => setTimeZone(DEFAULT_TIME_ZONE)); };

const base = () => baseRules();
const slot = (date, time) => ({ date, time });
// The Eighty Six and Carbone, both switched on.
const withCarbone = () => {
  const r = base();
  r.restaurants.push({ ...structuredClone(PRESETS.carbone), enabled: true });
  return r;
};

test('the rules the tests start from are valid: one restaurant, a party of two, test mode on', () => {
  const r = base();
  assert.equal(validateRules(r).ok, true);
  assert.equal(r.version, 2);
  const x = r.restaurants[0];
  assert.deepEqual([x.id, x.doordash.slug, x.partySize, x.testMode, x.enabled], ['eightysix', 'theeightysix', 2, true, true]);
});

test('a restaurant on Resy is valid next to one on DoorDash', () => {
  assert.deepEqual(validateRules(withCarbone()).errors ?? [], []);
});

test('validateRules lists every problem at once, prefixed with the restaurant', () => {
  const r = base();
  const x = r.restaurants[0];
  x.partySize = 9;
  x.preferredTime = '7pm';
  x.rules = [{ id: 'a', type: 'auto', dateFrom: '2026-10-24', dateTo: '2026-10-23', timeFrom: null, timeTo: null, maxChargeUsd: -1, note: '' }];
  r.pauses = [{ id: 'a', from: '2026-10-20T10:00', to: '2026-10-20T09:00', source: 'web' }];
  const v = validateRules(r);
  assert.equal(v.ok, false);
  // pause to<=from, pause source, partySize, preferredTime, rule id taken by the pause, rule dates, rule maxChargeUsd
  assert.equal(v.errors.length, 7, v.errors.join('\n'));
  assert.ok(v.errors.some(e => e.startsWith('eightysix: partySize')));
});

test('restaurant ids are unique and simple, and the platform must be known', () => {
  const r = withCarbone();
  r.restaurants[1].id = 'eightysix';
  assert.ok(validateRules(r).errors.some(e => /duplicate id eightysix/.test(e)));
  r.restaurants[1].id = 'Carbone!';
  assert.ok(validateRules(r).errors.some(e => /lowercase letters/.test(e)));
  const s = base();
  s.restaurants[0].platform = 'tock';
  assert.ok(validateRules(s).errors.some(e => /platform must be doordash or resy/.test(e)));
});

test('wanted windows need distinct day names and ordered times', () => {
  const r = withCarbone();
  r.restaurants[1].wants = [
    { days: ['mon', 'mon'], timeFrom: '18:00', timeTo: '19:30' },
    { days: ['funday'], timeFrom: '21:00', timeTo: '20:00' },
  ];
  const errors = validateRules(r).errors;
  assert.equal(errors.filter(e => e.startsWith('carbone: wants')).length, 3, errors.join('\n'));
});

// Restaurants on one platform share its calls-a-minute limit.
test('two DoorDash restaurants together must stay under 40 calls a minute', () => {
  const r = base();
  r.restaurants.push({ ...structuredClone(r.restaurants[0]), id: 'other', name: 'Other' });
  const v = validateRules(r);
  assert.deepEqual(v.errors, [
    'The Eighty Six and Other put out new tables at about the same time. To watch them all from 8:58 AM on, the bot would have to check DoorDash 80 times a minute, and the limit is 40. Switch one of them off, or choose fewer party sizes.',
  ]);
  r.restaurants[1].enabled = false;
  assert.equal(validateRules(r).ok, true);
});

// The list is long, to switch restaurants on and off from, and a cap says how many are watched at once.
const resyAt = (id, start, end) => ({
  id, name: id, enabled: true, testMode: false, linkOnly: true,
  platform: 'resy', resy: { venueId: 100, slug: id, location: 'new-york-ny' },
  partySize: 2, partySizes: [2, 4], daysAhead: 30, preferredTime: '19:00', wants: [], rules: [],
  schedule: { fastWindows: [{ start, end }], fastOffsetsDays: [], fastIntervalSec: { min: 12, max: 15 }, slow: { from: '07:00', to: '01:00', everyMin: 1 } },
});
const hourWindow = i => [`${String(i).padStart(2, '0')}:00`, `${String(i).padStart(2, '0')}:05`];

test('an empty list is valid, and 21 restaurants are not', () => {
  assert.deepEqual(validateRules({ version: 2, pauses: [], restaurants: [] }).errors ?? [], []);
  const r = base();
  for (let i = 1; i <= 20; i++) r.restaurants.push({ ...resyAt(`r${i}`, ...hourWindow(i)), enabled: false });
  assert.equal(r.restaurants.length, 21);
  assert.deepEqual(validateRules(r).errors, ['restaurants must be a list of at most 20']);
  assert.deepEqual(validateRules({ version: 2, pauses: [], restaurants: 'x' }).errors, ['restaurants must be a list of at most 20']);
});

test('the list holds up to 20 restaurants, and at most 5 are switched on at once', () => {
  const r = base();
  for (let i = 1; i < 20; i++) r.restaurants.push({ ...resyAt(`r${i}`, ...hourWindow(i)), enabled: i < 5 });
  assert.deepEqual(validateRules(r).errors ?? [], []); // The Eighty Six and r1-r4 are on
  r.restaurants[5].enabled = true;
  assert.deepEqual(validateRules(r).errors, ['Up to 5 restaurants can be on at once. Switch one off first.']);
  r.restaurants[5].enabled = false;
  r.restaurants.push({ ...resyAt('r20', ...hourWindow(20)), enabled: false });
  assert.ok(validateRules(r).errors.some(e => /restaurants must be a list of at most 20/.test(e)), validateRules(r).errors?.join('\n'));
});

// Restaurants whose fast windows never meet never add up (2026-12-05).
test('Resy restaurants count against the shared limit only where their fast windows overlap', () => {
  const r = base();
  r.restaurants = [resyAt('a', '08:58', '09:05'), resyAt('b', '09:58', '10:05'), resyAt('c', '11:58', '12:05'), resyAt('d', '23:58', '00:05')];
  assert.deepEqual(validateRules(r).errors ?? [], []); // 10 calls a minute each, never at the same time
  r.restaurants = [resyAt('b', '09:58', '10:05'), resyAt('e', '09:58', '10:05'), resyAt('f', '10:00', '10:10'), resyAt('g', '10:01', '10:03')];
  assert.deepEqual(validateRules(r).errors, [
    'b, e, f and g put out new tables at about the same time. To watch them all from 10:01 AM on, the bot would have to check Resy 40 times a minute, and the limit is 30. Switch one of them off, or choose fewer party sizes.',
  ]);
  r.restaurants[3].enabled = false;
  assert.deepEqual(validateRules(r).errors ?? [], []); // three at 10:01 make 30, the limit itself
});

test('fast windows across midnight overlap the ones just after it', () => {
  const r = base();
  r.restaurants = [resyAt('a', '23:58', '00:05'), resyAt('b', '23:58', '00:05'), resyAt('c', '23:59', '00:03'), resyAt('d', '00:02', '00:10')];
  assert.match(validateRules(r).errors?.[0] ?? '', /^a, b, c and d put out new tables at about the same time\. To watch them all from 12:02 AM on, the bot would have to check Resy 40 times a minute,/);
});

test('one restaurant over the limit by itself is told so, and not that others release at the same time', () => {
  const r = base();
  const eager = resyAt('b', '09:58', '10:05');
  eager.schedule.fastIntervalSec.min = 3;
  r.restaurants = [resyAt('a', '08:58', '09:05'), eager];
  assert.deepEqual(validateRules(r).errors, ['b: schedule: fast watching would make 40 calls a minute (limit 30): check fewer dates or wait longer between checks']);
});

test('restaurants over the shared limit are refused in words also when a name is missing', () => {
  const r = base();
  r.restaurants = ['b', 'e', 'f', 'g'].map(id => resyAt(id, '09:58', '10:05'));
  delete r.restaurants[3].name;
  const { errors } = validateRules(r);
  assert.deepEqual([errors.length, errors[0]], [2, 'g: name must be 1-40 characters']);
  assert.match(errors[1], /^b, e, f and undefined put out new tables at about the same time\./);
});

test('a v1 file converts to one DoorDash restaurant with the same values', () => {
  const v1 = {
    version: 1,
    target: { platform: 'doordash', slug: 'theeightysix', storeId: 'a0b42bce-c259-483a-bf70-1729bbc3d5e4', name: 'The Eighty Six' },
    partySize: 2, daysAhead: 14, preferredTime: '19:00', testMode: false,
    rules: [{ id: 'x1', type: 'exclude', dateFrom: '2026-10-20', dateTo: '2026-10-20', timeFrom: null, timeTo: null, note: '' }],
    pauses: [{ id: 'p1', from: '2026-11-01T00:00', to: '2026-11-01T06:00', source: 'dashboard' }],
    schedule: structuredClone(base().restaurants[0].schedule),
  };
  const v2 = migrateRules(v1);
  assert.equal(validateRules(v2).ok, true, (validateRules(v2).errors ?? []).join('\n'));
  const view = restaurantView(v2, 'eightysix');
  for (const k of ['partySize', 'daysAhead', 'preferredTime', 'testMode', 'rules', 'pauses', 'schedule']) assert.deepEqual(view[k], v1[k], k);
  assert.deepEqual(view.target, v1.target);
  assert.deepEqual(view.wants, []);
});

test('a view edited and merged back changes only its restaurant and the shared pauses', () => {
  const r = withCarbone();
  const view = restaurantView(r, 'carbone');
  assert.deepEqual([view.platformLabel, view.canHold, view.watchAllDates, view.target.venueId], ['Resy', true, true, 6194]);
  const next = mergeView(r, 'carbone', { ...view, partySize: 4, pauses: [{ id: 'p1', from: '2026-10-20T10:00', to: null, source: 'telegram' }] });
  assert.equal(next.restaurants[1].partySize, 4);
  assert.equal(next.restaurants[1].platform, 'resy');
  assert.deepEqual(next.restaurants[0], r.restaurants[0]);
  assert.equal(next.pauses.length, 1);
  assert.equal(validateRules(next).ok, true);
  assert.equal(restaurantView(r, 'missing'), null);
});

test('updateRestaurant replaces one restaurant through a function', () => {
  const next = updateRestaurant(withCarbone(), 'carbone', x => ({ ...x, enabled: false }));
  assert.deepEqual(next.restaurants.map(x => x.enabled), [true, false]);
});

// 2026-10-14 is a Wednesday.
test('a table is wanted on the days and between the times of a wanted window, both ends included, and without one at any time', () => {
  const w = PRESETS.carbone.wants; // Wednesday and Thursday, 18:00 to 19:30
  assert.equal(wantsMatch(slot('2026-10-14', '18:00'), w), true);
  assert.equal(wantsMatch(slot('2026-10-15', '19:30'), w), true);
  assert.equal(wantsMatch(slot('2026-10-14', '19:45'), w), false);
  assert.equal(wantsMatch(slot('2026-10-14', '12:00'), w), false);
  assert.equal(wantsMatch(slot('2026-10-16', '19:00'), w), false);
  assert.equal(wantsMatch(slot('2026-10-16', '19:00'), []), true);
  const two = [...w, { days: ['sun'], timeFrom: '12:00', timeTo: '14:00' }]; // each day by its own window
  assert.equal(wantsMatch(slot('2026-10-18', '13:00'), two), true);
  assert.equal(wantsMatch(slot('2026-10-18', '19:00'), two), false);
  assert.equal(wantsMatch(slot('2026-10-14', '19:00'), two), true);
});

// What the loop asks of a date before it knows the times: could a table on it be wanted at all?
test('a day is left out when no wanted window is open on its weekday, or when an exclude rule covers it whole', () => {
  const day = (more, date = '2026-10-14') => wantsDay(date, { wants: [], rules: [], ...more }); // a Wednesday
  assert.equal(day({}), true);
  assert.equal(day({ wants: PRESETS.carbone.wants }), true);
  assert.equal(day({ wants: [{ days: ['sun'], timeFrom: null, timeTo: null }] }), false);
  const rule = more => ({ id: 'x', type: 'exclude', dateFrom: '2026-10-13', dateTo: '2026-10-15', timeFrom: null, timeTo: null, ...more });
  assert.deepEqual(['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16'].map(date => day({ rules: [rule()] }, date)), [true, false, false, false, true]);
  assert.equal(day({ rules: [rule({ timeFrom: '18:00', timeTo: '21:00' })] }), true); // tables at other times are wanted
  assert.equal(day({ rules: [rule({ type: 'auto' })] }), true);
  assert.equal(day({ rules: [rule({ type: 'auto', id: 'a' }), rule({ dateTo: '2026-10-13' }), rule()], wants: [{ days: ['wed'], timeFrom: '18:00', timeTo: '21:00' }] }), false);
});

test('wanted windows come before exclude, auto and the default approval', () => {
  const r = restaurantView(withCarbone(), 'carbone');
  r.rules = [{ id: 'r1', type: 'auto', dateFrom: '2026-10-14', dateTo: '2026-10-14', timeFrom: null, timeTo: null, maxChargeUsd: null, note: '' }];
  assert.deepEqual(modeFor(slot('2026-10-14', '12:00'), r), { mode: 'skip', ruleId: 'wants', maxChargeUsd: null });
  assert.equal(modeFor(slot('2026-10-14', '19:00'), r).mode, 'auto');
});

test('exclude beats auto, and auto beats the default approval', () => {
  const r = restaurantView(base(), 'eightysix');
  r.rules = [
    { id: 'r1', type: 'auto', dateFrom: '2026-10-23', dateTo: '2026-10-24', timeFrom: '18:00', timeTo: '21:00', maxChargeUsd: null, note: '' },
    { id: 'r2', type: 'exclude', dateFrom: '2026-10-24', dateTo: '2026-10-24', timeFrom: null, timeTo: null, note: '' },
  ];
  assert.deepEqual(modeFor(slot('2026-10-23', '19:00'), r), { mode: 'auto', ruleId: 'r1', maxChargeUsd: null });
  assert.equal(modeFor(slot('2026-10-24', '19:00'), r).mode, 'skip');
  assert.equal(modeFor(slot('2026-10-23', '21:15'), r).mode, 'approve');
  assert.equal(modeFor(slot('2026-10-25', '19:00'), r).mode, 'approve');
});

test('rule time ranges include both ends', () => {
  const rule = { dateFrom: '2026-10-23', dateTo: '2026-10-23', timeFrom: '18:00', timeTo: '21:00' };
  assert.equal(matches(slot('2026-10-23', '18:00'), rule), true);
  assert.equal(matches(slot('2026-10-23', '21:00'), rule), true);
  assert.equal(matches(slot('2026-10-23', '17:45'), rule), false);
});

test('autoAllowed honours the per-rule charge cap', () => {
  assert.equal(autoAllowed({ mode: 'auto', maxChargeUsd: null }, 500), true);
  assert.equal(autoAllowed({ mode: 'auto', maxChargeUsd: 100 }, 100), true);
  assert.equal(autoAllowed({ mode: 'auto', maxChargeUsd: 100 }, 120), false);
  assert.equal(autoAllowed({ mode: 'approve', maxChargeUsd: null }, 0), false);
});

test('activePause reads ET wall clock, has an exclusive end, and supports open-ended pauses', () => {
  const r = base();
  r.pauses = [
    { id: 'p1', from: '2026-10-20T10:00', to: '2026-10-20T12:00', source: 'dashboard' },
    { id: 'p2', from: '2026-11-01T00:00', to: null, source: 'telegram' },
  ];
  assert.equal(activePause(r, new Date('2026-10-20T14:30:00Z'))?.id, 'p1'); // 10:30 EDT
  assert.equal(activePause(r, new Date('2026-10-20T16:00:00Z')), null);    // 12:00 EDT
  assert.equal(activePause(r, new Date('2027-03-01T12:00:00Z'))?.id, 'p2');
});

test('newId makes distinct prefixed ids', () => {
  const a = newId('r'), b = newId('r');
  assert.match(a, /^r[a-z0-9]+$/);
  assert.notEqual(a, b);
});

// How often DoorDash is asked is up to the pacer that its restaurants share, so its slow sweep may run every minute too.
test('a Resy restaurant may be checked every minute, and a DoorDash restaurant too', () => {
  const r = withCarbone();
  assert.equal(PRESETS.carbone.schedule.slow.everyMin, 1);
  assert.equal(validateRules(r).ok, true);
  assert.equal(restaurantView(r, 'carbone').slowMinMin, 1);
  r.restaurants[0].schedule.slow.everyMin = 1;
  assert.equal(validateRules(r).ok, true);
  r.restaurants[0].schedule.slow.everyMin = 0.5;
  assert.ok(validateRules(r).errors.some(e => /eightysix: schedule: slow\.everyMin must be >= 1/.test(e)));
});

// Opening Resy's booking window holds nothing, so a restaurant there gets a hand-off button.
test('Resy holds by opening the booking window: not a real hold, with a hand-off', () => {
  const r = withCarbone();
  assert.deepEqual(['canHold', 'holdIsReal', 'handoff'].map(k => restaurantView(r, 'carbone')[k]), [true, false, true]);
  assert.deepEqual(['canHold', 'holdIsReal', 'handoff'].map(k => restaurantView(r, 'eightysix')[k]), [true, true, false]);
});

test('a restaurant may watch up to three party sizes, led by its partySize', () => {
  const r = base();
  const x = r.restaurants[0];
  Object.assign(x, { partySize: 2, partySizes: [2, 4] });
  x.schedule.fastIntervalSec = { min: 25, max: 30 }; // two sizes double the fast calls
  assert.equal(validateRules(r).ok, true, validateRules(r).errors?.join('\n'));
  assert.deepEqual([restaurantView(r, 'eightysix').partySizes, restaurantView(r, 'eightysix').partySize], [[2, 4], 2]);
  for (const bad of [[], [2, 2], [2, 3, 4, 5], [2, 9], [3, 2], 'two']) {
    x.partySizes = bad;
    assert.ok(validateRules(r).errors?.some(e => /eightysix: partySizes/.test(e)), JSON.stringify(bad));
  }
  delete x.partySizes;
  assert.deepEqual(restaurantView(r, 'eightysix').partySizes, [2]); // a file from before there could be several sizes
});

test('a view edited with party sizes writes them back, keeping partySize as the first', () => {
  const r = base();
  const next = mergeView(r, 'eightysix', { ...restaurantView(r, 'eightysix'), partySizes: [2, 4] });
  assert.deepEqual([next.restaurants[0].partySizes, next.restaurants[0].partySize], [[2, 4], 2]);
  assert.equal(validateRules(next).ok, false); // 2 dates x 2 sizes every 3 s is over the DoorDash budget
});

test('the DoorDash request budget counts every party size', () => {
  const r = base();
  const x = r.restaurants[0];
  x.partySizes = [2, 4]; // today and +14 every 3 s: 2 dates x 2 sizes x 20 checks = 80 a minute
  assert.ok(validateRules(r).errors.some(e => /80 calls a minute/.test(e)), validateRules(r).errors?.join('\n'));
  x.schedule.fastIntervalSec = { min: 25, max: 30 };
  assert.equal(validateRules(r).ok, true);
});

// A restaurant can be set to links only: the bot watches and sends links, and the user books.
test('a restaurant set to links only never lets the bot hold there', () => {
  const r = base();
  r.restaurants[0].linkOnly = true;
  assert.equal(validateRules(r).ok, true, validateRules(r).errors?.join('\n'));
  const v = restaurantView(r, 'eightysix');
  assert.deepEqual([v.canHold, v.linkOnly], [false, true]);
  assert.deepEqual([restaurantView(base(), 'eightysix').canHold, restaurantView(base(), 'eightysix').linkOnly], [true, false]);
  r.restaurants[0].linkOnly = 'yes';
  assert.equal(validateRules(r).ok, false);
});

test('two DoorDash restaurants with two party sizes each and one on Resy are valid together', () => {
  const r = withCarbone();
  r.restaurants[0].partySizes = [2, 4];
  r.restaurants[0].schedule.fastIntervalSec = { min: 25, max: 30 };
  r.restaurants.push({ ...structuredClone(PRESETS.oresh), enabled: true, partySizes: [2, 4] });
  assert.equal(validateRules(r).ok, true, validateRules(r).errors?.join('\n'));
  const v = restaurantView(r, 'oresh');
  assert.deepEqual([v.name, v.target.slug, v.target.storeId, v.partySizes], ["Or'esh", '450wbroadway', '0128c310-5d6e-4cac-95a2-291a356f7dca', [2, 4]]);
  assert.deepEqual(v.schedule.fastIntervalSec, { min: 25, max: 30 });
});

// Or'esh puts out the tables of the day a week ahead every morning at 10:00. The window goes on until 10:10, since tables that
// were held at the release and not booked come back after 5 minutes.
test("the Or'esh preset watches 7 days ahead and checks +7 fast only from 09:58 to 10:10", () => {
  assert.equal(PRESETS.oresh.daysAhead, 7);
  assert.deepEqual(PRESETS.oresh.schedule.fastOffsetsDays, [7]);
  assert.deepEqual(PRESETS.oresh.schedule.fastWindows, [{ start: '09:58', end: '10:10' }]);
  assert.deepEqual(fastWindowAt(10 * 60 + 9, PRESETS.oresh.schedule), { start: '09:58', end: '10:10' });
});

// One switch for every restaurant, "Alert again for the same table", on by default. Each restaurant's view carries it, since
// the machine reads only its view, and the whole file is where it is saved.
test('the alert-again setting is on unless the file switches it off, and only true or false is accepted', () => {
  const r = withCarbone();
  assert.equal(validateRules(r).ok, true);
  assert.deepEqual(['eightysix', 'carbone'].map(id => restaurantView(r, id).alertSameTableAgain), [true, true]);
  r.alertSameTableAgain = false;
  assert.equal(validateRules(r).ok, true);
  assert.deepEqual(['eightysix', 'carbone'].map(id => restaurantView(r, id).alertSameTableAgain), [false, false]);
  r.alertSameTableAgain = true;
  assert.equal(restaurantView(r, 'carbone').alertSameTableAgain, true);
  for (const bad of ['off', 0, null]) {
    const v = validateRules({ ...r, alertSameTableAgain: bad });
    assert.equal(v.ok, false, String(bad));
    assert.match(v.errors.join('\n'), /alertSameTableAgain must be true or false/);
  }
});

test('a restaurant view merged back keeps the alert-again switch as the file has it', () => {
  const r = { ...withCarbone(), alertSameTableAgain: false };
  const next = mergeView(r, 'carbone', { ...restaurantView(r, 'carbone'), partySize: 4 });
  assert.equal(next.alertSameTableAgain, false);
});

// The other switch for every restaurant, "Tables for DashPass members", on by default as well.
test('the DashPass setting is on unless the file switches it off, and only true or false is accepted', () => {
  for (const [value, on] of [[undefined, true], [true, true], [false, false]]) {
    const r = { ...withCarbone(), ...(value === undefined ? {} : { alertDashPassTables: value }) };
    assert.equal(validateRules(r).ok, true, String(value));
    assert.deepEqual(['eightysix', 'carbone'].map(id => restaurantView(r, id).alertDashPassTables), [on, on], String(value));
    assert.equal(mergeView(r, 'carbone', { ...restaurantView(r, 'carbone'), partySize: 4 }).alertDashPassTables, value, 'a view merged back leaves it');
  }
  for (const bad of ['off', 0, null]) {
    const v = validateRules({ ...withCarbone(), alertDashPassTables: bad });
    assert.equal(v.ok, false, String(bad));
    assert.match(v.errors.join('\n'), /alertDashPassTables must be true or false/);
  }
});

// One zone for the whole bot, New York unless the file names another.
test('the time zone is New York unless the file names another, and only an IANA name is accepted', () => {
  const r = base();
  assert.equal(timeZoneOf(r), 'America/New_York');
  assert.equal(validateRules({ ...r, timeZone: 'Asia/Tokyo' }).ok, true);
  assert.equal(timeZoneOf({ ...r, timeZone: 'Asia/Tokyo' }), 'Asia/Tokyo');
  for (const bad of ['Mars/Phobos', 'America/NewYork', '+09:00', '', null, 42]) {
    const v = validateRules({ ...r, timeZone: bad });
    assert.equal(v.ok, false, String(bad));
    assert.deepEqual(v.errors, ["That isn't a time zone name, like America/New_York or Europe/London."], String(bad));
  }
});

test('a restaurant view merged back keeps the time zone', () => {
  const r = { ...withCarbone(), timeZone: 'Asia/Tokyo' };
  assert.equal(mergeView(r, 'carbone', { ...restaurantView(r, 'carbone'), partySize: 4 }).timeZone, 'Asia/Tokyo');
});

test("activePause reads a pause on the zone's clock", t => {
  inZone(t, 'Asia/Tokyo');
  const r = { ...base(), pauses: [{ id: 'p1', from: '2026-10-13T07:30', to: '2026-10-13T08:30', source: 'dashboard' }] };
  assert.equal(activePause(r, new Date('2026-10-12T23:00:00Z'))?.id, 'p1'); // 08:00 in Tokyo
  assert.equal(activePause(r, new Date('2026-10-12T23:30:00Z')), null); // 08:30: the end is exclusive
});

test("a pause across Sydney's switch keeps its wall-clock ends", t => {
  inZone(t, 'Australia/Sydney');
  const r = { ...base(), pauses: [
    { id: 'fwd', from: '2026-10-04T01:30', to: '2026-10-04T03:30', source: 'dashboard' }, // 02:00-03:00 is skipped
    { id: 'back', from: '2027-04-04T02:30', to: '2027-04-04T03:30', source: 'dashboard' }, // 02:00-03:00 comes twice
  ] };
  assert.equal(validateRules(r).ok, true);
  assert.equal(activePause(r, new Date('2026-10-03T15:29:00Z')), null);
  assert.equal(activePause(r, new Date('2026-10-03T16:15:00Z'))?.id, 'fwd');
  assert.equal(activePause(r, new Date('2026-10-03T16:30:00Z')), null); // one real hour
  assert.equal(activePause(r, new Date('2027-04-03T16:15:00Z'))?.id, 'back');
  assert.equal(activePause(r, new Date('2027-04-03T17:30:00Z')), null); // two real hours, from the first 02:30
});

test('a pause may come from discord, and from nowhere else new', () => {
  const r = base();
  r.pauses = [{ id: 'p1', from: '2026-10-20T10:00', to: null, source: 'discord' }];
  assert.equal(validateRules(r).ok, true);
  r.pauses[0].source = 'slack';
  assert.deepEqual(validateRules(r).errors, ['pauses[0]: source must be dashboard, telegram or discord']);
});

test('robotCheck is true or false', () => {
  const r = baseRules();
  r.restaurants[0].robotCheck = 'yes';
  assert.ok(validateRules(r).errors.includes('eightysix: robotCheck must be true or false'));
  r.restaurants[0].robotCheck = true;
  assert.equal(validateRules(r).ok, true);
});

// The line under a restaurant's name (src/about.mjs). An empty one is allowed: nothing is shown.
test('about is absent, empty or one line of at most 60 characters', () => {
  const errorsWith = about => {
    const r = base();
    if (about !== undefined) r.restaurants[0].about = about;
    return validateRules(r).errors ?? [];
  };
  for (const about of [undefined, '', 'Steakhouse · West Village', 'a'.repeat(60)]) assert.deepEqual(errorsWith(about), [], String(about));
  for (const about of ['a'.repeat(61), 'Steakhouse\nWest Village', 'Steakhouse\u2028West Village', 'Steak\u0007house', 5, null]) {
    assert.deepEqual(errorsWith(about), ['eightysix: about must be one line of at most 60 characters'], JSON.stringify(about));
  }
});

test('a view edited and written back keeps about as it is: a text, an empty one or none', () => {
  for (const about of ['Italian · Greenwich Village', '', undefined]) {
    const r = withCarbone();
    if (about !== undefined) r.restaurants[1].about = about;
    const view = restaurantView(r, 'carbone');
    assert.equal(view.about, about);
    const written = mergeView(r, 'carbone', { ...view, partySize: 4 }).restaurants[1];
    assert.deepEqual([written.partySize, written.about, 'about' in written], [4, about, about !== undefined]);
  }
});
