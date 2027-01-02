import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { autoRulesLeft } from '../src/rules.mjs';
import * as board from '../src/dashboard/board.mjs';
import {
  modeOf, modeChange, testModeChange, ruleChange, forgetQuestion, removeQuestion, ticketsFrom, tickerLines, weekBars, offlineLine, footerLine,
} from '../src/dashboard/board.mjs';

const TODAY = '2026-12-21';
const NOW = Date.parse('2026-12-21T18:00:00Z');
const auto = (id, dateTo) => ({ id, type: 'auto', dateFrom: '2026-12-01', dateTo, timeFrom: '19:00', timeTo: '20:00' });
const skip = { id: 'skip', type: 'exclude', dateFrom: '2026-12-30', dateTo: '2026-12-30' };
const R = (extra = {}) => ({ id: 'oresh', name: 'Oresh', linkOnly: false, testMode: true, rules: [], ...extra });
const slot = (extra = {}) => ({ date: '2026-12-25', time: '19:00', partySize: 2, ...extra });
const ago = ms => new Date(NOW - ms).toISOString();
const HOUR = 3_600_000;

test('board.mjs is a plain browser module', () => {
  const src = fs.readFileSync(new URL('../src/dashboard/board.mjs', import.meta.url), 'utf8');
  const code = src.replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /^\s*import\s|\bimport\(|\brequire\(|\bprocess\.|\bBuffer\b/m);
  assert.doesNotMatch(code, /new Date\(\s*(`|[a-z]+\.(date|time)\b)/i); // slot strings never go through the browser's zone
});

test('modeOf agrees with autoRulesLeft', () => {
  const cases = [
    R(), R({ rules: [skip] }), R({ rules: [auto('a', '2026-12-20')] }), R({ rules: [auto('a', TODAY)] }),
    R({ rules: [auto('a', '2027-01-05'), skip] }), R({ linkOnly: true, rules: [auto('a', '2027-01-05')] }),
    R({ linkOnly: true }), { id: 'x' },
  ];
  for (const x of cases) {
    assert.equal(modeOf(x, TODAY) === 'book', autoRulesLeft(x, TODAY) && !x.linkOnly, JSON.stringify(x));
    if (x.linkOnly) assert.equal(modeOf(x, TODAY), 'links');
  }
  assert.equal(modeOf(R(), TODAY), 'hold');
});

test('leaving book asks before deleting auto rules', () => {
  const old = auto('old', '2026-12-10');
  const x = R({ rules: [old, auto('a1', '2027-01-05'), auto('a2', '2026-12-28'), skip] });
  const c = modeChange(x, 'hold', TODAY);
  assert.deepEqual(c.patch.rules, [old, skip]);
  assert.equal(c.patch.linkOnly, false);
  assert.equal(c.confirm, 'This deletes the 2 auto-book rules of Oresh. Delete them?');
  const one = modeChange(R({ rules: [auto('a1', '2027-01-05')] }), 'hold', TODAY);
  assert.equal(one.confirm, 'This deletes the 1 auto-book rule of Oresh. Delete it?');
  assert.deepEqual(modeChange(R({ rules: [skip] }), 'hold', TODAY), { patch: { linkOnly: false } });
  assert.deepEqual(modeChange(R(), 'links', TODAY), { patch: { linkOnly: true } });
});

test('book without a rule opens the rule form and patches nothing', () => {
  assert.deepEqual(modeChange(R({ rules: [skip] }), 'book', TODAY), { openRuleForm: true });
  assert.deepEqual(modeChange(R({ linkOnly: true, testMode: true, rules: [auto('a', '2027-01-05')] }), 'book', TODAY), { patch: { linkOnly: false } });
});

test('book under an existing auto rule asks first when test mode is off', () => {
  const one = modeChange(R({ linkOnly: true, testMode: false, rules: [auto('a', '2027-01-05')] }), 'book', TODAY);
  assert.deepEqual(one, {
    patch: { linkOnly: false },
    confirm: 'With test mode off, the bot books and pays without asking when a table at Oresh matches your auto-book rule. Switch to Book under my rule?',
  });
  const two = modeChange(R({ linkOnly: true, testMode: false, rules: [auto('a', '2027-01-05'), auto('b', TODAY), auto('old', '2026-12-01')] }), 'book', TODAY);
  assert.equal(two.confirm, 'With test mode off, the bot books and pays without asking when a table at Oresh matches any of your 2 auto-book rules. Switch to Book under my rule?');
  assert.deepEqual(two.patch, { linkOnly: false });
});

test('switching test mode off asks first; on does not', () => {
  assert.deepEqual(testModeChange(R(), true, TODAY), { patch: { testMode: true } });
  const presses = { patch: { testMode: false }, confirm: 'With test mode off, the bot presses the final reservation button for real. Turn it off for Oresh?' };
  assert.deepEqual(testModeChange(R(), false, TODAY), presses);
  // With a rule that books by itself from then on, the question says so. Not on links only, nor for a rule that books nothing.
  const [rule, other] = [auto('a', TODAY), auto('b', '2027-01-05')];
  const books = which => ({ patch: { testMode: false }, confirm: `With test mode off, the bot books and pays without asking when a table at Oresh matches ${which}. Turn test mode off?` });
  assert.deepEqual(testModeChange(R({ rules: [rule] }), false, TODAY), books('your auto-book rule'));
  assert.deepEqual(testModeChange(R({ rules: [rule, skip, other] }), false, TODAY), books('any of your 2 auto-book rules'));
  assert.deepEqual(testModeChange(R({ rules: [rule], linkOnly: true }), false, TODAY), presses);
  assert.deepEqual(testModeChange(R({ rules: [skip, auto('old', '2026-12-20')] }), false, TODAY), presses);
  assert.deepEqual(testModeChange(R({ rules: [rule] }), true, TODAY), { patch: { testMode: true } });
});

test('a new auto rule asks first only where the bot then books by itself, and elsewhere says what it waits for', () => {
  const week = { ...auto('n', '2027-01-05'), dateFrom: '2026-12-28' };
  const day = { ...week, dateTo: '2026-12-28', timeFrom: null, timeTo: null };
  const real = R({ testMode: false });
  const says = when => ({ confirm: `Once this rule is added, the bot books and pays for tables at Oresh ${when} without asking. Add it?`,
    done: `The rule is saved. The bot books and pays for tables at Oresh ${when} without asking.` });
  assert.deepEqual(ruleChange(real, week, TODAY), says('from Mon, Dec 28 to Tue, Jan 5 between 7:00 PM and 8:00 PM'));
  assert.deepEqual(ruleChange(real, day, TODAY), says('on Mon, Dec 28'));
  assert.deepEqual(ruleChange(real, { ...day, dateFrom: TODAY, dateTo: TODAY }, TODAY), says('on Mon, Dec 21')); // it still can
  assert.equal(ruleChange({ ...real, enabled: false }, day, TODAY).done, 'The rule is saved. The bot books and pays for tables at Oresh on Mon, Dec 28 without asking once it is on.');
  const links = { done: 'The rule is saved. It starts to work when you switch Oresh to Book under my rule.' };
  assert.deepEqual(ruleChange({ ...real, linkOnly: true }, week, TODAY), links);
  assert.deepEqual(ruleChange(R({ linkOnly: true }), week, TODAY), links); // in test mode as well: links only comes first
  assert.deepEqual(ruleChange(R(), week, TODAY), { done: 'The rule is saved. Test mode is on, so the bot stops just before the final button.' });
  // An exclude rule asks nothing, and says which tables are left out. A rule of either kind whose days are over does nothing.
  for (const x of [real, R(), R({ linkOnly: true })]) {
    const saved = (rule, more) => ruleChange(x, { ...rule, ...more }, TODAY);
    assert.deepEqual(saved(skip), { done: 'The rule is saved. The bot leaves out tables at Oresh on Wed, Dec 30.' });
    assert.deepEqual(saved(skip, { dateFrom: '2026-12-27', dateTo: '2027-03-31' }), { done: 'The rule is saved. The bot leaves out tables at Oresh from Sun, Dec 27 to Wed, Mar 31.' });
    assert.deepEqual(saved(skip, { timeFrom: '12:00', timeTo: '17:30' }), { done: 'The rule is saved. The bot leaves out tables at Oresh on Wed, Dec 30 between 12:00 PM and 5:30 PM.' });
    for (const rule of [skip, week]) assert.deepEqual(saved(rule, { dateFrom: '2026-12-19', dateTo: '2026-12-20' }), { done: 'The rule is saved, but its days are over.' });
  }
});

// A double click on Add asked for the same rule twice.
test('a rule equal to one that is there already is not added again, which is said with what it waits for', () => {
  const rule = { ...auto('n', '2027-01-05'), dateFrom: '2026-12-28', timeFrom: '18:00', timeTo: '21:00', maxChargeUsd: 50, note: 'A note' };
  const change = (more, x = {}) => { const r = { ...rule, id: 'm', ...more }; return ruleChange(R({ rules: [skip, rule, r], ...x }), r, TODAY); };
  const there = "This restaurant already has that rule, so it wasn't added again.";
  assert.deepEqual(change({}, { testMode: false }), { already: true, done: there });
  assert.deepEqual(change({}), { already: true, done: `${there} Test mode is on, so the bot stops just before the final button.` });
  assert.deepEqual(change({}, { linkOnly: true }), { already: true, done: `${there} It starts to work when you switch Oresh to Book under my rule.` });
  const none = { ...skip, id: 's2' };
  assert.deepEqual(ruleChange(R({ rules: [skip, none] }), none, TODAY), { already: true, done: there }); // an exclude rule waits for nothing
  // Whatever a person enters makes it another rule.
  for (const more of [{ type: 'exclude' }, { dateFrom: '2026-12-29' }, { dateTo: '2027-01-06' }, { timeFrom: '18:15' }, { timeTo: '21:15' }, { timeFrom: null, timeTo: null },
    { maxChargeUsd: 0 }, { maxChargeUsd: null }, { note: '' }]) assert.equal(change(more).already, undefined, JSON.stringify(more));
});

// The restaurant is watched again at once, and a rule that is still there books again without a question.
test('the question before a booking is forgotten warns where the bot would then book by itself', () => {
  const asks = more => forgetQuestion(R(more), 'Resy', TODAY);
  const rests = "The bot forgets this booking and watches Oresh for tables again. The reservation itself stays as it is, so cancel that at Resy if you don't want it. Forget it?";
  const rules = [skip, auto('a', TODAY)];
  assert.equal(asks({ rules, testMode: false }),
    rests.replace(' Forget it?', ' An auto-book rule still covers days to come, so the bot may then book another table by itself. Forget it?'));
  for (const more of [{ testMode: false }, { rules }, { rules, testMode: false, linkOnly: true }, { rules: [skip, auto('old', '2026-12-20')], testMode: false }]) {
    assert.equal(asks(more), rests, JSON.stringify(more));
  }
  // Switched off, it is watched, and booked, only once it is on.
  const off = rests.replace('for tables again.', 'for tables again once it is on.');
  assert.equal(asks({ enabled: false }), off);
  assert.equal(asks({ enabled: false, rules, testMode: false }),
    off.replace(' Forget it?', ' An auto-book rule still covers days to come, so the bot may book another table by itself once Oresh is on. Forget it?'));
});

// While one DoorDash restaurant is booked, the rules of all the others ask first (othersBooked in main.mjs). As soon as it is
// forgotten they book by themselves again, which the person has to hear.
test('the question names the other DoorDash restaurants whose rules then book by themselves again', () => {
  const rules = [auto('a', TODAY)];
  const other = (name, more = {}) => ({ id: name.toLowerCase(), name, platform: 'doordash', enabled: true, linkOnly: false, testMode: false, rules, booked: false, ...more });
  const asks = (others, more = {}) => {
    const text = forgetQuestion(R({ platform: 'doordash', enabled: true, ...more }), 'DoorDash', TODAY, others);
    return /if you don't want it\. (.*?) ?Forget it\?$/.exec(text)[1];
  };
  const theirs = names => `The auto-book rules at ${names} then book by themselves again.`;
  assert.equal(asks([other('Alma')]), theirs('Alma'));
  assert.equal(asks([other('Alma'), other('Bar'), other('Cena')]), theirs('Alma, Bar and Cena'));
  assert.equal(asks([other('Alma')], { enabled: false }), theirs('Alma')); // its booking counted for them all the same
  assert.equal(asks([other('Alma')], { rules, testMode: false }),
    `An auto-book rule still covers days to come, so the bot may then book another table by itself. ${theirs('Alma')}`);
  for (const more of [{ enabled: false }, { testMode: true }, { linkOnly: true }, { rules: [] }, { rules: [auto('old', '2026-12-20')] }, { platform: 'resy' }]) {
    assert.equal(asks([other('Alma', more), other('Bar')]), theirs('Bar'), JSON.stringify(more));
  }
  // A second booking in the group keeps every rule of it asking, its own included; one on Resy keeps none.
  for (const more of [{ booked: true }, { booked: true, enabled: false }]) assert.equal(asks([other('Alma'), other('Bar', more)], { rules, testMode: false }), '');
  assert.equal(asks([other('Alma'), other('Bar', { platform: 'resy', booked: true })]), theirs('Alma'));
  assert.equal(asks([other('Alma')], { platform: 'resy' }), ''); // Resy restaurants wait for none
  // A restaurant taken off the list takes its booking with it.
  const removes = (booked, others, more = {}) => removeQuestion(R({ platform: 'doordash', enabled: false, booked, ...more }), TODAY, others);
  const plain = 'Remove Oresh from the list? Its wanted times and rules go with it, and so does any booking the bot has recorded. A reservation you have at the restaurant stays.';
  assert.equal(removes(true, [other('Alma')]), plain.replace(' A reservation', ` ${theirs('Alma')} A reservation`));
  assert.equal(removes(true, [other('Alma')], { rules, testMode: false }), removes(true, [other('Alma')])); // its own rules go as well
  for (const text of [removes(false, [other('Alma')]), removes(true, [other('Alma'), other('Bar', { booked: true })]), removes(true, [other('Alma')], { platform: 'resy' })]) assert.equal(text, plain);
});

const status = (extra = {}) => ({ id: 'oresh', name: 'Oresh', awaiting: null, handoffs: [], hold: null, booked: null, ...extra });

test('ticketsFrom drops an expired hold and caps at four', () => {
  const live = { holdId: 'h1', slot: slot(), deadline: new Date(NOW + 60_000).toISOString(), choices: [] };
  const gone = { holdId: 'h2', slot: slot(), deadline: new Date(NOW - 1).toISOString(), choices: [] };
  assert.equal(ticketsFrom([status({ awaiting: gone })], [], NOW).length, 0);
  const held = ticketsFrom([status({ awaiting: live })], [], NOW);
  assert.deepEqual(held.map(t => [t.kind, t.holdId, t.name, t.date, t.time, t.party]), [['held', 'h1', 'Oresh', '2026-12-25', '19:00', 2]]);
  const events = Array.from({ length: 6 }, (_, i) => ({ at: ago((i + 1) * HOUR), kind: 'slot_alert', restaurant: 'oresh', slot: slot({ time: `${12 + i}:00` }) }));
  const many = ticketsFrom([status({ awaiting: live })], events, NOW);
  assert.equal(many.length, 4);
  assert.equal(many[0].kind, 'held');
  assert.deepEqual(many.slice(1).map(t => t.time), ['12:00', '13:00', '14:00']);
});

test('a hold the bot is booking by itself makes no held ticket', () => {
  assert.equal(ticketsFrom([status({ hold: { id: 'h9', slot: slot() }, awaiting: null })], [], NOW).length, 0);
});

test('each hand-off asks whether it was booked', () => {
  const h = [{ holdId: 'a', slot: slot(), at: ago(1000) }, { holdId: 'b', slot: slot({ time: '20:00' }), at: ago(2000) }];
  const t = ticketsFrom([status({ handoffs: h })], [], NOW);
  assert.deepEqual(t.map(x => [x.kind, x.holdId, x.time]), [['asked', 'a', '19:00'], ['asked', 'b', '20:00']]);
});

// The hold that lapses first comes first, so the cap of four never drops it.
test('holds come soonest deadline first, then the hand-offs, and the cap keeps the holds that lapse first', () => {
  const hold = (id, holdId, inMs) => status({ id, name: id, awaiting: { holdId, slot: slot(), deadline: new Date(NOW + inMs).toISOString(), choices: [] } });
  const handoff = status({ id: 'carbone', name: 'carbone', handoffs: [{ holdId: 'a', slot: slot(), at: ago(1000) }] });
  const two = ticketsFrom([hold('late', 'h1', 120_000), handoff, hold('soon', 'h2', 60_000)], [], NOW);
  assert.deepEqual(two.map(t => [t.kind, t.holdId]), [['held', 'h2'], ['held', 'h1'], ['asked', 'a']]);
  const five = [300_000, 60_000, 240_000, 120_000, 180_000].map((ms, i) => hold(`r${i}`, `h${i}`, ms));
  assert.deepEqual(ticketsFrom(five, [], NOW).map(t => t.holdId), ['h1', 'h3', 'h4', 'h2']); // the one lapsing last waits
  // The page asks for all of them: it cuts to four itself, after its front rule.
  assert.deepEqual(ticketsFrom(five, [], NOW, Infinity).map(t => t.holdId), ['h1', 'h3', 'h4', 'h2', 'h0']);
});

test('held and asked come before newer found and sent tickets', () => {
  const h = [{ holdId: 'a', slot: slot(), at: ago(5 * HOUR) }];
  const ev = [{ at: ago(1000), kind: 'slot_found', restaurant: 'oresh', slot: slot({ time: '20:00' }), mode: 'hold' }];
  assert.deepEqual(ticketsFrom([status({ handoffs: h })], ev, NOW).map(t => t.kind), ['asked', 'found']);
});

test('tickets come from the right events', () => {
  const ev = [
    { at: ago(1 * HOUR), kind: 'slot_alert', restaurant: 'oresh', slot: slot() },
    { at: ago(2 * HOUR), kind: 'day_open', restaurant: 'oresh', date: '2026-12-26', partySizes: [4, 2] },
    { at: ago(3 * HOUR), kind: 'slot_found', restaurant: 'oresh', slot: slot({ time: '20:00' }), mode: 'book' },
    { at: ago(25 * HOUR), kind: 'slot_alert', restaurant: 'oresh', slot: slot({ time: '21:00' }) },
    { at: ago(1000), kind: 'tick_error', restaurant: 'oresh' },
  ];
  const t = ticketsFrom([status()], ev, NOW);
  assert.deepEqual(t.map(x => [x.kind, x.date, x.time, x.party]), [
    ['sent', '2026-12-25', '19:00', 2], ['sent', '2026-12-26', null, 4], ['found', '2026-12-25', '20:00', 2],
  ]);
  assert.equal(t[0].link, undefined);
  assert.equal(t[0].restaurantId, 'oresh');
});

test('a Resy table waits for an answer until its time is up, also in a status that was read a while ago', () => {
  const s = { platform: 'resy', phase: 'holding', awaiting: { deadline: new Date(NOW).toISOString() } };
  assert.deepEqual([board.phaseWord(s, NOW - 1), board.phaseWord(s, NOW), board.phaseWord(s)], ['Waiting', 'Working on it', 'Waiting']);
});

test('booked comes from status.booked, and says when the bot is not sure of it', () => {
  const b = { at: ago(HOUR), slot: slot(), reservationId: null, via: 'confirm' };
  const t = ticketsFrom([status({ booked: b })], [], NOW);
  assert.deepEqual(t.map(x => [x.kind, x.name, x.date, x.time, x.party, x.uncertain]), [['booked', 'Oresh', '2026-12-25', '19:00', 2, false]]);
  assert.equal(ticketsFrom([status({ booked: { ...b, uncertain: true, reason: 'no answer' } })], [], NOW)[0].uncertain, true);
});

// Without this, a booking would stay on the pile after its date.
test('a booked, found or sent table leaves the pile once its date has passed, and one that waits for an answer never does', () => {
  const old = slot({ date: '2026-12-20' });
  const kinds = (day, extra = {}) => {
    const s = slot({ date: day, ...extra });
    return ticketsFrom([
      status({ id: 'h', awaiting: { holdId: 'h1', slot: s, deadline: new Date(NOW + 60_000).toISOString(), choices: [] } }),
      status({ id: 'a', handoffs: [{ holdId: 'h2', slot: s, at: ago(1000) }] }),
      status({ id: 'b', booked: { at: ago(HOUR), slot: s, reservationId: null, via: 'confirm' } }),
    ], [
      { at: ago(2000), kind: 'slot_found', restaurant: 'f', slot: s, mode: 'hold' },
      { at: ago(3000), kind: 'slot_alert', restaurant: 's', slot: s },
      { at: ago(4000), kind: 'day_open', restaurant: 'd', date: day, partySizes: [2] },
    ], NOW, Infinity, TODAY).map(t => t.restaurantId).sort().join('');
  };
  assert.equal(kinds('2026-12-20'), 'ah');
  assert.equal(kinds(TODAY), 'abdfhs');
  assert.equal(kinds('2026-12-22'), 'abdfhs');
  assert.equal(kinds(undefined), 'abdfhs'); // no date: nothing says it has passed
  // It is gone before the cut to four, so it takes nobody's place.
  const booked = (id, s) => status({ id, booked: { at: ago(HOUR), slot: s, reservationId: null, via: 'confirm' } });
  assert.deepEqual(ticketsFrom([booked('x', old), ...['p', 'q', 'r', 't'].map(id => booked(id, slot()))], [], NOW, 4, TODAY).map(t => t.restaurantId), ['p', 'q', 'r', 't']);
});

test('names come from the statuses; a restaurant no longer listed falls back to its id', () => {
  const ev = [{ at: ago(HOUR), kind: 'slot_alert', restaurant: 'oresh', slot: slot() }, { at: ago(2 * HOUR), kind: 'slot_alert', restaurant: 'gone', slot: slot() }];
  assert.deepEqual(ticketsFrom([status()], ev, NOW).map(t => t.name), ['Oresh', 'gone']);
  // Names from elsewhere (the rules) stand in for a status that is not there, and never over one that is.
  assert.deepEqual(ticketsFrom([status()], ev, NOW, 4, null, { gone: 'Carbone', oresh: 'Another' }).map(t => t.name), ['Oresh', 'Carbone']);
});

test('tickerLines hides the noisy kinds', () => {
  const ev = [
    { at: ago(9000), kind: 'tick_error', restaurant: 'oresh' },
    { at: ago(8000), kind: 'list_error', restaurant: 'oresh' },
    { at: ago(7000), kind: 'session_check_failed', restaurant: 'oresh' },
    { at: ago(6000), kind: 'slot_alert', restaurant: 'oresh', slot: slot() },
    { at: ago(5000), kind: 'logged_out', restaurant: 'oresh' },
    { at: ago(4000), kind: 'challenge', restaurant: 'oresh' },
    { at: ago(3000), kind: 'blocked', restaurant: 'oresh' },
    { at: ago(2000), kind: 'held', restaurant: 'oresh', slot: slot() },
    { at: ago(1000), kind: 'booked', restaurant: 'oresh', slot: slot() },
  ];
  const lines = tickerLines(ev, NOW, { oresh: 'Oresh' });
  assert.equal(lines.length, 6);
  for (const l of lines) { assert.match(l, /Oresh/); assert.match(l, /\.$/); }
  assert.match(lines[0], /^A table is booked/);
});

test('tickerLines names restaurants from the map, else by id; day_open mentions the date', () => {
  const ev = [{ at: ago(1000), kind: 'day_open', restaurant: 'carbone', date: '2026-12-26', partySizes: [2] }];
  assert.match(tickerLines(ev, NOW, { carbone: 'Carbone' })[0], /Carbone.*Sat Dec 26/);
  assert.match(tickerLines(ev, NOW)[0], /carbone/);
});

// The restaurant's name leads, so the page draws each line's name apart from the rest.
test('tickerItems gives each line in three parts, with the name in its own place whatever it is', () => {
  const kinds = ['slot_alert', 'day_open', 'held', 'handoff', 'booked', 'booking_uncertain', 'logged_out', 'challenge', 'blocked', 'rate_limited'];
  const ev = kinds.map((kind, i) => ({ at: ago((i + 1) * 1000), kind, restaurant: 'oresh', slot: slot(), date: '2026-12-26', partySizes: [2] }));
  ev.push({ at: ago(500), kind: 'tick_error', restaurant: 'oresh' });
  // Where each line is cut, told by a name found nowhere else in it.
  const cuts = board.tickerItems(ev, NOW, { oresh: '@@' });
  assert.equal(cuts.length, kinds.length);
  for (const name of ['Oresh', 'Table', 'A', 'table', '']) {
    const items = board.tickerItems(ev, NOW, { oresh: name });
    assert.deepEqual(items.map(x => x.before + x.name + x.after), tickerLines(ev, NOW, { oresh: name }), name);
    assert.deepEqual(items, cuts.map(x => ({ ...x, name })), name);
  }
  assert.deepEqual(cuts.map(x => x.before + x.after).filter(l => l.includes('@@')), []);
  assert.deepEqual(board.tickerItems(ev.slice(0, 1), NOW, { oresh: 'A' }), [
    { before: 'A table opened at ', name: 'A', after: ', and a link was sent: Fri Dec 25 at 7:00 PM for 2.' }]);
  assert.deepEqual(board.tickerItems(ev.slice(1, 2), NOW, { oresh: 'Table' }), [
    { before: '', name: 'Table', after: ' has tables open on Sat Dec 26, and a link was sent.' }]);
  assert.equal(board.tickerItems(ev.slice(0, 1), NOW)[0].name, 'oresh'); // an unknown restaurant goes by its id
  assert.deepEqual(board.tickerItems([], NOW), []);
});

test('weekBars always has seven dates', () => {
  const bars = weekBars([{ date: '2026-12-19', count: 3 }, { date: '2026-12-20', count: 1 }, { date: '2026-12-21', count: 5 }], TODAY);
  assert.deepEqual(bars, [
    { date: '2026-12-15', count: 0 }, { date: '2026-12-16', count: 0 }, { date: '2026-12-17', count: 0 }, { date: '2026-12-18', count: 0 },
    { date: '2026-12-19', count: 3 }, { date: '2026-12-20', count: 1 }, { date: '2026-12-21', count: 5 },
  ]);
  assert.equal(weekBars([], '2027-03-02')[0].date, '2027-02-24');
});

test('offlineLine waits for three missed polls', () => {
  assert.equal(offlineLine(0, 14_999), null);
  assert.equal(offlineLine(0, 15_000), "The bot isn't answering. This page reconnects by itself.");
});

test('footerLine names where alerts go', () => {
  const base = 'table-sniper runs on your own computer.';
  assert.equal(footerLine([]), `${base} No alert app is set up yet, so alerts only print in the bot's window. To add one, start the setup again, as the setup guide explains.`);
  assert.equal(footerLine(['Telegram']), `${base} Alerts go to Telegram.`);
  assert.equal(footerLine(['Telegram', 'Discord']), `${base} Alerts go to Telegram and Discord.`);
  assert.equal(footerLine(['Telegram', 'Discord', 'ntfy']), `${base} Alerts go to Telegram, Discord and ntfy.`);
});

test('held tickets carry the choices the hold offers', () => {
  const aw = { holdId: 'h1', slot: slot(), deadline: new Date(NOW + 60_000).toISOString(), choices: ['confirm', 'cancel'] };
  assert.deepEqual(ticketsFrom([status({ awaiting: aw })], [], NOW)[0].choices, ['confirm', 'cancel']);
});

test('sixty logged_out events give one ticker line', () => {
  const ev = Array.from({ length: 60 }, (_, i) => ({ at: ago(i * 60_000), kind: 'logged_out', restaurant: 'oresh' }));
  assert.equal(tickerLines(ev, NOW, { oresh: 'Oresh' }).length, 1);
  const two = [...ev, { at: ago(0), kind: 'logged_out', restaurant: 'carbone' }];
  assert.equal(tickerLines(two, NOW).length, 2);
});

test('of the events that tell the same only the newest is news: about one table, one day or one restaurant', () => {
  const tells = (minutes, kind, more = {}) => ({ at: ago(minutes * 60_000), kind, restaurant: 'oresh', ...more });
  const day = (minutes, date) => tells(minutes, 'day_open', { date, partySizes: [2, 4] });
  const kept = [tells(8, 'slot_alert', { slot: slot() }), tells(7, 'slot_alert', { slot: slot({ time: '20:00' }) }), tells(6, 'slot_found', { slot: slot() }), day(5, '2026-12-26'), day(4, '2026-12-27'),
    tells(3, 'list_error', { http: 500 }), tells(2, 'list_error', { restaurant: 'carbone' }), tells(1, 'rules_changed', { restaurant: undefined })];
  const older = [tells(20, 'slot_alert', { slot: slot() }), day(19, '2026-12-27'), tells(18, 'list_error', { http: 502 }), day(17, '2026-12-26')];
  assert.deepEqual(board.newsOf([...older, ...kept], 50), kept);
  assert.deepEqual(board.newsOf([...older, ...kept], 3), kept.slice(-3));
  assert.deepEqual(board.newsOf([], 50), []);
});

test('once a login is back, the strip asks nobody to log in any more', () => {
  const out = { at: ago(3 * HOUR), kind: 'logged_out', restaurant: 'oresh' };
  const back = { at: ago(2 * HOUR), kind: 'logged_in', restaurant: 'oresh' };
  assert.equal(tickerLines([out], NOW).length, 1);
  assert.deepEqual(tickerLines([out, back], NOW), []);
  assert.equal(tickerLines([out, { ...back, restaurant: 'carbone' }], NOW).length, 1); // another one's
  assert.equal(tickerLines([out, back, { ...out, at: ago(HOUR) }], NOW).length, 1); // out again
});

// A refusal from days ago still made the strip say that the bot is resting.
test('the strip holds the last day only, as the tickets do', () => {
  const refused = ms => ({ at: ago(ms), kind: 'rate_limited', restaurant: 'oresh' });
  assert.equal(tickerLines([refused(24 * HOUR - 1)], NOW).length, 1);
  assert.deepEqual(tickerLines([refused(8 * 24 * HOUR), refused(24 * HOUR), { ...refused(0), at: 'no time' }], NOW), []);
  assert.equal(ticketsFrom([], [{ at: ago(24 * HOUR), kind: 'slot_alert', restaurant: 'oresh', slot: slot() }], NOW).length, 0);
});

// About 19 seconds pass before a line has gone by, so with too many the newest comes round too seldom.
test('the strip holds the newest thirty lines', () => {
  const ev = Array.from({ length: 45 }, (_, i) => ({ at: ago((45 - i) * 60_000), kind: 'slot_alert', restaurant: 'oresh', slot: slot({ partySize: i + 1 }) }));
  const lines = tickerLines(ev, NOW);
  assert.equal(lines.length, 30);
  assert.deepEqual([lines[0], lines.at(-1)].map(l => /for (\d+)\.$/.exec(l)[1]), ['45', '16']);
});

test('six alerts for one table give one ticker line, placed by the newest', () => {
  const ev = Array.from({ length: 6 }, (_, i) => ({ at: ago((i + 10) * 60_000), kind: 'slot_alert', restaurant: 'oresh', slot: slot() }));
  ev.push({ at: ago(5 * 60_000), kind: 'slot_alert', restaurant: 'oresh', slot: slot({ time: '20:00' }) });
  const lines = tickerLines(ev, NOW, { oresh: 'Oresh' });
  assert.equal(lines.length, 2);
  assert.match(lines[0], /8:00 PM/);
  assert.match(lines[1], /7:00 PM/);
});

test('six alerts for one table give one ticket', () => {
  const ev = Array.from({ length: 6 }, (_, i) => ({ at: ago((i + 1) * HOUR), kind: 'slot_alert', restaurant: 'oresh', slot: slot() }));
  ev.push({ at: ago(7 * HOUR), kind: 'slot_alert', restaurant: 'oresh', slot: slot({ time: '20:00' }) });
  const t = ticketsFrom([status()], ev, NOW);
  assert.deepEqual(t.map(x => x.time), ['19:00', '20:00']);
});

test('a found or sent ticket is dropped when the same table is held, asked or booked', () => {
  const aw = { holdId: 'h1', slot: slot(), deadline: new Date(NOW + 60_000).toISOString(), choices: ['confirm', 'cancel'] };
  const ev = [
    { at: ago(1000), kind: 'slot_found', restaurant: 'oresh', slot: slot(), mode: 'hold' },
    { at: ago(2000), kind: 'slot_alert', restaurant: 'oresh', slot: slot() },
    { at: ago(3000), kind: 'slot_found', restaurant: 'oresh', slot: slot({ time: '20:00' }), mode: 'hold' },
  ];
  assert.deepEqual(ticketsFrom([status({ awaiting: aw })], ev, NOW).map(t => [t.kind, t.time]), [['held', '19:00'], ['found', '20:00']]);
  const b = { at: ago(HOUR), slot: slot(), reservationId: null, via: 'confirm' };
  assert.deepEqual(ticketsFrom([status({ booked: b })], ev, NOW).map(t => [t.kind, t.time]), [['found', '20:00'], ['booked', '19:00']]);
  const h = [{ holdId: 'a', slot: slot(), at: ago(1000) }];
  assert.deepEqual(ticketsFrom([status({ handoffs: h })], ev, NOW).map(t => [t.kind, t.time]), [['asked', '19:00'], ['found', '20:00']]);
  // another restaurant's table at the same time stays
  const other = [{ at: ago(1000), kind: 'slot_found', restaurant: 'carbone', slot: slot(), mode: 'hold' }];
  assert.equal(ticketsFrom([status({ awaiting: aw })], other, NOW).length, 2);
});

test('a held line claims neither the platform nor the mode', () => {
  const [held] = tickerLines([{ at: ago(1000), kind: 'held', restaurant: 'oresh', slot: slot() }], NOW, { oresh: 'Oresh' });
  assert.equal(held, 'The bot is working on a table at Oresh: Fri Dec 25 at 7:00 PM for 2.');
});

// It says the same to someone who never logged in as to someone whose login ran out, and what that means for the restaurant.
test('the line of a login that is not there says whether links keep coming or nothing is watched', () => {
  const line = more => tickerLines([{ at: ago(1000), kind: 'logged_out', restaurant: 'oresh', ...more }], NOW, { oresh: 'Oresh' });
  assert.deepEqual(line({ linksOnly: true }), ["The bot isn't logged in for Oresh. Links keep coming, because they don't need a login."]);
  assert.deepEqual(line({}), ["The bot isn't logged in for Oresh. It doesn't watch for tables there until you log in using the bot's Chrome."]);
});

// Resy holds nothing, so the bot has nothing to let go of there.
test('a hand-off line says that the table is left to the person, never that the bot had it', () => {
  const [line] = tickerLines([{ at: ago(1000), kind: 'handoff', restaurant: 'oresh', holdId: 'h1', slot: slot(), released: true }], NOW, { oresh: 'Oresh' });
  assert.equal(line, 'The bot left a table at Oresh for you to book yourself: Fri Dec 25 at 7:00 PM for 2.');
});

test('the line of a booking known only by its day names the day, and the number of people where it is known', () => {
  const line = more => tickerLines([{ at: ago(1000), kind: 'booked', restaurant: 'oresh', reservationId: null, via: 'manual', slot: { ...slot(), ...more } }], NOW, { oresh: 'Oresh' });
  assert.deepEqual(line({}), ['A table is booked at Oresh: Fri Dec 25 at 7:00 PM for 2.']);
  assert.deepEqual(line({ time: null }), ['A table is booked at Oresh: Fri Dec 25 for 2.']);
  assert.deepEqual(line({ time: null, partySize: null }), ['A table is booked at Oresh: Fri Dec 25.']);
});

// New York reads 7:30 PM, not 19:30. A range names the half of the day once where both ends share it.
test('a time is written with AM or PM, and so is a range of two', () => {
  const times = { '00:00': '12:00 AM', '00:05': '12:05 AM', '07:00': '7:00 AM', '09:58': '9:58 AM', '11:59': '11:59 AM', '12:00': '12:00 PM', '19:30': '7:30 PM', '23:59': '11:59 PM',
    '00:00:05': '12:00:05 AM', '10:23:15': '10:23:15 AM', '19:07:09': '7:07:09 PM' };
  assert.deepEqual(Object.keys(times).map(t => board.clock12(t)), Object.values(times));
  for (const other of ['', '19', 'soon', '7:3', null, undefined]) assert.equal(board.clock12(other), String(other)); // no time, so it stays what it is
  const ranges = { '09:58 10:05': '9:58–10:05 AM', '18:00 21:00': '6:00–9:00 PM', '12:00 17:30': '12:00–5:30 PM', '00:02 00:09': '12:02–12:09 AM',
    '10:58 12:06': '10:58 AM–12:06 PM', '23:58 00:05': '11:58 PM–12:05 AM', '11:00 01:00': '11:00 AM–1:00 AM' }; // the last goes on past midnight
  assert.deepEqual(Object.keys(ranges).map(r => board.clockRange(...r.split(' '))), Object.values(ranges));
  assert.deepEqual([board.clockRange('08:58', '09:05', ' to '), board.clockRange('23:58', '00:05', ' to ')], ['8:58 to 9:05 AM', '11:58 PM to 12:05 AM']);
});

// The bot takes 1 to 3 different sizes from 1 to 8 (src/rules.mjs). Its refusal is in words for programmers.
test('party sizes are read as people write them', () => {
  for (const [text, sizes] of [['2', [2]], ['2,4', [2, 4]], [' 2, 4 ', [2, 4]], ['2 4', [2, 4]], ['2 or 4', [2, 4]], ['2 and 4', [2, 4]], ['2/4', [2, 4]], ['4,2', [4, 2]],
    ['4-6', [4, 5, 6]], ['4 – 6', [4, 5, 6]], ['2 to 4', [2, 3, 4]], ['2, 2', [2]], ['4 people', [4]], ['1 person or 2 people', [1, 2]], ['8', [8]]]) {
    assert.deepEqual(board.readSizes(text), { sizes }, text);
  }
  const HOW = 'Enter how many people come, from 1 to 8. For more than one size, put a comma between them, such as 2, 4.';
  for (const text of ['', ' ', 'two', '0', '9', '2.5', '-2', '6-4', '2,x', '7-9', '1e1']) assert.deepEqual(board.readSizes(text), { problem: HOW }, text);
  const MANY = 'The bot can look for up to 3 party sizes at once. Leave some of them out.';
  for (const text of ['1,2,3,4', '2-6', '2-4, 6']) assert.deepEqual(board.readSizes(text), { problem: MANY }, text);
});

// A new list has no wishes, and every table counts then. Whoever does not know that wonders at the many links.
test('the days and times a restaurant is wanted for, in a few words', () => {
  const says = (...wants) => board.wantsText(wants.map(([days, timeFrom = null, timeTo = null]) => ({ days: days.split(' '), timeFrom, timeTo })));
  assert.equal(says(), 'Any day, any time');
  assert.equal(says(['fri', '18:00', '21:00']), 'Fri, 6:00–9:00 PM');
  assert.equal(says(['fri']), 'Fri, any time');
  assert.equal(says(['sun mon tue wed thu fri sat', '18:00', '21:00']), 'Any day, 6:00–9:00 PM');
  assert.equal(says(['thu mon wed tue']), 'Mon to Thu, any time');
  assert.equal(says(['fri mon wed']), 'Mon, Wed and Fri, any time');
  assert.equal(says(['sat fri', '18:00', '22:00'], ['sun', '16:30', '19:30']), 'Fri and Sat, 6:00–10:00 PM · Sun, 4:30–7:30 PM');
  assert.equal(says(['fri', '18:00', '22:00'], ['sat'], ['sun'], ['mon']), 'Fri, 6:00–10:00 PM · Sat, any time · 2 more');
});
