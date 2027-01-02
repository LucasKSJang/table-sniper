import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/store.mjs';
import { createMachine } from '../src/machine.mjs';
import { createFleet } from '../src/fleet.mjs';
import { createCommands } from '../src/commands.mjs';
import { createTelegram, createTelegramChannel, relayUpdate, toUpdate } from '../src/channels/telegram.mjs';
import { msg } from '../src/messages.mjs';
import { createNotifier } from '../src/notifier.mjs';
import { createFakeAdapter } from '../src/platforms/adapter.mjs';
import { PRESETS, seededDir } from './rules-fixtures.mjs';
import { setTimeZone, DEFAULT_TIME_ZONE } from '../src/time.mjs';
import { newRestaurant } from '../src/adding.mjs';
import { clock12 } from '../src/dashboard/board.mjs';
const inZone = (t, zone) => { setTimeZone(zone); t.after(() => setTimeZone(DEFAULT_TIME_ZONE)); };

const NOON = new Date('2026-10-12T16:00:00Z'); // 12:00 ET: slow watching
const STORE_ID = 'a0b42bce-c259-483a-bf70-1729bbc3d5e4';
const slot = (date, time) => ({ date, time, partySize: 2, storeId: STORE_ID, seatingId: 's1', url: `/dineout/reservation/checkout?date=${date}` });
const holdOk = (id, ms = 60_000) => ({ ok: true, hold: { id, expiresAt: new Date(NOON.getTime() + ms), slot: null } });
const found = slots => ({ status: 'ok', httpStatus: 200, slots, ms: 3 });
const testModeOff = r => ({ ...r, testMode: false });
const kinds = sent => sent.map(s => s.kind);

// notify(kind): what a send returns (default {}: delivered; null: no chat app could deliver it).
// linkOnly: The Eighty Six is set to links only; store: wraps its store; root is the whole rules file.
// notifier: a real notifier in place of the recording one, whose `sent` then stays empty. The recording one stands for a chat app with
// buttons.
function setup({ adapterPlan = {}, rules = r => r, state = {}, clock, othersBooked, othersAutoLeft, callLimitMs, sleep, notify = () => ({}),
  linkOnly = false, notifier: given = null, store: wrap = x => x } = {}) {
  const root = createStore(seededDir('ts-machine-'));
  if (linkOnly) setLinkOnly(root, true);
  const store = wrap(root.forRestaurant('eightysix'));
  assert.equal(store.writeRules(rules(store.readRules()), 'dashboard').ok, true);
  store.writeState({ sessionCheckedAt: NOON.toISOString(), ...state });
  store.writeLogin({ seen: true }); // the person has been logged in there; for someone who never was, see newBot
  const sent = [];
  const notifier = given ?? { hasButtons: true, send: async (kind, text, opts = {}) => { sent.push({ kind, text, ...opts }); return notify(kind); } };
  const adapter = createFakeAdapter(adapterPlan);
  const machine = createMachine({ adapter, store, notifier, now: clock ?? (() => NOON), rand: () => 0.5, othersBooked, othersAutoLeft, callLimitMs, sleep });
  return { store, sent, adapter, machine, root };
}

// The dashboard's links-only setting lives on the restaurant in the whole file (a restaurant's view does not write it).
function setLinkOnly(root, on) {
  const r = root.readRules();
  r.restaurants = r.restaurants.map(x => (x.id === 'eightysix' ? { ...x, linkOnly: on } : x));
  assert.equal(root.writeRules(r, 'dashboard').ok, true);
}

// Carbone's machine: on Resy, switched on, out of test mode and for 4 people, with the wanted
// window of the fixtures. hasButtons: whether its chat app shows buttons.
function setupCarbone({ adapterPlan = {}, clock, over = {}, notify = () => ({}), hasButtons = true } = {}) {
  const root = createStore(seededDir('ts-machine-'));
  const r = root.readRules();
  r.restaurants.push({ ...structuredClone(PRESETS.carbone), enabled: true, testMode: false, partySize: 4, ...over });
  assert.equal(root.writeRules(r, 'dashboard').ok, true);
  const store = root.forRestaurant('carbone');
  store.writeState({ sessionCheckedAt: NOON.toISOString() });
  store.writeLogin({ seen: true });
  const sent = [];
  const notifier = { hasButtons, send: async (kind, text, opts = {}) => { sent.push({ kind, text, ...opts }); return notify(kind); } };
  const adapter = createFakeAdapter(adapterPlan);
  const machine = createMachine({ adapter, store, notifier, now: clock ?? (() => NOON), rand: () => 0.5 });
  return { store, sent, adapter, machine };
}

// Rules for several party sizes, which need a slower pace in the release window.
const forSizes = (...partySizes) => r => ({ ...r, partySize: partySizes[0], partySizes, schedule: { ...r.schedule, fastIntervalSec: { min: 50, max: 60 } } });

async function until(cond) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(cond(), 'condition never became true');
}

test('a quiet slow tick records one observation and holds nothing', async () => {
  const { machine, store, adapter } = setup();
  const r = await machine.tick();
  assert.equal(r.phase, 'watching');
  assert.equal(store.readObservations().length, 1);
  assert.deepEqual(adapter.calls.map(c => c[0]), ['listSlots']);
  assert.deepEqual(adapter.calls[0][1].dates, ['2026-10-12', '2026-10-13']); // DoorDash sweeps two dates a tick
});

// 2026-10-22: DoorDash's slow sweep goes two dates per tick, so a table seen early in the sweep is held
// at once instead of after all 15 dates (x 2 party sizes) have been read through the pacer. A finished
// pass rests for the slow interval.
test('a DoorDash slow sweep checks two dates per tick, then rests for the slow interval', async () => {
  const { machine, adapter } = setup();
  const delays = [];
  for (let i = 0; i < 8; i++) delays.push((await machine.tick()).delayMs);
  const asked = adapter.calls.filter(c => c[0] === 'listSlots').map(c => c[1].dates);
  assert.deepEqual(asked.map(d => d.length), [2, 2, 2, 2, 2, 2, 2, 1]);
  assert.equal(new Set(asked.flat()).size, 15); // today..+14, once each
  assert.deepEqual(delays, [0, 0, 0, 0, 0, 0, 0, 600000]); // The Eighty Six rests 10 minutes (rand 0.5)
  await machine.tick();
  assert.deepEqual(adapter.calls.filter(c => c[0] === 'listSlots').at(-1)[1].dates, ['2026-10-12', '2026-10-13']);
});

// Tables that people give up are nearly always for the same day or the next, and a pass over every date takes long, so those two come
// back in between.
test('today and tomorrow come round again while the later dates of a DoorDash sweep go on', async () => {
  const c = ticking();
  const { machine, adapter } = setup({ clock: c.clock });
  for (let i = 0; i < 10; i++) { await machine.tick(); c.step(3 * 60_000); } // The Eighty Six is checked every 10 minutes
  assert.deepEqual(adapter.calls.map(x => x[1].dates.map(d => Number(d.slice(8))).join('+')),
    ['12+13', '14+15', '16+17', '18+19', '12+13', '20+21', '22+23', '24+25', '12+13', '26']);
});

// Each party size has a place of its own in the queue that every DoorDash restaurant shares, so one watched for three sizes comes
// round as soon as the others. In a release window it has the turns to itself, and the release date comes up every other call.
test('a slow DoorDash check asks for its party sizes at the same time, a fast one for one after the other', async () => {
  const log = async clock => {
    const out = [];
    const { machine } = setup({ clock, rules: forSizes(1, 2, 3), adapterPlan: { listSlots: async ({ partySize }) => {
      out.push(`asks ${partySize}`);
      await new Promise(r => setImmediate(r));
      out.push(`has ${partySize}`);
      return found([]);
    } } });
    await machine.tick();
    return out;
  };
  assert.deepEqual(await log(() => NOON), ['asks 1', 'asks 2', 'asks 3', 'has 1', 'has 2', 'has 3']);
  assert.deepEqual(await log(() => new Date('2026-10-12T13:00:00Z')), ['asks 1', 'has 1', 'asks 2', 'has 2', 'asks 3', 'has 3']);
});

// ----- told as soon as an answer is there -----
// A check on DoorDash waits for its turns, often for minutes. A table was told only when all of it was over.
// answers: what each date brings, in order; the check then waits. finish: how many messages had gone out by then, once it is over.
function answering(answers, { sizes = 1, ...options } = {}) {
  const waiting = [];
  const env = setup({ linkOnly: true, ...options, adapterPlan: { ...options.adapterPlan, listSlots: async ({ dates, partySize, onAnswer }) => {
    const all = dates.map((date, i) => ({ date, slots: [], unread: [], ...answers(date, i, partySize) }));
    for (const a of all) onAnswer(a);
    await new Promise(r => waiting.push(r));
    return { ...found(all.flatMap(a => a.slots)), unread: all.flatMap(a => a.unread) };
  } } });
  const check = env.machine.tick();
  const finish = async () => {
    await until(() => waiting.length === sizes);
    await new Promise(r => setTimeout(r, 20));
    const early = env.sent.length;
    for (const go of waiting) go();
    await check;
    return early;
  };
  return { ...env, finish };
}
const linked = sent => sent.filter(x => x.kind === 'slotAlert').map(x => /(\d+\/\d+) (\d+:\d+ [AP]M)/.exec(x.text)?.slice(1).join(' '));

test('a DoorDash table is told while the rest of its check still waits, and not again at the end', async () => {
  const { sent, store, finish } = answering((date, i) => (i ? {} : { slots: [slot(date, '19:00')] }));
  assert.equal(await finish(), 1);
  assert.deepEqual(linked(sent), ['10/12 7:00 PM']);
  assert.equal(store.readEvents().filter(e => e.kind === 'slot_alert').length, 1);
});

test('an alert that no chat app took is not tried a second time in the same check', async () => {
  const { sent, finish } = answering((date, i) => (i ? {} : { slots: [slot(date, '19:00')] }), { notify: () => null });
  await finish();
  assert.deepEqual(linked(sent), ['10/12 7:00 PM']);
});

test('of an answer with up to three new tables all are told at once; of one with more the best, and the others up to three when the check is over', async () => {
  const few = answering((date, i) => (i ? {} : { slots: ['17:00', '19:00', '21:00'].map(time => slot(date, time)) }));
  assert.equal(await few.finish(), 3);
  assert.deepEqual(linked(few.sent), ['10/12 7:00 PM', '10/12 5:00 PM', '10/12 9:00 PM']);
  const many = ['17:00', '18:45', '19:30', '20:30', '21:15'];
  const plenty = answering((date, i) => (i ? {} : { slots: many.map(time => slot(date, time)) }));
  assert.equal(await plenty.finish(), 1);
  assert.deepEqual(linked(plenty.sent), ['10/12 6:45 PM', '10/12 7:30 PM', '10/12 8:30 PM']);
  // Every answer full of tables: the best of each, and no more, since a check tells no more than three beyond that.
  const everywhere = answering(date => ({ slots: many.map(time => slot(date, time)) }), { rules: forSizes(2, 3), sizes: 2 });
  assert.equal(await everywhere.finish(), 4);
  assert.equal(everywhere.sent.length, 4);
});

// Whether DoorDash opens the link that the bot makes for a table with a button is not known. So the page of its day goes along, and the
// bot does not try to hold such a table: a try that finds no booking there would say so again every half hour.
const bar = { ...slot('2026-10-12', '19:00'), viaButton: true };
test('a table with a button is told with its link and the page of its day, by a bot that books as well', async () => {
  for (const linkOnly of [true, false]) {
    const { machine, sent, adapter, store } = setup({ linkOnly, rules: testModeOff, adapterPlan: { listSlots: found([bar]), hold: holdOk('h1') } });
    adapter.slotLink = s => (s.url ? `https://www.doordash.com${s.url}` : `https://www.doordash.com/the-page?date=${s.date}&party-size=${s.partySize}`);
    await machine.tick();
    assert.deepEqual([kinds(sent), adapter.calls.map(x => x[0])], [['slotAlert'], ['listSlots']]);
    const { text, link } = sent[0];
    assert.equal(link, `https://www.doordash.com${bar.url}`);
    assert.ok(text.includes(link), text);
    assert.ok(text.endsWith(`\nIf that link does not open the table, you can pick it on the restaurant's page: https://www.doordash.com/the-page?date=2026-10-12&party-size=2`), text);
    assert.equal(store.readEvents().find(e => e.kind === 'slot_alert').viaButton, true);
  }
});

test('beside a table with a button, a bot that books holds the best other table, also under a rule to book by itself', async () => {
  const book = r => ({ ...testModeOff(r), rules: [{ id: 'a1', type: 'auto', dateFrom: '2026-10-12', dateTo: '2026-10-12', timeFrom: '18:00', timeTo: '22:00', maxChargeUsd: 0, note: '' }] });
  for (const rules of [testModeOff, book]) {
    const { machine, sent, adapter } = setup({ rules, adapterPlan: { listSlots: found([bar, slot('2026-10-12', '21:15')]), hold: { ok: false, reason: 'gone' } } });
    await machine.tick();
    assert.deepEqual(adapter.calls.filter(x => x[0] === 'hold').map(x => x[1].time), ['21:15']);
    assert.deepEqual(kinds(sent).slice(0, 2), ['slotAlert', 'slotFound']);
  }
});

test('DashPass-only tables and tables that could not be read are told at once too', async () => {
  const { sent, finish } = answering((date, i) => ({ unread: [i ? { date, count: 1, dashpass: 0, times: [], raw: '{}' } : { date, count: 2, dashpass: 2, times: ['19:00', '19:15'] }] }));
  assert.equal(await finish(), 2);
  assert.deepEqual(sent.map(x => /DashPass members only|could not read it/.exec(x.text)?.[0]), ['DashPass members only', 'could not read it']);
});

test('an unwanted table is not told, early or late', async () => {
  const exclude = r => ({ ...r, rules: [{ id: 'x1', type: 'exclude', dateFrom: '2026-10-12', dateTo: '2026-10-12', timeFrom: '18:00', timeTo: '20:00', note: '' }] });
  const { sent, finish } = answering((date, i) => (i ? {} : { slots: [slot(date, '19:00')], unread: [{ date, count: 1, dashpass: 1, times: ['19:00'] }] }), { rules: exclude });
  assert.equal(await finish(), 0);
  assert.deepEqual(sent, []);
});

test('a restaurant that may hold still holds when its check is over; after a refused hold, it tells at once', async () => {
  const table = (date, i) => (i ? {} : { slots: [slot(date, '19:00')] });
  const holds = answering(table, { linkOnly: false, rules: testModeOff, adapterPlan: { hold: { ok: false, reason: 'gone' } } });
  assert.equal(await holds.finish(), 0);
  assert.deepEqual(holds.adapter.calls.map(x => x[0]), ['listSlots', 'hold']);
  const atTheBar = answering((_date, i) => (i ? {} : { slots: [bar] }), { linkOnly: false, rules: testModeOff }); // one it does not hold
  assert.equal(await atTheBar.finish(), 1);
  assert.deepEqual(kinds(atTheBar.sent), ['slotAlert']);
  const cooling = answering(table, { linkOnly: false, state: { holdCooldownUntil: '2026-10-12T17:00:00.000Z' } });
  assert.equal(await cooling.finish(), 1);
  assert.deepEqual(kinds(cooling.sent), ['slotAlert']);
});

test('of a restaurant that was removed while its check waits nothing is told', async () => {
  let removed = false;
  const { sent, finish } = answering((date, i) => { removed = true; return i ? {} : { slots: [slot(date, '19:00')] }; },
    { store: x => ({ ...x, get removed() { return { aborted: removed }; } }) });
  assert.equal(await finish(), 0);
  assert.deepEqual(sent, []);
});

// ----- a check that is cut short -----
test('a refusal for one party size takes the others out of the queue, and stands above an error', async () => {
  for (const first of ['error', 'ok']) {
    const seen = [];
    const { machine, store } = setup({ linkOnly: true, rules: forSizes(1, 2, 3), adapterPlan: { listSlots: async ({ partySize, dates, signal }) => {
      if (partySize === 1) return { ...found([]), status: first, httpStatus: first === 'ok' ? 200 : 500 };
      if (partySize === 2) return { ...found([]), status: 'rate_limited', httpStatus: 429, retryAfterSec: 90 };
      await new Promise(r => signal.addEventListener('abort', r, { once: true })); // it still waits for its turn
      seen.push(partySize);
      return { ...found([]), unasked: dates };
    } } });
    assert.equal((await machine.tick()).phase, 'backoff');
    assert.deepEqual([seen, store.readState().backoff.reason], [[3], 'rate_limited'], first);
    // As before, a refused check is not read again first: its dates have to wait for their next turn.
    assert.deepEqual(store.readObservations().map(o => [o.status, o.dates]), [['rate_limited', ['2026-10-12', '2026-10-13']]]);
  }
});

test('a party size whose search throws takes the others out of the queue, and the check fails as before', async () => {
  let left = 0;
  const { machine, sent, store } = setup({ linkOnly: true, rules: forSizes(1, 2, 3), adapterPlan: { listSlots: async ({ partySize, dates, signal, onAnswer }) => {
    if (partySize === 1) onAnswer({ date: dates[0], slots: [slot(dates[0], '19:00')], unread: [] });
    if (partySize === 2) throw new Error('page.evaluate: Target page, context or browser has been closed');
    if (!signal.aborted) await new Promise(r => signal.addEventListener('abort', r, { once: true }));
    left += 1;
    return { ...found([]), unasked: dates };
  } } });
  await assert.rejects(machine.tick(), /has been closed/);
  assert.deepEqual([left, linked(sent), store.readObservations().length], [2, ['10/12 7:00 PM'], 0]);
});

// The slow check that still waits when the restaurant's own window begins leaves the queue (createPacer).
test("a slow check cut short by the restaurant's own window makes way at once, keeps what it has read, and its dates come again later", async () => {
  const utc = time => new Date(`2026-10-12T${time}Z`); // four hours ahead of New York
  let at;
  let begins = null; // when the window begins that the next slow check meets
  let left; // how many of its dates have not had their turn then
  const { machine, adapter, store, sent } = setup({ linkOnly: true, clock: () => at, state: { backoff: { until: '2026-10-12T12:00:00.000Z', reason: 'blocked', step: 2 } },
    adapterPlan: { listSlots: async ({ dates }) => {
      if (!begins) return found([]);
      at = begins;
      begins = null;
      const read = dates.slice(0, dates.length - left);
      return { ...found(read.map(d => slot(d, '21:00'))), unasked: dates.slice(read.length) };
    } } });
  const check = time => { at = utc(time); return machine.tick(); };
  // Not one date had its turn: there is nothing to log, and nothing is known of how DoorDash answers.
  [begins, left] = [utc('12:58:00'), 2];
  assert.deepEqual(await check('12:57:30'), { delayMs: 0, phase: 'watching' });
  assert.deepEqual([store.readObservations(), machine.status().lastOkAt, store.readState().nextTickAt, store.readState().backoff.step], [[], null, '2026-10-12T12:58:00.000Z', 2]);
  assert.equal((await check('12:58:00')).phase, 'watching_fast');
  await check('13:05:00');
  // One had: what it brought counts.
  [begins, left] = [utc('20:58:00'), 1];
  assert.deepEqual(await check('20:57:30'), { delayMs: 0, phase: 'watching' });
  assert.deepEqual([store.readObservations().at(-1).dates, linked(sent)], [['2026-10-14'], ['10/14 9:00 PM']]);
  for (const time of ['20:58:00', '21:05:00', '21:06:00']) await check(time);
  assert.deepEqual(adapter.calls.filter(x => x[0] === 'listSlots').map(x => x[1].dates.map(d => Number(d.slice(8))).join('+')),
    ['12+13', '12+26', '12+13', '14+15', '12+26', '12+13', '14+15']);
});

test('a table is not counted as gone by a check that never asked for its date', async () => {
  const c = ticking();
  const days = ['2026-10-12', '2026-10-13'];
  const full = { ...found([slot(days[1], '19:00')]) };
  const cut = { ...found([]), unasked: [days[1]] };
  const { machine, sent } = setup({ linkOnly: true, clock: c.clock, adapterPlan: { listSlots: ({ dates }) => (dates[0] !== days[0] ? found([]) : c.n++ % 3 ? cut : full) } });
  c.n = 0;
  for (let i = 0; i < 12; i++) { await machine.tick(); c.step(5 * 60_000); }
  assert.equal(linked(sent).length, 1);
});

// The rest after a slow check was counted from its end, up to the window as it was far away at its start. A check on DoorDash can take
// minutes, one on Resy 20 s, and the window's first check came that much later.
test("the rest after a slow check ends when the restaurant's own window begins, however long the check took", async () => {
  const rest = async (make, from, takes, more) => {
    let at = new Date(from);
    const { machine } = make({ clock: () => at, ...more, adapterPlan: { listSlots: async () => { at = new Date(at.getTime() + takes); return found([]); } } });
    return (await machine.tick()).delayMs;
  };
  const twoMinutes = 2 * 60_000;
  assert.equal(await rest(setup, '2026-10-12T20:55:00Z', twoMinutes, { rules: r => ({ ...r, daysAhead: 1 }) }), 60_000); // it is 16:57 then
  // With only Saturday wanted, today and tomorrow have no turns of their own, and the pass rests.
  const saturday = r => ({ ...r, daysAhead: 1, wants: [{ days: ['sat'], timeFrom: '18:00', timeTo: '20:00' }] });
  assert.equal(await rest(setup, '2026-10-12T20:55:00Z', twoMinutes, { rules: saturday }), 60_000);
  assert.equal(await rest(setup, '2026-10-12T20:57:00Z', twoMinutes, { rules: saturday }), 0); // 16:59, a minute into the window
  assert.equal(await rest(setupCarbone, '2026-10-12T15:49:30Z', 20_000), 10_000); // Resy, at 11:49:50 with a window from 11:50
});

// Such a window is not in the schedule that the check began with.
test('after a check that a newly entered window cut short the next one comes at once', async () => {
  const c = ticking();
  const { machine } = setup({ clock: c.clock, rules: r => ({ ...r, daysAhead: 1 }), adapterPlan: { listSlots: [found([]), { ...found([]), unasked: ['2026-10-13'] }] } });
  assert.equal((await machine.tick()).delayMs, 10 * 60_000);
  c.step(5 * 60_000); // before its time, as when the login is read once more
  assert.equal((await machine.tick()).delayMs, 0);
});

test('switched off and on again, a DoorDash restaurant looks at today and tomorrow first, and its sweep goes on where it was', async () => {
  const c = ticking();
  const { machine, adapter } = setup({ clock: c.clock });
  for (let i = 0; i < 3; i++) { await machine.tick(); c.step(60_000); }
  machine.off();
  await machine.tick();
  await machine.tick();
  assert.deepEqual(adapter.calls.map(x => x[1].dates[0].slice(8)), ['12', '14', '16', '12', '18']);
});

// 2026-10-30: the shared DoorDash pacer lets fast checks go first and holds slow ones until the window ends.
test('a fast tick tells the adapter when its window ends; a slow tick, when its own next window opens', async () => {
  const nine = new Date('2026-10-12T13:00:00Z'); // 09:00 ET, inside 08:58-09:05
  const fast = setup({ clock: () => nine });
  await fast.machine.tick();
  assert.equal(fast.adapter.calls[0][1].fastUntil, Date.parse('2026-10-12T13:05:00Z'));
  const slow = setup(); // noon ET
  await slow.machine.tick();
  assert.deepEqual([slow.adapter.calls[0][1].fastUntil, slow.adapter.calls[0][1].ownWindowAt], [0, Date.parse('2026-10-12T20:58:00Z')]);
});

test('approval flow: hold, ask in the chat, confirm on tap, then stop watching', async () => {
  const { machine, store, sent, adapter } = setup({ rules: testModeOff,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  const ask = sent.find(x => x.kind === 'approval');
  assert.deepEqual(ask.buttons[0].map(b => b.action), ['ok:h1', 'no:h1']);
  assert.equal(machine.decide('h1', 'confirm'), 'accepted');
  await p;
  assert.ok(adapter.calls.some(c => c[0] === 'confirm'));
  assert.equal(store.readState().booked.reservationId, 'res-1');
  assert.equal(store.readState().hold, null);
  assert.ok(kinds(sent).includes('booked'));
  const before = adapter.calls.length;
  assert.equal((await machine.tick()).phase, 'booked');
  assert.equal(adapter.calls.length, before);
});

// The dashboard refuses to remove a restaurant while a table is held there. Until the platform has answered there is no hold to
// tell of, so the status says that one is being tried, also of a restaurant that was switched off meanwhile.
test('the status says when a hold is being tried, until the try is over', async () => {
  let answer;
  const { machine, adapter, root } = setup({ rules: testModeOff, adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: () => new Promise(r => { answer = r; }) } });
  assert.equal(machine.status().holding, false);
  const p = machine.tick();
  await until(() => answer);
  const r = root.readRules();
  r.restaurants[0].enabled = false;
  assert.equal(root.writeRules(r, 'dashboard').ok, true);
  const { phase, hold, awaiting, holding } = machine.status();
  assert.deepEqual({ phase, hold, awaiting, holding }, { phase: 'disabled', hold: null, awaiting: null, holding: true });
  answer({ ok: false, reason: 'gone' });
  await p;
  assert.equal(machine.status().holding, false);
  assert.equal(adapter.calls.filter(c => c[0] === 'hold').length, 1);
});

// A check can take minutes on DoorDash. Removed meanwhile, the restaurant would get a link, or a hold that nothing lets go of again.
test('a check that ends after its restaurant was removed sends no link and tries no hold', async () => {
  for (const linkOnly of [false, true]) {
    let answer;
    const { machine, adapter, sent, root } = setup({ rules: testModeOff, linkOnly, adapterPlan: { listSlots: () => new Promise(r => { answer = r; }), hold: holdOk('h1') } });
    const p = machine.tick();
    await until(() => answer);
    root.forgetRestaurant('eightysix');
    answer(found([slot('2026-10-20', '19:00')]));
    await p;
    assert.deepEqual([adapter.calls.map(c => c[0]), kinds(sent)], [['listSlots'], []], `links only: ${linkOnly}`);
  }
});

// With two apps on, the approval once waited for every app before the bot waited for a tap, so a ✅ tapped on the
// quick app found nothing waiting ("That table was already released.") while the hold was still live.
test('a tap on the quick app decides while the approval is still going out on a slow one', async () => {
  const quick = [];
  const slow = [];
  const notifier = createNotifier({ channels: [
    { name: 'telegram', photos: true, send: async alert => { quick.push(alert.kind); } },
    { name: 'discord', photos: true, send: alert => { slow.push(alert.kind); return new Promise(() => {}); } }, // never answers
  ] });
  const { machine, store, adapter } = setup({ rules: testModeOff, notifier,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') } });
  const p = machine.tick();
  await until(() => quick.includes('approval'));
  assert.ok(slow.includes('approval'), 'the slow app is still sending the approval');
  const waiting = machine.status().awaiting;
  assert.equal(machine.decide('h1', 'confirm'), 'accepted');
  assert.equal(waiting?.holdId, 'h1'); // the dashboard's "Waiting for you" shows it as well
  await p;
  assert.ok(adapter.calls.some(c => c[0] === 'confirm'));
  assert.equal(store.readState().booked.via, 'approve');
  assert.ok(quick.includes('booked'));
});

test('test mode stops before the final click and releases the hold', async () => {
  const { machine, store, sent, adapter } = setup({
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'confirm');
  await p;
  assert.ok(!adapter.calls.some(c => c[0] === 'confirm'));
  assert.ok(adapter.calls.some(c => c[0] === 'release'));
  assert.ok(kinds(sent).includes('testStop'));
  assert.equal(store.readState().booked, null);
});

test('no tap before the deadline releases the hold', async () => {
  const { machine, sent, adapter } = setup({ rules: testModeOff,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1', 10_050) } });
  await machine.tick(); // the deadline is 50 ms away
  assert.ok(adapter.calls.some(c => c[0] === 'release'));
  assert.match(sent.find(x => x.kind === 'released').text, /timed out/);
});

test('a cancel tap releases the hold', async () => {
  const { machine, sent, adapter } = setup({ rules: testModeOff,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'cancel');
  await p;
  assert.ok(adapter.calls.some(c => c[0] === 'release'));
  assert.match(sent.find(x => x.kind === 'released').text, /cancelled/);
});

test('an auto rule books without asking when the charge is within the cap', async () => {
  const { machine, store, sent } = setup({
    rules: r => ({ ...r, testMode: false, rules: [{ id: 'a1', type: 'auto', dateFrom: '2026-10-20', dateTo: '2026-10-20', timeFrom: null, timeTo: null, maxChargeUsd: null, note: '' }] }),
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'),
      checkout: { chargeNowUsd: 300, requireCard: false, seating: '', policyText: '', dashpassExclusive: false } } });
  await machine.tick();
  assert.ok(!kinds(sent).includes('approval'));
  assert.equal(store.readState().booked.via, 'auto');
});

// A cap says what a table may cost. A price that the bot cannot read may be more than that, so it asks, and the question says why.
test('a price that cannot be read is over every cap: the bot asks, and says so', async () => {
  const auto = maxChargeUsd => r => ({ ...r, testMode: false, rules: [{ id: 'a1', type: 'auto', dateFrom: '2026-10-20', dateTo: '2026-10-20', timeFrom: null, timeTo: null, maxChargeUsd, note: '' }] });
  const plan = chargeNowUsd => ({ listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), checkout: { chargeNowUsd, requireCard: false, seating: '', policyText: '', dashpassExclusive: false } });
  for (const cap of [0, 500]) {
    const { machine, store, sent, adapter } = setup({ rules: auto(cap), adapterPlan: plan(null) });
    const p = machine.tick();
    await until(() => kinds(sent).includes('approval'));
    assert.match(sent.find(x => x.kind === 'approval').text, /^Charge now: the bot could not read it\. Look at the price on the restaurant's page before you confirm\.$/m);
    machine.decide('h1', 'cancel');
    await p;
    assert.deepEqual([adapter.calls.some(c => c[0] === 'confirm'), store.readState().booked], [false, null], `${cap}`);
  }
  const noCap = setup({ rules: auto(null), adapterPlan: plan(null) }); // with no cap any price will do
  await noCap.machine.tick();
  assert.equal(noCap.store.readState().booked.via, 'auto');
});

// A fee for cancelling late can be $50 a person, and a rule books without the question that names it. Nor does it ask for the seating,
// which can be the bar or a table outside.
test("a booking that a rule made names the seating and the restaurant's policy, on both platforms, and one that was confirmed does not again", async () => {
  const policyText = `Cancel 24 hours ahead, or pay $50 a person. ${'More of it. '.repeat(40)}`;
  const auto = { id: 'a1', type: 'auto', dateFrom: '2026-10-20', dateTo: '2026-10-21', timeFrom: null, timeTo: null, maxChargeUsd: null, note: '' };
  const costs = { chargeNowUsd: 0, requireCard: true, seating: '', dashpassExclusive: false };
  const on = {
    DoorDash: (rules, checkout) => setup({ rules: r => ({ ...r, testMode: false, rules }), adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), checkout } }),
    Resy: (rules, checkout) => setupCarbone({ over: { testMode: false, rules }, adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000), checkout } }),
  };
  const told = { DoorDash: 'Tue 10/20 7:00 PM · for 2', Resy: 'Wed 10/21 7:00 PM · for 4' };
  for (const [platform, start] of Object.entries(on)) {
    const bookedSays = async (rules, checkout) => {
      const { machine, sent } = start(rules, checkout);
      const p = machine.tick();
      if (!rules.length) {
        await until(() => kinds(sent).includes('approval'));
        machine.decide('h1', 'confirm');
      }
      await p;
      return sent.find(x => x.kind === 'booked').text.split('\n');
    };
    const [first, last] = [`🎉 Booked! ${told[platform]}`, `If you cannot make it, cancel it yourself on ${platform}.`];
    const seating = 'Bar - high top';
    assert.deepEqual(await bookedSays([auto], { ...costs, seating, policyText }), [`${first} (auto-book rule)`, `Seating: ${seating}`, `Policy: ${policyText.slice(0, 400)}`, last]);
    assert.deepEqual(await bookedSays([auto], { ...costs, policyText: '' }), [`${first} (auto-book rule)`, last]);
    assert.deepEqual(await bookedSays([], { ...costs, seating, policyText }), [first, last]); // the question had both
  }
});

// A hold can take a minute and a half to open, and the restaurant can be switched off meanwhile. Its rule would book the table all the
// same.
test('a restaurant switched off while its table is being held is not booked by its rule: the table goes back, and the person hears it', async () => {
  const auto = r => ({ ...r, testMode: false, rules: [{ id: 'a1', type: 'auto', dateFrom: '2026-10-20', dateTo: '2026-10-20', timeFrom: null, timeTo: null, maxChargeUsd: null, note: '' }] });
  const turn = (root, on) => {
    const r = root.readRules();
    r.restaurants[0].enabled = on;
    assert.equal(root.writeRules(r, 'dashboard').ok, true);
  };
  for (const [when, letGo] of [['hold', true], ['checkout', true], ['hold', false]]) {
    let answer;
    const late = () => new Promise(r => { answer = r; });
    const { machine, store, sent, adapter, root } = setup({ rules: auto, adapterPlan: {
      listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), [when]: late,
      ...(letGo ? {} : { release: () => { throw new Error('no answer'); } }) } });
    const p = machine.tick();
    await until(() => answer);
    turn(root, false);
    answer(when === 'hold' ? holdOk('h1') : { chargeNowUsd: 0, requireCard: false, seating: '', policyText: '', dashpassExclusive: false });
    await p;
    assert.deepEqual(adapter.calls.map(c => c[0]).filter(c => ['confirm', 'findConfirm', 'release'].includes(c)), ['release'], when);
    assert.deepEqual([store.readState().booked, store.readState().hold], [null, null]);
    assert.deepEqual(kinds(sent), ['slotFound', 'released']);
    assert.match(sent[1].text, letGo ? /^↩ Released the held table \(cancelled\): / : /^↩ Could not release the held table: /);
    assert.deepEqual(store.readEvents().filter(e => e.kind === 'released').map(e => [e.holdId, e.why, e.released]), [['h1', 'switched_off', letGo]]);
    // Nobody was asked about the table, so it is not quiet for half an hour: switched on again, the rule may have it.
    turn(root, true);
    const next = machine.tick();
    await until(() => adapter.calls.filter(c => c[0] === when).length === 2);
    answer(when === 'hold' ? holdOk('h1') : { chargeNowUsd: 0, requireCard: false, seating: '', policyText: '', dashpassExclusive: false });
    await next;
    assert.equal(store.readState().booked.via, 'auto');
  }
  // A tap is the person's own word, and goes through as before.
  const asked = setup({ rules: testModeOff, adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') } });
  const p = asked.machine.tick();
  await until(() => kinds(asked.sent).includes('approval'));
  turn(asked.root, false);
  assert.equal(asked.machine.decide('h1', 'confirm'), 'accepted');
  await p;
  assert.equal(asked.store.readState().booked.via, 'approve');
});

// The same for whatever else takes back, while the table is being held, what lets the bot book it by itself.
const ruleFor = (more = {}) => ({ id: 'a1', type: 'auto', dateFrom: '2026-10-20', dateTo: '2026-10-20', timeFrom: '18:00', timeTo: '20:00', maxChargeUsd: 25, note: '', ...more });
const pauseTill = to => ({ id: 'p1', from: '2026-10-12T11:59', to, source: 'telegram' });
const NOT_ANY_MORE = [ // what, why the event says, and the change; found on Tuesday 10/20 at 19:00, for a charge of 20 dollars
  ['Pause all', 'paused', r => { r.pauses.push(pauseTill(null)); }],
  ['a pause with an end', 'paused', r => { r.pauses.push(pauseTill('2026-10-12T12:30')); }],
  ['Links only', 'links_only', (r, x) => { x.linkOnly = true; }],
  ['the rule deleted', 'no_rule', (r, x) => { x.rules = []; }],
  ['its days changed', 'no_rule', (r, x) => { x.rules = [ruleFor({ dateFrom: '2026-10-21', dateTo: '2026-10-22' })]; }],
  ['its times changed', 'no_rule', (r, x) => { x.rules = [ruleFor({ timeFrom: '19:15' })]; }],
  ['its cap lowered', 'no_rule', (r, x) => { x.rules = [ruleFor({ maxChargeUsd: 19 })]; }],
  ['the day excluded', 'no_rule', (r, x) => { x.rules.push({ ...ruleFor(), id: 'x1', type: 'exclude' }); }],
  ['the day not wanted', 'no_rule', (r, x) => { x.wants = [{ days: ['fri', 'sat'], timeFrom: null, timeTo: null }]; }],
  ['its party size not watched', 'party_size', (r, x) => { Object.assign(x, { partySize: 4, partySizes: [4] }); }],
  ['its date beyond Days ahead', 'days_ahead', (r, x) => { x.daysAhead = 7; }],
];
const changeRules = (root, change) => {
  const r = root.readRules();
  change(r, r.restaurants[0]);
  assert.equal(root.writeRules(r, 'dashboard').ok, true);
};
const COSTS_20 = { chargeNowUsd: 20, requireCard: false, seating: '', policyText: '', dashpassExclusive: false };
const lastSteps = adapter => adapter.calls.map(c => c[0]).filter(c => ['confirm', 'findConfirm', 'release'].includes(c));

test('a table is not booked by its rule once the bot is paused, the restaurant is on links only, or the bot would not pick it any more', async () => {
  for (const [what, why, change] of NOT_ANY_MORE) {
    let answer;
    const { machine, store, sent, adapter, root } = setup({ rules: r => ({ ...r, testMode: false, rules: [ruleFor()] }),
      adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), checkout: () => new Promise(r => { answer = r; }) } });
    const before = root.readRules();
    const p = machine.tick();
    await until(() => answer);
    changeRules(root, change);
    answer(COSTS_20);
    await p;
    assert.deepEqual(lastSteps(adapter), ['release'], what);
    assert.deepEqual([store.readState().booked, store.readState().hold], [null, null], what);
    assert.deepEqual(kinds(sent), ['slotFound', 'released'], what);
    assert.match(sent[1].text, /^↩ Released the held table \(cancelled\): /, what);
    assert.deepEqual(store.readEvents().filter(e => e.kind === 'released').map(e => [e.holdId, e.why, e.released]), [['h1', why, true]], what);
    // Nobody was asked about it, so it is not quiet afterwards: with the rules as they were, the bot books it at once.
    assert.equal(root.writeRules(before, 'dashboard').ok, true);
    answer = null;
    const next = machine.tick();
    await until(() => answer);
    answer(COSTS_20);
    await next;
    assert.equal(store.readState().booked?.via, 'auto', what);
  }
});

// An evening runs past midnight. Taken for a day further off, a late table of the last evening would be held and let go again, at every
// check.
test('the last of Days ahead ends at six the next morning: until then a table is booked by its rule, and after it no more', async () => {
  const always = ruleFor({ dateFrom: '2026-10-12', dateTo: '2026-10-31', timeFrom: null, timeTo: null });
  for (const [daysAhead, date, time, books] of [ // today is 10/12
    [0, '2026-10-12', '23:45', true], [0, '2026-10-13', '00:15', true], [0, '2026-10-13', '05:59', true],
    [0, '2026-10-13', '06:00', false], [0, '2026-10-13', '19:00', false], [0, '2026-10-14', '00:15', false],
    [8, '2026-10-21', '00:30', true], [7, '2026-10-21', '00:30', false],
  ]) {
    const { machine, store, adapter } = setup({ rules: r => ({ ...r, testMode: false, daysAhead, rules: [always] }),
      adapterPlan: { listSlots: found([slot(date, time)]), hold: holdOk('h1'), checkout: COSTS_20 } });
    await machine.tick();
    assert.deepEqual([store.readState().booked?.via ?? null, lastSteps(adapter)], books ? ['auto', ['confirm']] : [null, ['release']], `${daysAhead} days ahead: ${date} ${time}`);
  }
});

test('a rule that still covers the table books it, whatever else changed while it was being held', async () => {
  const changes = [
    ['a pause that is over', r => { r.pauses.push({ ...pauseTill('2026-10-12T12:00'), from: '2026-10-12T09:00' }); }],
    ['a pause that has not begun', r => { r.pauses.push({ ...pauseTill(null), from: '2026-10-12T12:01' }); }],
    ['another rule in its place', (r, x) => { x.rules = [ruleFor({ id: 'a2', timeFrom: null, timeTo: null, maxChargeUsd: 20 })]; }],
    ['the restaurant renamed', (r, x) => { x.name = 'Another name'; }],
    ['another party size beside it', (r, x) => { Object.assign(x, { partySize: 4, partySizes: [4, 2] }).schedule.fastOffsetsDays = [14]; }],
    ['its date the last of Days ahead', (r, x) => { x.daysAhead = 8; }],
  ];
  for (const [what, change] of changes) {
    let answer;
    const { machine, store, adapter, root } = setup({ rules: r => ({ ...r, testMode: false, rules: [ruleFor()] }),
      adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), checkout: () => new Promise(r => { answer = r; }) } });
    const p = machine.tick();
    await until(() => answer);
    changeRules(root, change);
    answer(COSTS_20);
    await p;
    assert.deepEqual([store.readState().booked?.via, lastSteps(adapter)], ['auto', ['confirm']], what);
  }
});

test('a table the person confirmed is booked, also when the bot may not book by itself any more', async () => {
  for (const [what, , change] of NOT_ANY_MORE) {
    // The rule asks: the charge is over its cap.
    const { machine, store, sent, adapter, root } = setup({ rules: r => ({ ...r, testMode: false, rules: [ruleFor()] }),
      adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), checkout: { ...COSTS_20, chargeNowUsd: 30 } } });
    const p = machine.tick();
    await until(() => kinds(sent).includes('approval'));
    changeRules(root, change);
    assert.equal(machine.decide('h1', 'confirm'), 'accepted', what);
    await p;
    assert.deepEqual([store.readState().booked?.via, lastSteps(adapter)], ['approve', ['confirm']], what);
  }
});

// The DoorDash restaurants are one group. Once one of them is booked, the others' auto rules ask first,
// so the bot never books two of them by itself.
test('an auto rule asks instead when another restaurant is already booked', async () => {
  const { machine, sent, adapter } = setup({
    rules: r => ({ ...r, testMode: false, rules: [{ id: 'a1', type: 'auto', dateFrom: '2026-10-20', dateTo: '2026-10-20', timeFrom: null, timeTo: null, maxChargeUsd: null, note: '' }] }),
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') },
    othersBooked: () => true });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  assert.ok(!adapter.calls.some(c => c[0] === 'confirm'));
  assert.doesNotMatch(sent.find(x => x.kind === 'slotFound').text, /auto-book/);
  machine.decide('h1', 'cancel');
  await p;
});

// 2026-11-10: DoorDash counting slots that the parser cannot read must reach the user, with the day's
// link, instead of reading as "no tables"; the count goes into the observation as a record.
test('slots DoorDash counts but the bot could not read send the day once, and the count is recorded', async () => {
  const { machine, store, sent } = setup({
    adapterPlan: { listSlots: { status: 'ok', httpStatus: 200, slots: [], ms: 3, unread: [{ date: '2026-10-12', count: 2 }], counted: 2 } } });
  await machine.tick();
  await machine.tick(); // the same day, still unread: no second message
  const alerts = sent.filter(x => /could not read them/.test(x.text));
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /shows 2 tables/);
  assert.equal(store.readObservations()[0].counted, 2);
  assert.ok(store.readEvents(50).some(e => e.kind === 'slots_unread'));
});

// A browser call Chrome never answers (seen live) must end the tick or the try, never stall the loop
// (playwright-core 1.64 sends title, locator.count, close and others with no timeout).
const never = () => new Promise(() => {});

test('a session check Chrome never answers fails the tick instead of stalling it', { timeout: 5000 }, async () => {
  const { machine } = setup({ state: { sessionCheckedAt: null }, adapterPlan: { checkSession: never }, callLimitMs: { session: 20 } });
  await assert.rejects(machine.tick(), /session check: no answer/);
});

test('a hold Chrome never answers ends the try with the link instead of stalling it', { timeout: 5000 }, async () => {
  const { machine, sent } = setup({ adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: never }, callLimitMs: { hold: 20 } });
  await machine.tick();
  assert.ok(kinds(sent).includes('holdError'));
});

test('a confirm Chrome never answers counts as a possible booking', { timeout: 5000 }, async () => {
  const { machine, store } = setup({
    rules: r => ({ ...r, testMode: false, rules: [{ id: 'a1', type: 'auto', dateFrom: '2026-10-20', dateTo: '2026-10-20', timeFrom: null, timeTo: null, maxChargeUsd: null, note: '' }] }),
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), confirm: never }, callLimitMs: { confirm: 20 } });
  await machine.tick();
  assert.equal(store.readState().booked.uncertain, true);
});

// A table read in a check that then meets a 429 is not dropped.
test('a slot read in a check that ended in a 429 still sends its link', async () => {
  const { machine, sent } = setup({
    adapterPlan: { listSlots: { status: 'rate_limited', httpStatus: 429, slots: [slot('2026-10-20', '19:00')], ms: 3, retryAfterSec: 120 } } });
  await machine.tick();
  assert.ok(sent.some(x => x.kind === 'slotAlert' && x.text.includes('checkout?date=2026-10-20')));
  assert.ok(kinds(sent).includes('blocked'));
});

// An approval that no chat app delivered does not count as asked: the hold would lapse unseen and the
// same table stay quiet for 30 minutes.
test('an approval that could not be sent releases the hold and leaves the slot to try again', async () => {
  const { machine, adapter } = setup({ adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1', 10_050) },
    notify: kind => (kind === 'approval' ? null : {}), sleep: async () => {} });
  await machine.tick();
  assert.ok(adapter.calls.some(c => c[0] === 'release'));
  await machine.tick();
  assert.equal(adapter.calls.filter(c => c[0] === 'hold').length, 2);
});

test('a link alert that could not be sent goes out again on the next check', async () => {
  let fail = true;
  const { machine, sent } = setup({ state: { holdCooldownUntil: new Date(NOON.getTime() + 600_000).toISOString() },
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]) }, notify: kind => (kind === 'slotAlert' && fail ? null : {}) });
  await machine.tick();
  fail = false;
  await machine.tick();
  assert.equal(sent.filter(x => x.kind === 'slotAlert').length, 2);
});

// DoorDash can count tables that the parser cannot read. Its answer is kept, to see why.
test("slots the bot could not read keep DoorDash's answer on disk, named in the event", async () => {
  const { machine, store } = setup({
    adapterPlan: { listSlots: { status: 'ok', httpStatus: 200, slots: [], ms: 3, unread: [{ date: '2026-10-12', count: 2, raw: '{"answer":1}' }], counted: 2 } } });
  await machine.tick();
  const ev = store.readEvents(50).find(e => e.kind === 'slots_unread');
  assert.ok(ev?.file, 'the event names the saved answer');
  assert.equal(fs.readFileSync(ev.file, 'utf8'), '{"answer":1}');
});

// A restaurant set to links only gets the slot's link and no hold, even under an auto rule, and its
// status says so.
test('a restaurant set to links only sends the link and never holds', async () => {
  const root = createStore(seededDir('ts-machine-'));
  const r = root.readRules();
  r.restaurants[0] = { ...r.restaurants[0], testMode: false, linkOnly: true,
    rules: [{ id: 'a1', type: 'auto', dateFrom: '2026-10-20', dateTo: '2026-10-20', timeFrom: null, timeTo: null, maxChargeUsd: null, note: '' }] };
  assert.equal(root.writeRules(r, 'dashboard').ok, true);
  const store = root.forRestaurant('eightysix');
  store.writeState({ sessionCheckedAt: NOON.toISOString() });
  const sent = [];
  const adapter = createFakeAdapter({ listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') });
  const machine = createMachine({ adapter, store, notifier: { send: async (kind, text) => { sent.push({ kind, text }); return {}; } }, now: () => NOON, rand: () => 0.5 });
  await machine.tick();
  assert.ok(!adapter.calls.some(c => c[0] === 'hold'));
  assert.ok(sent.some(x => x.kind === 'slotAlert' && x.text.includes('checkout?date=2026-10-20')));
  assert.equal(machine.status().linkOnly, true);
});

// 2026-12-02: the tables the bot "could not read" were DashPass-only. The alert says so, with the times,
// instead of blaming the bot; their answer is understood now, so it is not kept.
test('DashPass-only tables are announced with their times, as DashPass-only', async () => {
  const { machine, store, sent } = setup({
    adapterPlan: { listSlots: { status: 'ok', httpStatus: 200, slots: [], ms: 3, counted: 2,
      unread: [{ date: '2026-10-12', count: 2, dashpass: 2, times: ['20:45', '21:00'], raw: '{"answer":1}' }] } } });
  await machine.tick();
  const alert = sent.find(x => /DashPass/.test(x.text));
  assert.ok(alert, 'a DashPass alert went out');
  assert.match(alert.text, /8:45 PM, 9:00 PM/);
  assert.doesNotMatch(alert.text, /could not read them/);
  const ev = store.readEvents(50).find(e => e.kind === 'dashpass_only');
  assert.deepEqual([ev?.count, ev?.dashpass, ev?.file], [2, 2, null]);
});

// The switch "Tables for DashPass members" (2026-12-27): people without DashPass cannot book these.
test('with DashPass tables switched off only those stay untold, and switched on again the open ones are told', async () => {
  const c = ticking(NOON.getTime());
  const { machine, root, store, sent } = setup({ linkOnly: true, clock: c.clock, adapterPlan: { listSlots: { ...found([slot('2026-10-12', '19:00')]),
    unread: [{ date: '2026-10-12', count: 2, dashpass: 2, times: ['20:45'], raw: '{}' }, { date: '2026-10-13', count: 1, dashpass: 0, times: [], raw: '{}' }] } } });
  const turn = on => assert.equal(root.writeRules({ ...root.readRules(), alertDashPassTables: on }, 'dashboard').ok, true);
  const told = () => ['Book it', 'DashPass', 'could not read'].map(words => sent.filter(x => x.text.includes(words)).length);
  turn(false);
  for (let i = 0; i < 2; i++) { await machine.tick(); c.step(); }
  assert.deepEqual(told(), [1, 0, 1]);
  assert.ok(!store.readEvents(50).some(e => e.kind === 'dashpass_only'));
  turn(true);
  for (let i = 0; i < 2; i++) { await machine.tick(); c.step(); }
  assert.deepEqual(told(), [1, 1, 1]);
});

test('with DashPass tables switched off, tables that could not be read are counted without them', async () => {
  for (const [on, tables] of [[true, '3 tables'], [false, '1 table']]) {
    const { machine, root, store, sent } = setup({ linkOnly: true,
      adapterPlan: { listSlots: { ...found([]), unread: [{ date: '2026-10-12', count: 3, dashpass: 2, times: [], raw: '{}' }] } } });
    assert.equal(root.writeRules({ ...root.readRules(), alertDashPassTables: on }, 'dashboard').ok, true);
    await machine.tick();
    assert.match(sent.find(x => x.text.includes('could not read'))?.text ?? '', new RegExp(`shows ${tables} for`));
    assert.match(machine.status().lastError, new RegExp(`^Could not read ${tables.replace(' ', ' DoorDash ')} `));
    const { count, dashpass } = store.readEvents(50).find(e => e.kind === 'slots_unread');
    assert.deepEqual([count, dashpass], [3, 2]); // the log keeps what DoorDash said
  }
});

test('isBooked says whether this restaurant holds a booking', async () => {
  const { machine } = setup({
    rules: r => ({ ...r, testMode: false, rules: [{ id: 'a1', type: 'auto', dateFrom: '2026-10-20', dateTo: '2026-10-20', timeFrom: null, timeTo: null, maxChargeUsd: null, note: '' }] }),
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') } });
  assert.equal(machine.isBooked(), false);
  await machine.tick();
  assert.equal(machine.isBooked(), true);
});

test('an auto rule over its charge cap falls back to asking', async () => {
  const { machine, sent } = setup({
    rules: r => ({ ...r, testMode: false, rules: [{ id: 'a1', type: 'auto', dateFrom: '2026-10-20', dateTo: '2026-10-20', timeFrom: null, timeTo: null, maxChargeUsd: 50, note: '' }] }),
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'),
      checkout: { chargeNowUsd: 120, requireCard: false, seating: '', policyText: '', dashpassExclusive: false } } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'cancel');
  await p;
});

test('an excluded date is never held', async () => {
  const { machine, adapter } = setup({
    rules: r => ({ ...r, rules: [{ id: 'x1', type: 'exclude', dateFrom: '2026-10-20', dateTo: '2026-10-20', timeFrom: null, timeTo: null, note: '' }] }),
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]) } });
  await machine.tick();
  assert.ok(!adapter.calls.some(c => c[0] === 'hold'));
});

test('a lost race tries the next candidates, at most three, closest to 19:00 first', async () => {
  const { machine, sent, adapter } = setup({
    adapterPlan: { listSlots: found(['18:00', '19:00', '20:00', '21:00'].map(t => slot('2026-10-20', t))), hold: { ok: false, reason: 'gone' } } });
  await machine.tick();
  const holds = adapter.calls.filter(c => c[0] === 'hold');
  assert.equal(holds.length, 3);
  assert.equal(holds[0][1].time, '19:00');
  assert.ok(kinds(sent).includes('lost'));
});

// The first session check after a wake-up or a restart can read a logout that is none: it would send 🔑 and, a minute
// later, 🔓. So one logout reading is only a doubt: the session is checked again a minute later, nothing is watched
// meanwhile, and only a second logout reading alerts.
test('a logout reading alone alerts nobody: the check a minute later finds the session, and watching goes on', async () => {
  let t = NOON.getTime();
  const { machine, sent, store, adapter } = setup({ clock: () => new Date(t), state: { sessionCheckedAt: null },
    adapterPlan: { checkSession: ['logged_out', 'ok'] } });
  assert.equal((await machine.tick()).delayMs, 60_000);
  t += 60_000;
  assert.equal((await machine.tick()).phase, 'watching');
  assert.deepEqual(adapter.calls.map(c => c[0]), ['checkSession', 'checkSession', 'listSlots']);
  assert.deepEqual(kinds(sent), []);
  assert.equal(store.readState().loggedOut, false);
  assert.deepEqual(store.readEvents().map(e => e.kind).filter(k => /^log/.test(k)), ['logout_suspected', 'logout_unconfirmed']);
});

test('a second logout reading a minute later alerts, and the login coming back says so', async () => {
  let t = NOON.getTime();
  const { machine, sent, store, adapter } = setup({ clock: () => new Date(t), state: { sessionCheckedAt: null },
    adapterPlan: { checkSession: ['logged_out', 'logged_out', 'ok'] } });
  await machine.tick();
  t += 30_000; // too early for the second reading
  assert.equal((await machine.tick()).delayMs, 30_000);
  assert.deepEqual([adapter.calls.length, kinds(sent)], [1, []]);
  t += 30_000;
  const r = await machine.tick();
  assert.deepEqual([r.phase, r.delayMs, kinds(sent), store.readState().loggedOut], ['logged_out', 60_000, ['login'], true]);
  t += 60_000;
  assert.equal((await machine.tick()).phase, 'watching');
  assert.deepEqual(kinds(sent), ['login', 'status']);
});

test('logged out: a 401 is checked again a minute later, then alerts, re-checks every minute, resumes once the session is back', async () => {
  let t = NOON.getTime();
  const { machine, sent, store } = setup({ clock: () => new Date(t), adapterPlan: {
    listSlots: [{ status: 'logged_out', httpStatus: 401, slots: [], ms: 3 }, found([])],
    checkSession: ['logged_out', 'logged_out', 'ok'] } });
  const r1 = await machine.tick();
  assert.equal(r1.delayMs, 60000);
  assert.equal(store.readState().loggedOut, false);
  t += 60_000;
  assert.equal((await machine.tick()).phase, 'logged_out');
  assert.equal(store.readState().loggedOut, true);
  t += 60_000;
  assert.equal((await machine.tick()).phase, 'logged_out');
  t += 60_000;
  assert.equal((await machine.tick()).phase, 'watching');
  assert.ok(kinds(sent).includes('login'));
  assert.ok(kinds(sent).includes('status'));
  assert.equal(store.readState().loggedOut, false);
});

// A doubt is a question for the next minute. One left behind by a sleep, a backoff or a restart proves nothing
// later on: the first reading after it only doubts again, like the first after a wake-up.
test('a doubt from before a sleep proves nothing: the first logout reading after waking only doubts again', async () => {
  let t = NOON.getTime();
  const { machine, sent, store } = setup({ clock: () => new Date(t), state: { sessionCheckedAt: null }, adapterPlan: { checkSession: 'logged_out' } });
  await machine.tick();
  t += 8 * 3_600_000; // the computer slept through the check a minute later
  assert.deepEqual([(await machine.tick()).delayMs, kinds(sent)], [60_000, []]);
  t += 60_000;
  assert.equal((await machine.tick()).phase, 'logged_out');
  assert.deepEqual(kinds(sent), ['login']);
  // A doubt dropped unconfirmed is logged, so the daily summary can count them.
  assert.deepEqual(store.readEvents().filter(e => /^log/.test(e.kind)).map(e => [e.kind, e.source ?? null]),
    [['logout_suspected', 'session'], ['logout_doubt_expired', 'session'], ['logout_suspected', 'session'], ['logged_out', null]]);
});

// A challenge on the confirming check wrote sessionCheckedAt, so once the backoff ended the stale doubt was dropped
// and no session check was due for six hours. For a link-only Resy restaurant that check is the only thing that can
// see a logout. A doubt that expires is checked again at once.
test('a doubt whose second check meets a challenge is checked again once the backoff ends', async () => {
  let t = NOON.getTime();
  const { machine, sent, adapter } = setup({ clock: () => new Date(t), state: { sessionCheckedAt: null },
    adapterPlan: { checkSession: ['logged_out', 'challenge', 'logged_out'] } });
  await machine.tick();
  t += 60_000;
  await machine.tick(); // the second reading meets a puzzle: 30 minutes off
  t += 30 * 60_000;
  await machine.tick(); // the doubt is stale: the session is read again, and a logout there is a new doubt
  assert.deepEqual([adapter.calls.filter(c => c[0] === 'checkSession').length, kinds(sent)], [3, ['challenge']]);
  t += 60_000;
  assert.equal((await machine.tick()).phase, 'logged_out');
  assert.deepEqual(kinds(sent), ['challenge', 'login']);
});

test('a clock set back does not stretch the wait for the second reading', async () => {
  let t = NOON.getTime();
  const { machine, sent, adapter } = setup({ clock: () => new Date(t), state: { sessionCheckedAt: null }, adapterPlan: { checkSession: 'logged_out' } });
  await machine.tick();
  t -= 2 * 3_600_000;
  assert.equal((await machine.tick()).delayMs, 60_000);
  assert.deepEqual([adapter.calls.filter(c => c[0] === 'checkSession').length, kinds(sent)], [2, []]);
});

test('after a restart, the first logout reading only doubts again', async () => {
  let t = NOON.getTime();
  const { machine, sent, store, adapter } = setup({ clock: () => new Date(t), state: { sessionCheckedAt: null }, adapterPlan: { checkSession: 'logged_out' } });
  await machine.tick();
  // run.mjs starts main.mjs again: a new machine on the same files.
  const notifier = { send: async (kind, text) => { sent.push({ kind, text }); return {}; } };
  const again = createMachine({ adapter, store, notifier, now: () => new Date(t), rand: () => 0.5 });
  t += 60_000;
  await again.tick();
  assert.deepEqual(kinds(sent), []);
  t += 60_000;
  assert.equal((await again.tick()).phase, 'logged_out');
  assert.deepEqual(kinds(sent), ['login']);
});

// The doubt lives in memory only, so while one waits, the files must still say a session check is due.
test('a restart while a logout reading waits for its confirmation checks the session at its first slow tick', async () => {
  let t = NOON.getTime();
  const { machine, sent, store, adapter } = setup({ clock: () => new Date(t), adapterPlan: {
    listSlots: found([slot('2026-10-20', '19:00')]), hold: { ok: false, reason: 'logged_out' }, checkSession: 'logged_out' } });
  await machine.tick(); // a hold meets a login wall
  t += 3_000;
  await machine.tick(); // the session check reads a logout too, which a reading a minute after the hold's confirms
  const notifier = { send: async (kind, text) => { sent.push({ kind, text }); return {}; } };
  const again = createMachine({ adapter, store, notifier, now: () => new Date(t), rand: () => 0.5 });
  t += 60_000;
  await again.tick();
  assert.deepEqual(adapter.calls.map(c => c[0]), ['listSlots', 'hold', 'checkSession', 'checkSession']);
  t += 60_000;
  assert.equal((await again.tick()).phase, 'logged_out');
  assert.deepEqual(kinds(sent).filter(k => k === 'login'), ['login']);
});

// A restaurant that only sends links watches from the anonymous watch tab and needs no login, so a logout, in
// doubt or confirmed, stops none of its watching.
test('a link-only restaurant goes on watching and linking while its login is in doubt and then out', async () => {
  let t = NOON.getTime();
  const { machine, sent, store, adapter } = setup({ linkOnly: true, clock: () => new Date(t), state: { sessionCheckedAt: null },
    adapterPlan: { checkSession: 'logged_out', listSlots: found([slot('2026-10-20', '19:00')]) } });
  assert.equal((await machine.tick()).phase, 'watching'); // the first logout reading is only a doubt
  t += 30_000;
  await machine.tick(); // the doubt waits for its second reading, and watching goes on meanwhile
  t += 30_000;
  assert.equal((await machine.tick()).phase, 'watching'); // the second reading confirms the logout
  assert.deepEqual(adapter.calls.map(c => c[0]), ['checkSession', 'listSlots', 'listSlots', 'checkSession', 'listSlots']);
  assert.equal(store.readState().loggedOut, true);
  assert.deepEqual(kinds(sent), ['slotAlert', 'loginLinks']);
  assert.match(sent[1].text, /logged out of DoorDash\. Links keep coming/);
  assert.doesNotMatch(sent[1].text, /Watching restarts/);
  assert.deepEqual([machine.status().phase, machine.status().watchingLoggedOut], ['watching', true]);
  assert.notEqual(store.readState().nextTickAt, null); // a check that does not come is still noticed
});

// While the login stays out it is read again every five minutes, so the user hears when it is back; a reading takes
// about 20 s on a logged-out page, so it is not made at every check.
test('a link-only restaurant whose login is out reads it every five minutes and says when it is back', async () => {
  let t = NOON.getTime();
  const { machine, sent, store, adapter } = setup({ linkOnly: true, clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: ['logged_out', 'ok'] } });
  const reads = () => adapter.calls.filter(c => c[0] === 'checkSession').length;
  await machine.tick(); // logged out on disk (after a restart, say): read at the first check
  for (let i = 0; i < 4; i++) { t += 60_000; await machine.tick(); }
  assert.deepEqual([reads(), adapter.calls.filter(c => c[0] === 'listSlots').length], [1, 5]);
  assert.deepEqual(kinds(sent), ['loginLinks']);
  t += 60_000; // five minutes after the reading
  await machine.tick();
  assert.deepEqual([reads(), store.readState().loggedOut, machine.status().watchingLoggedOut], [2, false, false]);
  assert.deepEqual(kinds(sent), ['loginLinks', 'status']);
  assert.equal(sent[1].text, '🔓 Login confirmed.');
});

test('a link-only restaurant whose login is out spends no fast window reading it', async () => {
  let t = Date.parse('2026-10-12T13:00:00Z'); // 09:00 ET, inside 08:58-09:05
  const { machine, adapter } = setup({ linkOnly: true, clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: 'logged_out' } });
  for (let i = 0; i < 3; i++) {
    assert.equal((await machine.tick()).phase, 'watching_fast');
    t += 4_000;
  }
  assert.deepEqual(adapter.calls.map(c => c[0]), ['listSlots', 'listSlots', 'listSlots']);
});

// The routine six-hourly check can find the logout in the quiet hours; the doubt it raises there is read a minute later,
// not after the next quiet tick, when it would have expired unconfirmed.
test('a link-only restaurant reads a logout doubt raised in its quiet hours a minute later', async () => {
  let t = Date.parse('2026-10-12T07:45:00Z'); // 03:45 ET: slow watching starts at 07:00
  const { machine, sent, store } = setup({ linkOnly: true, clock: () => new Date(t), state: { sessionCheckedAt: null },
    adapterPlan: { checkSession: 'logged_out' } });
  const r = await machine.tick();
  assert.deepEqual([r.phase, r.delayMs], ['idle', 60_000]);
  assert.equal(store.readState().nextTickAt, new Date(t + 60_000).toISOString());
  t += r.delayMs;
  assert.equal((await machine.tick()).phase, 'idle');
  assert.equal(store.readState().loggedOut, true);
  assert.deepEqual(kinds(sent), ['loginLinks']);
});

// A slot read's login error is a doubt like any other and is read a minute later, inside a fast window too: left
// unread, the doubt would send the tick straight back to a slot read that fails again.
test('a link-only restaurant reads a slot read\'s login error a minute later, inside a fast window too', async () => {
  let t = Date.parse('2026-10-12T13:00:00Z'); // 09:00 ET, inside 08:58-09:05
  const { machine, adapter } = setup({ linkOnly: true, clock: () => new Date(t), adapterPlan: {
    listSlots: { status: 'logged_out', httpStatus: 401, slots: [], ms: 3 }, checkSession: 'ok' } });
  const delays = [];
  for (let i = 0; i < 3; i++) {
    const r = await machine.tick();
    delays.push(r.delayMs);
    t += r.delayMs;
  }
  assert.deepEqual(adapter.calls.map(c => c[0]), ['listSlots', 'checkSession', 'listSlots', 'checkSession', 'listSlots']);
  assert.deepEqual(delays, [60_000, 60_000, 60_000]);
});

// A restaurant that may hold needs the login, so switching links-only off while it is out stops the watching as before.
// The user hears it, since the two login alerts are different kinds and the notifier mutes each kind for half an hour,
// so the links-only alert sent before cannot swallow this one.
test('a restaurant switched from links only back to holding while its login is out stops watching and says so', async () => {
  let t = NOON.getTime();
  const { machine, adapter, root, sent } = setup({ linkOnly: true, clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: 'logged_out' } });
  await machine.tick();
  setLinkOnly(root, false);
  t += 60_000;
  assert.equal((await machine.tick()).phase, 'logged_out');
  assert.deepEqual(adapter.calls.map(c => c[0]), ['checkSession', 'listSlots', 'checkSession']);
  assert.deepEqual(kinds(sent), ['loginLinks', 'login']);
  assert.match(sent[1].text, /Watching restarts by itself/);
});

// A logout that lasts would come every half hour for each restaurant. It is told when it starts and then every
// three hours, whether the restaurant only sends links or holds tables.
test('a logout that lasts is told again only every three hours', async () => {
  for (const linkOnly of [true, false]) {
    let t = NOON.getTime();
    const { machine, sent } = setup({ linkOnly, clock: () => new Date(t), state: { loggedOut: true },
      adapterPlan: { checkSession: 'logged_out' } });
    const told = () => sent.filter(s => s.kind === 'login' || s.kind === 'loginLinks').length;
    await machine.tick();
    const counts = [told()];
    for (let minutes = 5; minutes <= 360; minutes += 5) {
      t = NOON.getTime() + minutes * 60_000;
      await machine.tick();
      if ([175, 180, 355, 360].includes(minutes)) counts.push(told());
    }
    assert.deepEqual(counts, [1, 1, 2, 2, 3], linkOnly ? 'links only' : 'holding');
  }
});

// A bot that was just set up: nobody has logged in anywhere, and no file knows of a login. places: [name, platform, 'links' or 'hold'],
// each with a machine of its own on one set of files, as in the bot. login(platform, minute): what a reading of the login finds.
// deliver(kind, minute): false when no app took the alert; apps: the names of those set up. told: [minute, name, text] of all alerts.
// Every alert is on its way for a moment, and meanwhile the other machines go on.
function newBot(places, { login = () => 'logged_out', deliver = () => true, apps = ['ntfy'], before = () => {} } = {}) {
  const restaurants = [];
  for (const [name, platform, mode] of places) {
    const site = platform === 'resy' ? { resy: { venueId: 1, slug: 'x', location: 'new-york-ny' } } : { doordash: { slug: 'x', storeId: STORE_ID } };
    restaurants.push({ ...newRestaurant({ platform, name, ...site }, new Set()), enabled: true, linkOnly: mode === 'links' });
  }
  const dir = seededDir('ts-machine-', { version: 2, pauses: [], restaurants });
  before(dir);
  const root = createStore(dir);
  const told = [];
  let minute = 0;
  const now = () => new Date(Date.parse('2026-10-12T12:00:00Z') + minute * 60_000); // from 8 in the morning in New York
  let machines;
  const start = () => {
    machines = restaurants.map(x => createMachine({ store: root.forRestaurant(x.id), now, rand: () => 0.5,
      adapter: createFakeAdapter({ checkSession: async () => login(x.platform, minute) }),
      notifier: { names: apps, send: async (kind, text) => {
        told.push([minute, x.name, text]);
        await new Promise(r => setImmediate(r));
        return deliver(kind, minute) ? ['ntfy'] : null;
      } } }));
  };
  start();
  const until = async end => { for (; minute < end; minute++) await Promise.all(machines.map(m => m.tick())); };
  const change = (name, patch) => {
    const r = root.readRules();
    Object.assign(r.restaurants.find(x => x.name === name), patch);
    assert.equal(root.writeRules(r, 'dashboard').ok, true);
  };
  return { root, told, until, restart: start, change, statusOf: name => machines[restaurants.findIndex(x => x.name === name)].status() };
}
const noLogin = (site, mode) => msg.login(site, { watching: mode === 'links', seen: false });

// "You were logged out", every three hours and for each restaurant, is nothing for someone who never logged in and only wants links.
test('someone who never logged in and only wants links hears so once for each platform, and never again', async () => {
  const bot = newBot([['Lilia', 'resy', 'links'], ['Rezdora', 'resy', 'links'], ['Straker', 'doordash', 'links']]);
  await bot.until(8 * 60);
  const once = [noLogin('Resy', 'links'), noLogin('DoorDash', 'links')];
  assert.deepEqual(bot.told.map(([minute, , text]) => [minute, text]), once.map(text => [1, text])); // the second reading, a minute after the first
  assert.deepEqual([bot.statusOf('Lilia').phase, bot.statusOf('Rezdora').watchingLoggedOut], ['watching', true]);
  bot.restart();
  await bot.until(8 * 60 + 30);
  for (const enabled of [false, true]) {
    bot.change('Lilia', { enabled });
    await bot.until(enabled ? 10 * 60 : 9 * 60);
  }
  assert.equal(bot.told.length, 2);
  assert.deepEqual(bot.root.readEvents(Infinity).filter(e => e.kind === 'logged_out').slice(-1).map(e => e.linksOnly), [true]); // for the strip
});

test('someone who never logged in is reminded every three hours by a restaurant that is to hold tables, and by no other', async () => {
  const bot = newBot([['Carbone', 'resy', 'hold'], ['Lilia', 'resy', 'links']]);
  await bot.until(6 * 60 + 30);
  const [links, hold] = ['links', 'hold'].map(mode => noLogin('Resy', mode));
  assert.deepEqual(bot.told.filter(x => x[1] === 'Carbone'), [1, 181, 361].map(minute => [minute, 'Carbone', hold]));
  assert.deepEqual(bot.told.filter(x => x[1] === 'Lilia'), [[1, 'Lilia', links]]);
  assert.equal(bot.root.readEvents(Infinity).findLast(e => e.kind === 'logged_out' && e.restaurant === 'carbone').linksOnly, undefined);
  // Set to hold tables too, it does not watch any longer and says so; back on Links only, it has nothing new to say.
  bot.told.length = 0;
  bot.change('Lilia', { linkOnly: false });
  await bot.until(6 * 60 + 40);
  bot.change('Lilia', { linkOnly: true });
  await bot.until(8 * 60);
  bot.change('Lilia', { linkOnly: false });
  await bot.until(8 * 60 + 10);
  assert.deepEqual(bot.told.map(([minute, name, text]) => [minute, name, text === hold]), [[390, 'Lilia', true], [480, 'Lilia', true]]);
});

test('from the first login on, a login that goes is told as one that was there, every three hours', async () => {
  const bot = newBot([['Carbone', 'resy', 'hold'], ['Lilia', 'resy', 'links'], ['Straker', 'doordash', 'links']],
    { login: (platform, minute) => (platform === 'resy' && ((minute >= 10 && minute < 60) || minute >= 700) ? 'ok' : 'logged_out') });
  await bot.until(60);
  const text = name => bot.told.filter(x => x[1] === name).map(x => x[2]);
  assert.deepEqual(text('Carbone'), [noLogin('Resy', 'hold'), '🔓 Login confirmed. Watching starts now.']);
  assert.deepEqual(text('Lilia'), [noLogin('Resy', 'links'), '🔓 Login confirmed.']);
  bot.told.length = 0;
  await bot.until(12 * 60); // read again six hours after the login was found
  assert.deepEqual(text('Carbone'), [msg.login('Resy'), msg.login('Resy'), '🔓 Login confirmed. Watching again.']);
  assert.deepEqual(text('Lilia'), [msg.login('Resy', { watching: true }), msg.login('Resy', { watching: true }), '🔓 Login confirmed.']);
  assert.match(text('Carbone')[0], /^🔑 You were logged out of Resy\./);
  assert.deepEqual(text('Straker'), []); // there was none on DoorDash
});

// Two restaurants read the same login, and a reading takes up to 20 seconds. One that began before the person logged in can end after
// the other one has found the login.
test('a login that one restaurant has just found is not told as lost by a reading of another that began before', async () => {
  const bot = newBot([['Carbone', 'resy', 'links'], ['Lilia', 'resy', 'links']]);
  await bot.until(6);
  bot.told.length = 0;
  bot.root.forRestaurant('carbone').writeLogin({ seen: true });
  await bot.until(20);
  assert.deepEqual(bot.told, []);
});

test('a bot whose state file is older than that counts every login as seen: its alerts are as before', async () => {
  for (const state of [{ restaurants: {} }, { restaurants: { lilia: { loggedOut: true } } }]) {
    const bot = newBot([['Lilia', 'resy', 'links'], ['Rezdora', 'resy', 'links']], { before: dir => fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state)) });
    await bot.until(3 * 60 + 10);
    const lilia = state.restaurants.lilia ? 0 : 1; // logged out on disk, it tells it at the first reading
    assert.deepEqual(bot.told.map(([minute, name]) => [name, minute]).sort(), [['Lilia', lilia], ['Lilia', lilia + 180], ['Rezdora', 1], ['Rezdora', 181]]);
    assert.deepEqual([...new Set(bot.told.map(x => x[2]))], [msg.login('Resy', { watching: true })]);
  }
});

test('the one note about a login that was never there is offered again until an app takes it; without any app the window shows it once', async () => {
  const late = newBot([['Lilia', 'resy', 'links'], ['Rezdora', 'resy', 'links']], { deliver: (_, minute) => minute >= 40 });
  await late.until(3 * 60);
  const minutes = late.told.map(x => x[0]);
  assert.ok(minutes.length > 3 && minutes.filter(m => m >= 40).length === 1, `told at ${minutes}`);
  const window = newBot([['Lilia', 'resy', 'links']], { deliver: () => false, apps: [] });
  await window.until(3 * 60);
  assert.deepEqual(window.told.map(x => x[0]), [1]);
});

// A page that did not load in time shows neither a login nor "Log in". That is no answer, so what the bot knew stands: nobody hears
// of a logout while it counts on a login, nor of a login while it knows that there is none.
test('a login check without a clear answer confirms no first login', async () => {
  const login = (_, minute) => (minute >= 20 && minute < 40 ? 'unclear' : 'logged_out');
  const links = newBot([['Lilia', 'resy', 'links']], { login });
  await links.until(8 * 60);
  assert.deepEqual(links.told, [[1, 'Lilia', noLogin('Resy', 'links')]]);
  assert.equal(links.root.forRestaurant('lilia').readLogin().seen, false);
  // One that is to hold tables goes on: a hold will tell. Nobody hears of a login, and the page is asked again as soon as it is for
  // links only. Then the login is found out again, and still none was seen.
  const asked = [];
  const hold = newBot([['Carbone', 'resy', 'hold']], { login: (...at) => { asked.push(at[1]); return login(...at); } });
  const heard = [[1, 'Carbone', noLogin('Resy', 'hold')]];
  await hold.until(30);
  assert.deepEqual([hold.statusOf('Carbone').phase, hold.root.forRestaurant('carbone').readLogin().seen, hold.told], ['watching', false, heard]);
  await hold.until(43);
  assert.deepEqual([hold.statusOf('Carbone').phase, hold.told, asked.filter(minute => minute > 18)], ['logged_out', heard, [19, 20, 25, 30, 35, 40, 41, 42]]);
  // The page that then shows a login is the one that is told.
  const first = newBot([['Carbone', 'resy', 'hold']], { login: (_, minute) => (minute < 20 ? 'logged_out' : minute === 20 ? 'unclear' : 'ok') });
  await first.until(60);
  assert.deepEqual([first.told, first.root.forRestaurant('carbone').readLogin().seen], [[...heard, [25, 'Carbone', '🔓 Login confirmed. Watching starts now.']], true]);
  // Nor does it say that nobody is logged in, by itself or after a first reading that said so.
  const never = newBot([['Lilia', 'resy', 'links'], ['Carbone', 'resy', 'hold']], { login: () => 'unclear' });
  await never.until(60);
  assert.deepEqual([never.told, never.statusOf('Lilia').watchingLoggedOut, never.statusOf('Carbone').phase], [[], false, 'watching']);
  const doubted = newBot([['Carbone', 'resy', 'hold']], { login: (_, minute) => (minute === 0 ? 'logged_out' : 'unclear') });
  await doubted.until(30);
  assert.deepEqual([doubted.told, doubted.statusOf('Carbone').phase], [[], 'watching']);
});

// The second reading of a logout met such a page, and the logout was told only six hours later. The page settles nothing: the login is
// read once more at the next routine check, and only once more while no page is clear.
test('a logout whose second reading has no clear answer is told minutes later, not hours', async () => {
  for (const [mode, at] of [['links', 7], ['hold', 3]]) {
    const asked = [];
    const bot = newBot([['Lilia', 'resy', mode]], { login: (_, minute) => { asked.push(minute); return minute === 1 ? 'unclear' : 'logged_out'; } });
    await bot.until(30);
    assert.deepEqual(bot.told, [[at, 'Lilia', noLogin('Resy', mode)]], mode);
    assert.deepEqual(asked.slice(0, 4), [0, 1, at - 1, at], mode);
    const never = [];
    const vague = newBot([['Lilia', 'resy', mode]], { login: (_, minute) => { never.push(minute); return minute === 0 ? 'logged_out' : 'unclear'; } });
    await vague.until(5 * 60);
    assert.deepEqual([vague.told, never], [[], [0, 1, at - 1]], mode);
  }
});

// Such a page used to end a logout that had been told: "Login confirmed" went out, and the login was read again only six hours later.
test('a login check without a clear answer ends no logout that was told', async () => {
  for (const [mode, back] of [['links', [41, 'Lilia', '🔓 Login confirmed.']], ['hold', [40, 'Lilia', '🔓 Login confirmed. Watching again.']]]) {
    const bot = newBot([['Lilia', 'resy', mode]], {
      login: (_, minute) => (minute >= 40 ? 'ok' : minute >= 20 && minute < 30 ? 'unclear' : 'logged_out'),
      before: dir => fs.writeFileSync(path.join(dir, 'state.json'), '{"restaurants":{}}'), // a login was seen there
    });
    const out = [1, 'Lilia', msg.login('Resy', { watching: mode === 'links' })];
    await bot.until(30);
    assert.deepEqual([bot.told, bot.root.forRestaurant('lilia').readState().loggedOut, bot.statusOf('Lilia').phase], [[out], true, 'watching'], mode);
    await bot.until(60);
    assert.deepEqual(bot.told, [out, back], mode);
    assert.equal(bot.root.readEvents(Infinity).filter(e => e.kind === 'logged_in').length, 1, mode);
  }
});

// While a restaurant that is to hold watches on without a clear answer, its login costs it no fast check, and a hold that meets the
// login wall has it read at the next one.
test('an unclear login check leaves a fast window to the search, and a hold that needs a login has it repeated at once', async () => {
  const run = async (start, step, plan) => {
    let t = start;
    const { machine, adapter, store } = setup({ clock: () => new Date(t), state: { loggedOut: true }, adapterPlan: plan });
    store.writeLogin({ seen: false });
    const phases = [];
    for (let i = 0; i < 3; i++) { phases.push((await machine.tick()).phase); t += step; }
    return [phases, adapter.calls.map(c => c[0])];
  };
  const nine = Date.parse('2026-10-12T13:00:00Z'); // 09:00 ET, inside 08:58-09:05
  assert.deepEqual(await run(nine, 100_000, { checkSession: 'unclear' }), [Array(3).fill('watching_fast'), ['checkSession', 'listSlots', 'listSlots', 'listSlots']]);
  const wall = { checkSession: ['unclear', 'logged_out'], listSlots: found([slot('2026-10-20', '19:00')]), hold: { ok: false, reason: 'logged_out' } };
  assert.deepEqual(await run(NOON.getTime(), 60_000, wall), [Array(3).fill('logged_out'), ['checkSession', 'listSlots', 'hold', 'checkSession', 'checkSession']]);
});

// A login that comes back ends that logout, so the next one is not held for three hours (the notifier's half-hour
// mute of that kind still applies, as before).
test('a new logout after the login came back is not held for three hours', async () => {
  let t = NOON.getTime();
  const { machine, sent, adapter } = setup({ clock: () => new Date(t), state: { loggedOut: true }, adapterPlan: {
    checkSession: ['logged_out', 'ok', 'logged_out'], listSlots: { status: 'logged_out', httpStatus: 401, slots: [], ms: 3 } } });
  await machine.tick();
  t += 10 * 60_000;
  await machine.tick(); // the login is back, and the search meets a login wall: a doubt, read a minute later
  t += 60_000;
  await machine.tick();
  assert.deepEqual(adapter.calls.map(c => c[0]), ['checkSession', 'checkSession', 'listSlots', 'checkSession']);
  assert.deepEqual(kinds(sent), ['login', 'status', 'login']);
});

// One the notifier did not deliver (muted within half an hour of an earlier logout's, or taken by no chat app) is
// offered again at the next reading, not held for three hours; the notifier's half-hour mute decides when it goes out.
test('a logout alert the notifier did not deliver is offered again at the next reading', async () => {
  for (const linkOnly of [true, false]) {
    let t = NOON.getTime();
    let tries = 0;
    const kind = linkOnly ? 'loginLinks' : 'login';
    const { machine, sent } = setup({ linkOnly, clock: () => new Date(t), state: { loggedOut: true },
      adapterPlan: { checkSession: 'logged_out' }, notify: k => (k === kind && ++tries === 1 ? null : {}) });
    for (let i = 0; i < 3; i++) {
      await machine.tick();
      t += 5 * 60_000;
    }
    assert.deepEqual(kinds(sent), [kind, kind], linkOnly ? 'links only' : 'holding');
  }
});

// A restaurant switched to links only while its login is out hears that links keep coming, and its next reminder comes
// three hours after that alert, not after the first.
test('a restaurant switched to links only while its login is out says so, and reminds three hours later', async () => {
  let t = NOON.getTime();
  const { machine, root, sent } = setup({ clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: 'logged_out' } });
  const at = minutes => { t = NOON.getTime() + minutes * 60_000; return machine.tick(); };
  await at(0);
  setLinkOnly(root, true);
  for (let minutes = 60; minutes <= 235; minutes += 5) await at(minutes);
  assert.deepEqual(kinds(sent), ['login', 'loginLinks']);
  await at(240);
  assert.deepEqual(kinds(sent), ['login', 'loginLinks', 'loginLinks']);
});

// Switched off or paused, a restaurant reads no login, which may come back and go out again unseen, and switched
// back on while still logged out, one that holds watches nothing. So either ends the count: the first reading
// after it tells again.
test('a restaurant switched off and on while its login is out tells it again', async () => {
  let t = NOON.getTime();
  const { machine, root, sent } = setup({ clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: 'logged_out' } });
  const setEnabled = on => {
    const r = root.readRules();
    r.restaurants = r.restaurants.map(x => (x.id === 'eightysix' ? { ...x, enabled: on } : x));
    assert.equal(root.writeRules(r, 'dashboard').ok, true);
  };
  await machine.tick();
  t += 10 * 60_000;
  setEnabled(false);
  assert.equal((await machine.tick()).phase, 'disabled');
  t += 50 * 60_000;
  setEnabled(true);
  assert.equal((await machine.tick()).phase, 'logged_out');
  assert.deepEqual(kinds(sent), ['login', 'login']);
});

test('a restaurant paused while its login is out tells it again when the pause is over', async () => {
  let t = NOON.getTime();
  const { machine, store, sent } = setup({ clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: 'logged_out' } });
  await machine.tick();
  const pause = { id: 'p1', from: '2026-10-12T12:10', to: '2026-10-12T13:00', source: 'dashboard' };
  assert.equal(store.writeRules({ ...store.readRules(), pauses: [pause] }, 'dashboard').ok, true);
  t += 30 * 60_000;
  assert.equal((await machine.tick()).phase, 'paused');
  t += 35 * 60_000; // 13:05 ET
  assert.equal((await machine.tick()).phase, 'logged_out');
  assert.deepEqual(kinds(sent), ['login', 'login']);
});

// A backoff (a challenge's rest here, or a 429's) keeps the count, so one that comes often does not bring a 🔑 each
// time.
test('a backoff while the login is out does not tell it again', async () => {
  let t = NOON.getTime();
  const { machine, sent } = setup({ clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: ['logged_out', 'challenge', 'logged_out'] } });
  await machine.tick();
  t += 5 * 60_000;
  await machine.tick(); // a challenge on the login reading: 30 minutes' rest
  t += 5 * 60_000;
  assert.equal((await machine.tick()).phase, 'backoff');
  t += 30 * 60_000;
  assert.equal((await machine.tick()).phase, 'logged_out');
  assert.deepEqual(kinds(sent), ['login', 'challenge']);
});

// A login read that fails (a page that does not load, a closed tab) costs a restaurant that only sends links nothing
// but the reading: its slot read runs all the same, and the read is tried again five minutes on.
test('a link-only restaurant whose login read fails goes on watching and tries the read again five minutes on', async () => {
  let t = NOON.getTime();
  const { machine, adapter, store } = setup({ linkOnly: true, clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: () => { throw new Error('page.goto: Timeout 30000ms exceeded'); } } });
  for (let i = 0; i < 6; i++) {
    assert.equal((await machine.tick()).phase, 'watching');
    t += 60_000;
  }
  assert.deepEqual(adapter.calls.map(c => c[0]),
    ['checkSession', 'listSlots', 'listSlots', 'listSlots', 'listSlots', 'listSlots', 'checkSession', 'listSlots']);
  // Logged, not shown as the restaurant's error: its watching works, and the next good search would show that error as
  // over although the login reading still fails.
  assert.equal(store.readEvents(50).filter(e => e.kind === 'session_check_failed').length, 2);
  assert.equal(machine.status().lastError, null);
});

// The same for a doubt's second reading: one that fails is tried again a minute later, not at every fast check, so a
// doubt raised just before a release costs the fast window no slot read.
test('a link-only restaurant tries a failing doubt reading at most once a minute, inside a fast window too', async () => {
  let t = Date.parse('2026-10-12T12:57:30Z'); // 08:57:30 ET, half a minute before 08:58-09:05
  let reads = 0;
  const { machine, adapter, store } = setup({ linkOnly: true, clock: () => new Date(t), state: { sessionCheckedAt: null },
    adapterPlan: { checkSession: () => { reads += 1; if (reads === 1) return 'logged_out'; throw new Error('session check took over 60 s'); } } });
  await machine.tick(); // the routine reading raises the doubt
  t = Date.parse('2026-10-12T12:58:00Z');
  for (let i = 0; i < 30; i++) { // two minutes of fast watching, a check every 4 s
    assert.equal((await machine.tick()).phase, 'watching_fast');
    t += 4_000;
  }
  assert.deepEqual([reads, adapter.calls.filter(c => c[0] === 'listSlots').length], [3, 31]);
  assert.equal(store.readState().sessionCheckedAt, null); // a failed reading counts as no check
});

// "Links keep coming" is said only of a restaurant that only sends links, while it watches. A restaurant that may
// hold watches nothing while logged out, and one that is off, paused or resting sends nothing.
test('status says a restaurant watches while logged out only when it only sends links and is watching', async () => {
  const holding = setup({ state: { loggedOut: true } });
  assert.deepEqual([holding.machine.status().phase, holding.machine.status().watchingLoggedOut], ['starting', false]);
  const links = setup({ linkOnly: true, state: { loggedOut: true }, adapterPlan: { checkSession: 'logged_out' } });
  assert.equal(links.machine.status().watchingLoggedOut, false); // not before its first check
  await links.machine.tick();
  assert.deepEqual([links.machine.status().phase, links.machine.status().watchingLoggedOut], ['watching', true]);
  setLinkOnly(links.root, false); // switched back to holding: no more links until it is logged in
  assert.deepEqual([links.machine.status().phase, links.machine.status().watchingLoggedOut], ['watching', false]);
  setLinkOnly(links.root, true);
  const r = links.root.readRules();
  r.restaurants = r.restaurants.map(x => (x.id === 'eightysix' ? { ...x, enabled: false } : x));
  assert.equal(links.root.writeRules(r, 'dashboard').ok, true);
  assert.deepEqual([links.machine.status().phase, links.machine.status().watchingLoggedOut], ['disabled', false]);
});

// A doubted search that asks for a login again, while the login reading fails, came back at once: the doubt was old
// enough to be read, but the failed reading had just been tried, so the next tick searched again with no reading and
// no delay, over and over. It waits for the next reading now, in slow and fast watching.
test('a link-only restaurant whose search asks for a login while its login read fails never comes straight back', async () => {
  for (const start of [NOON.getTime(), Date.parse('2026-10-12T13:00:00Z')]) { // 12:00 ET slow, 09:00 ET fast
    let t = start;
    const { machine } = setup({ linkOnly: true, clock: () => new Date(t), adapterPlan: {
      listSlots: { status: 'logged_out', httpStatus: 401, slots: [], ms: 3 },
      checkSession: () => { throw new Error('page.goto: Timeout 30000ms exceeded'); } } });
    const delays = [];
    for (let i = 0; i < 8; i++) {
      const r = await machine.tick();
      delays.push(r.delayMs);
      t += Math.max(r.delayMs, 1);
    }
    assert.ok(delays.every(d => d >= 60_000), `from ${new Date(start).toISOString()}: ${delays}`);
  }
});

// A failed login reading is caught for a restaurant that only sends links, so it never reaches the loop's alarm for
// failing checks. Three in a row are told once; one alone is only logged.
test('a link-only restaurant whose login reading fails three times in a row says so once', async () => {
  let t = NOON.getTime();
  const { machine, sent } = setup({ linkOnly: true, clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: () => { throw new Error('page.goto: Timeout 30000ms exceeded\nCall log:\n  - navigating'); } } });
  for (let i = 0; i <= 15; i++) { await machine.tick(); t += 60_000; } // readings at 0, 5, 10 and 15 minutes
  assert.deepEqual(kinds(sent), ['loginCheck']);
  assert.equal(sent[0].text, '⚠ The bot could not check your DoorDash login 3 times in a row (page.goto: Timeout 30000ms exceeded). '
    + 'This restaurant only sends links, so watching goes on, but the bot cannot tell whether you are logged in.');
});

// A streak is told once the alert is delivered. One the notifier mutes (an earlier streak's alert within half an hour)
// or no chat app delivers is tried again at the next failed reading.
test('a link-only restaurant tries its failed-reading alert again until one is delivered', async () => {
  let t = NOON.getTime();
  let tries = 0;
  const { machine, sent } = setup({ linkOnly: true, clock: () => new Date(t), state: { loggedOut: true },
    notify: kind => (kind === 'loginCheck' && ++tries === 1 ? null : {}),
    adapterPlan: { checkSession: () => { throw new Error('page.goto: Timeout 30000ms exceeded'); } } });
  for (let i = 0; i <= 20; i++) { await machine.tick(); t += 60_000; } // readings at 0, 5, 10, 15 and 20 minutes
  assert.deepEqual(kinds(sent), ['loginCheck', 'loginCheck']); // 10 minutes: not delivered; 15: delivered; 20: told
});

// A good reading ends the streak, so two failures after it are not a third.
test('a link-only restaurant starts counting its failed readings again after a good one', async () => {
  let t = NOON.getTime();
  let reads = 0;
  const { machine, sent } = setup({ linkOnly: true, clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: () => { reads += 1; if (reads === 3) return 'logged_out'; throw new Error('page.goto: Timeout 30000ms exceeded'); } } });
  for (let i = 0; i <= 20; i++) { await machine.tick(); t += 60_000; } // fail, fail, read, fail, fail
  assert.equal(reads, 5);
  assert.deepEqual(kinds(sent), ['loginLinks']);
});

// Once the login is out, a search that keeps asking for a login stops the watching all the same, so it is told once
// it adds up, as when the login check disagrees.
test('a link-only restaurant already logged out whose search keeps asking for a login says so once', async () => {
  let t = NOON.getTime();
  const { machine, sent } = setup({ linkOnly: true, clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: 'logged_out', listSlots: { status: 'logged_out', httpStatus: 401, slots: [], ms: 3 } } });
  for (let i = 0; i < 3; i++) { await machine.tick(); t += 60_000; }
  // Its own kind: the mute of a real mismatch alert cannot swallow it, nor it that one.
  assert.deepEqual(kinds(sent), ['loginLinks', 'loginWall']);
  assert.match(sent[1].text, /^⚠ DoorDash's table search keeps answering that a login is needed\. Until that changes/);
  assert.doesNotMatch(sent[1].text, /says you are logged in/);
  assert.equal(machine.status().lastError, "DoorDash's table search keeps asking for a login");
  await machine.tick(); // told once a streak
  assert.deepEqual(kinds(sent), ['loginLinks', 'loginWall']);
});

// Searches in a row are counted, not those inside half an hour, so a restaurant checked every 20 minutes is told
// too.
test('a link-only restaurant already logged out, checked every 20 minutes, is told when its searches keep asking for a login', async () => {
  let t = NOON.getTime();
  const { machine, sent } = setup({ linkOnly: true, clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: 'logged_out', listSlots: { status: 'logged_out', httpStatus: 401, slots: [], ms: 3 } } });
  for (let i = 0; i < 3; i++) { await machine.tick(); t += 20 * 60_000; }
  assert.equal(kinds(sent).filter(k => k === 'loginWall').length, 1);
});

// A search that answers ends the streak, and the next streak is told again.
test('a link-only restaurant already logged out counts its login-asking searches in a row, ended by a search that answers', async () => {
  let t = NOON.getTime();
  const wall = { status: 'logged_out', httpStatus: 401, slots: [], ms: 3 };
  const { machine, sent } = setup({ linkOnly: true, clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: 'logged_out', listSlots: [wall, wall, found([]), wall, wall, wall, found([]), wall, wall, wall] } });
  const told = [];
  for (let i = 0; i < 10; i++) {
    await machine.tick();
    told.push(kinds(sent).filter(k => k === 'loginWall').length);
    t += 60_000;
  }
  assert.deepEqual(told, [0, 0, 0, 0, 0, 1, 1, 1, 1, 2]);
});

// A search the login check contradicts after the login came back starts its own count, whatever the watch tab
// answered while the login was out.
test('a link-only restaurant whose login comes back does not count the searches it made while logged out as mismatches', async () => {
  let t = NOON.getTime();
  const { machine, sent } = setup({ linkOnly: true, clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: ['logged_out', 'ok'], listSlots: { status: 'logged_out', httpStatus: 401, slots: [], ms: 3 } } });
  for (let i = 0; i <= 7; i++) { await machine.tick(); t += 60_000; } // two walls, then the login is back at 5 minutes
  assert.deepEqual(kinds(sent).filter(k => k !== 'loginLinks' && k !== 'loginWall'), ['status']);
});

// A doubt that expires unread inside a fast window (a challenge's 30-minute rest can end there) leaves the login to
// be read at the first slow check, not six hours later.
test('a link-only restaurant whose login doubt expires in a fast window reads the login at the first slow check', async () => {
  let t = Date.parse('2026-10-12T12:27:00Z'); // 08:27 ET
  const { machine, adapter } = setup({ linkOnly: true, clock: () => new Date(t), state: { sessionCheckedAt: null },
    adapterPlan: { checkSession: ['logged_out', 'challenge', 'logged_out'] } });
  await machine.tick(); // the routine reading raises the doubt
  t += 60_000;
  await machine.tick(); // its second reading meets a challenge: half an hour's rest, to 08:58
  t = Date.parse('2026-10-12T13:00:00Z'); // 09:00 ET, fast watching: the doubt is half an hour old
  await machine.tick();
  t = Date.parse('2026-10-12T13:06:00Z'); // 09:06 ET, slow again
  await machine.tick();
  assert.deepEqual(adapter.calls.map(c => c[0]), ['checkSession', 'listSlots', 'checkSession', 'listSlots', 'checkSession', 'listSlots']);
});

// A clock set back does not hold the next reading back by the time it went back.
test('a link-only restaurant whose login is out reads it at once when the clock is set back', async () => {
  let t = NOON.getTime();
  const { machine, adapter } = setup({ linkOnly: true, clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: 'logged_out' } });
  await machine.tick();
  t -= 10 * 60_000;
  await machine.tick();
  assert.deepEqual(adapter.calls.map(c => c[0]), ['checkSession', 'listSlots', 'checkSession', 'listSlots']);
});

// Once the login is known to be out, a watch-tab search that answers that a login is needed tells nothing new
// about the login. It is a failed search: no second alert saying links keep coming, and the restaurant goes on
// watching.
test('a link-only restaurant already logged out takes a search that asks for a login as a failed search', async () => {
  let t = NOON.getTime();
  const { machine, sent, store } = setup({ linkOnly: true, clock: () => new Date(t), state: { loggedOut: true },
    adapterPlan: { checkSession: 'logged_out', listSlots: { status: 'logged_out', httpStatus: 401, slots: [], ms: 3 } } });
  for (let i = 0; i < 2; i++) {
    assert.equal((await machine.tick()).phase, 'watching');
    t += 60_000;
  }
  assert.deepEqual(kinds(sent), ['loginLinks']);
  assert.match(machine.status().lastError, /answered that a login is needed \(HTTP 401\)/);
  assert.notEqual(store.readState().nextTickAt, null);
});

// Slot reads that keep meeting a login error the session check contradicts (a 401 on the watch tab, say) used to
// alert every couple of minutes; with the doubt they would loop in silence. Three within half an hour are told
// once (the notifier then mutes the kind for 30 minutes).
test('slot reads that keep meeting a login error the session check contradicts are reported, once', async () => {
  let t = NOON.getTime();
  const { machine, sent, store } = setup({ clock: () => new Date(t), adapterPlan: {
    listSlots: { status: 'logged_out', httpStatus: 401, slots: [], ms: 3 }, checkSession: 'ok' } });
  for (let i = 0; i < 4; i++) t += (await machine.tick()).delayMs;
  assert.deepEqual(kinds(sent), ['loginMismatch']);
  assert.match(sent[0].text, /DoorDash's table search/);
  assert.doesNotMatch(sent[0].text, /log in again/); // a new login does not mend the watch tab
  assert.match(machine.status().lastError, /table search/);
  assert.deepEqual(store.readEvents().filter(e => /^log/.test(e.kind)).map(e => [e.kind, e.source ?? null]).slice(0, 3),
    [['logout_suspected', 'list'], ['logout_unconfirmed', 'list'], ['logout_suspected', 'list']]);
  assert.equal(store.readEvents().filter(e => e.kind === 'login_mismatch').length, 1);
});

// DoorDash's watch tab never carries the account's cookies, so a login it asks for there is not the account's: the
// tab's anonymous session is over. Each such 401 once raised a doubt and a login reading in the logged-in tab
// (2026-12-15). It is a failed search: no doubt, no reading, a streak told once.
test("a login asked for by DoorDash's anonymous watch tab is a failed search, not a doubt about the account's login", async () => {
  let t = NOON.getTime();
  let readings = 0;
  const { machine, sent, store } = setup({ clock: () => new Date(t), adapterPlan: {
    listSlots: { status: 'logged_out', httpStatus: 401, slots: [], ms: 3, watchTab: true },
    checkSession: () => { readings += 1; return 'ok'; } } });
  for (let i = 0; i < 4; i++) t += (await machine.tick()).delayMs;
  assert.equal(readings, 0);
  assert.deepEqual(store.readEvents().filter(e => /^log/.test(e.kind)).map(e => e.kind), ['login_wall']);
  assert.equal(store.readEvents().filter(e => e.kind === 'list_error' && e.loginWall).length, 4);
  assert.deepEqual(kinds(sent), ['loginWall']);
  assert.doesNotMatch(sent[0].text, /says you are logged in/);
  assert.equal(machine.status().lastError, "DoorDash's table search keeps asking for a login");
});

// Tables read before a failure get their links before the tick returns, but a wall does not return, so a holding
// restaurant then sent the same table again with its hold: two messages for one table.
test("a table read before DoorDash's watch tab asked for a login is announced once, with its hold", async () => {
  const { machine, sent } = setup({ adapterPlan: {
    listSlots: { status: 'logged_out', httpStatus: 401, slots: [slot('2026-10-20', '19:00')], ms: 3, watchTab: true },
    hold: { ok: false, reason: 'gone' } } });
  await machine.tick();
  assert.deepEqual(kinds(sent).filter(k => k === 'slotAlert' || k === 'slotFound'), ['slotFound']);
});

// The three must fall within half an hour; spread wider, they are separate blips.
test('login errors the session check contradicts alert only when three fall within half an hour', async () => {
  let t = NOON.getTime();
  const { machine, sent } = setup({ clock: () => new Date(t), adapterPlan: {
    listSlots: { status: 'logged_out', httpStatus: 401, slots: [], ms: 3 }, checkSession: 'ok' } });
  await machine.tick(); // a slot read meets a login error
  for (let i = 0; i < 2; i++) {
    t += 60_000;
    await machine.tick(); // the session check contradicts it, and the next slot read meets it again
    t += 20 * 60_000;
    await machine.tick(); // that doubt has expired: the session is read afresh, and the slot read doubts again
  }
  t += 60_000;
  await machine.tick(); // the third contradiction, 42 minutes after the first
  assert.deepEqual(kinds(sent), []);
  t += 60_000;
  await machine.tick(); // the third within half an hour
  assert.deepEqual(kinds(sent), ['loginMismatch']);
});

// A logout the session check read and then took back is the false logout this whole guard is about, not a
// login wall it fails to see.
test('a logout the session check itself takes back is no login mismatch', async () => {
  let t = NOON.getTime();
  const { machine, sent } = setup({ clock: () => new Date(t), state: { sessionCheckedAt: null }, adapterPlan: {
    listSlots: { status: 'logged_out', httpStatus: 401, slots: [], ms: 3 }, checkSession: ['logged_out', 'ok'] } });
  for (let i = 0; i < 4; i++) t += (await machine.tick()).delayMs;
  assert.deepEqual(kinds(sent), []);
  await machine.tick();
  assert.deepEqual(kinds(sent), ['loginMismatch']);
});

// A login wall met by a hold at the end of a slow sweep is checked within a minute, not at the next slow check
// ten minutes later: a real logout is still told about a minute after it was met.
test('a hold that meets a login wall in a slow check comes back within a minute to check the session', async () => {
  const { machine, sent } = setup({ rules: r => ({ ...r, daysAhead: 1 }),
    adapterPlan: { listSlots: found([slot('2026-10-13', '19:00')]), hold: { ok: false, reason: 'logged_out' } } });
  const r = await machine.tick();
  assert.ok(r.delayMs <= 60_000, `back in ${r.delayMs} ms`);
  assert.ok(!kinds(sent).includes('login'));
});

test('a challenge backs off 30 minutes, and the third in a day backs off 24 hours', async () => {
  let t = NOON.getTime();
  const { machine, store, sent, adapter } = setup({ clock: () => new Date(t),
    adapterPlan: { listSlots: { status: 'challenge', httpStatus: 403, slots: [], ms: 3 } } });
  await machine.tick();
  assert.equal(Date.parse(store.readState().backoff.until) - t, 30 * 60_000);
  const calls = adapter.calls.length;
  assert.equal((await machine.tick()).phase, 'backoff');
  assert.equal(adapter.calls.length, calls);
  t += 31 * 60_000; await machine.tick();
  t += 31 * 60_000; await machine.tick();
  assert.equal(Date.parse(store.readState().backoff.until) - t, 86_400_000);
  assert.ok(kinds(sent).includes('challenge'));
});

test('blocked responses back off 1, 2, 4 minutes and alert only the first time', async () => {
  let t = NOON.getTime();
  const { machine, store, sent } = setup({ clock: () => new Date(t),
    adapterPlan: { listSlots: { status: 'rate_limited', httpStatus: 429, slots: [], ms: 3 } } });
  const gaps = [];
  for (let i = 0; i < 3; i++) {
    await machine.tick();
    const until = Date.parse(store.readState().backoff.until);
    gaps.push(until - t);
    t = until + 1000;
  }
  assert.deepEqual(gaps, [60_000, 120_000, 240_000]);
  assert.equal(kinds(sent).filter(k => k === 'blocked').length, 1);
});

test('an active pause makes no DoorDash calls', async () => {
  const { machine, adapter } = setup({ rules: r => ({ ...r, pauses: [{ id: 'p1', from: '2026-10-12T00:00', to: null, source: 'telegram' }] }) });
  assert.equal((await machine.tick()).phase, 'paused');
  assert.equal(adapter.calls.length, 0);
});

test('waking late after a fast window sends a missed-window alert', async () => {
  const { machine, sent } = setup({ clock: () => new Date('2026-10-12T13:20:00Z'), state: { nextTickAt: '2026-10-12T12:50:00.000Z' } });
  await machine.tick();
  assert.match(sent.find(x => x.kind === 'missed').text, /8:58–9:05 AM/);
});

test('a stale or late tap never confirms anything', async () => {
  let t = NOON.getTime();
  const { machine, sent, adapter } = setup({ clock: () => new Date(t), rules: testModeOff,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h2', 10_100) } });
  assert.equal(machine.decide('h1', 'confirm'), 'unknown');
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  assert.equal(machine.decide('h1', 'confirm'), 'unknown');
  t += 200;
  assert.equal(machine.decide('h2', 'confirm'), 'expired');
  await p;
  assert.ok(!adapter.calls.some(c => c[0] === 'confirm'));
  assert.ok(adapter.calls.some(c => c[0] === 'release'));
});

test('init clears a hold left behind by a crash', () => {
  const { machine, store } = setup({ state: { hold: { id: 'old', slot: { date: '2026-10-20', time: '19:00', partySize: 2 }, expiresAt: null } } });
  machine.init();
  assert.equal(store.readState().hold, null);
  assert.equal(machine.status().hold, null);
  assert.equal(store.readEvents().at(-1).kind, 'stale_hold_cleared');
});

test('test mode switched on during the wait is honoured at confirm time', async () => {
  const { machine, store, adapter, sent } = setup({ rules: testModeOff,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  assert.equal(store.writeRules({ ...store.readRules(), testMode: true }, 'dashboard').ok, true);
  machine.decide('h1', 'confirm');
  await p;
  assert.ok(!adapter.calls.some(c => c[0] === 'confirm'));
  assert.ok(kinds(sent).includes('testStop'));
});

test('an unreadable checkout releases the hold and sends the manual link', async () => {
  const { machine, sent, adapter } = setup({
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), checkout: () => { throw new Error('selector'); } } });
  await machine.tick();
  assert.ok(adapter.calls.some(c => c[0] === 'release'));
  assert.ok(kinds(sent).includes('uiChanged'));
});

// The window can be closed in the seconds between the final button and the site's answer. What is on the disk at that moment is all that
// the bot knows of the table when it starts again.
test('a bot closed while it was booking takes the table for booked, says so once, and books no other', async () => {
  const link = 'https://www.doordash.com/dineout/reservation/checkout?date=2026-10-20';
  const twoDays = r => ({ ...r, testMode: false, rules: [{ id: 'a1', type: 'auto', dateFrom: '2026-10-20', dateTo: '2026-10-21', timeFrom: null, timeTo: null, maxChargeUsd: null, note: '' }] });
  for (const [via, rules] of [['auto', twoDays], ['approve', testModeOff]]) {
    let left = null;
    const first = setup({ rules, adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), confirm: () => { left = first.store.readState(); return { ok: true }; } } });
    const p = first.machine.tick();
    if (via === 'approve') {
      await until(() => kinds(first.sent).includes('approval'));
      first.machine.decide('h1', 'confirm');
    }
    await p;
    assert.deepEqual([first.store.readState().hold, first.store.readState().booked.uncertain], [null, undefined], 'with an answer nothing stays unclear');

    let online = false; // right after a start there may be no internet yet
    const next = setup({ rules: twoDays, state: left, notify: () => (online ? {} : null), adapterPlan: { listSlots: found([slot('2026-10-21', '19:00')]), hold: holdOk('h2') } });
    next.machine.init();
    const { booked, hold } = next.store.readState();
    assert.deepEqual([hold, booked.slot, booked.via, booked.uncertain, booked.reservationId], [null, { date: '2026-10-20', time: '19:00', partySize: 2 }, via, true, null]);
    assert.equal(next.store.readEvents().at(-1).kind, 'booking_uncertain');
    assert.equal((await next.machine.tick()).phase, 'booked');
    online = true;
    for (let i = 0; i < 3; i++) assert.equal((await next.machine.tick()).phase, 'booked');
    assert.deepEqual(next.sent.map(x => [x.kind, x.text, x.link]), Array(2).fill(['uncertain', msg.uncertain(left.hold.slot, link, 'DoorDash'), link]), 'tried again until it arrived, and then no more');
    assert.deepEqual(next.adapter.calls, []);
    next.machine.clearBooked(); // the person has looked, and there is no such booking
    assert.equal((await next.machine.tick()).phase, 'booked');
    assert.deepEqual(next.store.readState().booked.slot.date, '2026-10-21');
  }
});

// The site's answer is in the state before the message about it goes out, which can take a while.
test('a bot closed after the answer to a booking keeps what the answer was', async () => {
  const left = [];
  const watched = (confirm, during) => setup({ rules: autoOn, notify: kind => { if (kind === during) left.push(structuredClone(one.store.readState())); return {}; },
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), confirm } });
  let one = watched({ ok: true, reservationId: 'res-7' }, 'booked');
  await one.machine.tick();
  one = watched({ ok: false, uncertain: false, reason: 'the card was refused' }, 'confirmFailed');
  await one.machine.tick();
  assert.deepEqual(left.map(s => [s.booked?.reservationId, 'pressed' in s.hold]), [['res-7', true], [undefined, false]]);
  for (const [i, wanted, says] of [[0, 'booked', ['booked']], [1, 'watching', []]]) {
    const next = setup({ rules: autoOn, state: left[i] });
    next.machine.init();
    assert.deepEqual([next.store.readState().hold, next.store.readState().booked], [null, left[i].booked]);
    assert.equal((await next.machine.tick()).phase, wanted);
    assert.deepEqual(kinds(next.sent), says); // the message had not left when the bot was closed
  }
});

// Cancelling late can cost a fee. With no internet in the seconds after a booking, or with the bot closed before the message was out,
// the person never heard of the table.
test('a booking is told until one chat app has it, with the same words, also by a bot that was started again', async () => {
  const checkout = { chargeNowUsd: 0, requireCard: true, seating: 'Bar', policyText: '$50 a person for a no-show', dashpassExclusive: false };
  for (const answer of [{ ok: true, reservationId: 'res-7' }, { ok: false, uncertain: true, reason: 'no answer' }]) {
    const kind = answer.ok ? 'booked' : 'uncertain';
    let online = false;
    const bot = more => setup({ rules: autoOn, notify: k => (k === kind && !online ? null : {}), ...more });
    const first = bot({ adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), checkout, confirm: answer } });
    await first.machine.tick();
    const [{ text, link }] = first.sent.filter(x => x.kind === kind);
    if (answer.ok) assert.match(text, /\nSeating: Bar\nPolicy: \$50 a person for a no-show\n/);
    const next = bot({ state: first.store.readState() });
    next.machine.init();
    await next.machine.tick();
    for (const x of [first, next]) {
      online = false;
      await x.machine.tick();
      online = true;
      x.sent.length = 0;
      for (let i = 0; i < 3; i++) assert.equal((await x.machine.tick()).phase, 'booked');
      assert.deepEqual(x.sent.map(y => [y.kind, y.text, y.link]), [[kind, text, link]]);
      assert.deepEqual(Object.keys(x.store.readState().booked).sort(), ['at', ...(answer.ok ? [] : ['reason']), 'reservationId', 'slot', ...(answer.ok ? [] : ['uncertain']), 'via']);
      assert.equal(x.store.readState().booked.unsent, undefined);
    }
  }
});

test('with no chat app set up nobody can be told of a booking, and nothing is sent again and again', async () => {
  const lines = [];
  const notifier = { names: [], send: async kind => { lines.push(kind); return null; } };
  const { machine, store } = setup({ rules: autoOn, notifier, adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') } });
  for (let i = 0; i < 3; i++) await machine.tick();
  assert.deepEqual([lines.filter(k => k === 'booked').length, store.readState().booked.unsent], [1, undefined]);
});

test("'Forget this booking' holds also when it is pressed while the message about the booking is on its way", async () => {
  const unsent = { kind: 'uncertain', text: 'x', link: 'https://example.com/table' };
  const booked = { at: NOON.toISOString(), slot: { date: '2026-10-20', time: '19:00', partySize: 2 }, reservationId: null, via: 'auto', uncertain: true, reason: 'x', unsent };
  let arrive;
  const { machine, store } = setup({ state: { booked }, notify: () => new Promise(resolve => { arrive = () => resolve({}); }) });
  const p = machine.tick();
  await until(() => arrive);
  machine.clearBooked();
  arrive();
  assert.equal((await p).phase, 'watching');
  assert.equal(store.readState().booked, null);
});

// The day was over at the next start, and so was the lock, with the message still waiting for the internet.
test('a booking that nobody has heard of yet is not over with its day', async () => {
  const booked = { at: NOON.toISOString(), slot: { date: '2026-10-11', time: '19:00', partySize: 2 }, reservationId: null, via: 'approve', unsent: { kind: 'booked', text: 'Booked!' } };
  let online = false;
  const { machine, store, sent } = setup({ state: { booked }, notify: () => (online ? {} : null) });
  assert.equal((await machine.tick()).phase, 'booked');
  assert.deepEqual([kinds(sent), store.readState().booked.slot.date], [['booked'], '2026-10-11']);
  online = true;
  assert.equal((await machine.tick()).phase, 'watching');
  assert.deepEqual([kinds(sent), store.readState().booked], [['booked', 'booked', 'bookedOver'], null]);
});

// The record of the booking did not reach the disk, and the mark of the final button was wiped all the same: a bot started again knew of
// neither, and booked a second table.
test('a booking that the disk does not take at once is written again, and the mark of the final button stays until it is', async () => {
  // The writes that fail: the booking, the word that it was told, the end of the hold, and the first one of the next check.
  for (const [failures, marks] of [[1, [false, true]], [2, [false, true]], [3, [true, false]], [4, [true, false]]]) {
    let left = failures;
    let busy = false; // from the moment the final button is pressed
    const { machine, store } = setup({ rules: autoOn, adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), confirm: { ok: false, uncertain: true, reason: 'no answer' } },
      store: s => ({ ...s, writeState(patch, how) {
        if (busy && left > 0) { left -= 1; throw new Error('EBUSY'); }
        busy ||= Boolean(patch.hold?.pressed);
        return s.writeState(patch, how);
      } }) });
    await machine.tick().catch(() => {});
    const state = store.readState();
    assert.deepEqual([Boolean(state.hold?.pressed), Boolean(state.booked)], marks, `${failures}`);
    await machine.tick().catch(() => {});
    await machine.tick();
    assert.deepEqual([store.readState().hold, store.readState().booked.slot.date], [null, '2026-10-20'], `${failures}`);
  }
});

// A power cut right afterwards must not undo what keeps the bot from booking twice.
test('the mark of the final button and the booking go to the disk itself, not only to its memory', async () => {
  const writes = [];
  const { machine } = setup({ rules: autoOn, adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') },
    store: s => ({ ...s, writeState(patch, how) { writes.push([patch.hold?.pressed ? 'pressed' : patch.booked ? 'booked' : null, how?.flush === true]); return s.writeState(patch, how); } }) });
  await machine.tick();
  assert.deepEqual(writes.filter(([what]) => what).slice(0, 2), [['pressed', true], ['booked', true]]);
});

test('a price that the bot cannot read is logged as the site sent it', async () => {
  const plan = { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), checkout: { chargeNowUsd: null, priceSeen: '{"total":"see menu"}', requireCard: false, seating: '', policyText: '', dashpassExclusive: false } };
  const { machine, store } = setup({ rules: autoOn, adapterPlan: plan });
  await machine.tick();
  assert.deepEqual(store.readEvents().filter(e => e.kind === 'price_unread').map(e => [e.holdId, e.seen]), [['h1', '{"total":"see menu"}']]);
});

// How a booking stands is written down for the next start only. A disk that takes nothing more must not cost the table or a message.
test('a disk that fails in the middle of a booking stops neither the booking nor what is said about it', async () => {
  const failing = confirm => {
    let full = false; // from the moment the final button is pressed
    return setup({ rules: autoOn, adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), confirm },
      store: s => ({ ...s, writeState(patch) {
        full ||= Boolean(patch.hold?.pressed);
        if (full) throw new Error('no space left');
        return s.writeState(patch);
      } }) });
  };
  for (const [answer, told, released] of [
    [{ ok: false, uncertain: false, reason: 'the card was refused' }, 'confirmFailed', true],
    [{ ok: true, reservationId: 'res-7' }, 'booked', false],
    [{ ok: false, uncertain: true, reason: 'no answer' }, 'uncertain', false],
  ]) {
    const { machine, sent, adapter } = failing(answer);
    await machine.tick().catch(() => {}); // the check itself may end in an error on such a disk
    assert.deepEqual([kinds(sent), adapter.calls.some(c => c[0] === 'release')], [['slotFound', told], released]);
  }
});

test('a table left unclear is told of also when the restaurant was switched off meanwhile', async () => {
  const booked = { at: NOON.toISOString(), slot: { date: '2026-10-20', time: '19:00', partySize: 2 }, reservationId: null, via: 'auto', uncertain: true, reason: 'x', unsent: { kind: 'uncertain', text: 'x', link: 'https://example.com/table' } };
  const { machine, store, sent } = setup({ rules: r => ({ ...r, enabled: false }), state: { booked } });
  assert.equal((await machine.tick()).phase, 'disabled');
  await machine.tick();
  assert.deepEqual(sent.map(x => [x.kind, x.link]), [['uncertain', 'https://example.com/table']]);
  assert.equal(store.readState().booked.uncertain, true);
});

test('a bot closed while a table was only on hold starts as if nothing had happened', async () => {
  let left = null;
  const first = setup({ rules: testModeOff, adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), checkout: () => { left = first.store.readState(); throw new Error('closed'); } } });
  await first.machine.tick();
  const next = setup({ state: left });
  next.machine.init();
  assert.deepEqual([left.hold.slot.time, next.store.readState().hold, next.store.readState().booked], ['19:00', null, null]);
  assert.equal((await next.machine.tick()).phase, 'watching');
  assert.deepEqual(next.sent, []);
});

test('a failed confirm releases the hold and reports it', async () => {
  const { machine, store, sent, adapter } = setup({ rules: testModeOff,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), confirm: { ok: false, reason: 'HTTP 500' } } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'confirm');
  await p;
  assert.ok(kinds(sent).includes('confirmFailed'));
  assert.ok(adapter.calls.some(c => c[0] === 'release'));
  assert.equal(store.readState().booked, null);
});

// DoorDash can refuse a hold with 403 RESERVATION_HOLD_FAILED (seen 2026-10-12).
test('a refused hold stops the tick, sends the link, and starts a 30-minute link-only cooldown', async () => {
  const { machine, store, sent, adapter } = setup({
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00'), slot('2026-10-20', '20:00')]), hold: { ok: false, reason: 'refused' } } });
  await machine.tick();
  assert.equal(adapter.calls.filter(c => c[0] === 'hold').length, 1);
  const alert = sent.find(x => x.kind === 'refused');
  assert.match(alert.text, /https:\/\/www\.doordash\.com\/dineout\/reservation\/checkout\?date=2026-10-20/);
  assert.equal(Date.parse(store.readState().holdCooldownUntil) - NOON.getTime(), 30 * 60_000);
});

test('during the cooldown found slots are sent as links once per slot, never held', async () => {
  const { machine, sent, adapter } = setup({
    state: { holdCooldownUntil: new Date(NOON.getTime() + 10 * 60_000).toISOString() },
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]) } });
  await machine.tick();
  await machine.tick();
  assert.ok(!adapter.calls.some(c => c[0] === 'hold'));
  assert.equal(kinds(sent).filter(k => k === 'slotAlert').length, 1);
  assert.match(sent.find(x => x.kind === 'slotAlert').text, /https:\/\/www\.doordash\.com\/dineout/);
});

test('after the cooldown ends, holds resume', async () => {
  const { machine, adapter } = setup({
    state: { holdCooldownUntil: new Date(NOON.getTime() - 60_000).toISOString() },
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]) } });
  await machine.tick();
  assert.ok(adapter.calls.some(c => c[0] === 'hold'));
  assert.equal(machine.status().holdCooldownUntil, null);
});

const autoOn = r => ({ ...r, testMode: false, rules: [{ id: 'a1', type: 'auto', dateFrom: '2026-10-20', dateTo: '2026-10-20', timeFrom: null, timeTo: null, maxChargeUsd: null, note: '' }] });

// Its link is for looking at the reservations, and has no [I booked it] under it: the bot may have booked the table itself.
test('an uncertain confirm locks the bot, keeps the hold, and asks the user to check', async () => {
  const { machine, store, sent, adapter } = setup({ rules: testModeOff,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), confirm: { ok: false, uncertain: true, reason: 'no answer within 45 s' }, screenshot: 'seen.png' } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'confirm');
  await p;
  assert.equal(store.readState().booked.uncertain, true);
  assert.ok(!adapter.calls.some(c => c[0] === 'release'));
  const told = sent.find(x => x.kind === 'uncertain');
  assert.match(told.text, /https:\/\/www\.doordash\.com\/dineout/);
  assert.equal(told.photo, 'seen.png'); // what the page showed at that moment
  assert.equal(told.buttons ?? null, null);
  const before = adapter.calls.length;
  assert.equal((await machine.tick()).phase, 'booked');
  assert.equal(adapter.calls.length, before);
});

test('a booking without a reservation id still counts as booked', async () => {
  const { machine, store, sent } = setup({ rules: autoOn,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), confirm: { ok: true, reservationId: null } } });
  await machine.tick();
  assert.equal(store.readState().booked.via, 'auto');
  assert.ok(kinds(sent).includes('booked'));
});

test('a booking the disk cannot record is still announced and never repeated', async () => {
  const { machine, store, sent, adapter } = setup({ rules: autoOn,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') } });
  const write = store.writeState;
  store.writeState = patch => { if (patch.booked) throw new Error('EPERM: rename'); return write(patch); };
  await machine.tick();
  assert.ok(kinds(sent).includes('booked'));
  const holds = adapter.calls.filter(c => c[0] === 'hold').length;
  assert.equal((await machine.tick()).phase, 'booked');
  assert.equal(adapter.calls.filter(c => c[0] === 'hold').length, holds);
  assert.equal(machine.status().booked.via, 'auto');
});

test('clearBooked unlocks the bot after the user has checked', async () => {
  const { machine, store } = setup({ state: { booked: { slot: { date: '2026-10-20', time: '19:00', partySize: 2 }, uncertain: true } } });
  assert.equal((await machine.tick()).phase, 'booked');
  machine.clearBooked();
  assert.equal(store.readState().booked, null);
  assert.equal((await machine.tick()).phase, 'watching');
});

test('a hold that throws is reported with the slot link instead of vanishing', async () => {
  const { machine, sent } = setup({
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: () => { throw new Error('Target page, context or browser has been closed'); } } });
  const r = await machine.tick();
  assert.match(sent.find(x => x.kind === 'holdError').text, /https:\/\/www\.doordash\.com\/dineout/);
  assert.equal(r.phase, 'watching');
});

test('a confirm that throws is treated as uncertain, never retried', async () => {
  const { machine, store, sent, adapter } = setup({ rules: testModeOff,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), confirm: () => { throw new Error('Execution context was destroyed'); } } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'confirm');
  await p;
  assert.equal(store.readState().booked.uncertain, true);
  assert.ok(kinds(sent).includes('uncertain'));
  assert.ok(!adapter.calls.some(c => c[0] === 'release'));
});

test('a release that throws is reported and the tick still ends', async () => {
  const { machine, sent } = setup({ rules: testModeOff,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), release: () => { throw new Error('Target closed'); } } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'cancel');
  await p;
  assert.match(sent.find(x => x.kind === 'released').text, /Could not release/);
});

// DoorDash can refuse to take a table back. It stays held for up to five minutes then, and the person would read that it was
// released, or nothing.
const STAYS_HELD = '↩ Could not release the held table: Tue 10/20 7:00 PM · for 2\nIt releases by itself within 5 minutes.';
const refuses = () => { throw new Error('release HTTP 403'); };
test('however a try ends, a table that was not taken back is told as still held, and never as released', async () => {
  const recorded = { at: NOON.toISOString(), slot: { date: '2026-10-21', time: '20:00', partySize: 2 }, reservationId: null, via: 'manual' };
  const ways = [ // what ends the try, what is set up for it, what happens before the tap (false: no tap comes), and the message for it
    ['test mode', { rules: r => r }, () => {}, 'testStop'],
    ['a booking recorded meanwhile', {}, store => store.writeState({ booked: recorded }), 'alreadyBooked'],
    ['a confirm that failed', { plan: { confirm: { ok: false, reason: 'HTTP 409' } } }, () => {}, 'confirmFailed'],
    ['a checkout that cannot be read', { plan: { checkout: () => { throw new Error('checkout HTTP 500'); } } }, false, 'uiChanged'],
    ['an approval that did not arrive', { notify: kind => (kind === 'approval' ? null : {}), sleep: async () => {} }, false, 'approval'],
  ];
  for (const [what, { rules = testModeOff, plan = {}, ...more }, before, kind] of ways) {
    for (const took of [true, false]) {
      const { machine, store, sent, adapter } = setup({ rules, ...more,
        adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), ...plan, ...(took ? {} : { release: refuses }) } });
      const p = machine.tick();
      if (before) {
        await until(() => kinds(sent).includes('approval'));
        before(store);
        machine.decide('h1', 'confirm');
      }
      await p;
      const end = sent.slice(kinds(sent).lastIndexOf(kind));
      assert.deepEqual(end.map(x => x.kind), took ? [kind] : [kind, 'released'], what);
      if (!took) assert.equal(end[1].text, STAYS_HELD, what);
      assert.equal(/table was released/.test(end[0].text), took && kind === 'testStop', what);
      assert.equal(adapter.calls.filter(c => c[0] === 'release').length, 1, what);
    }
  }
});

test('a table that was not taken back is not told as held once its time is over, nor on Resy, which holds none', async () => {
  let at = NOON;
  const late = setup({ rules: testModeOff, clock: () => at, adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1', 10_050), // no tap within 50 ms
    release: () => { at = new Date(NOON.getTime() + 10_050); refuses(); } } });
  await late.machine.tick();
  assert.deepEqual(late.sent.filter(x => x.kind === 'released').map(x => x.text), ['↩ Released the held table (timed out): Tue 10/20 7:00 PM · for 2']);
  for (const [answer, texts] of [['cancel', ['↩ Released the held table (cancelled): Wed 10/21 7:00 PM · for 4']], ['confirm', []]]) {
    const { machine, sent } = setupCarbone({ over: { testMode: true }, adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000), release: refuses } });
    const p = machine.tick();
    await until(() => kinds(sent).includes('approval'));
    machine.decide('h1', answer);
    await p;
    assert.deepEqual(sent.filter(x => x.kind === 'released').map(x => x.text), texts, answer);
  }
});

test('a rate-limited hold backs off instead of trying the next slot', async () => {
  const { machine, store, adapter } = setup({
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00'), slot('2026-10-20', '20:00')]), hold: { ok: false, reason: 'rate_limited', detail: 'HTTP 429' } } });
  await machine.tick();
  assert.equal(adapter.calls.filter(c => c[0] === 'hold').length, 1);
  assert.equal(store.readState().backoff.reason, 'rate_limited');
});

test('a hold error stops the tick and hands the user the link', async () => {
  const { machine, sent, adapter } = setup({
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00'), slot('2026-10-20', '20:00')]), hold: { ok: false, reason: 'error', detail: 'HTTP 503' } } });
  await machine.tick();
  assert.equal(adapter.calls.filter(c => c[0] === 'hold').length, 1);
  assert.match(sent.find(x => x.kind === 'holdError').text, /HTTP 503[\s\S]*https:\/\/www\.doordash\.com/);
});

test('test mode reports what the final button looks like without clicking it', async () => {
  const { machine, sent, adapter } = setup({
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), findConfirm: { found: true, label: 'Reserve', enabled: true } } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'confirm');
  await p;
  assert.match(sent.find(x => x.kind === 'testStop').text, /Reserve/);
  assert.ok(adapter.calls.some(c => c[0] === 'findConfirm'));
  assert.ok(!adapter.calls.some(c => c[0] === 'confirm'));
});

// The slot's link goes out the moment the bot starts holding, so that the person can book it in
// their own browser if the bot cannot.
test('the slot link goes out before the hold starts, saying the bot is holding it', async () => {
  let linkedBeforeHold = null;
  const { machine, sent } = setup({ rules: testModeOff,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]),
      hold: () => { linkedBeforeHold = kinds(sent).includes('slotFound'); return { ok: false, reason: 'gone' }; } } });
  await machine.tick();
  assert.equal(linkedBeforeHold, true);
  const m = sent.find(x => x.kind === 'slotFound').text;
  assert.match(m, /holding it now/);
  assert.match(m, /https:\/\/www\.doordash\.com\/dineout\/reservation\/checkout\?date=2026-10-20/);
});

test('an auto-rule slot gets the link with a clear "the bot is booking it" note', async () => {
  const { machine, sent } = setup({ rules: autoOn,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') } });
  await machine.tick();
  const m = sent.find(x => x.kind === 'slotFound').text;
  assert.match(m, /the bot is booking it right now/);
  assert.match(m, /Do not book it yourself/);
  assert.match(m, /https:\/\/www\.doordash\.com\/dineout/);
});

test('a slot seen again within 10 minutes is not linked twice', async () => {
  const { machine, sent } = setup({ rules: testModeOff,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: { ok: false, reason: 'gone' } } });
  await machine.tick();
  await machine.tick();
  assert.equal(kinds(sent).filter(k => k === 'slotFound').length, 1);
});

test('in test mode the slot link says the bot will not book', async () => {
  const { machine, sent } = setup({
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: { ok: false, reason: 'gone' } } });
  await machine.tick();
  assert.match(sent.find(x => x.kind === 'slotFound').text, /Test mode/);
});

// The bot waits at least as long as DoorDash asks (retry-after), plus a small margin.
test('a 429 backs off for at least the retry-after the site asked for', async () => {
  const { machine, store } = setup({
    adapterPlan: { listSlots: { status: 'rate_limited', httpStatus: 429, slots: [], ms: 3, retryAfterSec: 241 } } });
  await machine.tick();
  assert.equal(Date.parse(store.readState().backoff.until) - NOON.getTime(), 246_000);
});

test('a 429 on the hold backs off for the retry-after as well', async () => {
  const { machine, store } = setup({
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: { ok: false, reason: 'rate_limited', retryAfterSec: 241 } } });
  await machine.tick();
  assert.equal(Date.parse(store.readState().backoff.until) - NOON.getTime(), 246_000);
});

// A booking unlocks by itself on the day after its date, and the user hears that watching has resumed.
// Before, it kept its restaurant locked until someone reset it (2026-12-05).
test('a booking unlocks by itself the day after its date, and says so', async () => {
  let now = NOON; // 10/12
  const booked = { at: NOON.toISOString(), slot: { date: '2026-10-12', time: '19:00', partySize: 2 }, reservationId: 'r1', via: 'approve' };
  const { machine, store, sent } = setup({ clock: () => now, state: { booked } });
  assert.equal((await machine.tick()).phase, 'booked'); // the day itself: still locked
  now = new Date('2026-10-13T04:30:00Z'); // 00:30 ET on 10/13
  assert.equal((await machine.tick()).phase, 'watching');
  assert.equal(store.readState().booked, null);
  assert.equal(machine.status().booked, null);
  assert.match(sent.find(s => s.kind === 'bookedOver').text, /The booking date Mon 10\/12 7:00 PM has passed, so watching resumes/);
  assert.equal(store.readEvents().filter(e => e.kind === 'booked_over').length, 1);
});

test('a booking made in this run unlocks after its day too', async () => {
  let now = NOON;
  const { machine, store } = setup({ clock: () => now, rules: autoOn,
    adapterPlan: { listSlots: [found([slot('2026-10-20', '19:00')]), found([])], hold: holdOk('h1') } });
  await machine.tick();
  assert.equal(machine.status().booked.slot.date, '2026-10-20');
  now = new Date('2026-10-20T16:00:00Z');
  assert.equal((await machine.tick()).phase, 'booked');
  now = new Date('2026-10-21T16:00:00Z');
  assert.equal((await machine.tick()).phase, 'watching');
  assert.equal(machine.isBooked(), false);
  assert.equal(store.readState().booked, null);
});

// A restaurant that unlocks after its booked day would say "😴 The computer was asleep, so the 23:58–00:05 fast watching
// was missed": its next check is still the one planned before the booking.
test('unlocking after the booked day raises no missed-window alarm for the days it was locked', async () => {
  const booked = { at: NOON.toISOString(), slot: { date: '2026-10-12', time: '19:00', partySize: 2 }, reservationId: 'r1', via: 'approve' };
  const { machine, sent } = setup({ clock: () => new Date('2026-10-13T13:20:00Z'), // 09:20 ET on 10/13, after the 08:58 window
    state: { booked, nextTickAt: '2026-10-12T12:50:00.000Z' } });
  assert.equal((await machine.tick()).phase, 'watching');
  assert.deepEqual(kinds(sent).filter(k => k === 'bookedOver' || k === 'missed'), ['bookedOver']);
});

test('a booked restaurant expects no check: reset by hand later, it raises no missed-window alarm', async () => {
  let now = new Date('2026-10-12T12:50:00Z'); // 08:50 ET
  const booked = { at: NOON.toISOString(), slot: { date: '2026-10-20', time: '19:00', partySize: 2 }, reservationId: 'r1', via: 'approve' };
  const { machine, store, sent } = setup({ clock: () => now, state: { booked, nextTickAt: '2026-10-12T12:51:00.000Z' } });
  assert.equal((await machine.tick()).phase, 'booked');
  assert.equal(store.readState().nextTickAt, null);
  now = new Date('2026-10-12T13:20:00Z'); // 09:20 ET, after the 08:58 window it did not watch
  machine.clearBooked();
  assert.equal((await machine.tick()).phase, 'watching');
  assert.equal(kinds(sent).includes('missed'), false);
});

// The unlock arms the auto rules again: a rule running 10/12-10/31 that booked 10/12 would book a second
// table by itself on 10/13. So while one still runs, the lock holds until the user presses 'Forget this
// booking'.
const rangeAuto = r => ({ ...r, testMode: false,
  rules: [{ id: 'a1', type: 'auto', dateFrom: '2026-10-12', dateTo: '2026-10-31', timeFrom: null, timeTo: null, maxChargeUsd: null, note: '' }] });

test('an auto rule still running keeps the restaurant locked after its booked day, and says so once', async () => {
  let now = NOON; // 10/12
  const { machine, sent, adapter } = setup({ clock: () => now, rules: rangeAuto,
    adapterPlan: { listSlots: [found([slot('2026-10-12', '19:00')]), found([])], hold: holdOk('h1') } });
  await machine.tick();
  assert.equal(machine.status().booked.slot.date, '2026-10-12');
  now = new Date('2026-10-13T16:00:00Z');
  assert.equal((await machine.tick()).phase, 'booked');
  now = new Date('2026-10-13T16:01:00Z');
  assert.equal((await machine.tick()).phase, 'booked');
  assert.equal(machine.status().booked.slot.date, '2026-10-12'); // no second table
  assert.equal(adapter.calls.filter(c => c[0] === 'listSlots').length, 1); // a held restaurant does not even search
  assert.deepEqual(kinds(sent).filter(k => k === 'bookedHeld' || k === 'bookedOver' || k === 'booked'), ['booked', 'bookedHeld']);
  assert.match(sent.find(s => s.kind === 'bookedHeld').text, /The booking date Mon 10\/12 7:00 PM has passed, but an auto-book rule is still running[\s\S]*'Forget this booking'/);
  now = new Date('2026-11-01T16:00:00Z'); // the rule has ended
  assert.equal((await machine.tick()).phase, 'watching');
  assert.deepEqual(kinds(sent).filter(k => k === 'bookedHeld' || k === 'bookedOver'), ['bookedHeld', 'bookedOver']);
});

// The same for the DoorDash group, of which the bot never books two by itself.
test("a restaurant stays locked after its day while another of its group still has an auto rule", async () => {
  const booked = { at: NOON.toISOString(), slot: { date: '2026-10-12', time: '19:00', partySize: 2 }, reservationId: 'r1', via: 'approve' };
  let others = true;
  const seen = [];
  const { machine, sent } = setup({ clock: () => new Date('2026-10-13T16:00:00Z'), state: { booked },
    othersAutoLeft: today => { seen.push(today); return others; } });
  assert.equal((await machine.tick()).phase, 'booked');
  assert.equal((await machine.tick()).phase, 'booked');
  assert.deepEqual(kinds(sent), ['bookedHeld']);
  assert.equal(seen[0], '2026-10-13');
  others = false;
  assert.equal((await machine.tick()).phase, 'watching');
  assert.ok(kinds(sent).includes('bookedOver'));
});

// 2026-12-05: "Last error: Table search failed (HTTP 0)" stayed on the dashboard and read as a broken bot, though
// only a check now and then had failed. The error now carries its time, and the last good check is known, so the
// page can show an old error as over.
test('the last error carries its time, and the last good check is known', async () => {
  let now = NOON;
  const { machine } = setup({ clock: () => now,
    adapterPlan: { listSlots: [{ status: 'error', httpStatus: 0, slots: [], ms: 3 }, found([])] } });
  await machine.tick();
  let s = machine.status();
  assert.deepEqual([s.lastError, s.lastErrorAt, s.lastOkAt], ['Table search failed (HTTP 0)', NOON.toISOString(), null]);
  now = new Date(NOON.getTime() + 60_000);
  await machine.tick();
  s = machine.status();
  assert.deepEqual([s.lastError, s.lastErrorAt, s.lastOkAt], ['Table search failed (HTTP 0)', NOON.toISOString(), now.toISOString()]);
});

// 2026-12-05: switched-off restaurants are checked every 10 seconds; their state is not rewritten each time.
test('a switched-off restaurant clears its next check once, not at every check', async () => {
  const { machine, store } = setup({ rules: r => ({ ...r, enabled: false }), state: { nextTickAt: NOON.toISOString() } });
  let writes = 0;
  const write = store.writeState;
  store.writeState = patch => { writes++; return write(patch); };
  assert.equal(machine.off().phase, 'disabled');
  machine.off();
  await machine.tick();
  assert.equal(store.readState().nextTickAt, null);
  assert.equal(writes, 1);
});

test('status follows the switch at once: off reads Off, and on reads Starting until the first check', async () => {
  let enabled = true;
  const { machine, store } = setup();
  await machine.tick();
  assert.equal(machine.status().phase, 'watching');
  const flip = on => { enabled = on; assert.equal(store.writeRules({ ...store.readRules(), enabled }, 'dashboard').ok, true); };
  flip(false);
  assert.equal(machine.status().phase, 'disabled'); // before the loop has noticed
  machine.off();
  flip(true);
  assert.equal(machine.status().phase, 'starting');
  await machine.tick();
  assert.equal(machine.status().phase, 'watching');
});

test('a switched-off restaurant makes no calls and says so', async () => {
  const { machine, adapter } = setup({ rules: r => ({ ...r, enabled: false }) });
  const res = await machine.tick();
  assert.equal(res.phase, 'disabled');
  assert.equal(adapter.calls.length, 0);
  assert.equal(machine.status().enabled, false);
});

test('status names the restaurant and its platform', () => {
  const { machine } = setup();
  const s = machine.status();
  assert.deepEqual([s.id, s.name, s.platform, s.target], ['eightysix', 'The Eighty Six', 'doordash', 'The Eighty Six']);
});

test('alerts name the platform of the restaurant', async () => {
  let t = NOON.getTime();
  const { machine, sent } = setupCarbone({ clock: () => new Date(t),
    adapterPlan: { listSlots: { status: 'logged_out', httpStatus: 401, slots: [], ms: 3 }, checkSession: 'logged_out' } });
  await machine.tick();
  t += 60_000; // the second reading confirms the logout
  await machine.tick();
  assert.match(sent.find(s => s.kind === 'login').text, /logged out of Resy/);
});

test('a Resy restaurant checks every date up to daysAhead, also in a fast window', async () => {
  const { machine, adapter } = setupCarbone(); // 12:00 ET is inside Carbone's 11:50–12:02 window
  const res = await machine.tick();
  assert.equal(res.phase, 'watching_fast');
  const q = adapter.calls.find(c => c[0] === 'listSlots')[1];
  assert.equal(q.dates.length, 32); // today + 31
  assert.equal(q.partySize, 4);
});

test('slots outside the wanted windows are ignored', async () => {
  const { machine, sent } = setupCarbone({ adapterPlan: { listSlots: found([cslot('2026-10-21', '12:00')]) } });
  await machine.tick();
  assert.deepEqual(kinds(sent), []);
});

// A Resy date whose times could not be read is still a link, once its times stayed unknown for three checks
// in a row (2026-12-12).
test('a date with unknown times becomes one link alert, and the calendar horizon is recorded', async () => {
  const { machine, sent, store, adapter } = setupCarbone({ adapterPlan: {
    listSlots: { status: 'ok', httpStatus: 200, slots: [], openDays: ['2026-10-21'], horizon: '2026-11-11', ms: 3 } } });
  await machine.tick();
  await machine.tick();
  await machine.tick();
  assert.deepEqual(kinds(sent), ['slotAlert']);
  assert.match(sent[0].text, /A table for 4 is open on Wed 10\/21/);
  const o = store.readObservations().at(-1);
  assert.deepEqual([o.horizon, o.openDays], ['2026-11-11', ['2026-10-21']]);
  const q = adapter.calls.find(c => c[0] === 'listSlots')[1];
  assert.equal(q.wantDay('2026-10-21'), true);
});

// 13:00 ET is outside Carbone's fast windows.
test('Carbone\'s slow check comes back after one minute', async () => {
  const { machine } = setupCarbone({ clock: () => new Date('2026-10-12T17:00:00Z') });
  const r = await machine.tick();
  assert.deepEqual([r.phase, r.delayMs], ['watching', 60000]);
});

// Resy has no hold: a slot there opens the booking window and asks with three buttons. 2026-10-21 is
// a Wednesday, inside Carbone's wanted window of 18:00-19:30.
const cslot = (date, time) => ({ ...slot(date, time), partySize: 4 });

test('a Carbone slot opens the booking window and asks with three buttons, saying nothing is secured yet', async () => {
  const { machine, sent } = setupCarbone({ adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000) } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  const ask = sent.find(x => x.kind === 'approval');
  assert.deepEqual(ask.buttons[0].map(b => b.action), ['ok:h1', 'me:h1', 'no:h1']);
  assert.match(ask.text, /It is not secured yet/);
  assert.match(ask.text, /4 min 40 s/); // the book token's expiry minus 10 s
  assert.match(sent.find(x => x.kind === 'slotFound').text, /opening the booking window/);
  machine.decide('h1', 'cancel');
  await p;
});

test("📱 closes the booking window at once, sends the link with [I booked it]/[I didn't], and keeps watching", async () => {
  const { machine, sent, store, adapter } = setupCarbone({ adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000) } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  assert.equal(machine.decide('h1', 'manual'), 'accepted');
  const r = await p;
  assert.ok(adapter.calls.some(c => c[0] === 'release'));
  assert.ok(!adapter.calls.some(c => c[0] === 'confirm'));
  const h = sent.find(x => x.kind === 'handoff');
  assert.deepEqual(h.buttons[0].map(b => b.action), ['did:h1', 'didnt:h1']);
  assert.match(h.text, /https:\/\/www\.doordash\.com/); // the fake adapter's slotLink
  assert.equal(store.readState().booked, null);
  assert.equal(r.phase, 'watching_fast'); // 12:00 ET is inside Carbone's 11:50-12:02 window
});

test("[I booked it] locks the restaurant as booked by hand; [I didn't] changes nothing", async () => {
  const handedOff = async () => {
    const env = setupCarbone({ adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000) } });
    const p = env.machine.tick();
    await until(() => kinds(env.sent).includes('approval'));
    env.machine.decide('h1', 'manual');
    await p;
    return env;
  };
  const yes = await handedOff();
  assert.equal(await yes.machine.handoffDone('h1', true), 'accepted');
  assert.equal(yes.store.readState().booked.via, 'manual');
  assert.deepEqual(yes.store.readState().booked.slot, { date: '2026-10-21', time: '19:00', partySize: 4 });
  assert.match(yes.sent.find(x => x.kind === 'manualBooked').text, /^🔒 Recorded: you booked Wed 10\/21 7:00 PM yourself\./);
  assert.equal((await yes.machine.tick()).phase, 'booked');
  assert.equal(await yes.machine.handoffDone('h1', true), 'accepted'); // a double tap is fine
  assert.equal(kinds(yes.sent).filter(k => k === 'manualBooked').length, 1);
  const no = await handedOff();
  assert.equal(await no.machine.handoffDone('h1', false), 'accepted');
  assert.equal(no.store.readState().booked, null);
  assert.equal(await no.machine.handoffDone('nope', false), 'unknown');
});

// The person taps ✅ for one table and, before the bot has pressed anything, says that another one is booked.
test('a ✅ just before [I booked it] does not book a second table, and the person hears so', async () => {
  let t = NOON.getTime();
  const { machine, sent, store, adapter } = setupCarbone({ clock: () => new Date(t), adapterPlan: {
    listSlots: found([cslot('2026-10-21', '19:00'), cslot('2026-10-21', '19:30')]),
    hold: [holdOk('h1', 290_000), holdOk('h2', 290_000)] } });
  const first = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'manual');
  await first;
  t += 60_000;
  const second = machine.tick(); // 19:00 was asked a minute ago, so 19:30 is next
  await until(() => kinds(sent).filter(k => k === 'approval').length === 2);
  assert.equal(machine.decide('h2', 'confirm'), 'accepted');
  assert.equal(await machine.handoffDone('h1', true), 'accepted');
  await second;
  assert.ok(!adapter.calls.some(c => c[0] === 'confirm'));
  assert.ok(kinds(sent).includes('alreadyBooked'));
  assert.equal(store.readState().booked.via, 'manual');
});

// The tap can also come first, and then the waiting question is worth nothing.
test('[I booked it] while a question about another table waits takes the question back', async () => {
  let t = NOON.getTime();
  const { machine, sent, store, adapter } = setupCarbone({ clock: () => new Date(t), adapterPlan: {
    listSlots: found([cslot('2026-10-21', '19:00')]), hold: () => ({ ok: true, hold: { id: `h${t}`, expiresAt: new Date(t + 290_000), slot: null } }) } });
  const check = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  const holdId = machine.status().awaiting.holdId;
  assert.equal(await machine.bookedByHand({ date: '2026-10-22', time: null, partySize: 4 }), 'accepted');
  assert.equal(machine.status().awaiting, null);
  assert.equal(machine.decide(holdId, 'confirm'), 'unknown'); // "That table was already released."
  assert.equal((await check).phase, 'booked');
  assert.deepEqual(adapter.calls.map(c => c[0]).filter(c => c === 'release' || c === 'confirm'), ['release']);
  assert.equal(kinds(sent).at(-1), 'manualBooked'); // and no "Released the held table", which would sound like the booking is gone
  assert.equal(store.readState().hold, null);
  // Nobody answered that question, so it does not keep the table quiet for half an hour.
  await machine.watchAgain(store.readState().booked.at);
  t += 60_000;
  const next = machine.tick();
  await until(() => kinds(sent).filter(k => k === 'approval').length === 2);
  machine.decide(machine.status().awaiting.holdId, 'cancel');
  await next;
});

// With checks every minute, a slot the user turned down must not come back every minute.
test('a slot asked about is not asked again for 30 minutes, whatever the answer', async () => {
  let t = NOON.getTime();
  const { machine, sent, adapter } = setupCarbone({ clock: () => new Date(t), adapterPlan: {
    listSlots: found([cslot('2026-10-21', '19:00')]),
    hold: () => ({ ok: true, hold: { id: `h${t}`, expiresAt: new Date(t + 290_000), slot: null } }) } });
  const holds = () => adapter.calls.filter(c => c[0] === 'hold').length;
  const counts = [];
  const p1 = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide(`h${t}`, 'cancel');
  await p1;
  counts.push(holds());
  t += 60_000;
  await machine.tick();
  counts.push(holds());
  t += 30 * 60_000;
  const p3 = machine.tick();
  await until(() => kinds(sent).filter(k => k === 'approval').length === 2);
  machine.decide(`h${t}`, 'cancel');
  await p3;
  counts.push(holds());
  assert.deepEqual(counts, [1, 1, 2]);
});

// Resy answers from a day's last reading until the day is due again, and by then a table that the person knows of may have left: they would
// hear that it is open, and a moment later that it is gone. So slow watching waits for a check that reads its day. Tried at once are a table
// nobody has heard of, one whose last try was put off, and every table in a fast window, where a reading is a minute old at most.
test('slow watching tries a table the person knows of again only at a check that reads its day', async () => {
  const day = '2026-10-21';
  const opens = at => ({ ok: true, hold: { id: 'h1', expiresAt: new Date(at + 290_000), slot: null } });
  const beforeWindow = Date.parse('2026-10-12T15:19:00Z'); // 11:19 ET, 31 minutes before Carbone's second window opens
  const seven = cslot(day, '19:00'), nine = cslot(day, '21:00');
  const afterMidnight = cslot('2026-10-22', '00:15'), listedOnTheEvening = { ...afterMidnight, day }; // the evening's page is the one that shows it
  for (const [what, tried, { start = ONE_PM, tables = [seven], first = opens(start), fresh = [], linkOnly = false, notify }] of [
    ['its day was not read again', [], {}],
    ['its day was read again', ['19:00'], { fresh: [day] }],
    ['another day was read', [], { fresh: ['2026-10-22'] }],
    ['it is after midnight on the list of the evening, which was read again', ['00:15'], { tables: [listedOnTheEvening], fresh: [day] }],
    ['it is after midnight on the list of the evening, and only the next day was read', [], { tables: [listedOnTheEvening], fresh: ['2026-10-22'] }],
    ['it is after midnight on the list of its own date, which was read again', ['00:15'], { tables: [afterMidnight], fresh: ['2026-10-22'] }],
    ['only the question came, and its day was not read again', [], { notify: kind => (kind === 'slotFound' ? null : {}) }],
    ['only its link came, and its day was not read again', [], { linkOnly: true }],
    ['only its link came, and its day was read again', ['19:00'], { linkOnly: true, fresh: [day] }],
    ['the login was out at the last try', ['19:00'], { first: { ok: false, reason: 'logged_out' } }],
    ['the site refused to answer at the last try', ['19:00'], { first: { ok: false, reason: 'rate_limited' } }],
    ['a fast window is open', ['19:00'], { start: beforeWindow }],
    ['another table was asked about, and nobody has heard of this one', ['21:00'], { tables: [seven, nine] }],
  ]) {
    const c = ticking(start);
    const answer = read => ({ ...found(tables), fresh: read });
    const { machine, sent, store, adapter } = setupCarbone({ over: { wants: [] }, clock: c.clock, notify,
      adapterPlan: { listSlots: [answer([day]), answer(fresh)], hold: linkOnly ? { ok: false, reason: 'gone' } : [first, { ok: false, reason: 'gone' }], checkSession: 'ok' } });
    if (linkOnly) store.writeState({ holdCooldownUntil: new Date(start + 30 * 60_000).toISOString() });
    const check = machine.tick();
    if (!linkOnly && first.ok) {
      await until(() => kinds(sent).includes('approval'));
      machine.decide('h1', 'cancel');
    }
    await check;
    const holds = () => adapter.calls.filter(x => x[0] === 'hold').map(x => x[1].time);
    const [before, soFar] = [holds().length, sent.length];
    assert.equal(before, linkOnly ? 0 : 1, what);
    c.step(31 * 60_000);
    await machine.tick();
    assert.deepEqual(holds().slice(before), tried, what);
    assert.deepEqual(kinds(sent).slice(soFar), tried.length ? ['slotFound', 'lost'] : [], what);
  }
});

// DoorDash reads every date it is asked about, so nothing it shows is from an earlier reading. That goes for a table after midnight too: it
// stands on the list of the evening, under a date that this check did not ask about.
test('a DoorDash table after midnight is tried at the next check that shows it, also when its link came before', async () => {
  const c = ticking(NOON.getTime());
  const minute = () => (c.clock() - NOON) / 60_000;
  const { machine, sent } = setup({ rules: testModeOff, clock: c.clock, state: { holdCooldownUntil: new Date(NOON.getTime() + 30 * 60_000).toISOString() },
    adapterPlan: { listSlots: ({ dates }) => found(dates.join() === '2026-10-12,2026-10-13' ? [slot('2026-10-14', '00:15')] : []), hold: { ok: false, reason: 'gone' } } });
  const told = [];
  for (; minute() < 36; c.step(2 * 60_000)) {
    const before = sent.length;
    await machine.tick();
    if (sent.length > before) told.push([minute(), ...kinds(sent).slice(before)]);
  }
  assert.deepEqual(told, [[0, 'slotAlert'], [34, 'slotFound', 'lost']]); // for half an hour the bot only sent links
});

// No saved card on Resy means the link, and a reminder at most every 30 minutes.
test('a Resy account without a card gets the link and a card reminder', async () => {
  const { machine, sent, store } = setupCarbone({ adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: { ok: false, reason: 'no_card' } } });
  await machine.tick();
  const m = sent.find(x => x.kind === 'noCard').text;
  assert.match(m, /Payment Methods/);
  assert.match(m, /https:\/\/www\.doordash\.com/);
  assert.equal(store.readState().holdCooldownUntil ?? null, null);
});

// The bot never solves a robot check; it hands over the link and holds nothing for 30 minutes.
test('a captcha venue gets the link and 30 minutes of link-only alerts', async () => {
  const { machine, sent, store } = setupCarbone({ adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: { ok: false, reason: 'captcha' } } });
  await machine.tick();
  assert.ok(kinds(sent).includes('captcha'));
  assert.match(sent.find(x => x.kind === 'captcha').text, /robot check/);
  assert.equal(Date.parse(store.readState().holdCooldownUntil) - NOON.getTime(), 30 * 60_000);
});

// With checks every minute, a hold that keeps failing must not open the booking window and send a
// message at every check.
test('a slot whose hold keeps failing is tried again only after 30 minutes', async () => {
  let t = NOON.getTime();
  const { machine, sent, adapter } = setupCarbone({ clock: () => new Date(t), adapterPlan: {
    listSlots: found([cslot('2026-10-21', '19:00')]), hold: { ok: false, reason: 'error', detail: 'HTTP 500' } } });
  const holds = () => adapter.calls.filter(c => c[0] === 'hold').length;
  const counts = [];
  await machine.tick();
  counts.push(holds());
  t += 60_000;
  await machine.tick();
  counts.push(holds());
  t += 30 * 60_000;
  await machine.tick();
  counts.push(holds());
  assert.deepEqual(counts, [1, 1, 2]);
  assert.equal(kinds(sent).filter(k => k === 'holdError').length, 2);
});

test('an auto rule whose final button fails is not pressed again for 30 minutes', async () => {
  let t = NOON.getTime();
  const { machine, adapter } = setup({ clock: () => new Date(t), rules: autoOn,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'), confirm: { ok: false, uncertain: false, reason: 'HTTP 412' } } });
  await machine.tick();
  t += 60_000;
  await machine.tick();
  assert.equal(adapter.calls.filter(c => c[0] === 'confirm').length, 1);
});

// The quiet time is for failures of the slot, not of the session: after a new login the slot is tried at once.
test('a hold stopped by a lost login is tried again once the login is back', async () => {
  let t = NOON.getTime();
  const { machine, adapter } = setupCarbone({ clock: () => new Date(t), adapterPlan: {
    listSlots: found([cslot('2026-10-21', '19:00')]), hold: [{ ok: false, reason: 'logged_out' }, { ok: false, reason: 'gone' }] } });
  await machine.tick();
  t += 60_000;
  await machine.tick();
  assert.equal(adapter.calls.filter(c => c[0] === 'hold').length, 2);
});

// A hold that met a login wall must not leave a fast window blind for a minute. The next tick checks the
// session at once: found logged in, the bot goes on at once; a logout reading there still waits for a reading a
// minute after the hold's, with no other hold and no alert before it.
test('a login wall met by a hold is checked at the next tick, and a session found there lets the bot go on at once', async () => {
  let t = NOON.getTime();
  const { machine, adapter, sent, store } = setupCarbone({ clock: () => new Date(t), adapterPlan: {
    listSlots: found([cslot('2026-10-21', '19:00')]), hold: [{ ok: false, reason: 'logged_out' }, { ok: false, reason: 'gone' }], checkSession: 'ok' } });
  await machine.tick();
  t += 12_000; // Carbone's fast pace
  await machine.tick();
  assert.deepEqual(adapter.calls.map(c => c[0]), ['listSlots', 'hold', 'checkSession', 'listSlots', 'hold']);
  assert.deepEqual(kinds(sent), ['slotFound', 'lost']);
  assert.deepEqual(store.readEvents().filter(e => /^logout/.test(e.kind)).map(e => [e.kind, e.source]),
    [['logout_suspected', 'hold'], ['logout_unconfirmed', 'hold']]);
});

// Resy's slot reads are anonymous and never meet a login wall, so for Resy a mismatch is always the booking
// window's. The alert says holding has stopped while links go on, not that watching has.
test('holds that keep meeting a login wall the session check contradicts are reported as the booking window\'s', async () => {
  let t = NOON.getTime();
  const { machine, sent } = setupCarbone({ clock: () => new Date(t), adapterPlan: {
    listSlots: found([cslot('2026-10-21', '19:00')]), hold: { ok: false, reason: 'logged_out' }, checkSession: 'ok' } });
  for (let i = 0; i < 4; i++) t += (await machine.tick()).delayMs;
  assert.deepEqual(kinds(sent), ['slotFound', 'loginMismatch']);
  assert.match(sent[1].text, /Resy's booking window/);
  assert.match(sent[1].text, /only sends links/);
  assert.doesNotMatch(sent[1].text, /table search/);
  assert.match(machine.status().lastError, /booking window/);
});

test('a hold that meets a login wall alerts nobody before a check a minute later agrees', async () => {
  let t = NOON.getTime();
  const { machine, adapter, sent } = setupCarbone({ clock: () => new Date(t), adapterPlan: {
    listSlots: found([cslot('2026-10-21', '19:00')]), hold: { ok: false, reason: 'logged_out' }, checkSession: 'logged_out' } });
  await machine.tick();
  t += 3_000;
  await machine.tick(); // the session check agrees, but only a reading a minute after the hold's confirms
  t += 12_000;
  await machine.tick();
  assert.deepEqual(adapter.calls.map(c => c[0]), ['listSlots', 'hold', 'checkSession']);
  assert.ok(!kinds(sent).includes('login'));
  t += 45_000;
  assert.equal((await machine.tick()).phase, 'logged_out');
  assert.deepEqual(adapter.calls.map(c => c[0]), ['listSlots', 'hold', 'checkSession', 'checkSession']);
  assert.ok(kinds(sent).includes('login'));
});

// While the login is in doubt no check is due at a set time, so checks that fail and come back late (as
// main.mjs runs them: a failed tick, then a minute's wait) are no missed fast window. Two fail here, so the
// check that answers comes three minutes after the hold, past LIMITS.lateMs.
test('a login in doubt and failed checks after it raise no missed-window alarm', async () => {
  let t = NOON.getTime();
  let checks = 0;
  const { machine, sent } = setupCarbone({ clock: () => new Date(t), adapterPlan: {
    listSlots: found([cslot('2026-10-21', '19:00')]), hold: [{ ok: false, reason: 'logged_out' }, { ok: false, reason: 'gone' }],
    checkSession: () => {
      if (++checks > 2) return 'ok';
      t += 30_000;
      throw new Error('page.goto: Timeout 30000ms exceeded.');
    } } });
  for (let i = 0; i < 5; i++) {
    try { t += (await machine.tick()).delayMs; } catch { t += 60_000; }
  }
  assert.ok(checks >= 3, `${checks} session checks`);
  assert.ok(!kinds(sent).includes('missed'), kinds(sent).join());
});

// [I didn't] tapped by mistake must not make the next [I booked it] fail.
test("an [I didn't] tapped by mistake can still be followed by [I booked it], and a second [I booked it] changes nothing", async () => {
  const { machine, sent, store } = setupCarbone({ adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000) } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'manual');
  await p;
  assert.equal(await machine.handoffDone('h1', false), 'accepted');
  assert.equal(store.readState().booked, null);
  assert.equal(await machine.handoffDone('h1', true), 'accepted');
  assert.equal(store.readState().booked.via, 'manual');
  assert.equal(await machine.handoffDone('h1', true), 'accepted');
  assert.equal(kinds(sent).filter(k => k === 'manualBooked').length, 1);
  assert.equal(await machine.handoffDone('h1', false), 'locked'); // after [I booked it] the lock stays
  assert.equal(store.readState().booked.via, 'manual');
});

// ----- [I booked it] while the bot is at work -----
// Everything that a check found before the tap is old news. tapping: a restaurant whose tap comes from inside the bot's own work.
function tapping(start, { adapterPlan = {}, ...options } = {}) {
  const env = {};
  const tap = () => env.machine.bookedByHand({ date: '2026-10-21', time: '19:00', partySize: 4 });
  return Object.assign(env, start({ ...options, adapterPlan: adapterPlan(tap) }), { tap });
}
// What a check of a restaurant on links only can find: a table, a day whose times are unknown, and tables that could not be read.
const allKinds = { ...found([slot('2026-10-12', '19:00')]), openDays: ['2026-10-13'], unanswered: ['2026-10-13'], unread: [{ date: '2026-10-12', count: 2, dashpass: 0, times: [] }] };

test('a tap while a check reads: none of what it found is told, and all of it is once the restaurant is watched again', async () => {
  let taps = 1;
  const { machine, sent, store } = tapping(setup, { linkOnly: true, adapterPlan: tap => ({ listSlots: async () => { if (taps-- > 0) await tap(); return allKinds; } }) });
  const r = await machine.tick();
  assert.deepEqual([kinds(sent), r.phase], [['manualBooked'], 'booked']);
  await machine.watchAgain(store.readState().booked.at);
  await machine.tick();
  assert.deepEqual(kinds(sent), ['manualBooked', 'watchAgain', 'slotAlert', 'slotAlert', 'slotAlert']);
});

test('a tap while DoorDash still answers: what its next answers bring is not told', async () => {
  const { machine, sent } = tapping(setup, { linkOnly: true, adapterPlan: tap => ({ listSlots: async ({ dates, onAnswer }) => {
    onAnswer({ date: dates[0], slots: [slot(dates[0], '19:00')], unread: [] });
    await new Promise(r => setTimeout(r, 5));
    await tap();
    onAnswer({ date: dates[1], slots: [slot(dates[1], '19:00')], unread: [] });
    return found(dates.map(d => slot(d, '19:00')));
  } }) });
  await machine.tick();
  assert.deepEqual(kinds(sent), ['slotAlert', 'manualBooked']);
});

test('a tap under the first of several links: the others of that check stay unsent', async () => {
  for (const answer of [found(['18:00', '19:00', '20:00'].map(time => slot('2026-10-12', time))),
    { ...found([]), openDays: ['2026-10-12', '2026-10-13'], unanswered: ['2026-10-12', '2026-10-13'] }]) {
    let env;
    env = setup({ linkOnly: true, adapterPlan: { listSlots: answer },
      notify: kind => { if (kind === 'slotAlert') env.machine.bookedByHand({ date: '2026-10-12', time: null, partySize: null }); return {}; } });
    await env.machine.tick();
    assert.deepEqual(kinds(env.sent), ['slotAlert', 'manualBooked']);
  }
});

// The tap comes at each step between finding a table and the person's answer, where the bot asks first and where a rule lets it book.
// shortly: a question that is asked all the same lapses at once, so that a test fails then instead of waiting for minutes.
const shortly = holdOk('h1', 10_100);
test('a tap while the bot is at a table: the table goes back, and nothing is asked, booked or said of it', async () => {
  const autoRule = { id: 'a1', type: 'auto', dateFrom: '2026-10-21', dateTo: '2026-10-21', timeFrom: null, timeTo: null, maxChargeUsd: null, note: '' };
  const readsCheckout = { chargeNowUsd: 0, requireCard: true, seating: '', policyText: '', dashpassExclusive: false };
  const steps = {
    'while it reads the tables': tap => ({ listSlots: async () => { await tap(); return found([cslot('2026-10-21', '19:30')]); } }),
    'while it opens the booking window': tap => ({ hold: async () => { await tap(); return shortly; } }),
    'while it reads the price': tap => ({ checkout: async () => { await tap(); return readsCheckout; } }),
    'while it reads a price that it cannot read': tap => ({ checkout: async () => { await tap(); throw new Error('checkout HTTP 500'); } }),
    'while it takes the picture': tap => ({ screenshot: async () => { await tap(); return 'shot.png'; } }),
    'while it gives up on a price that it cannot read': tap => ({ checkout: async () => { throw new Error('checkout HTTP 500'); }, release: tap }),
  };
  for (const [when, plan] of Object.entries(steps)) {
    for (const rules of [[], [autoRule]]) {
      const { machine, sent, store, adapter } = tapping(setupCarbone, { over: { rules },
        adapterPlan: tap => ({ listSlots: found([cslot('2026-10-21', '19:30')]), hold: shortly, ...plan(tap) }) });
      const r = await machine.tick();
      const label = `${when}, ${rules.length ? 'by a rule' : 'asking first'}`;
      const reads = when === 'while it reads the tables';
      assert.deepEqual(kinds(sent), reads ? ['manualBooked'] : ['slotFound', 'manualBooked'], label);
      const calls = adapter.calls.map(c => c[0]);
      assert.deepEqual(['hold', 'release', 'confirm'].map(c => calls.filter(x => x === c).length), reads ? [0, 0, 0] : [1, 1, 0], label);
      assert.equal(calls.includes('checkout'), !reads && when !== 'while it opens the booking window', label); // it goes back at once
      assert.deepEqual([r.phase, store.readState().booked.via, store.readState().hold], ['booked', 'manual', null], label);
    }
  }
});

test('a tap while the question is on its way: nobody is asked again, and the table goes back', async () => {
  // A question that no chat app takes is sent again after ten seconds, up to three times.
  for (const [arrives, comes, waits] of [[true, 'with it', 0], [false, 'with it', 0], [false, 'while it waits to send it again', 1]]) {
    let env;
    let naps = 0;
    const tap = () => { env.machine.bookedByHand({ date: '2026-10-20', time: '19:00', partySize: 2 }); };
    env = setup({ rules: testModeOff, adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: arrives ? shortly : holdOk('h1', 290_000) },
      sleep: async () => { naps++; if (comes !== 'with it') tap(); },
      notify: kind => { if (kind !== 'approval') return {}; if (comes === 'with it') tap(); return arrives ? {} : null; } });
    const r = await env.machine.tick();
    assert.deepEqual([kinds(env.sent), r.phase, env.machine.status().awaiting, env.machine.status().lastError], [['slotFound', 'approval', 'manualBooked'], 'booked', null, null], comes);
    assert.deepEqual([env.adapter.calls.filter(c => c[0] === 'release').length, naps], [1, waits], comes);
  }
});

// "Book it yourself" would follow right after the booking. What the site said still counts: after a refusal the bot only sends links for a while.
test('a tap while the bot tries for a table it does not get: nobody is told to book it', async () => {
  const fails = { gone: 'lost', refused: 'refused', captcha: 'captcha', no_card: 'noCard', ui_changed: 'uiChanged', error: 'holdError', throws: 'holdError' };
  for (const [reason, kind] of Object.entries(fails)) {
    for (const taps of [true, false]) {
      const { machine, sent, store } = tapping(setupCarbone, { adapterPlan: tap => ({ listSlots: found([cslot('2026-10-21', '19:30')]), hold: async () => {
        if (taps) await tap();
        if (reason === 'throws') throw new Error('Target closed');
        return { ok: false, reason };
      } }) });
      await machine.tick();
      assert.deepEqual(kinds(sent), ['slotFound', taps ? 'manualBooked' : kind], reason);
      assert.equal(Boolean(store.readState().holdCooldownUntil), ['refused', 'captcha'].includes(reason), reason);
    }
  }
});

// Another restaurant's look-up waits while the bot's Chrome is at a table (lookupBusy in src/main.mjs).
test('a tap while the bot is at a table: its status says so until the table is back', async () => {
  const seen = [];
  let env;
  const see = () => { seen.push(env.machine.status().phase); };
  env = tapping(setupCarbone, { adapterPlan: tap => ({ listSlots: found([cslot('2026-10-21', '19:30')]), hold: async () => { await tap(); see(); return shortly; }, release: see }) });
  await env.machine.tick();
  see();
  assert.deepEqual(seen, ['holding', 'holding', 'booked']);
});

test('a tap while a table goes back whose question has run out, or was answered with a no: the bot does not say that it is released', async () => {
  for (const answer of [null, 'cancel']) {
    const { machine, sent } = tapping(setupCarbone, { adapterPlan: tap => ({ listSlots: found([cslot('2026-10-21', '19:30')]), hold: answer ? holdOk('h1', 290_000) : shortly, release: tap }) });
    const p = machine.tick();
    await until(() => kinds(sent).includes('approval'));
    if (answer) machine.decide('h1', answer);
    await p;
    assert.deepEqual(kinds(sent), ['slotFound', 'approval', 'manualBooked'], answer ?? 'run out');
  }
});

test('a tap while a table goes back that the site then keeps: the person does not hear that it is still held', async () => {
  for (const plan of [{}, { checkout: () => { throw new Error('checkout HTTP 500'); } }]) {
    const { machine, sent, store } = tapping(setup, { rules: testModeOff, adapterPlan: tap => ({ listSlots: found([slot('2026-10-20', '19:00')]), hold: shortly, ...plan,
      release: async () => { await tap(); refuses(); } }) });
    await machine.tick();
    assert.deepEqual(kinds(sent), ['slotFound', ...(plan.checkout ? [] : ['approval']), 'manualBooked']);
    assert.ok(store.readEvents().some(e => e.kind === 'release_failed')); // it is in the log
  }
});

test("a tap while the bot hands a table over: no second link follows", async () => {
  const { machine, sent } = tapping(setupCarbone, { adapterPlan: tap => ({ listSlots: found([cslot('2026-10-21', '19:30')]), hold: holdOk('h1', 290_000), release: tap }) });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'manual');
  await p;
  assert.deepEqual(kinds(sent), ['slotFound', 'approval', 'manualBooked']);
});

// The bot has pressed the final button for a table that the person said ✅ to. What becomes of that they hear in any case.
test('a tap while the site answers the final button: the person hears how that ended, and the bot is not said to watch', async () => {
  const pressed = async answer => {
    const env = tapping(setupCarbone, { adapterPlan: tap => ({ listSlots: found([cslot('2026-10-21', '19:30')]), hold: holdOk('h1', 290_000), confirm: async () => { await tap(); return answer; } }) });
    const p = env.machine.tick();
    await until(() => kinds(env.sent).includes('approval'));
    env.machine.decide('h1', 'confirm');
    await p;
    return env;
  };
  const failed = await pressed({ ok: false, reason: 'HTTP 409' });
  assert.deepEqual(failed.sent.slice(2).map(x => x.kind), ['manualBooked', 'confirmFailed']);
  const { text, link = null, buttons = null } = failed.sent.at(-1);
  assert.deepEqual([text, link, buttons], ['⚠ Confirming failed: Wed 10/21 7:30 PM · for 4 (HTTP 409).', null, null]);
  assert.equal(failed.store.readState().booked.via, 'manual');
  const made = await pressed({ ok: true, reservationId: 'r9' });
  assert.deepEqual(made.sent.slice(2).map(x => x.kind), ['manualBooked', 'booked']);
  assert.deepEqual([made.store.readState().booked.via, made.store.readState().booked.slot.time], ['approve', '19:30']); // the bot's own, which is never lost sight of
});

// ----- where [I booked it] is -----
const under = alert => (alert.buttons ?? []).flat().map(b => b.action);
const ruleUpTo = maxChargeUsd => ({ id: 'a1', type: 'auto', dateFrom: '2026-10-21', dateTo: '2026-10-21', timeFrom: null, timeTo: null, maxChargeUsd, note: '' });

test('every link alert has [I booked it] under it, for the table or the day that it tells of', async () => {
  const day = '2026-10-12';
  const unread = more => ({ ...found([]), unread: [{ date: day, count: 2, dashpass: 0, times: [], raw: '{}', ...more }] });
  const open = { ...found([]), openDays: [day], unanswered: [day] };
  for (const [what, answer, known, rules = r => r] of [ // known: the time and the party size that the button says, * for what the alert does not know
    ['a table', found([slot(day, '19:00')]), '19:00:2'],
    ["a table whose link is the bot's own", found([{ ...slot(day, '19:00'), viaButton: true }]), '19:00:2'],
    ['one DashPass table', unread({ count: 1, dashpass: 1, times: ['20:45'] }), '20:45:2'],
    ['DashPass tables at several times', unread({ dashpass: 2, times: ['20:45', '21:00'] }), '*:2'],
    ['tables that could not be read', unread(), '*:2'],
    ['a day without its times', open, '*:2'],
    ['a day without its times, for two party sizes', open, '*:*', forSizes(2, 4)],
  ]) {
    const { machine, sent } = setup({ linkOnly: true, rules, adapterPlan: { listSlots: answer } });
    await machine.tick();
    assert.deepEqual(sent.map(x => [x.kind, x.buttons]), [['slotAlert', [[{ label: 'I booked it', action: `mine:eightysix:${day}:${known}` }]]]], what);
  }
});

// Under "the bot is booking it right now. Do not book it yourself" a tap by mistake would cost the table. So the link has no button there,
// and whatever goes wrong after it brings the link again, with one: until the bot knows of the booking, its rule may book a second table.
test('the link ahead of a hold has [I booked it] unless a rule books the table, and so has every alert that leaves a table to the person', async () => {
  const table = 'mine:carbone:2026-10-21:19:00:4';
  for (const [what, plan, kind] of [
    ['a refusal', { hold: { ok: false, reason: 'refused' } }, 'refused'],
    ['a robot check', { hold: { ok: false, reason: 'captcha' } }, 'captcha'],
    ['no card', { hold: { ok: false, reason: 'no_card' } }, 'noCard'],
    ['a page that has changed', { hold: { ok: false, reason: 'ui_changed' } }, 'uiChanged'],
    ['a price that cannot be read', { checkout: () => { throw new Error('checkout HTTP 500'); } }, 'uiChanged'],
    ['an error', { hold: { ok: false, reason: 'error' } }, 'holdError'],
    ['a Chrome that is gone', { hold: () => { throw new Error('Target closed'); } }, 'holdError'],
    ['a confirmation that failed', { confirm: { ok: false, reason: 'HTTP 409' } }, 'confirmFailed'],
  ]) {
    for (const rules of [[], [ruleUpTo(null)]]) {
      const { machine, sent } = setupCarbone({ over: { rules }, adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000), ...plan } });
      const p = machine.tick();
      if (kind === 'confirmFailed' && !rules.length) {
        await until(() => kinds(sent).includes('approval'));
        machine.decide('h1', 'confirm');
      }
      await p;
      const [first, last] = [sent[0], sent.at(-1)];
      assert.deepEqual([first.kind, under(first)], ['slotFound', rules.length ? [] : [table]], what);
      assert.deepEqual([last.kind, under(last)], [kind, [table]], what);
      assert.ok(last.link && last.text.includes(last.link), what);
    }
  }
  const testing = setupCarbone({ over: { testMode: true, rules: [ruleUpTo(null)] }, adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000) } });
  await testing.machine.tick();
  assert.deepEqual([testing.sent[0].kind, under(testing.sent[0])], ['slotFound', [table]]); // it says to use the link
});

// The site can put a try off: too many questions, a login that is out, a puzzle. The bot then tries again by itself. Whoever books through
// the link meanwhile has to be able to say so, or the rule books a second table.
test('a try of a rule that the site puts off leaves the person a link with [I booked it]', async () => {
  const puts = (reason, more = {}) => ({ listSlots: found([cslot('2026-10-21', '19:00')]), hold: { ok: false, reason }, ...more });
  const over = { rules: [ruleUpTo(null)] };
  for (const [reason, site] of [['rate_limited', ['blocked']], ['logged_out', []], ['challenge', ['challenge']]]) {
    const asks = setupCarbone({ adapterPlan: puts(reason) });
    await asks.machine.tick();
    assert.deepEqual(kinds(asks.sent), ['slotFound', ...site], reason); // its first link has the button
    const books = setupCarbone({ over, adapterPlan: puts(reason) });
    await books.machine.tick();
    assert.deepEqual(kinds(books.sent), ['slotFound', ...site, 'notYet'], reason);
    const last = books.sent.at(-1);
    assert.equal(last.text, `⚠ The bot could not book it just now: Wed 10/21 7:00 PM · for 4\nBook it yourself: ${last.link}\nThe bot tries again as soon as it can. Once you've booked it yourself, tell the bot, or it may book a second table.`);
    assert.deepEqual(under(last), ['mine:carbone:2026-10-21:19:00:4']);
    assert.equal(last.noButtons, 'To tell it, turn this restaurant off on the dashboard.');
    const taps = tapping(setupCarbone, { over, adapterPlan: tap => puts(reason, { hold: async () => { await tap(); return { ok: false, reason }; } }) });
    await taps.machine.tick();
    assert.deepEqual(kinds(taps.sent), ['slotFound', 'manualBooked', ...site], reason); // what the site said still counts
  }
  // A first link that did not arrive has no button either. The second one counts as given, also where the next check ends early.
  let t = NOON.getTime();
  const open = found([cslot('2026-10-21', '19:00')]);
  const lost = setupCarbone({ clock: () => new Date(t), notify: kind => (kind === 'slotFound' ? null : {}),
    adapterPlan: puts('rate_limited', { listSlots: [open, { ...open, status: 'rate_limited', httpStatus: 429 }] }) });
  await lost.machine.tick();
  t += 2 * 60_000;
  await lost.machine.tick();
  assert.deepEqual([kinds(lost.sent), lost.adapter.calls.filter(c => c[0] === 'listSlots').length], [['slotFound', 'blocked', 'notYet'], 2]);
});

// The bot tries for a table every few minutes while the site puts it off.
test('that link comes once for each first link, and again if it did not arrive', async () => {
  let t = NOON.getTime();
  let online = false;
  const { machine, sent, adapter } = setupCarbone({ over: { rules: [ruleUpTo(null)] }, clock: () => new Date(t), notify: kind => (kind === 'notYet' && !online ? null : {}),
    adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: { ok: false, reason: 'rate_limited' } } });
  const told = [];
  for (const minutes of [0, 2, 2, 2, 5]) {
    t += minutes * 60_000;
    sent.length = 0;
    await machine.tick();
    told.push(kinds(sent).filter(k => k !== 'blocked').join(' '));
    online = true;
  }
  assert.deepEqual(told, ['slotFound notYet', 'notYet', '', '', 'slotFound notYet']);
  assert.equal(adapter.calls.filter(c => c[0] === 'hold').length, 5);
});

// An app tries a few times before it gives a message up, and the next message can get through meanwhile.
test('a first link that fails after that link has arrived does not bring it again', async () => {
  let t = NOON.getTime();
  let giveUp;
  const first = new Promise(resolve => { giveUp = () => resolve(null); });
  const { machine, sent } = setupCarbone({ over: { rules: [ruleUpTo(null)] }, clock: () => new Date(t), notify: kind => (kind === 'slotFound' ? first : {}),
    adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: { ok: false, reason: 'rate_limited' } } });
  await machine.tick();
  giveUp();
  t += 2 * 60_000;
  await machine.tick();
  assert.deepEqual(kinds(sent), ['slotFound', 'blocked', 'notYet', 'blocked']);
});

// On a platform without a hand-off, [❌ Cancel] gives the table back, and the links go on.
test('the question sends a person who has booked already to the button under the link, if there is one', async () => {
  const [there, here] = ['tap [I booked it] under that link instead.', "tap [📱 I'll book it] and then [I booked it]."];
  const checkout = { chargeNowUsd: 300, requireCard: false, seating: '', policyText: '', dashpassExclusive: false };
  const last = async options => {
    const { machine, sent, store } = setupCarbone({ ...options, adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000), checkout, ...options.adapterPlan } });
    await options.before?.(machine, store);
    const p = machine.tick();
    await until(() => kinds(sent).includes('approval'));
    machine.decide('h1', 'cancel');
    await p;
    return sent.find(x => x.kind === 'approval').text.split('\n').at(-1).replace('If you already booked it through the link, ', '');
  };
  assert.equal(await last({}), there);
  assert.equal(await last({ hasButtons: false }), here); // Slack or ntfy: these buttons are on the dashboard
  assert.equal(await last({ notify: kind => (kind === 'slotFound' ? null : {}) }), here); // the link did not arrive
  assert.equal(await last({ over: { rules: [ruleUpTo(50)] } }), here); // the price is over the limit of the rule
  assert.equal(await last({ over: { testMode: true, rules: [ruleUpTo(50)] } }), there);
  // Found while a rule applied, lost, and seen again within minutes: no new link goes out, and the one in the chat has no button.
  let tries = 0;
  assert.equal(await last({ over: { rules: [ruleUpTo(null)] }, adapterPlan: { hold: () => (tries++ ? holdOk('h1', 290_000) : { ok: false, reason: 'gone' }) },
    before: async (machine, store) => { await machine.tick(); store.writeRules({ ...store.readRules(), rules: [] }, 'dashboard'); } }), here);
});

test('over Telegram, a tap under a link stops the links, and [Watch again] brings them back', async () => {
  const calls = [];
  const options = { token: 'T', chatId: 42, fetchImpl: async (url, init) => { // what would go to Telegram
    calls.push({ method: url.split('/').pop(), ...JSON.parse(init.body) });
    return { status: 200, json: async () => ({ ok: true, result: {} }) };
  } };
  const { machine, root, store, adapter } = setup({ linkOnly: true, notifier: createNotifier({ channels: [createTelegramChannel(options)] }),
    adapterPlan: { listSlots: [['19:00'], ['19:00', '20:00']].map(times => found(times.map(time => slot('2026-10-12', time)))) } });
  const commands = createCommands({ store: root, fleet: createFleet([{ id: 'eightysix', store, machine }]), now: () => NOON });
  const tap = async label => { // on the button under the latest message that has one
    const [[button]] = calls.filter(c => c.reply_markup?.inline_keyboard).at(-1).reply_markup.inline_keyboard;
    assert.equal(button.text, label);
    const update = toUpdate({ callback_query: { id: 'c1', data: button.callback_data, from: { id: 42 }, message: { message_id: 1, chat: { id: 42 } } } }, '42');
    await relayUpdate(createTelegram(options), commands, { ...update, channel: 'telegram' });
  };
  const links = () => calls.map(c => c.text?.match(/Table open: (.*)/)?.[1]).filter(Boolean);
  await machine.tick();
  assert.deepEqual(links(), ['Mon 10/12 7:00 PM · for 2']);
  await tap('I booked it');
  assert.deepEqual(calls.slice(1).map(c => [c.method, c.text.split('\n')[0]]), [['sendMessage', '🔒 Recorded: you booked Mon 10/12 7:00 PM yourself.'], ['answerCallbackQuery', 'Recorded as booked.']]);
  assert.equal((await machine.tick()).phase, 'booked');
  assert.deepEqual([links().length, adapter.calls.length], [1, 1]);
  await tap('Watch again');
  assert.equal((await machine.tick()).phase, 'watching');
  assert.deepEqual(links(), ['Mon 10/12 7:00 PM · for 2', 'Mon 10/12 8:00 PM · for 2']);
});

// Both tables may be booked then, and only the one that the bot pressed for has to be looked up.
test('a bot that is closed at the final button right after a tap takes its own table for the booked one', async () => {
  let left = null;
  const first = tapping(setup, { rules: autoOn, adapterPlan: tap => ({ listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1'),
    confirm: async () => { await tap(); left = first.store.readState(); return { ok: true }; } }) });
  await first.machine.tick();
  assert.deepEqual([left.booked.via, Boolean(left.hold.pressed)], ['manual', true]);
  const next = setup({ rules: autoOn, state: left });
  next.machine.init();
  const { hold, booked } = next.store.readState();
  assert.deepEqual([hold, booked.slot, booked.via, booked.uncertain], [null, { date: '2026-10-20', time: '19:00', partySize: 2 }, 'auto', true]);
  await next.machine.tick();
  assert.deepEqual(kinds(next.sent), ['uncertain']);
  assert.equal(await next.machine.watchAgain(left.booked.at), 'other');
});

// ----- [I booked it] under the link of a table -----
// The person booked through a link that the bot sent, and tapped the button under it, which says the table or, where the alert did not
// know them, leaves out its time or its party size.
const mine = (date, time = null, partySize = null) => ({ date, time, partySize });

test('a table booked through its link is recorded and told once, and the restaurant rests', async () => {
  const { machine, sent, store, adapter } = setup({ linkOnly: true, adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]) } });
  assert.equal(await machine.bookedByHand(mine('2026-10-20', '19:00', 2)), 'accepted');
  assert.deepEqual(store.readState().booked, { at: NOON.toISOString(), slot: { date: '2026-10-20', time: '19:00', partySize: 2 }, reservationId: null, via: 'manual' });
  assert.deepEqual(store.readEvents().filter(e => e.kind === 'booked').map(e => [e.slot, e.via]), [[{ date: '2026-10-20', time: '19:00', partySize: 2 }, 'manual']]);
  assert.deepEqual(sent.map(x => [x.kind, x.text]), [['manualBooked',
    "🔒 Recorded: you booked Tue 10/20 7:00 PM yourself.\nYou won't get any more links for this restaurant until that day is over."]]);
  // The way back: a button, and where there are none, the dashboard.
  assert.deepEqual(sent[0].buttons, [[{ label: 'Watch again', action: `again:eightysix:${NOON.toISOString()}` }]]);
  assert.equal(sent[0].noButtons, "To resume sooner, press 'Forget this booking' on the dashboard.");
  assert.equal((await machine.tick()).phase, 'booked');
  assert.deepEqual([adapter.calls, sent.length], [[], 1]);
});

test('a second tap on the same table says nothing more, and one for another table takes its place', async () => {
  let t = NOON.getTime();
  const { machine, sent, store } = setup({ clock: () => new Date(t) });
  const tap = async slot => { t += 1000; return machine.bookedByHand(slot); };
  assert.equal(await tap(mine('2026-10-20', '19:00', 2)), 'accepted');
  const first = store.readState().booked;
  assert.equal(await tap(mine('2026-10-20', '19:00', 2)), 'accepted');
  assert.deepEqual([store.readState().booked, sent.length], [first, 1]);
  assert.equal(await tap(mine('2026-10-22')), 'accepted');
  assert.deepEqual(store.readState().booked.slot, { date: '2026-10-22', time: null, partySize: null });
  assert.match(sent[1].text, /^🔒 Recorded: you booked Thu 10\/22 yourself\./);
  assert.notDeepEqual(sent[1].buttons, sent[0].buttons); // each takes back its own booking
});

// Without the answer there is no [Watch again], and what shows over the chat for a moment is soon gone.
test('an answer that did not arrive comes at the next tap on that table', async () => {
  let t = NOON.getTime();
  let online = false;
  const { machine, sent, store } = setup({ clock: () => new Date(t), notify: () => (online ? {} : null) });
  for (const on of [false, false, true, true]) {
    online = on;
    t += 1000;
    assert.equal(await machine.bookedByHand(mine('2026-10-20', '19:00', 2)), 'accepted');
  }
  assert.deepEqual(sent.map(x => [x.kind, under(x)]), Array(3).fill(['manualBooked', [`again:eightysix:${store.readState().booked.at}`]]));
  assert.equal(store.readEvents().filter(e => e.kind === 'booked').length, 1);
});

// The link of last week is still in the chat, with its button.
test('a table of a day that is over is not recorded, one of today is', async () => {
  const { machine, sent, store } = setup({ clock: () => new Date('2026-10-13T03:30:00Z') }); // 23:30 on 10/12 in New York
  assert.equal(await machine.bookedByHand(mine('2026-10-11', '19:00', 2)), 'over');
  assert.deepEqual([store.readState().booked, sent, store.readEvents().filter(e => e.kind === 'booked')], [null, [], []]);
  assert.equal(await machine.bookedByHand(mine('2026-10-12', '19:00', 2)), 'accepted');
  assert.equal(store.readState().booked.slot.date, '2026-10-12');
});

// The bot's own booking may cost money when nobody comes, and one it is not sure of has to be looked up. Neither may slip out of
// sight behind another.
test('a booking that the bot made, or may have made, is never replaced by a tap', async () => {
  const own = { at: '2026-10-11T16:00:00.000Z', slot: { date: '2026-10-20', time: '19:00', partySize: 2 }, reservationId: 'r1', via: 'auto' };
  for (const booked of [own, { ...own, via: 'approve' }, { ...own, reservationId: null, uncertain: true }]) {
    const { machine, sent, store } = setup({ state: { booked } });
    for (const slot of [mine('2026-10-22', '20:00', 2), booked.slot]) assert.equal(await machine.bookedByHand(slot), 'locked');
    assert.deepEqual([store.readState().booked, sent], [booked, []]);
  }
});

test('the status shows a booking by hand at once, with no next check, and [Watch again] at once too', async () => {
  const { machine, store } = setup({ linkOnly: true });
  await machine.tick();
  assert.ok(machine.status().nextTickAt);
  await machine.bookedByHand(mine('2026-10-20', '19:00', 2));
  const { phase, nextTickAt, booked } = machine.status();
  assert.deepEqual([phase, nextTickAt, booked.slot.date], ['booked', null, '2026-10-20']);
  await machine.tick();
  await machine.watchAgain(store.readState().booked.at);
  assert.deepEqual([machine.status().phase, machine.status().booked], ['starting', null]); // until its next check
});

test('[Watch again] ends the booking made by hand and says so, also after a restart', async () => {
  for (const restart of [false, true]) {
    const { machine, sent, store, adapter } = setup({ linkOnly: true });
    await machine.bookedByHand(mine('2026-10-20', '19:00', 2));
    const at = store.readState().booked.at;
    const said = [];
    const now = restart ? createMachine({ adapter, store, notifier: { send: async (kind, text, more = {}) => { said.push({ kind, text, ...more }); return {}; } }, now: () => NOON, rand: () => 0.5 }) : machine;
    assert.equal(await now.watchAgain(at), 'accepted');
    assert.equal(store.readState().booked, null);
    const { kind, text, buttons = null } = (restart ? said : sent).at(-1);
    assert.deepEqual([kind, text, buttons], ['watchAgain', '🔓 Tue 10/20 7:00 PM no longer counts as booked, so watching resumes.', null]);
    assert.equal(store.readEvents().filter(e => e.kind === 'booked_reset').length, 1); // the evening's summary counts from here
    assert.equal((await now.tick()).phase, 'watching');
    assert.equal(await now.watchAgain(at), 'none'); // a second tap
  }
});

test('[Watch again] at a restaurant that is switched off says that it has to be turned on', async () => {
  const { machine, sent, store } = setup({ rules: r => ({ ...r, enabled: false }) });
  await machine.bookedByHand(mine('2026-10-20', '19:00', 2));
  await machine.watchAgain(store.readState().booked.at);
  assert.equal(sent.at(-1).text, '🔓 Tue 10/20 7:00 PM no longer counts as booked, so the bot watches this restaurant again once you turn it on from the dashboard.');
});

// Somebody may have broken rules.json by hand. What is booked stands in another file, and a tap that is met with silence looks as if it
// had not arrived.
test('[Watch again] ends the booking also while the list of restaurants cannot be read', async () => {
  const { machine, sent, store } = setup({ linkOnly: true });
  await machine.bookedByHand(mine('2026-10-20', '19:00', 2));
  fs.writeFileSync(path.join(store.dir, 'rules.json'), '{');
  assert.equal(await machine.watchAgain(store.readState().booked.at), 'accepted');
  assert.equal(store.readState().booked, null);
  assert.equal(sent.at(-1).text, '🔓 Tue 10/20 7:00 PM no longer counts as booked, so watching resumes.');
});

// What the bot knows in memory and what is on the disk must not part: the check that is under way would send links for a restaurant that
// still counts as booked.
test('a booking that the disk does not let go of stays, for the check that is under way too', async () => {
  let full = false;
  const env = setup({ linkOnly: true, store: s => ({ ...s, writeState: (...a) => { if (full) throw new Error('ENOSPC'); return s.writeState(...a); } }),
    adapterPlan: { listSlots: async () => {
      await env.machine.bookedByHand(mine('2026-10-20', '19:00', 2));
      full = true;
      await assert.rejects(env.machine.watchAgain(env.machine.status().booked.at), /ENOSPC/);
      assert.throws(() => env.machine.clearBooked(), /ENOSPC/);
      full = false;
      return found([slot('2026-10-12', '19:00')]);
    } } });
  assert.equal((await env.machine.tick()).phase, 'booked');
  assert.deepEqual(kinds(env.sent), ['manualBooked']);
  assert.equal(env.store.readState().booked.slot.date, '2026-10-20');
});

// Each answer keeps its button in the chat. The one of a booking taken back long ago must not take back a later one, least of all the bot's.
test('an old [Watch again] changes nothing about a later booking', async () => {
  let t = NOON.getTime();
  const { machine, sent, store } = setup({ clock: () => new Date(t) });
  await machine.bookedByHand(mine('2026-10-20', '19:00', 2));
  const old = store.readState().booked.at;
  t += 60_000;
  await machine.bookedByHand(mine('2026-10-22', '19:00', 2));
  assert.equal(await machine.watchAgain(old), 'other');
  assert.equal(store.readState().booked.slot.date, '2026-10-22');
  const own = { at: old, slot: { date: '2026-10-20', time: '19:00', partySize: 2 }, reservationId: 'r1', via: 'approve' };
  const bot = setup({ state: { booked: own } });
  assert.equal(await bot.machine.watchAgain(old), 'other');
  assert.deepEqual(bot.store.readState().booked, own);
  assert.deepEqual([kinds(sent), bot.sent], [['manualBooked', 'manualBooked'], []]);
});

// Before, a hand-off once answered with [I booked it] said "Recorded as booked." to a second tap even after the booking had been taken back.
test('after [Watch again] the hand-off asks again, and its [I booked it] records again', async () => {
  const { machine, sent, store } = setupCarbone({ adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000) } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'manual');
  await p;
  await machine.handoffDone('h1', true);
  const { at } = store.readState().booked;
  assert.deepEqual(sent.at(-1).buttons, [[{ label: 'Watch again', action: `again:carbone:${at}` }]]);
  assert.deepEqual(machine.status().handoffs, []);
  await machine.watchAgain(at);
  assert.deepEqual(machine.status().handoffs.map(h => h.holdId), ['h1']);
  assert.equal(await machine.handoffDone('h1', true), 'accepted');
  assert.equal(store.readState().booked.slot.date, '2026-10-21');
});

test('a hand-off of a day that is over is not recorded, and no longer asks', async () => {
  let t = Date.parse('2026-10-22T01:00:00Z'); // 21:00 on 10/21
  const { machine, sent, store } = setupCarbone({ clock: () => new Date(t), over: { wants: [] }, adapterPlan: {
    listSlots: found([cslot('2026-10-21', '22:00')]), hold: () => ({ ok: true, hold: { id: 'h1', expiresAt: new Date(t + 290_000), slot: null } }) } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'manual');
  await p;
  assert.equal(machine.status().handoffs.length, 1);
  t += 12 * 3_600_000;
  assert.deepEqual(machine.status().handoffs, []);
  assert.equal(await machine.handoffDone('h1', true), 'over');
  assert.equal(store.readState().booked, null);
});

test("[I didn't] while another table is booked leaves that booking, and is not asked again after it", async () => {
  const { machine, sent, store } = setupCarbone({ adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000) } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'manual');
  await p;
  await machine.bookedByHand(mine('2026-10-28', '19:00', 4));
  assert.equal(await machine.handoffDone('h1', false), 'locked');
  assert.equal(store.readState().booked.slot.date, '2026-10-28');
  await machine.watchAgain(store.readState().booked.at);
  assert.deepEqual(machine.status().handoffs, []);
});

// One restaurant watching tables for 2 and for 4. Two sizes double the fast calls, so the fast
// interval is 25-30 s.
const twoSizes = r => ({ ...forSizes(2, 4)(r), testMode: false });
const forFour = s => ({ ...s, partySize: 4 });

test('a restaurant watching for 2 and for 4 people checks both and holds what it finds for either', async () => {
  const { machine, adapter, store } = setup({ rules: twoSizes,
    adapterPlan: { listSlots: ({ partySize }) => found(partySize === 4 ? [forFour(slot('2026-10-20', '19:00'))] : []), hold: { ok: false, reason: 'gone' } } });
  await machine.tick();
  assert.deepEqual(adapter.calls.filter(c => c[0] === 'listSlots').map(c => c[1].partySize), [2, 4]);
  assert.equal(adapter.calls.find(c => c[0] === 'hold')[1].partySize, 4);
  const o = store.readObservations().at(-1);
  assert.deepEqual([o.partySizes, o.slots.map(s => s.partySize)], [[2, 4], [4]]);
});

test('a 429 on either party size backs the restaurant off', async () => {
  const { machine, store } = setup({ rules: twoSizes,
    adapterPlan: { listSlots: ({ partySize }) => (partySize === 4 ? { status: 'rate_limited', httpStatus: 429, slots: [], ms: 1, retryAfterSec: 120 } : found([])) } });
  await machine.tick();
  assert.equal(Date.parse(store.readState().backoff.until) - NOON.getTime(), 125_000);
});

test('a table for 4 at a time already asked about for 2 is still offered', async () => {
  let t = NOON.getTime();
  const { machine, sent, adapter } = setup({ clock: () => new Date(t), rules: twoSizes,
    adapterPlan: { listSlots: [found([slot('2026-10-20', '19:00')]), found([]), found([]), found([forFour(slot('2026-10-20', '19:00'))])],
      hold: [holdOk('h1'), holdOk('h2')] } });
  const first = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'cancel');
  await first;
  t += 60_000;
  const second = machine.tick();
  await until(() => kinds(sent).filter(k => k === 'approval').length === 2);
  machine.decide('h2', 'cancel');
  await second;
  assert.deepEqual(adapter.calls.filter(c => c[0] === 'hold').map(c => c[1].partySize), [2, 4]);
});

// With the pacer a check can take tens of seconds, so a rest counted from its start would end before the time that
// DoorDash asked for (2026-10-22).
test('a 429 that arrives late in a slow check is waited out from when it arrived', async () => {
  let t = NOON.getTime();
  const { machine, store } = setup({ clock: () => new Date(t),
    adapterPlan: { listSlots: () => { t += 40_000; return { status: 'rate_limited', httpStatus: 429, slots: [], ms: 1, retryAfterSec: 1200 }; } } });
  await machine.tick();
  assert.equal(Date.parse(store.readState().backoff.until), NOON.getTime() + 40_000 + 1_205_000);
});

// A link goes out once per appearance of a table, not again and again while it stays open (2026-12-07: one
// had been linked 33 times in under two hours). A table is gone once two checks in a row that covered its
// date and party size no longer see it; its return is news.
const ONE_PM = Date.parse('2026-10-12T17:00:00Z'); // 13:00 ET: Carbone and The Eighty Six watch slowly
function ticking(start = ONE_PM) {
  let at = start;
  return { clock: () => new Date(at), step: (ms = 11 * 60_000) => { at += ms; } };
}
const linkOnly = { linkOnly: true };
const linksFor = (sent, time) => sent.filter(x => x.kind === 'slotAlert' && x.text.includes(` ${clock12(time)} · `)).length;

test('a table that stays open is linked once, however long it stays', async () => {
  const c = ticking();
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock, adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]) } });
  for (let i = 0; i < 20; i++) { await machine.tick(); c.step(); } // 13:00 to 16:40
  assert.equal(linksFor(sent, '19:00'), 1);
});

test('a table gone from two checks in a row and then back is linked again', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock,
    adapterPlan: { listSlots: [found([s]), found([]), found([]), found([s])] } });
  for (let i = 0; i < 4; i++) { await machine.tick(); c.step(); }
  assert.equal(linksFor(sent, '19:00'), 2);
});

test('a table missing from one check only is not linked again', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock, adapterPlan: { listSlots: [found([s]), found([]), found([s])] } });
  for (let i = 0; i < 3; i++) { await machine.tick(); c.step(); }
  assert.equal(linksFor(sent, '19:00'), 1);
});

test('a failed check does not count as the table missing', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const failed = { status: 'error', httpStatus: 500, slots: [], ms: 3 };
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock, adapterPlan: { listSlots: [found([s]), failed, failed, found([s])] } });
  for (let i = 0; i < 4; i++) { await machine.tick(); c.step(); }
  assert.equal(linksFor(sent, '19:00'), 1);
});

test('a check that could not read the day\'s times does not count as the table missing', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const unknown = { status: 'ok', httpStatus: 200, slots: [], openDays: ['2026-10-21'], ms: 3 };
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock, adapterPlan: { listSlots: [found([s]), unknown, unknown, found([s])] } });
  for (let i = 0; i < 4; i++) { await machine.tick(); c.step(); }
  assert.equal(linksFor(sent, '19:00'), 1);
});

// A day that waits for its turn (Resy's times are read three days at a time) says nothing about its tables either.
test('a check that had no turn for the table\'s day does not count as the table missing', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const waits = { ...found([]), waiting: ['2026-10-21'] };
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock, adapterPlan: { listSlots: [found([s]), waits, waits, found([s])] } });
  for (let i = 0; i < 4; i++) { await machine.tick(); c.step(); }
  assert.equal(linksFor(sent, '19:00'), 1);
});

test('a check that did not cover the table\'s date does not count as it missing', async () => {
  const c = ticking();
  const s = slot('2026-10-12', '19:00');
  const { machine, sent } = setup({ clock: c.clock, state: { holdCooldownUntil: '2026-10-14T00:00:00.000Z' },
    adapterPlan: { listSlots: ({ dates }) => found(dates.includes(s.date) ? [s] : []) } });
  // Two dates a check: the sweep is back on 10/12 at the ninth, 16 minutes on (live, a date comes round
  // about every 12 minutes).
  for (let i = 0; i < 9; i++) { await machine.tick(); c.step(2 * 60_000); }
  assert.equal(linksFor(sent, '19:00'), 1);
});

test('a day whose times are unknown is linked once while it stays open', async () => {
  const c = ticking();
  const { machine, sent } = setupCarbone({ clock: c.clock,
    adapterPlan: { listSlots: { status: 'ok', httpStatus: 200, slots: [], openDays: ['2026-10-21'], ms: 3 } } });
  for (let i = 0; i < 8; i++) { await machine.tick(); c.step(); } // 13:00 to 14:17: linked at 13:22, then not again
  assert.deepEqual(kinds(sent), ['slotAlert']);
});

// The next check often reads times that one could not, so a day is linked once they stayed unknown for three checks
// in a row; both party sizes go in one message; and one date is linked at most once an hour (2026-12-12).
const unknownDay = { status: 'ok', httpStatus: 200, slots: [], openDays: ['2026-10-21'], ms: 3 };

test('a day whose times are unknown is linked on the third check in a row, not before', async () => {
  const c = ticking();
  const { machine, sent } = setupCarbone({ clock: c.clock, adapterPlan: { listSlots: unknownDay } });
  await machine.tick(); c.step(60_000);
  await machine.tick(); c.step(60_000);
  assert.deepEqual(kinds(sent), []);
  await machine.tick();
  assert.deepEqual(kinds(sent), ['slotAlert']);
  assert.equal(sent[0].text, msg.dayOpen('2026-10-21', [4], sent[0].link));
});

// Resy gives no times to some networks, and then the next check, ten minutes later at first, does no better than this one.
test('a day whose times the site gives no answer about is linked at the first check', async () => {
  const c = ticking();
  const { machine, sent, store } = setupCarbone({ clock: c.clock, adapterPlan: { listSlots: { ...unknownDay, unanswered: ['2026-10-21'] } } });
  await machine.tick();
  assert.deepEqual(kinds(sent), ['slotAlert']);
  for (let i = 0; i < 3; i++) { c.step(60_000); await machine.tick(); } // and once while it lasts
  assert.deepEqual(sent.map(x => [x.kind, x.text]), [['slotAlert', msg.dayOpen('2026-10-21', [4], sent[0].link, { unanswered: true })]]);
  assert.deepEqual(store.readEvents().filter(e => e.kind === 'day_open').map(e => [e.date, e.partySizes]), [['2026-10-21', [4]]]);
});

test('a check links at most three days without their times, the tables it told included, and the rest follow', async () => {
  const c = ticking();
  const days = ['2026-10-24', '2026-10-21', '2026-10-23', '2026-10-22', '2026-10-25'];
  const answer = slots => ({ ...unknownDay, slots, openDays: days, unanswered: days });
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock,
    adapterPlan: { listSlots: [answer([cslot('2026-10-28', '19:00')]), answer([])] } });
  const at = [];
  for (let i = 0; i < 4; i++) {
    const before = sent.length;
    await machine.tick();
    at.push(sent.slice(before).map(x => x.text.match(/10\/\d\d/)[0]));
    c.step(60_000);
  }
  assert.deepEqual(at, [['10/28', '10/21', '10/22'], ['10/23', '10/24', '10/25'], [], []]);
});

// A chat app that is down for a moment must not cost the person the day.
test('a day whose link no chat app took is linked at the next check', async () => {
  const c = ticking();
  let taken = 0;
  const { machine, sent } = setupCarbone({ clock: c.clock, notify: () => (++taken > 1 ? {} : null),
    adapterPlan: { listSlots: { ...unknownDay, unanswered: ['2026-10-21'] } } });
  await machine.tick();
  c.step(60_000);
  await machine.tick();
  assert.deepEqual(kinds(sent), ['slotAlert', 'slotAlert']);
  for (let i = 0; i < 2; i++) { c.step(60_000); await machine.tick(); }
  assert.equal(sent.length, 2);
});

test('a day whose times are read in between starts its count of unknown checks again', async () => {
  const c = ticking();
  const lunchOnly = found([cslot('2026-10-21', '12:00')]); // read, and nothing Carbone wants
  const { machine, sent } = setupCarbone({ clock: c.clock,
    adapterPlan: { listSlots: [unknownDay, unknownDay, lunchOnly, unknownDay, unknownDay, unknownDay] } });
  for (let i = 0; i < 5; i++) { await machine.tick(); c.step(60_000); }
  assert.deepEqual(kinds(sent), []);
  await machine.tick();
  assert.deepEqual(kinds(sent), ['slotAlert']);
});

// Resy's times are read three days at a time, so a day can wait for its turn. One pass over all the days there can be takes 16 checks.
test('a day that waits for its turn is not told until it waited longer than a pass takes, and starts its count of unknown checks again', async () => {
  const waitingDay = { ...unknownDay, openDays: [], waiting: ['2026-10-21'] };
  const read = found([cslot('2026-10-21', '12:00')]); // nothing Carbone wants
  const [W, U, R] = [waitingDay, unknownDay, read].map(answer => n => Array(n).fill(answer));
  const toldAt = async (answers, over) => { // the checks that told something, from 1
    const c = ticking();
    const { machine, sent, store } = setupCarbone({ clock: c.clock, over, adapterPlan: { listSlots: typeof answers === 'function' ? answers : [...answers] } });
    const at = [];
    for (let i = 1; i <= (typeof answers === 'function' ? 20 : answers.length); i++) {
      const before = sent.length;
      await machine.tick();
      if (sent.length > before) at.push(i);
      c.step(60_000);
    }
    return { at, sent, store };
  };
  assert.deepEqual((await toldAt(W(16))).at, []);
  const long = await toldAt(W(30)); // told once, as long as it lasts
  assert.deepEqual([long.at, long.sent.map(x => x.text.split('\n')[0])], [[17], [msg.dayOpen('2026-10-21', [4], '').split('\n')[0]]]);
  assert.deepEqual((await toldAt([...W(16), ...R(1), ...W(16)])).at, []); // read in between
  // Two checks that could not read it neither tell it nor let it wait from the start again.
  assert.deepEqual((await toldAt([...W(9), ...U(2), ...W(5)])).at, []);
  assert.deepEqual((await toldAt([...W(9), ...U(2), ...W(6)])).at, [17]);
  const { at, store } = await toldAt([...U(2), ...W(1), ...U(3)]);
  assert.deepEqual([at, store.readObservations().slice(1, 4).map(o => [o.openDays, o.waiting])], [[6], [[['2026-10-21'], undefined], [undefined, ['2026-10-21']], [['2026-10-21'], undefined]]]);
  // Each party size waits by itself.
  const both = { partySize: 2, partySizes: [2, 4], schedule: { ...PRESETS.carbone.schedule, fastIntervalSec: { min: 25, max: 30 } } };
  const one = await toldAt(({ partySize }) => (partySize === 4 ? waitingDay : read), both);
  assert.deepEqual([one.at, /A table for 4 is open/.test(one.sent[0]?.text)], [[17], true]);
});

test('a party size that was answered waits for its three checks, while the other one is linked at once', async () => {
  const both = { partySize: 2, partySizes: [2, 4], schedule: { ...PRESETS.carbone.schedule, fastIntervalSec: { min: 25, max: 30 } } };
  const { machine, sent } = setupCarbone({ over: both,
    adapterPlan: { listSlots: ({ partySize }) => ({ ...unknownDay, unanswered: partySize === 2 ? ['2026-10-21'] : [] }) } });
  await machine.tick();
  assert.deepEqual(sent.map(x => x.text), [msg.dayOpen('2026-10-21', [2], sent[0]?.link, { unanswered: true })]);
});

test('a day whose times are unknown for both party sizes is one message', async () => {
  const c = ticking();
  const both = { partySize: 2, partySizes: [2, 4], schedule: { ...PRESETS.carbone.schedule, fastIntervalSec: { min: 25, max: 30 } } };
  const { machine, sent, adapter } = setupCarbone({ over: both, clock: c.clock, adapterPlan: { listSlots: unknownDay } });
  for (let i = 0; i < 4; i++) { await machine.tick(); c.step(60_000); }
  assert.deepEqual(adapter.calls.filter(x => x[0] === 'listSlots').map(x => x[1].partySize), [2, 4, 2, 4, 2, 4, 2, 4]);
  assert.deepEqual(kinds(sent), ['slotAlert']);
  assert.match(sent[0].text, /A table for 2 or 4 is open on Wed 10\/21/);
});

test('a date is linked for unknown times at most once an hour, also when it comes back sooner', async () => {
  const c = ticking();
  const lunchOnly = found([cslot('2026-10-21', '12:00')]);
  const { machine, sent } = setupCarbone({ clock: c.clock,
    adapterPlan: { listSlots: [unknownDay, unknownDay, unknownDay, lunchOnly, lunchOnly, lunchOnly, unknownDay, unknownDay, unknownDay, unknownDay] } });
  for (let i = 0; i < 9; i++) { await machine.tick(); c.step(60_000); } // 13:00-13:08: the link at 13:02 ends at 13:04
  assert.equal(kinds(sent).length, 1);
  c.step(55 * 60_000); // 14:04
  await machine.tick();
  assert.equal(kinds(sent).length, 2);
});

// During a release every table that comes back counts, and the person is at their phone.
test('in a release window a day without its times is linked again as soon as it was gone and is back', async () => {
  const over = { schedule: { ...PRESETS.carbone.schedule, fastWindows: [{ start: '09:58', end: '10:05' }] } };
  const toldAt = async (start, again = true) => {
    const c = ticking(Date.parse(start));
    const refused = { ...unknownDay, unanswered: ['2026-10-21'] };
    const { start: begin, sent } = restartable({ over, again, clock: c.clock,
      listSlots: [refused, refused, found([]), found([]), found([]), refused, found([]), refused] });
    const machine = begin();
    const at = [];
    for (let i = 1; i <= 8; i++) {
      const before = sent.length;
      await machine.tick();
      if (sent.length > before) at.push(i);
      c.step(31_000);
    }
    return at;
  };
  assert.deepEqual(await toldAt('2026-10-14T13:58:30Z'), [1, 6]); // 09:58:30 in New York; one check without it is a flicker
  assert.deepEqual(await toldAt('2026-10-14T17:00:00Z'), [1]); // no release then: at most once an hour
  assert.deepEqual(await toldAt('2026-10-14T13:58:30Z', false), [1]); // with "Alert again for the same table" off
});

test('a restaurant switched off and on again links a day of unknown times again, after three checks', async () => {
  const c = ticking();
  const { machine, sent, store } = setupCarbone({ clock: c.clock, adapterPlan: { listSlots: unknownDay } });
  const turn = on => assert.equal(store.writeRules({ ...store.readRules(), enabled: on }, 'dashboard').ok, true);
  for (let i = 0; i < 3; i++) { await machine.tick(); c.step(60_000); }
  turn(false);
  await machine.tick();
  turn(true);
  for (let i = 0; i < 2; i++) { await machine.tick(); c.step(60_000); }
  assert.equal(kinds(sent).length, 1);
  await machine.tick();
  assert.equal(kinds(sent).length, 2);
});

test('DoorDash tables the bot could not read are reported once while they stay', async () => {
  const c = ticking();
  const { machine, sent } = setup({ clock: c.clock,
    adapterPlan: { listSlots: { status: 'ok', httpStatus: 200, slots: [], ms: 3, unread: [{ date: '2026-10-12', count: 2 }], counted: 2 } } });
  for (let i = 0; i < 3; i++) { await machine.tick(); c.step(); }
  assert.deepEqual(kinds(sent), ['slotAlert']);
});

// Guard: the link sent ahead of a hold belongs to that try, so a new try at a table still open sends it
// again (it says who is booking, against double bookings).
test('a new try at a table still open sends its link again', async () => {
  const c = ticking(NOON.getTime());
  const { machine, sent } = setup({ rules: testModeOff, clock: c.clock,
    adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: { ok: false, reason: 'gone' } } });
  await machine.tick();
  c.step();
  await machine.tick();
  assert.equal(kinds(sent).filter(k => k === 'slotFound').length, 2);
});

// DashPass-only tables are understood (their times are read), so a day that has only those left says the
// linked table is gone; only tables the bot could not read leave the day unknown.
test('a linked table that leaves only DashPass-only tables behind is linked again when it returns', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const dashpassOnly = { status: 'ok', httpStatus: 200, slots: [], ms: 3, unread: [{ date: '2026-10-21', count: 1, dashpass: 1, times: ['21:00'] }] };
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock,
    adapterPlan: { listSlots: [found([s]), dashpassOnly, dashpassOnly, found([s])] } });
  for (let i = 0; i < 4; i++) { await machine.tick(); c.step(); }
  assert.equal(linksFor(sent, '19:00'), 2);
});

// DoorDash offers one time in several seatings (dining room, bar), each with its own link: the link sent
// belongs to one seating, so another seating at the same time does not keep it alive.
test('when the linked seating goes but another at the same time stays, the other one is linked', async () => {
  const c = ticking();
  const seat = id => ({ ...cslot('2026-10-21', '19:00'), seatingId: id, url: `/dineout/reservation/checkout?date=2026-10-21&seating_id=${id}` });
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock,
    adapterPlan: { listSlots: [found([seat('a'), seat('b')]), found([seat('b')]), found([seat('b')])] } });
  for (let i = 0; i < 3; i++) { await machine.tick(); c.step(); }
  assert.deepEqual(sent.filter(x => x.kind === 'slotAlert').map(x => x.text.match(/seating_id=(\w)/)[1]), ['a', 'b']);
});

// Whether a table stayed open while the bot was not looking (asleep, paused, backed off, booked, switched
// off) is unknown: after more than an hour of that, a table still open is news again, once.
test('a table still open after more than an hour unwatched is linked again, once', async () => {
  const c = ticking();
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock, adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]) } });
  await machine.tick();
  c.step(61 * 60_000); // the computer slept
  await machine.tick();
  c.step(60_000);
  await machine.tick();
  assert.equal(linksFor(sent, '19:00'), 2);
});

test('a table still open after a shorter gap in watching is not linked again', async () => {
  const c = ticking();
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock, adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]) } });
  await machine.tick();
  c.step(59 * 60_000);
  await machine.tick();
  assert.equal(linksFor(sent, '19:00'), 1);
});

test('a restaurant switched off and on again links the tables still open', async () => {
  const c = ticking();
  const { machine, sent, store } = setupCarbone({ over: linkOnly, clock: c.clock, adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]) } });
  const turn = on => assert.equal(store.writeRules({ ...store.readRules(), enabled: on }, 'dashboard').ok, true);
  await machine.tick();
  turn(false);
  c.step(60_000);
  assert.equal((await machine.tick()).phase, 'disabled');
  turn(true);
  c.step(60_000);
  await machine.tick();
  assert.equal(linksFor(sent, '19:00'), 2);
});

// Fast watching checks every few seconds: two checks that miss a table can be 8 s apart, and a table
// someone sits on at checkout for that long is not a new table.
test('a table missing for a few seconds is not linked again', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock, adapterPlan: { listSlots: [found([s]), found([]), found([]), found([s])] } });
  for (let i = 0; i < 4; i++) { await machine.tick(); c.step(4_000); }
  assert.equal(linksFor(sent, '19:00'), 1);
});

// Between two readings of a day's times Resy answers from the last one, for up to ten minutes and longer: only a
// fresh reading can miss a table.
test('a reading reused from the cache does not count as the table missing again', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const cached = { status: 'ok', httpStatus: 200, slots: [], ms: 3, fresh: [] };
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock,
    adapterPlan: { listSlots: [found([s]), found([]), cached, cached, found([s])] } });
  for (let i = 0; i < 5; i++) { await machine.tick(); c.step(60_000); }
  assert.equal(linksFor(sent, '19:00'), 1);
});

test('a new table is linked while three linked earlier stay open', async () => {
  const c = ticking();
  const early = ['19:00', '18:45', '19:15'].map(x => cslot('2026-10-21', x));
  const { machine, sent } = setupCarbone({ over: linkOnly, clock: c.clock,
    adapterPlan: { listSlots: [found(early), found([...early, cslot('2026-10-21', '19:30')])] } });
  await machine.tick();
  c.step();
  await machine.tick();
  assert.equal(linksFor(sent, '19:30'), 1);
});

// A link counts as given once a message carrying it arrived: the one ahead of a hold, a refusal's, a link alert's.
test('a table whose link never reached the user is linked once link-only alerts start', async () => {
  const c = ticking();
  const { machine, sent } = setupCarbone({ clock: c.clock, notify: kind => (kind === 'slotFound' || kind === 'refused' ? null : {}),
    adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: { ok: false, reason: 'refused' } } });
  await machine.tick();
  c.step(60_000);
  await machine.tick();
  assert.equal(kinds(sent).filter(k => k === 'slotAlert').length, 1);
});

// S is held and the approval times out; a minute later T's hold is refused, which starts the link-only
// cooldown. S's link went out ahead of its hold two minutes before.
test('a table whose link went out ahead of a hold is not linked again when link-only alerts start', async () => {
  const c = ticking();
  const S = cslot('2026-10-21', '19:00');
  const T = cslot('2026-10-21', '19:30');
  const { machine, sent } = setupCarbone({ clock: c.clock, adapterPlan: { listSlots: found([S, T]),
    hold: [() => ({ ok: true, hold: { id: 'h1', expiresAt: new Date(c.clock().getTime() + 10_050), slot: null } }), { ok: false, reason: 'refused' }] } });
  for (let i = 0; i < 3; i++) { await machine.tick(); c.step(60_000); }
  assert.deepEqual(kinds(sent).filter(k => k === 'slotAlert'), []);
});

test('tables outside the wanted days and times send nothing, read or not', async () => {
  const fridays = { wants: [{ days: ['fri'], timeFrom: '18:00', timeTo: '19:30' }] };
  const { machine, sent } = setupCarbone({ over: fridays, adapterPlan: { listSlots: { status: 'ok', httpStatus: 200, slots: [], ms: 3,
    unread: [{ date: '2026-10-21', count: 1 }, { date: '2026-10-23', count: 2, dashpass: 2, times: ['22:00', '22:30'] }] } } });
  await machine.tick();
  assert.deepEqual(kinds(sent), []);
});

// An exclude rule without times takes a day out as the wanted days take out a weekday: nothing on it is looked for or told. Links and
// holds knew that, but the day was still read, and told as open when its times could not be read.
const excludeDay = (more = {}) => ({ id: 'x1', type: 'exclude', dateFrom: '2026-10-21', dateTo: '2026-10-21', timeFrom: null, timeTo: null, note: '', ...more });
test('a day that an exclude rule covers from morning to night is not to be read, and every other day is, as before', async () => {
  const asked = async rules => {
    const { machine, adapter } = setupCarbone({ over: { wants: [], rules } });
    await machine.tick();
    const { dates, wantDay } = adapter.calls.find(c => c[0] === 'listSlots')[1];
    return { dates, not: dates.filter(d => !wantDay(d)) };
  };
  const { dates, not } = await asked([]);
  assert.deepEqual([dates.length, not], [32, []]);
  const week = { dateFrom: '2026-10-19', dateTo: '2026-10-21' };
  assert.deepEqual(await asked([excludeDay(week)]), { dates, not: ['2026-10-19', '2026-10-20', '2026-10-21'] });
  assert.deepEqual(await asked([excludeDay({ ...week, timeFrom: '18:00', timeTo: '21:00' }), { ...ruleFor(week), id: 'a9' }]), { dates, not: [] });
});

test('nothing of such a day is told: neither its link when the times cannot be read, nor tables that could not be read', async () => {
  const c = ticking();
  // As Resy's adapter answers: a day it is not to read is not among those with unknown times.
  const resy = setupCarbone({ over: { rules: [excludeDay()] }, clock: c.clock,
    adapterPlan: { listSlots: ({ wantDay }) => ({ ...unknownDay, openDays: ['2026-10-21', '2026-10-22'].filter(wantDay) }) } });
  for (let i = 0; i < 4; i++) { await resy.machine.tick(); c.step(60_000); }
  assert.deepEqual(resy.sent.map(x => /is open on (.*?)\./.exec(x.text)[1]), ['Thu 10/22']);
  // As DoorDash's does: it reads every date it is given.
  const unread = [{ date: '2026-10-12', count: 2, raw: '{}' }, { date: '2026-10-12', count: 1, dashpass: 1 }, { date: '2026-10-13', count: 2, raw: '{}' }];
  const doordash = setup({ rules: r => ({ ...r, rules: [excludeDay({ dateFrom: '2026-10-12', dateTo: '2026-10-12' })] }),
    adapterPlan: { listSlots: { status: 'ok', httpStatus: 200, slots: [], ms: 3, unread, counted: 5 } } });
  await doordash.machine.tick();
  assert.deepEqual(doordash.sent.map(x => /on (\w+ [\d/]+), but/.exec(x.text)?.[1]), ['Tue 10/13']);
  assert.deepEqual(doordash.store.readEvents(50).filter(e => e.kind === 'slots_unread').map(e => e.date), ['2026-10-13']);
  assert.match(doordash.machine.status().lastError, /\(2026-10-13, for 2\)/);
});

test('a day an exclude rule takes out and gives back is treated as one that the wanted days do: what was linked before is not told again', async () => {
  const others = ['sun', 'mon', 'tue', 'thu', 'fri', 'sat']; // 10/21 is a Wednesday
  const ways = {
    'the rule': [r => ({ ...r, rules: [excludeDay()] }), r => ({ ...r, rules: [] })],
    'the wanted days': [r => ({ ...r, wants: [{ days: others, timeFrom: null, timeTo: null }] }), r => ({ ...r, wants: [] })],
  };
  const open = ['2026-10-21', '2026-10-23'];
  const adapters = { // both days have a table all along
    'one that reads the wanted days alone': ({ dates, wantDay }) => ({ ...found(open.filter(wantDay).map(d => cslot(d, '19:00'))), fresh: dates.filter(d => !open.includes(d) || wantDay(d)) }),
    'one that reads every date': () => found(open.map(d => cslot(d, '19:00'))),
  };
  for (const [reads, listSlots] of Object.entries(adapters)) {
    for (const [minutes, times] of [[1, 1], [25, 2]]) { // checks a minute apart, and so far apart that the hour of an unseen link runs out
      const told = {};
      for (const [way, [out, back]] of Object.entries(ways)) {
        const c = ticking();
        const { machine, store, sent } = setupCarbone({ over: { ...linkOnly, wants: [] }, clock: c.clock, adapterPlan: { listSlots } });
        const change = to => assert.equal(store.writeRules(to(store.readRules()), 'dashboard').ok, true);
        const check = async n => { for (let i = 0; i < n; i++) { await machine.tick(); c.step(minutes * 60_000); } };
        await check(1);
        change(out);
        await check(4);
        change(back);
        await check(2);
        told[way] = [sent.map(x => x.text), store.readSentLinks()];
        assert.equal(sent.filter(x => x.text.includes('Wed 10/21 7:00 PM')).length, times, `${way}, ${reads}, every ${minutes} min`);
      }
      assert.deepEqual(told['the rule'], told['the wanted days'], reads);
    }
  }
});

test('tables the bot could not read are reported even after a DashPass-only alert for the same day', async () => {
  const c = ticking();
  const day = more => ({ status: 'ok', httpStatus: 200, slots: [], ms: 3, unread: [{ date: '2026-10-21', times: ['19:00'], ...more }] });
  const { machine, sent } = setupCarbone({ clock: c.clock, adapterPlan: { listSlots: [day({ count: 2, dashpass: 2 }), day({ count: 3, dashpass: 2 })] } });
  await machine.tick();
  c.step();
  await machine.tick();
  assert.equal(sent.filter(x => /DashPass members only/.test(x.text)).length, 1);
  assert.equal(sent.filter(x => /could not read them/.test(x.text)).length, 1);
});

// The record of links already sent is kept on disk, so a restart sends nothing again for a table that stayed open
// (2026-12-20). And there is one switch for every restaurant, "Alert again for the same table", on by default. On, the
// rules above stay: a table gone and back is news, and a record not looked at for an hour is forgotten. Off, each
// table is linked once until its date has passed, whether it stayed open, went away and came back, or the bot
// restarted.
function restartable({ id = 'carbone', over = linkOnly, again, clock, listSlots, wrap = x => x }) {
  const root = createStore(seededDir('ts-machine-'));
  const r = root.readRules();
  // Carbone (Resy, every date at each check) is added; The Eighty Six (DoorDash, two dates a check) is in the defaults.
  if (id === 'carbone') r.restaurants.push({ ...structuredClone(PRESETS.carbone), enabled: true, testMode: false, partySize: 4, ...over });
  else Object.assign(r.restaurants.find(x => x.id === id), over);
  if (again !== undefined) r.alertSameTableAgain = again;
  assert.equal(root.writeRules(r, 'dashboard').ok, true);
  const store = root.forRestaurant(id);
  store.writeState({ sessionCheckedAt: NOON.toISOString() });
  const sent = [];
  const notifier = { send: async (kind, text, opts = {}) => { sent.push({ kind, text, ...opts }); return {}; } };
  // One start of the bot: a new machine on the same files, set up as main() sets it up. A list of answers goes on
  // from where the last start left it.
  const start = () => {
    const machine = createMachine({ adapter: createFakeAdapter({ listSlots }), store: wrap(store), notifier, now: clock, rand: () => 0.5 });
    machine.init();
    return machine;
  };
  const setAgain = on => {
    const x = root.readRules();
    x.alertSameTableAgain = on;
    assert.equal(root.writeRules(x, 'dashboard').ok, true);
  };
  const turn = on => assert.equal(store.writeRules({ ...store.readRules(), enabled: on }, 'dashboard').ok, true);
  return { root, store, sent, start, setAgain, turn };
}
const KEY = '2026-10-21 19:00 4';

test('after a restart a table that stayed open is not linked again', async () => {
  const c = ticking();
  const { start, sent } = restartable({ clock: c.clock, listSlots: found([cslot('2026-10-21', '19:00')]) });
  await start().tick(); // 13:00: linked
  c.step(60_000); // main.mjs ended, and run.mjs started it again
  const m = start();
  await m.tick();
  c.step(60_000);
  await m.tick();
  assert.equal(linksFor(sent, '19:00'), 1);
});

test('a sent link is saved with when its table was last seen and last looked for', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const { start, store } = restartable({ clock: c.clock, listSlots: [found([s]), found([])] });
  const m = start();
  await m.tick(); // 13:00: linked
  c.step(60_000);
  await m.tick(); // 13:01: a fresh reading misses it
  assert.deepEqual(store.readSentLinks(), { [KEY]: { seat: 's1', misses: 1, seenAt: ONE_PM, lookedAt: ONE_PM + 60_000 } });
});

test('links of earlier days are dropped when the saved records are loaded, whatever the setting', async () => {
  for (const again of [true, false]) {
    const c = ticking(Date.parse('2026-10-22T17:00:00Z')); // 13:00 ET on Thu 10/22
    const { start, store } = restartable({ again, clock: c.clock, listSlots: found([]) });
    const at = c.clock().getTime() - 5 * 60_000;
    const rec = { seat: '', misses: 0, seenAt: at, lookedAt: at };
    store.writeSentLinks({ [KEY]: rec, '2026-10-21 * 4': rec, '2026-10-23 19:00 4': rec });
    start();
    assert.deepEqual(Object.keys(store.readSentLinks()), ['2026-10-23 19:00 4'], `alert again ${again}`);
  }
});

test('with alerts again on, a restart longer than an hour forgets the links and sends a table still open once more', async () => {
  const c = ticking();
  const { start, sent, store } = restartable({ clock: c.clock, listSlots: found([cslot('2026-10-21', '19:00')]) });
  await start().tick(); // 13:00: linked
  assert.deepEqual(Object.keys(store.readSentLinks()), [KEY]);
  c.step(61 * 60_000); // the bot was down for an hour and a minute
  const m = start();
  assert.deepEqual(store.readSentLinks(), {}); // dropped when loaded
  await m.tick();
  c.step(60_000);
  await m.tick();
  assert.equal(linksFor(sent, '19:00'), 2);
});

test('with alerts again off, a table still open after a restart of any length is not linked again', async () => {
  const c = ticking();
  const { start, sent } = restartable({ again: false, clock: c.clock, listSlots: found([cslot('2026-10-21', '19:00')]) });
  await start().tick(); // 13:00: linked
  c.step(5 * 3_600_000); // the bot was down until 18:00
  const m = start();
  await m.tick();
  c.step(60_000);
  await m.tick();
  assert.equal(linksFor(sent, '19:00'), 1);
});

test('with alerts again on, a table gone before a restart and back after it is linked again', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const { start, sent, store } = restartable({ clock: c.clock, listSlots: [found([s]), found([]), found([]), found([s])] });
  const m = start();
  await m.tick(); // 13:00: linked
  assert.deepEqual(Object.keys(store.readSentLinks()), [KEY]);
  for (let i = 0; i < 2; i++) { c.step(60_000); await m.tick(); } // missed by two fresh readings, the last two minutes on
  c.step(60_000);
  await start().tick(); // back after the restart
  assert.equal(linksFor(sent, '19:00'), 2);
});

test('with alerts again off, a table gone from two checks in a row and then back is not linked again', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const { start, sent } = restartable({ again: false, clock: c.clock, listSlots: [found([s]), found([]), found([]), found([s])] });
  const m = start();
  for (let i = 0; i < 4; i++) { await m.tick(); c.step(); }
  assert.equal(linksFor(sent, '19:00'), 1);
});

test('with alerts again off, a table still open after more than an hour unwatched is not linked again', async () => {
  const c = ticking();
  const { start, sent } = restartable({ again: false, clock: c.clock, listSlots: found([cslot('2026-10-21', '19:00')]) });
  const m = start();
  await m.tick();
  c.step(5 * 3_600_000); // asleep, paused or backed off
  await m.tick();
  c.step(60_000);
  await m.tick();
  assert.equal(linksFor(sent, '19:00'), 1);
});

test('with alerts again off, a sent link is kept until its date has passed', async () => {
  const c = ticking(Date.parse('2026-10-21T17:00:00Z')); // 13:00 ET on Wed 10/21
  const { start, store } = restartable({ again: false, clock: c.clock, listSlots: [found([cslot('2026-10-21', '19:00')]), found([])] });
  const m = start();
  await m.tick(); // linked: a table tonight
  c.step(10 * 3_600_000); // 23:00 ET, the same day
  await m.tick();
  assert.deepEqual(Object.keys(store.readSentLinks()), [KEY]);
  c.step(8.5 * 3_600_000); // 07:30 ET on 10/22
  await m.tick();
  assert.deepEqual(store.readSentLinks(), {});
});

test('switching alerts again off and on takes effect at the next check, with no restart', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const { start, sent, setAgain } = restartable({ again: false, clock: c.clock,
    listSlots: [found([s]), found([]), found([]), found([s]), found([]), found([]), found([s])] });
  const m = start();
  for (let i = 0; i < 4; i++) { await m.tick(); c.step(); }
  assert.equal(linksFor(sent, '19:00'), 1); // off: gone and back, not linked again
  setAgain(true);
  for (let i = 0; i < 3; i++) { await m.tick(); c.step(); }
  assert.equal(linksFor(sent, '19:00'), 2); // on: gone and back is news again
});

test('a restaurant switched off forgets its sent links on disk too, so switched on after a restart it links the tables still open', async () => {
  const c = ticking();
  const { start, sent, store, turn } = restartable({ again: false, clock: c.clock, listSlots: found([cslot('2026-10-21', '19:00')]) });
  const m = start();
  await m.tick();
  assert.deepEqual(Object.keys(store.readSentLinks()), [KEY]);
  turn(false);
  c.step(60_000);
  assert.equal((await m.tick()).phase, 'disabled');
  assert.deepEqual(store.readSentLinks(), {});
  turn(true);
  c.step(60_000);
  await start().tick();
  assert.equal(linksFor(sent, '19:00'), 2);
});

test('sent links that cannot be read are logged, and the bot starts without them', async () => {
  const c = ticking();
  const { root, start, sent, store } = restartable({ clock: c.clock, listSlots: found([cslot('2026-10-21', '19:00')]) });
  fs.writeFileSync(path.join(root.dir, 'sent-links.json'), '{"restaurants": {');
  const m = start();
  assert.equal(store.readEvents().filter(e => e.kind === 'sent_links_unreadable').length, 1);
  await m.tick();
  assert.equal(linksFor(sent, '19:00'), 1);
  assert.deepEqual(Object.keys(store.readSentLinks()), [KEY]);
});

test('saved records that are not well formed are dropped when loaded', async () => {
  const c = ticking();
  const { start, sent, store } = restartable({ clock: c.clock, listSlots: found([cslot('2026-10-21', '19:00'), cslot('2026-10-21', '19:30')]) });
  const at = ONE_PM - 60_000;
  store.writeSentLinks({
    [KEY]: { seat: 's1', misses: 0, seenAt: at }, // no lookedAt: dropped, since kept it would never go stale
    '2026-10-21 19:30 4': { seat: 's1', misses: 0, seenAt: at, lookedAt: at },
    'not a table': { seat: '', misses: 0, seenAt: at, lookedAt: at },
  });
  const m = start();
  assert.deepEqual(Object.keys(store.readSentLinks()), ['2026-10-21 19:30 4']);
  await m.tick();
  assert.equal(linksFor(sent, '19:00'), 1); // its record was dropped, so it is linked as new
  assert.equal(linksFor(sent, '19:30'), 0); // its record holds
});

test('after a restart a day of unknown times already linked is not linked again', async () => {
  const c = ticking();
  const { start, sent } = restartable({ over: {}, clock: c.clock, listSlots: unknownDay });
  const m = start();
  for (let i = 0; i < 3; i++) { await m.tick(); c.step(60_000); }
  assert.deepEqual(kinds(sent), ['slotAlert']); // linked on the third check in a row
  const again = start();
  for (let i = 0; i < 4; i++) { await again.tick(); c.step(60_000); }
  assert.deepEqual(kinds(sent), ['slotAlert']);
});

// ----- a date that waits for its turn -----
// On DoorDash a later date waits for its turn while the bot looks at other dates, with many restaurants on for two hours and more. That
// is no time without checks, and the bot looks at it again soon enough.
test('a table on a DoorDash date that waited more than an hour for its turn is not linked again', async () => {
  const c = ticking();
  const s = slot('2026-10-20', '19:00');
  const looks = [];
  const { start, sent } = restartable({ id: 'eightysix', clock: c.clock, listSlots: ({ dates }) => {
    if (!dates.includes(s.date)) return found([]);
    looks.push(c.clock().getTime());
    return found([s]);
  } });
  const m = start();
  for (let i = 0; i < 24; i++) { await m.tick(); c.step(10 * 60_000); }
  assert.deepEqual(looks.slice(1).map((at, i) => (at - looks[i]) / 60_000), [140]);
  assert.equal(linksFor(sent, '19:00'), 1);
});

// What the person takes off nobody looks at any more. When it comes back later, whether its table stayed open is unknown.
test('a table whose party size, day or date was off for more than an hour is linked again', async () => {
  for (const [what, off] of Object.entries({ 'its party size': { partySize: 3, partySizes: [3] },
    'its day': { wants: [{ days: ['fri'], timeFrom: '18:00', timeTo: '20:00' }] }, 'its date': { daysAhead: 1 } })) {
    const c = ticking();
    const s = slot('2026-10-14', '19:00');
    const { start, sent, store } = restartable({ id: 'eightysix', clock: c.clock,
      listSlots: ({ dates, partySize }) => found(dates.includes(s.date) && partySize === s.partySize ? [s] : []) });
    const both = forSizes(2, 3)(store.readRules());
    const checks = async (rules, minutes) => {
      assert.equal(store.writeRules(rules, 'dashboard').ok, true);
      for (let i = 0; i < minutes / 5; i++) { await m.tick(); c.step(5 * 60_000); }
    };
    const m = start();
    await checks(both, 10);
    await checks({ ...both, ...off }, 55);
    await checks(both, 75);
    assert.equal(linksFor(sent, '19:00'), 1, `${what} was off for less than an hour`);
    await checks({ ...both, ...off }, 65);
    await checks(both, 75);
    assert.equal(linksFor(sent, '19:00'), 2, `${what} was off for more than an hour`);
  }
});

// DoorDash can fail for one date and party size again and again. Then nothing is known of that date, however well the other checks go. A
// check that DoorDash refused is another matter: the bot rests, and looks at its dates when their turn comes again.
test('a table that comes back on a DoorDash date that keeps failing is linked again, and one still open after a refusal is not', async () => {
  const run = async (answer, isOpen) => {
    const c = ticking();
    const s = slot('2026-10-14', '19:00');
    const looks = [];
    const { start, sent, store } = restartable({ id: 'eightysix', clock: c.clock, listSlots: ({ dates, partySize }) => {
      if (!dates.includes(s.date)) return found([]);
      if (partySize === 3) return { ...found([]), ...answer(looks.length) };
      looks.push(c.clock().getTime());
      return found(isOpen(looks.length) ? [s] : []);
    } });
    assert.equal(store.writeRules(forSizes(2, 3)(store.readRules()), 'dashboard').ok, true);
    const m = start();
    while (looks.length < 3) { await m.tick(); c.step(5 * 60_000); }
    assert.ok(looks[2] - looks[1] > 60 * 60_000);
    return linksFor(sent, '19:00');
  };
  const failed = { status: 'error', httpStatus: 500 };
  assert.equal(await run(() => failed, look => look !== 2), 2);
  assert.equal(await run(look => (look === 1 ? failed : {}), () => true), 2); // once more after the one that failed, and then no more
  assert.equal(await run(look => (look === 2 ? { status: 'rate_limited', httpStatus: 429, retryAfterSec: 60 } : {}), () => true), 1);
});

// A table after midnight can stand under its evening or under its own date. When no check reads the two together, none can say that it is gone.
test('a table after midnight whose two dates come in different DoorDash checks is linked again after an hour without it', async () => {
  const c = ticking();
  const s = slot('2026-10-16', '00:30');
  let open = true;
  const read = [];
  const { start, sent } = restartable({ id: 'eightysix', over: { ...linkOnly, wants: [] }, clock: c.clock, listSlots: ({ dates }) => {
    read.push(dates.map(d => Number(d.slice(8))).join('+'));
    return found(open && dates.includes('2026-10-15') ? [s] : []);
  } });
  const m = start();
  for (let i = 0; i < 30; i++) {
    open = i < 2 || i > 20;
    await m.tick();
    c.step(5 * 60_000);
  }
  assert.ok(read.includes('14+15') && read.includes('16+17'), read.join(' '));
  assert.equal(linksFor(sent, '00:30'), 2);
});

// The bot can also start again while such a date waits.
test('after a short restart a table late in a DoorDash sweep is not linked again', async () => {
  const c = ticking();
  const s = slot('2026-10-26', '19:00'); // the last of the 15 dates
  const { start, sent } = restartable({ id: 'eightysix', clock: c.clock,
    listSlots: ({ dates }) => found(dates.includes(s.date) ? [s] : []) });
  let m = start();
  for (let i = 0; i < 46; i++) { // to 16:50, a check every 5 minutes: that date is read every 70
    if (i === 27) { c.step(30_000); m = start(); } // 15:15, shortly before its next turn
    await m.tick();
    c.step(5 * 60_000);
  }
  assert.equal(linksFor(sent, '19:00'), 1);
});

// A table after midnight has the date of the next day, which the bot may not look at, or only at another check. Its link was forgotten
// as not looked at, or counted as gone, and was sent again though the table stayed open.
test('a table after midnight that stays open is linked once, on the last evening as well and wherever it stands', async () => {
  const stays = async (options, minutes, what) => {
    const c = ticking();
    const { start, sent } = restartable({ ...options, clock: c.clock });
    const m = start();
    for (let i = 0; i < 300 / minutes; i++) { await m.tick(); c.step(minutes * 60_000); } // from 13:00 to 18:00
    assert.equal(linksFor(sent, '00:15'), 1, what);
  };
  // Resy reads every date at each check, here up to 11/12.
  for (const date of ['2026-10-21', '2026-11-12', '2026-11-13']) await stays({ over: { ...linkOnly, wants: [] }, listSlots: found([cslot(date, '00:15')]) }, 5, date);
  // DoorDash is asked for two dates at a time, and may list it under the evening before or under its own date. Around 17:00 it is asked
  // for 10/12 and 10/26 only, over and over.
  for (const [date, before] of [['2026-10-21', '2026-10-20'], ['2026-10-22', '2026-10-21'], ['2026-10-26', '2026-10-25'], ['2026-10-27', '2026-10-26']]) {
    for (const under of [before, date].filter(d => d <= '2026-10-26')) {
      await stays({ id: 'eightysix', listSlots: ({ dates }) => found(dates.includes(under) ? [slot(date, '00:15')] : []) }, 2, `${date}, listed under ${under}`);
    }
  }
});

test('a saved link with a date that is none stops no check', async () => {
  const c = ticking();
  const { start, sent, store } = restartable({ over: { ...linkOnly, wants: [] }, clock: c.clock, listSlots: found([cslot('2026-10-21', '19:00')]) });
  store.writeSentLinks({ '2026-13-40 00:15 4': { seat: 's1', misses: 0, seenAt: ONE_PM, lookedAt: ONE_PM } });
  await start().tick();
  assert.equal(linksFor(sent, '19:00'), 1);
});

test('a table after midnight that was gone is news again when it comes back', async () => {
  const run = async (date, checks, without = {}) => { // without: more of the answer of a check that does not see it
    const c = ticking();
    const { start, sent } = restartable({ over: { ...linkOnly, wants: [] }, clock: c.clock, listSlots: checks.map(there => (there ? found([cslot(date, '00:15')]) : { ...found([]), ...without })) });
    const m = start();
    for (let i = 0; i < checks.length; i++) { await m.tick(); c.step(60_000); }
    return linksFor(sent, '00:15');
  };
  assert.equal(await run('2026-10-21', [true, false, false, true]), 2); // both days were read twice without it
  assert.equal(await run('2026-10-21', [true, false, true, false, true]), 1); // a flicker
  // It is not gone while one of the two days was not read now, or its times are unknown: it may stand there.
  for (const day of ['2026-10-20', '2026-10-21']) {
    assert.equal(await run('2026-10-21', [true, false, false, false, true], { fresh: [day] }), 1, `only ${day} was read`);
    assert.equal(await run('2026-10-21', [true, false, false, true], { openDays: [day] }), 1, `the times of ${day} are unknown`);
  }
  // On the last evening its own date is not read, so only time tells: an hour without it.
  assert.equal(await run('2026-11-13', [true, ...Array(61).fill(false), true]), 2);
  assert.equal(await run('2026-11-13', [true, ...Array(58).fill(false), true]), 1);
});

// What a start restores is used as it was saved, and the saving never fails a check.
test('after a restart a table for today that stayed open is not linked again', async () => {
  const c = ticking();
  const { start, sent } = restartable({ over: { ...linkOnly, wants: [] }, clock: c.clock, listSlots: found([cslot('2026-10-12', '19:00')]) });
  await start().tick(); // 13:00 on 10/12: linked
  c.step(60_000);
  await start().tick();
  assert.equal(linksFor(sent, '19:00'), 1);
});

test('with alerts again on, a table missed once before a restart and once after is gone, and linked when back', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const { start, sent } = restartable({ clock: c.clock, listSlots: [found([s]), found([]), found([]), found([s])] });
  let m = start();
  await m.tick(); // 13:00:00: linked
  c.step(30_000);
  await m.tick(); // 13:00:30: missed once
  c.step(10_000);
  m = start(); // 13:00:40
  c.step(30_000);
  await m.tick(); // 13:01:10: missed again, 70 s after it was last seen: gone
  c.step(30_000);
  await m.tick(); // 13:01:40: back, so news
  assert.equal(linksFor(sent, '19:00'), 2);
});

test('at a start a saved link is judged by when it was last looked for, not when its table was last seen', async () => {
  const c = ticking();
  const { start, sent, store } = restartable({ clock: c.clock, listSlots: found([cslot('2026-10-21', '19:00')]) });
  // Looked for a minute ago, seen two hours ago: away from checks that alerts again, off then, did not end it on.
  store.writeSentLinks({ [KEY]: { seat: 's1', misses: 5, seenAt: ONE_PM - 2 * 3_600_000, lookedAt: ONE_PM - 60_000 } });
  await start().tick();
  assert.equal(linksFor(sent, '19:00'), 0);
});

test('links that cannot be saved are logged once, and the link still goes out once', async () => {
  const c = ticking();
  const { start, sent, store } = restartable({ clock: c.clock, listSlots: found([cslot('2026-10-21', '19:00')]),
    wrap: x => ({ ...x, writeSentLinks() { throw new Error('disk full'); } }) });
  const m = start();
  await m.tick(); // linked; its record is not saved
  c.step(60_000);
  await m.tick(); // still open: not linked again
  assert.equal(linksFor(sent, '19:00'), 1);
  assert.equal(store.readEvents(500).filter(e => e.kind === 'sent_links_not_saved').length, 1);
});

// main.mjs calls off() every 10 s while a restaurant is switched off.
test('a restaurant switched off writes its sent links once, not at each check of its switch', async () => {
  const c = ticking();
  const writes = [];
  const { start } = restartable({ clock: c.clock, listSlots: found([cslot('2026-10-21', '19:00')]),
    wrap: x => ({ ...x, writeSentLinks(r) { writes.push(Object.keys(r).length); return x.writeSentLinks(r); } }) });
  const m = start();
  await m.tick(); // linked
  writes.length = 0;
  for (let i = 0; i < 3; i++) m.off();
  assert.deepEqual(writes, [0]);
});

test('with alerts again off a table away still counts its misses, so once they are on it ends at its next miss', async () => {
  const c = ticking();
  const s = cslot('2026-10-21', '19:00');
  const { start, sent, setAgain } = restartable({ again: false, clock: c.clock,
    listSlots: [found([s]), found([]), found([]), found([]), found([s])] });
  const m = start();
  for (let i = 0; i < 3; i++) { await m.tick(); c.step(); } // linked, then away from two checks: kept, alerts again off
  setAgain(true);
  await m.tick(); // still away: gone, with the misses counted while off
  c.step();
  await m.tick(); // back: news
  assert.equal(linksFor(sent, '19:00'), 2);
});

// The position moves on, and is saved, once a listing has answered. A start during a listing (DoorDash's pacer makes one wait
// minutes) or a listing that threw (the first check after a start may time out loading the page) would otherwise leave
// those dates unread for a whole pass.
test('later dates that were being read at a restart, or whose listing threw, are read before the pass goes on', async () => {
  const c = ticking();
  const asked = [];
  let answer = () => found([]);
  const { start } = restartable({ id: 'eightysix', clock: c.clock, listSlots: ({ dates }) => { asked.push(dates.map(d => Number(d.slice(8))).join('+')); return answer(); } });
  let m = start();
  const check = async () => { await m.tick(); c.step(60_000); };
  for (let i = 0; i < 3; i++) await check();
  answer = () => new Promise(() => {});
  m.tick(); // the process ends while 10/18 and 10/19 are being read
  answer = () => found([]);
  m = start();
  await check(); // a start looks at today and tomorrow first
  answer = () => { throw new Error('page.goto: Timeout 30000ms exceeded'); };
  await assert.rejects(m.tick());
  answer = () => found([]);
  for (let i = 0; i < 2; i++) await check();
  assert.deepEqual(asked, ['12+13', '14+15', '16+17', '18+19', '12+13', '18+19', '18+19', '20+21']);
});

// Saving where the sweep is never stops a check.
test('a sweep position that cannot be saved does not stop the check or its link', async () => {
  const c = ticking();
  const s = slot('2026-10-12', '19:00');
  const { start, sent } = restartable({ id: 'eightysix', clock: c.clock,
    listSlots: ({ dates }) => found(dates.includes(s.date) ? [s] : []),
    wrap: x => ({ ...x, writeState(patch) { if ('sweep' in patch) throw new Error('disk full'); return x.writeState(patch); } }) });
  await start().tick();
  assert.equal(linksFor(sent, '19:00'), 1);
});

test("in Tokyo the machine checks Tokyo's dates, ends fast mode on Tokyo's clock, and unlocks a booking at Tokyo's midnight", async t => {
  inZone(t, 'Asia/Tokyo');
  const fast = setup({ clock: () => new Date('2026-10-12T00:00:00Z') }); // 09:00 in Tokyo
  await fast.machine.tick();
  assert.equal(fast.adapter.calls[0][1].fastUntil, Date.parse('2026-10-12T00:05:00Z'));
  assert.deepEqual(fast.adapter.calls[0][1].dates, ['2026-10-12', '2026-10-26']);
  const slow = setup({ clock: () => new Date('2026-10-12T03:00:00Z') }); // noon
  await slow.machine.tick();
  assert.deepEqual(slow.adapter.calls[0][1].dates, ['2026-10-12', '2026-10-13']);
  assert.equal(slow.adapter.calls[0][1].ownWindowAt, Date.parse('2026-10-12T07:58:00Z'));
  let now = new Date('2026-10-12T14:30:00Z'); // 23:30 on 10/12
  const booked = { at: now.toISOString(), slot: { date: '2026-10-12', time: '19:00', partySize: 2 }, reservationId: 'r1', via: 'approve' };
  const b = setup({ clock: () => now, state: { booked } });
  assert.equal((await b.machine.tick()).phase, 'booked');
  now = new Date('2026-10-12T15:30:00Z'); // 00:30 on 10/13
  assert.equal((await b.machine.tick()).phase, 'watching');
  assert.match(b.sent.find(s => s.kind === 'bookedOver').text, /The booking date Mon 10\/12 7:00 PM has passed/);
});

test('alerts that carry a booking link pass it as link', async () => {
  const { machine, sent } = setupCarbone({ adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000) } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'manual');
  await p;
  const link = sent.find(x => x.kind === 'handoff');
  const day = setup({ linkOnly: true, adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]) } });
  await day.machine.tick();
  for (const a of [link, day.sent.find(x => x.kind === 'slotAlert')]) {
    assert.match(a.link, /^https:\/\//);
    assert.ok(a.text.includes(a.link));
  }
});

// Slack and ntfy have no buttons, and both of these alerts wait for an answer.
test('the question about a table and the hand-off say where to answer in an app without buttons', async () => {
  const { machine, sent } = setupCarbone({ adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000) } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'manual');
  await p;
  const asks = sent.filter(x => ['approval', 'handoff'].includes(x.kind));
  assert.deepEqual(asks.map(x => [x.kind, x.noButtons]), ['approval', 'handoff'].map(kind => [kind, 'To answer, open the dashboard on the computer the bot runs on.']));
});

// The dashboard shows what waits for an answer, from the machine's status.
test('status shows the hold waiting for an answer, with its choices, until it is answered', async () => {
  const { machine, sent, store } = setup({ rules: testModeOff, adapterPlan: { listSlots: found([slot('2026-10-20', '19:00')]), hold: holdOk('h1') } });
  assert.equal(machine.status().awaiting, null);
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  assert.deepEqual(machine.status().awaiting, { holdId: 'h1', slot: { date: '2026-10-20', time: '19:00', partySize: 2 },
    deadline: new Date(NOON.getTime() + 60_000 - 10_000).toISOString(), choices: ['confirm', 'cancel'] });
  assert.equal(machine.decide('h1', 'cancel'), 'accepted');
  assert.equal(machine.status().awaiting, null);
  await p;
  assert.equal(store.readState().booked, null);
  const hand = setupCarbone({ adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000) } });
  const q = hand.machine.tick();
  await until(() => kinds(hand.sent).includes('approval'));
  assert.deepEqual(hand.machine.status().awaiting.choices, ['confirm', 'manual', 'cancel']);
  hand.machine.decide('h1', 'cancel');
  await q;
});

test("status lists open hand-offs; I didn't hides one, and I booked it still works after", async () => {
  const { machine, sent, store } = setupCarbone({ adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000) } });
  assert.deepEqual(machine.status().handoffs, []);
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'manual');
  await p;
  const slotShown = { date: '2026-10-21', time: '19:00', partySize: 4 };
  assert.deepEqual(machine.status().handoffs, [{ holdId: 'h1', slot: slotShown, at: NOON.toISOString() }]);
  assert.equal(await machine.handoffDone('h1', false), 'accepted');
  assert.deepEqual(machine.status().handoffs, []);
  assert.equal(await machine.handoffDone('h1', true), 'accepted');
  assert.equal(store.readState().booked.via, 'manual');
  assert.ok(machine.status().booked);
  assert.deepEqual(machine.status().handoffs, []); // booked: nothing left to answer
});

test('a hand-off older than 24 hours leaves the list', async () => {
  let t = NOON.getTime();
  const { machine, sent } = setupCarbone({ clock: () => new Date(t), adapterPlan: { listSlots: found([cslot('2026-10-21', '19:00')]), hold: holdOk('h1', 290_000) } });
  const p = machine.tick();
  await until(() => kinds(sent).includes('approval'));
  machine.decide('h1', 'manual');
  await p;
  t += 24 * 3_600_000 - 1;
  assert.equal(machine.status().handoffs.length, 1);
  t += 2;
  assert.deepEqual(machine.status().handoffs, []);
});
