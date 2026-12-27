import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { calendarUrl, findUrl, parseCalendar, parseFind, venueLink, classifyResy, RESY_HEADERS, timeLabel, parseDetails, detailsFailure, venueLookupUrl, parseResyVenue } from '../src/platforms/resy.mjs';
import { parseRetryAfter as fromDoorDash } from '../src/platforms/doordash.mjs';
import { parseRetryAfter } from '../src/platforms/pagefetch.mjs';

// The answers in test/fixtures are invented, and so is their restaurant, Marrowby's.
const fixture = name => JSON.parse(fs.readFileSync(new URL(`./fixtures/resy/${name}`, import.meta.url), 'utf8'));
const day = (date, reservation, event = 'not available') => ({ date, inventory: { reservation, event, 'walk-in': 'available' } });

test('calendarUrl and venueLink build the URLs the Resy web app uses', () => {
  assert.equal(calendarUrl({ venueId: 6194, partySize: 2, from: '2026-10-13', to: '2026-11-13' }),
    'https://api.resy.com/4/venue/calendar?venue_id=6194&num_seats=2&start_date=2026-10-13&end_date=2026-11-13');
  assert.equal(venueLink({ location: 'new-york-ny', slug: 'carbone' }, '2026-10-21', 2),
    'https://resy.com/cities/new-york-ny/venues/carbone?date=2026-10-21&seats=2');
  assert.match(RESY_HEADERS.authorization, /^ResyAPI api_key="[A-Za-z0-9]+"$/);
});

// Not-yet-released and event-only dates neither count as open nor move the horizon.
test('parseCalendar returns open dates in range and the last released date', () => {
  const json = { scheduled: [
    day('2026-10-13', 'sold-out'), day('2026-10-17', 'available'), day('2026-11-09', 'closed'),
    day('2026-11-12', 'available'), day('2026-11-20', 'not available'), day('2026-11-26', 'not available', 'available'),
    { date: 'garbage', inventory: { reservation: 'available' } },
  ] };
  assert.deepEqual(parseCalendar(json, { from: '2026-10-13', to: '2026-11-11' }), { open: ['2026-10-17'], horizon: '2026-11-12' });
  assert.deepEqual(parseCalendar({}), { open: [], horizon: null });
});

// Days with a table, sold out, closed, and at the end one that has an event only: the last released day comes before it.
test('parseCalendar reads a whole calendar answer', () => {
  assert.deepEqual(parseCalendar(fixture('calendar-marrowbys.json')), { open: ['2027-01-14', '2027-01-16'], horizon: '2027-01-18' });
});

test('parseFind reads times, keeps the seating type, skips bad dates and duplicates', () => {
  const json = { results: { venues: [{ slots: [
    { date: { start: '2026-10-21 19:00:00' }, config: { type: 'Dining Room', token: 'rgs://a' } },
    { date: { start: '2026-10-21 19:00:00' }, config: { type: 'Dining Room', token: 'rgs://a2' } },
    { date: { start: '2026-10-21 19:00:00' }, config: { type: 'Bar', token: 'rgs://b' } },
    { date: { start: 'soon' }, config: { type: 'Dining Room' } },
  ] }] } };
  const slots = parseFind(json, { partySize: 2, venueId: 6194 });
  assert.deepEqual(slots.map(s => [s.date, s.time, s.seatingType, s.partySize, s.venueId]),
    [['2026-10-21', '19:00', 'Dining Room', 2, 6194], ['2026-10-21', '19:00', 'Bar', 2, 6194]]);
  assert.deepEqual(parseFind({}, { partySize: 2, venueId: 1 }), []);
});

test('parseFind reads a whole find answer', () => {
  const slots = parseFind(fixture('find-marrowbys.json'), { partySize: 2, venueId: 900001 });
  assert.deepEqual(slots.map(s => [s.date, s.time, s.seatingType]),
    [['2027-01-14', '09:30', 'Dining Room'], ['2027-01-14', '12:15', 'Dining Room'], ['2027-01-14', '12:15', 'Counter']]);
  assert.deepEqual([slots[0].configToken, slots[0].captcha], ['rgs://invented/900001/1', false]);
});

test('classifyResy maps HTTP answers to watch statuses', () => {
  assert.equal(classifyResy(200, '{}'), 'ok');
  assert.equal(classifyResy(429, ''), 'rate_limited');
  assert.equal(classifyResy(403, '<html>Request unsuccessful. Incapsula incident ID: 1-2-3</html>'), 'challenge');
  assert.equal(classifyResy(500, '<script src="/_Incapsula_Resource?SWJIYLWA=1"></script><script src="https://www.google.com/recaptcha/api.js"></script>'), 'error');
  assert.equal(classifyResy(403, ''), 'blocked');
  assert.equal(classifyResy(401, ''), 'error');
  assert.equal(classifyResy(500, ''), 'error');
});

test('parseRetryAfter moved to pagefetch and is still exported by the DoorDash module', () => {
  assert.equal(parseRetryAfter('120'), 120);
  assert.equal(fromDoorDash, parseRetryAfter);
});

// Slot times come from the anonymous GET /4/find.
test('findUrl builds the anonymous find request', () => {
  assert.equal(findUrl({ venueId: 6194, partySize: 2, day: '2026-10-21' }),
    'https://api.resy.com/4/find?lat=0&long=0&day=2026-10-21&party_size=2&venue_id=6194');
});

// A venue whose feature_recaptcha is true puts a reCAPTCHA step before booking.
test('parseFind marks the slots of a captcha venue', () => {
  const slotAt = start => ({ date: { start }, config: { type: 'Dining Room', token: 't' } });
  const flagged = { results: { venues: [{ venue: { feature_recaptcha: true }, slots: [slotAt('2026-10-21 19:00:00')] }] } };
  const plain = { results: { venues: [{ venue: { feature_recaptcha: false }, slots: [slotAt('2026-10-21 19:00:00')] }] } };
  assert.equal(parseFind(flagged, { partySize: 2, venueId: 900001 })[0].captcha, true);
  assert.equal(parseFind(plain, { partySize: 2, venueId: 6194 })[0].captcha, false);
  assert.equal(parseFind({ results: { venues: [{ slots: [slotAt('2026-10-21 19:00:00')] }] } }, { partySize: 2, venueId: 6194 })[0].captcha, false);
});

// The venue page labels its time buttons "7:30 PM Dining Room" (seen 2026-10-17).
test('timeLabel prints Resy\'s 12-hour button times', () => {
  assert.deepEqual(['19:30', '12:00', '00:15', '13:30'].map(timeLabel), ['7:30 PM', '12:00 PM', '12:15 AM', '1:30 PM']);
});

// What Resy answers when its booking window opens. The amounts and the three saved cards are invented; of the cards only the number is read.
test('parseDetails reads the token expiry, the charge, the seating and the policy', () => {
  const d = parseDetails({
    book_token: { value: 'x', date_expires: '2026-10-17T15:05:00Z' },
    config: { type: 'Dining Room' },
    payment: { amounts: { reservation_charge: 60, service_fee: 6, tax: 3, total: 69 },
      display: { description: ['$30.00 per person', '$4.50 taxes and fees'] } },
    cancellation: { fee: null, display: { policy: ['Free cancellation with full refund before Wed, Oct. 21 at 7:00pm. After that, you may not receive a refund if you cancel.'] } },
    user: { payment_methods: [{}, {}, {}] },
  });
  assert.equal(d.expiresAt.toISOString(), '2026-10-17T15:05:00.000Z');
  assert.deepEqual([d.checkout.chargeNowUsd, d.checkout.requireCard, d.checkout.seating], [69, true, 'Dining Room']);
  assert.match(d.checkout.policyText, /^Free cancellation[\s\S]*\$30\.00 per person/);
  assert.equal(d.cardCount, 3);
});

test('parseDetails: a venue with only a cancellation fee needs a card; a free one does not', () => {
  const fee = parseDetails({ book_token: { date_expires: '2026-10-17T15:05:00Z' }, payment: { amounts: { total: 0 } }, cancellation: { fee: { amount: 50 } } });
  assert.deepEqual([fee.checkout.chargeNowUsd, fee.checkout.requireCard], [0, true]);
  const free = parseDetails({ book_token: { date_expires: 'soon' }, payment: { amounts: { total: 0 } }, cancellation: { fee: null } });
  assert.deepEqual([free.checkout.requireCard, free.expiresAt, free.cardCount], [false, null, null]);
});

// As with DoorDash (money.mjs): what cannot be read is no price, and an amount written as text is one.
test('parseDetails keeps what the site sent in place of a price that cannot be read', () => {
  const seen = payment => parseDetails({ payment }).checkout.priceSeen;
  assert.deepEqual([seen({ amounts: { total: 'TBD', card: 'x' } }), seen({ config: {} }), seen(undefined), seen({ amounts: { total: 0 } })],
    ['{"total":"TBD","fields":["total","card"]}', '{"total":null,"fields":[]}', '{"total":null,"fields":[]}', undefined]);
});

test('parseDetails: a total that is missing is no price, and one written as text is read', () => {
  const charge = payment => parseDetails({ payment }).checkout.chargeNowUsd;
  for (const payment of [undefined, null, {}, { amounts: {} }, { amounts: { total: null, price_per_unit: 125 } }, { amounts: { total: 'TBD' } }]) assert.equal(charge(payment), null, JSON.stringify(payment));
  assert.deepEqual(['125.00', '$1,125.00', 0].map(total => charge({ amounts: { total } })), [125, 1125, 0]);
});

test('detailsFailure maps Resy\'s answers', () => {
  assert.deepEqual([401, 419, 429, 404, 412, 500].map(s => detailsFailure(s)), ['logged_out', 'logged_out', 'rate_limited', 'gone', 'gone', 'error']);
});

// A 403 on the booking window is a refusal (30 minutes of links only), never a plain error retried every
// minute; an Imperva block page is a challenge.
test('detailsFailure: a 403 is a refusal, or a challenge when it is a block page', () => {
  assert.equal(detailsFailure(403, '{"message":"Forbidden"}'), 'refused');
  assert.equal(detailsFailure(403, '<html>Request unsuccessful. Incapsula incident ID: 1-2</html>'), 'challenge');
});

test('the venue lookup asks Resy by slug and location', () => {
  assert.equal(venueLookupUrl({ slug: 'marrowbys', location: 'new-york-ny' }), 'https://api.resy.com/3/venue?url_slug=marrowbys&location=new-york-ny');
});

test('parseResyVenue reads the id, name, slug, location and robot check of a venue', () => {
  const v = fixture('find-marrowbys.json').results.venues[0].venue;
  assert.deepEqual(parseResyVenue(v), { venueId: 900001, name: "Marrowby's", slug: 'marrowbys', location: 'new-york-ny', robotCheck: false,
    about: 'Diner · HARBOR ROW' });
  assert.equal(parseResyVenue({ ...v, feature_recaptcha: true }).robotCheck, true);
  assert.equal(parseResyVenue({}), null);
  assert.equal(parseResyVenue({ id: { resy: 0 }, name: 'X' }), null);
});

// What /3/venue answers has other fields than the venue in a find answer, with these in the same places.
test('parseResyVenue reads a /3/venue answer', () => {
  assert.deepEqual(parseResyVenue(fixture('venue-marrowbys.json')),
    { venueId: 900001, name: "Marrowby's", slug: 'marrowbys', location: 'new-york-ny', robotCheck: false, about: 'Diner · HARBOR ROW' });
});

test("parseResyVenue gives what it can of the venue's cuisine and neighborhood, and still reads a venue that has neither", () => {
  const { type, ...untyped } = fixture('venue-marrowbys.json');
  assert.equal(parseResyVenue(untyped).about, 'HARBOR ROW');
  for (const odd of [{ location: { ...untyped.location, neighborhood: undefined } }, { type: { name: type }, location: null }]) {
    const v = parseResyVenue({ ...untyped, ...odd });
    assert.deepEqual([v.venueId, v.name, v.about], [900001, "Marrowby's", null], JSON.stringify(odd));
  }
});
