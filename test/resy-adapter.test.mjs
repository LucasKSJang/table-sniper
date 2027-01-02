import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createResyAdapter, createRereads } from '../src/platforms/resy.mjs';
import { createFakeAdapter } from '../src/platforms/adapter.mjs';
import { createMachine } from '../src/machine.mjs';
import { createStore } from '../src/store.mjs';
import { newRestaurant } from '../src/adding.mjs';
import { addDays } from '../src/time.mjs';
import { fmtDate } from '../src/messages.mjs';
import { seededDir } from './rules-fixtures.mjs';

const target = () => ({ platform: 'resy', name: 'Carbone', venueId: 6194, slug: 'carbone', location: 'new-york-ny' });
const cal = (...days) => ({ scheduled: days.map(([date, reservation]) => ({ date, inventory: { reservation, event: 'not available', 'walk-in': 'available' } })) });
const findOf = (...starts) => ({ results: { venues: [{ slots: starts.map(s => ({ date: { start: s }, config: { type: 'Dining Room', token: 'rgs://x' } })) }] } });
const dinnerAt = date => findOf(`${date} 19:00:00`);

// resy.com's header in the session tab, as measured in the bot Chrome on 2026-12-06: "Log in" (test id
// menu_container-button-log_in) from the first paint until Resy has loaded the user, then the profile photo
// (menu_container-button-profile_photo) in its place. photoAt: when that happens, in ms after the page
// loaded (Infinity: logged out); the tab's waits move its clock. dialog: the privacy-policy dialog a
// logged-out visitor gets, which hides "Log in" from role queries but not its test id (it still shows). hidden:
// "Log in" attached but not shown (a collapsed header, say), which role queries and visible filters miss. header:
// false for a page without Resy's header (a block page). closeAt / crashAt: when the tab is closed (by the user)
// or crashes; endAfterWait ('close' or 'crash'): it ends the moment a wait runs out. From then on every call fails
// as Playwright's do, and only a closed tab says isClosed() (a crashed one does not). waitFailsAt: a wait fails
// then with some other error, and the tab stays open. testIds: false for a header whose controls lost their
// test ids (a Resy redesign, say): only role queries find "Log in" then.
function sessionTab({ photoAt = 0, dialog = false, hidden = false, header = true, html = '<html></html>', closeAt = Infinity, crashAt = Infinity,
  endAfterWait = null, waitFailsAt = Infinity, testIds = true } = {}) {
  let clock = 0;
  let end = { at: Math.min(closeAt, crashAt), crash: crashAt < closeAt };
  const ended = () => clock >= end.at;
  const fail = () => (end.crash
    ? new Error('Page crashed') // Playwright's TargetClosedError for a crash, whose client name is 'Error'
    : Object.assign(new Error('Target page, context or browser has been closed'), { name: 'TargetClosedError' }));
  const alive = () => { if (ended()) throw fail(); };
  const attached = { log_in: () => header && clock < photoAt, profile_photo: () => header && clock >= photoAt };
  const appearsAt = { log_in: () => (attached.log_in() ? clock : Infinity), profile_photo: () => (header ? photoAt : Infinity) };
  const locator = (sel, visibleOnly = false) => {
    const mark = testIds ? /^\[data-test-id="menu_container-button-(log_in|profile_photo)"\]$/.exec(sel)?.[1] : undefined;
    const loc = {
      first: () => loc,
      filter: ({ visible } = {}) => locator(sel, visibleOnly || visible === true),
      count: async () => { alive(); return mark && attached[mark]() && !(mark === 'log_in' && hidden && visibleOnly) ? 1 : 0; },
      waitFor: async ({ timeout = 30_000 } = {}) => { // state 'attached'
        alive();
        const at = mark ? appearsAt[mark]() : Infinity;
        if (end.at < Math.min(at, clock + timeout)) { clock = end.at; throw fail(); }
        if (waitFailsAt < Math.min(at, clock + timeout)) { clock = waitFailsAt; throw new Error('Protocol error (DOM.resolveNode): Cannot find context with specified id'); }
        if (at <= clock + timeout) { clock = Math.max(clock, at); return; }
        clock += timeout;
        if (endAfterWait) end = { at: clock, crash: endAfterWait === 'crash' };
        throw Object.assign(new Error(`locator.waitFor: Timeout ${timeout}ms exceeded.`), { name: 'TimeoutError' });
      },
    };
    return loc;
  };
  const tab = {
    goto: async () => {},
    waitForTimeout: async ms => { alive(); clock += ms; },
    content: async () => { alive(); return html; },
    locator: sel => locator(sel),
    getByRole: () => ({ or: () => ({ count: async () => { alive(); return attached.log_in() && !dialog && !hidden ? 1 : 0; } }) }),
    isClosed: () => ended() && !end.crash,
    close: async () => {},
  };
  return { tab, waited: () => clock };
}
const inSessionTab = tab => ({ context: () => ({ newPage: async () => tab }) });

// The anonymous tab answers both the calendar and the find, by URL; the logged-in tab is for the booking
// window only, so watching must never navigate it.
function pages({ calendar = cal(), calendarStatus = 200, retryAfter = null, find = dinnerAt, findStatus = 200, findHeaders = {},
  findDay = null, findBody = null, loginButtons = 0, sessionHtml = '<html></html>', sessionHeader = true } = {}) {
  const calls = [];
  const watchPage = {
    url: () => 'https://resy.com/',
    goto: async u => { calls.push(['watch-goto', u]); },
    evaluate: async (_fn, arg) => {
      calls.push(['fetch', arg.url, arg.init]);
      const u = new URL(arg.url);
      if (u.pathname === '/4/find') {
        const day = findDay ?? u.searchParams.get('day');
        const text = findBody ?? JSON.stringify({ query: { day, party_size: 2 }, ...(typeof find === 'function' ? find(day) : find) });
        return { status: typeof findStatus === 'function' ? findStatus(day) : findStatus, text, ms: 4, retryAfter: findHeaders['retry-after'] ?? null };
      }
      return { status: calendarStatus, text: JSON.stringify(typeof calendar === 'function' ? calendar() : calendar), ms: 4, retryAfter };
    },
  };
  const session = sessionTab({ photoAt: loginButtons ? Infinity : 0, header: sessionHeader, html: sessionHtml });
  const page = {
    goto: async () => { throw new Error('logged-in tab used for watching'); },
    ...inSessionTab(session.tab),
    screenshot: async () => {},
  };
  return { calls, page, watchPage };
}
const finds = p => p.calls.filter(c => c[0] === 'fetch' && new URL(c[1]).pathname === '/4/find').map(c => new URL(c[1]).searchParams.get('day'));

// An open date on an unwanted weekday is never read.
test('listSlots reads the calendar and the open wanted days\' times anonymously, never in the logged-in tab', async () => {
  const p = pages({ calendar: cal(['2026-10-14', 'sold-out'], ['2026-10-17', 'available'], ['2026-10-19', 'available'], ['2026-11-12', 'sold-out']) });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target });
  const r = await a.listSlots({ dates: ['2026-10-13', '2026-10-17', '2026-10-19', '2026-11-12'], partySize: 2, wantDay: d => d !== '2026-10-19' });
  assert.equal(r.status, 'ok');
  assert.equal(r.horizon, '2026-11-12');
  assert.deepEqual(r.slots.map(s => `${s.date} ${s.time} ${s.partySize}`), ['2026-10-17 19:00 2']);
  assert.deepEqual(r.openDays, []);
  const fetches = p.calls.filter(c => c[0] === 'fetch');
  assert.deepEqual(fetches.map(f => new URL(f[1]).pathname), ['/4/venue/calendar', '/4/find']);
  assert.ok(fetches.every(f => f[2].credentials === 'omit'));
  assert.ok(fetches.every(f => /^ResyAPI api_key=/.test(f[2].headers.authorization)));
  assert.equal(new URL(fetches[1][1]).searchParams.get('day'), '2026-10-17');
});

test('at most three days get their times read in one check; the rest wait for their turn', async () => {
  const days = ['2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'];
  const p = pages({ calendar: cal(...days.map(d => [d, 'available'])) });
  const r = await createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target }).listSlots({ dates: days, partySize: 2 });
  assert.deepEqual(finds(p), ['2026-10-14', '2026-10-15', '2026-10-16']);
  assert.deepEqual([r.openDays, r.waiting], [[], ['2026-10-17', '2026-10-18']]);
});

test('a date read in the last 60 seconds is not read again; after that it is', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const p = pages({ calendar: cal(['2026-10-17', 'available']) });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  const q = { dates: ['2026-10-17'], partySize: 2 };
  await a.listSlots(q);
  t += 59_000;
  const again = await a.listSlots(q);
  assert.deepEqual(finds(p), ['2026-10-17']);
  assert.deepEqual(again.slots.map(s => s.time), ['19:00']); // the reading from 59 s ago
  t += 2_000;
  await a.listSlots(q);
  assert.deepEqual(finds(p), ['2026-10-17', '2026-10-17']);
});

// Listing one party size used to drop every reading of the other, since the clean-up of closed dates compared the keys
// with this size's only. With two sizes listed at every check nothing was kept from one check to the next: the minute's
// wait never held, and dates past the first three were never read, so a new release turned into a day link once two
// earlier dates were open as well (2026-12-12).
test('each party size keeps its readings while the other is listed', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const p = pages({ calendar: cal(['2026-10-17', 'available']) });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  const q = partySize => ({ dates: ['2026-10-17'], partySize });
  await a.listSlots(q(2));
  await a.listSlots(q(4));
  t += 13_000;
  const two = await a.listSlots(q(2));
  const four = await a.listSlots(q(4));
  assert.deepEqual(finds(p), ['2026-10-17', '2026-10-17']); // one read for each size; the next is a minute later
  assert.deepEqual([two, four].map(r => r.slots.map(s => `${s.time} ${s.partySize}`)), [['19:00 2'], ['19:00 4']]);
});

test('with two party sizes listed at every check, dates past the first three are read at the next check', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const days = ['2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'];
  const p = pages({ calendar: cal(...days.map(d => [d, 'available'])) });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  for (const partySize of [2, 4]) await a.listSlots({ dates: days, partySize });
  p.calls.length = 0;
  t += 13_000;
  const two = await a.listSlots({ dates: days, partySize: 2 });
  assert.deepEqual(finds(p), ['2026-10-17', '2026-10-18']);
  assert.deepEqual([two.openDays, two.slots.map(s => s.date)], [[], days]);
});

// The machine counts a linked table as missing only from a fresh reading, so listSlots says which dates it read now:
// the calendar's closed ones and those whose times it read in this call.
test('listSlots says which dates it read afresh: closed days and days whose times it read now', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const p = pages({ calendar: cal(['2026-10-14', 'sold-out'], ['2026-10-17', 'available'], ['2026-10-19', 'available']) });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  const q = { dates: ['2026-10-13', '2026-10-14', '2026-10-17', '2026-10-19'], partySize: 2, wantDay: d => d !== '2026-10-19' };
  assert.deepEqual((await a.listSlots(q)).fresh, ['2026-10-13', '2026-10-14', '2026-10-17']);
  t += 30_000;
  const again = await a.listSlots(q);
  assert.deepEqual(again.slots.map(s => s.date), ['2026-10-17']); // the reading from 30 s ago
  assert.deepEqual(again.fresh, ['2026-10-13', '2026-10-14']);
});

// A day open only for unwanted times (say, Saturday lunch) must not turn into a "times unknown" link every
// minute just because this check's reads went to other days.
test('a date over the read limit keeps its last reading instead of becoming a day link', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const days = ['2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'];
  const p = pages({ calendar: cal(...days.map(d => [d, 'available'])) });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  const first = await a.listSlots({ dates: days, partySize: 2 });
  assert.deepEqual([first.openDays, first.waiting], [[], ['2026-10-17', '2026-10-18']]);
  p.calls.length = 0;
  t += 61_000;
  const second = await a.listSlots({ dates: days, partySize: 2 });
  assert.deepEqual(finds(p), ['2026-10-17', '2026-10-18', '2026-10-14']);
  assert.deepEqual([second.openDays, second.waiting], [[], []]);
  assert.deepEqual(second.slots.map(s => s.date), days);
});

test('a newly open date is read before dates whose reading has only expired', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const three = ['2026-10-15', '2026-10-16', '2026-10-17'];
  let calendarNow = cal(...three.map(d => [d, 'available']));
  const p = pages({ calendar: () => calendarNow });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  await a.listSlots({ dates: [...three, '2026-11-13'], partySize: 2 });
  t += 61_000; // all three readings have expired, and the 10:00 release opened 11/13
  calendarNow = cal(...three.map(d => [d, 'available']), ['2026-11-13', 'available']);
  p.calls.length = 0;
  const r = await a.listSlots({ dates: [...three, '2026-11-13'], partySize: 2 });
  assert.deepEqual(finds(p), ['2026-11-13', '2026-10-15', '2026-10-16']);
  assert.deepEqual(r.openDays, []); // 10/17 keeps its last reading
});

// Resy may stop showing times on a network that asks for them very often, and most questions were about days that stayed open with the same
// times (2026-12-26). So the longer the times of a day stand still, the longer it waits, one minute at least and ten at most (2027-01-01).
const OPEN_DAY = '2026-10-17';
const START = Date.parse('2026-10-14T13:00:00Z');
const MIN = 60_000;
const tables = (...list) => ({ results: { venues: [{ slots: list.map(([time, type = 'Dining Room', token = 'rgs://x']) => ({ date: { start: `${OPEN_DAY} ${time}:00` }, config: { type, token } })) }] } });
// One check a minute of a day that stays open. says: Resy's answer at that minute. Answers the minutes at which the times were asked for.
async function minutesRead(until, says = () => tables(['19:00'])) {
  let minute = 0;
  const p = pages({ calendar: cal([OPEN_DAY, 'available']), find: () => says(minute) });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => START + minute * MIN });
  const read = [];
  for (; minute <= until; minute++) {
    const before = finds(p).length;
    await a.listSlots({ dates: [OPEN_DAY], partySize: 2 });
    if (finds(p).length > before) read.push(minute);
  }
  return read;
}
const QUIET = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 23, 26, 29, 33, 37, 42, 47, 53, 59, 66, 74, 83, 93, 103, 113];

test('a day whose times stay the same is read every minute at first, then less and less often, and every ten minutes in the end', async () => {
  assert.deepEqual(await minutesRead(122), QUIET);
});

test('the same times in another order, or with new booking tokens, have not changed', async () => {
  const two = [['19:00'], ['20:00', 'Bar']];
  assert.deepEqual(await minutesRead(122, minute => tables(...(minute % 2 ? two : two.toReversed()).map(([time, type]) => [time, type, `rgs://${minute}`]))), QUIET);
});

test('a day that Resy answers without times is asked for less and less often too', async () => {
  assert.deepEqual(await minutesRead(122, () => tables()), QUIET);
});

test('once the times of a day change, it is read every minute again', async () => {
  const before = [['19:00'], ['20:00']];
  const changes = { 'a time more': [['19:00'], ['20:00'], ['21:00']], 'a time less': [['20:00']], 'another seating': [['19:00', 'Bar'], ['20:00']], 'no times': [] };
  for (const [what, after] of Object.entries(changes)) {
    // Two hours after the first reading the times change. The day is looked at every ten minutes by then, so that is seen at 123.
    const read = await minutesRead(137, minute => tables(...(minute < 120 ? before : after)));
    assert.deepEqual(read, [...QUIET, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132, 133, 135, 137], what);
  }
});

test('in a fast window a day is read every minute, however long its times have stood still', async () => {
  let t = START;
  const p = pages({ calendar: cal([OPEN_DAY, 'available']) });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  for (; t < START + 125 * MIN; t += MIN) await a.listSlots({ dates: [OPEN_DAY], partySize: 2 });
  p.calls.length = 0;
  const fastUntil = t + 5 * MIN;
  for (; t < fastUntil; t += 15_000) await a.listSlots({ dates: [OPEN_DAY], partySize: 2, fastUntil });
  assert.equal(finds(p).length, 5);
});

// A restaurant with many open days, or several restaurants, would still ask very often. So all Resy restaurants together share 60 re-reads
// an hour, and those that nobody used are kept for an hour (2027-01-01).
const takeAll = (rereads, t) => {
  let n = 0;
  while (n < 1000 && rereads.take(t)) n += 1;
  return n;
};
test('there are 60 re-reads an hour: an hour\'s worth is kept, a part of one is none yet, and a clock set back takes none away', () => {
  const rereads = createRereads();
  assert.equal(takeAll(rereads, START), 60);
  assert.equal(takeAll(rereads, START + MIN / 2), 0);
  assert.equal(takeAll(rereads, START + 10 * MIN), 10);
  assert.equal(takeAll(rereads, START + 600 * MIN), 60);
  assert.equal(takeAll(rereads, START + 540 * MIN), 0);
  assert.equal(takeAll(rereads, START + 550 * MIN), 10);
});

test('no day waits longer while 20 re-reads or more are left; with 10 left each waits four times as long, and with 5 left 16 times', () => {
  const rereads = createRereads();
  const longer = [rereads.longer(START)]; // by how many were used
  for (let used = 1; used <= 55; used++) {
    rereads.take(START);
    longer.push(rereads.longer(START));
  }
  assert.deepEqual(longer.slice(0, 41), Array(41).fill(1));
  assert.ok(longer[41] > 1);
  assert.deepEqual([longer[50], longer[55]], [4, 16]);
});

test('when re-reads are short, every day waits that many times longer, also one whose times have just changed', async () => {
  for (const [quiet, waits] of [[0, [1, 4, 16]], [30, [4, 14, 54]], [120, [10, 40, 160]]]) { // how long its times had stood still, in minutes
    const waited = [];
    for (const times of [1, 4, 16]) {
      let t = START;
      let longer = 1;
      const p = pages({ calendar: cal([OPEN_DAY, 'available']) });
      const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t, rereads: { longer: () => longer, take: () => true } });
      const reads = async () => {
        const before = finds(p).length;
        await a.listSlots({ dates: [OPEN_DAY], partySize: 2 });
        return finds(p).length > before;
      };
      await reads();
      t += quiet * MIN;
      if (quiet) assert.equal(await reads(), true);
      longer = times;
      let minutes = 0;
      do {
        minutes += 1;
        t += MIN;
      } while (!await reads() && minutes < 300);
      waited.push(minutes);
    }
    assert.deepEqual(waited, waits, `${quiet} minutes`);
  }
});

test('each find for a day read before uses up a re-read, also when Resy shows no times or does not answer; the others use none', async () => {
  let t = START;
  let used = 0;
  let findStatus = 200;
  const p = pages({ calendar: cal([OPEN_DAY, 'available']), find: () => findOf(), findStatus: () => findStatus });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t,
    rereads: { longer: () => 1, take: () => { used += 1; return true; } } });
  const check = async (fastMs = 0) => {
    const before = [finds(p).length, used];
    await a.listSlots({ dates: [OPEN_DAY], partySize: 2, fastUntil: fastMs && t + fastMs });
    t += MIN;
    return [finds(p).length - before[0], used - before[1]];
  };
  assert.deepEqual(await check(), [1, 0]); // the first reading
  assert.deepEqual(await check(), [1, 1]);
  assert.deepEqual(await check(5 * MIN), [1, 0]); // a fast window
  findStatus = 500;
  for (let i = 0; i < 3; i++) assert.deepEqual(await check(), [1, 1]);
  assert.deepEqual(await check(), [0, 0]); // the finds are paused now
});

// Times that are new at every look, so that each day wants to be read at every check.
let looks = 0;
const restless = day => {
  const minutes = looks++ % 300;
  return findOf(`${day} ${18 + Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:00`);
};
const daysFrom = (first, count) => Array.from({ length: count }, (_, i) => addDays(first, i));
const watching = ({ rereads, days, every = 1, sizes = [2], find = dinnerAt, now }) => {
  const p = pages({ calendar: cal(...days.map(d => [d, 'available'])), find });
  const adapter = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now, rereads });
  return { p, every, check: async () => { for (const partySize of sizes) await adapter.listSlots({ dates: days, partySize }); } };
};

test('the restaurants that share the re-reads read their days again 60 times an hour together', async () => {
  let t = START;
  const rereads = createRereads();
  const two = ['2026-10-14', '2026-10-21'].map(first => watching({ rereads, days: daysFrom(first, 3), find: restless, now: () => t }));
  for (; t <= START + 300 * MIN; t += MIN) for (const r of two) await r.check();
  const again = two.reduce((n, r) => n + finds(r.p).length, 0) - 6; // without the first reading of each day
  assert.ok(again >= 300 && again <= 360, `${again} in five hours`); // 60 were there at the start, and 300 came
});

test('with no re-read left, a day that was never read is still asked for, and so is every day in a fast window', async () => {
  let t = START;
  const rereads = createRereads();
  const three = daysFrom('2026-10-15', 3);
  let open = three;
  const p = pages({ calendar: () => cal(...open.map(d => [d, 'available'])) });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t, rereads });
  const check = async opts => {
    p.calls.length = 0;
    const r = await a.listSlots({ dates: [...three, '2026-11-13'], partySize: 2, ...opts });
    return [finds(p), r.slots.map(s => s.date), r.openDays, r.waiting];
  };
  await check();
  t += MIN;
  takeAll(rereads, t);
  assert.deepEqual(await check(), [[], three, [], []]); // the last readings stand
  open = [...three, '2026-11-13'];
  assert.deepEqual(await check(), [['2026-11-13'], open, [], []]);
  assert.deepEqual(await check({ fastUntil: t + MIN }), [three, open, [], []]);
});

// Were they to go to whoever asks first, the second party size of a restaurant would hardly ever get a re-read, and neither would a
// restaurant that is checked every ten minutes beside one that is checked every minute. So when they run short, every day waits longer.
test('when re-reads are short, the days of each party size and each restaurant are still read again', async () => {
  let t = START;
  const rereads = createRereads();
  const often = watching({ rereads, days: daysFrom('2026-10-14', 10), sizes: [2, 4], now: () => t });
  const seldom = watching({ rereads, days: daysFrom('2026-10-14', 3), every: 10, now: () => t });
  const last = new Map();
  let longest = 0;
  for (let minute = 0; minute <= 720; minute++, t += MIN) {
    for (const r of [often, seldom]) {
      if (minute % r.every) continue;
      r.p.calls.length = 0;
      await r.check();
      for (const [, url] of r.p.calls.filter(c => c[0] === 'fetch' && c[1].includes('/4/find'))) {
        const q = new URL(url).searchParams;
        const key = `${r.every} ${q.get('party_size')} ${q.get('day')}`;
        longest = Math.max(longest, minute - (last.get(key) ?? minute));
        last.set(key, minute);
      }
    }
  }
  assert.equal(last.size, 23);
  for (const minute of last.values()) longest = Math.max(longest, 720 - minute);
  assert.ok(longest <= 60, `one day was not read for ${longest} minutes`);
});

// Only the answer for the asked day counts, and "open but no times" is a link.
test('a find answer for another day is not taken as the asked day\'s times', async () => {
  const p = pages({ calendar: cal(['2026-10-17', 'available']), findDay: '2026-10-18' });
  const r = await createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target }).listSlots({ dates: ['2026-10-17'], partySize: 2 });
  assert.deepEqual(finds(p), ['2026-10-17']);
  assert.deepEqual([r.slots, r.openDays], [[], ['2026-10-17']]);
});

// Resy names the evening of a table apart from its start (shift.day), so one after midnight can stand under the evening before.
test('a table after midnight is taken with the evening it stands under, and no other date is', async () => {
  const next = date => new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
  const late = date => findOf(`${date} 23:30:00`, `${next(date)} 00:15:00`, `${next(date)} 06:00:00`, `${next(date)} 19:00:00`);
  const p = pages({ calendar: cal(['2026-10-21', 'available'], ['2026-10-22', 'available']), find: late });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target });
  const r = await a.listSlots({ dates: ['2026-10-21', '2026-10-22'], partySize: 2 });
  assert.deepEqual(r.slots.map(s => [s.date, s.time, s.day]), [['2026-10-21', '23:30', undefined], ['2026-10-22', '00:15', '2026-10-21'], ['2026-10-22', '23:30', undefined], ['2026-10-23', '00:15', '2026-10-22']]);
  assert.deepEqual(r.openDays, []);
  // Its link opens the day that shows it.
  assert.deepEqual(r.slots.map(s => new URL(a.slotLink(s)).searchParams.get('date')), ['2026-10-21', '2026-10-21', '2026-10-22', '2026-10-22']);
});

test('a date the calendar calls open but whose find shows no times becomes an open day', async () => {
  const p = pages({ calendar: cal(['2026-10-17', 'available']), find: () => findOf() });
  const r = await createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target }).listSlots({ dates: ['2026-10-17'], partySize: 2 });
  assert.deepEqual(finds(p), ['2026-10-17']);
  assert.deepEqual([r.slots, r.openDays], [[], ['2026-10-17']]);
});

test('a 429 on the find backs off with its retry-after', async () => {
  const p = pages({ calendar: cal(['2026-10-17', 'available'], ['2026-10-18', 'available']), findStatus: 429, findHeaders: { 'retry-after': '120' } });
  const r = await createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target }).listSlots({ dates: ['2026-10-17', '2026-10-18'], partySize: 2 });
  assert.deepEqual([r.status, r.httpStatus, r.retryAfterSec], ['rate_limited', 429, 120]);
  assert.deepEqual(finds(p), ['2026-10-17']); // stops at the first refusal
});

test('a blocked find page stops the check as a challenge', async () => {
  const p = pages({ calendar: cal(['2026-10-17', 'available']), findStatus: 403, findBody: '<html>Request unsuccessful. Incapsula incident ID: 1-2</html>' });
  const r = await createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target }).listSlots({ dates: ['2026-10-17'], partySize: 2 });
  assert.deepEqual([r.status, r.httpStatus], ['challenge', 403]);
});

// A find that Resy does not answer, or answers without times, leaves the last reading standing; the calendar closing the
// date still drops it. Before, one date was linked as "times unknown" three times in seven minutes (2026-12-09).
test('a find without an answer keeps the date\'s last reading instead of making it an open day', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  let findStatus = 200;
  const p = pages({ calendar: cal(['2026-10-17', 'available']), findStatus: () => findStatus });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  const q = { dates: ['2026-10-17'], partySize: 2 };
  await a.listSlots(q);
  t += 61_000;
  findStatus = 0; // no answer: in the page, a CORS error has no status
  const r = await a.listSlots(q);
  assert.deepEqual(finds(p), ['2026-10-17', '2026-10-17']);
  assert.deepEqual([r.slots.map(s => s.time), r.openDays, r.fresh], [['19:00'], [], []]);
});

// The machine links a day of unknown times only after three checks in a row, so a date whose find was not answered is
// read at the next check, not a minute later.
test('a date whose find was not answered is read again at the next check', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const statuses = [0, 200];
  let n = 0;
  const p = pages({ calendar: cal(['2026-10-17', 'available']), findStatus: () => statuses[n++] ?? 200 });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  const q = { dates: ['2026-10-17'], partySize: 2 };
  assert.deepEqual((await a.listSlots(q)).openDays, ['2026-10-17']);
  t += 4_000;
  const r = await a.listSlots(q);
  assert.deepEqual(finds(p), ['2026-10-17', '2026-10-17']);
  assert.deepEqual([r.slots.map(s => s.time), r.openDays, r.fresh], [['19:00'], [], ['2026-10-17']]);
});

// A find Resy answered without times is not sent again for a minute: the calendar can call a day open that has no
// table for this party size.
test('a find answered without times waits a minute before the next one', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const p = pages({ calendar: cal(['2026-10-17', 'available']), find: () => findOf() });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  const q = { dates: ['2026-10-17'], partySize: 2 };
  await a.listSlots(q);
  t += 4_000;
  await a.listSlots(q);
  assert.deepEqual(finds(p), ['2026-10-17']);
  t += 57_000;
  await a.listSlots(q);
  assert.deepEqual(finds(p), ['2026-10-17', '2026-10-17']);
});

test('a find that answers without times keeps the date\'s last reading', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  let empty = false;
  const p = pages({ calendar: cal(['2026-10-17', 'available']), find: day => (empty ? findOf() : dinnerAt(day)) });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  const q = { dates: ['2026-10-17'], partySize: 2 };
  await a.listSlots(q);
  t += 61_000;
  empty = true;
  const r = await a.listSlots(q);
  assert.deepEqual([r.slots.map(s => s.time), r.openDays], [['19:00'], []]);
});

// Resy does not answer every find. Three in a row without an answer stop the finds for 10 minutes, and after that it
// takes three in a row again (2026-12-12).
test('three finds in a row without an answer stop the finds for 10 minutes; after that it takes three again', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const logged = [];
  const days = ['2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'];
  const p = pages({ calendar: cal(...days.map(d => [d, 'available'])), findStatus: 0 });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t, log: e => logged.push(e) });
  const first = await a.listSlots({ dates: days, partySize: 2 });
  assert.deepEqual(finds(p), days.slice(0, 3));
  assert.deepEqual(first.openDays, days);
  assert.deepEqual(logged.filter(e => e.kind === 'resy_find_paused').map(e => e.until), ['2026-10-14T13:10:00.000Z']);
  t += 61_000;
  const other = await a.listSlots({ dates: days, partySize: 4 }); // another party size is paused too
  assert.equal(finds(p).length, 3);
  assert.deepEqual(other.openDays, days);
  t += 9 * 60_000; // 13:10:01
  await a.listSlots({ dates: days, partySize: 2 });
  assert.equal(finds(p).length, 6);
  assert.deepEqual(logged.filter(e => e.kind === 'resy_find_paused').map(e => e.until), ['2026-10-14T13:10:00.000Z', '2026-10-14T13:20:01.000Z']);
  t += 5 * 60_000;
  await a.listSlots({ dates: days, partySize: 2 });
  assert.equal(finds(p).length, 6);
});

// Were the count to stand at three after a pause, the next find without an answer would stop the finds again at once. A
// date that is never answered comes first every time (it has no reading to sort it back), and the other dates would
// never be read again.
test('after a pause one date that is never answered does not stop the other dates', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const logged = [];
  const days = ['2026-10-15', '2026-10-16', '2026-10-17'];
  let noneAnswered = true;
  const p = pages({ calendar: cal(...days.map(d => [d, 'available'])), findStatus: day => (noneAnswered || day === days[0] ? 0 : 200) });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t, log: e => logged.push(e) });
  const q = { dates: days, partySize: 2 };
  await a.listSlots(q); // three without an answer: no finds until 13:10
  noneAnswered = false;
  t += 10 * 60_000 + 1_000;
  const r = await a.listSlots(q);
  assert.deepEqual(finds(p).slice(3), days); // 10/15 without an answer once more, then 10/16 and 10/17 read
  assert.deepEqual(r.openDays, [days[0]]);
  assert.equal(logged.filter(e => e.kind === 'resy_find_paused').length, 1);
});

// The 10-minute pause would outlast a whole release window (08:58-09:05), so the finds of a fast window are not paused,
// nor held by a pause that began in slow watching. A 429 or a block page still ends the check and starts the rest.
test('finds without an answer inside a fast window do not pause the finds', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const logged = [];
  const days = ['2026-10-15', '2026-10-16', '2026-10-17'];
  const p = pages({ calendar: cal(...days.map(d => [d, 'available'])), findStatus: 0 });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t, log: e => logged.push(e) });
  const fast = () => ({ dates: days, partySize: 2, fastUntil: t + 5 * 60_000 });
  await a.listSlots(fast());
  t += 13_000;
  const r = await a.listSlots(fast());
  assert.deepEqual(finds(p), [...days, ...days]);
  assert.deepEqual(r.openDays, days);
  assert.equal(logged.filter(e => e.kind === 'resy_find_paused').length, 0);
});

// Counted inside the window, they would stop the finds at the first one without an answer after it, before any other
// date was read.
test('finds without an answer inside a fast window do not count toward a pause after it', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const logged = [];
  const days = ['2026-10-15', '2026-10-16', '2026-10-17'];
  const p = pages({ calendar: cal(...days.map(d => [d, 'available'])), findStatus: 0 });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t, log: e => logged.push(e) });
  await a.listSlots({ dates: days, partySize: 2, fastUntil: t + 60_000 }); // three without an answer in the window
  t += 2 * 60_000; // the window is over
  await a.listSlots({ dates: [days[0]], partySize: 2 }); // one in slow watching
  assert.equal(finds(p).length, 4);
  assert.equal(logged.filter(e => e.kind === 'resy_find_paused').length, 0);
});

test('a pause started in slow watching does not hold the finds of a fast window', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  let findStatus = 0;
  const days = ['2026-10-15', '2026-10-16', '2026-10-17'];
  const p = pages({ calendar: cal(...days.map(d => [d, 'available'])), findStatus: () => findStatus });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  await a.listSlots({ dates: days, partySize: 2, fastUntil: 0 }); // three without an answer: no finds until 13:10
  findStatus = 200;
  t += 2 * 60_000; // 13:02, a release window opens
  const r = await a.listSlots({ dates: days, partySize: 2, fastUntil: t + 7 * 60_000 });
  assert.deepEqual(finds(p).slice(3), days);
  assert.deepEqual([r.openDays, r.slots.map(s => s.date)], [[], days]);
});

// Each find that Resy answers sends its day to the back, so a day that was not reached gets its turn. Without an answer the same days
// come first again and again, and the ones behind them would wait for good: their times are as unknown as those of the days that were
// asked for. How the finds fail makes no difference, nor whether a pause of the finds or a fast window is on.
test('a day that was not reached waits for its turn only while Resy answers finds', async () => {
  const days = ['2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'];
  const [a, b, c, ...behind] = days;
  const failing = {
    'no status': () => 0,
    'HTTP 500': () => 500,
    'the page hangs': () => { throw new Error('page.evaluate: Timeout 30000ms exceeded.'); },
  };
  for (const [how, findStatus] of Object.entries(failing)) {
    for (const window of [0, 5 * 60_000]) {
      const what = `${how}, ${window ? 'in a fast window' : 'in slow watching'}`;
      let t = Date.parse('2026-10-14T13:00:00Z');
      let answered = [];
      const p = pages({ calendar: cal(...days.map(d => [d, 'available'])), findStatus: day => (answered.includes(day) ? 200 : findStatus()) });
      const adapter = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
      const check = async () => {
        const r = await adapter.listSlots({ dates: days, partySize: 2, fastUntil: window && t + window });
        t += 13_000;
        return [r.openDays, r.waiting];
      };
      assert.deepEqual(await check(), [days, []], what);
      assert.deepEqual(await check(), [days, []], `${what}, the check after`);
      t += 10 * 60_000; // a pause of the finds is over
      answered = [b];
      assert.deepEqual(await check(), [[a, c], behind], `${what}, but for one day`);
      answered = days;
      assert.deepEqual(await check(), [[], [behind[1]]], `${what}, until now`);
      assert.deepEqual(await check(), [[], []], `${what}, and everything is read`);
    }
  }
});

// Of the open days without their times, listSlots names those that Resy gave no answer about, once it has left three finds in a row
// without one: another try is as unlikely to be answered, so the machine does not wait for one.
test('listSlots names the open days that Resy gave no answer about once three finds in a row had none', async () => {
  const days = ['2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'];
  const [a, b, c, ...behind] = days;
  for (const refused of [0, 500]) {
    for (const window of [0, 5 * 60_000]) {
      let t = Date.parse('2026-10-14T13:00:00Z');
      let answers = () => refused;
      let empty = [];
      const p = pages({ calendar: cal(...days.map(d => [d, 'available'])), findStatus: day => answers(day),
        find: day => (empty.includes(day) ? findOf() : dinnerAt(day)) });
      const adapter = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
      const check = async () => {
        const r = await adapter.listSlots({ dates: days, partySize: 2, fastUntil: window && t + window });
        t += 13_000;
        return [r.openDays, r.unanswered];
      };
      assert.deepEqual(await check(), [days, days]); // asked for in vain, and behind those
      assert.deepEqual(await check(), [days, days]); // also while the finds are paused
      t += 10 * 60_000;
      answers = day => (day === b ? 200 : refused);
      assert.deepEqual(await check(), [[a, c], []]); // Resy answers again, so the next check most likely reads the two
      answers = () => 200;
      empty = behind;
      assert.deepEqual((await check())[1], []);
      assert.deepEqual(await check(), [behind, []]); // answered, but without times
    }
  }
});

// One find in a few thousand fails on a good network. The day got its link at once, with the advice to turn off Wi-Fi, and the table
// itself at the next check.
test('one find that fails among answered ones names no day', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const days = ['2026-10-14', '2026-10-15'];
  let fails = days;
  const p = pages({ calendar: cal(...days.map(d => [d, 'available'])), findStatus: day => (fails.includes(day) ? 500 : 200) });
  const adapter = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  const check = async () => {
    const r = await adapter.listSlots({ dates: days, partySize: 2 });
    t += 61_000;
    return [r.openDays, r.unanswered];
  };
  assert.deepEqual(await check(), [days, []]); // two in a row
  fails = ['2026-10-15'];
  assert.deepEqual(await check(), [['2026-10-15'], []]); // an answer, and one
  assert.deepEqual(await check(), [['2026-10-15'], []]); // it is asked for first, then the other is read again
  fails = [];
  assert.deepEqual(await check(), [[], []]);
});

// A tab that is gone, or a page that hangs, says nothing about Resy, not even hours after Resy left three finds without an answer.
test('a page that never answers names no day', async () => {
  for (const before of [0, 3]) {
    let t = Date.parse('2026-10-14T13:00:00Z');
    let hangs = true;
    const p = pages({ calendar: cal(['2026-10-14', 'available']), findStatus: () => { if (hangs) throw new Error('page.evaluate: Timeout 30000ms exceeded.'); return 0; } });
    const adapter = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t, silence: { finds: before } });
    const check = async () => {
      const r = await adapter.listSlots({ dates: ['2026-10-14'], partySize: 2 });
      t += 13_000;
      return [r.openDays, r.unanswered];
    };
    for (let i = 0; i < 5; i++) assert.deepEqual(await check(), [['2026-10-14'], []]);
    hangs = false;
    assert.deepEqual(await check(), [['2026-10-14'], before ? ['2026-10-14'] : []]);
  }
});

// Resy refuses a network and not a restaurant. So the first day that opens at one is told at once when the others have met only silence.
test('finds without an answer count for all the restaurants that share the count', async () => {
  const silence = { finds: 0 };
  let status = 0;
  const one = shared => {
    const p = pages({ calendar: cal(['2026-10-17', 'available']), findStatus: () => status });
    const adapter = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, ...(shared ? { silence } : {}) });
    return async () => (await adapter.listSlots({ dates: ['2026-10-17'], partySize: 2 })).unanswered;
  };
  const [first, second, alone] = [one(true), one(true), one(false)];
  assert.deepEqual([await first(), await first(), await second()], [[], [], ['2026-10-17']]);
  assert.deepEqual([await alone(), await alone()], [[], []]);
  status = 200;
  await first();
  status = 0;
  assert.deepEqual(await second(), []);
});

// Other restaurants ask at the same time, so their finds can fail between two finds of one check.
test('a check in which Resy answered a find names no day, whatever the other restaurants met meanwhile', async () => {
  const silence = { finds: 0 };
  const days = ['2026-10-14', '2026-10-15'];
  const p = pages({ calendar: cal(...days.map(d => [d, 'available'])), findStatus: day => {
    if (day === days[0]) return 200;
    silence.finds += 3;
    return 500;
  } });
  const adapter = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, silence });
  const r = await adapter.listSlots({ dates: days, partySize: 2 });
  assert.deepEqual([r.slots.map(s => s.date), r.openDays, r.unanswered], [[days[0]], [days[1]], []]);
});

// One that was answered without times a moment ago is not asked for again yet, and what Resy said of it stands.
test('a day answered without times is not one without an answer, whatever becomes of the others', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const [empty, refused] = ['2026-10-14', '2026-10-15'];
  const p = pages({ calendar: cal([empty, 'available'], [refused, 'available']), findStatus: day => (day === empty ? 200 : 0), find: () => findOf() });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  for (const unanswered of [[], [], [refused], [refused]]) { // the last with the finds paused
    const r = await a.listSlots({ dates: [empty, refused], partySize: 2 });
    assert.deepEqual([r.openDays, r.unanswered], [[empty, refused], unanswered]);
    t += 13_000;
  }
  assert.deepEqual(finds(p), [empty, refused, refused, refused]);
});

// A day whose find was answered without times was read, and nothing could be made of it. So it does not wait.
test('a day answered without times is an open day, and the ones behind it wait', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const days = ['2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'];
  const p = pages({ calendar: cal(...days.map(d => [d, 'available'])), find: () => findOf() });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  const first = await a.listSlots({ dates: days, partySize: 2 });
  assert.deepEqual([first.openDays, first.waiting], [days.slice(0, 3), days.slice(3)]);
  t += 13_000;
  const second = await a.listSlots({ dates: days, partySize: 2 });
  assert.deepEqual([second.openDays, second.waiting], [days, []]);
});

// Its reading went when it closed, so it is one that was never read: it waits if three others are before it, and is an open day only
// if its own find fails, or if none is answered.
test('a day that closed and opens again waits for its turn like a new one', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const days = ['2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17'];
  const last = days[3];
  let open = [last];
  let findStatus = 0;
  const p = pages({ calendar: () => cal(...days.map(d => [d, open.includes(d) ? 'available' : 'sold-out'])), findStatus: () => findStatus });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  const check = async () => {
    const r = await a.listSlots({ dates: days, partySize: 2 });
    t += 61_000;
    return [r.openDays, r.waiting, r.slots.map(s => s.date)];
  };
  assert.deepEqual(await check(), [[last], [], []]); // refused, and then read
  findStatus = 200;
  assert.deepEqual(await check(), [[], [], [last]]);
  open = [];
  assert.deepEqual(await check(), [[], [], []]);
  open = days;
  assert.deepEqual(await check(), [[], [last], days.slice(0, 3)]);
  assert.deepEqual(await check(), [[], [], days]);
});

// The adapter together with the machine, which tells the person of a day at once while Resy gives no answer about its times, three days
// a check, and of one that waited for its turn for too long. Three days are read at each check, so of 28 open days the last one comes round at the
// tenth. findStatus and open: Resy's answer to a find, and whether a day has tables, by the check (from 1) and the day (from 0).
// Answers how many days each check told: those whose times could not be read, and those whose table came with its time. first: the
// check that told each day first.
async function toldOf(count, { findStatus = () => 200, open = () => true, fast = false, checks = 16 } = {}) {
  const lilia = newRestaurant({ platform: 'resy', name: 'Lilia', resy: { venueId: 418, slug: 'lilia', location: 'new-york-ny' } }, new Set());
  const schedule = { ...lilia.schedule, fastWindows: fast ? [{ start: '09:00', end: '09:15' }] : [] };
  const store = createStore(seededDir('ts-days-', { version: 2, pauses: [], restaurants: [{ ...lilia, enabled: true, daysAhead: 45, schedule }] })).forRestaurant('lilia');
  let t = Date.parse('2026-10-14T13:00:00Z'); // 09:00 in New York
  const days = Array.from({ length: count }, (_, i) => addDays('2026-10-14', i));
  const told = { unread: [], timed: [], first: Array(count).fill(null) };
  const check = () => told.unread.length;
  const p = pages({ calendar: () => cal(...days.map((d, i) => [d, open(check(), i) ? 'available' : 'sold-out'])), findStatus: d => findStatus(check(), days.indexOf(d)) });
  const adapter = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t });
  const send = async (_kind, text) => {
    told[/couldn't read the times/.test(text) ? 'unread' : 'timed'][check() - 1] += 1;
    told.first[days.findIndex(d => text.includes(`${fmtDate(d)}.`) || text.includes(`${fmtDate(d)} 7:00 PM`))] ??= check();
    return {};
  };
  const machine = createMachine({ adapter, store, notifier: { send }, now: () => new Date(t), rand: () => 0.5 });
  for (let i = 0; i < checks; i++) {
    told.unread.push(0);
    told.timed.push(0);
    t += (await machine.tick()).delayMs;
  }
  assert.equal(finds(p).length, 3 * checks);
  return told;
}
const none = n => Array(n).fill(0);
const threeByThree = [...Array(9).fill(3), 1];
const counts = ({ unread, timed }) => ({ unread, timed });

test('open days whose finds are all answered: each table is told once with its time, and no day as one that could not be read', async () => {
  assert.deepEqual(counts(await toldOf(28)), { unread: none(16), timed: [...threeByThree, ...none(6)] });
  // The most there can be: today and the 45 days that a restaurant can look ahead.
  assert.deepEqual(counts(await toldOf(46, { checks: 20 })), { unread: none(20), timed: [...Array(15).fill(3), 1, ...none(4)] });
});

test('28 open days on a network where Resy answers no find: they are told from the first check on, three at a time and the nearest first', async () => {
  for (const status of [0, 500]) {
    for (const fast of [false, true]) {
      const told = await toldOf(28, { findStatus: () => status, fast });
      assert.deepEqual(counts(told), { unread: [...threeByThree, ...none(6)], timed: none(16) });
      assert.deepEqual(told.first, Array.from({ length: 28 }, (_, i) => Math.floor(i / 3) + 1));
    }
  }
});

test('28 open days on a network that comes back: from then on each day is told with its time, and no other as one that could not be read', async () => {
  const backAfter = n => toldOf(28, { findStatus: check => (check <= n ? 0 : 200) });
  assert.deepEqual(counts(await backAfter(1)), { unread: [3, ...none(15)], timed: [0, ...threeByThree, ...none(5)] });
  assert.deepEqual(counts(await backAfter(5)), { unread: [3, 3, 3, 3, 3, ...none(11)], timed: [...none(5), ...threeByThree, 0] });
});

test('28 open days where one find in five fails: each day is told once, with its time', async () => {
  for (const fast of [false, true]) {
    let asked = 0;
    const { unread, timed, first } = await toldOf(28, { findStatus: () => (asked++ % 5 === 4 ? 500 : 200), fast });
    assert.deepEqual([unread, timed.reduce((a, b) => a + b), first.includes(null)], [none(16), 28, false]);
  }
});

// The days before it can keep a day from its turn for good: some that Resy never answers for come first at every check, and so do
// those that close and open again. More than 16 checks is longer than a pass over all the days there can be.
test('a day that does not get its turn is told without its times at the seventeenth check, or once a later one has a link left', async () => {
  const refused = day => day < 2; // they leave one find of three for the 28 others
  const two = await toldOf(30, { findStatus: (_, day) => (refused(day) ? 500 : 200), checks: 30 });
  // Each check tells one table with its time, which leaves two of its three links for the days that waited for too long.
  assert.deepEqual(counts(two), { unread: [0, 0, 2, ...none(13), 2, 2, 2, 2, 2, 1, ...none(8)], timed: [...Array(28).fill(1), 0, 0] });
  // At every check a third of the days is closed, and the third that was closed before is open again. The seventeenth tells three tables.
  const stays = day => [6, 13, 20, 26, 27].includes(day);
  const flicker = await toldOf(28, { open: (check, day) => stays(day) || (check + day) % 3 !== 0, checks: 40 });
  assert.deepEqual(flicker.first.filter((check, day) => stays(day) && (check === null || check > 18)), []);
});

test('a find Resy answers starts the count again', async () => {
  let t = Date.parse('2026-10-14T13:00:00Z');
  const statuses = [0, 0, 200, 0, 0, 0];
  let n = 0;
  const logged = [];
  const p = pages({ calendar: cal(['2026-10-17', 'available']), findStatus: () => statuses[n++] ?? 0 });
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, now: () => t, log: e => logged.push(e) });
  const q = { dates: ['2026-10-17'], partySize: 2 };
  for (let i = 0; i < 5; i++) { await a.listSlots(q); t += 61_000; }
  assert.equal(logged.filter(e => e.kind === 'resy_find_paused').length, 0);
  await a.listSlots(q);
  t += 61_000;
  await a.listSlots(q);
  assert.equal(finds(p).length, 6);
  assert.equal(logged.filter(e => e.kind === 'resy_find_paused').length, 1);
});

test('a find that fails becomes an open day and is logged', async () => {
  const logged = [];
  const p = pages({ calendar: cal(['2026-10-17', 'available']), findStatus: 500 });
  const r = await createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target, log: e => logged.push(e) })
    .listSlots({ dates: ['2026-10-17'], partySize: 2 });
  assert.deepEqual(r.openDays, ['2026-10-17']);
  assert.deepEqual(logged, [{ kind: 'resy_find_failed', status: 500, date: '2026-10-17' }]);
});

test('a 429 on the calendar carries its retry-after and reads no times', async () => {
  const p = pages({ calendarStatus: 429, retryAfter: '120' });
  const r = await createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target }).listSlots({ dates: ['2026-10-17'], partySize: 2 });
  assert.deepEqual([r.status, r.httpStatus, r.retryAfterSec], ['rate_limited', 429, 120]);
  assert.deepEqual(finds(p), []);
});

test('checkSession: a Log in control means logged out', async () => {
  const out = pages({ loginButtons: 1 });
  assert.equal(await createResyAdapter({ page: out.page, watchPage: out.watchPage, getTarget: target }).checkSession(), 'logged_out');
  const inn = pages({ loginButtons: 0 });
  assert.equal(await createResyAdapter({ page: inn.page, watchPage: inn.watchPage, getTarget: target }).checkSession(), 'ok');
});

// Every normal resy.com page loads the Imperva script and reCAPTCHA (seen live 2026-10-14). Read as a puzzle, they
// paused the restaurant at every 6-hourly session check. The page is read only when the profile photo never came,
// so the normal page here is a logged-out one.
test('checkSession: the Imperva and reCAPTCHA scripts of a normal page are not a challenge; a block page is', async () => {
  const normal = '<script src="/_Incapsula_Resource?SWJIYLWA=0123456789abcdef0123456789abcdef"></script>'
    + '<script src="https://www.google.com/recaptcha/api.js?render=explicit" async defer></script>';
  const out = pages({ sessionHtml: normal, loginButtons: 1 });
  assert.equal(await createResyAdapter({ page: out.page, watchPage: out.watchPage, getTarget: target }).checkSession(), 'logged_out');
  const blocked = pages({ sessionHtml: '<html><title>Pardon Our Interruption</title></html>', sessionHeader: false });
  assert.equal(await createResyAdapter({ page: blocked.page, watchPage: blocked.watchPage, getTarget: target }).checkSession(), 'challenge');
});

// As measured in a logged-in window, resy.com shows "Log in" until it has refreshed the login and loaded the
// user (GET /2/user), and only then the profile photo: 4.0 s after the page loaded on a good network, 12.7 s
// with the network slowed. Read at 4 s, the header would give a false logout whenever Resy answers slowly, as
// it can right after a wake-up or a restart.
test('checkSession waits for Resy to load the user: "Log in" that gives way to the profile photo is a session', async () => {
  for (const photoAt of [4_012, 12_700]) {
    const s = sessionTab({ photoAt });
    assert.equal(await createResyAdapter({ page: inSessionTab(s.tab), getTarget: target }).checkSession(), 'ok', `profile photo at ${photoAt} ms`);
  }
});

// Playwright's newPage brings the bot Chrome in front of the app the user is in. The bot hands the adapter newTab,
// which opens the session check's tab in the background.
test('checkSession opens its tab through newTab when the bot gives one', async () => {
  const s = sessionTab({ photoAt: 0 });
  let closed = 0;
  s.tab.close = async () => { closed++; };
  const page = { context: () => ({ newPage: async () => { throw new Error('Playwright newPage brings the bot Chrome to the front'); } }) };
  assert.equal(await createResyAdapter({ page, getTarget: target, newTab: async () => s.tab }).checkSession(), 'ok');
  assert.equal(closed, 1);
});

// Logged out, a fresh visitor gets Resy's privacy-policy dialog (seen 2026-12-06), which hides "Log in" from
// role queries; and "Log in" counts only once Resy has had longer than its slowest measured load.
test('checkSession: "Log in" still there once Resy had its time is a logout, also behind the privacy-policy dialog', async () => {
  const s = sessionTab({ photoAt: Infinity, dialog: true });
  assert.equal(await createResyAdapter({ page: inSessionTab(s.tab), getTarget: target }).checkSession(), 'logged_out');
  assert.ok(s.waited() >= 12_700, `decided after ${s.waited()} ms`);
});

// Once Resy has had its time and no profile photo came, any "Log in" is a logout, also one a collapsed header
// hides. The two never show together, and the photo is found wherever it is.
test('checkSession: a hidden "Log in" and no profile photo once Resy had its time is a logout', async () => {
  const s = sessionTab({ photoAt: Infinity, hidden: true });
  assert.equal(await createResyAdapter({ page: inSessionTab(s.tab), getTarget: target }).checkSession(), 'logged_out');
});

// "Log in" is also found by its role and name, as before the test ids were used, so a logout is still seen if
// Resy renames them.
test('checkSession: a "Log in" without its test id is still a logout', async () => {
  const s = sessionTab({ photoAt: Infinity, testIds: false });
  assert.equal(await createResyAdapter({ page: inSessionTab(s.tab), getTarget: target }).checkSession(), 'logged_out');
});

// The check tab opens in the normal window, where the login alert sends the user, and it may be closed there (or
// crash) while it waits for Resy. That is no answer, never a session: the tick fails and the next one checks
// again.
test('checkSession: a check tab that closes or crashes before Resy has answered is an error, not a session', async () => {
  for (const end of [{ closeAt: 2_000 }, { closeAt: 6_000 }, { crashAt: 6_000 }]) {
    const s = sessionTab({ photoAt: Infinity, ...end });
    await assert.rejects(createResyAdapter({ page: inSessionTab(s.tab), getTarget: target }).checkSession(), /closed|crashed/i, JSON.stringify(end));
  }
});

// Only the wait running out lets "Log in" count: Resy shows it until it has loaded the user, so a wait that fails
// sooner is no answer, also on a page that can still be read.
test('checkSession: a wait that fails before Resy had its time is no answer, even on a page still open', async () => {
  const s = sessionTab({ photoAt: 8_000, waitFailsAt: 2_000 });
  await assert.rejects(createResyAdapter({ page: inSessionTab(s.tab), getTarget: target }).checkSession(), /Protocol error/);
});

// The same just as the wait runs out. The page can no longer be read, so it cannot pass for a session.
test('checkSession: a check tab that closes or crashes just as the wait runs out is an error, not a session', async () => {
  for (const endAfterWait of ['close', 'crash']) {
    const s = sessionTab({ photoAt: Infinity, endAfterWait });
    await assert.rejects(createResyAdapter({ page: inSessionTab(s.tab), getTarget: target }).checkSession(), /closed|crashed/i, endAfterWait);
  }
});

// A page without its header (it did not load in time, or it changed) tells nothing about the login.
test('checkSession: a page that shows neither the profile photo nor "Log in" gives no clear answer', async () => {
  const s = sessionTab({ header: false });
  assert.equal(await createResyAdapter({ page: inSessionTab(s.tab), getTarget: target }).checkSession(), 'unclear');
});

test('links go to the venue page for the date and party', async () => {
  const p = pages();
  const a = createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target });
  assert.equal(a.slotLink({ date: '2026-10-17', partySize: 2 }), 'https://resy.com/cities/new-york-ny/venues/carbone?date=2026-10-17&seats=2');
  assert.equal(a.targetUrl(), 'https://resy.com/cities/new-york-ny/venues/carbone');
});

// The logged-in tab with Resy's booking window, as seen on 2026-10-17: time buttons
// on the venue page; clicking one opens a widgets.resy.com frame and answers POST /3/details twice,
// commit 0 (a preview) then commit 1 (with the book token); "Reserve Now" answers POST /3/book.
// A waiter resolves with the first released answer it accepts and rejects (a timeout) otherwise. What the
// answer says of the price and the saved cards is invented.
const DETAILS = {
  book_token: { value: 'never-logged', date_expires: '2026-10-17T15:05:00Z' },
  config: { type: 'Dining Room' },
  payment: { amounts: { total: 69 }, display: { description: ['$30.00 per person', '$4.50 taxes and fees'] } },
  cancellation: { fee: null, display: { policy: ['Free cancellation with full refund before Tue, Oct. 20 at 7:30pm. After that, you may not receive a refund if you cancel.'] } },
  user: { payment_methods: [{}, {}, {}] },
};
const SLOT = { date: '2026-10-21', time: '19:30', partySize: 2, venueId: 6194, seatingType: 'Dining Room', configToken: 'rgs://x', captcha: false };

// detailsSent: the commit-1 request body the window sends (commit, config_id, day, party_size).
// loginButtons: "Log in" in the venue page's header until the profile photo comes, photoAfter ms after the wait
// for the time ran out (0: already there; Infinity: logged out, it never comes). hiddenLogin: a "Log in" attached
// somewhere but not shown (a closed menu, say), whatever the header shows.
// sessionLoginButtons: what a fresh tab's header shows when the bot checks the login; sessionHeader: false for a page without one.
function bookingPage({ buttons = ['7:30 PM Dining Room'], details = { status: 201, body: DETAILS }, book = { status: 201, body: { reservation_id: 123 } },
  detailsSent = { commit: 1, day: '2026-10-21', party_size: 2, config_id: 'rgs://x' },
  bookButton = true, extraFrames = [], loginButtons = 0, hiddenLogin = 0, photoAfter = loginButtons ? Infinity : 0, sessionLoginButtons = 0,
  sessionHeader = true, html = '<html></html>' } = {}) {
  const calls = [];
  let waiting = [];
  let open = false; // the booking window
  let photo = photoAfter === 0;
  const shownLogins = () => (photo ? 0 : loginButtons);
  const answer = (url, { status, body, headers = {} }, sent) => ({
    url: () => url, status: () => status, json: async () => body, text: async () => JSON.stringify(body), headers: () => headers,
    request: () => ({ method: () => 'POST', postDataJSON: () => sent }),
  });
  const release = answers => {
    const ws = waiting;
    waiting = [];
    for (const w of ws) {
      const r = answers.find(x => w.pred(x));
      if (r) w.resolve(r);
      else w.reject(new Error('Timeout exceeded'));
    }
  };
  const shown = filters => buttons.filter(text => filters.every(f => (f instanceof RegExp ? f.test(text) : text.toLowerCase().includes(String(f).toLowerCase()))));
  const times = filters => ({
    filter: ({ hasText }) => times([...filters, hasText]),
    first: () => ({
      waitFor: async () => { if (!shown(filters).length) throw new Error('Timeout 15000ms exceeded'); },
      click: async () => {
        calls.push(['click', shown(filters)[0]]);
        open = true;
        release(details ? [answer('https://api.resy.com/3/details', { status: 200, body: { config: DETAILS.config } }, { ...detailsSent, commit: 0 }),
          answer('https://api.resy.com/3/details', details, detailsSent)] : []);
      },
    }),
  });
  const bookingWindow = {
    url: () => 'https://widgets.resy.com/#/reservation-details',
    locator: sel => ({
      first: () => {
        if (sel === '[data-test-id="order_summary_page-button-book"]') {
          return {
            count: async () => (open && bookButton ? 1 : 0),
            innerText: async () => 'Reserve Now',
            isEnabled: async () => true,
            click: async () => { calls.push(['book-click']); release(book ? [answer('https://api.resy.com/3/book', book, {})] : []); },
          };
        }
        if (sel === 'button[aria-label="Close booking"]') {
          return { count: async () => (open ? 1 : 0), click: async () => { calls.push(['close']); open = false; } };
        }
        throw new Error(`unexpected selector ${sel}`);
      },
    }),
  };
  const page = {
    calls,
    bringToFront: async () => { calls.push(['front']); },
    goto: async u => { calls.push(['goto', u]); open = false; },
    waitForResponse: pred => new Promise((resolve, reject) => { calls.push(['arm']); waiting.push({ pred, resolve, reject }); }),
    locator: sel => {
      if (sel === '[data-test-id="menu_container-button-log_in"]') {
        // filter({ visible: true }) and role queries leave the hidden one out.
        return { count: async () => shownLogins() + hiddenLogin, filter: ({ visible }) => ({ count: async () => shownLogins() + (visible ? 0 : hiddenLogin) }) };
      }
      if (sel === '[data-test-id="menu_container-button-profile_photo"]') {
        const loc = {
          first: () => loc,
          waitFor: async ({ timeout = 30_000 } = {}) => { // state 'attached'
            calls.push(['photo-wait', timeout]);
            if (photo || photoAfter <= timeout) { photo = true; return; }
            throw Object.assign(new Error(`locator.waitFor: Timeout ${timeout}ms exceeded.`), { name: 'TimeoutError' });
          },
        };
        return loc;
      }
      if (sel !== 'button.ReservationButton') throw new Error(`unexpected selector ${sel}`);
      return times([]);
    },
    frames: () => (open ? [bookingWindow, ...extraFrames] : extraFrames),
    getByRole: () => ({ or: () => ({ count: async () => shownLogins() }) }),
    content: async () => html,
    screenshot: async () => {},
    context: () => ({ newPage: async () => sessionTab({ photoAt: sessionLoginButtons ? Infinity : 0, header: sessionHeader }).tab }),
  };
  return page;
}
const booker = (opts = {}) => {
  const page = bookingPage(opts);
  return { p: page, a: createResyAdapter({ page, watchPage: pages().watchPage, getTarget: target, log: opts.log }) };
};

test('hold refuses a captcha venue without touching the logged-in tab', async () => {
  const { p, a } = booker();
  assert.deepEqual(await a.hold({ ...SLOT, captcha: true }), { ok: false, reason: 'captcha' });
  assert.equal(p.calls.length, 0);
});

test('hold opens the venue page, clicks the time, and returns the booking window as a hold', async () => {
  const { p, a } = booker();
  const h = await a.hold(SLOT);
  assert.deepEqual(p.calls.filter(c => c[0] === 'goto').map(c => c[1]), ['https://resy.com/cities/new-york-ny/venues/carbone?date=2026-10-21&seats=2']);
  assert.deepEqual(p.calls.find(c => c[0] === 'click'), ['click', '7:30 PM Dining Room']);
  assert.equal(h.ok, true);
  assert.equal(h.hold.expiresAt.toISOString(), '2026-10-17T15:05:00.000Z');
  assert.equal(typeof h.hold.id, 'string');
  assert.equal(h.hold.slot, SLOT);
  assert.equal((await a.checkout(h.hold)).chargeNowUsd, 69);
  assert.ok(!JSON.stringify(h.hold).includes('never-logged')); // the book token value is not kept
});

// "1:30 PM" is inside "11:30 PM".
test('hold clicks 1:30 PM, not 11:30 PM', async () => {
  const { p, a } = booker({ buttons: ['11:30 PM Dining Room', '1:30 PM Dining Room'] });
  await a.hold({ ...SLOT, time: '13:30' });
  assert.deepEqual(p.calls.find(c => c[0] === 'click'), ['click', '1:30 PM Dining Room']);
});

test('hold returns gone when the time is no longer on the page', async () => {
  const { a } = booker({ buttons: ['9:00 PM Dining Room'] });
  assert.deepEqual(await a.hold(SLOT), { ok: false, reason: 'gone' });
});

// Logged out, Resy's venue page shows no times at all.
test('hold reports a logged-out tab instead of a lost slot', async () => {
  const { a } = booker({ buttons: [], loginButtons: 1 });
  assert.deepEqual(await a.hold(SLOT), { ok: false, reason: 'logged_out' });
});

// A "Log in" hidden somewhere (a closed menu, say) on a page that shows the profile photo is no login wall: the
// photo means Resy has loaded the user.
test('hold: a hidden "Log in" on a page with the profile photo is no login wall', async () => {
  const { a } = booker({ buttons: [], hiddenLogin: 1 });
  assert.deepEqual(await a.hold(SLOT), { ok: false, reason: 'gone' });
});

// The venue page shows "Log in" until Resy has loaded the user, as resy.com does, and on a slow load the wait for
// the time can run out first. The hold then gives the photo the rest of the session check's time before it reads
// "Log in" as a login wall.
test('hold: "Log in" that gives way to the profile photo a moment later is no login wall', async () => {
  const { a } = booker({ buttons: [], loginButtons: 1, photoAfter: 4_000 });
  assert.deepEqual(await a.hold(SLOT), { ok: false, reason: 'gone' });
});

// With no photo by then, any "Log in" is a login wall, also a hidden one, as in the session check.
test('hold: a hidden "Log in" and no profile photo is a login wall', async () => {
  const { a } = booker({ buttons: [], hiddenLogin: 1, photoAfter: Infinity });
  assert.deepEqual(await a.hold(SLOT), { ok: false, reason: 'logged_out' });
});

test('hold stops at a reCAPTCHA step in the booking window and closes it', async () => {
  const { p, a } = booker({ details: null, extraFrames: [{ url: () => 'https://www.google.com/recaptcha/api2/anchor?ar=1' }] });
  const h = await a.hold(SLOT);
  assert.equal(h.reason, 'captcha');
  assert.ok(p.calls.some(c => c[0] === 'close'));
});

test('a booking window that never answers is a changed page, and it is closed', async () => {
  const { p, a } = booker({ details: null });
  assert.deepEqual(await a.hold(SLOT), { ok: false, reason: 'ui_changed', detail: 'no booking details within 25 s' });
  assert.ok(p.calls.some(c => c[0] === 'close'));
});

test('a details 429 backs off with its retry-after', async () => {
  const { p, a } = booker({ details: { status: 429, body: {}, headers: { 'retry-after': '60' } } });
  const h = await a.hold(SLOT);
  assert.deepEqual([h.ok, h.reason, h.retryAfterSec], [false, 'rate_limited', 60]);
  assert.ok(p.calls.some(c => c[0] === 'close'));
});

test('a details answer without a book token is an error', async () => {
  const { book_token: _none, ...noToken } = DETAILS;
  const { a } = booker({ details: { status: 201, body: noToken } });
  assert.deepEqual(await a.hold(SLOT), { ok: false, reason: 'error', detail: 'no book token' });
});

test('hold without a saved card closes the window and says no_card', async () => {
  const { p, a } = booker({ details: { status: 201, body: { ...DETAILS, user: { payment_methods: [] } } } });
  assert.deepEqual(await a.hold(SLOT), { ok: false, reason: 'no_card' });
  assert.ok(p.calls.some(c => c[0] === 'close'));
});

test('findConfirm finds Reserve Now in the booking window without clicking it', async () => {
  const { p, a } = booker();
  await a.hold(SLOT);
  assert.deepEqual(await a.findConfirm(), { found: true, label: 'Reserve Now', enabled: true });
  assert.equal(p.calls.filter(c => c[0] === 'book-click').length, 0);
});

test('confirm clicks Reserve Now and reads the reservation id', async () => {
  const { p, a } = booker();
  const h = await a.hold(SLOT);
  assert.deepEqual(await a.confirm(h.hold), { ok: true, reservationId: '123' });
  assert.equal(p.calls.filter(c => c[0] === 'book-click').length, 1);
});

test('confirm: a 4xx is a clean failure; a 5xx or no answer may be a booking', async () => {
  const run = async book => { const { a } = booker({ book }); const h = await a.hold(SLOT); return a.confirm(h.hold); };
  assert.deepEqual(await run({ status: 412, body: {} }), { ok: false, uncertain: false, reason: 'HTTP 412' });
  assert.deepEqual(await run({ status: 500, body: {} }), { ok: false, uncertain: true, reason: 'HTTP 500' });
  assert.deepEqual(await run(null), { ok: false, uncertain: true, reason: 'no answer within 45 s' });
});

test('confirm without the Reserve Now button clicks nothing', async () => {
  const { p, a } = booker({ bookButton: false });
  const h = await a.hold(SLOT);
  assert.deepEqual(await a.confirm(h.hold), { ok: false, uncertain: false, reason: 'no confirm button' });
  assert.equal(p.calls.filter(c => c[0] === 'book-click').length, 0);
});

// A stale reading must not keep sending the bot to a slot that is gone.
test('a slot that is gone has its date read again at the next check', async () => {
  let t = Date.parse('2026-10-17T15:00:00Z');
  const watch = pages({ calendar: cal(['2026-10-21', 'available']) });
  const a = createResyAdapter({ page: bookingPage({ buttons: [] }), watchPage: watch.watchPage, getTarget: target, now: () => t });
  await a.listSlots({ dates: ['2026-10-21'], partySize: 2 });
  assert.equal((await a.hold({ ...SLOT, time: '19:00' })).reason, 'gone');
  t += 5_000;
  await a.listSlots({ dates: ['2026-10-21'], partySize: 2 });
  assert.deepEqual(finds(watch), ['2026-10-21', '2026-10-21']);
});

// Resy can also say so only once the time was clicked. Until the day is read again, each check would take the table for one that is still
// there. Any other failure says nothing about the table.
test('a day is read again at the next check also when its table turns out to be gone at the click on its time', async () => {
  for (const [status, reads] of [[404, 2], [409, 2], [410, 2], [412, 2], [403, 1], [500, 1]]) {
    let t = Date.parse('2026-10-17T15:00:00Z');
    const watch = pages({ calendar: cal(['2026-10-21', 'available']) });
    const a = createResyAdapter({ page: bookingPage({ details: { status, body: {} } }), watchPage: watch.watchPage, getTarget: target, now: () => t });
    await a.listSlots({ dates: ['2026-10-21'], partySize: 2 });
    assert.equal((await a.hold(SLOT)).reason === 'gone', reads === 2);
    t += 5_000;
    await a.listSlots({ dates: ['2026-10-21'], partySize: 2 });
    assert.equal(finds(watch).length, reads, `after HTTP ${status}`);
  }
});

test('a table after midnight is held on the evening it stands under, and that evening is read again once it is gone', async () => {
  const late = { ...SLOT, date: '2026-10-22', time: '00:15', day: '2026-10-21' };
  const { p, a } = booker({ buttons: ['7:30 PM Dining Room', '12:15 AM Dining Room'] }); // the window it opens is for 10/21
  const h = await a.hold(late);
  assert.equal(h.ok, true);
  assert.equal(new URL(p.calls.find(c => c[0] === 'goto')[1]).searchParams.get('date'), '2026-10-21');
  assert.deepEqual([h.hold.slot.date, h.hold.slot.time], ['2026-10-22', '00:15']);
  const other = booker({ buttons: ['12:15 AM Dining Room'], detailsSent: { commit: 1, day: '2026-10-22', party_size: 2, config_id: 'rgs://x' } });
  assert.deepEqual(await other.a.hold(late), { ok: false, reason: 'ui_changed', detail: 'booking window for another slot' });
  let t = Date.parse('2026-10-17T15:00:00Z');
  const watch = pages({ calendar: cal(['2026-10-21', 'available']) });
  const gone = createResyAdapter({ page: bookingPage({ buttons: [] }), watchPage: watch.watchPage, getTarget: target, now: () => t });
  await gone.listSlots({ dates: ['2026-10-21'], partySize: 2 });
  assert.equal((await gone.hold(late)).reason, 'gone');
  t += 5_000;
  await gone.listSlots({ dates: ['2026-10-21'], partySize: 2 });
  assert.deepEqual(finds(watch), ['2026-10-21', '2026-10-21']);
});

// The adapter together with the machine, where the bot may hold tables: a Wednesday a week ahead with the wanted 7:30 PM and with 9:45 PM,
// which nobody wants and which keeps the day open. answer(machine): what the person does when the bot asks about the table.
function asksAtLilia(answer) {
  const lilia = newRestaurant({ platform: 'resy', name: 'Lilia', resy: { venueId: 418, slug: 'lilia', location: 'new-york-ny' } }, new Set());
  const store = createStore(seededDir('ts-again-', { version: 2, pauses: [], restaurants: [{ ...lilia, enabled: true, testMode: false, linkOnly: false,
    wants: [{ days: ['wed'], timeFrom: '19:00', timeTo: '20:00' }], schedule: { ...lilia.schedule, fastWindows: [] } }] })).forRestaurant('lilia');
  const start = Date.parse('2026-10-14T13:00:00Z'); // 09:00 in New York
  let now = start;
  const buttons = ['7:30 PM Dining Room', '9:45 PM Dining Room'];
  const watch = pages({ calendar: cal(['2026-10-21', 'available']), find: d => findOf(...buttons.map(b => `${d} ${b.startsWith('7') ? '19:30' : '21:45'}:00`)) });
  const page = bookingPage({ buttons, details: { status: 201, body: { ...DETAILS, book_token: { value: 'never-logged', date_expires: '2026-10-21T00:00:00Z' } } } });
  const adapter = createResyAdapter({ page, watchPage: watch.watchPage, getTarget: () => store.readRules().target, now: () => now });
  const sent = [];
  const send = async kind => {
    sent.push(kind);
    if (kind === 'approval') setImmediate(() => answer(machine));
    return {};
  };
  const machine = createMachine({ adapter, store, notifier: { send }, now: () => new Date(now), rand: () => 0.5 });
  // What the check at a minute reads, which times' pages it opens to hold a table, and what it tells.
  const at = async minute => {
    now = start + minute * 60_000;
    const before = [finds(watch).length, page.calls.filter(c => c[0] === 'goto').length, sent.length];
    await machine.tick();
    return { read: finds(watch).length - before[0], tried: page.calls.filter(c => c[0] === 'goto').length - before[1], told: sent.slice(before[2]) };
  };
  return { at, machine, store, leaves: () => buttons.shift() };
}
const decline = machine => machine.decide(machine.status().awaiting.holdId, 'cancel');
const ASKED = ['slotFound', 'approval', 'released'];

// A table the person turned down is asked about again after half an hour, as soon as a check reads its day: the reading that shows it can be
// some minutes old (rereadAfter).
test('a table turned down before is asked about again only when its day is read and it is still there', async () => {
  const { at, leaves } = asksAtLilia(decline);
  assert.deepEqual(await at(0), { read: 1, tried: 1, told: ASKED });
  assert.deepEqual(await at(100), { read: 1, tried: 1, told: ASKED });
  assert.deepEqual(await at(125), { read: 1, tried: 0, told: [] });
  assert.deepEqual(await at(131), { read: 0, tried: 0, told: [] }); // half an hour is over, and the day is not due yet
  assert.deepEqual(await at(135), { read: 1, tried: 1, told: ASKED });
  assert.deepEqual(await at(160), { read: 1, tried: 0, told: [] });
  leaves(); // right after that reading
  assert.deepEqual(await at(166), { read: 0, tried: 0, told: [] });
  assert.deepEqual(await at(170), { read: 1, tried: 0, told: [] });
});

// The person books the table through its link while the bot asks about it, and tells the bot. What was read before that says nothing about
// the day any more, so the first check after [Watch again] reads it, whenever it is due.
for (const [name, booked] of [['booked', true], ['tapped by mistake', false]]) {
  test(`[I booked it] while the bot asks, then [Watch again]: the day is read again at once (${name})`, async () => {
    let answer = decline;
    const { at, machine, store, leaves } = asksAtLilia(m => answer(m));
    await at(0);
    answer = m => m.bookedByHand({ date: '2026-10-21', time: '19:30', partySize: 2 });
    assert.deepEqual(await at(100), { read: 1, tried: 1, told: ['slotFound', 'approval', 'manualBooked'] }); // next due ten minutes later
    if (booked) leaves();
    assert.deepEqual(await at(101), { read: 0, tried: 0, told: [] }); // it watches no more
    answer = decline;
    assert.equal(await machine.watchAgain(store.readState().booked.at), 'accepted');
    assert.deepEqual(await at(102), booked ? { read: 1, tried: 0, told: [] } : { read: 1, tried: 1, told: ['approval', 'released'] });
  });
}

// [✅ Bot books it] must book the slot the approval showed, not another one.
test('hold closes a booking window opened for another day or party', async () => {
  const { p, a } = booker({ detailsSent: { commit: 1, day: '2026-10-22', party_size: 2, config_id: 'rgs://x' } });
  assert.deepEqual(await a.hold(SLOT), { ok: false, reason: 'ui_changed', detail: 'booking window for another slot' });
  assert.ok(p.calls.some(c => c[0] === 'close'));
});

test('hold closes a booking window whose seating is not the slot\'s', async () => {
  // "Dining Room" is inside "Main Dining Room", so the button filter alone cannot tell them apart.
  const { p, a } = booker({ buttons: ['7:30 PM Main Dining Room'], details: { status: 201, body: { ...DETAILS, config: { type: 'Main Dining Room' } } } });
  assert.deepEqual(await a.hold(SLOT), { ok: false, reason: 'ui_changed', detail: 'booking window for another slot' });
  assert.ok(p.calls.some(c => c[0] === 'close'));
});

// Logged out, the clicked time may open a login prompt instead of the booking window.
test('hold reports a lost login when the clicked time opens a login prompt instead of the booking window', async () => {
  const { p, a } = booker({ details: null, sessionLoginButtons: 1, extraFrames: [{ url: () => 'https://www.google.com/recaptcha/api2/anchor?ar=1' }] });
  assert.deepEqual(await a.hold(SLOT), { ok: false, reason: 'logged_out' });
  assert.ok(p.calls.some(c => c[0] === 'close'));
});

test('hold takes a login check without a clear answer for no logout', async () => {
  const { a } = booker({ details: null, sessionHeader: false });
  assert.deepEqual(await a.hold(SLOT), { ok: false, reason: 'ui_changed', detail: 'no booking details within 25 s' });
});

// The 25 s wait for the booking details must not be spent on the page load.
test('the booking details wait starts when the time is clicked, not before the page loads', async () => {
  const { p, a } = booker();
  await a.hold(SLOT);
  const order = p.calls.map(c => c[0]);
  assert.ok(order.indexOf('arm') > order.indexOf('goto'), order.join(' '));
  assert.equal(order.indexOf('click'), order.indexOf('arm') + 1);
});

test('release closes the booking window', async () => {
  const logged = [];
  const { p, a } = booker({ log: e => logged.push(e) });
  const h = await a.hold(SLOT);
  await a.release(h.hold);
  assert.ok(p.calls.some(c => c[0] === 'close'));
  assert.equal(p.calls.filter(c => c[0] === 'goto').length, 1); // only the venue page the hold opened
  assert.deepEqual(logged.filter(e => e.kind === 'resy_release'), [{ kind: 'resy_release', closed: true }]);
});

// A missing method broke the live wiring once. Same contract as the fake.
test('the Resy adapter implements every method of the adapter contract', () => {
  const p = pages();
  const contract = Object.keys(createFakeAdapter()).filter(k => k !== 'calls').sort();
  assert.deepEqual(Object.keys(createResyAdapter({ page: p.page, watchPage: p.watchPage, getTarget: target })).sort(), contract);
});
