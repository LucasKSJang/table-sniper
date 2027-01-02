import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFleet } from '../src/fleet.mjs';

function machine(id, answers = {}) {
  const cleared = [];
  return {
    cleared,
    status: () => ({ id, phase: 'watching' }),
    decide: holdId => answers[holdId] ?? 'unknown',
    clearBooked: () => { cleared.push(id); },
  };
}

test('a tap goes to the machine holding that hold id; an unknown id is unknown', () => {
  const f = createFleet([{ id: 'eightysix', machine: machine('eightysix', { h1: 'accepted' }) }, { id: 'carbone', machine: machine('carbone', { h2: 'accepted' }) }]);
  assert.equal(f.decide('h2', 'confirm'), 'accepted');
  assert.equal(f.decide('zzz', 'confirm'), 'unknown');
});

test('a tap on a hold that timed out is reported as expired', () => {
  const f = createFleet([{ id: 'eightysix', machine: machine('eightysix') }, { id: 'carbone', machine: machine('carbone', { h2: 'expired' }) }]);
  assert.equal(f.decide('h2', 'confirm'), 'expired');
});

// A restaurant taken out of rules.json while the bot runs must not take down the dashboard status and the
// Status reply for the others.
test('a restaurant that left the rules shows as removed instead of breaking everyone\'s status', () => {
  const gone = { ...machine('carbone'), status: () => { throw new Error('restaurant carbone is not in rules.json'); } };
  const f = createFleet([{ id: 'eightysix', machine: machine('eightysix') }, { id: 'carbone', machine: gone }]);
  const s = f.status();
  assert.deepEqual(s.map(x => [x.id, x.phase]), [['eightysix', 'watching'], ['carbone', 'removed']]);
  assert.equal(s[1].target, 'carbone');
});

test('status lists every restaurant, and clearBooked targets one by id', () => {
  const a = machine('eightysix');
  const b = machine('carbone');
  const f = createFleet([{ id: 'eightysix', machine: a }, { id: 'carbone', machine: b }]);
  assert.deepEqual(f.status().map(s => s.id), ['eightysix', 'carbone']);
  assert.deepEqual(f.ids(), ['eightysix', 'carbone']);
  assert.equal(f.clearBooked('carbone'), true);
  assert.equal(f.clearBooked('nope'), false);
  assert.deepEqual([a.cleared, b.cleared], [[], ['carbone']]);
});

// [I booked it] carries only the hold id, like the approval buttons.
test('[I booked it] goes to the machine that sent the hand-off', async () => {
  const asked = [];
  const withHandoff = (id, known) => ({ ...machine(id), handoffDone: async (holdId, booked) => { asked.push([id, holdId, booked]); return holdId === known ? 'accepted' : 'unknown'; } });
  const f = createFleet([{ id: 'eightysix', machine: withHandoff('eightysix', 'h1') }, { id: 'carbone', machine: withHandoff('carbone', 'h2') }]);
  assert.equal(await f.handoff('h2', true), 'accepted');
  assert.deepEqual(asked, [['eightysix', 'h2', true], ['carbone', 'h2', true]]);
  assert.equal(await f.handoff('zzz', false), 'unknown');
});

// The buttons under a link, and under the answer to them, name the restaurant.
test('[I booked it] under a link, and [Watch again], go to the restaurant they name and to no other', async () => {
  const asked = [];
  const withBooking = (id, answer) => ({ ...machine(id), bookedByHand: async slot => { asked.push([id, slot]); return answer; }, watchAgain: async at => { asked.push([id, at]); return answer; } });
  const f = createFleet([{ id: 'eightysix', machine: withBooking('eightysix', 'accepted') }, { id: 'carbone', machine: withBooking('carbone', 'locked') }]);
  const slot = { date: '2027-01-15', time: '19:30', partySize: 2 };
  assert.equal(await f.bookedByHand('carbone', slot), 'locked');
  assert.equal(await f.watchAgain('eightysix', '2027-01-01T12:00:00.000Z'), 'accepted');
  assert.deepEqual(asked, [['carbone', slot], ['eightysix', '2027-01-01T12:00:00.000Z']]);
  assert.equal(await f.bookedByHand('oresh', slot), 'unknown');
  assert.equal(await f.watchAgain('oresh', '2027-01-01T12:00:00.000Z'), 'unknown');
});

// A restaurant removed on the dashboard keeps its entry until its loop has ended, and the same one can be back on the list by
// then: what the old machine knows is not the new one's.
test('a restaurant just removed answers nothing while its loop ends', async () => {
  const knows = { status: () => ({ id: 'carbone', phase: 'booked' }), decide: () => 'accepted', handoffDone: async () => 'accepted', clearBooked: () => { throw new Error('asked'); },
    bookedByHand: async () => 'accepted', watchAgain: async () => 'accepted' };
  const removed = { id: 'carbone', store: { removed: AbortSignal.abort() }, machine: knows };
  const f = createFleet([removed, { id: 'eightysix', store: { removed: new AbortController().signal }, machine: { ...machine('eightysix'), handoffDone: async () => 'unknown' } }]);
  assert.deepEqual(f.status().map(s => s.id), ['eightysix']);
  assert.deepEqual(f.ids(), ['eightysix']);
  assert.equal(f.decide('h1', 'confirm'), 'unknown');
  assert.equal(await f.handoff('h1', true), 'unknown'); // "Nothing was recorded" in the chat, which is so
  assert.equal(f.clearBooked('carbone'), false);
  assert.equal(await f.bookedByHand('carbone', { date: '2027-01-15', time: '19:30', partySize: 2 }), 'unknown');
  assert.equal(await f.watchAgain('carbone', '2027-01-01T12:00:00.000Z'), 'unknown');
});
