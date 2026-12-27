import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { extractSlots, detailsPath, classify, parseHold, parseCheckout, normalize, holdFailureReason, readDoorDashStores } from '../src/platforms/doordash.mjs';
import { money } from '../src/platforms/money.mjs';

// The restaurants of the answers in test/fixtures, which are invented, answers and all. The Glass Heron's page has no table of its
// own and shows three sister venues; Quillfish NYC has tables.
const HERON = '11111111-1111-4111-8111-111111111111';
const QUILLFISH = '22222222-2222-4222-8222-222222222222';
const LARDER = '33333333-3333-4333-8333-333333333333';
const WALRUS = '44444444-4444-4444-8444-444444444444';
const BAR = 'aW52ZW50ZWQ_bar-1.5-0.25';
const DINING_ROOM = 'aW52ZW50ZWQ_dining-2.5-0.5';
const BS = '\\'; // one backslash
const link = (store, date, time, seat, sep = '&') =>
  `/dineout/reservation/checkout?reservation_store_id=${store}${sep}date=${date}${sep}time=${time.replace(':', '%3A')}${sep}party_size=2${sep}seating_id=${seat}${sep}source=merchant_details`;
const fixture = name => fs.readFileSync(new URL(`./fixtures/doordash/${name}`, import.meta.url), 'utf8');

test('detailsPath builds the merchant-details call with dotted reservation params', () => {
  assert.equal(detailsPath({ slug: 'theglassheron', date: '2026-10-26', partySize: 2 }),
    '/unified-gateway/dine_out/v1/merchant/details?store_slug=theglassheron&reservation.date=2026-10-26&reservation.party_size=2');
});

// A restaurant's page carries the tables of its sister venues too, as bookable as its own.
test('sister-venue slots on the same page are never extracted', () => {
  const page = `{"path":"${link(QUILLFISH, '2026-10-26', '17:30', 'seat-1.2', `${BS}u0026`)}"} {"path":"${link(HERON, '2026-10-26', '19:00', 'seat-9', `${BS}u0026`)}"}`;
  const slots = extractSlots(page, { storeId: HERON, partySize: 2, date: '2026-10-26' });
  assert.deepEqual(slots.map(s => [s.storeId, s.date, s.time, s.seatingId]), [[HERON, '2026-10-26', '19:00', 'seat-9']]);
  assert.equal(slots[0].url, link(HERON, '2026-10-26', '19:00', 'seat-9'));
});

test('extractSlots reads plain JSON, HTML entities and double-escaped flight text, and de-duplicates', () => {
  const plain = `"${link(HERON, '2026-10-26', '21:30', 's1')}"`;
  const html = `href="${link(HERON, '2026-10-26', '21:30', 's1', '&amp;')}"`;
  const flight = `"${link(HERON, '2026-10-26', '18:00', 's2', `${BS}${BS}u0026`)}"`;
  const slots = extractSlots(plain + html + flight, { storeId: HERON, partySize: 2, date: '2026-10-26' });
  assert.deepEqual(slots.map(s => `${s.date} ${s.time}`), ['2026-10-26 21:30', '2026-10-26 18:00']);
});

// JSON may escape the slashes of a link.
test('extractSlots also reads links whose slashes are escaped', () => {
  const escaped = `"${link(HERON, '2026-12-02', '19:00', 's1').replaceAll('/', `${BS}/`)}"`;
  const slots = extractSlots(escaped, { storeId: HERON, partySize: 2, date: '2026-12-02' });
  assert.deepEqual(slots.map(s => `${s.date} ${s.time}`), ['2026-12-02 19:00']);
  assert.ok(slots[0].url.startsWith('/dineout/reservation/checkout?'));
});

test('extractSlots drops other party sizes and malformed dates and times', () => {
  const t = `${link(HERON, '2026-10-26', '19:00', 's').replace('party_size=2', 'party_size=4')} ${link(HERON, '2026-13-40', '19:00', 's')} ${link(HERON, '2026-10-26', '25:99', 's')}`;
  assert.deepEqual(extractSlots(t, { storeId: HERON, partySize: 2, date: '2026-10-26' }), []);
});

// One link that made no sense failed every check of the restaurant, so the good table beside it was never told.
test('extractSlots passes over a link without a real date or time, and keeps the table beside it', () => {
  const good = `"${link(HERON, '2026-10-26', '19:00', 's')}"`;
  const odd = [...['2026-13-40', '2026-02-30', '2026-1-5', 'tomorrow', 'null', ''].map(date => link(HERON, date, '00:15', 's')), link(HERON, '2026-10-27', '00:15', 's').replace(/&date=[^&]*/, ''),
    ...['25:99', '0:15', 'late', ''].map(time => link(HERON, '2026-10-26', time, 's')), link(HERON, '2026-10-26', '00:15', 's').replace(/&time=[^&]*/, '')];
  for (const url of odd) {
    const slots = extractSlots(`"${url}" ${good}`, { storeId: HERON, partySize: 2, date: '2026-10-26' });
    assert.deepEqual(slots.map(s => `${s.date} ${s.time}`), ['2026-10-26 19:00'], url);
  }
});

// Nobody has seen where DoorDash puts a table after midnight. If it stands under the evening before, it is not lost.
test('extractSlots keeps the date that was asked for and the night after it, and no other date', () => {
  const page = [['2026-10-30', '23:45'], ['2026-10-31', '00:15'], ['2026-10-31', '19:00'], ['2026-11-01', '00:00'], ['2026-11-01', '05:59'], ['2026-11-01', '06:00'], ['2026-11-01', '19:00'],
    ['2026-11-02', '00:15'], ['2026-12-01', '00:15']].map(([date, time]) => `"${link(HERON, date, time, 's')}"`).join(' ');
  const kept = date => extractSlots(page, { storeId: HERON, partySize: 2, date }).map(s => `${s.date} ${s.time}`);
  assert.deepEqual(kept('2026-10-31'), ['2026-10-31 00:15', '2026-10-31 19:00', '2026-11-01 00:00', '2026-11-01 05:59']);
  assert.deepEqual(kept('2026-10-28'), []);
});

test('every table of a whole answer is read for the day that was asked for', () => {
  for (const [name, date, tables] of [['details-quillfishny.json', '2027-01-21', 4], ['details-theglassheron.json', '2027-01-18', 3]]) {
    assert.equal(normalize(fixture(name)).match(/\/dineout\/reservation\/checkout\?/g).length, tables, `${name}: every link in it`);
    assert.equal(extractSlots(fixture(name), { storeId: QUILLFISH, partySize: 2, date }).length, tables, name);
  }
});

// The answer escapes the & of its links. Two tables at one time are two tables: their seats differ.
test("extractSlots reads the tables of a restaurant's own page", () => {
  const slots = extractSlots(fixture('details-quillfishny.json'), { storeId: QUILLFISH, partySize: 2, date: '2027-01-21' });
  assert.deepEqual(slots.map(s => [s.time, s.seatingId]), [['17:15', BAR], ['17:15', DINING_ROOM], ['18:30', DINING_ROOM], ['21:30', BAR]]);
  assert.deepEqual(slots[0], { storeId: QUILLFISH, date: '2027-01-21', time: '17:15', partySize: 2, seatingId: BAR, url: link(QUILLFISH, '2027-01-21', '17:15', BAR) });
});

// A bar seat (seen on 2026-12-22): its button opens a window with the seat's details and carries no link. The button names what the
// links of the other tables name.
const button = (store, date, time, seat, size = '2.0') => '{ "action_type": "cx.dine_out.show.reservation_booking_details", "content": '
  + `{ "reservation_store_id": "${store}", "party_size": ${size}, "date": "${date}", "time": "${time}", "seating_id": "${seat}" } }`;
const readAt = text => extractSlots(text, { storeId: QUILLFISH, partySize: 2, date: '2027-01-21' });

test('a table whose button carries no link gets the link that the other tables have', () => {
  const page = fixture('details-quillfishny.json');
  const late = /\{ "action_type": "common\.deep_link_navigate", "content": \{ "path": "[^"]*time=21%3A30[^"]*" \} \}/;
  assert.match(page, late);
  const withButton = page.replace(late, button(QUILLFISH, '2027-01-21', '21:30', BAR));
  const tables = readAt(page).map(s => (s.time === '21:30' ? { ...s, viaButton: true } : s));
  assert.deepEqual(readAt(withButton), tables);
  assert.deepEqual(readAt(JSON.stringify(withButton)), tables, 'escaped once more');
});

test('a button counts for its own restaurant, party size and day only, and with all that its link needs', () => {
  const good = [QUILLFISH, '2027-01-21', '16:00', BAR];
  assert.equal(readAt(button(...good)).length, 1);
  const odd = [button(HERON, ...good.slice(1)), button(...good, '4.0'), button(...good, '2.5'), button(QUILLFISH, '2027-01-22', '16:00', BAR), button(QUILLFISH, '2027-13-40', '16:00', BAR),
    button(QUILLFISH, '2027-01-21', 'late', BAR), button(...good).replace(`"${BAR}"`, 'null'), ...['date', 'time', 'party_size', 'seating_id', 'reservation_store_id'].map(name => button(...good).replace(`"${name}"`, '"other"'))];
  for (const b of odd) assert.deepEqual(readAt(b), [], b);
});

test('a table that has a link as well as such a button is one table, with its link', () => {
  const both = [button(QUILLFISH, '2027-01-21', '16:00', BAR), `"${link(QUILLFISH, '2027-01-21', '16:00', BAR)}"`];
  for (const page of [both, both.toReversed()]) assert.deepEqual(readAt(page.join(' ')).map(s => [s.time, s.viaButton]), [['16:00', undefined]]);
});

test('classify maps HTTP answers to watch statuses', () => {
  assert.equal(classify(200, '{}'), 'ok');
  assert.equal(classify(401, ''), 'logged_out');
  assert.equal(classify(429, ''), 'rate_limited');
  assert.equal(classify(403, '<title>Just a moment...</title>'), 'challenge');
  assert.equal(classify(403, 'denied'), 'blocked');
  assert.equal(classify(500, 'oops'), 'error');
});

test('parseHold reads the id and the expiry of a hold', () => {
  assert.deepEqual(parseHold(JSON.parse(fixture('hold.json'))),
    { id: '1800000000.250000', expiresAt: new Date('2027-01-21T17:05:00Z'), shiftPersistentId: 'aW52ZW50ZWQ-DINNER-1800000000.250000' });
  assert.equal(parseHold({ reservation_hold_id: 'h1' }).expiresAt, null);
  assert.throws(() => parseHold({}), /reservation_hold_id/);
});

test('parseCheckout reads charge, card requirement, seating and policy', () => {
  const co = parseCheckout({
    reservation_details: { seating_display_string: 'Dining Room', cancellation_policy: 'Cancel 24h ahead', is_dashpass_exclusive: true },
    reservation_payment_details: { require_credit_card: true, total: { unit_amount: 15000, decimal_places: 2, display_string: '$150.00' } },
    store_policy: { items: [{ title: 'No-show', description: '$50 per person' }] },
  });
  assert.deepEqual(co, { chargeNowUsd: 150, requireCard: true, seating: 'Dining Room',
    policyText: 'Cancel 24h ahead / No-show: $50 per person', dashpassExclusive: true });
});

test('money understands numbers, strings and money objects', () => {
  assert.deepEqual(['25', '$25', ' $20.5 ', '1234.50', '$12,345', '1,234,567.89'].map(money), [25, 25, 20.5, 1234.5, 12345, 1234567.89]);
  assert.equal(money(12.5), 12.5);
  assert.equal(money('$1,234.50'), 1234.5);
  assert.equal(money({ display_string: '$20.00' }), 20);
  assert.deepEqual([0, '0', '$0.00', { unit_amount: 0 }].map(money), [0, 0, 0, 0]);
});

// Nobody knows what such a table costs. It must not read as a free one, which fits under every cap (autoAllowed).
test('a price that is missing or makes no sense is no price, and never $0', () => {
  for (const m of [null, undefined, NaN, '', 'Free', '$', '1.234.50', {}, [], { unit_amount: null }, { display_string: 'See the menu' }, true,
    // Read by its digits alone, each of these came out as another price, and mostly as a lower one.
    '1.234,50 €', '12,50', '$1,23', '25.00 USD (x4)', 'USD 2 x $150.00', '1e3', '$25 per person', { display_string: '$25/person' }, '25.123', '1.234', '-5', -5, { unit_amount: -500 }]) assert.equal(money(m), null, JSON.stringify(m));
  for (const json of [{}, { reservation_payment_details: null }, { reservation_payment_details: { require_credit_card: true } }]) assert.equal(parseCheckout(json).chargeNowUsd, null);
  // What was there instead goes into the log, with the names of the other fields and nothing of what they hold.
  const seen = pay => parseCheckout({ reservation_payment_details: pay }).priceSeen;
  assert.deepEqual([seen({ total: 'Ask us', card: 'x' }), seen(undefined), seen({ total: 0 })], ['{"total":"Ask us","fields":["total","card"]}', '{"total":null,"fields":[]}', undefined]);
});

test("the page of a restaurant without a table shows a sister venue's, and extractSlots keeps none of them", () => {
  const page = fixture('details-theglassheron.json');
  assert.deepEqual(extractSlots(page, { storeId: QUILLFISH, partySize: 2, date: '2027-01-18' }).map(s => s.time), ['17:00', '17:00', '19:15']);
  assert.deepEqual(extractSlots(page, { storeId: HERON, partySize: 2, date: '2027-01-18' }), []);
});

// A policy may name a fee although the checkout asks for no card.
test('a whole checkout reads as no charge, no card, with the cancellation policy', () => {
  const co = parseCheckout(JSON.parse(fixture('checkout.json')));
  assert.deepEqual([co.chargeNowUsd, co.requireCard, co.seating, co.dashpassExclusive], [0, false, 'Dining Room', false]);
  assert.match(co.policyText, /cancellation at least 24 hours.*\$20 per person.* \/ Booking Policy: The kitchen/);
});

// A hold that DoorDash refuses comes back as 403 RESERVATION_HOLD_FAILED (seen 2026-10-12).
test('holdFailureReason tells a refused hold apart from a lost race and a login wall', () => {
  assert.equal(holdFailureReason(403, JSON.parse(fixture('hold-refused.json'))), 'refused');
  assert.equal(holdFailureReason(401, {}), 'logged_out');
  assert.equal(holdFailureReason(409, { code: 'SLOT_UNAVAILABLE' }), 'gone');
  // Only a slot that is really gone counts as a lost race.
  assert.equal(holdFailureReason(403, { code: 'SOMETHING_ELSE' }), 'forbidden');
  assert.equal(holdFailureReason(404, {}), 'gone');
  assert.equal(holdFailureReason(410, {}), 'gone');
  assert.equal(holdFailureReason(429, {}), 'rate_limited');
  assert.equal(holdFailureReason(500, {}), 'error');
  assert.equal(holdFailureReason(503, {}), 'error');
  assert.equal(holdFailureReason(400, {}), 'error');
});

// A 429 says how long to wait, in seconds (seen 2026-10-13) or, as HTTP allows too, as a date.
import { parseRetryAfter } from '../src/platforms/doordash.mjs';

test('parseRetryAfter reads seconds or an HTTP date, and nothing else', () => {
  const now = Date.parse('2026-10-13T04:16:00Z');
  assert.equal(parseRetryAfter('241', now), 241);
  assert.equal(parseRetryAfter('Tue, 13 Oct 2026 04:20:00 GMT', now), 240);
  assert.equal(parseRetryAfter(null, now), null);
  assert.equal(parseRetryAfter('soon', now), null);
});

// Quillfish NYC's name stands on this page only as a text, which says nothing about whose it is. A slug need not look like the name.
test("readDoorDashStores names the page's own store first, then the sister venues it shows", () => {
  const s = readDoorDashStores(JSON.parse(fixture('details-theglassheron.json')));
  assert.deepEqual(s[0], { storeId: HERON, name: 'The Glass Heron', slug: 'theglassheron', about: 'Chophouse · Fern Hill', own: true });
  assert.deepEqual(s.slice(1).map(x => [x.slug, x.storeId, x.name, x.own]), [
    ['quillfishny', QUILLFISH, null, false],
    ['3lamplightsq', LARDER, 'Pim’s Larder', false],
    ['thetinwalrus', WALRUS, 'The Tin Walrus', false]]);
  assert.deepEqual(readDoorDashStores(JSON.parse(fixture('details-quillfishny.json')))[0],
    { storeId: QUILLFISH, name: 'Quillfish NYC', slug: 'quillfishny', about: 'Seafood · Harbor Row', own: true });
});

test('an answer that names no store of its own lists every store it shows, none as its own', () => {
  const j = JSON.parse(fixture('details-theglassheron.json'));
  delete j.merchant_details.page_header.store_id;
  const s = readDoorDashStores(j);
  assert.deepEqual([s.length, s.some(x => x.own)], [4, false]);
  assert.equal(s.find(x => x.storeId === HERON).name, 'The Glass Heron');
  assert.deepEqual(readDoorDashStores(null), []);
});

// The page shows a restaurant's name and, right after it, a row of attributes: the cuisine in the place DoorDash made for
// a distance, the neighborhood in the one for a delivery time. The row names no restaurant.
const heronPage = () => JSON.parse(fixture('details-theglassheron.json'));
const partsOf = json => json.merchant_details.mosaic.data;
const rowsOf = json => partsOf(json).filter(p => p.lego_type === 'cx.discovery.store_card.store_info.store_attributes');
const aboutOfStores = json => Object.fromEntries(readDoorDashStores(json).map(s => [s.storeId, s.about]));

test('readDoorDashStores gives each restaurant of the page its own cuisine and neighborhood', () => {
  const own = { [HERON]: 'Chophouse · Fern Hill', [QUILLFISH]: 'Seafood · Harbor Row' };
  // Quillfish NYC too, which this answer gives no name
  assert.deepEqual(aboutOfStores(heronPage()), { ...own, [LARDER]: 'Bakery · Lamplight Square', [WALRUS]: 'Gastropub · Lamplight Square' });
  assert.deepEqual(aboutOfStores(JSON.parse(fixture('details-quillfishny.json'))), own);
});

test('a distance and a delivery time in those places are not a cuisine and a neighborhood', () => {
  const j = heronPage();
  for (const a of rowsOf(j).flatMap(r => r.content.attributes)) {
    if (a.distance) a.distance.text.value = '0.5 mi';
    if (a.eta) a.eta.text.value = '25 min';
  }
  assert.deepEqual(readDoorDashStores(j).map(s => s.about), [null, null, null, null]);
});

// A part of the page that two cards hold is in the answer once, as the tag "Table drops daily" is here: two restaurants
// with the same rating, cuisine and neighborhood would share their row.
test('two restaurants whose cards hold the same row both get its text', () => {
  const j = heronPage();
  const cardOf = name => {
    const { lego_id: id } = partsOf(j).find(p => p.content.value === name);
    return partsOf(j).find(p => p.content.components?.includes(id)).content.components; // [name, row, tag]
  };
  const own = cardOf('The Tin Walrus')[1];
  const shared = cardOf('Pim’s Larder')[1];
  cardOf('The Tin Walrus')[1] = shared;
  cardOf('Quillfish NYC').push(shared); // after a row of its own, which counts
  j.merchant_details.mosaic.data = partsOf(j).filter(p => p.lego_id !== own);
  const about = aboutOfStores(j);
  assert.deepEqual([about[QUILLFISH], about[LARDER], about[WALRUS]], ['Seafood · Harbor Row', 'Bakery · Lamplight Square', 'Bakery · Lamplight Square']);
});

test('the row right after the name counts, not one further down the page', () => {
  const j = heronPage();
  partsOf(j).push({ lego_id: '1', content: { attributes: [{ distance: { text: { value: 'Pizza' } } }] } },
    { lego_id: '2', content: { components: ['1'], additional_context: [{ key: 'reservation_store_id', value: HERON }] } });
  assert.equal(aboutOfStores(j)[HERON], 'Chophouse · Fern Hill');
});

test("a restaurant with no row of its own gets no other restaurant's", () => {
  const j = heronPage();
  const [ownRow] = rowsOf(j);
  const sisters = partsOf(j).find(p => p.lego_type === 'cx.dine_out.layout.carousel_container');
  // A part that names the page's own restaurant and holds the sisters' cards.
  partsOf(j).push({ lego_id: '1', content: { components: [sisters.lego_id], additional_context: [{ key: 'reservation_store_id', value: HERON }] } });
  j.merchant_details.mosaic.data = partsOf(j).filter(p => p !== ownRow);
  assert.deepEqual(aboutOfStores(j),
    { [HERON]: null, [QUILLFISH]: 'Seafood · Harbor Row', [LARDER]: 'Bakery · Lamplight Square', [WALRUS]: 'Gastropub · Lamplight Square' });
});

test('an answer whose rows are odd gives the same restaurants, with no text', () => {
  const found = json => readDoorDashStores(json).map(({ about, ...store }) => [store, about]);
  const want = found(heronPage()).map(([store]) => [store, null]);
  const text = value => ({ text: { value } });
  for (const content of [undefined, null, 'Steakhouse', {}, { attributes: null }, { attributes: 'Steakhouse' }, { attributes: {} },
    { attributes: [null, 'Steakhouse', { distance: null }, { distance: 'Steakhouse' }] },
    { attributes: [{ distance: { text: 'Steakhouse' } }, { eta: { text: null } }] }, { attributes: [{ distance: text(5) }, { eta: text(['SoHo']) }] }]) {
    const j = heronPage();
    for (const r of rowsOf(j)) r.content = content;
    assert.deepEqual(found(j), want, `${JSON.stringify(content)}`);
  }
});

test('a row that no part holds, or only parts that hold each other and name no restaurant, gives no text', () => {
  const row = id => ({ lego_id: id, content: { attributes: [{ distance: { text: { value: 'Steakhouse' } } }] } });
  const data = [row('held by none'), row('1'), { lego_id: '2', content: { components: ['1', '3'] } }, { lego_id: '3', content: { block: '2' } }];
  assert.deepEqual(readDoorDashStores({ merchant_details: { page_header: { store_id: HERON }, mosaic: { data } } }),
    [{ storeId: HERON, name: null, slug: null, about: null, own: true }]);
});

// true and 1 stand in other parts' content too (clickable: true, max_lines: 1), so such an id gave Quillfish NYC's text to other
// restaurants. '' stands there as well (an image's description).
test('a part whose id is not a string, or is empty, is held by no other part', () => {
  for (const id of [true, 1, '']) {
    const j = heronPage();
    rowsOf(j)[1].lego_id = id; // Quillfish NYC's row
    assert.deepEqual(aboutOfStores(j), { [HERON]: 'Chophouse · Fern Hill', [QUILLFISH]: null, [LARDER]: 'Bakery · Lamplight Square',
      [WALRUS]: 'Gastropub · Lamplight Square' }, `lego_id ${JSON.stringify(id)}`);
  }
});

// Read part by part again and again, 600 more cards took 3 s and 200 rows that hold each other 9 s, and the bot does nothing
// else meanwhile. What is counted is how often a part's content is read, since a clock would depend on the machine.
function readCounting(json) {
  let looks = 0;
  for (const p of partsOf(json)) {
    const { content } = p;
    Object.defineProperty(p, 'content', { enumerable: true, get: () => { looks++; return content; } });
  }
  return { stores: readDoorDashStores(json), looksPerPart: looks / partsOf(json).length };
}

test('a page of several megabytes is read with a few looks at each part', () => {
  const j = heronPage();
  // The three sister cards 600 times more, each with part ids and a store id of its own.
  const at = id => partsOf(j).findIndex(p => p.lego_id === id);
  const cards = JSON.stringify(partsOf(j).slice(at('201'), at('501')));
  for (let k = 0; k < 600; k++) {
    partsOf(j).push(...JSON.parse(cards.replace(/"(\d+)"/g, `"$1_${k}"`).replace(/(22222222|33333333|44444444)-/g, `$1-${k}-`)));
  }
  assert.ok(JSON.stringify(j).length > 5_000_000);
  const { stores, looksPerPart } = readCounting(j);
  const want = { 11111111: 'Chophouse · Fern Hill', 22222222: 'Seafood · Harbor Row', 33333333: 'Bakery · Lamplight Square', 44444444: 'Gastropub · Lamplight Square' };
  assert.equal(stores.length, 1804);
  assert.deepEqual(stores.filter(s => s.about !== want[s.storeId.split('-')[0]]), []);
  assert.ok(looksPerPart <= 10, `${looksPerPart} looks at each part`);
});

test('rows that all hold each other are read with a few looks at each part', () => {
  const ids = Array.from({ length: 60 }, (_, i) => `row-${i}`);
  const data = ids.map(id => ({ lego_id: id, content: { attributes: [{ distance: { text: { value: 'Pizza' } } }], components: ids } }));
  data.push({ lego_id: 'card', content: { components: [ids[0]], additional_context: [{ key: 'reservation_store_id', value: HERON }] } });
  const { stores, looksPerPart } = readCounting({ merchant_details: { mosaic: { data } } });
  assert.deepEqual(stores.map(s => [s.storeId, s.about]), [[HERON, 'Pizza']]);
  assert.ok(looksPerPart <= 10, `${looksPerPart} looks at each part`);
});
