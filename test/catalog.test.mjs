import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG, catalogEntry, fromCatalog, startingRules, restaurantLink, aboutOf, catalogView } from '../src/catalog.mjs';
import { ABOUT_MAX } from '../src/about.mjs';
import { validateRules } from '../src/rules.mjs';
import { newRestaurant } from '../src/adding.mjs';

const IDS = ['eightysix', 'oresh', 'cornerstore', 'strakers', 'torrisi', '4charles', 'carbone', 'tatiana', 'humm',
  'monkeybar', 'bungalow', 'ramenbyra', 'ambassadors', 'fourhorsemen', 'lilia'];
test('the catalog holds 15 restaurants, DoorDash first', () => {
  assert.deepEqual(CATALOG.map(e => e.id), IDS);
  assert.deepEqual(CATALOG.map(e => e.platform), [...Array(3).fill('doordash'), ...Array(12).fill('resy')]);
  assert.deepEqual(catalogEntry('eightysix').doordash, { slug: 'theeightysix', storeId: 'a0b42bce-c259-483a-bf70-1729bbc3d5e4' });
  assert.deepEqual(catalogEntry('carbone').resy, { venueId: 6194, slug: 'carbone', location: 'new-york-ny' });
  assert.ok(Object.isFrozen(CATALOG) && Object.isFrozen(CATALOG[0].schedule.fastWindows));
});
test('catalog entries carry no personal settings', () => {
  const KEYS = ['id', 'name', 'about', 'platform', 'doordash', 'resy', 'partySize', 'partySizes', 'daysAhead', 'schedule', 'robotCheck'];
  for (const e of CATALOG) {
    assert.deepEqual(Object.keys(e).filter(k => !KEYS.includes(k)), [], e.id);
    assert.deepEqual(Object.keys(e.schedule).sort(), ['fastIntervalSec', 'fastOffsetsDays', 'fastWindows'], e.id);
  }
});
// For how many people a table is, is up to the user, so every restaurant starts with two.
test('every catalog restaurant starts with a party of two', () => {
  for (const e of CATALOG) assert.deepEqual([e.partySize, e.partySizes], [2, [2]], e.id);
});
test("only Torrisi and 4 Charles note Resy's robot check", () => {
  assert.deepEqual(CATALOG.filter(e => e.robotCheck).map(e => e.id), ['torrisi', '4charles']);
});
test('starting rules list the whole catalog, off, links only and in test mode', () => {
  const r = startingRules();
  assert.equal(validateRules(r).ok, true);
  assert.deepEqual([r.version, r.pauses, r.restaurants.length], [2, [], 15]);
  for (const x of r.restaurants) {
    assert.deepEqual([x.enabled, x.linkOnly, x.testMode, x.preferredTime, x.wants, x.rules], [false, true, true, '19:00', [], []], x.id);
    assert.deepEqual(x.schedule.slow, { from: '07:00', to: '01:00', everyMin: 10 });
  }
});
test('fromCatalog takes overrides and shares nothing with the catalog', () => {
  const x = fromCatalog(catalogEntry('carbone'), { enabled: true, partySize: 4, partySizes: [4] });
  assert.deepEqual([x.enabled, x.partySize, x.partySizes, x.testMode], [true, 4, [4], true]);
  x.schedule.fastWindows.push({ start: '01:00', end: '01:05' });
  assert.notEqual(catalogEntry('carbone').schedule.fastWindows.length, x.schedule.fastWindows.length);
});
test("fromCatalog keeps the catalog's release times in New York's zone, by whatever name, and in no other", () => {
  const entry = catalogEntry('oresh');
  const times = timeZone => { const { fastWindows, fastOffsetsDays } = fromCatalog(entry, {}, { timeZone }).schedule; return [fastWindows, fastOffsetsDays]; };
  const { fastWindows, fastOffsetsDays } = entry.schedule;
  for (const name of [undefined, 'America/New_York', 'US/Eastern']) assert.deepEqual(times(name), [fastWindows, fastOffsetsDays], String(name));
  for (const name of ['America/Toronto', 'Europe/London']) assert.deepEqual(times(name), [[], []], name);
});
test('a restaurant added from a link is checked fast as often as the catalog restaurants of its platform', () => {
  for (const e of CATALOG) {
    const found = { platform: e.platform, name: e.name, [e.platform]: { ...e[e.platform] } };
    assert.deepEqual(newRestaurant(found, new Set()).schedule.fastIntervalSec, e.schedule.fastIntervalSec, e.id);
  }
});
test('restaurantLink gives the page a person would paste', () => {
  assert.equal(restaurantLink(catalogEntry('carbone')), 'https://resy.com/cities/new-york-ny/venues/carbone');
  assert.equal(restaurantLink(catalogEntry('eightysix')), 'https://www.doordash.com/reservations/r/theeightysix');
});

// The platforms' own labels, read on 2026-12-21, but for Straker's, which Resy calls only "Seasonal".
const ABOUT = {
  eightysix: 'Steakhouse · West Village', oresh: 'Mediterranean · SoHo', cornerstore: 'American · SoHo', strakers: 'Mediterranean · SoHo',
  torrisi: 'Italian · Nolita', '4charles': 'Steakhouse · West Village', carbone: 'Italian · Greenwich Village', tatiana: 'Afro-Caribbean · Lincoln Center',
  humm: 'New American · West Village', monkeybar: 'American · Midtown East', bungalow: 'Indian · East Village', ramenbyra: 'Japanese · East Village',
  ambassadors: 'North Indian · NoMad', fourhorsemen: 'New American · Williamsburg', lilia: 'Italian · Williamsburg',
};
test('each catalog restaurant says its cuisine and neighborhood, in at most 60 characters', () => {
  assert.deepEqual(Object.fromEntries(CATALOG.map(e => [e.id, e.about])), ABOUT);
  for (const e of CATALOG) assert.ok(e.about.length <= ABOUT_MAX, e.id);
});
test('the catalog as the page lists it, and a restaurant added from it, carry the cuisine and neighborhood', () => {
  assert.deepEqual(Object.fromEntries(catalogView(startingRules()).restaurants.map(e => [e.id, e.about])), ABOUT);
  assert.equal(fromCatalog(catalogEntry('carbone')).about, 'Italian · Greenwich Village');
});
const venue = (venueId, more) => ({ id: 'dinner', platform: 'resy', resy: { venueId, slug: 'dinner', location: 'new-york-ny' }, ...more });
test("aboutOf gives the restaurant's own text, an empty one included", () => {
  assert.equal(aboutOf(venue(6194, { about: 'Red sauce · The Village' })), 'Red sauce · The Village');
  assert.equal(aboutOf(venue(6194, { about: '' })), '');
});
// A list written before 2026-12-21 has no about. Its restaurants are known by their venue or store ids, as everywhere.
test("aboutOf gives a restaurant without a text the catalog's for the same restaurant", () => {
  assert.equal(aboutOf(venue(6194)), 'Italian · Greenwich Village');
  assert.equal(aboutOf({ id: 'dinner', platform: 'doordash', doordash: { slug: 'dinner', storeId: '0128c310-5d6e-4cac-95a2-291a356f7dca' } }), 'Mediterranean · SoHo');
});
test('aboutOf is empty for a restaurant with no text that the catalog does not know', () => {
  assert.equal(aboutOf(venue(900001)), '');
  assert.equal(aboutOf(venue(900001, { id: 'carbone' })), '');
});
