import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/store.mjs';
import { createCommands } from '../src/commands.mjs';
import { MENU, bookedButtons, watchAgainButtons } from '../src/messages.mjs';
import { relayUpdate } from '../src/channels/telegram.mjs';
import { toDiscordUpdate } from '../src/channels/discord.mjs';
import { activePause } from '../src/rules.mjs';
import { PRESETS, seededDir } from './rules-fixtures.mjs';
import { setTimeZone, DEFAULT_TIME_ZONE } from '../src/time.mjs';
const inZone = (t, zone) => { setTimeZone(zone); t.after(() => setTimeZone(DEFAULT_TIME_ZONE)); };

const NOW = new Date('2026-10-12T16:00:00Z'); // 12:00 ET

function setup(decideResult = 'accepted', { carbone = false, handoffResult = 'accepted', bookedResult = 'accepted', againResult = 'accepted', now = NOW } = {}) {
  const store = createStore(seededDir('ts-cmd-'));
  if (carbone) {
    const r = store.readRules();
    r.restaurants.push({ ...structuredClone(PRESETS.carbone), enabled: true });
    assert.equal(store.writeRules(r, 'dashboard').ok, true);
  }
  const out = [];
  const telegram = {
    sendMessage: async (text, keyboard) => { out.push({ text, keyboard }); },
    answerCallback: async (id, text) => { out.push({ answer: id, text }); },
  };
  const decisions = [];
  const handoffs = [];
  const byHand = []; // the taps on [I booked it] under a link and on [Watch again]
  const status = target => ({ phase: 'watching', testMode: true, target, lastTickAt: null, nextTickAt: null,
    hold: null, booked: null, backoff: null, lastError: null, pause: null });
  const fleet = {
    status: () => (carbone ? [status('The Eighty Six'), status('Carbone')] : [status('The Eighty Six')]),
    decide: (id, d) => { decisions.push([id, d]); return decideResult; },
    handoff: async (id, booked) => { handoffs.push([id, booked]); return handoffResult; },
    bookedByHand: async (id, slot) => { byHand.push([id, slot]); return bookedResult; },
    watchAgain: async (id, at) => { byHand.push([id, at]); return againResult; },
  };
  const commands = createCommands({ store, fleet, now: () => now });
  return { store, out, decisions, handoffs, byHand, onUpdate: u => relayUpdate(telegram, commands, { channel: 'telegram', ...u }) };
}

test('Status replies with every restaurant\'s status and the menu keyboard', async () => {
  const { out, onUpdate } = setup('accepted', { carbone: true });
  await onUpdate({ type: 'message', text: 'Status' });
  assert.match(out[0].text, /The Eighty Six[\s\S]*Status: Watching[\s\S]*Carbone/);
  assert.ok(out[0].keyboard.keyboard);
});

// A longer list of restaurants, most of them switched off.
function setupRoster(onIds) {
  const t = setup('accepted', { carbone: true });
  const r = t.store.readRules();
  r.restaurants.push({ ...structuredClone(PRESETS.carbone), id: 'tatiana', name: 'Tatiana', resy: { venueId: 65452, slug: 'tatiana', location: 'new-york-ny' },
    schedule: { ...PRESETS.carbone.schedule, fastWindows: [{ start: '11:58', end: '12:05' }], fastIntervalSec: { min: 12, max: 15 } } });
  for (const x of r.restaurants) x.enabled = onIds.includes(x.id);
  assert.equal(t.store.writeRules(r, 'dashboard').ok, true);
  return t;
}

test('Status shows only the restaurants switched on, and counts the others in one line', async () => {
  const out = [];
  const fleetStatus = ['The Eighty Six', 'Carbone', 'Tatiana'].map((target, i) => ({ phase: i === 1 ? 'watching' : 'disabled', enabled: i === 1,
    testMode: false, target, lastTickAt: null, nextTickAt: null, hold: null, booked: null, backoff: null, lastError: null, pause: null }));
  const commands = createCommands({ store: setupRoster(['carbone']).store, fleet: { status: () => fleetStatus }, now: () => NOW });
  const telegram = { sendMessage: async (text, keyboard) => { out.push({ text, keyboard }); } };
  await relayUpdate(telegram, commands, { channel: 'telegram', type: 'message', text: 'Status' });
  assert.match(out[0].text, /Carbone booking bot/);
  assert.doesNotMatch(out[0].text, /The Eighty Six|Tatiana/);
  assert.match(out[0].text, /2 restaurants are switched off and can be turned on from the dashboard\.$/);
});

test('the auto flow offers only the restaurants switched on, and says so when none is', async () => {
  const two = setupRoster(['eightysix', 'tatiana']);
  await two.onUpdate({ type: 'message', text: 'Add auto-book' });
  assert.deepEqual(two.out[0].keyboard.inline_keyboard.flat().map(b => b.callback_data), ['auto:r:eightysix', 'auto:r:tatiana']);
  const one = setupRoster(['carbone']);
  await one.onUpdate({ type: 'message', text: 'Add auto-book' });
  assert.equal(one.out[0].keyboard.inline_keyboard[0][0].callback_data, `auto:d:carbone:2026-10-12`);
  const none = setupRoster([]);
  await none.onUpdate({ type: 'message', text: 'Add auto-book' });
  assert.equal(none.out[0].text, 'No restaurant is switched on. Turn one on from the dashboard first.');
});

test("an unknown [I booked it] points to the button under the link, and to the restaurant's switch on the dashboard", async () => {
  const { out, onUpdate } = setup('accepted', { handoffResult: 'unknown' });
  await onUpdate({ type: 'callback', id: 'c', data: 'did:h9' });
  assert.match(out[0].text, /tap \[I booked it\] under the link of that table, or switch the restaurant off on the dashboard/);
  assert.ok(out[0].text.length <= 200, 'what Telegram shows over the chat');
});

test('approve and cancel taps reach the fleet with the full hold id', async () => {
  const { out, decisions, onUpdate } = setup();
  await onUpdate({ type: 'callback', id: 'c1', data: 'ok:hold-123' });
  await onUpdate({ type: 'callback', id: 'c2', data: 'no:hold-123' });
  assert.deepEqual(decisions, [['hold-123', 'confirm'], ['hold-123', 'cancel']]);
  assert.equal(out[0].text, 'Confirming now.');
});

test('a tap the fleet rejects says the table was already released', async () => {
  const { out, onUpdate } = setup('expired');
  await onUpdate({ type: 'callback', id: 'c1', data: 'ok:old' });
  assert.equal(out[0].text, 'That table was already released.');
});

test('the 1-hour pause button adds a telegram pause that is active right away', async () => {
  const { store, onUpdate } = setup();
  await onUpdate({ type: 'callback', id: 'c', data: 'pause:1h' });
  const r = store.readRules();
  assert.deepEqual([r.pauses[0].from, r.pauses[0].to, r.pauses[0].source], ['2026-10-12T12:00', '2026-10-12T13:00', 'telegram']);
  assert.ok(activePause(r, NOW));
});

// 2026-12-20: the rules file also holds the alert-again switch, and a pause from Telegram keeps it.
test('a pause from Telegram keeps the alert-again switch as it was', async () => {
  const { store, onUpdate } = setup();
  assert.equal(store.writeRules({ ...store.readRules(), alertSameTableAgain: false }, 'dashboard').ok, true);
  await onUpdate({ type: 'callback', id: 'c', data: 'pause:1h' });
  await onUpdate({ type: 'message', text: 'Resume' });
  assert.equal(store.readRules().alertSameTableAgain, false);
});

test('pause until 7am picks tomorrow after 7am; the open-ended pause has no end', async () => {
  const { store, onUpdate } = setup();
  await onUpdate({ type: 'callback', id: 'c', data: 'pause:7am' });
  await onUpdate({ type: 'callback', id: 'c', data: 'pause:inf' });
  assert.deepEqual(store.readRules().pauses.map(p => p.to), ['2026-10-13T07:00', null]);
});

test('Resume removes only the pauses that are active now', async () => {
  const { store, out, onUpdate } = setup();
  const r = store.readRules();
  r.pauses = [
    { id: 'p1', from: '2026-10-12T11:00', to: null, source: 'telegram' },
    { id: 'p2', from: '2026-11-01T00:00', to: '2026-11-01T06:00', source: 'dashboard' },
  ];
  assert.equal(store.writeRules(r, 'dashboard').ok, true);
  await onUpdate({ type: 'message', text: 'Resume' });
  assert.deepEqual(store.readRules().pauses.map(p => p.id), ['p2']);
  assert.match(out[0].text, /Watching again/);
});

test('with one restaurant the auto flow walks date, then time range, then saves the rule', async () => {
  const { store, out, onUpdate } = setup();
  await onUpdate({ type: 'message', text: 'Add auto-book' });
  assert.equal(out[0].keyboard.inline_keyboard[0][0].callback_data, 'auto:d:eightysix:2026-10-12');
  await onUpdate({ type: 'callback', id: 'c', data: 'auto:d:eightysix:2026-10-24' });
  assert.equal(out.at(-1).keyboard.inline_keyboard[0][1].callback_data, 'auto:t:eightysix:2026-10-24:eve');
  await onUpdate({ type: 'callback', id: 'c', data: 'auto:t:eightysix:2026-10-24:eve' });
  const rule = store.readRules().restaurants[0].rules[0];
  assert.deepEqual([rule.type, rule.dateFrom, rule.timeFrom, rule.timeTo, rule.maxChargeUsd], ['auto', '2026-10-24', '18:00', '21:00', null]);
});

// It said so on links only and in test mode as well, where the bot books nothing by itself.
test('Add auto-book says that the bot books without asking only where it does, and elsewhere what the rule waits for', async () => {
  const said = async more => {
    const { store, out, onUpdate } = setup();
    const r = store.readRules();
    Object.assign(r.restaurants[0], more);
    assert.equal(store.writeRules(r, 'dashboard').ok, true);
    await onUpdate({ type: 'message', text: 'Add auto-book' });
    await onUpdate({ type: 'callback', id: 'c', data: 'auto:t:eightysix:2026-10-24:eve' });
    await onUpdate({ type: 'callback', id: 'c', data: 'auto:t:eightysix:2026-10-25:all' });
    assert.equal(store.readRules().restaurants[0].rules.length, 2);
    return out.map(o => o.text).filter(Boolean);
  };
  assert.deepEqual(await said({ testMode: false }), [
    'The Eighty Six: which date should be auto-booked? (The bot books and pays without asking, whatever the table costs. To set a limit, add the rule on the dashboard.)',
    '✅ Auto-book is on for The Eighty Six, Sat 10/24, 6–9 PM. In that window the bot books and pays without asking, whatever the table costs.',
    '✅ Auto-book is on for The Eighty Six, Sun 10/25, all day. In that window the bot books and pays without asking, whatever the table costs.']);
  const links = 'It starts to work when you switch The Eighty Six to Book under my rule on the dashboard.';
  const test = 'Test mode is on, so the bot stops just before the final button.';
  for (const [more, waits] of [[{ testMode: false, linkOnly: true }, links], [{ testMode: true, linkOnly: true }, links], [{ testMode: true }, test]]) {
    assert.deepEqual(await said(more), [
      'The Eighty Six: which date should be auto-booked?',
      `✅ The rule is saved for The Eighty Six, Sat 10/24, 6–9 PM. ${waits}`,
      `✅ The rule is saved for The Eighty Six, Sun 10/25, all day. ${waits}`]);
  }
});

test('with two restaurants the auto flow starts by choosing the restaurant', async () => {
  const { store, out, onUpdate } = setup('accepted', { carbone: true });
  await onUpdate({ type: 'message', text: 'Add auto-book' });
  assert.deepEqual(out[0].keyboard.inline_keyboard.flat().map(b => b.callback_data), ['auto:r:eightysix', 'auto:r:carbone']);
  await onUpdate({ type: 'callback', id: 'c', data: 'auto:r:carbone' });
  assert.equal(out.at(-1).keyboard.inline_keyboard.flat().length, 32); // Carbone looks 31 days ahead
  await onUpdate({ type: 'callback', id: 'c', data: 'auto:t:carbone:2026-10-24:all' });
  const r = store.readRules();
  assert.equal(r.restaurants[1].rules[0].timeFrom, null);
  assert.equal(r.restaurants[0].rules.length, 0);
});

// Buttons that were in the chat already when the bot knew only one restaurant carry no restaurant id.
test('buttons from when there was one restaurant still work, for the first one', async () => {
  const { store, out, onUpdate } = setup('accepted', { carbone: true });
  await onUpdate({ type: 'callback', id: 'c', data: 'auto:d:2026-10-24' });
  assert.equal(out.at(-1).keyboard.inline_keyboard[0][1].callback_data, 'auto:t:eightysix:2026-10-24:eve');
  await onUpdate({ type: 'callback', id: 'c', data: 'auto:t:2026-10-24:eve' });
  assert.equal(store.readRules().restaurants[0].rules[0].dateFrom, '2026-10-24');
});

test('unknown text gets the menu back', async () => {
  const { out, onUpdate } = setup();
  await onUpdate({ type: 'message', text: 'hello' });
  assert.match(out[0].text, /menu buttons/);
});

test("📱, [I booked it] and [I didn't] taps reach the fleet", async () => {
  const { out, decisions, handoffs, onUpdate } = setup();
  await onUpdate({ type: 'callback', id: 'c1', data: 'me:h-1' });
  await onUpdate({ type: 'callback', id: 'c2', data: 'did:h-1' });
  await onUpdate({ type: 'callback', id: 'c3', data: 'didnt:h-1' });
  assert.deepEqual(decisions, [['h-1', 'manual']]);
  assert.deepEqual(handoffs, [['h-1', true], ['h-1', false]]);
  assert.deepEqual(out.map(o => o.text), ['Sending you the link to book it yourself.', 'Recorded as booked.', 'Got it. The bot keeps watching.']);
});

// An unknown [I booked it] must not read like a success: nothing was locked.
test('an [I booked it] tap the fleet does not know says plainly that nothing was recorded', async () => {
  const { out, onUpdate } = setup('accepted', { handoffResult: 'unknown' });
  await onUpdate({ type: 'callback', id: 'c', data: 'did:old' });
  await onUpdate({ type: 'callback', id: 'c', data: 'didnt:old' });
  assert.match(out[0].text, /Nothing was recorded/);
  assert.match(out[0].text, /dashboard/);
  assert.equal(out[1].text, 'Got it. The bot keeps watching.');
});

test("an [I didn't] after [I booked it] says the restaurant stays locked", async () => {
  const { out, onUpdate } = setup('accepted', { handoffResult: 'locked' });
  await onUpdate({ type: 'callback', id: 'c', data: 'didnt:h-1' });
  assert.match(out[0].text, /'Forget this booking'/);
});

// ----- [I booked it] under a link, and [Watch again] under the answer to it -----
const only = buttons => { assert.equal(buttons.flat().length, 1); return buttons[0][0]; };

test('the button under a link says which table it stands for, and the tap tells the fleet the same', async () => {
  const { out, byHand, onUpdate } = setup();
  const tables = [{ date: '2027-01-15', time: '19:30', partySize: 2 }, { date: '2027-01-15', time: null, partySize: 4 }, { date: '2027-01-15', time: '00:15', partySize: null }, { date: '2027-01-15', time: null, partySize: null }];
  for (const table of tables) {
    const button = only(bookedButtons('carbone', table));
    assert.equal(button.label, 'I booked it');
    await onUpdate({ type: 'callback', id: 'c', data: button.action });
  }
  const again = only(watchAgainButtons('the-86', '2027-01-01T17:00:00.123Z'));
  assert.equal(again.label, 'Watch again');
  await onUpdate({ type: 'callback', id: 'c', data: again.action });
  assert.deepEqual(byHand, [...tables.map(t => ['carbone', t]), ['the-86', '2027-01-01T17:00:00.123Z']]);
  assert.deepEqual(out.map(o => o.text), [...tables.map(() => 'Recorded as booked.'), 'It no longer counts as booked.']);
});

// Telegram refuses a message whose button carries more than 64 bytes, and then the link would not arrive at all.
test('both buttons fit what Telegram takes, for the longest id there is', () => {
  const id = 'a'.repeat(20);
  for (const buttons of [bookedButtons(id, { date: '2027-01-15', time: '19:30', partySize: 8 }), watchAgainButtons(id, '2027-01-01T17:00:00.123Z')]) {
    assert.ok(Buffer.byteLength(only(buttons).action) <= 64);
  }
});

test('a tap that records or ends nothing says so, and why', async () => {
  const says = async (options, { action }) => {
    const { out, onUpdate } = setup('accepted', options);
    await onUpdate({ type: 'callback', id: 'c', data: action });
    assert.ok(out[0].text.length <= 200, 'what Telegram shows over the chat');
    return out[0].text;
  };
  const booked = only(bookedButtons('carbone', { date: '2027-01-15', time: '19:30', partySize: 2 }));
  assert.equal(await says({ bookedResult: 'over' }, booked), 'That day is over, so nothing was recorded.');
  assert.equal(await says({ bookedResult: 'locked' }, booked),
    "Nothing changed, because the bot has already recorded a booking of its own for this restaurant. If you don't have that reservation, press 'Forget this booking' on the dashboard first.");
  assert.equal(await says({ bookedResult: 'unknown' }, booked), 'Nothing was recorded, because this restaurant is no longer on the list.');
  const again = only(watchAgainButtons('carbone', '2027-01-01T17:00:00.123Z'));
  assert.equal(await says({ againResult: 'none' }, again), 'No booking is recorded for this restaurant any more.');
  assert.equal(await says({ againResult: 'other' }, again), 'Nothing changed, because this button belongs to an earlier booking.');
  assert.equal(await says({ againResult: 'unknown' }, again), 'This restaurant is no longer on the list.');
});

// What a button carries ends up in the restaurant's state, so only what the bot itself writes there gets that far.
test('a tap whose data is not what the bot writes reaches no restaurant', async () => {
  const { out, byHand, onUpdate } = setup();
  for (const data of ['mine:carbone', 'mine:carbone:2027-02-30:19:30:2', 'mine:carbone:2027-01-15:25:00:2', 'mine:carbone:2027-01-15:19:30:0', 'mine:carbone:2027-01-15:19:30:22', 'mine::2027-01-15:*:*',
    'mine:carbone:2027-01-15:*:*:more', 'again:carbone', 'again::2027-01-01T17:00:00.123Z', 'again:carbone:yesterday']) await onUpdate({ type: 'callback', id: 'c', data });
  assert.deepEqual([byHand, out.map(o => o.text).filter(Boolean)], [[], []]);
});

// What a tap on the menu sends: the label from Telegram's keyboard, and from Discord a slash command, which arrives as its label.
test('every menu label still reaches its command', async () => {
  const { store } = setup();
  const commands = createCommands({ store, fleet: { status: () => [] }, now: () => NOW });
  const says = text => commands({ type: 'message', text, channel: 'telegram' });
  const slash = commandName => commands(toDiscordUpdate({ id: 'i1', user: { id: '7' }, commandName, isButton: () => false, isChatInputCommand: () => true }, '7'));
  const notUnderstood = await says('hello');
  for (const { label, name } of MENU.flat()) {
    const answer = await says(label);
    assert.notDeepEqual(answer, notUnderstood, `${label} was not understood`);
    for (const text of [label.toUpperCase(), label.toLowerCase()]) assert.deepEqual(await says(text), answer, text);
    assert.deepEqual(await slash(name), answer, name);
  }
});

test('/start and menu, in any letter case, bring the menu', async () => {
  for (const text of ['/start', '/START', '/start x7k2m9', 'menu', 'Menu']) { // the link of the setup sends a code with it
    const { out, onUpdate } = setup();
    await onUpdate({ type: 'message', text });
    assert.equal(out[0].text, 'table-sniper menu.', text);
    assert.ok(out[0].keyboard.keyboard, text);
  }
});

test('nothing the commands send carries a letter of a non-Latin script', async () => {
  const { out, onUpdate } = setup('accepted', { carbone: true });
  for (const text of ['Status', 'Pause', 'Resume', 'Add auto-book', 'hello']) await onUpdate({ type: 'message', text });
  for (const data of ['ok:h', 'no:h', 'me:h', 'did:h', 'didnt:h', 'pause:1h', 'pause:7am', 'auto:r:carbone', 'auto:d:carbone:2026-10-24', 'auto:t:carbone:2026-10-24:eve']) {
    await onUpdate({ type: 'callback', id: 'c', data });
  }
  assert.ok(out.length >= 15);
  for (const o of out) assert.doesNotMatch(JSON.stringify(o), /(?!\p{Script=Latin})\p{L}/u);
});

test('a pause from Telegram keeps the time zone', async () => {
  const { store, onUpdate } = setup();
  assert.equal(store.writeRules({ ...store.readRules(), timeZone: 'Asia/Tokyo' }, 'dashboard').ok, true);
  await onUpdate({ type: 'callback', id: 'c', data: 'pause:1h' });
  assert.equal(store.readRules().pauses.length, 1);
  await onUpdate({ type: 'message', text: 'Resume' });
  assert.equal(store.readRules().timeZone, 'Asia/Tokyo');
});

test('the pause reply names New York when the file names no zone', async () => {
  const { out, onUpdate } = setup();
  await onUpdate({ type: 'callback', id: 'c', data: 'pause:1h' });
  assert.equal(out.at(-1).text, '⏸ Paused until Mon 10/12 1:00 PM (New York time).');
});

test("in Tokyo the pause buttons and Resume use Tokyo's clock, and the reply says so", async t => {
  inZone(t, 'Asia/Tokyo');
  const { store, out, onUpdate } = setup('accepted', { now: new Date('2026-10-12T23:00:00Z') }); // 08:00 on 10/13 in Tokyo
  await onUpdate({ type: 'callback', id: 'c', data: 'pause:1h' });
  await onUpdate({ type: 'callback', id: 'c', data: 'pause:7am' });
  assert.deepEqual(store.readRules().pauses.map(p => [p.from, p.to]),
    [['2026-10-13T08:00', '2026-10-13T09:00'], ['2026-10-13T08:00', '2026-10-14T07:00']]);
  assert.deepEqual(out.filter(o => o.text?.startsWith('⏸')).map(o => o.text),
    ['⏸ Paused until Tue 10/13 9:00 AM (Tokyo time).', '⏸ Paused until Wed 10/14 7:00 AM (Tokyo time).']);
  await onUpdate({ type: 'message', text: 'Resume' });
  assert.deepEqual(store.readRules().pauses, []);
});

test('commands return replies instead of sending', async () => {
  const { store } = setup();
  const fleet = { status: () => [], decide: () => 'accepted', handoff: async () => 'accepted' };
  const commands = createCommands({ store, fleet, now: () => NOW });
  const status = await commands({ type: 'message', text: 'Status', channel: 'discord' });
  assert.equal(status.message.menu, true);
  assert.equal(status.toast, undefined);
  assert.deepEqual(await commands({ type: 'callback', id: 'c1', data: 'ok:h1', channel: 'discord' }), { toast: 'Confirming now.' });
});

test('a pause and an auto rule made from Discord are saved as discord', async () => {
  const { store } = setup();
  const fleet = { status: () => [], decide: () => 'accepted', handoff: async () => 'accepted' };
  const commands = createCommands({ store, fleet, now: () => NOW });
  const tap = data => commands({ type: 'callback', id: 'c', data, channel: 'discord' });
  await tap('pause:1h');
  const id = store.readRules().restaurants[0].id;
  await tap(`auto:r:${id}`);
  await tap(`auto:d:${id}:2026-10-24`);
  await tap(`auto:t:${id}:2026-10-24:all`);
  const rules = store.readRules();
  assert.equal(rules.pauses[0].source, 'discord');
  assert.equal(rules.restaurants[0].rules.at(-1).note, 'discord');
});

test('a tap on a second channel after the first decided gets the expired line', async () => {
  const { store } = setup();
  const answers = ['accepted', 'unknown'];
  const fleet = { status: () => [], decide: () => answers.shift(), handoff: async () => 'accepted' };
  const commands = createCommands({ store, fleet, now: () => NOW });
  assert.equal((await commands({ type: 'callback', id: 'a', data: 'ok:h1', channel: 'telegram' })).toast, 'Confirming now.');
  assert.equal((await commands({ type: 'callback', id: 'b', data: 'ok:h1', channel: 'discord' })).toast, 'That table was already released.');
});

test('commands with an empty list answer plainly', async () => {
  const t = setup();
  const r = t.store.readRules();
  r.restaurants = [];
  assert.equal(t.store.writeRules(r, 'dashboard').ok, true);
  const commands = createCommands({ store: t.store, fleet: { status: () => [] }, now: () => NOW });
  const out = [];
  const telegram = { sendMessage: async (text, keyboard) => { out.push({ text, keyboard }); } };
  await relayUpdate(telegram, commands, { channel: 'telegram', type: 'message', text: 'Status' });
  assert.equal(out[0].text, 'No restaurant is switched on.');
  await relayUpdate(telegram, commands, { channel: 'telegram', type: 'message', text: 'Add auto-book' });
  assert.equal(out[1].text, 'There is no restaurant on the list yet. Add one from the dashboard.');
  // A button without a restaurant id means the first restaurant: there is none now.
  await relayUpdate(telegram, commands, { channel: 'telegram', type: 'callback', id: 'c1', data: 'auto:r:2026-10-12' });
  assert.equal(out.at(-1).text, 'Unknown restaurant.');
});
