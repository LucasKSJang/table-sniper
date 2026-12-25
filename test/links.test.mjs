import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRestaurantLink, isOlderResyLink, matchesLink, sameRestaurant } from '../src/links.mjs';

test('a Resy venue link gives its location and slug', () => {
  assert.deepEqual(parseRestaurantLink('https://resy.com/cities/new-york-ny/venues/marrowbys?date=2027-01-21&seats=2'),
    { platform: 'resy', location: 'new-york-ny', slug: 'marrowbys' });
  assert.deepEqual(parseRestaurantLink('  Resy.com/cities/New-York-NY/venues/Marrowbys/ '), { platform: 'resy', location: 'new-york-ny', slug: 'marrowbys' });
});

test('a DoorDash reservations link gives its slug', () => {
  assert.deepEqual(parseRestaurantLink('https://www.doordash.com/reservations/r/quillfishny?party-size=2&date=2027-01-21'),
    { platform: 'doordash', slug: 'quillfishny' });
});

test('a DoorDash link with a language in its path is read like one without', () => {
  const quillfish = { platform: 'doordash', slug: 'quillfishny' };
  for (const language of ['en', 'en-US', 'fr-CA', 'es-us']) {
    assert.deepEqual(parseRestaurantLink(`https://www.doordash.com/${language}/reservations/r/quillfishny?party-size=2`), quillfish, language);
    assert.deepEqual(parseRestaurantLink(`doordash.com/${language}/reservations/r/QuillfishNY/`), quillfish, language);
  }
  for (const path of ['en-US/store/quillfishny', 'en-US/en-US/reservations/r/quillfishny', 'reservations/en-US/r/quillfishny', 'english/reservations/r/quillfishny',
    'en-US/reservations/r', 'en-US']) assert.equal(parseRestaurantLink(`https://www.doordash.com/${path}`), null, path);
});

// resy.com/cities/ny/<restaurant>: the short place code is not the one that Resy's lookup takes.
test('an older Resy link is told from a link to anything else, and names no restaurant', () => {
  for (const t of ['https://resy.com/cities/ny/carbone', 'https://resy.com/cities/ny/carbone?date=2027-01-21&seats=2', ' www.Resy.com/cities/NY/Carbone/ ',
    'http://resy.com/cities/sf/the-copper-otter', 'resy.com/cities/hamptons/salt-lantern']) {
    assert.equal(isOlderResyLink(t), true, t);
    assert.equal(parseRestaurantLink(t), null, t);
  }
  for (const t of ['', undefined, 'carbone', 'https://resy.com/cities/ny', 'https://resy.com/cities/ny/venues', 'https://resy.com/cities/ny/carbone/menu',
    'https://resy.com/cities/new-york-ny/venues/carbone', 'https://resy.com/cities/new-york-ny/search?seats=2', 'https://resy.com/ny/carbone',
    'https://resy.com.evil.example/cities/ny/carbone', 'https://www.doordash.com/cities/ny/carbone']) assert.equal(isOlderResyLink(t), false, String(t));
});

test('other pages and other sites are not restaurant links', () => {
  for (const t of ['', 'carbone', 'https://resy.com/cities/new-york-ny', 'https://resy.com.evil.example/cities/a/venues/b',
    'https://www.doordash.com/store/foo-123/', 'https://evil.example/reservations/r/quillfishny', 'javascript:alert(1)',
    `https://resy.com/cities/a/venues/${'b'.repeat(600)}`]) assert.equal(parseRestaurantLink(t), null, t);
});

test('a restaurant matches its link, and another link with its ids', () => {
  const carbone = { platform: 'resy', resy: { venueId: 6194, slug: 'carbone', location: 'new-york-ny' } };
  assert.equal(matchesLink(carbone, { platform: 'resy', location: 'new-york-ny', slug: 'carbone' }), true);
  assert.equal(matchesLink(carbone, { platform: 'doordash', slug: 'carbone' }), false);
  assert.equal(sameRestaurant(carbone, { platform: 'resy', resy: { venueId: 6194, slug: 'carbone-nyc', location: 'new-york-ny' } }), true);
});
