import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankSlots } from '../src/select.mjs';

const s = (date, time) => ({ date, time });

test('earliest date first, then closest to the preferred time, ties go to the earlier time', () => {
  const out = rankSlots([s('2026-10-20', '21:00'), s('2026-10-19', '22:15'), s('2026-10-20', '18:45'), s('2026-10-20', '19:15'), s('2026-10-20', '19:00')], '19:00');
  assert.deepEqual(out.map(x => `${x.date} ${x.time}`),
    ['2026-10-19 22:15', '2026-10-20 19:00', '2026-10-20 18:45', '2026-10-20 19:15', '2026-10-20 21:00']);
});

test('rankSlots does not mutate its input', () => {
  const a = [s('2026-10-20', '21:00'), s('2026-10-19', '19:00')];
  rankSlots(a, '19:00');
  assert.equal(a[0].time, '21:00');
});
