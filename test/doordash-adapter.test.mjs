import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDoorDashAdapter, detectChallenge, createPacer } from '../src/platforms/doordash.mjs';

const EIGHTY_SIX = 'a0b42bce-c259-483a-bf70-1729bbc3d5e4';
const target = () => ({ slug: 'theeightysix', storeId: EIGHTY_SIX });
const link = (date, time) =>
  `/dineout/reservation/checkout?reservation_store_id=${EIGHTY_SIX}&date=${date}&time=${time.replace(':', '%3A')}&party_size=2&seating_id=s1`;

function fakePage({ fetch, redirect = {}, status = 200, frames = [], title = 'DoorDash', url = 'https://www.doordash.com/reservations/r/theeightysix' } = {}) {
  const calls = [];
  let current = url;
  return {
    calls,
    url: () => current,
    goto: async u => { calls.push(['goto', u]); current = redirect[u] ?? u; return { status: () => status }; },
    evaluate: async (_fn, arg) => { calls.push(['fetch', arg.url, arg.init]); return fetch(arg); },
    title: async () => title,
    frames: () => frames,
  };
}

test('listSlots calls merchant details per date with the gateway headers and keeps only target slots', async () => {
  const page = fakePage({ fetch: ({ url }) => ({ status: 200, text: url.includes('2026-10-26') ? `"${link('2026-10-26', '19:00')}"` : '{}', ms: 40 }) });
  const r = await createDoorDashAdapter({ page, getTarget: target }).listSlots({ dates: ['2026-10-12', '2026-10-26'], partySize: 2 });
  assert.equal(r.status, 'ok');
  assert.equal(r.ms, 80);
  assert.deepEqual(r.slots.map(s => `${s.date} ${s.time}`), ['2026-10-26 19:00']);
  const [, firstUrl, init] = page.calls.find(c => c[0] === 'fetch');
  assert.equal(firstUrl, '/unified-gateway/dine_out/v1/merchant/details?store_slug=theeightysix&reservation.date=2026-10-12&reservation.party_size=2');
  assert.equal(init.headers.baggage, 'ptid=dashprod,brand=doordash,platform=web');
});

test('of another date than the one asked for only a table of the night after it is taken', async () => {
  const page = fakePage({ fetch: () => ({ status: 200, ms: 1, text: `"${link('2026-10-26', '19:00')}" "${link('2026-10-27', '00:15')}" "${link('2026-11-20', '20:00')}"` }) });
  const r = await createDoorDashAdapter({ page, getTarget: target }).listSlots({ dates: ['2026-10-26'], partySize: 2 });
  assert.deepEqual(r.slots.map(s => `${s.date} ${s.time}`), ['2026-10-26 19:00', '2026-10-27 00:15']);
});

// DoorDash's own analytics count each store's time slots next to its reservation_store_id. The page of Quillfish NYC, an
// invented restaurant, counts five: four with a link and one for DashPass members only, which has none. A count the
// parser cannot match must reach the user instead of reading as "no tables".
import fs from 'node:fs';
import { slotCount } from '../src/platforms/doordash.mjs';
const HERON = '11111111-1111-4111-8111-111111111111';
const QUILLFISH = '22222222-2222-4222-8222-222222222222';
const ORESH = '0128c310-5d6e-4cac-95a2-291a356f7dca';
const fixture = name => fs.readFileSync(new URL(`./fixtures/doordash/${name}`, import.meta.url), 'utf8');

test("slotCount reads DoorDash's own slot count for one store, and null when there is none", () => {
  const quillfish = fixture('details-quillfishny.json'), heron = fixture('details-theglassheron.json');
  assert.equal(slotCount(quillfish, QUILLFISH), 5);
  assert.equal(slotCount(quillfish, HERON), 0);
  assert.equal(slotCount(heron, HERON), 0);
  assert.equal(slotCount(heron, QUILLFISH), 3);
  assert.equal(slotCount('{}', EIGHTY_SIX), null);
});

// Two tables that DoorDash counts and that are both DashPass-only have no checkout link in the anonymous
// window. This is the shape of its own analytics for them (seen 2026-12-02), with an invented date and
// times.
import { slotInfo } from '../src/platforms/doordash.mjs';
const DASHPASS_CARD = `[{"key":"reservation_store_id","value":"${ORESH}"},{"key":"is_reservation","value":"true"},{"key":"date","value":"2027-01-14"},{"key":"reservation_at","value":"null"},{"key":"times","value":"[20:45, 21:00]"},{"key":"time_slot_count","value":"2"},{"key":"dp_exclusive_slot_count","value":"2"},{"key":"is_anytime","value":"false"},{"key":"chip_render_state","value":"time_slots"}]`;

test("slotInfo reads DoorDash's count, its DashPass-only part and the times for one store", () => {
  assert.deepEqual(slotInfo(DASHPASS_CARD, ORESH), { count: 2, dashpass: 2, times: ['20:45', '21:00'] });
  assert.deepEqual(slotInfo(fixture('details-quillfishny.json'), QUILLFISH),
    { count: 5, dashpass: 1, times: ['17:15', '17:15', '18:30', '20:15', '21:30'] });
  assert.equal(slotInfo('{}', ORESH), null);
});

test('listSlots says which unread tables are DashPass-only and when they are', async () => {
  const page = fakePage({ fetch: () => ({ status: 200, ms: 1, text: DASHPASS_CARD }) });
  const a = createDoorDashAdapter({ page, getTarget: () => ({ slug: '450wbroadway', storeId: ORESH }) });
  const r = await a.listSlots({ dates: ['2027-01-14'], partySize: 2 });
  assert.deepEqual(r.unread.map(u => [u.date, u.count, u.dashpass, u.times]), [['2027-01-14', 2, 2, ['20:45', '21:00']]]);
});

// None had a button so far. With one they still are for DashPass members only.
test('DashPass-only tables stay DashPass-only when they have a button', async () => {
  const button = `{"action_type":"cx.dine_out.show.reservation_booking_details","content":{"reservation_store_id":"${ORESH}","party_size":2.0,"date":"2027-01-14","time":"20:45","seating_id":"seat-1"}}`;
  const listed = async text => {
    const page = fakePage({ fetch: () => ({ status: 200, ms: 1, text }) });
    const r = await createDoorDashAdapter({ page, getTarget: () => ({ slug: '450wbroadway', storeId: ORESH }) }).listSlots({ dates: ['2027-01-14'], partySize: 2 });
    return [r.slots.map(s => s.time), r.unread.map(u => u.dashpass)];
  };
  assert.deepEqual(await listed(DASHPASS_CARD + button), [[], [2]]);
  assert.deepEqual(await listed(DASHPASS_CARD.replace('"dp_exclusive_slot_count","value":"2"', '"dp_exclusive_slot_count","value":"1"') + button), [['20:45'], []]);
});

const counted = (storeId, n) => `{\\"key\\":\\"reservation_store_id\\",\\"value\\":\\"${storeId}\\"},{\\"key\\":\\"date\\",\\"value\\":\\"2026-11-17\\"},{\\"key\\":\\"time_slot_count\\",\\"value\\":\\"${n}\\"}`;

test('listSlots reports the dates where DoorDash counts slots that the parser could not read', async () => {
  const page = fakePage({ fetch: ({ url }) => ({ status: 200, ms: 1,
    text: url.includes('2026-11-17') ? counted(EIGHTY_SIX, 2) : `${counted(EIGHTY_SIX, 1)} "${link('2026-11-18', '19:00')}"` }) });
  const r = await createDoorDashAdapter({ page, getTarget: target }).listSlots({ dates: ['2026-11-17', '2026-11-18'], partySize: 2 });
  // The answer itself comes along, so the machine can keep it for fixing the parser.
  assert.deepEqual(r.unread.map(u => [u.date, u.count, u.raw.includes('time_slot_count')]), [['2026-11-17', 2, true]]);
  assert.equal(r.counted, 3);
  assert.equal(r.slots.length, 1);
});

test('a day link without a slot opens the restaurant page on that date and party size', () => {
  const a = createDoorDashAdapter({ page: fakePage({ fetch: () => ({ status: 200, text: '{}', ms: 1 }) }), getTarget: target });
  assert.equal(a.slotLink({ date: '2026-11-17', partySize: 4 }), 'https://www.doordash.com/reservations/r/theeightysix?party-size=4&date=2026-11-17');
});

test('listSlots stops at a challenge and reports it', async () => {
  let n = 0;
  const page = fakePage({ fetch: () => (++n === 1 ? { status: 403, text: 'Just a moment...', ms: 5 } : { status: 200, text: '{}', ms: 5 }) });
  const r = await createDoorDashAdapter({ page, getTarget: target }).listSlots({ dates: ['2026-10-12', '2026-10-19'], partySize: 2 });
  assert.deepEqual([r.status, r.httpStatus, n], ['challenge', 403, 1]);
});

test('listSlots first moves a non-DoorDash tab onto the restaurant page', async () => {
  const page = fakePage({ url: 'about:blank', fetch: () => ({ status: 200, text: '{}', ms: 1 }) });
  await createDoorDashAdapter({ page, getTarget: target }).listSlots({ dates: ['2026-10-12'], partySize: 2 });
  assert.deepEqual(page.calls[0], ['goto', 'https://www.doordash.com/reservations/r/theeightysix']);
});

test('release deletes the hold with its ids and returns to the restaurant page', async () => {
  const page = fakePage({ fetch: () => ({ status: 200, text: '{}', ms: 5 }) });
  await createDoorDashAdapter({ page, getTarget: target }).release(
    { id: 'h/1', slot: { date: '2026-10-26', storeId: EIGHTY_SIX }, raw: { consumerId: 77, shiftPersistentId: 'shift-1' } });
  const [, url, init] = page.calls.find(c => c[0] === 'fetch');
  assert.equal(init.method, 'DELETE');
  assert.equal(url, `/unified-gateway/reservation/v1/holds/h%2F1?date=2026-10-26&reservation_store_id=${EIGHTY_SIX}&consumer_id=77&shift_persistent_id=shift-1`);
  assert.equal(page.calls.at(-1)[1], 'https://www.doordash.com/reservations/r/theeightysix');
});

// Whatever DoorDash answers, the table would be told as released, also when it stays held.
test('a release that DoorDash refuses throws its answer; a hold that is already gone needs none', async () => {
  const answered = {};
  for (const status of [200, 204, 404, 410, 0, 401, 403, 409, 429, 500]) {
    const events = [];
    const page = fakePage({ fetch: () => ({ status, text: '{}', ms: 5 }) });
    const release = createDoorDashAdapter({ page, getTarget: target, log: e => events.push(e) }).release({ id: 'h1', slot: { date: '2026-10-26', storeId: EIGHTY_SIX } });
    answered[status] = await release.then(() => 'nothing is held', e => e.message);
    assert.deepEqual(events, [{ kind: 'hold_release', status }]);
    assert.equal(page.calls.at(-1)[1], 'https://www.doordash.com/reservations/r/theeightysix'); // either way
  }
  const refused = status => `release HTTP ${status}`;
  assert.deepEqual(answered, { 200: 'nothing is held', 204: 'nothing is held', 404: 'nothing is held', 410: 'nothing is held',
    0: refused(0), 401: refused(401), 403: refused(403), 409: refused(409), 429: refused(429), 500: refused(500) });
});

test('checkSession reads a redirect to the identity site as logged out', async () => {
  // The check runs in a tab of its own (see the separate-tab test below).
  const withCheckTab = (redirect, status) => {
    const p = fakePage({ fetch: () => ({}) });
    p.context = () => ({ newPage: async () => Object.assign(fakePage({ fetch: () => ({}), redirect, status }), { close: async () => {} }) });
    return p;
  };
  const toLogin = { 'https://www.doordash.com/orders': 'https://identity.doordash.com/auth?x=1' };
  const answer = (...page) => createDoorDashAdapter({ page: withCheckTab(...page), getTarget: target }).checkSession();
  assert.equal(await answer(toLogin), 'logged_out');
  assert.equal(await answer({}), 'ok');
  // An error page in place of the orders shows no login, and does not ask for one either.
  for (const status of [403, 500, 503]) assert.deepEqual([await answer({}, status), await answer(toLogin, status)], ['unclear', 'logged_out'], `HTTP ${status}`);
});

test('detectChallenge flags a puzzle on the page, not the empty frame that a DoorDash page has', async () => {
  const frame = (url, w, h) => ({ url: () => url, frameElement: async () => ({ boundingBox: async () => ({ width: w, height: h }) }) });
  assert.equal(await detectChallenge(fakePage({ frames: [frame('https://7kx9f.doordash.com/v2/x/enforcement.html', 1, 1)] })), false);
  assert.equal(await detectChallenge(fakePage({ frames: [frame('https://client-api.arkoselabs.com/fc/gc/', 400, 450)] })), true);
  assert.equal(await detectChallenge(fakePage({ title: 'Just a moment...' })), true);
});

test('listSlots watches from the anonymous page and never touches the logged-in one', async () => {
  const page = fakePage({ fetch: () => { throw new Error('logged-in page must not be used for watching'); } });
  const watchPage = fakePage({ fetch: () => ({ status: 200, text: '{}', ms: 3 }) });
  const r = await createDoorDashAdapter({ page, watchPage, getTarget: target }).listSlots({ dates: ['2026-10-12'], partySize: 2 });
  assert.equal(r.status, 'ok');
  assert.equal(page.calls.length, 0);
  assert.equal(watchPage.calls.filter(c => c[0] === 'fetch').length, 1);
});

test('detectChallenge flags a visible reCAPTCHA puzzle but not the small reCAPTCHA badge', async () => {
  const frame = (url, w, h) => ({ url: () => url, frameElement: async () => ({ boundingBox: async () => ({ width: w, height: h }) }) });
  assert.equal(await detectChallenge(fakePage({ frames: [frame('https://www.google.com/recaptcha/enterprise/anchor?ar=1', 256, 60)] })), false);
  assert.equal(await detectChallenge(fakePage({ frames: [frame('https://www.google.com/recaptcha/enterprise/bframe?hl=en', 400, 580)] })), true);
});

test('slotLink is the absolute checkout deep link', () => {
  const a = createDoorDashAdapter({ page: fakePage({ fetch: () => ({}) }), getTarget: target });
  assert.equal(a.slotLink({ url: link('2026-10-26', '19:00') }), `https://www.doordash.com${link('2026-10-26', '19:00')}`);
});

function fakeResp(url, method, status, body, headers = {}) {
  return { url: () => url, status: () => status, json: async () => body, headers: () => headers,
    request: () => ({ method: () => method, postDataJSON: () => ({ slot: {} }) }) };
}
function holdPage(holdStatus, holdBody, checkoutBody = {}, holdHeaders = {}) {
  const calls = [];
  const responses = [
    fakeResp('https://www.doordash.com/unified-gateway/reservation/v1/holds', 'POST', holdStatus, holdBody, holdHeaders),
    fakeResp('https://www.doordash.com/unified-gateway/reservation/v1/checkout?reservation_hold_id=1', 'GET', 200, checkoutBody),
  ];
  return {
    calls,
    url: () => 'https://www.doordash.com/reservations/r/theeightysix',
    bringToFront: async () => { calls.push(['front']); },
    goto: async u => { calls.push(['goto', u]); },
    waitForResponse: async (pred, opts) => { calls.push(['wait', opts.timeout]); const r = responses.find(pred); if (!r) throw new Error('timeout'); return r; },
    getByText: () => ({ count: async () => 0 }),
    title: async () => 'DoorDash',
    frames: () => [],
  };
}
const SLOT = { date: '2026-10-26', time: '19:00', partySize: 2, storeId: EIGHTY_SIX, seatingId: 's1', url: link('2026-10-26', '19:00') };

test('hold brings the tab to front, opens the deep link, waits up to 30 s, and returns the hold', async () => {
  const page = holdPage(200, { reservation_hold_id: '1700.5', expires_at: '2026-10-12T19:40:00Z', shift_persistent_id: 'shift' },
    { reservation_payment_details: { require_credit_card: true }, reservation_details: { seating_display_string: 'Bar Table' } });
  const a = createDoorDashAdapter({ page, getTarget: target });
  const h = await a.hold(SLOT);
  assert.equal(h.ok, true);
  assert.equal(h.hold.id, '1700.5');
  assert.equal(h.hold.expiresAt.toISOString(), '2026-10-12T19:40:00.000Z');
  assert.deepEqual(page.calls.filter(c => c[0] !== 'wait').slice(0, 2), [['front'], ['goto', `https://www.doordash.com${SLOT.url}`]]);
  assert.ok(page.calls.some(c => c[0] === 'wait' && c[1] === 30_000));
  const co = await a.checkout(h.hold);
  assert.equal(co.requireCard, true);
  assert.equal(co.seating, 'Bar Table');
});

test('a hold that DoorDash refuses is reported as refused', async () => {
  const page = holdPage(403, { code: 'RESERVATION_HOLD_FAILED' });
  const h = await createDoorDashAdapter({ page, getTarget: target }).hold(SLOT);
  assert.deepEqual([h.ok, h.reason], [false, 'refused']);
});

function confirmPage({ buttons = [{ name: 'Reserve', enabled: true }], respond, clickThrows = false } = {}) {
  const calls = [];
  const loc = list => ({
    first: () => loc(list.slice(0, 1)),
    count: async () => list.length,
    innerText: async () => list[0].name,
    isEnabled: async () => list[0].enabled,
    click: async () => { calls.push(['click', list[0].name]); if (clickThrows) throw new Error('Target closed'); },
  });
  return {
    calls,
    url: () => 'https://www.doordash.com/dineout/reservation/checkout?x=1',
    getByRole: (role, { name }) => loc(buttons.filter(b => role === 'button' && name.test(b.name))),
    waitForResponse: async (pred, opts) => {
      calls.push(['wait', opts.timeout]);
      const r = respond ? respond() : null;
      if (!r) throw new Error('Timeout 45000ms exceeded');
      if (!pred(r)) throw new Error('unexpected response');
      return r;
    },
  };
}
const reservationsResp = (status, body) => fakeResp('https://www.doordash.com/unified-gateway/reservation/v1/reservations', 'POST', status, body);
const HOLD = { id: 'h1', expiresAt: null, slot: SLOT, raw: {} };

test('findConfirm finds the "Reserve" button without clicking it', async () => {
  const page = confirmPage();
  const f = await createDoorDashAdapter({ page, getTarget: target }).findConfirm();
  assert.deepEqual(f, { found: true, label: 'Reserve', enabled: true });
  assert.ok(!page.calls.some(c => c[0] === 'click'));
  const none = await createDoorDashAdapter({ page: confirmPage({ buttons: [{ name: 'Reservations', enabled: true }] }), getTarget: target }).findConfirm();
  assert.equal(none.found, false);
});

test('confirm treats any 2xx as booked, even without a reservation id, and waits up to 45 s', async () => {
  const page = confirmPage({ respond: () => reservationsResp(200, { something: 'else' }) });
  const r = await createDoorDashAdapter({ page, getTarget: target }).confirm(HOLD);
  assert.deepEqual(r, { ok: true, reservationId: null });
  assert.ok(page.calls.some(c => c[0] === 'wait' && c[1] === 45_000));
  const withId = await createDoorDashAdapter({ page: confirmPage({ respond: () => reservationsResp(200, { reservation_id: 'r9' }) }), getTarget: target }).confirm(HOLD);
  assert.deepEqual(withId, { ok: true, reservationId: 'r9' });
});

test('confirm reports a 4xx as a clean failure, and no answer or a click error as uncertain', async () => {
  const rejected = await createDoorDashAdapter({ page: confirmPage({ respond: () => reservationsResp(409, { code: 'X' }) }), getTarget: target }).confirm(HOLD);
  assert.deepEqual([rejected.ok, rejected.uncertain], [false, false]);
  const silent = await createDoorDashAdapter({ page: confirmPage({ respond: () => null }), getTarget: target }).confirm(HOLD);
  assert.deepEqual([silent.ok, silent.uncertain], [false, true]);
  const server = await createDoorDashAdapter({ page: confirmPage({ respond: () => reservationsResp(502, {}) }), getTarget: target }).confirm(HOLD);
  assert.deepEqual([server.ok, server.uncertain], [false, true]);
  const crashed = await createDoorDashAdapter({ page: confirmPage({ clickThrows: true }), getTarget: target }).confirm(HOLD);
  assert.deepEqual([crashed.ok, crashed.uncertain], [false, true]);
  const noButton = await createDoorDashAdapter({ page: confirmPage({ buttons: [] }), getTarget: target }).confirm(HOLD);
  assert.deepEqual([noButton.ok, noButton.uncertain], [false, false]);
});

test('hold maps 429 to rate_limited and any other 403 to refused or challenge', async () => {
  assert.equal((await createDoorDashAdapter({ page: holdPage(429, {}), getTarget: target }).hold(SLOT)).reason, 'rate_limited');
  assert.equal((await createDoorDashAdapter({ page: holdPage(403, { code: 'OTHER' }), getTarget: target }).hold(SLOT)).reason, 'refused');
  const puzzle = holdPage(403, { code: 'OTHER' });
  puzzle.frames = () => [{ url: () => 'https://www.google.com/recaptcha/enterprise/bframe?x', frameElement: async () => ({ boundingBox: async () => ({ width: 400, height: 580 }) }) }];
  assert.equal((await createDoorDashAdapter({ page: puzzle, getTarget: target }).hold(SLOT)).reason, 'challenge');
  assert.equal((await createDoorDashAdapter({ page: holdPage(503, {}), getTarget: target }).hold(SLOT)).reason, 'error');
});

test('hold with no hold request at all reports ui_changed', async () => {
  const page = holdPage(200, {});
  page.waitForResponse = async () => { throw new Error('Timeout 30000ms exceeded'); };
  const h = await createDoorDashAdapter({ page, getTarget: target }).hold(SLOT);
  assert.deepEqual([h.ok, h.reason], [false, 'ui_changed']);
});

test('checkSession uses its own tab and never navigates the login tab', async () => {
  const opened = [];
  const page = fakePage({ fetch: () => ({}) });
  page.context = () => ({ newPage: async () => {
    const p = fakePage({ fetch: () => ({}), redirect: { 'https://www.doordash.com/orders': 'https://identity.doordash.com/auth?x=1' } });
    p.close = async () => { opened.push('closed'); };
    opened.push('opened');
    return p;
  } });
  assert.equal(await createDoorDashAdapter({ page, getTarget: target }).checkSession(), 'logged_out');
  assert.deepEqual(opened, ['opened', 'closed']);
  assert.ok(!page.calls.some(c => c[0] === 'goto'));
});

// Playwright's newPage brings the bot Chrome in front of the app the user is in. The bot hands the adapter
// newTab, which opens the session check's tab in the background.
test('checkSession opens its tab through newTab when the bot gives one', async () => {
  const opened = [];
  const page = fakePage({ fetch: () => ({}) });
  page.context = () => ({ newPage: async () => { throw new Error('Playwright newPage brings the bot Chrome to the front'); } });
  const newTab = async () => {
    const p = fakePage({ fetch: () => ({}) });
    p.close = async () => { opened.push('closed'); };
    opened.push('opened');
    return p;
  };
  assert.equal(await createDoorDashAdapter({ page, getTarget: target, newTab }).checkSession(), 'ok');
  assert.deepEqual(opened, ['opened', 'closed']);
});

// A 429 carries retry-after, which the adapter passes on.
test('listSlots reports the retry-after of a 429', async () => {
  const page = fakePage({ fetch: () => ({ status: 429, text: '<html>', ms: 5, retryAfter: '241' }) });
  const r = await createDoorDashAdapter({ page, getTarget: target }).listSlots({ dates: ['2026-10-27'], partySize: 2 });
  assert.deepEqual([r.status, r.httpStatus, r.retryAfterSec], ['rate_limited', 429, 241]);
});

test('a 429 on the hold carries its retry-after too', async () => {
  const h = await createDoorDashAdapter({ page: holdPage(429, {}, {}, { 'retry-after': '120' }), getTarget: target }).hold(SLOT);
  assert.deepEqual([h.ok, h.reason, h.retryAfterSec], [false, 'rate_limited', 120]);
});

// One pacer for every DoorDash restaurant and party size: at most 4 calls at once, then 5 a minute
// for all of them together. So no 5 minutes see more than 29 calls, and no 10 minutes more than 54.
test('the DoorDash pacer lets 4 calls through at once, then 5 a minute', async () => {
  let t = 0;
  const slept = [];
  const pace = createPacer({ now: () => t, sleep: async ms => { slept.push(ms); t += ms; } });
  for (let i = 0; i < 6; i++) await pace();
  assert.deepEqual(slept, [12000, 12000]);
  t += 60_000; // a quiet minute refills the burst
  for (let i = 0; i < 4; i++) await pace();
  assert.deepEqual(slept, [12000, 12000]);
});

test('paced DoorDash calls stay under 29 in any 5 minutes and 54 in any 10', async () => {
  let t = 0;
  const at = [];
  const pace = createPacer({ now: () => t, sleep: async ms => { t += ms; } });
  for (let i = 0; i < 150; i++) { await pace(); at.push(t); }
  const most = span => Math.max(...at.map(a => at.filter(b => b >= a && b < a + span).length));
  assert.ok(most(300_000) <= 29, `${most(300_000)} calls in 5 minutes`);
  assert.ok(most(600_000) <= 54, `${most(600_000)} calls in 10 minutes`);
});

// Sleeps resolve in time order, and the clock moves only after everything due at the current time
// has run, so concurrent pacer calls can be watched at the moment each one is let through.
function virtualClock() {
  let t = 0;
  const timers = [];
  return {
    now: () => t,
    sleep: ms => new Promise(r => timers.push({ at: t + ms, r })),
    async run() {
      for (;;) {
        await new Promise(r => setImmediate(r));
        if (!timers.length) return;
        timers.sort((a, b) => a.at - b.at);
        const next = timers.shift();
        t = next.at;
        next.r();
      }
    },
  };
}

// With a first-come pacer the fast checks of a release share the 5 a minute with another restaurant's
// slow sweep (2026-10-30). So fast calls go first, and the slow sweep waits until the window ends.
test('a call from a fast window goes before a waiting slow call, which then waits until the window ends', async () => {
  const clock = virtualClock();
  const pace = createPacer({ now: clock.now, sleep: clock.sleep });
  for (let i = 0; i < 4; i++) pace(); // the burst is used up
  await clock.run();
  const order = [];
  pace().then(() => order.push(['slow', clock.now()]));
  pace({ fastUntil: 120_000 }).then(() => order.push(['fast', clock.now()]));
  await clock.run();
  assert.deepEqual(order, [['fast', 12_000], ['slow', 120_000]]);
});

test('calls from a fast window still keep to 4 at once, then 5 a minute', async () => {
  let t = 0;
  const slept = [];
  const pace = createPacer({ now: () => t, sleep: async ms => { slept.push(ms); t += ms; } });
  for (let i = 0; i < 6; i++) await pace({ fastUntil: 10 * 60_000 });
  assert.deepEqual(slept, [12000, 12000]);
});

test('a fast call arriving while slow calls are held goes through at once', async () => {
  const clock = virtualClock();
  const pace = createPacer({ now: clock.now, sleep: clock.sleep });
  const order = [];
  pace({ fastUntil: 300_000 }).then(() => order.push(['fast 1', clock.now()]));
  pace().then(() => order.push(['slow', clock.now()]));
  clock.sleep(30_100).then(() => pace({ fastUntil: 300_000 }).then(() => order.push(['fast 2', clock.now()])));
  await clock.run();
  assert.deepEqual(order, [['fast 1', 0], ['fast 2', 30_100], ['slow', 300_000]]);
});

// A restaurant whose slow check still waited when its own window opened once finished that check first, so the window's fast checks
// began a minute later in most cases, up to three minutes at worst, and with it after the release (December 2026). Next to another
// restaurant's window it even waited until that was over. So the waiting call leaves, and the fast check comes at once.
test('a slow call leaves the queue the moment its own window opens, whether it waits for its turn or is held', async () => {
  const clock = virtualClock();
  const pace = createPacer({ now: clock.now, sleep: clock.sleep });
  for (let i = 0; i < 4; i++) pace(); // the burst is used up
  await clock.run();
  const order = [];
  const ask = (name, opts) => pace(opts).then(() => order.push([name, clock.now()]), err => order.push([name, clock.now(), err.message]));
  ask('slow, its own window opens at 5 s', { ownWindowAt: 5_000 }); // before its turn, at 12 s
  ask('slow, its own window opens at 60 s', { ownWindowAt: 60_000 });
  ask('slow', {});
  ask('fast', { fastUntil: 420_000 });
  await clock.run();
  const left = "the restaurant's own release window has begun";
  assert.deepEqual(order, [['slow, its own window opens at 5 s', 5_000, left], ['fast', 12_000], ['slow, its own window opens at 60 s', 60_000, left], ['slow', 420_000]]);
  await assert.rejects(pace({ ownWindowAt: clock.now() }), { message: left }); // it had begun before the call asked
});

// The queue sleeps until the next turn. The last party size of a slow check often asks for its next date in that time.
test('a slow call that comes while the queue sleeps leaves at its own window too', async () => {
  const clock = virtualClock();
  const pace = createPacer({ now: clock.now, sleep: clock.sleep });
  for (let i = 0; i < 5; i++) pace(); // the fifth waits until 12 s
  const left = [];
  const ask = (comesAt, ownWindowAt) => clock.sleep(comesAt).then(() => pace({ ownWindowAt }).catch(() => left.push([comesAt, clock.now()])));
  ask(1_000, 5_000);
  ask(7_000, 6_000);
  await clock.run();
  assert.deepEqual(left, [[1_000, 5_000], [7_000, 7_000]]);
});

// Two restaurants with the same release (2026-12-22): one was watched fast from the first second of its minutes, and the other
// was in a slow check then.
test('two restaurants with the same window share its turns from the start, also when one of them was in a slow check', async () => {
  const clock = virtualClock();
  const pace = createPacer({ now: clock.now, sleep: clock.sleep });
  for (let i = 0; i < 4; i++) pace();
  await clock.run();
  const order = [];
  const fast = async (name, times) => { for (let i = 0; i < times; i++) { await pace({ fastUntil: 420_000 }); order.push([name, clock.now()]); } };
  pace({ ownWindowAt: 5_000 }).catch(() => fast('was in a slow check', 2));
  clock.sleep(5_000).then(() => fast('was not', 2));
  await clock.run();
  assert.deepEqual(order.map(([, at]) => at), [12_000, 24_000, 36_000, 48_000]);
  assert.deepEqual([order[0][0] === order[1][0], order[2][0] === order[3][0]], [false, false], JSON.stringify(order));
});

// The time of its release can also be entered while it waits: then only the bot's rules know, so the call is asked each time.
test('a slow call leaves as well when its window opens by a time that is entered while it waits', async () => {
  const clock = virtualClock();
  const pace = createPacer({ now: clock.now, sleep: clock.sleep });
  for (let i = 0; i < 4; i++) pace();
  await clock.run();
  const at = [];
  pace({ opened: () => clock.now() >= 30_000 }).catch(() => at.push(clock.now()));
  (async () => { while (clock.now() < 90_000) { await pace({ fastUntil: 420_000 }); await clock.sleep(1_000); } })();
  await clock.run();
  assert.ok(at[0] >= 30_000 && at[0] <= 42_000, `it left at ${at[0]} ms`);
  // Held while no fast call waits, it leaves within one step.
  const held = [];
  const t = clock.now();
  pace({ fastUntil: t + 420_000 });
  pace({ opened: () => clock.now() >= t + 60_000 }).catch(() => held.push(clock.now() - t));
  await clock.run();
  assert.ok(held[0] >= 60_000 && held[0] <= 61_000, `it left after ${held[0]} ms`);
});

// opened reads the bot's rules from the disk, and the calls of one check share it.
test('the calls of one check ask once a turn whether their window has opened', async () => {
  const clock = virtualClock();
  const pace = createPacer({ now: clock.now, sleep: clock.sleep });
  for (let i = 0; i < 4; i++) pace();
  await clock.run();
  let asked = 0;
  const opened = () => { asked += 1; return false; };
  for (let i = 0; i < 3; i++) pace({ opened });
  await clock.run();
  assert.ok(asked <= 8, `asked ${asked} times over three turns`); // some 15 if each of them asked
});

test('before its own window opens a slow call still waits behind the fast ones', async () => {
  const clock = virtualClock();
  const pace = createPacer({ now: clock.now, sleep: clock.sleep });
  for (let i = 0; i < 4; i++) pace();
  await clock.run();
  const order = [];
  const ask = (name, opts) => pace(opts).then(() => order.push(name));
  ask('slow, its window opens later', { ownWindowAt: 100_000 });
  ask('fast 1', { fastUntil: 30_000 });
  ask('fast 2', { fastUntil: 30_000 });
  await clock.run();
  assert.deepEqual(order, ['fast 1', 'fast 2', 'slow, its window opens later']);
});

test('mixed fast and slow calls still stay under 29 in any 5 minutes and 54 in any 10', async () => {
  const clock = virtualClock();
  const pace = createPacer({ now: clock.now, sleep: clock.sleep });
  const at = [];
  const stream = async (n, opts) => {
    for (let i = 0; i < n; i++) {
      await pace(opts(i));
      at.push(clock.now());
      await clock.sleep(1_100);
    }
  };
  const fast = () => ({ fastUntil: clock.now() + 7 * 60_000 });
  stream(60, () => ({}));
  stream(60, fast);
  stream(60, () => ({ ownWindowAt: 120_000 })).catch(() => stream(60, fast)); // from the third minute on, its own window is open
  await clock.run();
  assert.ok(at.length >= 180, `${at.length} calls`);
  const most = span => Math.max(...at.map(a => at.filter(b => b >= a && b < a + span).length));
  assert.ok(most(300_000) <= 29, `${most(300_000)} calls in 5 minutes`);
  assert.ok(most(600_000) <= 54, `${most(600_000)} calls in 10 minutes`);
});

// A computer's clock can be set back by hours, for example when it is put right after a start.
test('a clock that is set back stops neither the pace nor what a release window holds', async () => {
  let t = 10 * 3_600_000;
  let slept = 0;
  const pace = createPacer({ now: () => t, sleep: async ms => { t += ms; slept += ms; } });
  for (let i = 0; i < 4; i++) await pace();
  t -= 3_600_000;
  await pace();
  assert.equal(slept, 12_000);
  await pace({ fastUntil: t + 7 * 60_000 });
  t -= 3_600_000;
  slept = 0;
  await pace();
  assert.equal(slept, 15 * 60_000); // the most that a slow call is ever held
});

test('slow calls are never held more than 15 minutes, whatever end a fast call names', async () => {
  let t = 0;
  const pace = createPacer({ now: () => t, sleep: async ms => { t += ms; } });
  await pace({ fastUntil: 24 * 3_600_000 });
  await pace();
  assert.equal(t, 15 * 60_000);
});

// A restaurant lookup whose caller gave up gives its place in the queue back, and the call behind it keeps the
// turn it would have had.
test('a waiting call whose signal aborts leaves the queue and takes no turn', async () => {
  const clock = virtualClock();
  const pace = createPacer({ now: clock.now, sleep: clock.sleep });
  for (let i = 0; i < 4; i++) pace();
  await clock.run();
  const ac = new AbortController();
  const gone = pace({ signal: ac.signal });
  const order = [];
  pace().then(() => order.push(clock.now()));
  ac.abort();
  await assert.rejects(gone, { name: 'AbortError' });
  await clock.run();
  assert.deepEqual(order, [12_000]);
  await assert.rejects(pace({ signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('listSlots tells the pacer when its fast window ends, or when its own next one opens', async () => {
  const seen = [];
  const page = fakePage({ fetch: () => ({ status: 200, text: '{}', ms: 1 }) });
  const a = createDoorDashAdapter({ page, getTarget: target, pace: async opts => { seen.push(opts); } });
  await a.listSlots({ dates: ['2026-10-31', '2026-11-07'], partySize: 2, fastUntil: 1_000 });
  const opened = () => false;
  const { signal } = new AbortController();
  await a.listSlots({ dates: ['2026-10-31'], partySize: 2, ownWindowAt: 5_000, opened, signal });
  await a.listSlots({ dates: ['2026-10-31'], partySize: 2 });
  assert.deepEqual(seen, [
    { fastUntil: 1_000, ownWindowAt: Infinity, opened: undefined, signal: undefined }, { fastUntil: 1_000, ownWindowAt: Infinity, opened: undefined, signal: undefined },
    { fastUntil: 0, ownWindowAt: 5_000, opened, signal }, { fastUntil: 0, ownWindowAt: Infinity, opened: undefined, signal: undefined }]);
});

// A call can wait minutes in the pacer. When another restaurant got a 429 meanwhile, it is not sent.
test('a call that waited in the pacer is not sent while another restaurant waits out a 429', async () => {
  const t = Date.parse('2026-10-30T14:10:00Z');
  const cooldown = { until: 0 };
  let calls = 0;
  const page = fakePage({ fetch: () => { calls++; return { status: 200, text: '{}', ms: 1 }; } });
  const b = createDoorDashAdapter({ page, getTarget: target, cooldown, now: () => t,
    pace: async () => { cooldown.until = t + 61_000; } }); // the other restaurant was refused while this one waited
  const r = await b.listSlots({ dates: ['2026-10-30', '2026-10-31'], partySize: 2 });
  assert.deepEqual([r.status, r.httpStatus, r.retryAfterSec, calls], ['rate_limited', 429, 61, 0]);
});

// The machine asks for all the party sizes of a slow check at the same time. When their restaurant's window begins, or one of them was
// refused, those that still wait go without an answer, and it must know which dates nobody has looked at.
test('a search that has to leave the queue keeps what it has and says which dates it did not ask for', async () => {
  const dates = ['2026-10-26', '2026-10-27', '2026-10-28'];
  const search = async (clock, opts) => {
    const pace = createPacer({ now: clock.now, sleep: clock.sleep });
    for (let i = 0; i < 3; i++) pace(); // one more goes at once, and the next at 12 s
    const asked = [];
    const page = fakePage({ fetch: ({ url }) => {
      const date = new URLSearchParams(url.split('?')[1]).get('reservation.date');
      asked.push(date);
      return { status: 200, text: `"${link(date, '19:00')}"`, ms: 1 };
    } });
    const r = createDoorDashAdapter({ page, getTarget: target, pace, now: clock.now }).listSlots({ dates, partySize: 2, ...opts });
    await clock.run();
    const { status, slots, unasked } = await r;
    return [status, asked, slots.map(s => s.date), unasked];
  };
  assert.deepEqual(await search(virtualClock(), { ownWindowAt: 5_000 }), ['ok', ['2026-10-26'], ['2026-10-26'], ['2026-10-27', '2026-10-28']]);
  const clock = virtualClock();
  const stop = new AbortController();
  clock.sleep(15_000).then(() => stop.abort());
  assert.deepEqual(await search(clock, { signal: stop.signal }), ['ok', ['2026-10-26', '2026-10-27'], ['2026-10-26', '2026-10-27'], ['2026-10-28']]);
  assert.deepEqual(await search(virtualClock(), { signal: AbortSignal.abort() }), ['ok', [], [], dates]);
  assert.deepEqual(await search(virtualClock(), {}), ['ok', dates, dates, []]);
});

test("each date's answer is handed over as soon as it is there", async () => {
  const log = [];
  const page = fakePage({ fetch: ({ url }) => {
    const date = new URLSearchParams(url.split('?')[1]).get('reservation.date');
    log.push(`asked ${date}`);
    if (date === '2026-10-27') return { status: 500, text: '', ms: 1 };
    return { status: 200, ms: 1, text: date === '2026-10-28' ? DASHPASS_CARD.replaceAll(ORESH, EIGHTY_SIX) : `"${link(date, '19:00')}"` };
  } });
  const r = await createDoorDashAdapter({ page, getTarget: target }).listSlots({ dates: ['2026-10-26', '2026-10-27', '2026-10-28'], partySize: 2,
    onAnswer: a => log.push([a.date, a.slots.map(s => s.time), a.unread.map(u => [u.date, u.count, u.dashpass, u.times])]) });
  // The answer that failed brought nothing.
  assert.deepEqual(log, ['asked 2026-10-26', ['2026-10-26', ['19:00'], []], 'asked 2026-10-27', 'asked 2026-10-28', ['2026-10-28', [], [['2026-10-28', 2, 2, ['20:45', '21:00']]]]]);
  // What it returns in the end holds all of it as before.
  assert.deepEqual([r.status, r.slots.length, r.unread.length], ['error', 1, 1]);
});

test('searches for several party sizes at the same time load the restaurant page once, and none asks before it is there', async () => {
  const log = [];
  let loaded;
  let current = 'about:blank';
  const page = { url: () => current, title: async () => '', frames: () => [],
    goto: u => { log.push(`goto ${u}`); return new Promise((resolve, reject) => { loaded = err => { if (err) reject(err); else { current = u; resolve(); } }; }); },
    evaluate: async (_fn, { url }) => { log.push(`for ${new URLSearchParams(url.split('?')[1]).get('reservation.party_size')}`); return { status: 200, text: '{}', ms: 1 }; } };
  const a = createDoorDashAdapter({ page, getTarget: target });
  const all = () => Promise.allSettled([1, 2, 3].map(partySize => a.listSlots({ dates: ['2026-10-26'], partySize })));
  const first = all();
  await new Promise(r => setImmediate(r));
  assert.deepEqual(log, ['goto https://www.doordash.com/reservations/r/theeightysix']);
  loaded(new Error('page.goto: Timeout 30000ms exceeded'));
  assert.deepEqual((await first).map(x => x.reason?.message), Array(3).fill('page.goto: Timeout 30000ms exceeded'));
  const second = all(); // the next check loads it afresh
  current = log[0].slice('goto '.length); // a tab has the new address before its page is there
  const late = a.listSlots({ dates: ['2026-10-26'], partySize: 4 });
  await new Promise(r => setImmediate(r));
  assert.equal(log.length, 2);
  loaded();
  assert.deepEqual([...await second, { value: await late }].map(x => x.value?.status), ['ok', 'ok', 'ok', 'ok']);
  assert.deepEqual(log.slice(1).sort(), ['for 1', 'for 2', 'for 3', 'for 4', 'goto https://www.doordash.com/reservations/r/theeightysix']);
});

test('listSlots waits for the pacer before every availability call', async () => {
  const order = [];
  const page = fakePage({ fetch: ({ url }) => { order.push(`fetch ${new URLSearchParams(url.split('?')[1]).get('reservation.date')}`); return { status: 200, text: '{}', ms: 1 }; } });
  await createDoorDashAdapter({ page, getTarget: target, pace: async () => { order.push('pace'); } })
    .listSlots({ dates: ['2026-10-22', '2026-10-23'], partySize: 2 });
  assert.deepEqual(order, ['pace', 'fetch 2026-10-22', 'pace', 'fetch 2026-10-23']);
});

test('a 429 for one DoorDash restaurant makes the others wait out its retry-after without calling', async () => {
  let t = Date.parse('2026-10-22T21:00:00Z');
  const cooldown = { until: 0 };
  const calls = { a: 0, b: 0 };
  const a = createDoorDashAdapter({ page: fakePage({ fetch: () => { calls.a++; return { status: 429, text: '', ms: 1, retryAfter: '120' }; } }), getTarget: target, cooldown, now: () => t });
  const b = createDoorDashAdapter({ page: fakePage({ fetch: () => { calls.b++; return { status: 200, text: '{}', ms: 1 }; } }), getTarget: target, cooldown, now: () => t });
  assert.equal((await a.listSlots({ dates: ['2026-10-22'], partySize: 2 })).status, 'rate_limited');
  t += 30_000;
  const waited = await b.listSlots({ dates: ['2026-10-22'], partySize: 2 });
  assert.deepEqual([waited.status, waited.httpStatus, waited.retryAfterSec, calls.b], ['rate_limited', 429, 90, 0]);
  t += 91_000;
  assert.equal((await b.listSlots({ dates: ['2026-10-22'], partySize: 2 })).status, 'ok');
  assert.equal(calls.b, 1);
});

// The watch window's anonymous session (its cookie, ddweb_session_id) runs out after about a day, and a search without
// one gets 401. The bot loaded the restaurant page once per run, so on a run longer than that every search got 401 and
// was read as a lapsed login (2026-12-15). A page load gives a window without the cookie a new one and keeps one that
// is still good, so the old one is cleared first (2026-12-18). The pace and the rest after a 429 stay the same with a
// new session.
import { WATCH_RENEW_LEFT_MS, WATCH_AGE_GAP_MS, WATCH_QUIET_MS, WATCH_RETRY_GAP_MS, WATCH_RETRY_MAX_MS, WATCH_LOAD_RETRY_MS, WATCH_CALL_LIMIT_MS,
  createWatchSession } from '../src/platforms/doordash.mjs';
const HOUR = 3_600_000;
const MIN = 60_000;
const SESSION = 'ddweb_session_id';
function clock(start = Date.parse('2026-12-18T16:00:00Z')) {
  let t = start;
  return { now: () => t, at: ms => { t = start + ms; } };
}
const OK = { status: 200, text: '{}', ms: 1 };
const REFUSED = { status: 401, text: '', ms: 1 };
// A watch window as DoorDash's was on 2026-12-18: a page load gives it a session cookie for 23 hours when it has
// none and keeps one it has; a search answers only with that cookie, as it stood when the search was sent. Its tabs and
// its cookie clearing share one log; failLoads makes that many page loads time out; holdLoads() keeps page loads
// waiting until the function it returns is called (with an error, the load fails), holdClears() likewise the cookie
// clearing (logged when it is sent),
// and holdCookieReads() leaves every cookie read unanswered. A page load ends the searches that are still out in its tab, as
// Chrome does. A failed load leaves the tab where it was, or on Chrome's
// error page with errorPage set. watch: the session state its restaurants share, as in the
// bot. Cookies are read by address, as Playwright reads them.
function fakeWindow(c, { answer = live => (live ? OK : REFUSED), lifetime = 23 * HOUR } = {}) {
  const w = { jar: [], log: [], loadLimits: [], failLoads: 0, watch: createWatchSession(), loadGate: null, clearGate: null, readGate: null };
  const hold = key => () => {
    let open, fail;
    w[key] = new Promise((yes, no) => { open = yes; fail = no; });
    return err => { w[key] = null; if (err) fail(err); else open(); };
  };
  w.holdLoads = hold('loadGate');
  w.holdClears = hold('clearGate');
  w.holdCookieReads = () => { w.readGate = new Promise(() => {}); };
  const live = () => w.jar.filter(k => k.expires * 1000 > c.now());
  const onHost = (host, domain) => (domain.startsWith('.') ? host === domain.slice(1) || host.endsWith(domain) : host === domain);
  const ours = k => k.name === SESSION && onHost('www.doordash.com', k.domain);
  const hasSession = () => live().some(ours);
  const context = {
    cookies: async urls => {
      if (w.readGate) await w.readGate;
      const hosts = [].concat(urls ?? []).map(u => new URL(u).hostname);
      return live().filter(k => !hosts.length || hosts.some(h => onHost(h, k.domain))).map(k => ({ ...k }));
    },
    clearCookies: async ({ name, domain } = {}) => {
      w.log.push('clear');
      if (w.clearGate) await w.clearGate;
      const match = (filter, value) => filter === undefined || (filter instanceof RegExp ? filter.test(value) : filter === value);
      for (let i = w.jar.length - 1; i >= 0; i--) if (match(name, w.jar[i].name) && match(domain, w.jar[i].domain)) w.jar.splice(i, 1);
    },
  };
  w.session = () => live().find(ours);
  // A page load is logged when it ends. fetchGate: { p }, a promise this tab's searches wait for after they are sent,
  // while p is set.
  w.tab = (name = 'watch', { fetchGate } = {}) => {
    let current = 'about:blank';
    const out = new Set(); // the searches that wait for their answer: what ends each of them
    return {
      url: () => current,
      context: () => context,
      goto: async (u, { timeout } = {}) => {
        w.loadLimits.push(timeout);
        if (w.loadGate) await w.loadGate;
        w.log.push(`${name} goto`);
        if (w.failLoads > 0) {
          w.failLoads--;
          if (w.errorPage) current = 'chrome-error://chromewebdata/';
          throw new Error('page.goto: Timeout 30000ms exceeded');
        }
        current = u;
        for (const end of out) end(new Error('page.evaluate: Execution context was destroyed, most likely because of a navigation.'));
        if (!hasSession()) w.jar.push({ name: SESSION, domain: '.doordash.com', expires: (c.now() + lifetime) / 1000 });
      },
      evaluate: (_fn, arg) => new Promise((resolve, reject) => {
        out.add(reject);
        (async () => {
          w.log.push(`${name} fetch`);
          const sent = answer(hasSession(), arg);
          if (fetchGate?.p) await fetchGate.p;
          return sent;
        })().then(resolve, reject).finally(() => out.delete(reject));
      }),
      title: async () => 'DoorDash',
      frames: () => [],
    };
  };
  return w;
}
const search = (a, more = {}) => a.listSlots({ dates: ['2026-12-19'], partySize: 2, ...more });
const watching = (c, w, more = {}, tab = w.tab()) => createDoorDashAdapter({ page: fakePage(), watchPage: tab, getTarget: target, now: c.now, watch: w.watch, ...more });
const other = { slug: 'thecornerstore', storeId: 'c0ffee00-0000-4000-8000-000000000001' };
const settle = () => new Promise(r => setImmediate(r));
// A search that must end: each of its steps follows the one before, so it has ended once the event loop has gone round a few
// times, however slow the machine is. One that would hang fails its test instead of stalling the run.
const within = p => Promise.race([p, (async () => {
  for (let i = 0; i < 20; i++) await settle();
  throw new Error('no answer');
})()]);
// The time limit for Chrome (sessionLimitMs) runs on the test's own clock, and passes when the test says so.
const limitPasses = async (t, ms) => {
  await settle(); // Chrome has been asked by now
  t.mock.timers.tick(ms);
};

test("a slow search starts the watch window's session over once its cookie has 11 hours left", async () => {
  assert.equal(WATCH_RENEW_LEFT_MS, 11 * HOUR); // at 12 of its 23 hours: far from its end, whenever the bot started
  const c = clock();
  const events = [];
  const w = fakeWindow(c);
  const a = watching(c, w, { log: e => events.push(e) });
  await search(a); // the first load gives the window its session
  c.at(12 * HOUR - 1);
  await search(a);
  assert.deepEqual(w.log, ['watch goto', 'watch fetch', 'watch fetch']);
  c.at(12 * HOUR);
  assert.equal((await search(a)).status, 'ok');
  assert.deepEqual(w.log.slice(3), ['clear', 'watch goto', 'watch fetch']);
  assert.equal(w.session().expires * 1000, c.now() + 23 * HOUR);
  assert.deepEqual(events, [{ kind: 'watch_session_renewed', reason: 'age' }]);
});

test("starting the session over clears only DoorDash's session cookie in the watch window", async () => {
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w);
  await search(a);
  const later = (c.now() + 48 * HOUR) / 1000;
  w.jar.push({ name: 'dd_device_id', domain: 'www.doordash.com', expires: later }, { name: 'ab', domain: '.resy.com', expires: later },
    { name: SESSION, domain: '.resy.com', expires: later });
  c.at(12 * HOUR);
  await search(a);
  assert.equal(w.log.filter(x => x === 'clear').length, 1);
  assert.deepEqual(w.jar.map(k => `${k.name} ${k.domain} ${k.expires * 1000 - c.now() > 22 * HOUR}`).sort(),
    ['ab .resy.com true', 'dd_device_id www.doordash.com true', `${SESSION} .doordash.com true`, `${SESSION} .resy.com true`]);
});

test("restaurants watching from one window start its session over once, by the age of the window's cookie", async () => {
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w);
  await search(a); // the window's session is born
  c.at(10 * HOUR);
  const b = watching(c, w, { getTarget: () => other }, w.tab('late'));
  await search(b); // attached later: its page load keeps the window's 10-hour-old session
  c.at(12 * HOUR);
  await search(b); // its page is 2 hours old, the window's cookie 12
  await search(a); // the cookie is new again
  assert.deepEqual(w.log, ['watch goto', 'watch fetch', 'late goto', 'late fetch', 'clear', 'late goto', 'late fetch', 'watch fetch']);
});

test('a fast search never starts the session over, nor a slow one within 15 minutes of its own window', async () => {
  assert.equal(WATCH_QUIET_MS, 15 * MIN);
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w);
  await search(a);
  c.at(13 * HOUR);
  await search(a, { fastUntil: c.now() + 5 * MIN });
  await search(a, { ownWindowAt: c.now() + WATCH_QUIET_MS });
  assert.equal(w.log.includes('clear'), false);
  await search(a, { ownWindowAt: c.now() + WATCH_QUIET_MS + 1 });
  assert.equal(w.log.filter(x => x === 'clear').length, 1);
});

test('a watch window whose session cookie cannot be read is not started over for its age', async () => {
  const c = clock();
  const w = fakeWindow(c, { answer: () => OK }); // DoorDash answering without the cookie
  const a = watching(c, w);
  await search(a);
  w.jar.length = 0;
  c.at(13 * HOUR);
  assert.equal((await search(a)).status, 'ok');
  assert.equal(w.log.includes('clear'), false);
});

test('a search refused with 401 starts the session over and asks once more', async () => {
  const c = clock();
  const events = [];
  const w = fakeWindow(c, { answer: live => (live ? { status: 200, text: `"${link('2026-12-19', '19:00')}"`, ms: 1 } : REFUSED) });
  let paced = 0;
  const a = watching(c, w, { log: e => events.push(e), pace: async () => { paced++; } });
  await search(a);
  c.at(23 * HOUR); // the cookie has run out
  const r = await search(a);
  assert.deepEqual([r.status, r.httpStatus, r.slots.map(s => s.time), r.watchTab], ['ok', 200, ['19:00'], undefined]);
  assert.deepEqual(w.log.slice(2), ['watch fetch', 'clear', 'watch goto', 'watch fetch']);
  assert.equal(paced, 3); // the second ask waits for the pacer like any other
  assert.deepEqual(events, [{ kind: 'watch_session_renewed', reason: 'refused' }]);
});

test('a 401 that a new session gets too is reported as asked by the watch tab, not the account', async () => {
  const c = clock();
  const w = fakeWindow(c, { answer: () => REFUSED });
  const a = watching(c, w);
  const r = await a.listSlots({ dates: ['2026-12-19', '2026-12-20'], partySize: 2 });
  assert.deepEqual([r.status, r.httpStatus, r.watchTab], ['logged_out', 401, true]);
  assert.deepEqual(w.log, ['watch goto', 'watch fetch', 'clear', 'watch goto', 'watch fetch']);
});

test('new sessions after a 401 come 10 minutes apart, twice as far after each that got one too, up to 2 hours', async () => {
  assert.deepEqual([WATCH_RETRY_GAP_MS, WATCH_RETRY_MAX_MS], [10 * MIN, 2 * HOUR]);
  const c = clock();
  let refuse = false;
  const w = fakeWindow(c, { answer: live => (live && !refuse ? OK : REFUSED) });
  const a = watching(c, w);
  await search(a);
  refuse = true;
  const renewsAt = async ms => { c.at(ms); const n = w.log.length; await search(a); return w.log.slice(n).includes('clear'); };
  // New sessions at 60, 80, 120, 200 and 320 minutes: gaps of 20, 40, 80, then 120 instead of 160.
  for (const [ms, renews] of [[60 * MIN, true], [80 * MIN - 1, false], [80 * MIN, true], [120 * MIN - 1, false], [120 * MIN, true],
    [200 * MIN - 1, false], [200 * MIN, true], [320 * MIN - 1, false], [320 * MIN, true]]) {
    assert.equal(await renewsAt(ms), renews, `at ${ms / MIN} minutes`);
  }
});

test('a search that answers brings the wait between new sessions back to 10 minutes', async () => {
  const c = clock();
  let refuse = true;
  const w = fakeWindow(c, { answer: live => (live && !refuse ? OK : REFUSED) });
  const a = watching(c, w);
  await search(a); // refused, started over, refused again: the next new session would wait 20 minutes
  refuse = false;
  c.at(5 * MIN);
  assert.equal((await search(a)).status, 'ok');
  refuse = true;
  c.at(10 * MIN);
  const n = w.log.length;
  await search(a);
  assert.deepEqual(w.log.slice(n), ['watch fetch', 'clear', 'watch goto', 'watch fetch']);
});

test('a 401 is not met with a new session while another restaurant waits out a 429', async () => {
  const c = clock();
  const cooldown = { until: 0 };
  let n = 0;
  const w = fakeWindow(c, { answer: () => { n += 1; if (n === 2) cooldown.until = c.now() + 61_000; return n === 1 ? OK : REFUSED; } });
  const a = watching(c, w, { cooldown });
  await search(a);
  c.at(HOUR);
  const r = await search(a);
  assert.deepEqual([r.status, r.httpStatus], ['logged_out', 401]);
  assert.deepEqual(w.log.slice(2), ['watch fetch']);
});

test('the second ask after a new session is not sent while another restaurant waits out a 429', async () => {
  const c = clock();
  const cooldown = { until: 0 };
  const w = fakeWindow(c);
  let paced = 0;
  const a = watching(c, w, { cooldown, pace: async () => { paced += 1; if (paced === 3) cooldown.until = c.now() + 61_000; } });
  await search(a);
  c.at(23 * HOUR);
  const r = await search(a);
  assert.deepEqual([r.status, r.httpStatus, r.retryAfterSec], ['rate_limited', 429, 61]);
  assert.deepEqual(w.log.slice(2), ['watch fetch', 'clear', 'watch goto']);
});

test('a second ask that meets a 429 does not lengthen the wait between new sessions', async () => {
  const c = clock();
  const cooldown = { until: 0 };
  const w = fakeWindow(c, { answer: () => REFUSED });
  let paced = 0;
  const a = watching(c, w, { cooldown, pace: async () => { paced += 1; if (paced === 2) cooldown.until = c.now() + 61_000; } });
  await search(a); // refused, a new session, and its ask waits out another restaurant's 429: nothing learned
  c.at(WATCH_RETRY_GAP_MS);
  const n = w.log.length;
  await search(a);
  assert.deepEqual(w.log.slice(n), ['watch fetch', 'clear', 'watch goto', 'watch fetch']);
});

// A page load can time out, while every DoorDash restaurant waits for the same new session. The cookie went before
// the load failed, so none of them sees a table until a page loads; the next try comes 2 minutes later, not after the
// 10 minutes kept for sessions that loaded and got a 401 too.
test('a new session whose page load fails is logged, the search still returns, and the next try comes 2 minutes later', async () => {
  assert.equal(WATCH_LOAD_RETRY_MS, 2 * MIN);
  const c = clock();
  const events = [];
  const w = fakeWindow(c);
  const a = watching(c, w, { log: e => events.push(e) });
  await search(a);
  c.at(12 * HOUR);
  w.failLoads = 1;
  const r = await search(a); // the cookies went before the load failed, so the search meets a 401
  assert.deepEqual([r.status, r.watchTab], ['logged_out', true]);
  assert.deepEqual(events, [{ kind: 'watch_session_failed', reason: 'age', error: 'page.goto: Timeout 30000ms exceeded' }]);
  c.at(12 * HOUR + WATCH_LOAD_RETRY_MS - 1);
  let n = w.log.length;
  await search(a);
  assert.deepEqual(w.log.slice(n), ['watch fetch']);
  c.at(12 * HOUR + WATCH_LOAD_RETRY_MS);
  n = w.log.length;
  assert.equal((await search(a)).status, 'ok');
  assert.deepEqual(w.log.slice(n), ['watch fetch', 'clear', 'watch goto', 'watch fetch']);
});

test('a refused search whose new session fails to load keeps its 401 and asks no more', async () => {
  const c = clock();
  const events = [];
  const w = fakeWindow(c);
  const a = watching(c, w, { log: e => events.push(e) });
  await search(a);
  c.at(23 * HOUR);
  w.failLoads = 1;
  const r = await search(a);
  assert.deepEqual([r.status, r.httpStatus, r.watchTab], ['logged_out', 401, true]);
  assert.deepEqual(w.log.slice(2), ['watch fetch', 'clear', 'watch goto']);
  assert.deepEqual(events.map(e => [e.kind, e.reason]), [['watch_session_failed', 'refused']]);
});

test("an adapter watching from the logged-in tab never starts a session over: a 401 there may be the account's login", async () => {
  const c = clock();
  const page = fakePage({ fetch: () => REFUSED }); // its cookies are the account's
  const a = createDoorDashAdapter({ page, getTarget: target, now: c.now });
  c.at(13 * HOUR);
  const r = await search(a);
  assert.deepEqual([r.status, r.httpStatus, r.watchTab], ['logged_out', 401, undefined]);
  assert.deepEqual(page.calls.map(x => x[0]), ['fetch']);
});

// The cookie is the whole window's, so one restaurant's new session cuts every other's searches until its page loads.
// None starts one by age while any restaurant sharing the window is in its fast window, or within 15 minutes of one's
// start.
test("no restaurant starts the window's session over by age near another restaurant's fast window", async () => {
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w); // no window of its own
  const b = watching(c, w, { getTarget: () => other }, w.tab('b'));
  await search(a);
  await search(b);
  const opens = 13 * HOUR + 10 * MIN;
  c.at(13 * HOUR);
  await search(b, { ownWindowAt: Date.parse('2026-12-18T16:00:00Z') + opens }); // b's window opens in 10 minutes
  await search(a);
  c.at(opens + 30_000); // b's window has opened; its first fast search has not come (b was switched off, say)
  await search(a);
  c.at(opens + WATCH_QUIET_MS);
  await search(a);
  assert.equal(w.log.includes('clear'), false);
  c.at(opens + WATCH_QUIET_MS + 1); // 15 minutes from the start of b's window have passed
  await search(a);
  assert.deepEqual(w.log.slice(-3), ['clear', 'watch goto', 'watch fetch']);
});

test("no restaurant starts the window's session over by age while another's fast window lasts", async () => {
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w);
  const b = watching(c, w, { getTarget: () => other }, w.tab('b'));
  await search(a);
  await search(b);
  c.at(13 * HOUR);
  await search(b, { fastUntil: c.now() + 30 * MIN }); // a long window, past the 15 minutes from its start
  c.at(13 * HOUR + 30 * MIN - 1);
  await search(a);
  assert.equal(w.log.includes('clear'), false);
  c.at(13 * HOUR + 30 * MIN);
  await search(a);
  assert.deepEqual(w.log.slice(-3), ['clear', 'watch goto', 'watch fetch']);
});

test('two restaurants whose age checks overlap start one new session', async () => {
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w);
  const b = watching(c, w, { getTarget: () => other }, w.tab('b'));
  await search(a);
  await search(b);
  c.at(12 * HOUR);
  const [ra, rb] = await Promise.all([search(a), search(b)]); // both read the old cookie before either clears it
  assert.deepEqual([ra.status, rb.status], ['ok', 'ok']);
  assert.equal(w.log.filter(x => x === 'clear').length, 1);
});

// New sessions were each restaurant's own business, so one could clear the cookie another had just made, or two could
// start one at once.
test("a search waits for a new session another restaurant has under way instead of starting one of its own", async () => {
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w);
  const b = watching(c, w, { getTarget: () => other }, w.tab('b'));
  await search(a);
  await search(b);
  c.at(12 * HOUR);
  const open = w.holdLoads();
  const pa = search(a); // starts the new session; its page load waits
  await settle();
  const pb = search(b);
  await settle();
  open();
  const [ra, rb] = await Promise.all([pa, pb]);
  assert.deepEqual([ra.status, rb.status], ['ok', 'ok']);
  assert.equal(w.log.filter(x => x === 'clear').length, 1);
  assert.ok(w.log.indexOf('b fetch', 4) > w.log.indexOf('watch goto', 4)); // never sent between the clearing and the load
});

test("a 401 for a search sent before another restaurant's new session asks again on it, without clearing", async () => {
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w);
  const held = { p: null };
  const b = watching(c, w, { getTarget: () => other }, w.tab('b', { fetchGate: held }));
  await search(a);
  await search(b); // b's tab loads; the window keeps a's session
  c.at(23 * HOUR); // the cookie has run out
  let open;
  held.p = new Promise(r => { open = r; });
  const pb = search(b); // goes out without the cookie; its answer is held
  await settle();
  held.p = null;
  assert.equal((await search(a)).status, 'ok'); // refused, a new session, asked again
  open();
  const rb = await pb;
  assert.deepEqual([rb.status, rb.httpStatus], ['ok', 200]);
  assert.equal(w.log.filter(x => x === 'clear').length, 1);
});

// If DoorDash's cookie lasted 11 hours or less, every age check would start one.
test('new sessions for age come at least 6 hours apart, however short the cookie DoorDash gives', async () => {
  assert.equal(WATCH_AGE_GAP_MS, 6 * HOUR);
  const c = clock();
  const w = fakeWindow(c, { lifetime: 10 * HOUR });
  const a = watching(c, w);
  await search(a);
  const renewsAt = async ms => { c.at(ms); const n = w.log.length; await search(a); return w.log.slice(n).includes('clear'); };
  for (const [ms, renews] of [[MIN, true], [MIN + 10 * MIN, false], [MIN + 6 * HOUR - 1, false], [MIN + 6 * HOUR, true]]) {
    assert.equal(await renewsAt(ms), renews, `at ${ms / MIN} minutes`);
  }
});

test('a 401 inside a fast window still starts the session over: without it the window sees nothing', async () => {
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w);
  await search(a);
  c.at(23 * HOUR);
  const r = await search(a, { fastUntil: c.now() + 5 * MIN });
  assert.equal(r.status, 'ok');
  assert.deepEqual(w.log.slice(2), ['watch fetch', 'clear', 'watch goto', 'watch fetch']);
});

test('a new session whose page load failed does not lengthen the wait; one that loads and is refused too does', async () => {
  const c = clock();
  let refuse = false;
  const w = fakeWindow(c, { answer: live => (live && !refuse ? OK : REFUSED) });
  const a = watching(c, w);
  await search(a);
  c.at(23 * HOUR); // the cookie has run out
  w.failLoads = 1;
  await search(a); // refused; the new session's page load fails
  c.at(23 * HOUR + WATCH_LOAD_RETRY_MS);
  refuse = true;
  let n = w.log.length;
  await search(a); // refused; the page loads this time, and the new session is refused too
  assert.deepEqual(w.log.slice(n), ['watch fetch', 'clear', 'watch goto', 'watch fetch']);
  const next = 23 * HOUR + WATCH_LOAD_RETRY_MS + 2 * WATCH_RETRY_GAP_MS; // 20 minutes now, not 40
  c.at(next - 1);
  n = w.log.length;
  await search(a);
  assert.deepEqual(w.log.slice(n), ['watch fetch']);
  c.at(next);
  n = w.log.length;
  await search(a);
  assert.deepEqual(w.log.slice(n), ['watch fetch', 'clear', 'watch goto', 'watch fetch']);
});

// playwright-core 1.64 sends the cookie calls with no timeout of their own, and every DoorDash restaurant waits for a new
// session under way, so one call Chrome never answered would stall them all.
test('a new session that Chrome never answers is given up after its time limit, and every search goes on', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  assert.equal(WATCH_CALL_LIMIT_MS, 45_000);
  const c = clock();
  const events = [];
  const w = fakeWindow(c);
  const a = watching(c, w, { log: e => events.push(e), sessionLimitMs: 20 });
  const b = watching(c, w, { getTarget: () => other, sessionLimitMs: 20 }, w.tab('b'));
  await search(a);
  await search(b);
  c.at(12 * HOUR);
  const answer = w.holdClears();
  const both = Promise.all([search(a), search(b)]);
  await limitPasses(t, 20);
  const [ra, rb] = await within(both);
  assert.deepEqual([ra.status, rb.status], ['ok', 'ok']); // the cookie was never cleared
  assert.deepEqual(events.map(e => [e.kind, e.reason]), [['watch_session_failed', 'age']]);
  assert.match(events[0].error, /no answer in 0\.02 s/);
  answer(); // Chrome answers at last; the page is not loaded after the bot gave up
  await settle();
  assert.equal(w.log.filter(x => x === 'watch goto').length, 1);
  c.at(12 * HOUR + WATCH_LOAD_RETRY_MS); // the late clear took the cookie; the next try comes 2 minutes after the give-up
  const n = w.log.length;
  assert.equal((await within(search(a))).status, 'ok');
  assert.deepEqual(w.log.slice(n), ['watch fetch', 'clear', 'watch goto', 'watch fetch']);
});

test("a watch session whose cookie Chrome never reads is not started over, and the search goes on", async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w, { sessionLimitMs: 20 });
  await search(a);
  c.at(12 * HOUR);
  w.holdCookieReads();
  const p = search(a);
  await limitPasses(t, 20);
  assert.equal((await within(p)).status, 'ok');
  assert.equal(w.log.includes('clear'), false);
});

test('a watch tab a failed new session left on an error page loads again at its next search, and later 401s wait as usual', async () => {
  const c = clock();
  let refuse = false;
  const w = fakeWindow(c, { answer: live => (live && !refuse ? OK : REFUSED) });
  const a = watching(c, w);
  await search(a);
  c.at(12 * HOUR);
  w.failLoads = 1;
  w.errorPage = true;
  await search(a); // the new session's page fails and leaves the tab on Chrome's error page
  c.at(12 * HOUR + MIN);
  let n = w.log.length;
  assert.equal((await search(a)).status, 'ok');
  assert.deepEqual(w.log.slice(n), ['watch goto', 'watch fetch']); // loaded again; nothing to clear
  refuse = true;
  c.at(12 * HOUR + WATCH_LOAD_RETRY_MS + MIN);
  n = w.log.length;
  await search(a);
  assert.deepEqual(w.log.slice(n), ['watch fetch']); // a page has loaded since, so the usual 10 minutes
});

// The 2-minute try after a page that did not load never backed off, so pages that kept failing while searches
// answered 401 cost a page load every 2 minutes for as long as it lasted.
test('new sessions whose pages keep failing to load come 2, 4, 8 minutes apart and so on, up to 2 hours', async () => {
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w);
  await search(a);
  c.at(23 * HOUR); // the cookie has run out
  w.failLoads = 100;
  await search(a); // refused; the new session's page fails
  let at = 23 * HOUR;
  for (const gap of [2, 4, 8, 16, 32, 64, 120, 120].map(m => m * MIN)) {
    c.at(at + gap - 1);
    let n = w.log.length;
    await search(a);
    assert.deepEqual(w.log.slice(n), ['watch fetch'], `not before ${gap / MIN} minutes`);
    c.at(at + gap);
    n = w.log.length;
    await search(a);
    assert.deepEqual(w.log.slice(n), ['watch fetch', 'clear', 'watch goto'], `after ${gap / MIN} minutes`);
    at += gap;
  }
});

test('a page that loads again starts the tries after a failed page at 2 minutes again', async () => {
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w);
  await search(a);
  c.at(23 * HOUR);
  w.failLoads = 2;
  await search(a); // fails
  c.at(23 * HOUR + 2 * MIN);
  await search(a); // fails again: the next would come 4 minutes on
  c.at(23 * HOUR + 6 * MIN);
  assert.equal((await search(a)).status, 'ok'); // loads
  c.at(46 * HOUR + 6 * MIN); // that cookie has run out too
  w.failLoads = 1;
  await search(a); // fails
  c.at(46 * HOUR + 8 * MIN);
  const n = w.log.length;
  assert.equal((await search(a)).status, 'ok');
  assert.deepEqual(w.log.slice(n), ['watch fetch', 'clear', 'watch goto', 'watch fetch']);
});

// A session that answers is a session that works, whatever the last new session did.
test('a search that answers after a new session was given up brings back the usual wait after a 401', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const c = clock();
  let refuse = false;
  const w = fakeWindow(c, { answer: live => (live && !refuse ? OK : REFUSED) });
  const a = watching(c, w, { sessionLimitMs: 20 });
  await search(a);
  c.at(12 * HOUR);
  w.holdClears(); // never answered: the cookie stays
  const p = search(a);
  await limitPasses(t, 20);
  assert.equal((await within(p)).status, 'ok');
  refuse = true;
  c.at(12 * HOUR + 3 * MIN);
  const n = w.log.length;
  await search(a);
  assert.deepEqual(w.log.slice(n), ['watch fetch']); // 10 minutes, not 2
});

// A page load that outlasts the limit would land after the bot gave up.
test("a new session's page load is given what is left of the time limit, and never more than Playwright's 30 s", async () => {
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w);
  await search(a);
  c.at(12 * HOUR);
  await search(a);
  assert.deepEqual(w.loadLimits.slice(1), [30_000]);
  const b = watching(c, w, { getTarget: () => other, sessionLimitMs: 20 }, w.tab('b'));
  await search(b);
  c.at(30 * HOUR); // six hours after the last new session, with 5 hours left
  await search(b);
  const last = w.loadLimits.at(-1);
  assert.ok(last > 0 && last <= 20, `given ${last} ms`);
});

test('a clear Chrome refuses after the bot gave up leaves no unhandled rejection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w, { sessionLimitMs: 20 });
  await search(a);
  c.at(12 * HOUR);
  const loose = [];
  const note = e => loose.push(e);
  process.on('unhandledRejection', note);
  try {
    const answer = w.holdClears();
    const p = search(a);
    await limitPasses(t, 20);
    await within(p);
    answer(new Error('Target page, context or browser has been closed'));
    await settle();
    await settle();
  } finally {
    process.off('unhandledRejection', note);
  }
  assert.deepEqual(loose, []);
});

// An answer to a search sent on the old session says nothing about the new one.
test('an answer to a search sent before a new session does not count as that session working', async () => {
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w);
  const held = { p: null };
  const b = watching(c, w, { getTarget: () => other }, w.tab('b', { fetchGate: held }));
  await search(a);
  await search(b);
  c.at(11 * HOUR + 59 * MIN);
  let open;
  held.p = new Promise(r => { open = r; });
  const pb = search(b); // 11 hours 1 minute left: no new session; its search goes out and its answer is held
  await settle();
  held.p = null;
  c.at(12 * HOUR);
  w.failLoads = 1;
  await search(a); // a new session whose page fails: the window has no cookie now
  open();
  assert.equal((await pb).status, 'ok'); // b's answer, from the old session
  c.at(12 * HOUR + WATCH_LOAD_RETRY_MS);
  const n = w.log.length;
  assert.equal((await search(a)).status, 'ok');
  assert.deepEqual(w.log.slice(n), ['watch fetch', 'clear', 'watch goto', 'watch fetch']); // 2 minutes, not 10
});

// The page load's limit is what the clear left of it, and never 0, which Playwright reads as no limit at all.
test("a new session's page load gets only what the clear left of the time limit", async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w, { sessionLimitMs: 1000 });
  await search(a);
  c.at(12 * HOUR);
  const answer = w.holdClears();
  const p = search(a);
  await limitPasses(t, 200); // the clear takes a fifth of it
  answer();
  await within(p);
  assert.equal(w.loadLimits.at(-1), 800);
});

test("a new session's page load never gets a limit of 0, even if the wall clock jumps forward", async () => {
  const c = clock();
  const w = fakeWindow(c);
  const a = watching(c, w, { sessionLimitMs: 1000 });
  await search(a);
  c.at(12 * HOUR);
  const answer = w.holdClears();
  const p = search(a);
  await settle();
  const realNow = Date.now;
  Date.now = () => realNow() + 60_000;
  try {
    answer();
    await settle();
  } finally {
    Date.now = realNow;
  }
  await within(p);
  assert.equal(w.loadLimits.at(-1), 1);
});

test('a new session that answers after a 401 brings back the usual wait at once', async () => {
  const c = clock();
  let refuse = false;
  const w = fakeWindow(c, { answer: live => (live && !refuse ? OK : REFUSED) });
  const a = watching(c, w);
  await search(a);
  c.at(23 * HOUR);
  refuse = true;
  await search(a); // refused; a new session, refused too: the wait doubles to 20 minutes
  refuse = false;
  c.at(23 * HOUR + 2 * WATCH_RETRY_GAP_MS);
  w.jar.length = 0; // the cookie is gone
  await search(a); // refused; a new session, which answers
  c.at(23 * HOUR + 3 * WATCH_RETRY_GAP_MS);
  w.jar.length = 0;
  const n = w.log.length;
  assert.equal((await search(a)).status, 'ok');
  assert.deepEqual(w.log.slice(n), ['watch fetch', 'clear', 'watch goto', 'watch fetch']); // 10 minutes, not 20
});

// The slow checks of the DoorDash restaurants ask every party size for every date, so slow calls are nearly
// always waiting for the pacer. A restaurant lookup queued behind them took about 90 s for its two turns, past
// the 55 s Claude Desktop's add_restaurant waits (2026-12-21). A person waits on a lookup; the waiting slow
// checks slip two turns (about 24 s) for each lookup. The pace stays the same.
test("a lookup's turn goes ahead of slow calls already waiting, at the same rate", async () => {
  const clock = virtualClock();
  const pace = createPacer({ now: clock.now, sleep: clock.sleep });
  for (let i = 0; i < 4; i++) pace(); // the burst is used up
  await clock.run();
  const order = [];
  pace().then(() => order.push(['slow 1', clock.now()]));
  pace().then(() => order.push(['slow 2', clock.now()]));
  pace({ first: true }).then(() => order.push(['lookup', clock.now()]));
  await clock.run();
  assert.deepEqual(order, [['lookup', 12_000], ['slow 1', 24_000], ['slow 2', 36_000]]);
});

test("a fast window's call still goes before a waiting lookup, which waits out the window's hold", async () => {
  const clock = virtualClock();
  const pace = createPacer({ now: clock.now, sleep: clock.sleep });
  for (let i = 0; i < 4; i++) pace();
  await clock.run();
  const order = [];
  pace({ first: true }).then(() => order.push(['lookup', clock.now()]));
  pace({ fastUntil: 30_000 }).then(() => order.push(['fast', clock.now()]));
  await clock.run();
  assert.deepEqual(order, [['fast', 12_000], ['lookup', 30_000]]);
});

// A fast call can outlive its window while it waits for a turn, and then holds nothing back. It still goes before
// a lookup that is waiting.
test("a fast call whose window ended while it waited still goes before a waiting lookup", async () => {
  const clock = virtualClock();
  const pace = createPacer({ now: clock.now, sleep: clock.sleep });
  for (let i = 0; i < 4; i++) pace();
  await clock.run();
  const order = [];
  pace({ first: true }).then(() => order.push(['lookup', clock.now()]));
  pace({ fastUntil: 5_000 }).then(() => order.push(['fast', clock.now()]));
  await clock.run();
  assert.deepEqual(order, [['fast', 12_000], ['lookup', 24_000]]);
});

// The party sizes of a check are asked for at the same time and in one tab. When one of them gets a 401, the page is loaded again for a
// new session, and that ends the searches of the others.
test('the searches that a new session cuts off are asked again', async () => {
  const c = clock();
  const loads = () => w.log.filter(x => x === 'watch goto').length;
  const w = fakeWindow(c, { answer: (_live, { url }) => (loads() > 1 ? OK : url.includes('party_size=1') ? REFUSED : new Promise(() => {})) });
  const a = watching(c, w);
  const all = await within(Promise.allSettled([1, 2, 3].map(partySize => search(a, { partySize }))));
  assert.deepEqual(all.map(x => x.value?.status ?? x.reason.message), ['ok', 'ok', 'ok']);
  assert.deepEqual(w.log, ['watch goto', 'watch fetch', 'watch fetch', 'watch fetch', 'clear', 'watch goto', 'watch fetch', 'watch fetch', 'watch fetch']);
});

test('a search that fails without a new session fails the check, also when it is asked again', async () => {
  const closed = () => { throw new Error('page.evaluate: Target page, context or browser has been closed'); };
  const c = clock();
  await assert.rejects(within(search(watching(c, fakeWindow(c, { answer: closed })))), /has been closed/);
  let asked = 0;
  const w = fakeWindow(c, { answer: () => { asked += 1; return asked === 1 ? REFUSED : closed(); } });
  await assert.rejects(within(search(watching(c, w))), /has been closed/);
  assert.equal(asked, 2);
});
