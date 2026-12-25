import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createLookup } from '../src/lookup.mjs';
import { addFromLink } from '../src/adding.mjs';
import { createStore } from '../src/store.mjs';
import { createWatchSession } from '../src/platforms/doordash.mjs';
import { RESY_HEADERS } from '../src/platforms/resy.mjs';
import { seededDir } from './rules-fixtures.mjs';

const fixture = name => JSON.parse(fs.readFileSync(new URL(`./fixtures/resy/${name}`, import.meta.url), 'utf8'));
// The answers in test/fixtures are invented, and so are their restaurants.
const HERON_DETAILS = fs.readFileSync(new URL('./fixtures/doordash/details-theglassheron.json', import.meta.url), 'utf8');
const MARROWBYS = { platform: 'resy', location: 'new-york-ny', slug: 'marrowbys' };
const HERON = { platform: 'doordash', slug: 'theglassheron' };
const HERON_ID = '11111111-1111-4111-8111-111111111111';
const QUILLFISH_ID = '22222222-2222-4222-8222-222222222222';
const LARDER_ID = '33333333-3333-4333-8333-333333333333';
const WALRUS_ID = '44444444-4444-4444-8444-444444444444';
const t = Date.parse('2026-12-21T15:00:00Z');
const settle = () => new Promise(r => setImmediate(r));
// A promise that must settle within ms, so a lookup that would hang fails its test instead of stalling the run.
const within = (p, ms = 2000) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('no answer')), ms).unref())]);

// A tab in the style of fakePage (test/doordash-adapter.test.mjs): it records its page loads, the calls sent from it
// (url and init) and its closing. answer(arg) is the answer to a call; title is the page's (a promise that never
// settles: a title Chrome never gives); loaded is what a page load answers (Playwright's response, or null); closing
// is a promise the closing waits for.
function fakeTab({ answer, title, loaded, closing }) {
  const calls = [];
  return {
    calls,
    goto: async u => { calls.push(['goto', u]); return loaded; },
    evaluate: async (_fn, arg) => { calls.push(['fetch', arg.url, arg.init]); return answer(arg); },
    title: async () => title,
    frames: () => [],
    close: async () => { calls.push(['close']); await closing; },
  };
}

// A lookup on fakes: the link hands out one tab and counts the tabs asked for (tabs), those not closed yet (open) and the
// most open at once (most); the pacer records each call and gives a turn at once, unless hold(opts) holds it. cooldown
// and watch start as the bot's do.
function setup({ answer = () => ({ status: 200, text: HERON_DETAILS, ms: 5 }), title = 'DoorDash', loaded = null, closing,
  hold = null, browser = async () => ({}), ...options } = {}) {
  const tab = fakeTab({ answer, title, loaded, closing });
  const link = { tabs: 0, open: 0, most: 0, browser, watchTab: async () => {
    link.tabs++;
    link.most = Math.max(link.most, ++link.open);
    return tab;
  } };
  const close = tab.close;
  tab.close = async () => { await close(); link.open--; };
  const paced = [];
  const pace = opts => { paced.push(opts); return hold ? hold(opts) : Promise.resolve(); };
  const cooldown = { until: 0 };
  const watch = createWatchSession();
  const lookup = createLookup({ link, pace, cooldown, watch, now: () => t, ...options });
  return { lookup, tab, link, paced, cooldown, watch };
}
const fetched = tab => tab.calls.some(c => c[0] === 'fetch');

test("a Resy link is read in a watch tab of the bot, without the account's cookies, and the tab is closed", async () => {
  const venue = fixture('find-marrowbys.json').results.venues[0].venue;
  const { lookup, tab, paced } = setup({ answer: () => ({ status: 200, text: JSON.stringify(venue), ms: 5 }) });
  const r = await lookup.resolve({ platform: 'resy', location: 'new-york-ny', slug: 'marrowbys' });
  assert.deepEqual(r, { ok: true, found: { platform: 'resy', name: "Marrowby's",
    resy: { venueId: 900001, slug: 'marrowbys', location: 'new-york-ny' }, robotCheck: false, about: 'Diner · HARBOR ROW' } });
  assert.deepEqual(tab.calls, [['goto', 'https://resy.com/'],
    ['fetch', 'https://api.resy.com/3/venue?url_slug=marrowbys&location=new-york-ny', { headers: RESY_HEADERS, credentials: 'omit' }], ['close']]);
  assert.equal(paced.length, 0);
});

test('a DoorDash link takes two turns of the shared pacer: the page, then the details', async () => {
  const turns = []; // how many tab calls had gone out at each turn
  const s = setup({ hold: async () => { turns.push(s.tab.calls.length); } });
  const { lookup, tab, paced } = s;
  const r = await lookup.resolve({ platform: 'doordash', slug: 'theglassheron' });
  assert.deepEqual(r, { ok: true, found: { platform: 'doordash', name: 'The Glass Heron',
    doordash: { slug: 'theglassheron', storeId: HERON_ID }, robotCheck: false, about: 'Chophouse · Fern Hill' } });
  assert.deepEqual(tab.calls.map(c => c.slice(0, 2)), [['goto', 'https://www.doordash.com/reservations/r/theglassheron'],
    ['fetch', '/unified-gateway/dine_out/v1/merchant/details?store_slug=theglassheron&reservation.date=2026-12-21&reservation.party_size=2'], ['close']]);
  assert.equal(paced.length, 2);
  assert.deepEqual(turns, [0, 1]);
});

test('no DoorDash call while a 429 lasts', async () => {
  const { lookup, link, paced, cooldown } = setup();
  cooldown.until = t + 120_000;
  assert.deepEqual(await lookup.resolve(HERON), { ok: false, reason: 'rate_limited', retryAfterSec: 120 });
  assert.deepEqual([link.tabs, paced.length], [0, 0]);
});

test('a 429 that starts while the lookup waits for the pacer stops it before the call', async () => {
  const s = setup({ hold: async () => { s.cooldown.until = t + 60_000; } }); // another restaurant was refused meanwhile
  assert.deepEqual(await s.lookup.resolve(HERON), { ok: false, reason: 'rate_limited', retryAfterSec: 60 });
  assert.deepEqual([s.link.tabs, s.tab.calls], [0, []]); // the first turn comes before the tab
});

// A lookup that waits for the pacer holds no tab open in the bot's watch window.
test('a DoorDash lookup opens its tab only once the pacer gives it the first turn', async () => {
  let give;
  const s = setup({ hold: () => (s.paced.length === 1 ? new Promise(r => { give = r; }) : Promise.resolve()) });
  const pending = s.lookup.resolve(HERON);
  for (let i = 0; i < 20 && !s.paced.length; i++) await settle();
  for (let i = 0; i < 5; i++) await settle();
  assert.deepEqual([s.paced.length, s.link.tabs], [1, 0]);
  give();
  assert.ok((await within(pending)).found);
  assert.deepEqual([s.paced.length, s.link.tabs], [2, 1]);
});

// The first turn comes before the tab, so a 429 or a new watch session that begins while the tab opens is seen again
// before the page loads: no DoorDash call while a 429 lasts (CLAUDE.md).
test('a 429 or a new watch session that begins while the DoorDash tab opens is seen before the page load', async () => {
  const cooled = setup();
  const openCooled = cooled.link.watchTab;
  cooled.link.watchTab = async browser => { cooled.cooldown.until = t + 45_000; return openCooled(browser); };
  assert.deepEqual(await cooled.lookup.resolve(HERON), { ok: false, reason: 'rate_limited', retryAfterSec: 45 });
  assert.deepEqual([cooled.tab.calls, cooled.paced.length], [[['close']], 1]);
  const renewed = setup();
  let done;
  const openRenewed = renewed.link.watchTab;
  renewed.link.watchTab = async browser => {
    // As a new session of the bot does, it is cleared when it ends.
    renewed.watch.renewing = new Promise(r => { done = () => { renewed.watch.renewing = null; r(true); }; });
    return openRenewed(browser);
  };
  const pending = renewed.lookup.resolve(HERON);
  for (let i = 0; i < 20 && !renewed.link.tabs; i++) await settle();
  for (let i = 0; i < 5; i++) await settle();
  assert.deepEqual([renewed.link.tabs, renewed.tab.calls], [1, []]);
  done();
  assert.ok((await within(pending)).found);
  assert.equal(fetched(renewed.tab), true);
});

test('a 429 answer starts the shared cooldown', async () => {
  const { lookup, cooldown } = setup({ answer: () => ({ status: 429, text: '', ms: 5, retryAfter: '241' }) });
  assert.deepEqual(await lookup.resolve(HERON), { ok: false, reason: 'rate_limited', retryAfterSec: 241 });
  assert.equal(cooldown.until, t + 241_000);
});

// No DoorDash call while a 429 lasts, the page load's own 429 included.
test('a 429 on the DoorDash page load starts the shared cooldown, and no details call follows', async () => {
  const { lookup, tab, paced, cooldown } = setup({ loaded: { status: () => 429, headers: () => ({ 'retry-after': '90' }) } });
  assert.deepEqual(await lookup.resolve(HERON), { ok: false, reason: 'rate_limited', retryAfterSec: 90 });
  assert.equal(cooldown.until, t + 90_000);
  assert.equal(fetched(tab), false);
  assert.equal(paced.length, 1);
  assert.deepEqual(tab.calls.at(-1), ['close']);
});

test('no DoorDash lookup in a fast window or within 15 minutes of one', async () => {
  const withWindow = async w => {
    const { lookup, link, watch } = setup();
    watch.windows.set('thecornerstore 28147fe3-96cf-4826-af76-e54872b4e248', w);
    const r = await lookup.resolve(HERON);
    return [r.found ? 'found' : r.reason, link.tabs];
  };
  assert.deepEqual(await withWindow({ fastUntil: t + 60_000, ownWindowAt: Infinity }), ['busy', 0]);
  assert.deepEqual(await withWindow({ fastUntil: 0, ownWindowAt: t + 14 * 60_000 }), ['busy', 0]);
  assert.deepEqual(await withWindow({ fastUntil: 0, ownWindowAt: t + 16 * 60_000 }), ['found', 1]);
});

test('no lookup while any restaurant watches fast', async () => {
  for (const parsed of [MARROWBYS, HERON]) {
    const { lookup, link, paced } = setup({ busy: () => true });
    assert.deepEqual(await lookup.resolve(parsed), { ok: false, reason: 'busy' });
    assert.deepEqual([link.tabs, paced.length], [0, 0]);
  }
});

// A restaurant backing off on one platform keeps only that platform's lookups waiting.
test('busy is asked about the platform of the link', async () => {
  const asked = [];
  const { lookup, link } = setup({ busy: platform => { asked.push(platform); return true; } });
  assert.deepEqual(await lookup.resolve(MARROWBYS), { ok: false, reason: 'busy' });
  assert.deepEqual(await lookup.resolve(HERON), { ok: false, reason: 'busy' });
  assert.deepEqual([asked, link.tabs], [['resy', 'doordash'], 0]);
});

test('the lookup waits for a new watch session under way', async () => {
  const { lookup, tab, watch } = setup();
  let renewed;
  // As a new session of the bot does, it is cleared when it ends.
  watch.renewing = new Promise(r => { renewed = () => { watch.renewing = null; r(true); }; });
  const pending = lookup.resolve(HERON);
  for (let i = 0; i < 5; i++) await settle();
  assert.equal(fetched(tab), false);
  renewed();
  assert.ok((await within(pending)).found);
  assert.equal(fetched(tab), true);
});

test('a 401 reads as refused and starts no session', async () => {
  const { lookup, watch } = setup({ answer: () => ({ status: 401, text: '', ms: 5 }) });
  assert.deepEqual(await lookup.resolve(HERON), { ok: false, reason: 'refused' });
  assert.equal(watch.generation, 0);
  assert.equal(watch.renewing, null);
});

test('a robot check on the DoorDash page ends the lookup', async () => {
  const { lookup, tab, paced } = setup({ title: 'Just a moment...' });
  assert.deepEqual(await lookup.resolve(HERON), { ok: false, reason: 'challenge' });
  assert.equal(fetched(tab), false);
  assert.equal(paced.length, 1);
  assert.deepEqual(tab.calls.at(-1), ['close']);
});

// playwright-core sends title() with no time limit of its own (src/bounded.mjs).
test('a DoorDash page that never answers the robot check read ends the lookup as an error, and the tab is closed', async () => {
  const { lookup, tab } = setup({ title: new Promise(() => {}), limitMs: 20 });
  assert.deepEqual(await within(lookup.resolve(HERON)), { ok: false, reason: 'error' });
  assert.equal(fetched(tab), false);
  assert.deepEqual(tab.calls.at(-1), ['close']);
});

test('an Imperva page or a 404 from Resy', async () => {
  const imperva = setup({ answer: () => ({ status: 403, text: 'Pardon Our Interruption', ms: 5 }) });
  assert.deepEqual(await imperva.lookup.resolve(MARROWBYS), { ok: false, reason: 'challenge' });
  const missing = setup({ answer: () => ({ status: 404, text: '{"status":404,"message":"Not Found"}', ms: 5 }) });
  assert.deepEqual(await missing.lookup.resolve(MARROWBYS), { ok: false, reason: 'not_found' });
});

test('a Resy answer that is not JSON reads as unreadable', async () => {
  const { lookup } = setup({ answer: () => ({ status: 200, text: '<html><body>Resy</body></html>', ms: 5 }) });
  assert.deepEqual(await lookup.resolve(MARROWBYS), { ok: false, reason: 'unreadable' });
});

test('a Resy 403 without a block page reads as refused', async () => {
  const { lookup } = setup({ answer: () => ({ status: 403, text: '{"message":"Forbidden"}', ms: 5 }) });
  assert.deepEqual(await lookup.resolve(MARROWBYS), { ok: false, reason: 'refused' });
});

test('an answer with several stores and none of its own asks which one; the choice is then found', async () => {
  const j = JSON.parse(HERON_DETAILS);
  delete j.merchant_details.page_header.store_id;
  const { lookup } = setup({ answer: () => ({ status: 200, text: JSON.stringify(j), ms: 5 }) });
  const { ok, choices } = await lookup.resolve(HERON);
  assert.equal(ok, true);
  assert.deepEqual(choices.map(c => c.storeId).sort(), [HERON_ID, QUILLFISH_ID, LARDER_ID, WALRUS_ID]);
  assert.equal(choices.find(c => c.storeId === LARDER_ID).name, 'Pim’s Larder');
  assert.equal(choices.find(c => c.storeId === QUILLFISH_ID).name, 'quillfishny'); // no name: its slug
  const chosen = await lookup.resolve(HERON, { storeId: LARDER_ID });
  assert.deepEqual([chosen.found.doordash, chosen.found.about], [{ slug: '3lamplightsq', storeId: LARDER_ID }, 'Bakery · Lamplight Square']);
  assert.deepEqual(await lookup.resolve(HERON, { storeId: '00000000-0000-4000-8000-000000000000' }), { ok: false, reason: 'not_found' });
});

test('an answer with one store, not marked as its own, finds that store', async () => {
  const one = { merchant_details: { mosaic: [[{ key: 'reservation_store_id', value: LARDER_ID }, { key: 'store_name', value: 'Pim’s Larder' }]] } };
  const { lookup } = setup({ answer: () => ({ status: 200, text: JSON.stringify(one), ms: 5 }) });
  assert.deepEqual(await lookup.resolve({ platform: 'doordash', slug: '3lamplightsq' }), { ok: true, found: { platform: 'doordash',
    name: 'Pim’s Larder', doordash: { slug: '3lamplightsq', storeId: LARDER_ID }, robotCheck: false, about: null } });
});

test('a caller who gives up leaves the pacer queue and gets nothing', async () => {
  const untilAborted = ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  const gaveUp = setup({ hold: untilAborted });
  const ac = new AbortController();
  const pending = gaveUp.lookup.resolve(HERON, { signal: ac.signal });
  for (let i = 0; i < 20 && !gaveUp.paced.length; i++) await settle();
  assert.equal(gaveUp.paced.length, 1);
  ac.abort();
  assert.deepEqual(await within(pending), { ok: false, reason: 'cancelled' });
  assert.equal(gaveUp.paced[0].signal.aborted, true);
  assert.deepEqual([gaveUp.link.tabs, gaveUp.tab.calls], [0, []]); // no tab while the first turn is pending
  const waited = setup({ hold: untilAborted, paceWaitMs: 20 });
  assert.deepEqual(await within(waited.lookup.resolve(HERON)), { ok: false, reason: 'busy' });
  assert.deepEqual([waited.link.tabs, waited.tab.calls], [0, []]);
});

// "Add these five" in Claude Desktop asks for five lookups at once.
test('lookups run one at a time, in call order: three at once never have two tabs open', async () => {
  const venue = JSON.stringify(fixture('find-marrowbys.json').results.venues[0].venue);
  const { lookup, link, tab } = setup({ answer: () => ({ status: 200, text: venue, ms: 5 }) });
  const slugs = ['marrowbys', 'carbone', 'lilia'];
  const answers = await within(Promise.all(slugs.map(slug => lookup.resolve({ platform: 'resy', location: 'new-york-ny', slug }))));
  assert.deepEqual(answers.map(r => r.found?.name), ["Marrowby's", "Marrowby's", "Marrowby's"]);
  assert.deepEqual([link.tabs, link.most], [3, 1]);
  assert.deepEqual(tab.calls.map(c => c[0]), ['goto', 'fetch', 'close', 'goto', 'fetch', 'close', 'goto', 'fetch', 'close']);
  assert.deepEqual(tab.calls.filter(c => c[0] === 'fetch').map(c => new URL(c[1]).searchParams.get('url_slug')), slugs);
});

test('a lookup whose caller gives up while it waits for its turn answers cancelled at once and opens no tab', async () => {
  const venue = JSON.stringify(fixture('find-marrowbys.json').results.venues[0].venue);
  let closed;
  const { lookup, link, tab } = setup({ answer: () => ({ status: 200, text: venue, ms: 5 }), closing: new Promise(r => { closed = r; }) });
  const first = lookup.resolve(MARROWBYS);
  for (let i = 0; i < 20 && tab.calls.at(-1)?.[0] !== 'close'; i++) await settle();
  assert.deepEqual(tab.calls.at(-1), ['close']); // the first lookup is closing its tab
  const ac = new AbortController();
  const second = lookup.resolve({ ...MARROWBYS, slug: 'carbone' }, { signal: ac.signal });
  for (let i = 0; i < 5; i++) await settle();
  assert.equal(link.tabs, 1);
  ac.abort();
  assert.deepEqual(await within(second), { ok: false, reason: 'cancelled' }); // while the first still closes its tab
  closed();
  assert.ok((await within(first)).found);
  assert.ok((await within(lookup.resolve(MARROWBYS))).found); // the line moves on
  assert.deepEqual([link.tabs, link.most], [2, 1]);
  assert.equal(tab.calls.filter(c => c[0] === 'fetch').some(c => c[1].includes('carbone')), false);
});

// What a lookup checks first, it checks when its turn comes: a Resy lookup holds the line while its tab closes, a
// DoorDash lookup joins it, then something changes, then the first ends.
test('a lookup that waited for its turn is refused by a fast window, a quiet DoorDash window or a 429 that began meanwhile', async () => {
  const venue = JSON.stringify(fixture('find-marrowbys.json').results.venues[0].venue);
  const waitedInto = async change => {
    let closed;
    const s = setup({ answer: ({ url }) => ({ status: 200, text: url.startsWith('https://api.resy.com/') ? venue : HERON_DETAILS, ms: 5 }),
      closing: new Promise(r => { closed = r; }), busy: () => s.fast === true });
    const first = s.lookup.resolve(MARROWBYS);
    for (let i = 0; i < 20 && s.tab.calls.at(-1)?.[0] !== 'close'; i++) await settle();
    const second = s.lookup.resolve(HERON);
    for (let i = 0; i < 5; i++) await settle();
    change(s);
    closed();
    assert.equal((await within(first)).found?.name, "Marrowby's");
    const r = await within(second);
    return [r.found ? r.found.name : r, s.link.tabs, s.paced.length];
  };
  assert.deepEqual(await waitedInto(() => {}), ['The Glass Heron', 2, 2]);
  assert.deepEqual(await waitedInto(s => { s.fast = true; }), [{ ok: false, reason: 'busy' }, 1, 0]);
  assert.deepEqual(await waitedInto(s => { s.watch.windows.set('oresh', { fastUntil: 0, ownWindowAt: t + 10 * 60_000 }); }),
    [{ ok: false, reason: 'busy' }, 1, 0]);
  assert.deepEqual(await waitedInto(s => { s.cooldown.until = t + 30_000; }), [{ ok: false, reason: 'rate_limited', retryAfterSec: 30 }, 1, 0]);
});

test('a lookup that throws or fails does not hold up the ones after it', async () => {
  let checks = 0;
  let connects = 0;
  const { lookup, link } = setup({
    busy: () => { if (++checks === 1) throw new Error('the fleet could not be read'); return false; },
    browser: async () => { if (++connects === 1) throw new Error('browserType.connectOverCDP: connect ECONNREFUSED'); return {}; },
  });
  const answers = await within(Promise.all([lookup.resolve(HERON), lookup.resolve(HERON), lookup.resolve(HERON)]));
  assert.deepEqual(answers.map(r => r.found?.name ?? r.reason), ['error', 'no_chrome', 'The Glass Heron']);
  assert.equal(link.tabs, 1);
});

// The answer is decided once the tab is closed.
test('a caller who gives up while the tab closes gets nothing', async () => {
  const venue = fixture('find-marrowbys.json').results.venues[0].venue;
  let closed;
  const { lookup, tab } = setup({ answer: () => ({ status: 200, text: JSON.stringify(venue), ms: 5 }), closing: new Promise(r => { closed = r; }) });
  const ac = new AbortController();
  const pending = lookup.resolve(MARROWBYS, { signal: ac.signal });
  for (let i = 0; i < 20 && tab.calls.at(-1)?.[0] !== 'close'; i++) await settle();
  assert.deepEqual(tab.calls.at(-1), ['close']);
  ac.abort();
  closed();
  assert.deepEqual(await within(pending), { ok: false, reason: 'cancelled' });
});

test('no Chrome reads as no_chrome', async () => {
  const { lookup, link } = setup({ browser: async () => { throw new Error('browserType.connectOverCDP: connect ECONNREFUSED'); } });
  assert.deepEqual(await lookup.resolve(MARROWBYS), { ok: false, reason: 'no_chrome' });
  assert.equal(link.tabs, 0);
});

test("createLookup needs the bot's link", () => {
  const pace = async () => {};
  const cooldown = { until: 0 };
  const watch = createWatchSession();
  assert.throws(() => createLookup({ pace, cooldown, watch }), /link/);
});

// 2026-12-21, live: the restaurants' slow checks keep the shared pacer full, and a lookup queued behind them took
// about 90 s, past the 55 s Claude Desktop's add_restaurant waits (src/platforms/doordash.mjs createPacer).
test("a DoorDash lookup's two turns go ahead of the restaurants' slow checks", async () => {
  const s = setup();
  const r = await s.lookup.resolve({ platform: 'doordash', slug: 'theglassheron' });
  assert.equal(r.ok, true);
  assert.deepEqual(s.paced.map(o => o.first), [true, true]);
});

// The whole way for a restaurant neither the catalog nor the list knows: its link, the platform's answer read in the tab,
// and the restaurant as rules.json then has it.
const MARROWBYS_LINK = 'https://resy.com/cities/new-york-ny/venues/marrowbys';
const QUILLFISH_LINK = 'https://www.doordash.com/reservations/r/quillfishny';
const quillfishDetails = () => JSON.parse(fs.readFileSync(new URL('./fixtures/doordash/details-quillfishny.json', import.meta.url), 'utf8'));
async function added(link, json) {
  const store = createStore(seededDir('ts-lookup-'));
  const { lookup } = setup({ answer: () => ({ status: 200, text: JSON.stringify(json), ms: 5 }) });
  const r = await addFromLink({ store, link, lookup });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return store.readRules().restaurants.at(-1);
}

test("a restaurant added from a link brings the cuisine and neighborhood in its platform's answer", async () => {
  const marrowbys = await added(MARROWBYS_LINK, fixture('venue-marrowbys.json'));
  assert.deepEqual([marrowbys.id, marrowbys.about], ['marrowbys', 'Diner · HARBOR ROW']);
  const quillfish = await added(QUILLFISH_LINK, quillfishDetails());
  assert.deepEqual([quillfish.id, quillfish.about], ['quillfishnyc', 'Seafood · Harbor Row']);
});

test('an answer without a cuisine and a neighborhood, or with odd ones, still adds the restaurant', async () => {
  const venue = fixture('venue-marrowbys.json');
  const marrowbys = (type, neighborhood) => added(MARROWBYS_LINK, { ...venue, type, location: { ...venue.location, neighborhood } });
  const withRows = change => { const j = quillfishDetails(); j.merchant_details.mosaic.data.forEach(change); return j; };
  const without = {
    'Resy, none': await marrowbys(undefined, undefined),
    'Resy, odd': await marrowbys({ name: 'Diner' }, 12345),
    'Resy, too long': await marrowbys('Diner '.repeat(1000), 'x'.repeat(29)),
    'DoorDash, none': await added(QUILLFISH_LINK, withRows(p => { if (p.content.attributes) p.content.attributes = []; })),
    'DoorDash, a distance and a time': await added(QUILLFISH_LINK, withRows(p => p.content.attributes?.forEach(a => {
      if (a.distance) a.distance.text.value = '0.5 mi';
      if (a.eta) a.eta.text.value = '25 min';
    }))),
  };
  for (const [answer, restaurant] of Object.entries(without)) {
    assert.deepEqual([restaurant.id, 'about' in restaurant], [answer.startsWith('Resy') ? 'marrowbys' : 'quillfishnyc', false], answer);
  }
  // The rules refuse a control character, and a restaurant they refuse is not added.
  assert.equal((await marrowbys('Diner\u0000', 'HARBOR\u0007ROW')).about, 'Diner · HARBOR ROW');
});
