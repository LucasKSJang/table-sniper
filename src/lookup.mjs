import { bounded } from './bounded.mjs';
import { pageFetch, parseRetryAfter } from './platforms/pagefetch.mjs';
import { RESY_ORIGIN, RESY_HEADERS, classifyResy, parseResyVenue, venueLookupUrl } from './platforms/resy.mjs';
import { UG_HEADERS, classify, detailsPath, detectChallenge, readDoorDashStores, restaurantPage, watchQuiet } from './platforms/doordash.mjs';

// Looking up a restaurant from a link the user pastes (src/links.mjs) when neither the catalog nor the list knows it.
// The lookup runs in a tab of the bot's Chrome, like every other request: a background tab of its own in the anonymous
// watch window, which never carries the account's cookies. That tab is always closed again, and no other tab is touched.
// Lookups run one at a time, in the order they were asked for: links pasted together, or added by Claude at once, open
// one tab after another, never several at once in the window the watchers share. A lookup waits for the one before it to
// end, its tab closed, however it ended; a caller who gives up meanwhile leaves the line at once and opens nothing. What
// a lookup checks first, it checks when its turn comes: no lookup runs while the bot is busy (a restaurant watches fast
// or holds a table, or one on the lookup's platform backs off).
// A DoorDash lookup takes two turns of the pacer that the restaurants' checks go through (CLAUDE.md): one for the page,
// before its tab opens, so a lookup waiting for the pacer holds no tab open, and one for the details call. It calls
// nothing while the shared 429 cooldown lasts and starts it on a 429, waits out a new watch session under way and never
// starts one, and does not run within WATCH_QUIET_MS of a DoorDash fast window.
// A robot check, an Imperva page or a block ends a lookup with a plain reason: nothing solves it or tries around it.
// resolve(parsed, { storeId, signal }) answers { ok: true, found }, whose about is the restaurant's cuisine and
// neighborhood (src/about.mjs) or null; { ok: true, choices: [{ storeId, name }] } for a DoorDash page that shows several
// restaurants and none as its own; or { ok: false, reason, retryAfterSec? }; it never throws. A caller who gives up (its
// signal aborts) gets 'cancelled', and gives up its place in the line and in the pacer's queue.
// link: the bot's link to its Chrome (browser.mjs createChromeLink). pace, cooldown, watch: the ones every DoorDash
// restaurant of the bot shares (DOORDASH_PACE, DOORDASH_COOLDOWN, DOORDASH_WATCH). busy: whether the bot is busy for a
// lookup on that platform (main.mjs lookupBusy). limitMs: how long Chrome gets to connect, to show whether the DoorDash
// page holds a robot check, and to close the tab. paceWaitMs: how long a pacer turn is waited for.
export function createLookup({ link, pace, cooldown, watch, busy = () => false, now = Date.now, limitMs = 30_000, paceWaitMs = 90_000 } = {}) {
  if (!link) throw new Error("a lookup needs the bot's link to its Chrome (browser.mjs createChromeLink)");
  const fail = reason => ({ ok: false, reason });
  const coolingDown = () => ({ ok: false, reason: 'rate_limited', retryAfterSec: Math.ceil((cooldown.until - now()) / 1000) });
  // A 429 from DoorDash, as the adapter meets one: every DoorDash restaurant of the bot waits it out without calling.
  const startCooldown = retryAfter => {
    cooldown.until = Math.max(cooldown.until, now() + (parseRetryAfter(retryAfter, now()) ?? 60) * 1000);
    return coolingDown();
  };
  const readJson = text => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };

  // Right before a DoorDash call: a new watch session under way is waited out, and a 429 another restaurant met
  // meanwhile stops the lookup. null: the call may go out.
  async function clear(signal) {
    while (watch.renewing) await watch.renewing;
    if (signal?.aborted) return fail('cancelled');
    return now() < cooldown.until ? coolingDown() : null;
  }

  // A turn of the shared pacer, given up after paceWaitMs ('busy') or with the caller ('cancelled'); either way the call
  // leaves the pacer's queue. Then clear(). null: the call may go out. The turn goes before the restaurants' slow
  // checks (first): a person is waiting on it, and those checks keep the pacer full.
  async function turn(signal) {
    if (signal?.aborted) return fail('cancelled');
    const wait = new AbortController();
    const timer = setTimeout(() => wait.abort(), paceWaitMs);
    const giveUp = () => wait.abort(signal.reason);
    signal?.addEventListener('abort', giveUp, { once: true });
    try {
      await pace({ signal: wait.signal, first: true });
    } catch (err) {
      if (signal?.aborted) return fail('cancelled');
      if (wait.signal.aborted) return fail('busy');
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', giveUp);
    }
    return clear(signal);
  }

  async function lookUpResy(tab, parsed, signal) {
    await tab.goto(`${RESY_ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    if (signal?.aborted) return fail('cancelled');
    const r = await pageFetch(tab, venueLookupUrl(parsed), { headers: RESY_HEADERS, credentials: 'omit' });
    // classifyResy reads a 404 as an error; here it is Resy saying it has no such venue.
    if (r.status === 404) return fail('not_found');
    const status = classifyResy(r.status, r.text);
    if (status === 'rate_limited') {
      const retryAfterSec = parseRetryAfter(r.retryAfter, now());
      return retryAfterSec === null ? fail('rate_limited') : { ...fail('rate_limited'), retryAfterSec };
    }
    if (status === 'challenge') return fail('challenge');
    if (status === 'blocked') return fail('refused');
    if (status !== 'ok') return fail('error');
    const venue = parseResyVenue(readJson(r.text));
    if (!venue) return fail('unreadable');
    const { venueId, name, slug, location, robotCheck, about } = venue;
    return { ok: true, found: { platform: 'resy', name, resy: { venueId, slug: slug ?? parsed.slug, location: location ?? parsed.location },
      robotCheck, about } };
  }

  // The store a DoorDash answer is about: the one asked for; else the page's own, or its only one. Several and none of
  // its own come back as choices. A store the answer gives no name goes by its slug (a choice with no slug either, by
  // its id), and a found store with no slug of its own has the pasted one.
  function pickStore(stores, parsed, storeId) {
    const store = storeId ? stores.find(s => s.storeId === storeId) : (stores.find(s => s.own) ?? (stores.length === 1 ? stores[0] : null));
    if (store) {
      const slug = store.slug ?? parsed.slug;
      return { ok: true, found: { platform: 'doordash', name: store.name ?? slug, doordash: { slug, storeId: store.storeId },
        robotCheck: false, about: store.about } };
    }
    if (storeId) return fail('not_found');
    if (stores.length > 1) return { ok: true, choices: stores.map(s => ({ storeId: s.storeId, name: s.name ?? s.slug ?? s.storeId })) };
    return fail('unreadable');
  }

  // The page's turn was taken before the tab opened (lookUp); what began while it opened is seen here.
  async function lookUpDoorDash(tab, parsed, storeId, signal) {
    let stop = await clear(signal);
    if (stop) return stop;
    // Playwright's response to the page load, or null; a 429 there counts like any other.
    const loaded = await tab.goto(restaurantPage(parsed), { waitUntil: 'domcontentloaded' });
    if (loaded?.status() === 429) return startCooldown(loaded.headers()['retry-after']);
    // title() and the frame reads have no time limit of their own in playwright-core (src/bounded.mjs).
    if (await bounded(detectChallenge(tab), limitMs, 'reading the lookup tab')) return fail('challenge');
    stop = await turn(signal);
    if (stop) return stop;
    const date = new Date(now()).toISOString().slice(0, 10); // today in UTC
    const r = await pageFetch(tab, detailsPath({ slug: parsed.slug, date, partySize: 2 }), { headers: UG_HEADERS });
    if (r.status === 404) return fail('not_found');
    const status = classify(r.status, r.text);
    if (status === 'rate_limited') return startCooldown(r.retryAfter);
    // A 401 means that the watch window's session is over; only the restaurants' own searches start a new one.
    if (status === 'logged_out' || status === 'blocked') return fail('refused');
    if (status === 'challenge') return fail('challenge');
    if (status !== 'ok') return fail('error');
    return pickStore(readDoorDashStores(readJson(r.text)), parsed, storeId);
  }

  // One lookup, once its turn in the line has come: the checks first, so a lookup that waited into a fast window is
  // refused all the same.
  async function lookUp(parsed, { storeId, signal }) {
    const doordash = parsed.platform === 'doordash';
    if (signal?.aborted) return fail('cancelled');
    if (busy(parsed.platform) || (doordash && watchQuiet(watch, now()))) return fail('busy');
    if (doordash && now() < cooldown.until) return coolingDown();
    let browser;
    try {
      browser = await bounded(link.browser(), limitMs, "connecting to the bot's Chrome");
    } catch {
      return fail(signal?.aborted ? 'cancelled' : 'no_chrome');
    }
    if (signal?.aborted) return fail('cancelled');
    if (doordash) {
      const stop = await turn(signal);
      if (stop) return stop;
    }
    let tab;
    try {
      tab = await link.watchTab(browser);
    } catch {
      return fail(signal?.aborted ? 'cancelled' : 'no_chrome'); // Chrome opened no tab
    }
    let result = fail('cancelled');
    try {
      if (!signal?.aborted) result = doordash ? await lookUpDoorDash(tab, parsed, storeId, signal) : await lookUpResy(tab, parsed, signal);
    } catch {
      result = fail('error'); // a page that did not load or answer, or a tab that went away
    } finally {
      await bounded(tab.close(), limitMs, 'closing the lookup tab').catch(() => {});
    }
    // Decided once the tab is closed, so a caller who gave up meanwhile gets nothing either.
    return signal?.aborted ? fail('cancelled') : result;
  }

  // The line: running while a lookup runs; waiting, the calls after it, in call order. A call that leaves the line
  // (its caller gave up) is taken out of it, so it holds up nobody.
  let running = false;
  const waiting = [];
  const myTurn = signal => new Promise(resolve => {
    if (!running) {
      running = true;
      resolve(true);
      return;
    }
    const leave = () => {
      const i = waiting.indexOf(go);
      if (i >= 0) waiting.splice(i, 1);
      resolve(false);
    };
    const go = () => {
      signal?.removeEventListener('abort', leave);
      resolve(true);
    };
    signal?.addEventListener('abort', leave, { once: true });
    waiting.push(go);
  });
  // The turn passes to the next call in the line, or the line is empty.
  const nextTurn = () => {
    const next = waiting.shift();
    if (next) next();
    else running = false;
  };

  return {
    async resolve(parsed, options = {}) {
      const { signal } = options;
      if (signal?.aborted || !(await myTurn(signal))) return fail('cancelled');
      try {
        return await lookUp(parsed, options);
      } catch {
        return fail(signal?.aborted ? 'cancelled' : 'error'); // a check or a pacer that failed: the line moves on all the same
      } finally {
        nextTurn();
      }
    },
  };
}
