// The restaurants the bot ships with (src/catalog.json): what each one is, where it is on Resy or DoorDash and when its
// tables tend to open. Nothing personal lives here: who wants which table, and what is switched on, is the
// user's rules.json. A fresh install starts as this catalog with every restaurant off.
// The release times were checked on 2026-12-30: the times against the restaurants' own pages and Resy's guide to them, and
// daysAhead on Resy against how far each calendar went. A restaurant that counts the day itself says one day more, as 4 Charles
// does with its 21. The Eighty Six, The Corner Store and Ambassadors Clubhouse announce no time, so they have no fast window.
// Ambassadors Clubhouse puts out a whole month about two weeks before it begins, so it has 45 days, the most the bot can look ahead.
// When a month of 31 days comes out before the 17th, its last day or two are seen a day or two later.
// Ramen By Ra releases its tables only on the 1st and the 15th, up to 31 days ahead, and a window can't say that: it is there every day.
// What a restaurant is (about) is its platform's own cuisine and neighborhood labels, read on 2026-12-21, but for
// Straker's cuisine, which Resy calls only "Seasonal": The Infatuation lists it as Mediterranean.
import data from './catalog.json' with { type: 'json' };
import { venuePage } from './platforms/resy.mjs';
import { restaurantPage } from './platforms/doordash.mjs';
import { sameRestaurant } from './links.mjs';
import { partySizesOf } from './rules.mjs';
import { sameZone } from './time.mjs';

const deepFreeze = x => {
  if (x && typeof x === 'object') Object.values(x).forEach(deepFreeze);
  return Object.freeze(x);
};

export const CATALOG = deepFreeze(structuredClone(data));

// The slow sweep every restaurant starts with: 07:00 to 01:00, one check every 10 minutes.
export const STARTING_SLOW = Object.freeze({ from: '07:00', to: '01:00', everyMin: 10 });

export const catalogEntry = id => CATALOG.find(e => e.id === id) ?? null;

// The zone of the catalog's release times.
const CATALOG_TIME_ZONE = 'America/New_York';

// A restaurant of the user's rules from a catalog entry: off, links only, in test mode, nothing wanted yet. timeZone: the
// zone the bot schedules in. In any zone but New York the entry's release times would be read as that zone's, so the
// restaurant then starts with no fast window, as one added from a link does, until the user enters when its tables open.
export function fromCatalog(entry, overrides = {}, { timeZone = CATALOG_TIME_ZONE } = {}) {
  const x = structuredClone(entry);
  const fast = sameZone(timeZone, CATALOG_TIME_ZONE) ? {} : { fastWindows: [], fastOffsetsDays: [] };
  return {
    ...x,
    enabled: false, testMode: true, linkOnly: true, preferredTime: '19:00', wants: [], rules: [],
    schedule: { ...x.schedule, ...fast, slow: { ...STARTING_SLOW } },
    ...overrides,
  };
}

// What a fresh install writes to rules.json. No timeZone key: absent means New York.
export const startingRules = () => ({ version: 2, pauses: [], restaurants: CATALOG.map(e => fromCatalog(e)) });

// The line under a restaurant's name (src/about.mjs): its own, an empty one included, else the catalog's for the same
// restaurant, else ''. A list written before restaurants had one shows the catalog's this way, with no change to the file.
export const aboutOf = restaurant => (typeof restaurant?.about === 'string' ? restaurant.about
  : CATALOG.find(e => sameRestaurant(e, restaurant))?.about ?? '');

// The page a person would open, or paste, for a restaurant.
export const restaurantLink = entry => (entry.resy ? venuePage(entry.resy) : restaurantPage(entry.doordash));

// The catalog as the dashboard and the extension list it. releases: the times its tables tend to open (its fast
// windows). listed: the id of the restaurant on the user's list that is the same one, or null.
export function catalogView(rules) {
  return {
    restaurants: CATALOG.map(e => ({
      id: e.id, name: e.name, about: e.about, platform: e.platform, link: restaurantLink(e), partySizes: [...partySizesOf(e)], daysAhead: e.daysAhead,
      releases: e.schedule.fastWindows.map(w => ({ ...w })), robotCheck: e.robotCheck === true,
      listed: rules.restaurants.find(x => sameRestaurant(x, e))?.id ?? null,
    })),
  };
}
