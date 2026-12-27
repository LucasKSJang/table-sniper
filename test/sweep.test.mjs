import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSweep } from '../src/sweep.mjs';
import { addDays } from '../src/time.mjs';

const MIN = 60_000;
const FIRST = '2026-10-12';
const daysFrom = (first, n) => Array.from({ length: n }, (_, i) => addDays(first, i));
const short = dates => dates.map(d => Number(d.slice(8))).join('+');

// Runs checks one after another: each takes `takes`, and the next begins when the sweep says. → what was read and when, in minutes
// from the start.
function run(sweep, { dates = daysFrom(FIRST, 15), everyMs = 10 * MIN, takes = 24_000, wants = () => true, until, from = 0 }) {
  const read = [];
  let at = from;
  while (at < until) {
    const days = sweep.next(dates, { perCheck: 2, wants, at });
    read.push([Number((at / MIN).toFixed(1)), short(days)]);
    at += takes;
    sweep.read({ at, everyMs });
    at += sweep.dueIn(at);
  }
  return read;
}

test('today and tomorrow come first, then the later dates two at a time, and after the last of them the pass rests', () => {
  assert.deepEqual(run(createSweep(), { until: 9 * MIN }), [
    [0, '12+13'], [0.4, '14+15'], [0.8, '16+17'], [1.2, '18+19'], [1.6, '20+21'], [2, '22+23'], [2.4, '24+25'], [2.8, '26'],
  ]);
});

test('today and tomorrow are due again after the interval, during the rest and in the middle of a pass', () => {
  // The first pass is over after 3.2 minutes and rests until 13.2. Today and tomorrow come at 10, 20 and 30 all the same.
  assert.deepEqual(run(createSweep(), { until: 21 * MIN }).slice(8), [
    [10, '12+13'], [13.2, '14+15'], [13.6, '16+17'], [14, '18+19'], [14.4, '20+21'], [14.8, '22+23'], [15.2, '24+25'], [15.6, '26'],
    [20, '12+13'],
  ]);
  // Where each check takes three minutes, as with several restaurants on, the pass goes on around them.
  assert.deepEqual(run(createSweep(), { takes: 3 * MIN, until: 27 * MIN }), [
    [0, '12+13'], [3, '14+15'], [6, '16+17'], [9, '18+19'], [12, '12+13'], [15, '20+21'], [18, '22+23'], [21, '24+25'], [24, '12+13'],
  ]);
});

test('with an interval shorter than a check, today and tomorrow take every other turn and no more', () => {
  assert.deepEqual(run(createSweep(), { everyMs: MIN, takes: 3 * MIN, until: 24 * MIN }).map(([, d]) => d),
    ['12+13', '14+15', '12+13', '16+17', '12+13', '18+19', '12+13', '20+21']);
});

test('a day that nobody wants gets no extra turns: it comes round with the later dates', () => {
  const wants = d => d !== '2026-10-12'; // today is not wanted
  assert.deepEqual(run(createSweep(), { dates: daysFrom(FIRST, 6), wants, until: 11 * MIN }),
    [[0, '13'], [0.4, '12+14'], [0.8, '15+16'], [1.2, '17'], [10, '13']]);
  // With neither of the two wanted, every date has the same turn, and the pass rests as a whole.
  assert.deepEqual(run(createSweep(), { dates: daysFrom(FIRST, 6), wants: d => d > '2026-10-14', until: 12 * MIN }),
    [[0, '12+13'], [0.4, '14+15'], [0.8, '16+17'], [11.2, '12+13'], [11.6, '14+15']]);
});

test('a restaurant that looks no further than tomorrow only has today and tomorrow', () => {
  assert.deepEqual(run(createSweep(), { dates: daysFrom(FIRST, 2), until: 25 * MIN }), [[0, '12+13'], [10, '12+13'], [20, '12+13']]);
  assert.deepEqual(run(createSweep(), { dates: daysFrom(FIRST, 1), until: 15 * MIN }), [[0, '12'], [10, '12']]);
});

test('dates that were given out and not read come again', () => {
  const sweep = createSweep();
  const dates = daysFrom(FIRST, 15);
  const next = at => short(sweep.next(dates, { perCheck: 2, wants: () => true, at }));
  assert.deepEqual([next(0), next(1), next(2)], ['12+13', '12+13', '12+13']);
  sweep.read({ at: 3, everyMs: 10 * MIN });
  assert.deepEqual([next(4), next(5)], ['14+15', '14+15']);
  sweep.read({ at: 6, everyMs: 10 * MIN });
  assert.equal(next(7), '16+17');
  // Later dates that a release window took the turn of come after today and tomorrow, if those are due by then.
  assert.equal(next(20 * MIN), '12+13');
  sweep.read({ at: 21 * MIN, everyMs: 10 * MIN });
  assert.equal(next(21 * MIN), '16+17');
});

// A check can come before its time, to read the login once more for example.
test('a check that comes while nothing is due reads today and tomorrow', () => {
  const sweep = createSweep();
  run(sweep, { until: 9 * MIN });
  assert.equal(short(sweep.next(daysFrom(FIRST, 15), { perCheck: 2, wants: () => true, at: 5 * MIN })), '12+13');
});

// Then a rest that was counted from the clock before would last for hours.
test('a clock that is set back ends every rest', () => {
  const sweep = createSweep();
  run(sweep, { from: 180 * MIN, until: 189 * MIN }); // the pass rests until 193.2, today and tomorrow until 190
  assert.deepEqual(run(sweep, { from: 5 * MIN, until: 6 * MIN }).map(([, d]) => d), ['12+13', '14+15', '16+17']);
  // Set back while a check of today and tomorrow is out, with the pass at rest.
  const during = createSweep();
  run(during, { from: 180 * MIN, until: 189 * MIN });
  during.next(daysFrom(FIRST, 15), { perCheck: 2, wants: () => true, at: 190 * MIN });
  during.read({ at: 5 * MIN, everyMs: 10 * MIN });
  assert.equal(during.dueIn(5 * MIN), 0);
});

test('the position is the date that comes next, so a start and midnight go on where the pass was', () => {
  const sweep = createSweep();
  run(sweep, { until: 1.5 * MIN }); // today, tomorrow and 10/14 to 10/19 are read
  assert.deepEqual(sweep.position(), { next: '2026-10-20' });
  const after = createSweep(sweep.position());
  assert.deepEqual(run(after, { until: 1.5 * MIN }).map(([, d]) => d), ['12+13', '20+21', '22+23', '24+25']);
  // The next day, today and tomorrow have moved on by one, and the pass goes on at the same date.
  assert.deepEqual(run(createSweep({ next: '2026-10-20' }), { dates: daysFrom('2026-10-13', 15), until: 1 * MIN }).map(([, d]) => d), ['13+14', '20+21', '22+23']);
  // Between two passes there is none.
  const rests = createSweep();
  run(rests, { until: 9 * MIN });
  assert.deepEqual(rests.position(), { next: null });
});

test('a saved position of the old form is understood, and one that says nothing starts the pass', () => {
  const second = saved => run(createSweep(saved), { until: 0.7 * MIN })[1][1];
  assert.equal(second({ day: '2026-10-12', next: 6 }), '18+19'); // until 2026-12: the first date, and how many were read
  assert.equal(second({ day: '2026-10-12', next: 0 }), '14+15');
  assert.equal(second({ day: '2026-10-12', next: 16 }), '14+15'); // that pass was over
  assert.equal(second({ next: '2026-10-13' }), '14+15'); // it has become tomorrow
  for (const saved of [undefined, null, {}, { next: null }, { next: 'soon' }, { next: 7 }, { day: 'x', next: 2 }, 'x']) assert.equal(second(saved), '14+15', JSON.stringify(saved));
});

test('switched on again, today and tomorrow are due at once, and the pass goes on where it was', () => {
  const sweep = createSweep();
  run(sweep, { until: 1.5 * MIN });
  sweep.restart();
  assert.deepEqual(run(sweep, { from: 2 * MIN, until: 2.5 * MIN }).map(([, d]) => d), ['12+13', '20+21']);
});
