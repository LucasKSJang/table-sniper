import { test } from 'node:test';
import assert from 'node:assert/strict';
import { restaurantId, newRestaurant } from '../src/adding.mjs';
import { validateRules } from '../src/rules.mjs';

// Two restaurants as a lookup finds them, both invented.
const QUILLFISH = { platform: 'doordash', name: 'Quillfish NYC', doordash: { slug: 'quillfishny', storeId: '22222222-2222-4222-8222-222222222222' }, robotCheck: false };
const MARROWBYS = { platform: 'resy', name: "Marrowby's", resy: { venueId: 900001, slug: 'marrowbys', location: 'new-york-ny' }, robotCheck: false };

test('restaurantId keeps the letters and digits of the name, and stays unique', () => {
  const none = new Set();
  assert.equal(restaurantId("Marrowby's", 'marrowbys', none), 'marrowbys');
  assert.equal(restaurantId('4 Charles Prime Rib', '4-charles-prime-rib', none), '4charlesprimerib');
  assert.equal(restaurantId('Café Brindille', 'cafe-brindille', none), 'cafebrindille');
  assert.equal(restaurantId('The Crane at the Compass Building', 'the-crane', none), 'thecraneatthecompass');
  assert.equal(restaurantId('東京', 'tokyo-ramen', none), 'tokyo-ramen');
  assert.equal(restaurantId("Marrowby's", 'marrowbys', new Set(['marrowbys'])), 'marrowbys-2');
  assert.equal(restaurantId("Marrowby's", 'marrowbys', new Set(['marrowbys', 'marrowbys-2'])), 'marrowbys-3');
  assert.equal(restaurantId('The Crane at the Compass Building', 'the-crane', new Set(['thecraneatthecompass'])), 'thecraneatthecompa-2');
});

test('a new restaurant from a link starts off, links only and in test mode, for two people and the next two weeks', () => {
  assert.deepEqual(newRestaurant(MARROWBYS, new Set()), {
    id: 'marrowbys', name: "Marrowby's", enabled: false, testMode: true, linkOnly: true, platform: 'resy',
    resy: { venueId: 900001, slug: 'marrowbys', location: 'new-york-ny' }, partySize: 2, daysAhead: 14, preferredTime: '19:00',
    wants: [], rules: [], schedule: { fastWindows: [], fastOffsetsDays: [], fastIntervalSec: { min: 12, max: 15 },
      slow: { from: '07:00', to: '01:00', everyMin: 10 } } });
  const quillfish = newRestaurant(QUILLFISH, new Set());
  assert.deepEqual([quillfish.id, quillfish.doordash], ['quillfishnyc', QUILLFISH.doordash]);
  assert.deepEqual(quillfish.schedule.fastIntervalSec, { min: 25, max: 30 });
  const long = newRestaurant({ ...MARROWBYS, name: '  Ristorante Pesce e Vino della Costiera Amalfi ' }, new Set());
  assert.equal(long.name, 'Ristorante Pesce e Vino della Costiera A');
  // A cut that ends on a space leaves no space at the end of the name.
  assert.equal(newRestaurant({ ...MARROWBYS, name: 'The Restaurant at the Top of the Harbor Yards' }, new Set()).name, 'The Restaurant at the Top of the Harbor');
  const robot = newRestaurant({ ...MARROWBYS, name: 'Torrisi', resy: { venueId: 64593, slug: 'torrisi', location: 'new-york-ny' }, robotCheck: true }, new Set());
  assert.equal(robot.robotCheck, true);
  assert.equal(validateRules({ version: 2, pauses: [], restaurants: [quillfish, long, robot] }).ok, true);
});

test('a new restaurant keeps the cuisine and neighborhood the lookup found, and has no about when it found none', () => {
  assert.equal(newRestaurant({ ...MARROWBYS, about: 'Diner · HARBOR ROW' }, new Set()).about, 'Diner · HARBOR ROW');
  for (const none of [undefined, null, '', 5]) assert.equal('about' in newRestaurant({ ...MARROWBYS, about: none }, new Set()), false, String(none));
});
