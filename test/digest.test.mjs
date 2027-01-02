import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDigest, createDailyDigest, digestDue, digestFrom, lastDigestDate } from '../src/digest.mjs';
import { hostFor } from '../src/messages.mjs';
import { planTick } from '../src/schedule.mjs';
import { createStore } from '../src/store.mjs';
import { setTimeZone, zonedToDate, DEFAULT_TIME_ZONE } from '../src/time.mjs';
import { PRESETS, seededDir } from './rules-fixtures.mjs';
const inZone = (t, zone) => { setTimeZone(zone); t.after(() => setTimeZone(DEFAULT_TIME_ZONE)); };

// A bot that has stopped says nothing, which reads as "no tables". A short daily summary at 22:00 makes it visible: its
// message does not come. The day of these tests is invented. January is EST: 22:00 in New York is 03:00Z the next day.
const at = iso => new Date(iso);

test('the digest is due once a day, from 22:00 ET until midnight', () => {
  assert.equal(digestDue(at('2027-01-21T02:59:00Z'), '2027-01-19'), false); // 21:59 ET on 1/20
  assert.equal(digestDue(at('2027-01-21T03:00:00Z'), '2027-01-19'), true); // 22:00 ET on 1/20
  assert.equal(digestDue(at('2027-01-21T03:30:00Z'), '2027-01-20'), false); // already sent on 1/20
  assert.equal(digestDue(at('2027-01-21T05:01:00Z'), '2027-01-20'), false); // 00:01 ET on 1/21
});

test('the last delivered digest is read back from the events', () => {
  const events = [{ at: '2027-01-20T03:00:10Z', kind: 'digest', sent: true }, { at: '2027-01-20T09:00:00Z', kind: 'chrome_connected' }];
  assert.equal(lastDigestDate(events), '2027-01-19'); // 22:00 ET on 1/19
  assert.equal(lastDigestDate([]), null);
});

const FAST_86 = [{ start: '08:58', end: '09:05' }, { start: '16:58', end: '17:05' }, { start: '23:58', end: '00:05' }];
const slow = { from: '07:00', to: '01:00', everyMin: 1 };
const auto = { id: 'a', type: 'auto', dateFrom: '2027-01-18', dateTo: '2027-01-31', timeFrom: '19:00', timeTo: '20:00', maxChargeUsd: 25, note: '' };
const rules = {
  version: 2, pauses: [],
  restaurants: [
    { id: 'eightysix', name: 'The Eighty Six', enabled: true, platform: 'doordash', rules: [auto], schedule: { fastWindows: FAST_86, fastOffsetsDays: [0, 14], fastIntervalSec: { min: 25, max: 30 }, slow } },
    { id: 'quillfish', name: 'Quillfish NYC', enabled: true, platform: 'doordash', rules: [{ ...auto, id: 'b' }], schedule: { fastWindows: [{ start: '09:58', end: '10:10' }], fastOffsetsDays: [7], fastIntervalSec: { min: 25, max: 30 }, slow } },
    { id: 'carbone', name: 'Carbone', enabled: true, platform: 'resy', rules: [], schedule: { fastWindows: [], fastOffsetsDays: [], fastIntervalSec: { min: 12, max: 15 }, slow } },
  ],
};
const NOW = at('2027-01-21T03:00:00Z'); // 22:00 ET on 1/20
// Quillfish NYC, an invented restaurant, as a rules file has it.
const QUILLFISH = { ...PRESETS.oresh, id: 'quillfish', name: 'Quillfish NYC', enabled: true, doordash: { slug: 'quillfishny', storeId: '22222222-2222-4222-8222-222222222222' } };
const ok = (restaurant, iso, extra = {}) => ({ restaurant, at: iso, mode: 'slow', dates: [], status: 'ok', http: 200, ms: 1, slots: [], counted: 0, ...extra });
// Slow checks every 2 minutes over [fromIso, toIso).
function every2min(restaurant, fromIso, toIso) {
  const out = [];
  for (let t = Date.parse(fromIso); t < Date.parse(toIso); t += 120_000) out.push(ok(restaurant, new Date(t).toISOString()));
  return out;
}
// The computer was off from 01:00 (the end of slow watching) to 09:30 on 1/20: The Eighty Six's 09:00 window was missed, and
// its 00:00 and 17:00 windows ran, as did Quillfish NYC's 10:00 window.
const fast = (restaurant, isos) => isos.map(iso => ok(restaurant, iso, { mode: 'fast' }));
const observations = [
  ...every2min('eightysix', '2027-01-20T03:00:00Z', '2027-01-20T06:00:00Z'),
  ...every2min('eightysix', '2027-01-20T14:30:00Z', '2027-01-21T03:00:00Z'),
  ...fast('eightysix', ['2027-01-20T04:59:00Z', '2027-01-20T05:00:00Z', '2027-01-20T05:01:00Z', '2027-01-20T05:02:00Z', '2027-01-20T05:03:00Z', '2027-01-20T05:04:00Z']),
  ...fast('eightysix', ['2027-01-20T21:59:00Z', '2027-01-20T22:00:00Z', '2027-01-20T22:01:00Z', '2027-01-20T22:02:00Z', '2027-01-20T22:03:00Z', '2027-01-20T22:04:00Z']),
  ...every2min('quillfish', '2027-01-20T03:00:00Z', '2027-01-20T06:00:00Z'),
  ...every2min('quillfish', '2027-01-20T14:30:00Z', '2027-01-21T03:00:00Z'),
  ...fast('quillfish', Array.from({ length: 22 }, (_, i) => new Date(Date.parse('2027-01-20T14:59:00Z') + i * 30_000).toISOString())),
];
const states = { carbone: { booked: { slot: { date: '2027-01-27', time: '19:00', partySize: 2 } } } };

test('the digest gives each restaurant its checks, tables, fast windows and the time nobody watched', () => {
  const text = buildDigest({ now: NOW, rules, observations, events: [], states });
  const n86 = observations.filter(o => o.restaurant === 'eightysix').length;
  assert.match(text, new RegExp(`The Eighty Six: ${n86.toLocaleString('en-US')} checks, 0 tables \\(DoorDash counted 0 too\\)`));
  assert.match(text, /Fast watching: 6 checks at midnight · missed at 9 AM · 6 checks at 5 PM/);
  assert.match(text, /Quillfish NYC: [\d,]+ checks, 0 tables \(DoorDash counted 0 too\)/);
  assert.match(text, /Fast watching: 22 checks at 10 AM/);
  assert.match(text, /Unwatched: 2 h 30 min \(longest 7:00–9:30 AM\)/);
  assert.match(text, /Carbone: booked, so resting \(Wed 1\/27 7:00 PM\)/);
  assert.match(text, /Auto-book: The Eighty Six, Quillfish NYC · through Sun 1\/31, 7:00–8:00 PM/);
  assert.match(text, /^Unwatched time is when the computer was off or asleep, or the bot was paused, resting or waiting for a login\.$/m);
  assert.match(text, /If this summary does not come around 10 PM each night/);
});

test('a booking known only by its day is in the summary with the day alone', () => {
  const day = { carbone: { booked: { slot: { date: '2027-01-27', time: null, partySize: null } } } };
  assert.match(buildDigest({ now: NOW, rules, observations, events: [], states: day }), /Carbone: booked, so resting \(Wed 1\/27\)$/m);
});

// The summary tells the day as it was watched, whatever the rules say by the evening: each change of them names the fast windows that it
// brings and those that it takes away.
const [TEN, FIVE_PAST, ELEVEN] = [{ start: '09:58', end: '10:10' }, { start: '10:03', end: '10:10' }, { start: '10:58', end: '11:05' }];
const changed = (hhmm, entered, removed, id = 'quillfish') => ({ at: new Date(Date.parse('2027-01-20T05:00:00Z') + (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))) * 60_000).toISOString(),
  kind: 'rules_changed', source: 'dashboard', ...(entered.length ? { entered: { [id]: entered } } : {}), ...(removed.length ? { removed: { [id]: removed } } : {}) });
const quiet = observations.filter(o => o.restaurant === 'quillfish' && o.mode === 'slow'); // no fast check all day
const checkedAt = (...isos) => [...quiet, ...fast('quillfish', isos)];
// What the summary says of Quillfish NYC's fast windows. now: those it has by then.
function fastLine(events, { now = [TEN], seen = quiet } = {}) {
  const x = structuredClone(rules.restaurants[1]);
  x.schedule.fastWindows = now;
  return /Fast watching: [^\n/]+/.exec(buildDigest({ now: NOW, rules: { ...rules, restaurants: [x] }, observations: seen, events, states: {} }))?.[0].trim() ?? null;
}
const MISSED = 'Fast watching: missed at 10 AM';

test('a release that was entered when its minutes were over is not called missed: nobody could have watched it', () => {
  assert.equal(fastLine([]), MISSED);
  assert.equal(fastLine([changed('10:20', [TEN], [])]), null);
  assert.equal(fastLine([changed('10:10', [TEN], [])]), null); // the moment it is over
  assert.equal(fastLine([changed('09:50', [TEN], [])]), MISSED); // in time
  assert.equal(fastLine([changed('10:01', [TEN], [])]), MISSED); // no check came in the nine minutes left
  // Another restaurant's change says nothing of this one, nor does one of another window, or of none.
  for (const e of [changed('18:00', [TEN], [], 'carbone'), changed('18:00', [ELEVEN], []), changed('18:00', [], [])]) assert.equal(fastLine([e]), MISSED);
});

test('a release that was missed is told, though its time is changed or taken away in the evening', () => {
  assert.equal(fastLine([changed('18:00', [FIVE_PAST], [TEN])], { now: [FIVE_PAST] }), MISSED);
  assert.equal(fastLine([changed('18:00', [], [TEN])], { now: [] }), MISSED);
  const there = [changed('18:00', [ELEVEN], [TEN]), changed('18:01', [TEN], [ELEVEN])];
  assert.equal(fastLine(there), MISSED); // moved away and back
  assert.equal(fastLine([...there, changed('18:02', [ELEVEN], [TEN]), changed('18:03', [TEN], [ELEVEN])]), MISSED); // and once more: told once
  // The moment it was over is late enough, and a minute earlier it was not over yet.
  assert.equal(fastLine([changed('10:10', [], [TEN])], { now: [] }), MISSED);
  assert.equal(fastLine([changed('10:09', [], [TEN])], { now: [] }), null);
});

test('a time that was put right before its minutes counts from then on, and the old one no more', () => {
  assert.equal(fastLine([changed('09:00', [ELEVEN], [TEN])], { now: [ELEVEN] }), 'Fast watching: missed at 11 AM');
  assert.equal(fastLine([changed('09:00', [TEN], [ELEVEN])]), MISSED);
  // One that was there only in the evening was never watched, though it had been entered and taken away by then.
  assert.equal(fastLine([changed('18:00', [ELEVEN], []), changed('18:05', [], [ELEVEN])], { now: [] }), null);
});

test('the checks of a window are told by the one that was there, in the order of the day', () => {
  const seen = checkedAt('2027-01-20T15:02:00Z', '2027-01-20T15:03:00Z', '2027-01-20T16:01:00Z');
  assert.equal(fastLine([changed('10:01', [TEN], [])], { seen }), 'Fast watching: 2 checks at 10 AM'); // entered in its minutes
  assert.equal(fastLine([changed('18:00', [{ start: '09:58', end: '10:15' }], [TEN])], { now: [{ start: '09:58', end: '10:15' }], seen }), 'Fast watching: 2 checks at 10 AM');
  assert.equal(fastLine([changed('18:00', [], [TEN])], { now: [ELEVEN], seen }), 'Fast watching: 2 checks at 10 AM · 1 check at 11 AM');
});

// While a login is out, a bot writes one event a minute, so the last few hundred cover some hours only.
test('the summary finds what was changed in the morning, however much was written since', () => {
  const store = createStore(seededDir('ts-digest-', { version: 2, pauses: [], restaurants: [QUILLFISH] }));
  for (const o of quiet) store.appendObservation(o);
  assert.match(digestFrom(store, NOW), /Quillfish NYC: .*\n  Fast watching: missed at 10 AM/);
  store.appendEvent(changed('10:20', [TEN], []));
  for (let m = 21; m < 720; m++) store.appendEvent({ at: new Date(Date.parse('2027-01-20T15:00:00Z') + m * 60_000).toISOString(), kind: 'logged_out', restaurant: 'quillfish' });
  assert.doesNotMatch(digestFrom(store, NOW), /missed/);
});

// The bot asks once a minute whether the summary is due. A clock and a notifier of its own, which takes it or not.
function evening({ from = '2027-01-21T02:59:00Z', takes = () => true, before = [] } = {}) { // 21:59 in New York
  const store = createStore(seededDir('ts-digest-', { version: 2, pauses: [], restaurants: [QUILLFISH] }));
  for (const e of before) store.appendEvent(e);
  let t = Date.parse(from);
  const sent = [];
  const start = () => createDailyDigest({ store, now: () => new Date(t), notifier: { send: async (kind, text) => { sent.push([new Date(t).toISOString().slice(11, 16), kind, text.split('\n')[0]]); return takes(sent.length) ? ['telegram'] : null; } } });
  const minutes = async (ask, n) => { for (let i = 0; i < n; i++) { await ask(); t += 60_000; } };
  return { store, sent, start, minutes };
}

test('the summary goes out once an evening, and is offered each minute until a channel has taken it', async () => {
  const { store, sent, start, minutes } = evening({ takes: n => n > 2 });
  await minutes(start(), 120);
  assert.deepEqual(sent, ['03:00', '03:01', '03:02'].map(at => [at, 'digest', '📊 Daily summary (last 24 hours)']));
  assert.deepEqual(store.readEvents(Infinity).map(e => [e.kind, e.sent]), [['digest', true]]);
  await minutes(start(), 24 * 60); // the next evening, after a restart in the night
  assert.deepEqual(sent.slice(3).map(([at]) => at), ['03:00']);
});

// A search that fails is written at every check, so a few hundred lines may cover less than the hour since the summary.
test('a restart in the evening sends no second summary, however much was written since the first', async () => {
  const written = [{ at: '2027-01-21T03:00:10Z', kind: 'digest', sent: true },
    ...Array.from({ length: 900 }, (_, i) => ({ at: new Date(Date.parse('2027-01-21T03:00:20Z') + i * 4_000).toISOString(), kind: 'list_error', restaurant: 'quillfish', http: 500 }))];
  const { sent, start, minutes } = evening({ from: '2027-01-21T04:05:00Z', before: written });
  await minutes(start(), 50);
  assert.deepEqual(sent, []);
});

test('a summary that takes long is not sent twice, and one that fails is tried again', async t => {
  t.mock.method(console, 'error', () => {});
  const { sent, start } = evening({ from: '2027-01-21T03:10:00Z', takes: n => { if (n === 1) throw new Error('no route'); return true; } });
  const ask = start();
  await Promise.all([ask(), ask()]);
  assert.equal(sent.length, 1);
  await Promise.all([ask(), ask()]);
  await ask();
  assert.equal(sent.length, 2);
});

// The bot pressed the final button and could not read the result: there may be no booking, so the summary says what Status says.
test('the digest does not call a booking booked that the bot is not sure of', () => {
  const unsure = { carbone: { booked: { ...states.carbone.booked, uncertain: true } } };
  const text = buildDigest({ now: NOW, rules, observations, events: [], states: unsure });
  assert.match(text, /^• Carbone: Check booking \(Wed 1\/27 7:00 PM\), resting meanwhile$/m);
  assert.doesNotMatch(text, /booked/);
});

// Most of a long list is switched off. The summary covers the restaurants switched on and counts the others in one line.
test('the digest leaves the switched-off restaurants out and counts them in one line', () => {
  const list = structuredClone(rules);
  list.restaurants[1].enabled = false;
  list.restaurants.push({ ...structuredClone(list.restaurants[2]), id: 'humm', name: 'HUMM', enabled: false });
  const text = buildDigest({ now: NOW, rules: list, observations, events: [], states });
  assert.match(text, /The Eighty Six: [\d,]+ checks/);
  assert.doesNotMatch(text, /Quillfish NYC|HUMM/);
  assert.match(text, /Carbone: booked, so resting/);
  assert.match(text, /2 restaurants are switched off and left out\./);
  assert.match(text, /Auto-book: The Eighty Six · /); // Quillfish NYC's auto rule is not shown while it is off
});

test('the digest shows tables found, DoorDash counts, refusals and restarts', () => {
  const seen = { date: '2027-01-27', time: '19:00', partySize: 2 };
  const obs = [
    ok('quillfish', '2027-01-20T20:00:00Z', { slots: [seen], counted: 1 }),
    ok('quillfish', '2027-01-20T20:02:00Z', { slots: [seen], counted: 1 }),
    ok('quillfish', '2027-01-20T20:04:00Z', { status: 'rate_limited', http: 429, counted: undefined }),
    ok('eightysix', '2027-01-20T20:00:00Z', { counted: 2 }),
  ];
  const events = [{ at: '2027-01-20T18:00:00.100Z', kind: 'loop_stalled', restaurant: 'quillfish' }, { at: '2027-01-20T18:00:00.200Z', kind: 'loop_stalled', restaurant: 'eightysix' }];
  const text = buildDigest({ now: NOW, rules, observations: obs, events, states: {} });
  assert.match(text, /Quillfish NYC: 3 checks, 1 table found, 1 error \(1 refusal by DoorDash\)/);
  assert.match(text, /The Eighty Six: 1 check, 0 tables \(DoorDash counted 2\)/);
  assert.match(text, /The bot found itself stuck and restarted 1 time\./);
});

test('a refusal is told under the name of the platform that refused', () => {
  const refusals = (id, ...statuses) => statuses.map(([status, http], i) => ok(id, new Date(Date.parse('2027-01-20T20:00:00Z') + i * 120_000).toISOString(), { status, http, counted: undefined }));
  const said = seen => buildDigest({ now: NOW, rules, observations: seen, events: [], states: {} }).split('\n').filter(l => /error/.test(l));
  assert.deepEqual(said([...refusals('carbone', ['rate_limited', 429]), ...refusals('quillfish', ['blocked', 403], ['error', 0])]),
    ['• Quillfish NYC: 2 checks, 0 tables, 2 errors (1 refusal by DoorDash)', '• Carbone: 1 check, 0 tables, 1 error (1 refusal by Resy)']);
  assert.deepEqual(said(refusals('carbone', ['blocked', 403], ['rate_limited', 429], ['error', 500])), ['• Carbone: 3 checks, 0 tables, 3 errors (2 refusals by Resy)']);
});

// The hours a restaurant was switched off or booked are no gap that the computer made: it is counted from its last switch-on,
// unlock or reset in the 24 hours. So the whole summary is what is said here, with no word of a gap or a missed window.
const summary = (...lines) => ['📊 Daily summary (last 24 hours)', ...lines, 'If this summary does not come around 10 PM each night, the bot has stopped.'].join('\n');
test('a restaurant switched on during the day is counted from then: no gap and no missed window before it', () => {
  const on = '2027-01-21T01:00:00Z'; // 20:00 ET on 1/20
  const text = buildDigest({ now: NOW, rules: { ...rules, restaurants: [rules.restaurants[0]] },
    observations: every2min('eightysix', on, '2027-01-21T03:00:00Z'), events: [{ at: on, kind: 'switched_on', restaurant: 'eightysix' }], states: {} });
  assert.equal(text, summary('• The Eighty Six: 60 checks, 0 tables (DoorDash counted 0 too)', 'Auto-book: The Eighty Six · through Sun 1/31, 7:00–8:00 PM'));
});

test('the day after an unlock, the hours it was booked are no gap', () => {
  const unlocked = '2027-01-20T05:00:30Z'; // 00:00:30 ET on 1/20
  const seen = every2min('carbone', '2027-01-20T05:01:00Z', '2027-01-21T03:00:00Z').map(({ counted, ...o }) => o); // only DoorDash counts tables of its own
  const text = buildDigest({ now: NOW, rules: { ...rules, restaurants: [rules.restaurants[2]] }, observations: seen,
    events: [{ at: unlocked, kind: 'booked_over', restaurant: 'carbone' }], states: {} });
  assert.equal(text, summary(`• Carbone: ${seen.length} checks, 0 tables`));
});

// What counts as watched goes by the restaurant's own interval. These two days are planned as the bot plans them (src/schedule.mjs): the next
// check comes by chance, from a fifth earlier (0) to a fifth later (1) than the interval says, and a check takes some seconds. asleep: when the
// computer slept, in New York's time.
function played({ everyMin, from = '07:00', to = '01:00', chance = () => 0.5, asleep = [], fastWindows = [] }) {
  const x = { ...rules.restaurants[2], schedule: { ...rules.restaurants[2].schedule, fastWindows, slow: { from, to, everyMin } } };
  const naps = asleep.map(nap => nap.map(local => zonedToDate(local).getTime()));
  const seen = [];
  for (let t = NOW.getTime() - 2 * 86_400_000; t < NOW.getTime();) {
    const nap = naps.find(([start, end]) => t >= start && t < end);
    if (nap) { t = nap[1]; continue; } // it wakes, and the wait is over
    const { mode, delayMs } = planTick(new Date(t), x.schedule, 31, chance, { allDates: true, slowMinMin: 1 });
    if (mode !== 'idle') seen.push(ok(x.id, new Date(t).toISOString(), { mode, counted: undefined }));
    t += delayMs + (mode === 'idle' ? 0 : 5_000);
  }
  const text = buildDigest({ now: NOW, rules: { ...rules, restaurants: [x] }, observations: seen, events: [], states: {} });
  assert.equal(/Unwatched time is when/.test(text), /Unwatched: /.test(text)); // the line that explains it comes with it, and only then
  return / {2}(.*Unwatched: .*)/.exec(text)?.[1] ?? 'always watched';
}

test('a computer that never slept is always watching, however seldom a restaurant is checked', () => {
  for (const everyMin of [1, 10, 13, 15, 20, 45, 60, 240]) {
    let odd = false;
    for (const [how, chance] of Object.entries({ early: () => 0, 'on time': () => 0.5, late: () => 1, 'early and late by turns': () => Number(odd = !odd) })) {
      assert.equal(played({ everyMin, chance }), 'always watched', `every ${everyMin} min, ${how}`);
      // The hours when it is not watched are no gap either, nor is the wait for the first check after them.
      assert.equal(played({ everyMin, chance, from: '11:00', to: '20:30' }), 'always watched', `every ${everyMin} min from 11:00 to 20:30, ${how}`);
    }
  }
});

test('a computer that slept is told with the usual ten minutes, and with a longer interval too', () => {
  const day = [['2027-01-20T13:00', '2027-01-20T17:00']];
  assert.equal(played({ everyMin: 10, asleep: day }), 'Unwatched: 3 h 52 min (longest 1:08–5:00 PM)');
  assert.equal(played({ everyMin: 1, asleep: day }), 'Unwatched: 3 h 45 min (longest 1:15–5:00 PM)');
  assert.equal(played({ everyMin: 20, asleep: day }), 'Unwatched: 3 h 51 min (longest 1:09–5:00 PM)');
  assert.equal(played({ everyMin: 60, asleep: day }), 'Unwatched: 3 h 44 min (longest 1:16–5:00 PM)');
  // Over the start of the watching, over the start of the 24 hours (the last check had begun at 21:48), and twice.
  assert.equal(played({ everyMin: 10, asleep: [['2027-01-20T05:00', '2027-01-20T09:30']] }), 'Unwatched: 2 h 30 min (longest 7:00–9:30 AM)');
  assert.equal(played({ everyMin: 10, asleep: [['2027-01-19T21:50', '2027-01-19T23:00']] }), 'Unwatched: 57 min (longest 10:03–11:00 PM)');
  assert.equal(played({ everyMin: 10, asleep: [['2027-01-20T08:00', '2027-01-20T09:00'], ['2027-01-20T16:00', '2027-01-20T20:00']] }), 'Unwatched: 4 h 45 min (longest 4:09–8:00 PM)');
  // A release it slept through is told as missed, also where a check covers the time.
  assert.equal(played({ everyMin: 60, asleep: day, fastWindows: [{ start: '13:58', end: '14:05' }] }), 'Fast watching: missed at 2 PM / Unwatched: 3 h 44 min (longest 1:16–5:00 PM)');
});

test('the digest explains unwatched time in the same words on every platform', () => {
  for (const platform of ['darwin', 'win32']) {
    const text = buildDigest({ now: NOW, rules, observations, events: [], states, host: hostFor(platform) });
    assert.match(text, /^Unwatched time is when the computer was off or asleep, or the bot was paused, resting or waiting for a login\.$/m, platform);
  }
});

test("in Tokyo the summary is due from 22:00 Tokyo time and covers Tokyo's day", t => {
  inZone(t, 'Asia/Tokyo');
  assert.equal(digestDue(at('2027-01-20T12:59:00Z'), '2027-01-19'), false);
  assert.equal(digestDue(at('2027-01-20T13:00:00Z'), '2027-01-19'), true);
  assert.equal(digestDue(at('2027-01-20T15:01:00Z'), '2027-01-20'), false);
  assert.equal(lastDigestDate([{ at: '2027-01-21T03:00:10Z', kind: 'digest', sent: true }]), '2027-01-21');
  // The file's New York fixture, moved 14 hours earlier, reads the same in Tokyo.
  const shift = o => ({ ...o, at: new Date(Date.parse(o.at) - 14 * 3_600_000).toISOString() });
  const text = buildDigest({ now: at('2027-01-20T13:00:00Z'), rules, observations: observations.map(shift), events: [], states });
  assert.match(text, /Fast watching: 6 checks at midnight · missed at 9 AM · 6 checks at 5 PM/);
  assert.match(text, /Fast watching: 22 checks at 10 AM/);
  assert.match(text, /Unwatched: 2 h 30 min \(longest 7:00–9:30 AM\)/);
});

test("on Sydney's switch days the summary still comes at 22:00", t => {
  inZone(t, 'Australia/Sydney');
  assert.equal(digestDue(at('2026-10-04T10:59:00Z'), '2026-10-03'), false);
  assert.equal(digestDue(at('2026-10-04T11:00:00Z'), '2026-10-03'), true); // 22:00 AEDT
  assert.equal(digestDue(at('2027-04-04T11:59:00Z'), '2027-04-03'), false);
  assert.equal(digestDue(at('2027-04-04T12:00:00Z'), '2027-04-03'), true); // 22:00 AEST
  assert.equal(digestDue(at('2027-04-04T14:00:00Z'), '2027-04-03'), false); // midnight: the next day
});

test('the summary of an empty list says so', () => {
  const text = buildDigest({ now: NOW, rules: { version: 2, pauses: [], restaurants: [] }, observations: [], events: [], states: {} });
  assert.ok(text.includes('No restaurants are on the list yet.'), text);
  assert.ok(!text.includes('switched off and left out'), text);
});
