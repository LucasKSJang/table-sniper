// Adding a restaurant from a link the user pastes, and looking one up without adding it. This module decides each answer;
// src/dashboard/server.mjs only routes. A restaurant the catalog knows, or the list knows by its link, needs no lookup; any
// other is looked up in a tab of the bot's watch window (src/lookup.mjs). A new restaurant starts switched off, links only
// and in test mode: no add can fail on the cap of 5 on, and switching it on stays a deliberate tap.
import { ROSTER_MAX, PLATFORMS, timeZoneOf } from './rules.mjs';
import { CATALOG, STARTING_SLOW, fromCatalog } from './catalog.mjs';
import { parseRestaurantLink, isOlderResyLink, matchesLink, sameRestaurant } from './links.mjs';

const ID_MAX = 20;
const NAME_MAX = 40;
// A DoorDash store id as the add route takes it (src/dashboard/server.mjs) and the rules want it.
export const STORE_ID = /^[0-9a-f-]{36}$/;
// The spacing of fast checks that every catalog entry of the platform uses.
const FAST_INTERVAL_SEC = { doordash: { min: 25, max: 30 }, resy: { min: 12, max: 15 } };

// An error answer's status. cancelled follows only a caller who hung up, so nobody receives it.
const STATUS = {
  not_a_link: 400, older_link: 400, list_full: 400, invalid: 400, listed: 409, pending: 409, not_found: 404, rate_limited: 429,
  no_chrome: 503, busy: 503, challenge: 502, refused: 502, unreadable: 502, error: 502, cancelled: 499,
};
const minutes = sec => {
  const n = Math.max(1, Math.ceil(sec / 60));
  return `${n} minute${n === 1 ? '' : 's'}`;
};
// label: the platform's name (Resy, DoorDash); sec: how long the platform asked the bot to wait, when it said.
const WORDS = {
  not_a_link: () => "This link doesn't lead to a page where you book a table on Resy or DoorDash, the two sites the bot works with. Open the restaurant's booking page there, copy the address from the bar at the top of your browser and paste it here.",
  older_link: () => 'That is an older kind of Resy link. Open it in your browser, then copy the address from there and paste it here.',
  list_full: () => `The list already holds ${ROSTER_MAX} restaurants, the most it can hold.`,
  listed: () => 'That restaurant is already on the list.',
  pending: () => 'The bot still holds a table at that restaurant from before it left the list. Try again in a few minutes.',
  no_chrome: () => "The bot could not reach its Chrome to look the restaurant up. Check that the bot's Chrome is open, then try again.",
  // Over an hour: the DoorDash quiet rule (src/lookup.mjs) alone refuses lookups for up to half an hour around each fast
  // window, and one may follow another.
  busy: () => 'The bot is busy watching for tables right now. Try again later; around a release time this can take over an hour.',
  rate_limited: (label, sec) => `${label} is limiting the bot's requests right now. Try again in ${sec > 0 ? minutes(sec) : 'a few minutes'}.`,
  challenge: label => `${label} asked for a robot check, which the bot never solves, so it could not look the restaurant up. Try again later.`,
  refused: label => `${label} refused the bot's request, so it could not look the restaurant up. Try again later.`,
  not_found: label => `${label} has no restaurant at that link.`,
  unreadable: label => `The bot could not tell from ${label}'s answer which restaurant that link is.`,
  error: () => 'Something went wrong while looking the restaurant up. Try again in a few minutes.',
  cancelled: () => 'The request ended before the lookup did, so nothing was added.',
};

// The reasons a lookup answers with (src/lookup.mjs). Any other, such as one only an add gives, is the lookup going wrong.
const LOOKUP_REASONS = new Set(['no_chrome', 'busy', 'rate_limited', 'challenge', 'refused', 'not_found', 'unreadable', 'cancelled', 'error']);

// { status, body: { reason, errors: [sentence], id?, retryAfterSec? } }. A reason the table does not know reads as error.
function refusal(reason, { platform, id, retryAfterSec, errors } = {}) {
  const known = Object.hasOwn(STATUS, reason) ? reason : 'error';
  const body = { reason: known, errors: errors ?? [WORDS[known](PLATFORMS[platform]?.label, retryAfterSec)] };
  if (id !== undefined) body.id = id;
  if (retryAfterSec !== undefined) body.retryAfterSec = retryAfterSec;
  return { status: STATUS[known], body };
}

// The answer to a link that names no restaurant.
const unreadLink = link => refusal(isOlderResyLink(link) ? 'older_link' : 'not_a_link');

// The answer to a failure nothing here foresaw, in the catalog and add routes (an unreadable rules.json, a failed write):
// error's status in plain words, never the failure's own message, which can hold paths.
export const unexpectedFailure = () => ({ status: STATUS.error,
  body: { reason: 'error', errors: ['Something went wrong in the bot; try again in a few minutes.'] } });

// The base made unique on the list: -2, -3 and so on, the base cut short enough that the id stays within 20 characters.
function uniqueId(base, taken) {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : `-${n}`;
    const id = `${base.slice(0, ID_MAX - suffix.length)}${suffix}`;
    if (!taken.has(id)) return id;
  }
}

// The name's letters and digits, accents dropped, or the slug for a name with none, made unique on the list.
export function restaurantId(name, slug, taken) {
  const letters = String(name ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, ID_MAX);
  return uniqueId(letters || String(slug ?? '').slice(0, ID_MAX), taken);
}

// A name from a platform's answer, cut to the rules' 40 characters; a cut that ends on a space leaves none at the end.
const fitName = name => String(name ?? '').trim().slice(0, NAME_MAX).trimEnd();

// A restaurant of the user's rules from a looked-up one (src/lookup.mjs), with its cuisine and neighborhood when the lookup
// found them: a party of 2 for the next 14 days, watched slowly from 07:00 to 01:00, and no fast window until the user
// enters the time its tables are released.
export function newRestaurant(found, taken) {
  const { platform } = found;
  const name = fitName(found.name);
  const ids = platform === 'resy'
    ? { venueId: found.resy.venueId, slug: found.resy.slug, location: found.resy.location }
    : { slug: found.doordash.slug, storeId: found.doordash.storeId };
  return {
    id: restaurantId(name, ids.slug, taken), name, enabled: false, testMode: true, linkOnly: true, platform, [platform]: ids,
    partySize: 2, daysAhead: 14, preferredTime: '19:00', wants: [], rules: [],
    schedule: { fastWindows: [], fastOffsetsDays: [], fastIntervalSec: { ...FAST_INTERVAL_SEC[platform] }, slow: { ...STARTING_SLOW } },
    ...(found.robotCheck === true ? { robotCheck: true } : {}),
    ...(typeof found.about === 'string' && found.about ? { about: found.about } : {}),
  };
}

// A store id means something only on a DoorDash page.
const storeOf = (parsed, storeId) => (parsed.platform === 'doordash' && storeId ? storeId : undefined);
// The restaurant a link names: by its page and, once the caller chose one of a DoorDash page's restaurants, by its store.
const named = (x, parsed, storeId) => matchesLink(x, parsed) && (!storeId || x.doordash?.storeId === storeId);
// The restaurant of the list that the link names, or that is the same one as candidate (src/links.mjs), or null. A
// DoorDash link with no store id names none by itself: the restaurants of one page share its slug, so which of them it is
// takes the catalog or a lookup, and then the store id.
const listedAs = (rules, parsed, storeId, candidate) => {
  const byLink = parsed.platform !== 'doordash' || storeId !== undefined;
  return rules.restaurants.find(x => (byLink && named(x, parsed, storeId))
    || (candidate !== undefined && sameRestaurant(x, candidate))) ?? null;
};
const listedView = x => ({ platform: x.platform, name: x.name, [x.platform]: { ...x[x.platform] } });
const foundView = x => ({ ...listedView(x), robotCheck: x.robotCheck === true });

// Which restaurant a link means, for an add and for a lookup: the one catalog entry the link names, with no lookup; else
// what the lookup finds there, which is a catalog entry when it is the same restaurant as one. Answers { entry } or
// { found }, { choices } for a DoorDash page that shows several restaurants, or { refused }.
async function resolveLink({ parsed, storeId, lookup, signal }) {
  const known = CATALOG.filter(e => named(e, parsed, storeId));
  if (known.length === 1) return { entry: known[0] };
  if (!lookup) return { refused: refusal('no_chrome', { platform: parsed.platform }) };
  let r;
  try {
    r = await lookup.resolve(parsed, { storeId, signal });
  } catch {
    r = { ok: false, reason: 'error' };
  }
  // A caller who hung up meanwhile gets nothing, whatever the lookup answered.
  if (signal?.aborted) return { refused: refusal('cancelled') };
  if (!r?.ok) {
    if (!LOOKUP_REASONS.has(r?.reason)) return { refused: refusal('error') };
    return { refused: refusal(r.reason, { platform: parsed.platform, retryAfterSec: r.retryAfterSec }) };
  }
  if (r.choices) {
    // A store whose id the add route refuses could never be picked, and a store's name is the platform's text, which
    // reaches Claude's tool result, so it is cut as a restaurant's name is.
    const choices = r.choices.filter(c => typeof c?.storeId === 'string' && STORE_ID.test(c.storeId))
      .map(c => ({ storeId: c.storeId, name: fitName(c.name) }));
    return choices.length ? { choices } : { refused: refusal('unreadable', { platform: parsed.platform }) };
  }
  const entry = CATALOG.find(e => sameRestaurant(e, r.found));
  return entry ? { entry } : { found: r.found };
}

// What a link names, changing nothing. A restaurant already listed is an answer here, not an error: 200 { found, listed },
// with listed its id or null; for a listed restaurant, found is its name, platform and ids.
export async function lookUp({ rules, link, storeId, lookup, signal }) {
  const parsed = parseRestaurantLink(link);
  if (!parsed) return unreadLink(link);
  const chosen = storeOf(parsed, storeId);
  const byLink = listedAs(rules, parsed, chosen);
  if (byLink) return { status: 200, body: { found: listedView(byLink), listed: byLink.id } };
  const r = await resolveLink({ parsed, storeId: chosen, lookup, signal });
  if (r.refused) return r.refused;
  if (r.choices) return { status: 200, body: { choices: r.choices } };
  const known = r.entry ?? r.found;
  const same = rules.restaurants.find(x => sameRestaurant(x, known));
  return { status: 200, body: same ? { found: listedView(same), listed: same.id } : { found: foundView(known), listed: null } };
}

// What the rules as read refuse of an add: a full list, or the restaurant already on it. Null when they refuse nothing.
function refusedOn(rules, parsed, storeId, candidate) {
  if (rules.restaurants.length >= ROSTER_MAX) return refusal('list_full');
  const listed = listedAs(rules, parsed, storeId, candidate);
  return listed ? refusal('listed', { id: listed.id }) : null;
}

// Adds the restaurant a link names: 201 { ok: true, restaurant }, 200 { choices }, or an error. timeZone: the zone the bot
// schedules in, which decides whether a catalog restaurant keeps the catalog's release times (src/catalog.mjs
// fromCatalog); none given, it is the zone the rules name (New York when they name none).
export async function addFromLink({ store, link, storeId, lookup, signal, timeZone, now = () => new Date() }) {
  const parsed = parseRestaurantLink(link);
  if (!parsed) return unreadLink(link);
  const chosen = storeOf(parsed, storeId);
  const early = refusedOn(store.readRules(), parsed, chosen);
  if (early) return early;
  const r = await resolveLink({ parsed, storeId: chosen, lookup, signal });
  if (r.refused) return r.refused;
  if (r.choices) return { status: 200, body: { choices: r.choices } };
  // The lookup took time, so the rules are read again, and from here to the write nothing is awaited: a change made
  // meanwhile is kept, and of two adds of one restaurant at once, the second sees the first.
  const rules = store.readRules();
  const refused = refusedOn(rules, parsed, chosen, r.entry ?? r.found);
  if (refused) return refused;
  const taken = new Set(rules.restaurants.map(x => x.id));
  const restaurant = r.entry ? fromCatalog(r.entry, { id: uniqueId(r.entry.id, taken) }, { timeZone: timeZone ?? timeZoneOf(rules) })
    : newRestaurant(r.found, taken);
  // A caller who hung up writes nothing, checked once more right before the write.
  if (signal?.aborted) return refusal('cancelled');
  // It starts clean, whatever an earlier stay on the list left under its id: one taken out of rules.json by hand keeps its
  // record. When that cannot be dropped, nothing is added; nor while a table held then may still be booked, since the lock
  // would go with the record. A hold whose end the platform did not give counts as over: it could never be waited out.
  if (Date.parse(store.readStates().restaurants[restaurant.id]?.hold?.expiresAt) > now().getTime()) return refusal('pending');
  store.forgetRestaurant(restaurant.id);
  const v = store.writeRules({ ...rules, restaurants: [...rules.restaurants, restaurant] }, 'dashboard');
  if (v.ok) return { status: 201, body: { ok: true, restaurant } };
  // Only the new restaurant can be refused here: the rules were valid as read, and it starts switched off. One built from
  // a platform's answer (an odd slug or store id) means the answer did not say which restaurant the link is, and the
  // rules' own words are not for the person who pasted it. The catalog is pinned valid (test/catalog.test.mjs), so a
  // catalog restaurant refused is a catalog bug, and the rules' words say where.
  return r.entry ? refusal('invalid', { errors: v.errors }) : refusal('unreadable', { platform: parsed.platform });
}
