import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SCHEDULE, nextDrop, planTick, untilNewFastMs, validateSchedule, missedFastWindow, inRange, fastCallsPerMin } from '../src/schedule.mjs';
import { setTimeZone, DEFAULT_TIME_ZONE } from '../src/time.mjs';
const inZone = (t, zone) => { setTimeZone(zone); t.after(() => setTimeZone(DEFAULT_TIME_ZONE)); };

const S = structuredClone(DEFAULT_SCHEDULE);
const at = iso => new Date(iso);

// The schedule the tests start from is a DoorDash restaurant's: a fast check looks at today and at
// +14. Its interval is only the wait between two checks. When DoorDash is asked is up to the pacer
// (doordash-adapter.test.mjs).
test('09:00 ET is a fast tick on today and +14 with a 3-4.5 s delay', () => {
  const p = planTick(at('2026-10-12T13:00:00Z'), S, 14, () => 0);
  assert.equal(p.mode, 'fast');
  assert.deepEqual(p.dates, ['2026-10-12', '2026-10-26']);
  assert.equal(p.delayMs, 3000);
  assert.equal(planTick(at('2026-10-12T13:00:00Z'), S, 14, () => 1).delayMs, 4500);
});

test('the 23:58-00:05 window works on both sides of midnight', () => {
  assert.equal(planTick(at('2026-10-13T03:59:00Z'), S, 14, () => 0).mode, 'fast');
  const p = planTick(at('2026-10-13T04:03:00Z'), S, 14, () => 0);
  assert.equal(p.mode, 'fast');
  assert.equal(p.dates[0], '2026-10-13');
});

// 2026-10-30: the shared DoorDash pacer holds the other restaurants' slow checks until a fast window
// is over, so a fast tick says when its window ends, across midnight too.
test('a fast tick says when its window ends', () => {
  assert.equal(planTick(at('2026-10-12T13:00:00Z'), S, 14, () => 0).endsInMs, 5 * 60_000); // 09:00 ET, ends 09:05
  assert.equal(planTick(at('2026-10-13T03:59:30Z'), S, 14, () => 0).endsInMs, 5.5 * 60_000); // 23:59:30, ends 00:05
  assert.equal(planTick(at('2026-10-13T04:03:00Z'), S, 14, () => 0).endsInMs, 2 * 60_000); // 00:03, ends 00:05
  assert.equal(planTick(at('2026-10-12T16:00:00Z'), S, 14, () => 0).endsInMs, undefined); // noon: slow
});

// A slow tick held by another restaurant's window must go once its own window opens.
test('a slow tick says when its own next fast window opens', () => {
  assert.equal(planTick(at('2026-10-12T16:00:00Z'), S, 14, () => 0).fastInMs, (4 * 60 + 58) * 60_000); // noon -> 16:58
  assert.equal(planTick(at('2026-10-12T16:00:00Z'), { ...S, fastWindows: [] }, 14, () => 0).fastInMs, Infinity);
});

test('fast offsets beyond daysAhead are dropped', () => {
  assert.deepEqual(planTick(at('2026-10-12T13:00:00Z'), S, 7, () => 0).dates, ['2026-10-12']);
});

test('noon ET is a slow tick over all 15 dates with a jittered 10 min delay', () => {
  const p = planTick(at('2026-10-12T16:00:00Z'), S, 14, () => 0.5);
  assert.equal(p.mode, 'slow');
  assert.equal(p.dates.length, 15);
  assert.equal(p.dates[14], '2026-10-26');
  assert.equal(p.delayMs, 600000);
});

test('a slow tick never sleeps past the start of a fast window', () => {
  const p = planTick(at('2026-10-12T12:52:30Z'), S, 14, () => 0.5); // 08:52:30 ET
  assert.equal(p.mode, 'slow');
  assert.equal(p.delayMs, 330000); // wakes at 08:58:00
});

test('03:00 ET is idle and naps at most 15 minutes', () => {
  const p = planTick(at('2026-10-12T07:00:00Z'), S, 14, () => 0);
  assert.equal(p.mode, 'idle');
  assert.deepEqual(p.dates, []);
  assert.equal(p.delayMs, 900000);
});

test('06:50 ET idles exactly until slow watching starts', () => {
  assert.equal(planTick(at('2026-10-12T10:50:00Z'), S, 14, () => 0).delayMs, 600000);
});

test('fast windows still match after DST ends', () => {
  assert.equal(planTick(at('2026-11-02T14:00:00Z'), S, 14, () => 0).mode, 'fast'); // 09:00 EST
});

test('validateSchedule accepts the defaults and enforces the three safety limits', () => {
  assert.deepEqual(validateSchedule(S), []);
  const bad = structuredClone(S);
  bad.fastIntervalSec.min = 1;
  bad.fastWindows.push({ start: '08:00', end: '08:30' });
  bad.slow.everyMin = 1;
  const errors = validateSchedule(bad);
  assert.equal(errors.length, 3, errors.join('\n'));
});

test('inRange handles windows that cross midnight', () => {
  assert.equal(inRange(1439, '23:58', '00:05'), true);
  assert.equal(inRange(4, '23:58', '00:05'), true);
  assert.equal(inRange(5, '23:58', '00:05'), false);
});

test('missedFastWindow finds a window slept through and ignores quiet gaps', () => {
  assert.deepEqual(missedFastWindow(at('2026-10-12T12:50:00Z'), at('2026-10-12T13:10:00Z'), S), { start: '08:58', end: '09:05' });
  assert.equal(missedFastWindow(at('2026-10-12T14:00:00Z'), at('2026-10-12T15:00:00Z'), S), null);
});

// The safety limits must hold for the schedule as a whole, not window by window.
test('adjacent or overlapping fast windows are measured as one run', () => {
  const s = structuredClone(DEFAULT_SCHEDULE);
  s.fastWindows = [{ start: '08:50', end: '09:05' }, { start: '09:00', end: '09:15' }];
  assert.ok(validateSchedule(s).some(e => /25 minutes in a row/.test(e)), validateSchedule(s).join('\n'));
  s.fastWindows = Array.from({ length: 16 }, (_, i) => {
    const m = 480 + i * 15;
    const hh = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
    return { start: hh(m), end: hh(m + 15) };
  });
  assert.ok(validateSchedule(s).some(e => /240 minutes in a row/.test(e)));
});

test('fast watching is capped at 60 minutes a day and 5 checked dates', () => {
  const s = structuredClone(DEFAULT_SCHEDULE);
  s.fastWindows = ['06', '08', '10', '12', '14'].map(h => ({ start: `${h}:00`, end: `${h}:15` }));
  assert.ok(validateSchedule(s).some(e => /75 minutes a day/.test(e)));
  const t = structuredClone(DEFAULT_SCHEDULE);
  t.fastOffsetsDays = [0, 1, 2, 3, 4, 5];
  assert.ok(validateSchedule(t).some(e => /fastOffsetsDays/.test(e)));
});

test('jitter never takes the slow interval below its 3-minute floor', () => {
  const s = structuredClone(DEFAULT_SCHEDULE);
  s.slow.everyMin = 3;
  assert.equal(planTick(at('2026-10-12T16:00:00Z'), s, 14, () => 0).delayMs, 180000);
});

// What a restaurant's own interval may come to. The pacer lets far fewer calls through to DoorDash.
test('a schedule that comes to more than 40 calls a minute is refused', () => {
  const s = structuredClone(DEFAULT_SCHEDULE);
  s.fastOffsetsDays = [0, 7, 14];
  s.fastIntervalSec = { min: 3, max: 4.5 };
  assert.ok(validateSchedule(s).some(e => /60 calls a minute/.test(e)), validateSchedule(s).join('\n'));
  s.fastIntervalSec = { min: 4.5, max: 6 };
  assert.deepEqual(validateSchedule(s), []);
  assert.deepEqual(validateSchedule(structuredClone(DEFAULT_SCHEDULE)), []);
});

// Resy reads 31 days in one calendar call, so its budget counts calls, not dates.
test('the fast budget can count calls per check instead of dates, against a per-platform cap', () => {
  const s = structuredClone(DEFAULT_SCHEDULE);
  s.fastOffsetsDays = [];
  s.fastIntervalSec = { min: 1.5, max: 2 };
  assert.ok(validateSchedule(s, { callsPerTick: 1, capPerMin: 30 }).some(e => /40 calls a minute \(limit 30\)/.test(e)));
  s.fastIntervalSec = { min: 3, max: 4.5 };
  assert.deepEqual(validateSchedule(s, { callsPerTick: 1, capPerMin: 30 }), []);
  assert.equal(fastCallsPerMin(s, 1), 20);
  assert.equal(fastCallsPerMin(DEFAULT_SCHEDULE), 40);
  assert.equal(fastCallsPerMin({ ...s, fastIntervalSec: { min: 1, max: 2 } }, 1), null);
});

test('checked dates may go up to 45 days ahead', () => {
  const s = structuredClone(DEFAULT_SCHEDULE);
  s.fastOffsetsDays = [0, 45];
  assert.deepEqual(validateSchedule(s), []);
  s.fastOffsetsDays = [46];
  assert.ok(validateSchedule(s).some(e => /0-45/.test(e)));
});

test('allDates makes a fast check cover today through daysAhead', () => {
  const s = structuredClone(DEFAULT_SCHEDULE);
  s.fastOffsetsDays = [];
  const p = planTick(at('2026-10-12T13:00:00Z'), s, 3, () => 0, { allDates: true }); // 09:00 ET, inside 08:58–09:05
  assert.equal(p.mode, 'fast');
  assert.deepEqual(p.dates, ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15']);
});

// A platform can allow a check every minute. Where none is named, the floor is 3 minutes.
test('a 1-minute slow interval is valid only where the platform allows it', () => {
  const s = structuredClone(DEFAULT_SCHEDULE);
  s.slow.everyMin = 1;
  assert.ok(validateSchedule(s).some(e => /slow\.everyMin must be >= 3/.test(e)));
  assert.deepEqual(validateSchedule(s, { slowMinMin: 1 }), []);
  s.slow.everyMin = 0.5;
  assert.ok(validateSchedule(s, { slowMinMin: 1 }).some(e => /slow\.everyMin must be >= 1/.test(e)));
});

test('jitter keeps the platform\'s slow floor', () => {
  const s = structuredClone(DEFAULT_SCHEDULE);
  s.slow.everyMin = 1;
  assert.equal(planTick(at('2026-10-12T16:00:00Z'), s, 14, () => 0, { slowMinMin: 1 }).delayMs, 60000);
  assert.equal(planTick(at('2026-10-12T16:00:00Z'), s, 14, () => 0).delayMs, 180000);
});

test("in Tokyo the windows open and close on Tokyo's clock", t => {
  inZone(t, 'Asia/Tokyo');
  const fast = planTick(at('2026-10-12T00:00:00Z'), S, 14, () => 0); // 09:00 in Tokyo
  assert.deepEqual([fast.mode, fast.dates, fast.endsInMs], ['fast', ['2026-10-12', '2026-10-26'], 5 * 60_000]);
  const slow = planTick(at('2026-10-12T03:00:00Z'), S, 14, () => 0.5); // noon
  assert.deepEqual([slow.mode, slow.dates[0], slow.fastInMs], ['slow', '2026-10-12', (4 * 60 + 58) * 60_000]);
  assert.equal(planTick(at('2026-10-12T18:00:00Z'), S, 14, () => 0).mode, 'idle'); // 03:00
  assert.deepEqual(missedFastWindow(at('2026-10-11T22:00:00Z'), at('2026-10-12T00:30:00Z'), S), { start: '08:58', end: '09:05' });
});

test("on Sydney's switch days the windows keep their wall-clock times", t => {
  inZone(t, 'Australia/Sydney');
  assert.equal(planTick(at('2026-10-03T21:57:00Z'), S, 14, () => 0).mode, 'slow'); // 08:57 AEDT, the first day at +11
  assert.equal(planTick(at('2026-10-03T21:58:00Z'), S, 14, () => 0).mode, 'fast');
  assert.equal(planTick(at('2027-04-03T21:58:00Z'), S, 14, () => 0).mode, 'slow'); // 07:58 AEST, the first day back at +10
  assert.equal(planTick(at('2027-04-03T22:58:00Z'), S, 14, () => 0).mode, 'fast');
});

const dropRules = (...list) => ({ restaurants: list.map(([id, enabled, ...windows]) => ({ id, name: id.toUpperCase(), enabled,
  schedule: { fastWindows: windows.map(([start, end]) => ({ start, end })) } })) });

test('nextDrop picks the earliest release among switched-on restaurants, and says from when the bot checks fast for it', () => {
  const rules = dropRules(['a', true, ['08:58', '09:05']], ['b', false, ['08:40', '08:50']]);
  assert.deepEqual(nextDrop(rules, at('2026-12-20T13:30:00Z')),
    { id: 'a', name: 'A', at: '2026-12-20T14:00:00.000Z', from: '2026-12-20T13:58:00.000Z' });
  // A window that stands for no release (releaseTime in src/dashboard/board.mjs) is counted down to its start.
  assert.deepEqual(nextDrop(dropRules(['a', true, ['08:50', '09:02']]), at('2026-12-20T13:30:00Z')),
    { id: 'a', name: 'A', at: '2026-12-20T13:50:00.000Z', from: '2026-12-20T13:50:00.000Z' });
  // By their releases: b's window begins first, and a's tables come out first.
  const close = dropRules(['a', true, ['08:59', '09:06']], ['b', true, ['08:58', '09:08']]);
  assert.equal(nextDrop(close, at('2026-12-20T13:30:00Z')).id, 'b');
  assert.equal(nextDrop(close, at('2026-12-20T14:00:30Z')).id, 'a'); // 09:00:30, b's is out
});

// The page says that the bot checks fast then. It does not where a table is booked, or where it waits for a login.
test('nextDrop leaves out the restaurants it is told not to count', () => {
  const rules = dropRules(['a', true, ['08:58', '09:05']], ['b', true, ['09:58', '10:05']]);
  const next = (...out) => nextDrop(rules, at('2026-12-20T13:30:00Z'), undefined, x => !out.includes(x.id))?.id;
  assert.deepEqual([next(), next('a'), next('b'), next('a', 'b')], ['a', 'b', 'a', undefined]);
});

test('nextDrop rolls to tomorrow, and is null without fast windows', () => {
  const rules = dropRules(['a', true, ['08:58', '09:05']]);
  assert.equal(nextDrop(rules, at('2026-12-20T15:00:00Z')).at, '2026-12-21T14:00:00.000Z'); // 10:00 ET, past today's release
  assert.equal(nextDrop(dropRules(['a', true]), at('2026-12-20T13:30:00Z')), null);
  assert.equal(nextDrop(dropRules(['a', false, ['08:58', '09:05']]), at('2026-12-20T13:30:00Z')), null);
});

test('nextDrop counts only releases still ahead, one at midnight too, whose window begins the evening before', () => {
  const rules = dropRules(['a', true, ['23:58', '00:05']]);
  const next = now => { const { at: out, from } = nextDrop(rules, at(now)); return [out, from]; };
  const tonight = ['2026-12-21T05:00:00.000Z', '2026-12-21T04:58:00.000Z'];
  assert.deepEqual(next('2026-12-21T01:00:00Z'), tonight); // 20:00 ET on the 20th
  assert.deepEqual(next('2026-12-21T04:59:00Z'), tonight); // 23:59: the bot checks fast already, and the tables are not out yet
  assert.deepEqual(next('2026-12-21T05:00:00Z'), tonight); // exactly then counts
  // 00:01 ET on the 21st: still inside that window, and its release is behind.
  assert.deepEqual(next('2026-12-21T05:01:00Z'), ['2026-12-22T05:00:00.000Z', '2026-12-22T04:58:00.000Z']);
});

// What can wake a loop from its nap (src/main.mjs), and a waiting DoorDash call (the pacer): only what a check goes by.
test('only a change of the schedule or of the days ahead brings a new fast window', () => {
  const now = at('2026-12-22T15:00:20Z'); // 10:00:20 in New York
  const known = { name: 'Lilia', daysAhead: 14, partySizes: [2], wants: [], rules: [], linkOnly: true, schedule: { ...S, fastWindows: [{ start: '09:58', end: '10:05' }] } };
  const until = change => untilNewFastMs(now, known, { ...structuredClone(known), ...change });
  const windows = (...list) => ({ schedule: { ...S, fastWindows: list.map(([start, end]) => ({ start, end })) } });
  // A window is open all the while, and none of these brings one.
  for (const same of [{}, { name: 'Lilia Grill' }, { partySizes: [2, 4] }, { wants: [{ days: ['fri'], timeFrom: null, timeTo: null }] }, { rules: [{ id: 'r1' }] }, { linkOnly: false }]) assert.equal(until(same), Infinity, JSON.stringify(same));
  assert.equal(until({ daysAhead: 30 }), 0);
  assert.equal(until(windows(['09:59', '10:06'])), 0);
  assert.equal(until(windows(['09:58', '10:05'], ['17:00', '17:07'])), 0);
  assert.equal(until(windows(['10:08', '10:15'])), 7 * 60_000 + 40_000);
  assert.equal(until(windows(['17:00', '17:07'], ['10:08', '10:15'])), 7 * 60_000 + 40_000); // the first to come
  assert.equal(until(windows(['09:00', '09:07'])), (23 * 60 - 1) * 60_000 + 40_000); // over for today
  assert.equal(until(windows()), Infinity);
});
