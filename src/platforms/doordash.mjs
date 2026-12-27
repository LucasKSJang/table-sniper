import { bounded } from '../bounded.mjs';
import { eveningOf, isDate, isTime } from '../time.mjs';
import { aboutText } from '../about.mjs';
import { pageFetch, parseRetryAfter } from './pagefetch.mjs';

export { parseRetryAfter };

export const ORIGIN = 'https://www.doordash.com';
// The consumer API gateway; '/unified-gateway-dash' answers 404 for these endpoints.
export const UG = '/unified-gateway';
// Enough for the availability call; the page adds its own headers when it holds.
export const UG_HEADERS = { baggage: 'ptid=dashprod,brand=doordash,platform=web', accept: 'application/json' };

// The restaurant's own page: the booking tab shows it while it waits (2026-10-18).
export const restaurantPage = target => `${ORIGIN}/reservations/r/${target.slug}`;

export function detailsPath({ slug, date, partySize }) {
  const q = new URLSearchParams({ store_slug: slug, 'reservation.date': date, 'reservation.party_size': String(partySize) });
  return `${UG}/dine_out/v1/merchant/details?${q}`;
}

// The first store an object names, however deep inside it, or null.
const storeIn = o => {
  if (!o || typeof o !== 'object') return null;
  if (o.key === 'reservation_store_id' && typeof o.value === 'string' && o.value) return o.value;
  for (const c of Object.values(o)) { const id = storeIn(c); if (id) return id; }
  return null;
};

// The cuisine and neighborhood (src/about.mjs) of each store on a page, by store id. parts: what the page is made of, a
// flat list in which a part holds others by their lego_id.
// Right after a store's name the page shows a row of attributes, with the cuisine in the slot DoorDash made for a
// distance and the neighborhood in the one for a delivery time. The row names no store; the nearest part that holds it
// and names one says whose it is. The list's order would not: a part that two cards hold is in the list once.
function aboutsIn(parts) {
  const abouts = new Map();
  // Who holds each id, gathered once: a page may have thousands of parts, and nothing else in the bot runs while it is read.
  const holders = new Map();
  for (const part of parts) {
    for (const id of Object.values(part.content ?? {}).flat()) {
      if (!holders.has(id)) holders.set(id, []);
      holders.get(id).push(part);
    }
  }
  const climbed = new Set();
  for (const row of parts) {
    const attributes = row.content?.attributes;
    if (!Array.isArray(attributes)) continue;
    const slot = name => attributes.find(a => a?.[name])?.[name].text?.value;
    const about = aboutText(slot('distance'), slot('eta'));
    if (!about) continue;
    const upward = [row];
    for (const part of upward) { // the holders added on the way get their turn too
      if (climbed.has(part)) continue; // the stores above it have a text, or get this one
      climbed.add(part);
      const id = storeIn(part);
      if (!id) holders.get(part.lego_id)?.forEach(p => upward.push(p));
      else if (!abouts.has(id)) abouts.set(id, about);
    }
  }
  return abouts;
}

// The stores a merchant-details answer shows: the page's own, then the sister venues, each with the
// slug of its deep link, the name of its attribute pair and its cuisine and neighborhood (about, in the
// form of src/about.mjs), where the answer gives them.
export function readDoorDashStores(json) {
  const ownId = json?.merchant_details?.page_header?.store_id;
  const ownName = json?.merchant_details?.store_name;
  const ownSlug = json?.merchant_details?.store_slug;
  const order = [];
  const names = new Map();
  const slugs = new Map();
  const parts = []; // what the page is made of (aboutsIn)
  // A list of { key, value } attributes or { id, string_value } metadata names a store and may name it.
  const PAIRS = [['key', 'value', 'reservation_store_id', 'store_name'], ['id', 'string_value', 'notify_me_store_id', 'notify_me_store_name']];
  const readPairs = list => {
    for (const [k, v, idName, nameName] of PAIRS) {
      const get = name => list.find(e => e?.[k] === name && typeof e[v] === 'string' && e[v])?.[v];
      const id = get(idName);
      if (!id) continue;
      if (!order.includes(id)) order.push(id);
      const name = get(nameName);
      if (name && !names.has(id)) names.set(id, name);
    }
  };
  const walk = o => {
    if (!o || typeof o !== 'object') return;
    if (typeof o.lego_id === 'string' && o.lego_id) parts.push(o); // true, 1 or '' would equal other values in a part
    if (Array.isArray(o)) readPairs(o);
    else if (Array.isArray(o.actions)) {
      const path = o.actions.find(a => a?.action_type === 'common.deep_link_navigate')?.content?.path;
      const slug = typeof path === 'string' ? /\/reservations\/r\/([a-z0-9-]+)(?:[/?#]|$)/i.exec(path)?.[1] : null;
      const id = slug ? storeIn(o.actions) : null;
      if (id && !slugs.has(id)) slugs.set(id, slug.toLowerCase());
    }
    for (const c of Object.values(o)) walk(c);
  };
  walk(json);
  const abouts = aboutsIn(parts);
  const hasOwn = typeof ownId === 'string' && ownId !== '';
  if (hasOwn && typeof ownName === 'string' && ownName) names.set(ownId, ownName);
  if (hasOwn && typeof ownSlug === 'string' && ownSlug) slugs.set(ownId, ownSlug.toLowerCase());
  const ids = hasOwn ? [ownId, ...order.filter(id => id !== ownId)] : order;
  return ids.map(storeId => ({ storeId, name: names.get(storeId) ?? null, slug: slugs.get(storeId) ?? null, about: abouts.get(storeId) ?? null,
    own: hasOwn && storeId === ownId }));
}

// Timeslot buttons are deep links; they appear as plain JSON, HTML entities or escaped flight text, and
// JSON may escape their slashes.
export function normalize(text) {
  return text.replace(/\\+u0026/g, '&').replace(/&amp;/g, '&').replace(/\\+\//g, '/');
}

const LINK_RE = /\/dineout\/reservation\/checkout\?[A-Za-z0-9_%=&.\-]+/g;

// The button of a bar seat carries no link (seen on 2026-12-22): it opens a window with the seat's details. It names all that the
// links of other tables name, so the bot makes the same link for it. Whether DoorDash opens that one is not known.
const BUTTON_RE = /show\.reservation_booking_details\W{1,20}content\W{1,20}([^{}]{0,1000})/g;
function buttonLink(fields) {
  const read = name => new RegExp(`(?<![a-z_])${name}[^\\w.-]{1,20}(?!null\\b)([\\w.-][\\w.:-]*)`).exec(fields)?.[1] ?? '';
  return `/dineout/reservation/checkout?${new URLSearchParams({ reservation_store_id: read('reservation_store_id'), date: read('date'), time: read('time'),
    party_size: Number(read('party_size')), seating_id: read('seating_id'), source: 'merchant_details' })}`;
}

// date: the one that was asked for. Known: in every answer seen so far, several hundred tables with the latest at 22:15, each table
// had the date that was asked for. Not known: what DoorDash does after midnight. A late table may stand under the evening before with
// the next day's date, so it is taken as well (eveningOf), and no other date is.
export function extractSlots(text, { storeId, partySize, date }) {
  const found = new Map();
  const page = normalize(text);
  const links = Array.from(page.matchAll(LINK_RE), ([url]) => ({ url }));
  const buttons = Array.from(page.matchAll(BUTTON_RE), ([, fields]) => ({ url: buttonLink(fields), viaButton: true }));
  for (const { url, ...made } of [...links, ...buttons]) {
    const q = new URLSearchParams(url.slice(url.indexOf('?') + 1));
    const slot = {
      storeId: q.get('reservation_store_id'), date: q.get('date'), time: q.get('time'),
      partySize: Number(q.get('party_size')), seatingId: q.get('seating_id') ?? '', url, ...made,
    };
    // One that makes no sense, beside good ones.
    if (!isDate(slot.date) || !isTime(slot.time) || (slot.viaButton && !slot.seatingId)) continue;
    if (slot.storeId !== storeId || slot.partySize !== partySize) continue; // sister venues share the page
    if (slot.date !== date && eveningOf(slot) !== date) continue;
    const key = `${slot.date} ${slot.time} ${slot.seatingId}`;
    if (!found.has(key)) found.set(key, slot); // DoorDash's own link goes before the bot's
  }
  return [...found.values()];
}

// DoorDash's own analytics for one store's time slots on the asked date and party size, from the block that
// starts with its reservation_store_id: the count, the DashPass-only part and the times; null when the answer
// carries none. The count matched what the parser read on a whole page, and sister stores have one of their
// own (2026-11-10). DashPass-only slots are counted but carry no checkout link in the anonymous window
// (2026-12-02).
export function slotInfo(text, storeId) {
  const block = new RegExp(`reservation_store_id\\W{1,12}value\\W{1,12}${storeId}((?:(?!reservation_store_id)[\\s\\S]){0,900})`, 'g');
  let best = null;
  for (const [, body] of text.matchAll(block)) {
    const count = body.match(/time_slot_count\W{1,12}value\W{1,12}(\d+)/);
    if (!count) continue;
    const dashpass = body.match(/dp_exclusive_slot_count\W{1,12}value\W{1,12}(\d+)/);
    const times = body.match(/times\W{1,12}value\W{1,12}\[([^\]]*)\]/);
    const info = { count: Number(count[1]), dashpass: dashpass ? Number(dashpass[1]) : 0,
      times: times ? times[1].split(',').map(s => s.trim()).filter(isTime) : [] };
    if (!best || info.count > best.count) best = info;
  }
  return best;
}

export const slotCount = (text, storeId) => slotInfo(text, storeId)?.count ?? null;

export function classify(httpStatus, text = '') {
  if (httpStatus === 200) return 'ok';
  if (httpStatus === 401) return 'logged_out';
  if (httpStatus === 429) return 'rate_limited';
  if (/cf-chl|challenge-platform|just a moment|arkoselabs|funcaptcha/i.test(text)) return 'challenge';
  if (httpStatus === 403) return 'blocked';
  return 'error';
}

export function parseHold(json) {
  if (!json?.reservation_hold_id) throw new Error('hold response has no reservation_hold_id');
  return {
    id: json.reservation_hold_id,
    expiresAt: json.expires_at ? new Date(json.expires_at) : null,
    shiftPersistentId: json.shift_persistent_id ?? null,
  };
}

// Why a hold POST failed. 403 RESERVATION_HOLD_FAILED (seen 2026-10-12) is DoorDash refusing the
// hold, not a lost race, so the bot tries no other table then. Only a slot that is really gone
// (404/409/410) is a lost race worth trying the next slot for. 'forbidden' is any other 403; the
// adapter decides whether it is a robot check or a refusal.
export function holdFailureReason(httpStatus, json) {
  if (httpStatus === 401) return 'logged_out';
  if (httpStatus === 403) return json?.code === 'RESERVATION_HOLD_FAILED' ? 'refused' : 'forbidden';
  if (httpStatus === 429) return 'rate_limited';
  if ([404, 409, 410].includes(httpStatus)) return 'gone';
  return 'error';
}

// The checkout's final button. The checkout data says 'By tapping "Reserve"'; the i18n strings
// also carry "Complete reservation". "Reservations" (site navigation) must not match.
const CONFIRM_NAME = /complete reservation|^reserve\b/i;

export function money(m) {
  if (m == null) return 0;
  if (typeof m === 'number') return m;
  if (typeof m === 'string') return Number(m.replace(/[^0-9.]/g, '')) || 0;
  if (typeof m.unit_amount === 'number') return m.unit_amount / 10 ** (m.decimal_places ?? 2);
  if (typeof m.display_string === 'string') return money(m.display_string);
  return 0;
}

const asText = x => (typeof x === 'string' ? x : x?.markdown ?? x?.text ?? x?.description ?? x?.title ?? '');

// Conservative on purpose: any total on the checkout counts as charged now,
// so a per-rule cap can only make the bot ask more often, never less.
export function parseCheckout(json) {
  const d = json?.reservation_details ?? {};
  const pay = json?.reservation_payment_details ?? {};
  const policy = [asText(d.cancellation_policy), asText(d.booking_policy),
    ...(json?.store_policy?.items ?? []).map(i => `${i.title}: ${i.description}`)].filter(Boolean).join(' / ');
  return {
    chargeNowUsd: money(pay.total),
    requireCard: Boolean(pay.require_credit_card),
    seating: d.seating_display_string ?? '',
    policyText: policy,
    dashpassExclusive: Boolean(d.is_dashpass_exclusive),
  };
}

// Every DoorDash availability call of every restaurant shares one pacer: up to 4 at once, then 5 a minute for all of them
// together, a pace well inside what the site answers (2026-10-22).
// A call from a fast window names the window's end (fastUntil): it goes before waiting slow calls, and slow calls wait until
// that end, at most maxHoldMs. With first come, first served, the release checks of one restaurant got half the pace next to
// the slow sweep of another (2026-10-30). While no fast call waits, calls go in the order they came.
// A slow call that names ownWindowAt, when its own restaurant's next window begins, leaves the queue then if it still waits, and
// rejects, so that the restaurant goes on to the window's fast checks. While it stayed, and the rest of its check came first as
// well, the first fast check began about a minute into the window, and at worst three, which is after the release itself
// (December 2026). opened says the same of a window that is entered while the call waits, so it is asked again at each turn,
// and every holdStepMs while the call is held. It reads the rules, and the calls of one check share it, so it is asked once
// for all of them.
// A call with a signal that aborts, before its turn or while it waits for it, rejects with the signal's reason and leaves the
// queue without taking a turn, so the calls behind it keep theirs: a restaurant lookup whose caller gave up (src/lookup.mjs),
// or the other party sizes of a check that was refused (src/machine.mjs).
// A call that names first (a restaurant lookup, src/lookup.mjs) goes before waiting slow calls but after fast ones, and waits
// out a fast window's hold like a slow call. The slow checks ask every party size for every date and keep the pacer full, so a
// lookup queued behind them took about 90 s (2026-12-21), past the 55 s Claude Desktop's add_restaurant waits. The pace stays
// the same.
const OWN_WINDOW = "the restaurant's own release window has begun";
export function createPacer({ perMin = 5, burst = 4, now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)),
  maxHoldMs = 15 * 60_000, holdStepMs = 1_000 } = {}) {
  const gapMs = 60_000 / perMin;
  let tokens = burst;
  let last = now();
  let holdUntil = 0;
  let pumping = false;
  const waiting = [];
  let wake = () => {};
  // A call that comes meanwhile ends the nap: its own window may begin before the next turn.
  const nap = ms => Promise.race([sleep(ms), new Promise(r => { wake = r; })]);
  async function pump() {
    pumping = true;
    try {
      while (waiting.length) {
        const t = now();
        // A clock that was set back takes no turns away, and no hold lasts longer for it.
        tokens = Math.min(burst, tokens + Math.max(0, t - last) / gapMs);
        last = t;
        holdUntil = Math.min(holdUntil, t + maxHoldMs);
        const entered = new Set([...new Set(waiting.map(w => w.opened))].filter(opened => opened()));
        for (const w of waiting.filter(w => t >= w.ownWindowAt || entered.has(w.opened))) w.leave(new Error(OWN_WINDOW));
        if (!waiting.length) break;
        const untilOwnWindow = Math.min(...waiting.map(w => w.ownWindowAt)) - t;
        let next = waiting.findIndex(w => w.fast);
        if (next < 0 && t >= holdUntil) next = Math.max(0, waiting.findIndex(w => w.first));
        if (next < 0) {
          await nap(Math.min(holdStepMs, holdUntil - t, untilOwnWindow));
          continue;
        }
        if (tokens < 1) {
          await nap(Math.min(Math.ceil((1 - tokens) * gapMs), untilOwnWindow));
          continue;
        }
        tokens -= 1;
        waiting[next].go();
      }
    } finally {
      pumping = false;
    }
  }
  return function pace({ fastUntil = 0, ownWindowAt = Infinity, opened = () => false, first = false, signal } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      if (fastUntil) holdUntil = Math.max(holdUntil, Math.min(fastUntil, now() + maxHoldMs));
      const waiter = { fast: Boolean(fastUntil), first: Boolean(first), ownWindowAt, opened };
      const out = settle => {
        signal?.removeEventListener('abort', aborted);
        waiting.splice(waiting.indexOf(waiter), 1);
        settle();
      };
      const aborted = () => waiter.leave(signal.reason);
      waiter.go = () => out(resolve);
      waiter.leave = why => out(() => reject(why));
      signal?.addEventListener('abort', aborted, { once: true });
      waiting.push(waiter);
      if (pumping) wake();
      else pump();
    });
  };
}

// The bot wires every DoorDash restaurant to these two (src/main.mjs): one pace, and one rest after a 429.
export const DOORDASH_PACE = createPacer();

export const DOORDASH_COOLDOWN = { until: 0 };

// The watch window's anonymous session (its cookie, ddweb_session_id) runs out after about a day, and a search without
// one gets 401. The restaurant page is then loaded again for a new session, as in any browser. A page load keeps a
// session that is still running, so the old cookie is cleared first (2026-12-18). The pace and the rest after a 429
// stay the same with a new session. Before, the bot loaded each restaurant page once per run, and a run longer than a
// day saw no tables any more (2026-12-15).
// WATCH_RENEW_LEFT_MS: a slow search starts a new one once the cookie has this little left, WATCH_AGE_GAP_MS at least
// after the last, and never while a restaurant sharing the window is in its fast window or within WATCH_QUIET_MS of
// one's start. WATCH_RETRY_GAP_MS: after a 401, new sessions come this far apart at least, twice as far after each one
// that loaded and got a 401 too, up to WATCH_RETRY_MAX_MS. WATCH_LOAD_RETRY_MS: after one whose page did not load,
// there is no session and nothing is watched, so the next comes this soon, twice as late after each page that fails
// again, up to WATCH_RETRY_MAX_MS. WATCH_CALL_LIMIT_MS: playwright-core 1.64 sends the cookie calls with no timeout, so
// a new session or a cookie read Chrome does not answer is given up after this; its page load gets what is left of it,
// and never more than Playwright's own PAGE_LOAD_MS.
export const WATCH_SESSION_COOKIE = 'ddweb_session_id';
export const WATCH_RENEW_LEFT_MS = 11 * 3_600_000;
export const WATCH_AGE_GAP_MS = 6 * 3_600_000;
export const WATCH_QUIET_MS = 15 * 60_000;
export const WATCH_RETRY_GAP_MS = 10 * 60_000;
export const WATCH_RETRY_MAX_MS = 2 * 3_600_000;
export const WATCH_LOAD_RETRY_MS = 2 * 60_000;
export const WATCH_CALL_LIMIT_MS = 45_000;
const PAGE_LOAD_MS = 30_000;
// The cookie is the whole window's, so its session state is too: every DoorDash restaurant in the bot shares
// DOORDASH_WATCH (src/main.mjs), as it shares the pacer and the cooldown. generation counts new sessions, so a search
// can tell one began while it was out; renewing is the one under way; windows holds each restaurant's fast window and
// next one, for the quiet rule; loaded is false while the last new session's page did not load, and loadGap is the wait
// before the next try then.
export const createWatchSession = () => ({ generation: 0, renewedAt: -Infinity, gap: WATCH_RETRY_GAP_MS, renewing: null, loaded: true,
  loadGap: WATCH_LOAD_RETRY_MS, windows: new Map() });
export const DOORDASH_WATCH = createWatchSession();
const DOORDASH_DOMAIN = /(^|\.)doordash\.com$/;

// Whether a restaurant sharing the window is in its fast window at t, or within WATCH_QUIET_MS of one's start, before
// its first fast search or after it. No new session starts then, and no restaurant lookup runs.
export const watchQuiet = (watch, t) =>
  [...watch.windows.values()].some(w => w.fastUntil > t || Math.abs(w.ownWindowAt - t) <= WATCH_QUIET_MS);

export async function detectChallenge(page) {
  const title = await page.title().catch(() => '');
  if (/just a moment|attention required/i.test(title)) return true;
  for (const f of page.frames()) {
    // A puzzle is told by its size: the small reCAPTCHA badge (256x60) that a DoorDash page always has is none.
    if (!/arkoselabs|funcaptcha|challenges\.cloudflare\.com|7kx9f\.doordash\.com|recaptcha/.test(f.url())) continue;
    const el = await f.frameElement().catch(() => null);
    const box = el ? await el.boundingBox().catch(() => null) : null;
    if (box && box.width >= 200 && box.height >= 200) return true; // a puzzle, at which the bot stops
  }
  return false;
}

// page: the logged-in tab (hold, confirm, release, session check).
// watchPage: a tab in an anonymous context for watching, which needs no account and never uses its
// cookies. Defaults to page.
// pace / cooldown / watch: shared by every DoorDash restaurant in the bot (DOORDASH_PACE, DOORDASH_COOLDOWN,
// DOORDASH_WATCH); the defaults keep a lone adapter (tests, scripts) unpaced and on its own.
// newTab: opens the session check's tab; the bot opens it in the background (browser.mjs).
export function createDoorDashAdapter({ page, watchPage = page, getTarget, log = () => {}, pace = async () => {}, cooldown = { until: 0 },
  watch = createWatchSession(), sessionLimitMs = WATCH_CALL_LIMIT_MS, now = () => Date.now(), newTab = () => page.context().newPage() }) {
  const home = () => restaurantPage(getTarget());
  // Only a watch tab of its own, the bot's in the anonymous window, has a session to start over: with the logged-in tab
  // as its watch tab (tests, scripts) a 401 may be the account's login, and the cookies are the account's.
  const ownWatch = watchPage !== page;
  const mayRenew = gap => ownWatch && !watch.renewing && now() - watch.renewedAt >= gap && now() >= cooldown.until;
  const quiet = () => watchQuiet(watch, now());
  // How long the watch window's session has left, read from its cookie, so restaurants watching from one window agree;
  // null when there is none to read.
  const sessionLeft = async () => {
    try {
      const c = (await bounded(watchPage.context().cookies(ORIGIN), sessionLimitMs, 'reading the watch session'))
        .find(x => x.name === WATCH_SESSION_COOKIE);
      return c && c.expires > 0 ? c.expires * 1000 - now() : null;
    } catch {
      return null;
    }
  };
  // Starts the window's session over; callers check mayRenew() first, with no wait in between, so no two run at once.
  // Stamped before the page loads, so a load that fails waits too; it is logged, and the search goes on. Given up
  // after sessionLimitMs, and then the page is not loaded later. Resolves true once the page has loaded.
  const renew = reason => {
    watch.generation += 1;
    watch.renewedAt = now();
    let gaveUp = false;
    const started = Date.now();
    const startOver = (async () => {
      await watchPage.context().clearCookies({ name: WATCH_SESSION_COOKIE, domain: DOORDASH_DOMAIN });
      // A clear that lands after the bot gave up took the cookie all the same, so the next try comes soon.
      if (gaveUp) {
        watch.loaded = false;
        return;
      }
      const left = sessionLimitMs - (Date.now() - started);
      await watchPage.goto(home(), { waitUntil: 'domcontentloaded', timeout: Math.max(1, Math.min(PAGE_LOAD_MS, left)) });
    })();
    watch.renewing = bounded(startOver, sessionLimitMs, 'starting the watch session over')
      .then(() => {
        watch.loaded = true;
        log({ kind: 'watch_session_renewed', reason });
        return true;
      }, e => {
        gaveUp = true;
        watch.loadGap = watch.loaded ? WATCH_LOAD_RETRY_MS : Math.min(watch.loadGap * 2, WATCH_RETRY_MAX_MS);
        watch.loaded = false;
        log({ kind: 'watch_session_failed', reason, error: String(e?.message ?? e).split('\n')[0].slice(0, 200) });
        return false;
      })
      .finally(() => { watch.renewing = null; });
    return watch.renewing;
  };
  // The tab's first page. The searches for the party sizes of one check come at the same time, and they share one load.
  let loading = null;
  const load = () => {
    loading ??= watchPage.goto(home(), { waitUntil: 'domcontentloaded' })
      .then(() => { watch.loaded = true; })
      .finally(() => { loading = null; });
    return loading;
  };

  return {
    targetUrl: home,
    // A day without a known slot (DoorDash counted tables the parser could not read) opens on that date.
    slotLink: slot => (slot.url ? ORIGIN + slot.url : `${home()}?party-size=${slot.partySize}&date=${slot.date}`),

    // fastUntil: when this check's fast window ends (0 in slow watching); ownWindowAt: when a slow
    // check's own next window opens; opened: whether one is open that was entered since; signal: aborts when nobody needs the dates
    // that still wait. All for the shared pacer (2026-10-30), which such a window or signal takes a waiting call out of: the dates left
    // come back as unasked. onAnswer({ date, slots, unread }): what one date's answer brought, as soon as it is there.
    async listSlots({ dates, partySize, fastUntil = 0, ownWindowAt = Infinity, opened, signal, onAnswer = () => {} }) {
      const { slug, storeId } = getTarget();
      watch.windows.set(`${slug} ${storeId}`, { fastUntil, ownWindowAt });
      // DoorDash has just answered another restaurant with a 429: wait it out without calling.
      if (now() < cooldown.until) {
        return { status: 'rate_limited', httpStatus: 429, slots: [], ms: 0, retryAfterSec: Math.ceil((cooldown.until - now()) / 1000) };
      }
      if (loading || !watchPage.url().startsWith(ORIGIN)) {
        await load();
      } else if (!quiet() && mayRenew(WATCH_AGE_GAP_MS)) {
        const left = await sessionLeft();
        // Asked again after the wait: another restaurant may have started one meanwhile.
        if (left !== null && left <= WATCH_RENEW_LEFT_MS && !quiet() && mayRenew(WATCH_AGE_GAP_MS)) await renew('age');
      }
      const slots = [];
      const unread = []; // dates where DoorDash counts slots that the parser could not read
      const unasked = [];
      let counted = null; // DoorDash's own slot count over the answers that carried one
      let status = 'ok';
      let httpStatus = 200;
      let ms = 0;
      let retryAfterSec = null;
      // Waits for the pacer and for a new session under way, then asks for one date. r is null while another
      // restaurant's 429 is waited out; generation is the window's session the ask went out on. left: it left the queue.
      const ask = async date => {
        try {
          await pace({ fastUntil, ownWindowAt, opened, signal });
        } catch {
          return { left: true };
        }
        while (watch.renewing) await watch.renewing;
        // The wait can take minutes. When DoorDash answered another restaurant with a 429 meanwhile,
        // nothing is asked until that is over.
        if (now() < cooldown.until) return { r: null };
        const generation = watch.generation;
        let r;
        try {
          r = await pageFetch(watchPage, detailsPath({ slug, date, partySize }), { headers: UG_HEADERS });
        } catch (err) {
          // A new session loads the page again, and that ends the searches that are still out in this tab, those for the other party
          // sizes. They went out on the old session, so each counts as refused by it, and its date is asked for again.
          if (watch.generation === generation) throw err;
          r = { status: 401, text: '', ms: 0 };
        }
        ms += r.ms;
        return { r, generation };
      };
      for (const [i, date] of dates.entries()) {
        let { r, generation, left } = await ask(date);
        let st = r && classify(r.status, r.text);
        // In the bot a 401 here means that the watch window's anonymous session is over, not the account's login:
        // watching never carries the account's cookies. The page is then loaded again for a new one (2026-12-15).
        // When another restaurant began one while this ask was out, the date is only asked again.
        if (st === 'logged_out' && ownWatch && watch.generation !== generation) {
          ({ r, generation, left } = await ask(date));
          st = r && classify(r.status, r.text);
        } else if (st === 'logged_out' && mayRenew(watch.loaded ? watch.gap : watch.loadGap)) {
          if (await renew('refused')) {
            ({ r, generation, left } = await ask(date));
            st = r && classify(r.status, r.text);
            if (st === 'logged_out') watch.gap = Math.min(watch.gap * 2, WATCH_RETRY_MAX_MS);
          }
        }
        // A search that answers on the window's current session shows that it works, whatever the last new session did;
        // an answer to a search sent before a new session says nothing about it.
        if (st === 'ok' && generation === watch.generation) {
          watch.gap = WATCH_RETRY_GAP_MS;
          watch.loaded = true;
        }
        if (left) {
          unasked.push(...dates.slice(i));
          break;
        }
        if (!r) {
          status = 'rate_limited';
          httpStatus = 429;
          retryAfterSec = Math.ceil((cooldown.until - now()) / 1000);
          break;
        }
        if (st !== 'ok') {
          status = st;
          httpStatus = r.status;
          retryAfterSec = parseRetryAfter(r.retryAfter);
          if (st === 'rate_limited') cooldown.until = Math.max(cooldown.until, now() + (retryAfterSec ?? 60) * 1000);
          if (st !== 'error') break;
          continue;
        }
        const info = slotInfo(r.text, storeId);
        // Tables that only DashPass members can book have had no button so far, and are told as such (slotInfo) if they get one.
        const dashpassOnly = info?.count > 0 && info.dashpass >= info.count;
        const read = extractSlots(r.text, { storeId, partySize, date }).filter(s => !(dashpassOnly && s.viaButton));
        if (info) counted = (counted ?? 0) + info.count;
        // the answer comes along, to fix the parser from when the tables are not DashPass-only
        const notRead = info?.count > 0 && !read.length ? [{ date, count: info.count, dashpass: info.dashpass, times: info.times, raw: r.text }] : [];
        unread.push(...notRead);
        slots.push(...read);
        onAnswer({ date, slots: read, unread: notRead });
      }
      // A login asked for by a watch tab of its own is not the account's.
      return { status, httpStatus, slots, ms, retryAfterSec, unread, counted, unasked, ...(status === 'logged_out' && ownWatch ? { watchTab: true } : {}) };
    },

    async hold(slot) {
      // The page sends the hold by itself, some 10 to 20 s after it has loaded (2026-10-12) and
      // later in a hidden tab. So: tab to front, then wait up to 30 s.
      const holdResp = page.waitForResponse(r => r.url().includes('/reservation/v1/holds') && r.request().method() === 'POST', { timeout: 30_000 });
      const checkoutResp = page.waitForResponse(r => r.url().includes('/reservation/v1/checkout') && r.request().method() === 'GET', { timeout: 40_000 });
      holdResp.catch(() => {});
      checkoutResp.catch(() => {});
      await page.bringToFront().catch(() => {});
      await page.goto(ORIGIN + slot.url, { waitUntil: 'domcontentloaded' });
      let r;
      try {
        r = await holdResp;
      } catch {
        if (await detectChallenge(page)) return { ok: false, reason: 'challenge' };
        if (await page.getByText(/sign in to complete your reservation/i).count()) return { ok: false, reason: 'logged_out' };
        return { ok: false, reason: 'ui_changed', detail: 'no hold request within 30 s' };
      }
      if (r.status() !== 200) {
        const body = await r.json().catch(() => ({}));
        let reason = holdFailureReason(r.status(), body);
        if (reason === 'forbidden') reason = (await detectChallenge(page)) ? 'challenge' : 'refused';
        const fail = { ok: false, reason, detail: `HTTP ${r.status()} ${body.code ?? ''}`.trim() };
        if (reason === 'rate_limited') fail.retryAfterSec = parseRetryAfter(r.headers()['retry-after']);
        return fail;
      }
      let h;
      try {
        h = parseHold(await r.json());
      } catch (err) {
        return { ok: false, reason: 'error', detail: err.message };
      }
      const reqBody = r.request().postDataJSON() ?? {};
      return { ok: true, hold: { id: h.id, expiresAt: h.expiresAt, slot,
        raw: { shiftPersistentId: h.shiftPersistentId, consumerId: reqBody.consumer_id ?? null, checkoutResp } } };
    },

    async checkout(hold) {
      const r = await hold.raw.checkoutResp;
      if (r.status() !== 200) throw new Error(`checkout HTTP ${r.status()}`);
      return parseCheckout(await r.json());
    },

    async screenshot(file) {
      try {
        await page.screenshot({ path: file });
        return file;
      } catch {
        return null;
      }
    },

    // Looks for the final button without clicking it; test mode reports what it found.
    async findConfirm() {
      const button = page.getByRole('button', { name: CONFIRM_NAME }).first();
      if (!(await button.count().catch(() => 0))) return { found: false, label: null, enabled: false };
      return {
        found: true,
        label: (await button.innerText().catch(() => '')).trim(),
        enabled: await button.isEnabled().catch(() => false),
      };
    },

    // Once the button has been clicked, anything short of a clear answer may be a booking. Only a
    // 4xx is a clean failure; a timeout, 5xx or click error is "uncertain".
    async confirm() {
      const button = page.getByRole('button', { name: CONFIRM_NAME }).first();
      if (!(await button.count().catch(() => 0))) return { ok: false, uncertain: false, reason: 'no confirm button' };
      const done = page.waitForResponse(r => r.url().includes('/reservation/v1/reservations') && r.request().method() === 'POST', { timeout: 45_000 });
      done.catch(() => {});
      try {
        await button.click();
      } catch (err) {
        return { ok: false, uncertain: true, reason: `click failed: ${err.message}` };
      }
      let r;
      try {
        r = await done;
      } catch {
        return { ok: false, uncertain: true, reason: 'no answer within 45 s' };
      }
      const status = r.status();
      if (status >= 200 && status < 300) {
        const json = await r.json().catch(() => ({}));
        return { ok: true, reservationId: json?.reservation_id ?? null };
      }
      return { ok: false, uncertain: !(status >= 400 && status < 500), reason: `HTTP ${status}` };
    },

    async release(hold) {
      const q = new URLSearchParams({ date: hold.slot.date, reservation_store_id: hold.slot.storeId });
      if (hold.raw?.consumerId) q.set('consumer_id', String(hold.raw.consumerId));
      if (hold.raw?.shiftPersistentId) q.set('shift_persistent_id', hold.raw.shiftPersistentId);
      const r = await pageFetch(page, `${UG}/reservation/v1/holds/${encodeURIComponent(hold.id)}?${q}`, { method: 'DELETE', headers: UG_HEADERS });
      log({ kind: 'hold_release', status: r.status });
      await page.goto(home(), { waitUntil: 'domcontentloaded' }).catch(() => {});
      // Refused, the table stays held. 404 and 410 say that there is no such hold (any more), so nothing is.
      if (!(r.status >= 200 && r.status < 300) && ![404, 410].includes(r.status)) throw new Error(`release HTTP ${r.status}`);
    },

    // A tab of its own, so a login the user is typing in the bot window is never navigated away. DoorDash shows the orders to
    // someone who is logged in and sends everybody else to the login page; an error page says neither.
    async checkSession() {
      const p = await newTab();
      try {
        const r = await p.goto(`${ORIGIN}/orders`, { waitUntil: 'domcontentloaded' });
        if (await detectChallenge(p)) return 'challenge';
        if (/identity\.doordash\.com|\/login/i.test(p.url())) return 'logged_out';
        return r?.status() >= 400 ? 'unclear' : 'ok';
      } finally {
        await p.close().catch(() => {});
      }
    },
  };
}
