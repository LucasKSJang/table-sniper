import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activePause } from '../src/rules.mjs';
import { pauseFor, resumeAll, pauseState, pauseText, resumeText } from '../src/pauses.mjs';

const at = iso => new Date(iso);

test('pauseFor matches the chat pauses', () => {
  const h = pauseFor('1h', at('2026-10-12T16:00:00Z'), 'dashboard', 'America/New_York');
  assert.deepEqual([h.from, h.to, h.source], ['2026-10-12T12:00', '2026-10-12T13:00', 'dashboard']);
  assert.match(h.id, /^p/);
  const before = pauseFor('7am', at('2026-10-12T09:00:00Z'), 'telegram', 'America/New_York'); // 05:00
  assert.deepEqual([before.from, before.to], ['2026-10-12T05:00', '2026-10-12T07:00']);
  const after = pauseFor('7am', at('2026-10-12T12:00:00Z'), 'telegram', 'America/New_York'); // 08:00
  assert.deepEqual([after.from, after.to], ['2026-10-12T08:00', '2026-10-13T07:00']);
  assert.equal(pauseFor('inf', at('2026-10-12T12:00:00Z'), 'telegram', 'America/New_York').to, null);
  assert.equal(pauseFor('week', at('2026-10-12T12:00:00Z'), 'telegram'), null);
});

test('resumeAll drops only the active pauses and counts them', () => {
  const rules = { version: 2, restaurants: [], pauses: [
    { id: 'p1', from: '2026-10-12T08:00', to: null, source: 'x' },
    { id: 'p2', from: '2026-10-12T08:00', to: '2026-10-12T09:00', source: 'x' },
    { id: 'p3', from: '2026-10-12T20:00', to: '2026-10-12T21:00', source: 'x' },
  ] };
  const r = resumeAll(rules, at('2026-10-12T14:00:00Z'), 'America/New_York'); // 10:00
  assert.equal(r.resumed, 1);
  assert.deepEqual(r.rules.pauses.map(p => p.id), ['p2', 'p3']);
  assert.equal(resumeAll({ ...rules, pauses: [] }, at('2026-10-12T14:00:00Z')).resumed, 0);
});

test('the words are the chat words', () => {
  assert.equal(pauseText({ to: '2026-10-12T13:00' }, 'America/New_York'), '⏸ Paused until Mon 10/12 1:00 PM (New York time).');
  assert.equal(pauseText({ to: null }), '⏸ Paused until you resume.');
  assert.equal(resumeText(2), '▶ Watching again.');
  assert.equal(resumeText(0), 'Nothing is paused right now.');
});

test('resumeAll clears exactly the pauses activePause treats as active', () => {
  const now = at('2026-10-12T14:00:00Z'); // 10:00 New York
  const pauses = [
    { id: 'now', from: '2026-10-12T08:00', to: '2026-10-12T11:00', source: 'x' },
    { id: 'open', from: '2026-10-12T08:00', to: null, source: 'x' },
    { id: 'future', from: '2026-10-12T12:00', to: null, source: 'x' },
    { id: 'ended', from: '2026-10-12T07:00', to: '2026-10-12T10:00', source: 'x' }, // ends exactly now: over
    { id: 'starts-now', from: '2026-10-12T10:00', to: '2026-10-12T10:30', source: 'x' },
  ];
  const cleared = pauses.filter(p => activePause({ pauses: [p] }, now)).map(p => p.id);
  assert.deepEqual(cleared, ['now', 'open', 'starts-now']);
  const r = resumeAll({ version: 2, restaurants: [], pauses }, now, 'America/New_York');
  assert.deepEqual(r.rules.pauses.map(p => p.id), ['future', 'ended']);
  assert.equal(r.resumed, cleared.length);
});

// The dashboard's button says Resume while the bot is paused, whatever number of pauses that takes, and turns back when the
// last of them ends.
test('pauseState says whether the bot is paused, and until when', () => {
  const now = at('2026-10-12T14:00:00Z'); // 10:00 in New York
  const of = (...pauses) => pauseState({ version: 2, restaurants: [], pauses: pauses.map(([from, to], i) => ({ id: `p${i}`, from: `2026-10-12T${from}`, to: to && `2026-10-12T${to}`, source: 'x' })) },
    now, 'America/New_York');
  assert.equal(of(), null);
  assert.equal(of(['08:00', '10:00'], ['10:01', null]), null); // one just over, one not begun
  assert.deepEqual(of(['10:00', '11:00']), { until: '2026-10-12T15:00:00.000Z' });
  assert.deepEqual(of(['08:00', null]), { until: null });
  assert.deepEqual(of(['08:00', '11:00'], ['09:00', '12:30'], ['09:30', '10:30']), { until: '2026-10-12T16:30:00.000Z' }); // three at once
  assert.deepEqual(of(['09:00', '11:00'], ['09:30', null]), { until: null });
  assert.deepEqual(of(['12:00', '13:00'], ['09:00', '11:00'], ['11:00', '12:00'], ['14:00', '15:00']), { until: '2026-10-12T17:00:00.000Z' }); // one goes on from another, up to a gap
  // The times are the bot zone's: 23:00 to 23:30 in Tokyo is 10:00 to 10:30 in New York.
  const tokyo = { version: 2, restaurants: [], pauses: [{ id: 'p', from: '2026-10-12T23:00', to: '2026-10-12T23:30', source: 'x' }] };
  assert.deepEqual([pauseState(tokyo, now, 'Asia/Tokyo'), pauseState(tokyo, now, 'America/New_York')], [{ until: '2026-10-12T14:30:00.000Z' }, null]);
});
