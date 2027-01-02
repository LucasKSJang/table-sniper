import { randomUUID } from 'node:crypto';
import { eveningOf, isDate, isTime } from '../time.mjs';
import { aboutText } from '../about.mjs';
import { money, priceSeen } from './money.mjs';
import { pageFetch, parseRetryAfter } from './pagefetch.mjs';

export const RESY_ORIGIN = 'https://resy.com';
export const RESY_API = 'https://api.resy.com';
// Resy's public web client key: every browser on resy.com sends this same value. It is not a user
// secret; the user's own login token is never read or sent by the bot.
export const RESY_HEADERS = {
  authorization: 'ResyAPI api_key="VbWk7s3L4KiK5fzlO7JD3Q5EYolJI7n5"',
  'x-origin': 'https://resy.com',
  accept: 'application/json, text/plain, */*',
  'cache-control': 'no-cache',
};

export function calendarUrl({ venueId, partySize, from, to }) {
  const q = new URLSearchParams({ venue_id: String(venueId), num_seats: String(partySize), start_date: from, end_date: to });
  return `${RESY_API}/4/venue/calendar?${q}`;
}

// The times of one day. This GET needs no login (tried 2026-10-17).
export function findUrl({ venueId, partySize, day }) {
  const q = new URLSearchParams({ lat: '0', long: '0', day, party_size: String(partySize), venue_id: String(venueId) });
  return `${RESY_API}/4/find?${q}`;
}

// The venue's own page: the booking tab shows it while it waits (2026-10-18).
export const venuePage = ({ location, slug }) => `${RESY_ORIGIN}/cities/${location}/venues/${slug}`;

// The day whose page shows a table: its date, or the evening before it for one after midnight that Resy lists there (readDay).
const listedOn = slot => slot.day ?? slot.date;

export function venueLink({ location, slug }, date, seats) {
  return `${RESY_ORIGIN}/cities/${location}/venues/${slug}?date=${date}&seats=${seats}`;
}

// The venue's own record, by the slug and location of its page (the lookup behind a pasted link).
export function venueLookupUrl({ slug, location }) {
  const q = new URLSearchParams({ url_slug: slug, location });
  return `${RESY_API}/3/venue?${q}`;
}

export function parseResyVenue(json) {
  const venueId = json?.id?.resy;
  const name = typeof json?.name === 'string' ? json.name.trim() : '';
  if (!Number.isInteger(venueId) || venueId <= 0 || !name) return null;
  const text = v => (typeof v === 'string' && v ? v : null);
  return { venueId, name, slug: text(json.url_slug), location: text(json.location?.url_slug), robotCheck: json.feature_recaptcha === true,
    about: aboutText(json.type, json.location?.neighborhood) };
}

// Released dates are available, sold-out or closed; dates not released yet are 'not available'
// (event-only dates too). horizon = the last released date: when it moves, a new date opened.
export function parseCalendar(json, { from = null, to = null } = {}) {
  const open = [];
  let horizon = null;
  for (const d of Array.isArray(json?.scheduled) ? json.scheduled : []) {
    if (!isDate(d?.date)) continue;
    const st = d.inventory?.reservation;
    if (!st || st === 'not available') continue;
    if (horizon === null || d.date > horizon) horizon = d.date;
    if (st === 'available' && (!from || d.date >= from) && (!to || d.date <= to)) open.push(d.date);
  }
  return { open, horizon };
}

// A /4/find answer: results.venues[0].slots[] with date.start "YYYY-MM-DD HH:MM:SS". Every slot
// carries the venue's feature_recaptcha: such venues put a reCAPTCHA before booking.
export function parseFind(json, { partySize, venueId }) {
  const venue = json?.results?.venues?.[0];
  const captcha = venue?.venue?.feature_recaptcha === true;
  const seen = new Map();
  for (const s of venue?.slots ?? []) {
    const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/.exec(s?.date?.start ?? '');
    if (!m || !isDate(m[1]) || !isTime(m[2])) continue;
    const seatingType = s.config?.type ?? '';
    const key = `${m[1]} ${m[2]} ${seatingType}`;
    if (!seen.has(key)) seen.set(key, { date: m[1], time: m[2], partySize, venueId, seatingType, configToken: s.config?.token ?? '', captcha });
  }
  return [...seen.values()];
}

// An Imperva (Incapsula) block page or interstitial. Not the Imperva and reCAPTCHA scripts that every
// normal resy.com page loads: matching those paused a restaurant as a "puzzle" (2026-10-14).
const RESY_BLOCK = /incapsula incident id|request unsuccessful|pardon our interruption/i;

export function classifyResy(httpStatus, text = '') {
  if (httpStatus === 200) return 'ok';
  if (httpStatus === 429) return 'rate_limited';
  if (RESY_BLOCK.test(text)) return 'challenge';
  if (httpStatus === 403) return 'blocked';
  return 'error';
}

// The venue page's time buttons read "7:30 PM Dining Room" (seen 2026-10-17).
export function timeLabel(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

// No digit may come right before the label: "1:30 PM" must not match the button "11:30 PM".
export function timePattern(hhmm) {
  const [clock, half] = timeLabel(hhmm).split(' ');
  return new RegExp(`(?<![0-9])${clock}\\s*${half}`, 'i');
}

const validDate = s => {
  const d = new Date(s);
  return s && !Number.isNaN(d.getTime()) ? d : null;
};

// The booking window's POST /3/details answer (commit 1). Opening the window holds nothing: the
// book_token only allows booking for about five minutes. Only the number of saved cards is kept, never
// the cards themselves or the token value.
export function parseDetails(json) {
  const chargeNowUsd = money(json?.payment?.amounts?.total);
  return {
    expiresAt: validDate(json?.book_token?.date_expires),
    checkout: {
      chargeNowUsd,
      requireCard: chargeNowUsd > 0 || Boolean(json?.cancellation?.fee),
      seating: json?.config?.type ?? '',
      policyText: [...(json?.cancellation?.display?.policy ?? []), ...(json?.payment?.display?.description ?? [])].join(' / '),
      dashpassExclusive: false,
      ...(chargeNowUsd === null ? { priceSeen: priceSeen(json?.payment?.amounts) } : {}),
    },
    cardCount: Array.isArray(json?.user?.payment_methods) ? json.user.payment_methods.length : null,
  };
}

// A 403 on the booking window is Resy turning the bot down: like DoorDash's refused hold, it gets
// 30 minutes of links only instead of a retry every minute.
export function detailsFailure(status, text = '') {
  if (status === 401 || status === 419) return 'logged_out';
  if (status === 429) return 'rate_limited';
  if (RESY_BLOCK.test(text)) return 'challenge';
  if (status === 403) return 'refused';
  if ([404, 409, 410, 412].includes(status)) return 'gone';
  return 'error';
}

// The booking window and its controls as seen on 2026-10-17.
const BOOKING_WINDOW = /widgets\.resy\.com/;
const BOOK_BUTTON = '[data-test-id="order_summary_page-button-book"]';
const CLOSE_BUTTON = 'button[aria-label="Close booking"]';
const CAPTCHA_FRAME = /recaptcha\/(api2|enterprise)\/(anchor|bframe)/;
const BOOK_URL = /^https:\/\/api\.resy\.com\/\d+\/book(?:[?#]|$)/;

const postBody = r => {
  try { return r.request().postDataJSON(); } catch { return null; }
};

// The resy.com header (measured 2026-12-06): "Log in" from the first paint until Resy has refreshed the login
// and loaded the user (GET /2/user); only then the profile photo in its place. That came 4.0 s after the page
// loaded on a good network and 12.7 s with the network slowed. Logged out, a fresh visitor's privacy-policy
// dialog hides "Log in" from role queries but not its test id.
const LOGIN_MARK = '[data-test-id="menu_container-button-log_in"]';
const PROFILE_MARK = '[data-test-id="menu_container-button-profile_photo"]';
const SESSION_SETTLE_MS = 20_000;
const TIME_BUTTON_MS = 15_000; // how long a hold waits for the slot's time on the venue page

// Logged out, the resy.com header shows a "Log in" control. Read only once the profile photo has had its time: then
// any "Log in" counts, also a hidden one (a collapsed header, say), since the two never show together. count: how a
// locator is counted; by default an error is none.
async function showsLogin(p, count = loc => loc.count().catch(() => 0)) {
  return (await count(p.locator(LOGIN_MARK))) > 0
    || (await count(p.getByRole('button', { name: /^log in$/i }).or(p.getByRole('link', { name: /^log in$/i })))) > 0;
}

// Whether the profile photo is there within ms: only the wait running out means no; a tab closed or crashed
// meanwhile is no answer and throws.
const photoWithin = (p, ms) => p.locator(PROFILE_MARK).first().waitFor({ state: 'attached', timeout: ms }).then(() => true, err => {
  if (err?.name === 'TimeoutError') return false;
  throw err;
});

export const MAX_TIME_READS = 3; // finds per check; the other open days keep their last reading, or wait for their first
// Until a date's times are read again, its last reading stands, so a date that stays open (lunch only, say) never becomes a
// "times unknown" link once it has been read. A find that is refused or answers without times leaves it
// standing too (2026-12-09); the calendar closing the date drops it.
// How long a date waits after a reading: a ninth of the time that its times had stood still by then (quietMs), one minute at least and ten
// at most. So it is read every minute until ten minutes after a change, and every ten minutes once an hour and forty minutes have brought
// none. Resy may stop showing times on a network that asks for them very often, and a date that was open all day used to be asked for at
// every check (2027-01-01).
const REREAD_MIN_MS = 60_000;
const REREAD_MAX_MS = 10 * 60_000;
const rereadAfter = quietMs => Math.min(REREAD_MAX_MS, Math.max(REREAD_MIN_MS, quietMs / 9));
// What an answer said, to see whether it changed: each time with its seating, '' for none. A new booking token is no new table.
const timesIn = slots => (slots ?? []).map(s => `${s.date} ${s.time} ${s.seatingType}`).sort().join('|');
// Resy does not answer every find. After this many in a row without an answer no find is sent for FIND_PAUSE_MS
// (2026-12-12). After the pause, the count starts again.
const FIND_REFUSALS_PAUSE = 3;
const FIND_PAUSE_MS = 10 * 60_000;
// The finds in a row that Resy did not answer, whichever restaurant asked: it refuses a network and not a restaurant, some of them for
// days (2026-12-27).
export const RESY_SILENCE = { finds: 0 };

// Re-reads: how often slow watching may ask for the times of dates it has read before, all Resy restaurants together. There are 60 an hour,
// and those that nobody used are kept, an hour's worth at most (2027-01-01).
// When they run short, every date waits longer (longer: how many times as long), four times with 10 left and 16 times with 5. Were they to go
// to whoever asks first, the second party size of a restaurant would get hardly any, and so would a restaurant checked every ten minutes
// beside one checked every minute.
const REREADS_PER_HOUR = 60;
const REREADS_SHORT = 20;
export function createRereads() {
  let left = REREADS_PER_HOUR;
  let at = -Infinity;
  const refill = t => {
    // A clock that was set back takes none away.
    left = Math.min(REREADS_PER_HOUR, left + Math.max(0, t - at) * REREADS_PER_HOUR / 3_600_000);
    at = t;
  };
  return {
    longer(t) {
      refill(t);
      return Math.max(1, REREADS_SHORT / left) ** 2;
    },
    take(t) {
      refill(t);
      if (left < 1) return false;
      left -= 1;
      return true;
    },
  };
}
export const RESY_REREADS = createRereads();

// page: the logged-in tab, for the booking window only. watchPage: a tab in an anonymous context for
// the calendar and the slot times, which needs no login.
// newTab: opens the session check's tab; the bot opens it in the background (browser.mjs).
// silence, rereads: shared by every Resy restaurant in the bot (RESY_SILENCE, RESY_REREADS); the defaults keep a lone adapter (tests,
// scripts) on its own.
export function createResyAdapter({ page, watchPage = page, getTarget, log = () => {}, now = () => Date.now(),
  newTab = () => page.context().newPage(), silence = { finds: 0 }, rereads = createRereads() }) {
  const cfg = () => getTarget();
  // `${partySize}:${date}` -> { at, slots: Slot[] | null (answered, but never with times), times: what the last answer said, since when it says that }
  const timesRead = new Map();
  // A table that was gone when the bot wanted to hold it, or that the person may have booked by hand: the reading that showed it is out of
  // date, so the next check reads its day afresh.
  const readAfresh = slot => timesRead.delete(`${slot.partySize}:${listedOn(slot)}`);
  let refusals = 0; // finds in a row that Resy did not answer, all party sizes together; a pause starts the count again
  let pausedUntil = 0; // no find before this (ms), except in a fast window

  // One day's times from the anonymous find. Returns { slots }, { unreadable: true } (refused: true when Resy
  // did not answer it), or { stop } for a 429 or a block page, which the machine must act on.
  async function readDay(date, partySize) {
    const venueId = cfg().venueId;
    const r = await pageFetch(watchPage, findUrl({ venueId, partySize, day: date }), { headers: RESY_HEADERS, credentials: 'omit' });
    const status = classifyResy(r.status, r.text);
    if (status === 'rate_limited' || status === 'challenge') {
      return { stop: { status, httpStatus: r.status, slots: [], retryAfterSec: parseRetryAfter(r.retryAfter) } };
    }
    if (status !== 'ok') {
      log({ kind: 'resy_find_failed', status: r.status, date });
      return { unreadable: true, refused: true };
    }
    let json;
    try {
      json = JSON.parse(r.text);
    } catch {
      return { unreadable: true };
    }
    if (json?.query?.day && json.query.day !== date) return { unreadable: true };
    // The day's own tables, and those after midnight that Resy lists under it. They keep that day, since its page is the one that
    // shows them.
    const slots = parseFind(json, { partySize, venueId }).filter(s => s.date === date || eveningOf(s) === date)
      .map(s => (s.date === date ? s : { ...s, day: date }));
    // The calendar says open: no times at all is a race or an answer we cannot read, so send the day link.
    return slots.length ? { slots } : { unreadable: true };
  }

  const bookingWindow = () => page.frames().find(f => BOOKING_WINDOW.test(f.url())) ?? null;
  const targetUrl = () => venuePage(cfg());

  // The window's own X; if the window is still there after two seconds, leave the page instead.
  async function closeWindow() {
    const w = bookingWindow();
    if (w) await w.locator(CLOSE_BUTTON).first().click().catch(() => {});
    for (let i = 0; i < 8 && bookingWindow(); i++) await new Promise(r => setTimeout(r, 250));
    const closed = !bookingWindow();
    if (!closed) await page.goto(targetUrl(), { waitUntil: 'domcontentloaded' }).catch(() => {});
    return closed;
  }

  const bookButton = () => bookingWindow()?.locator(BOOK_BUTTON).first() ?? null;

  // A tab of its own, so a login being typed (or a login prompt in the bot's tab) is never in the way.
  // Logged in as soon as the profile photo shows; "Log in" counts only once Resy has had SESSION_SETTLE_MS
  // to load the user. The header used to be read 4 s after the page loaded, which is too early in the slow
  // minute after a computer wakes up or the bot restarts: it read as a logout that was none. A tab closed
  // or crashed before the page is read is no answer, also just after the wait. A page that shows neither (its header did not
  // load, say) gives no clear one.
  async function sessionState() {
    const p = await newTab();
    try {
      await p.goto(`${RESY_ORIGIN}/`, { waitUntil: 'domcontentloaded' });
      if (await photoWithin(p, SESSION_SETTLE_MS)) return 'ok';
      if (RESY_BLOCK.test(await p.content())) return 'challenge';
      return (await showsLogin(p, loc => loc.count())) ? 'logged_out' : 'unclear';
    } finally {
      await p.close().catch(() => {});
    }
  }

  return {
    targetUrl,
    slotLink: slot => venueLink(cfg(), listedOn(slot), slot.partySize),

    // fastUntil: the end of the fast window this check belongs to (ms), 0 in slow watching (the machine's pacing).
    async listSlots({ dates, partySize, wantDay = () => true, fastUntil = 0 }) {
      if (!watchPage.url().startsWith(RESY_ORIGIN)) await watchPage.goto(`${RESY_ORIGIN}/`, { waitUntil: 'domcontentloaded' });
      const from = dates[0];
      const to = dates.at(-1);
      const r = await pageFetch(watchPage, calendarUrl({ venueId: cfg().venueId, partySize, from, to }), { headers: RESY_HEADERS, credentials: 'omit' });
      const status = classifyResy(r.status, r.text);
      if (status !== 'ok') return { status, httpStatus: r.status, slots: [], ms: r.ms, retryAfterSec: parseRetryAfter(r.retryAfter) };
      let cal;
      try {
        cal = parseCalendar(JSON.parse(r.text), { from, to });
      } catch {
        return { status: 'error', httpStatus: r.status, slots: [], ms: r.ms, retryAfterSec: null };
      }
      const open = cal.open.filter(d => dates.includes(d) && wantDay(d));
      const key = d => `${partySize}:${d}`;
      // Closed again: read afresh next time. Only this party size's readings: with those of the other sizes dropped
      // too, nothing was kept between checks where a restaurant had two (2026-12-12).
      for (const k of timesRead.keys()) if (k.startsWith(`${partySize}:`) && !open.some(d => key(d) === k)) timesRead.delete(k);
      const t = now();
      // The finds of a fast window are not paused: a pause would outlast the whole window (2026-12-12). A 429 or a
      // block page still ends the check and starts the rest.
      const fast = fastUntil > t;
      const longer = rereads.longer(t);
      const due = d => {
        const c = timesRead.get(key(d));
        return !c || t - c.at >= (fast ? REREAD_MIN_MS : rereadAfter(c.at - c.since) * longer);
      };
      // Dates never read (a new release, a fresh cancellation) go first, then the oldest readings.
      const age = d => timesRead.get(key(d))?.at ?? -Infinity;
      const toRead = open.filter(due).sort((a, b) => age(a) - age(b));
      const readNow = new Set();
      const tried = new Set();
      let answered = false; // whether Resy answered one of this check's finds
      let silent = false; // whether it left one without an answer, or did so a few minutes ago and the finds are paused
      for (const date of toRead.slice(0, MAX_TIME_READS)) {
        if (!fast && t < pausedUntil) {
          silent = true;
          break;
        }
        // The dates never read come first and use no re-read, so once those are used up, nothing is left to ask for.
        if (!fast && timesRead.has(key(date)) && !rereads.take(t)) break;
        tried.add(date);
        // A page that never answered (a closed tab, a stuck renderer) says nothing about Resy: it neither counts as
        // a refusal nor ends a run of them.
        const got = await readDay(date, partySize).catch(() => ({ unreadable: true, noAnswer: true }));
        if (got.stop) return { ...got.stop, ms: r.ms };
        // A find Resy answered waits for its next try, and keeps the last times read when it had none. One
        // it did not answer leaves the date as it was, for the next check to read.
        if (!got.refused && !got.noAnswer) {
          answered = true;
          silence.finds = 0;
          const last = timesRead.get(key(date));
          const times = timesIn(got.slots);
          timesRead.set(key(date), { at: t, slots: got.slots ?? last?.slots ?? null, times, since: last?.times === times ? last.since : t });
        }
        if (got.slots) readNow.add(date);
        if (!got.refused) {
          if (!got.noAnswer) refusals = 0;
          continue;
        }
        silent = true;
        silence.finds += 1;
        // In a fast window the count stands still, as its finds are not paused.
        if (fast) continue;
        refusals += 1;
        if (refusals >= FIND_REFUSALS_PAUSE) {
          pausedUntil = t + FIND_PAUSE_MS;
          log({ kind: 'resy_find_paused', until: new Date(pausedUntil).toISOString(), refusals });
          // A new count after the pause: one date that is never answered, always read first, would otherwise stop
          // the finds again at once and keep the other dates unread for good.
          refusals = 0;
          break;
        }
      }
      const slots = [];
      const openDays = []; // open, but their times could not be read
      const waiting = []; // open, but this check's finds went to other days, so their times were not asked for yet
      // An answered day goes behind those that were never read, so while Resy answers, each of them gets its turn. When it answers
      // none of the finds, or they are paused, the same days stay first and no turn comes: the days behind them are then as unknown.
      for (const date of open) {
        const c = timesRead.get(key(date));
        if (c?.slots) slots.push(...c.slots);
        else if (answered && !c && !tried.has(date)) waiting.push(date);
        else openDays.push(date);
      }
      // The open days that Resy has given no answer about since they opened, while it answers no find at all. One find that fails among
      // answered ones names no day, as the next check most likely reads its times. The other restaurants' finds count too, so this
      // check has to have met the silence itself.
      const unanswered = silent && !answered && silence.finds >= FIND_REFUSALS_PAUSE ? openDays.filter(d => !timesRead.has(key(d))) : [];
      // Read now: the calendar's closed days and the days whose times this call read. The machine counts a linked
      // table as gone only from these, not from a reading it has already counted.
      const fresh = dates.filter(d => !cal.open.includes(d) || readNow.has(d));
      return { status: 'ok', httpStatus: 200, slots, openDays, unanswered, waiting, fresh, horizon: cal.horizon, ms: r.ms, retryAfterSec: null };
    },

    // "Holding" a Resy slot means opening its booking window in the logged-in tab: the window's
    // book token lets the bot book for about five minutes, but other diners can still take the
    // table. A captcha venue is never opened.
    async hold(slot) {
      if (slot.captcha) return { ok: false, reason: 'captcha' };
      await page.bringToFront().catch(() => {});
      await page.goto(venueLink(cfg(), listedOn(slot), slot.partySize), { waitUntil: 'domcontentloaded' });
      let times = page.locator('button.ReservationButton').filter({ hasText: timePattern(slot.time) });
      if (slot.seatingType) times = times.filter({ hasText: slot.seatingType });
      const button = times.first();
      try {
        await button.waitFor({ state: 'visible', timeout: TIME_BUTTON_MS });
      } catch {
        // On a slow load "Log in" may still show here while Resy loads the user, as on resy.com: the photo gets the
        // rest of the session check's time first. A tab closed meanwhile reads as a gone slot.
        const photo = await photoWithin(page, SESSION_SETTLE_MS - TIME_BUTTON_MS).catch(() => false);
        if (!photo && await showsLogin(page)) return { ok: false, reason: 'logged_out' };
        if (RESY_BLOCK.test(await page.content().catch(() => ''))) return { ok: false, reason: 'challenge' };
        readAfresh(slot);
        return { ok: false, reason: 'gone' };
      }
      // Armed only now, so the 25 s are not spent on the page load.
      const details = page.waitForResponse(r => r.url().startsWith(`${RESY_API}/3/details`) && r.request().method() === 'POST'
        && postBody(r)?.commit === 1, { timeout: 25_000 });
      details.catch(() => {});
      await button.click();
      let r;
      try {
        r = await details;
      } catch {
        const captcha = page.frames().some(f => CAPTCHA_FRAME.test(f.url()));
        await closeWindow();
        // Logged out, the time may open a login prompt (which can carry reCAPTCHA).
        const session = await sessionState().catch(() => 'unclear');
        if (session === 'logged_out' || session === 'challenge') return { ok: false, reason: session };
        return captcha ? { ok: false, reason: 'captcha' } : { ok: false, reason: 'ui_changed', detail: 'no booking details within 25 s' };
      }
      const status = r.status();
      if (status < 200 || status >= 300) {
        const fail = { ok: false, reason: detailsFailure(status, await r.text().catch(() => '')), detail: `HTTP ${status}` };
        if (status === 429) fail.retryAfterSec = parseRetryAfter(r.headers()['retry-after']);
        if (fail.reason === 'gone') readAfresh(slot);
        await closeWindow();
        return fail;
      }
      const json = await r.json().catch(() => null);
      if (!json?.book_token) {
        await closeWindow();
        return { ok: false, reason: 'error', detail: 'no book token' };
      }
      // The window must be for the slot the approval will show: same day and party, and exactly the slot's
      // seating ("Dining Room" is inside "Main Dining Room").
      const sent = postBody(r) ?? {};
      const seating = json.config?.type ?? '';
      if (sent.day !== listedOn(slot) || Number(sent.party_size) !== Number(slot.partySize)
        || (slot.seatingType && seating && seating.toLowerCase() !== slot.seatingType.toLowerCase())) {
        await closeWindow();
        return { ok: false, reason: 'ui_changed', detail: 'booking window for another slot' };
      }
      const { expiresAt, checkout, cardCount } = parseDetails(json);
      if (cardCount === 0) {
        await closeWindow();
        return { ok: false, reason: 'no_card' };
      }
      return { ok: true, hold: { id: randomUUID(), expiresAt, slot, raw: { checkout } } };
    },

    async checkout(hold) {
      return hold.raw.checkout;
    },

    // Looks for "Reserve Now" without clicking it; test mode reports what it found.
    async findConfirm() {
      const button = bookButton();
      if (!button || !(await button.count().catch(() => 0))) return { found: false, label: null, enabled: false };
      return {
        found: true,
        label: (await button.innerText().catch(() => '')).trim(),
        enabled: await button.isEnabled().catch(() => false),
      };
    },

    // Once the button has been clicked, anything short of a clear answer may be a booking. Only a 4xx is a
    // clean failure; a timeout, 5xx or click error is "uncertain".
    async confirm() {
      const button = bookButton();
      if (!button || !(await button.count().catch(() => 0))) return { ok: false, uncertain: false, reason: 'no confirm button' };
      const done = page.waitForResponse(r => BOOK_URL.test(r.url()) && r.request().method() === 'POST', { timeout: 45_000 });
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
        return { ok: true, reservationId: json?.reservation_id != null ? String(json.reservation_id) : null };
      }
      return { ok: false, uncertain: !(status >= 400 && status < 500), reason: `HTTP ${status}` };
    },

    async release(hold, { booked = false } = {}) {
      if (booked) readAfresh(hold.slot);
      const closed = await closeWindow();
      log({ kind: 'resy_release', closed });
    },

    async screenshot(file) {
      try {
        await page.screenshot({ path: file });
        return file;
      } catch {
        return null;
      }
    },

    checkSession: sessionState,
  };
}
