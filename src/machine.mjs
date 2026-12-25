import fs from 'node:fs';
import path from 'node:path';
import { planTick, missedFastWindow, LIMITS as SCHEDULE_LIMITS } from './schedule.mjs';
import { activePause, modeFor, autoAllowed, wantsDay, autoRulesLeft, newWindowInMs } from './rules.mjs';
import { rankSlots } from './select.mjs';
import { approvalMessage, handoffButtons, msg, fmtZoned } from './messages.mjs';
import { bounded } from './bounded.mjs';
import { zonedParts, addDays, eveningOf } from './time.mjs';
import { MAX_TIME_READS } from './platforms/resy.mjs';

export const LIMITS = {
  askAgainMs: 30 * 60_000, // a slot the user was asked about is not asked about again for this long
  handoffKeepMs: 24 * 3_600_000, // how long [I booked it] keeps working after [📱 I'll book it]
  maxCandidates: 3,
  approvalMarginMs: 10_000,
  defaultHoldMs: 5 * 60_000,
  lateMs: 2 * 60_000,
  challengePauseMs: 30 * 60_000,
  challengeLimit: 3,
  sessionCheckMs: 6 * 3_600_000,
  recheckMs: 60_000,
  logoutDoubtMs: 5 * 60_000, // a first logout reading older than this (a sleep, a backoff) confirms nothing
  // While its login stays out, a restaurant that only sends links reads it again this often, never in a fast window:
  // it watches without the login, and reading a logged-out page takes about 20 s.
  linkOnlyLoginRecheckMs: 5 * 60_000,
  loginRemindMs: 3 * 3_600_000, // a logout that lasts is told again this often
  loginCheckFailLimit: 3, // failed login readings in a row of such a restaurant before the user hears, once a streak
  loginMismatchLimit: 3, // login walls the session check found logged in, within the window, before the user hears
  loginMismatchWindowMs: 30 * 60_000,
  holdCooldownMs: 30 * 60_000, // after a refused hold: link alerts only
  linkRealertMs: 10 * 60_000, // the link sent ahead of a hold, at most once per this long for one table
  // Fresh readings in a row that covered a table's date and party size without seeing it, before its link alert
  // counts as over and its return is news again. One miss is a flicker, as the check log showed (2026-12-07).
  // This and linkStaleMs end a link only while the switch "Alert again for the same table" is on; off, a link
  // lasts until its date has passed.
  linkGoneMisses: 2,
  // ...the last of them at least this long after the table was last seen: fast checks come every few seconds,
  // and a table someone sits on at checkout for that long is not a new table.
  linkGoneMs: 60_000,
  // A link record not looked at for this long is forgotten, so a table still open is news again, once: whether it
  // stayed open while the bot slept, was paused, backed off or booked is unknown. A date comes round every minute
  // on Resy, and within 45 minutes on DoorDash's slow sweep. The records outlive a restart (2026-12-20), so a
  // restart shorter than this sends no table again, and a longer one sends each still open once. The dashboard's
  // help line for "Alert again for the same table" calls this an hour.
  linkStaleMs: 60 * 60_000,
  // A Resy day whose times could not be read is linked once they stayed unknown for this many checks in a row,
  // since the next check often reads them. One message names all its party sizes, and one date is linked so at
  // most once per dayLinkGapMs (2026-12-12).
  dayLinkChecks: 3,
  dayLinkGapMs: 60 * 60_000,
  // A Resy day can also wait for its turn, since each check reads the times of a few days only. A pass over today and the most
  // days that a restaurant can look ahead takes this many checks. A day that is without its times for more checks in a row
  // than that is linked as well: others come before it each time, such as days that Resy never answers for or that close and
  // open again, and its turn may never come.
  dayLinkWaits: Math.ceil((SCHEDULE_LIMITS.daysMax + 1) / MAX_TIME_READS),
  // An approval that no chat app could deliver is sent again (each send already retries for ~30 s),
  // while more than the margin is left before the hold lapses.
  approvalResends: 3,
  approvalResendGapMs: 10_000,
  approvalResendMarginMs: 60_000,
};

// Browser calls Chrome may never answer (playwright-core 1.64 sends title, locator.count, close and others
// with no timeout): each becomes an error after this long. A confirm that times out counts as a possible
// booking, like any other confirm error.
export const CALL_LIMIT_MS = { session: 60_000, hold: 90_000, checkout: 60_000, findConfirm: 30_000, confirm: 90_000, release: 30_000, shot: 30_000 };
const DAY_MS = 86_400_000;
const brief = s => ({ date: s.date, time: s.time, partySize: s.partySize });
// A table for 2 and one for 4 at the same time are different tables.
const slotKey = s => `${s.date} ${s.time} ${s.partySize}`;
// The "time" of a day-level link: times unknown ('*'), tables DoorDash counts but the bot could not read
// ('?'), only DashPass-only tables ('$', understood since 2026-12-02).
const unreadMark = u => ((u.dashpass ?? 0) >= u.count ? '$' : '?');
const isDayMark = time => time === '*' || time === '?' || time === '$';

// othersBooked: whether a restaurant of the same group already holds a booking; then auto rules ask
// first, so the bot never books at two of them by itself.
// othersAutoLeft(today): whether another restaurant of the same group still has an auto rule running; then a
// booking stays locked after its day, so the others' auto rules keep asking.
export function createMachine({ adapter, store, notifier, now = () => new Date(), rand = Math.random, othersBooked = () => false,
  othersAutoLeft = () => false,
  callLimitMs = {}, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  const lim = { ...CALL_LIMIT_MS, ...callLimitMs };
  let phase = 'starting';
  let lastError = null;
  // When the last error happened, and when a check last got its answer: an error followed by good checks
  // was a blip, which the dashboard shows as over (2026-12-05).
  let lastErrorAt = null;
  let lastOkAt = null;
  const setError = text => { lastError = text; lastErrorAt = now().toISOString(); };
  let pending = null; // { holdId, deadline, slot, choices, resolve }
  // Link alerts go out once per appearance (2026-12-07: a table that stayed open had been linked again and
  // again, 33 times in under two hours). Table or day-level link -> { seat: the seating whose link went out,
  // misses, seenAt, lookedAt (ms) }; noteMisses and forgetStale end them.
  const announced = new Map();
  // The records live on disk too, through the store, so a restart sends none of them again for a table that is still
  // open. Written whenever they change, which is at most checks, as lookedAt moves at each check that covers a link;
  // linksWritten is the JSON last written, so a set that did not change is not written again.
  let linksWritten = null;
  let linksUnsaved = false; // the last write failed, and that was logged
  function saveLinks() {
    const records = Object.fromEntries(announced);
    const text = JSON.stringify(records);
    if (text === linksWritten) return;
    try {
      store.writeSentLinks(records);
      linksWritten = text;
      linksUnsaved = false;
    } catch (err) {
      // Only a restart pays for it, with links sent again: never a reason for a link alert or a check to fail.
      if (!linksUnsaved) event('sent_links_not_saved', { error: String(err?.message ?? err) });
      linksUnsaved = true;
    }
  }
  // A link counts as given once a message carrying it arrived: a link alert, the one ahead of a hold, a
  // refusal's.
  const markLinked = s => {
    const ms = now().getTime();
    announced.set(slotKey(s), { seat: s.seatingId ?? '', misses: 0, seenAt: ms, lookedAt: ms });
    saveLinks();
  };
  // The switch for every restaurant, "Alert again for the same table": on unless the rules say false.
  const alertsAgain = () => {
    try { return store.readRules().alertSameTableAgain !== false; } catch { return true; }
  };
  // A saved record's key is a table ('date HH:MM partySize') or a day-level link ('date * partySize', '?', '$').
  const LINK_KEY = /^\d{4}-\d{2}-\d{2} (\d{2}:\d{2}|[*?$]) \d+$/;
  const wellFormed = (key, r) => LINK_KEY.test(key) && typeof r?.seat === 'string' && Number.isInteger(r.misses) && r.misses >= 0
    && Number.isFinite(r.seenAt) && Number.isFinite(r.lookedAt);
  // At a start, the saved records come back, but not those of earlier days, nor, while alerts again are on, those not
  // looked at for LIMITS.linkStaleMs: whether such a table stayed open meanwhile is unknown, as forgetStale has it. A
  // file that cannot be read is logged, and the bot starts without it; its next save replaces it.
  function restoreLinks(t) {
    let saved = {};
    try {
      saved = store.readSentLinks();
    } catch (err) {
      event('sent_links_unreadable', { error: String(err?.message ?? err) });
    }
    const today = zonedParts(t).dateStr;
    const again = alertsAgain();
    for (const [key, r] of saved && typeof saved === 'object' ? Object.entries(saved) : []) {
      if (!wellFormed(key, r) || key.slice(0, 10) < today || (again && t.getTime() - r.lookedAt > LIMITS.linkStaleMs)) continue;
      announced.set(key, { seat: r.seat, misses: r.misses, seenAt: r.seenAt, lookedAt: r.lookedAt });
    }
    linksWritten = JSON.stringify(saved ?? {});
    saveLinks(); // the records dropped leave the file too
  }
  // 'date partySize' -> { checks, unknown }. checks: how many in a row left an open day without its times. unknown: how many of the
  // latest in a row did so because they could not be read, not because others came first.
  const unreadFor = new Map();
  const dayLinkedAt = new Map(); // date -> when its last day link went out (ms)
  const linkedAt = new Map(); // table -> when its link last went out ahead of a hold (ms)
  const asked = new Map(); // 'date time' -> when the user was last asked about it, or a try ended (ms)
  const handoffs = new Map(); // hold id -> { slot, at, declined?, booked? } after [📱 I'll book it]; [I didn't] hides it from status, [I booked it] locks it
  let sweep = null; // { day, next }: where a paced platform's slow sweep is (2026-10-22)
  // A booking (or a possible one) is held here as well as on disk, so a failed disk write can never
  // let the bot book a second table.
  let memBooked = null;
  // A first logout reading, waiting for its confirmation: { at (ms), source: 'session'|'hold'|'list', checked }.
  // checked: a session check has read the logout too. In memory only, so the first reading after a restart is
  // a doubt again, like the first after a wake-up.
  let doubt = null;
  const mismatches = []; // when a session check found logged in what a hold or a slot read took for a logout (ms)
  // When the login was last read, or tried and failed (ms). A restaurant that only sends links waits from then before
  // its next reading (see the tick); in memory, so a restart reads at its first check, and a clock set back at once.
  let loginReadAt = null;
  // Its failed login readings in a row: caught, so the loop's alarm for failing checks never sees them.
  let loginReadFails = 0;
  let loginReadTold = false; // that streak's alert went out
  // Its searches in a row that asked for a login while the login was out, and whether that streak was told.
  let wallStreak = 0;
  let wallTold = false;
  let loginTold = null; // { at, watching, seen }: the last 🔑 of this logout, and which wording it had
  // The restaurant is logged out, and the last reading was unclear: one that is to hold watches on then, and reads its login as
  // one that only sends links does (see the tick), until a reading is clear or a hold or a search meets a login wall.
  let loginUnclear = false;

  // Logging must never be the thing that breaks a booking flow.
  const event = (kind, extra = {}) => {
    try { store.appendEvent({ kind, ...extra }); } catch { /* disk trouble is reported elsewhere */ }
  };

  // The platform's name for alerts ("You were logged out of Resy"); v1 views had none.
  const platformLabel = () => {
    try { return store.readRules().platformLabel ?? 'DoorDash'; } catch { return 'DoorDash'; }
  };

  // A restaurant that only sends links watches from the anonymous watch tab, so a lapsed login stops none of its
  // watching.
  const watchesWithoutLogin = () => {
    try { return store.readRules().canHold === false; } catch { return false; }
  };

  function init() {
    const st = store.readState();
    if (st.hold) {
      event('stale_hold_cleared', { hold: st.hold });
      store.writeState({ hold: null });
    }
    restoreLinks(now());
    // A start goes on with the slow sweep where the last run left it: from the first date again, a late date would come
    // round more than LIMITS.linkStaleMs after its last look, and its table be linked again.
    const s = st.sweep;
    if (s && typeof s.day === 'string' && Number.isInteger(s.next) && s.next >= 0) sweep = { day: s.day, next: s.next };
  }

  function decide(holdId, decision) {
    if (!pending || pending.holdId !== holdId) return 'unknown';
    if (now().getTime() > pending.deadline) return 'expired';
    const p = pending;
    pending = null;
    p.resolve(decision);
    return 'accepted';
  }

  function waitDecision(holdId, deadline, { slot, choices }) {
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (pending?.holdId === holdId) { pending = null; resolve('timeout'); }
      }, Math.max(0, deadline - now().getTime()));
      pending = { holdId, deadline, slot, choices, resolve: d => { clearTimeout(timer); resolve(d); } };
    });
  }

  // The settings that the last check went by. A release that is entered since then wakes the loop before the time it had planned
  // (src/main.mjs, nap), so the status tells that one, and a check that still waits for its turns learns when it has begun.
  let checkedBy = null;
  const opensInMs = () => {
    try { return checkedBy ? newWindowInMs(checkedBy, store.readRules(), now().getTime()) : Infinity; } catch { return Infinity; }
  };

  // The switch shows at once (2026-12-05): an off restaurant reads Off before its loop has noticed, and one
  // switched back on reads Starting until its first check.
  function status() {
    const s = store.readState();
    const r = store.readRules();
    const cooling = s.holdCooldownUntil && Date.parse(s.holdCooldownUntil) > now().getTime();
    const shown = r.enabled === false ? 'disabled' : phase === 'disabled' ? 'starting' : phase;
    const at = now().getTime();
    const early = at + opensInMs();
    const awaiting = pending
      ? { holdId: pending.holdId, slot: pending.slot, deadline: new Date(pending.deadline).toISOString(), choices: pending.choices }
      : null;
    // The hand-offs still open: not booked, not answered with [I didn't], and younger than the time [I booked it] keeps working.
    const open = [...handoffs].filter(([, x]) => !x.booked && !x.declined && at - x.at < LIMITS.handoffKeepMs)
      .map(([holdId, x]) => ({ holdId, slot: x.slot, at: new Date(x.at).toISOString() }));
    return {
      awaiting, handoffs: open,
      id: r.id ?? null, name: r.name ?? r.target.name, platform: r.platform ?? 'doordash', enabled: r.enabled !== false,
      phase: shown, testMode: r.testMode, linkOnly: r.linkOnly === true, target: r.target.name, lastTickAt: s.lastTickAt,
      nextTickAt: s.nextTickAt && early < Date.parse(s.nextTickAt) ? new Date(early).toISOString() : s.nextTickAt,
      // holding: a table is being held, from the moment the bot asks the platform for it, whatever the switch says by now.
      hold: s.hold, holding: phase === 'holding', booked: memBooked ?? s.booked, backoff: s.backoff, lastError, lastErrorAt, lastOkAt, pause: activePause(r, now()),
      holdCooldownUntil: cooling ? s.holdCooldownUntil : null,
      // Links keep coming though the login is out: said only of a restaurant that only sends links, while it watches.
      // One that may hold watches nothing then, and one off, paused or resting sends nothing.
      watchingLoggedOut: s.loggedOut === true && r.canHold === false && ['watching', 'watching_fast', 'idle'].includes(shown),
    };
  }

  // A switched-off restaurant makes no checks, so no wake-up is expected either: no "missed window" alert
  // when it is switched back on. Its loop calls this every few seconds, so the state is written only once.
  function off() {
    phase = 'disabled';
    // Switched back on, the tables still open are news, with alerts again on or off, and after a restart too
    // (2026-12-20). Written once: the records do not change again while it is off.
    announced.clear();
    saveLinks();
    loginTold = null; // the login may come back and go out again unseen meanwhile
    unreadFor.clear();
    dayLinkedAt.clear();
    if (store.readState().nextTickAt !== null) store.writeState({ nextTickAt: null });
    return { delayMs: 60_000, phase };
  }

  // Called by the dashboard's "Forget this booking" once the user has checked.
  function clearBooked() {
    memBooked = null;
    store.writeState({ booked: null });
    event('booked_reset');
  }

  async function recordBooked(record) {
    memBooked = record;
    try {
      store.writeState({ booked: record });
    } catch (err) {
      setError(`Could not save the booking record: ${err.message ?? err}`);
    }
  }

  // [I booked it] / [I didn't] after a hand-off. [I booked it] locks the restaurant like a booking, so the
  // bot never books it a second time. The entry stays until it expires: a mistaken [I didn't] can still be
  // followed by [I booked it], and a second tap changes nothing.
  async function handoffDone(holdId, booked) {
    const h = handoffs.get(holdId);
    if (!h) return 'unknown';
    if (h.booked) return booked ? 'accepted' : 'locked';
    if (!booked) {
      h.declined = true;
      event('handoff_not_booked', { holdId, slot: h.slot });
      return 'accepted';
    }
    h.booked = true;
    await recordBooked({ at: now().toISOString(), slot: h.slot, reservationId: null, via: 'manual' });
    event('booked', { slot: h.slot, reservationId: null, via: 'manual' });
    await notifier.send('manualBooked', msg.manualBooked(h.slot));
    return 'accepted';
  }

  // Resy's booking window holds no table (holdIsReal in rules.mjs).
  const holdsNothing = () => {
    try { return store.readRules().holdIsReal === false; } catch { return false; }
  };

  // Gives the held table back, and answers whether nothing is held any more. A table that was not taken back stays held until its
  // time is over, and the person hears so (sayStillHeld), after whatever else the bot says of it.
  async function safeRelease(hold) {
    try {
      await bounded(adapter.release(hold), lim.release, 'release');
      return true;
    } catch (err) {
      event('release_failed', { holdId: hold.id, error: String(err.message ?? err) });
      return holdsNothing() || hold.expiresAt?.getTime() <= now().getTime();
    }
  }
  const sayStillHeld = slot => notifier.send('released', msg.releaseFailed(slot));

  // An answer DoorDash counted tables in but the parser could not read, kept next to the screenshots so the
  // parser can be fixed from the real text. Its path, or null.
  function saveAnswer(name, text) {
    if (typeof text !== 'string') return null;
    try {
      const file = store.shotPath(`${Date.now()}-${name}.json`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    } catch {
      return null;
    }
  }

  async function safeShot(name) {
    try { return await bounded(adapter.screenshot(store.shotPath(`${Date.now()}-${name}.png`)), lim.shot, 'screenshot'); } catch { return null; }
  }

  // A doubt still worth confirming at ms: neither left from long ago nor from a clock that has gone back.
  const doubtFresh = ms => doubt !== null && ms - doubt.at >= 0 && ms - doubt.at <= LIMITS.logoutDoubtMs;

  // A session check that reads Resy's page before it has loaded the user sends 🔑 and, a minute later, 🔓 for
  // nothing, as it can right after a wake-up or a restart. So a first logout reading is only a doubt, whoever
  // made it (the session check, a hold, a slot read), and only a session check at least LIMITS.recheckMs later
  // that reads it again alerts. A real logout is told about a minute later than before. Meanwhile nothing is
  // watched or held, and no check is due at a set time (so no "missed window"), but for a restaurant on Links
  // only, which watches on.
  async function loggedOut(t = now(), source = 'session') {
    const ms = t.getTime();
    if (!store.readState().loggedOut) {
      // The doubt is not on disk: sessionCheckedAt makes a restart check the session at its first slow tick.
      store.writeState({ sessionCheckedAt: null, nextTickAt: null });
      if (!doubtFresh(ms)) {
        doubt = { at: ms, source, checked: source === 'session' };
        event('logout_suspected', { source });
        return { delayMs: LIMITS.recheckMs, phase };
      }
      if (source === 'session') doubt.checked = true;
      const wait = LIMITS.recheckMs - (ms - doubt.at);
      // A slot read or a hold that meets the wall again comes back no sooner than the doubt's reading may come: with a
      // doubt old enough to be read, a minute. A restaurant that only sends links searches while its doubt waits, and
      // its reading may just have failed, so 0 here searched again at once, over and over.
      if (source !== 'session' || wait > 0) return { delayMs: wait > 0 ? wait : LIMITS.recheckMs, phase };
    }
    doubt = null;
    loginUnclear = false;
    phase = 'logged_out';
    store.writeState({ loggedOut: true, nextTickAt: null });
    const watching = watchesWithoutLogin();
    event('logged_out', watching ? { linksOnly: true } : {});
    // Each wording has its own kind, so the notifier's half-hour mute of one cannot swallow the other when the
    // links-only setting changes while the login is out.
    // Told when the logout starts, when the wording changes, and then every LIMITS.loginRemindMs while it lasts: told at
    // every reading, it would come through the half-hour mute again and again. One the notifier did not deliver is
    // offered again at the next reading; the notifier's half-hour mute still decides when it goes out. Switching the
    // restaurant off or pausing it starts the count again: when watching resumes, one still logged out says so once
    // more. A backoff keeps the count, or each one would bring a 🔑.
    // A login that was never there is missed by nobody who only wants links, so one note tells of it, for all restaurants on the
    // platform and for good. It is written down before it goes out, since another restaurant can come here meanwhile, and is
    // offered again at the next reading when no app took it. With no app at all, the bot's window has shown it.
    const { seen, told } = store.readLogin();
    const send = () => notifier.send(watching ? 'loginLinks' : 'login', msg.login(platformLabel(), { watching, seen }));
    if (watching && !seen) {
      loginTold = { at: ms, watching, seen };
      if (!told) {
        store.writeLogin({ told: true });
        if (!await send() && notifier.names?.length !== 0) store.writeLogin({ told: false });
      }
    } else if (loginTold === null || loginTold.watching !== watching || ms - loginTold.at >= LIMITS.loginRemindMs) {
      if (await send()) loginTold = { at: ms, watching, seen };
    }
    return { delayMs: LIMITS.recheckMs, phase };
  }

  // A hold or slot read that keeps meeting a login wall the session check does not see (a 401 on the watch tab,
  // say) would loop in silence, never watching and never telling. Told once it adds up, in the words of the
  // latest: a hold's stops only the holding, a slot read's the watching.
  async function loginMismatch(ms, source) {
    mismatches.push(ms);
    while (ms - mismatches[0] > LIMITS.loginMismatchWindowMs) mismatches.shift();
    if (mismatches.length < LIMITS.loginMismatchLimit) return;
    mismatches.length = 0;
    const label = platformLabel();
    setError(`${label}'s ${source === 'list' ? 'table search' : 'booking window'} keeps asking for a login, but the login check says you are logged in`);
    event('login_mismatch', { count: LIMITS.loginMismatchLimit, source });
    await notifier.send('loginMismatch', msg.loginMismatch(label, source));
  }

  // Once the login is known to be out, a restaurant that only sends links still searches from the watch tab, which
  // needs none, so a search that keeps asking for a login stops its watching all the same.
  // Counted in a row (a search that answers ends the streak), so a restaurant checked every 20 minutes is told too;
  // under its own kind, so the mute of a real mismatch alert cannot swallow it, nor it that one; logged once a
  // streak, and sent until a chat app takes it (the notifier mutes a second try within half an hour).
  async function loginWallSearch() {
    wallStreak += 1;
    if (wallStreak < LIMITS.loginMismatchLimit) return;
    const label = platformLabel();
    setError(`${label}'s table search keeps asking for a login`);
    if (wallStreak === LIMITS.loginMismatchLimit) event('login_wall', { inARow: wallStreak });
    if (!wallTold) wallTold = Boolean(await notifier.send('loginWall', msg.loginMismatch(label, 'list', { loggedIn: false })));
  }

  async function challenge(t) {
    const state = store.readState();
    const recent = [...state.challengeTimes, t.toISOString()].filter(x => t.getTime() - Date.parse(x) < DAY_MS);
    const pauseMs = recent.length >= LIMITS.challengeLimit ? DAY_MS : LIMITS.challengePauseMs;
    const until = new Date(t.getTime() + pauseMs).toISOString();
    store.writeState({ challengeTimes: recent, backoff: { until, reason: 'challenge', step: 0 }, nextTickAt: null });
    event('challenge', { until, count24h: recent.length });
    phase = 'backoff';
    await notifier.send('challenge', msg.challenge(fmtZoned(until)));
    return { delayMs: 60_000, phase };
  }

  async function blocked(t, res) {
    const state = store.readState();
    const step = Math.min((state.backoff?.step ?? 0) + 1, 6); // 1, 2, 4, 8, 16, 30 minutes
    // Never before the site's own retry-after, plus a margin.
    const ms = Math.max(Math.min(2 ** (step - 1), 30) * 60_000, (res.retryAfterSec ?? 0) * 1000 + 5000);
    const until = new Date(t.getTime() + ms).toISOString();
    store.writeState({ backoff: { until, reason: res.status, step }, nextTickAt: null });
    event(res.status, { http: res.httpStatus, until, step });
    phase = 'backoff';
    if (step === 1) await notifier.send('blocked', msg.blocked(res.httpStatus, fmtZoned(until), platformLabel()));
    return { delayMs: Math.min(ms, 60_000), phase };
  }

  // The held table goes back, and the person hears it, as cancelled or as timed out.
  async function letGo(hold, slot, why, said = why) {
    const released = await safeRelease(hold);
    event('released', { holdId: hold.id, why, released });
    if (released) await notifier.send('released', msg.released(slot, said));
    else await sayStillHeld(slot);
  }

  // Why the bot may not book this table by itself any more, by the rules as they are now; null while it may. A check would still
  // have to look for its party size and its date, and the functions that picked the rule for the table say whether one still
  // covers it, at the price it turned out to have.
  function noLongerAuto(slot, chargeNowUsd, rules) {
    if (rules.enabled === false) return 'switched_off';
    if (activePause(rules, now())) return 'paused';
    if (rules.canHold === false) return 'links_only';
    if (!(rules.partySizes ?? [rules.partySize]).includes(slot.partySize)) return 'party_size';
    if (eveningOf(slot) > addDays(zonedParts(now()).dateStr, rules.daysAhead)) return 'days_ahead';
    return autoAllowed(modeFor(slot, rules), chargeNowUsd) ? null : 'no_rule';
  }

  // checkout: what the table costs now, and the restaurant's policy.
  async function finish(hold, slot, via, link, checkout) {
    const rules = store.readRules(); // re-read: the user may have changed them during the wait
    // A hold can take a minute and a half to open, and meanwhile the person can take back what lets the bot book by itself. A tap
    // still counts. Nobody was asked about this table, so it is not quiet afterwards: once the bot may again, it can try it at once.
    const why = via === 'auto' ? noLongerAuto(slot, checkout.chargeNowUsd, rules) : null;
    if (why) {
      await letGo(hold, slot, why, 'cancel');
      return 'wait';
    }
    if (rules.testMode) {
      let button = null;
      try { button = await bounded(adapter.findConfirm(), lim.findConfirm, 'finding the final button'); } catch { button = null; } // look, never click
      const released = await safeRelease(hold);
      event('test_stop', { holdId: hold.id, via, button, released });
      await notifier.send('testStop', msg.testStop(slot, button, released));
      if (!released) await sayStillHeld(slot);
      return 'test';
    }
    // [I booked it] may have recorded a booking while this slot waited for ✅.
    if (memBooked || store.readState().booked) {
      const released = await safeRelease(hold);
      event('confirm_skipped_booked', { holdId: hold.id, slot: brief(slot), via });
      await notifier.send('alreadyBooked', msg.alreadyBooked(slot));
      if (!released) await sayStillHeld(slot);
      return 'skipped';
    }
    let r;
    try {
      r = await bounded(adapter.confirm(hold), lim.confirm, 'confirm');
    } catch (err) {
      // The click may already have gone through: treat it as a possible booking.
      r = { ok: false, uncertain: true, reason: `confirm threw: ${err.message ?? err}` };
    }
    if (r.ok) {
      await recordBooked({ at: now().toISOString(), slot: brief(slot), reservationId: r.reservationId ?? null, via });
      event('booked', { slot: brief(slot), reservationId: r.reservationId ?? null, via });
      await notifier.send('booked', msg.booked(slot, via, platformLabel(), checkout.policyText));
      return 'booked';
    }
    if (r.uncertain) {
      // Do not release and do not navigate away: the reservation may exist. Lock until the user checks.
      const shot = await safeShot('uncertain');
      await recordBooked({ at: now().toISOString(), slot: brief(slot), reservationId: null, via, uncertain: true, reason: r.reason });
      event('booking_uncertain', { slot: brief(slot), reason: r.reason, via });
      await notifier.send('uncertain', msg.uncertain(slot, link, platformLabel()), { photo: shot, link });
      return 'uncertain';
    }
    const shot = await safeShot('confirm-failed');
    const released = await safeRelease(hold);
    event('confirm_failed', { reason: r.reason });
    await notifier.send('confirmFailed', msg.confirmFailed(slot, r.reason), { photo: shot });
    if (!released) await sayStillHeld(slot);
    return 'failed';
  }

  async function holdAndDecide(slot, decision, link) {
    const foundAt = now().getTime();
    phase = 'holding';
    const h = await bounded(adapter.hold(slot), lim.hold, 'hold');
    if (!h.ok) {
      event('hold_failed', { slot: brief(slot), reason: h.reason, detail: h.detail ?? null });
      if (h.reason === 'gone') { await notifier.send('lost', msg.lost(slot, now().getTime() - foundAt)); return 'lost'; }
      if (h.reason === 'refused') {
        // No other table is tried now: the person gets the link, and for a while the bot only sends links.
        store.writeState({ holdCooldownUntil: new Date(now().getTime() + LIMITS.holdCooldownMs).toISOString() });
        if (await notifier.send('refused', msg.refused(slot, link, platformLabel()), { link })) markLinked(slot); // it carries the link
        return 'stop';
      }
      if (h.reason === 'captcha') {
        // Never solve it; the user books by hand, and the bot only links for a while.
        store.writeState({ holdCooldownUntil: new Date(now().getTime() + LIMITS.holdCooldownMs).toISOString() });
        if (await notifier.send('captcha', msg.captcha(slot, link, platformLabel()), { link })) markLinked(slot);
        return 'stop';
      }
      if (h.reason === 'no_card') { await notifier.send('noCard', msg.noCard(slot, link), { link }); return 'stop'; }
      // 'wait': the session or the site is the problem, not the slot, so the slot is tried again as
      // soon as the bot can.
      if (h.reason === 'rate_limited') { await blocked(now(), { status: 'rate_limited', httpStatus: 429, retryAfterSec: h.retryAfterSec }); return 'wait'; }
      if (h.reason === 'logged_out') { await loggedOut(now(), 'hold'); return 'wait'; }
      if (h.reason === 'challenge') { await challenge(now()); return 'wait'; }
      if (h.reason === 'ui_changed') {
        const shot = await safeShot('ui-changed');
        await notifier.send('uiChanged', msg.uiChanged(slot, link), { photo: shot, link });
        return 'stop';
      }
      setError(`Hold error: ${h.detail ?? h.reason}`);
      await notifier.send('holdError', msg.holdError(slot, link, h.detail ?? h.reason), { link });
      return 'stop';
    }
    const hold = h.hold;
    store.writeState({ hold: { id: hold.id, slot: brief(slot), expiresAt: hold.expiresAt ? hold.expiresAt.toISOString() : null } });
    event('held', { slot: brief(slot), holdId: hold.id, expiresAt: hold.expiresAt?.toISOString() ?? null, ms: now().getTime() - foundAt });
    let co;
    try {
      co = await bounded(adapter.checkout(hold), lim.checkout, 'checkout');
    } catch (err) {
      const shot = await safeShot('checkout-failed');
      const released = await safeRelease(hold);
      event('checkout_failed', { error: String(err.message ?? err) });
      await notifier.send('uiChanged', msg.uiChanged(slot, link), { photo: shot, link });
      if (!released) await sayStillHeld(slot);
      return 'stop';
    }
    const shot = await safeShot('hold');
    if (autoAllowed(decision, co.chargeNowUsd)) return finish(hold, slot, 'auto', link, co);
    const expires = hold.expiresAt ? hold.expiresAt.getTime() : now().getTime() + LIMITS.defaultHoldMs;
    const deadline = expires - LIMITS.approvalMarginMs;
    const view = store.readRules();
    const m = approvalMessage({ hold, slot, checkout: co, deadline, now: now().getTime(), testMode: view.testMode,
      holdIsReal: view.holdIsReal !== false, handoff: view.handoff === true });
    // An approval that no chat app delivered must not count as asked: the hold would lapse unseen and
    // the table stay quiet for 30 minutes. Send it again (without the photo) while there is time; if it
    // never arrives, release the table and leave it to the next check.
    let delivered = await notifier.send('approval', m.text, { photo: shot, buttons: m.buttons });
    for (let i = 0; !delivered && i < LIMITS.approvalResends && now().getTime() < deadline - LIMITS.approvalResendMarginMs; i++) {
      await sleep(LIMITS.approvalResendGapMs);
      delivered = await notifier.send('approval', m.text, { buttons: m.buttons });
    }
    if (!delivered) {
      const released = await safeRelease(hold);
      setError(msg.approvalUnsent(notifier.names ?? []));
      event('approval_unsent', { holdId: hold.id, slot: brief(slot), released });
      if (!released) await sayStillHeld(slot);
      return 'wait';
    }
    asked.set(slotKey(slot), now().getTime());
    const d = await waitDecision(hold.id, deadline, { slot: brief(slot), choices: view.handoff === true ? ['confirm', 'manual', 'cancel'] : ['confirm', 'cancel'] });
    if (d === 'confirm') return finish(hold, slot, 'approve', link, co);
    if (d === 'manual') {
      // Nothing is held, so close the window at once and hand the user the link.
      const released = await safeRelease(hold);
      const at = now().getTime();
      for (const [id, x] of handoffs) if (at - x.at > LIMITS.handoffKeepMs) handoffs.delete(id);
      handoffs.set(hold.id, { slot: brief(slot), at });
      event('handoff', { holdId: hold.id, slot: brief(slot), released });
      await notifier.send('handoff', msg.handoff(slot, link), { buttons: handoffButtons(hold.id), link });
      return 'handoff';
    }
    await letGo(hold, slot, d);
    return 'released';
  }

  // Any browser error on the way (closed tab, navigation timeout, lost Chrome) is reported with the
  // slot's link instead of vanishing into the event log.
  async function attempt(slot, decision, link) {
    let outcome;
    try {
      outcome = await holdAndDecide(slot, decision, link);
    } catch (err) {
      const detail = String(err?.message ?? err);
      setError(`Error while holding a table: ${detail}`);
      event('attempt_error', { slot: brief(slot), error: detail });
      await notifier.send('holdError', msg.holdError(slot, link, detail), { link });
      outcome = 'stop';
    } finally {
      try { store.writeState({ hold: null }); } catch { /* reported via lastError on the next write */ }
    }
    // Whatever ended this try, apart from a slot that was already gone or a session or site problem,
    // the same slot waits 30 minutes. Otherwise a hold that keeps failing opens the booking window
    // and sends a message at every one-minute check.
    if (outcome !== 'lost' && outcome !== 'wait') asked.set(slotKey(slot), now().getTime());
    return outcome;
  }

  // After a check that answered. A link whose day the check covered (asked, wanted, its party size) and could tell
  // about was looked at; seen (a table: in the seating linked), it starts over. Not seen in a fresh reading (Resy
  // answers from a day's last reading for up to a minute), it has missed once more, and LIMITS.linkGoneMisses misses,
  // the last at least LIMITS.linkGoneMs after it was last seen, end it. A day whose times were unknown or not asked for
  // yet, or with tables the bot could not read, tells nothing about its tables; DashPass-only tables are understood, so
  // they leave nothing unknown. With alerts again off (again false), a table linked once is not news again until its date
  // has passed, gone and back included; its misses are still counted, so once switched on, a table gone meanwhile ends at
  // its next miss.
  function noteMisses(res, dates, sizes, rules, t, again) {
    const ms = t.getTime();
    const dayOf = (date, size) => `${date} ${size}`;
    const seen = new Map(); // key -> seatings seen
    const see = (key, seat = '') => seen.set(key, (seen.get(key) ?? new Set()).add(seat));
    for (const s of res.slots) see(slotKey(s), s.seatingId ?? '');
    for (const d of res.openDays) see(slotKey({ ...d, time: '*' }));
    for (const u of res.unread) see(slotKey({ ...u, time: unreadMark(u) }));
    const unsure = new Set([...res.openDays, ...res.waiting, ...res.unread.filter(u => unreadMark(u) === '?')].map(d => dayOf(d.date, d.partySize)));
    const covered = new Set(dates.filter(d => wantsDay(d, rules)).flatMap(d => sizes.map(p => dayOf(d, p))));
    const fresh = new Set(res.fresh.map(f => dayOf(f.date, f.partySize)));
    for (const [key, rec] of announced) {
      const [date, time, size] = key.split(' ');
      // A table after midnight stands under its own date or under the evening before, and the two can come in different checks. One
      // that sees it has looked at it, whichever it asked for, and only one that read both can miss it.
      const evening = eveningOf({ date, time });
      const days = [...new Set([evening, date])].map(d => dayOf(d, size));
      const sees = seen.get(key)?.has(rec.seat) === true;
      if (!days.every(d => covered.has(d)) && !(sees && evening !== date)) continue;
      if (sees) {
        Object.assign(rec, { misses: 0, seenAt: ms, lookedAt: ms });
        continue;
      }
      if (!isDayMark(time) && days.some(d => unsure.has(d))) continue;
      rec.lookedAt = ms;
      if (!days.every(d => fresh.has(d))) continue;
      rec.misses += 1;
      if (again && rec.misses >= LIMITS.linkGoneMisses && ms - rec.seenAt >= LIMITS.linkGoneMs) announced.delete(key);
    }
  }

  // Links of days gone by are forgotten, and while alerts again are on, links not looked at for LIMITS.linkStaleMs.
  function forgetStale(t, again) {
    const today = zonedParts(t).dateStr;
    for (const [key, rec] of announced) {
      if (key.slice(0, 10) < today || (again && t.getTime() - rec.lookedAt > LIMITS.linkStaleMs)) announced.delete(key);
    }
    for (const key of unreadFor.keys()) if (key.slice(0, 10) < today) unreadFor.delete(key);
    for (const date of dayLinkedAt.keys()) if (date < today) dayLinkedAt.delete(date);
  }

  // Each party size that answered tells, for every date it was asked about, whether the day is still without its times (one more
  // check in a row) or not (the counts start again). A day that waits for its turn is not one whose times are unknown, so that
  // count starts again there. A size that failed tells nothing.
  function countUnread(res, dates) {
    const keys = days => new Set(days.map(d => `${d.date} ${d.partySize}`));
    const [unknown, waiting] = [keys(res.openDays), keys(res.waiting)];
    for (const size of res.answered) {
      for (const date of dates) {
        const key = `${date} ${size}`;
        const before = unreadFor.get(key) ?? { checks: 0, unknown: 0 };
        if (unknown.has(key)) unreadFor.set(key, { checks: before.checks + 1, unknown: before.unknown + 1 });
        else if (waiting.has(key)) unreadFor.set(key, { checks: before.checks + 1, unknown: 0 });
        else unreadFor.delete(key);
      }
    }
  }

  // The calendar says open but the times are unknown: a link for the day, once while it lasts, after
  // LIMITS.dayLinkChecks checks in a row, or once it was without them for more than LIMITS.dayLinkWaits, every party size
  // due in one message (its link for the smallest), and one date at most once per LIMITS.dayLinkGapMs (2026-12-12). A day
  // link counts as given once a chat app took it. unread: the days without their times.
  async function sendDayLinks(unread) {
    const due = new Map(); // date -> party sizes due a day link
    for (const { date, partySize } of unread) {
      const { checks = 0, unknown = 0 } = unreadFor.get(`${date} ${partySize}`) ?? {};
      if (unknown < LIMITS.dayLinkChecks && checks <= LIMITS.dayLinkWaits) continue;
      if (announced.has(slotKey({ date, time: '*', partySize }))) continue;
      due.set(date, [...(due.get(date) ?? []), partySize]);
    }
    for (const [date, sizes] of due) {
      const last = dayLinkedAt.get(date);
      if (last !== undefined && now().getTime() - last < LIMITS.dayLinkGapMs) continue;
      sizes.sort((a, b) => a - b);
      event('day_open', { date, partySizes: sizes });
      const dayLink = linkFor({ date, partySize: sizes[0] });
      if (!await notifier.send('slotAlert', msg.dayOpen(date, sizes, dayLink), { link: dayLink })) continue;
      for (const partySize of sizes) markLinked({ date, time: '*', partySize });
      dayLinkedAt.set(date, now().getTime());
    }
  }

  // One listSlots per party size the restaurant watches (2026-10-22). A refusal or a lost session stops
  // the check at once; an error on one size keeps what the other sizes found. pacing, for the shared
  // DoorDash pacer (2026-10-30): fastUntil, when a fast tick's window ends, so it goes first; ownWindowAt,
  // when a slow tick's own next window opens, so another restaurant's window holds it no longer; opened, whether
  // one is open that was entered since the tick began.
  async function listEverySize(dates, sizes, rules, pacing) {
    const out = { status: 'ok', httpStatus: 200, slots: [], openDays: [], waiting: [], ms: 0, horizon: null, retryAfterSec: null, unread: [], counted: null,
      fresh: [], answered: [] };
    for (const partySize of sizes) {
      const r = await adapter.listSlots({ dates, partySize, wantDay: d => wantsDay(d, rules), ...pacing });
      if (r.status === 'ok') out.answered.push(partySize);
      out.ms += r.ms ?? 0;
      out.slots.push(...(r.slots ?? []));
      for (const u of r.unread ?? []) out.unread.push({ ...u, partySize });
      if (r.counted != null) out.counted = (out.counted ?? 0) + r.counted;
      for (const date of r.openDays ?? []) out.openDays.push({ date, partySize });
      for (const date of r.waiting ?? []) out.waiting.push({ date, partySize });
      // The dates read afresh; an adapter that reads every date at every call need not say.
      for (const date of r.fresh ?? dates) out.fresh.push({ date, partySize });
      if (r.horizon) out.horizon = r.horizon;
      if (r.status !== 'ok') {
        Object.assign(out, { status: r.status, httpStatus: r.httpStatus, retryAfterSec: r.retryAfterSec ?? null, watchTab: r.watchTab === true });
        if (r.status !== 'error') break;
      }
    }
    return out;
  }

  const linkFor = slot => {
    try { return adapter.slotLink(slot); } catch { try { return adapter.targetUrl(); } catch { return ''; } }
  };

  async function tick() {
    const t = now();
    const rules = store.readRules();
    checkedBy = rules;
    const state = store.readState();
    if (rules.enabled === false) return off();
    // A booking locks the restaurant only until its day has passed (2026-12-05). From the next day in the
    // bot's time zone on it is watched again, and the user hears so.
    const booked = memBooked ?? state.booked;
    const today = zonedParts(t).dateStr;
    const over = Boolean(booked?.slot?.date) && booked.slot.date < today;
    // A booked restaurant makes no checks and expects none, like a switched-off one: the check planned
    // before the booking is not late once it is unlocked, so no "missed window" alert.
    // An auto rule still running keeps the lock after the day: unlocked, it would book another table by
    // itself, with no 'Forget this booking' from the user first.
    if (over && !autoRulesLeft(rules, today) && !othersAutoLeft(today)) {
      memBooked = null;
      store.writeState({ booked: null, nextTickAt: null });
      state.nextTickAt = null; // this tick's own copy, read above
      event('booked_over', { slot: booked.slot });
      await notifier.send('bookedOver', msg.bookedOver(booked.slot));
    } else if (booked) {
      if (over && !booked.heldForAuto) {
        const held = { ...booked, heldForAuto: true }; // said once
        if (memBooked) memBooked = held;
        store.writeState({ booked: held });
        event('booked_held', { slot: booked.slot });
        await notifier.send('bookedHeld', msg.bookedHeld(booked.slot));
      }
      phase = 'booked';
      if (state.nextTickAt !== null) store.writeState({ nextTickAt: null });
      return { delayMs: 60_000, phase };
    }
    if (state.backoff && Date.parse(state.backoff.until) > t.getTime()) {
      phase = 'backoff';
      return { delayMs: Math.min(60_000, Date.parse(state.backoff.until) - t.getTime()), phase };
    }
    if (activePause(rules, t)) {
      phase = 'paused';
      loginTold = null; // as when switched off
      store.writeState({ lastTickAt: t.toISOString(), nextTickAt: null });
      return { delayMs: 60_000, phase };
    }

    const plan = planTick(t, rules.schedule, rules.daysAhead, rand, { allDates: rules.watchAllDates === true, slowMinMin: rules.slowMinMin });
    const sessionDue = !state.sessionCheckedAt || t.getTime() - Date.parse(state.sessionCheckedAt) > LIMITS.sessionCheckMs;
    // A doubted logout: one the session check has read waits for its second reading, also when a fast pace brings
    // the tick back sooner. One from a hold is checked at the next tick, so a session found there loses no time; one
    // from a slot read, a minute later (loggedOut sets that delay), so a lasting 401 cannot open a check tab at
    // every fast tick. One left from long ago (a sleep, a backoff, a pause) proves nothing: it is dropped and the
    // session read afresh. A challenge on its second reading leaves sessionCheckedAt fresh, and for a link-only Resy
    // restaurant the session check is the only thing that can see a logout.
    const stale = doubt !== null && !doubtFresh(t.getTime());
    if (stale) {
      event('logout_doubt_expired', { source: doubt.source });
      doubt = null;
      // Read afresh at the first check that may read it: a restaurant that only sends links reads none in a fast
      // window, and a challenge on the doubt's second reading left sessionCheckedAt fresh.
      store.writeState({ sessionCheckedAt: null });
    }
    // A restaurant that only sends links watches on through a logout, in doubt or confirmed: it needs no login for
    // that, and stopping could cost it a release. It still reads the login, to tell the user and to hear when it is
    // back, and a reading that fails costs it only that reading. Every reading waits from the last one tried: a
    // doubt's comes a minute after both, as for any restaurant and in a fast window too, since a slot read's doubt
    // left unread would bring the tick straight back; any other (a lasting logout, the routine check, a dropped
    // doubt) waits LIMITS.linkOnlyLoginRecheckMs and skips fast windows, since reading a logged-out page takes about
    // 20 s.
    const noLogin = rules.canHold === false;
    const tMs = t.getTime();
    if (!noLogin && doubt?.checked && tMs - doubt.at < LIMITS.recheckMs) return { delayMs: LIMITS.recheckMs - (tMs - doubt.at), phase };
    const sinceTry = loginReadAt === null || tMs < loginReadAt ? Infinity : tMs - loginReadAt;
    const readLogin = noLogin || loginUnclear
      ? doubt ? tMs - doubt.at >= LIMITS.recheckMs && sinceTry >= LIMITS.recheckMs
        : plan.mode !== 'fast' && (state.loggedOut || stale || sessionDue) && sinceTry >= LIMITS.linkOnlyLoginRecheckMs
      : state.loggedOut || doubt || stale || (sessionDue && plan.mode !== 'fast');
    if (readLogin) {
      loginReadAt = tMs;
      let s = null;
      try {
        s = await bounded(adapter.checkSession(), lim.session, 'session check');
      } catch (err) {
        if (!noLogin) throw err; // any other restaurant needs the login to watch, and its check fails as before
        // Logged, not set as the restaurant's error: its watching works, and the next good search would show that
        // error as over while the reading still fails. A streak is told once.
        const why = String(err?.message ?? err);
        loginReadFails += 1;
        event('session_check_failed', { error: why, inARow: loginReadFails });
        // Sent until a chat app takes it: one the notifier mutes (an earlier streak's alert within half an hour)
        // or no app delivers is tried at the next failed reading.
        if (loginReadFails >= LIMITS.loginCheckFailLimit && !loginReadTold) {
          loginReadTold = Boolean(await notifier.send('loginCheck',
            msg.loginCheckFailed(platformLabel(), loginReadFails, why.split('\n')[0])));
        }
      }
      if (s !== null) {
        loginReadFails = 0;
        loginReadTold = false;
        // An unclear page settles no doubt of a logout. The doubt goes, but the login is read once more at the next routine check,
        // not six hours later.
        store.writeState({ sessionCheckedAt: s === 'unclear' && doubt ? null : t.toISOString() });
      }
      if (s === 'ok' && !store.readLogin().seen) store.writeLogin({ seen: true });
      // A page can show neither a login nor that there is none. That is no answer, so what the bot knew stands: a login it counts on
      // is still there, and a restaurant that is logged out stays so. Nobody is told of a logout or of a login that is none. One
      // that is to hold watches on all the same, since a hold will tell.
      loginUnclear = s === 'unclear' && state.loggedOut;
      if (s === 'unclear') s = loginUnclear ? null : 'ok';
      if (s === 'logged_out') {
        const out = await loggedOut(t, 'session');
        if (!noLogin) return out;
      } else if (s === 'challenge') {
        return challenge(t);
      } else if (s !== null && state.loggedOut) {
        store.writeState({ loggedOut: false });
        const first = loginTold?.seen === false;
        loginTold = null;
        event('logged_in');
        await notifier.send('status', msg.loginOk({ watching: noLogin, first }));
      } else if (s !== null && doubt) {
        const { source } = doubt;
        doubt = null;
        event('logout_unconfirmed', { source });
        if (source !== 'session') await loginMismatch(tMs, source);
      }
    }

    if (state.nextTickAt && t.getTime() - Date.parse(state.nextTickAt) > LIMITS.lateMs) {
      const w = missedFastWindow(new Date(state.nextTickAt), t, rules.schedule);
      if (w) { event('missed_window', { window: w }); await notifier.send('missed', msg.missed(w)); }
    }

    if (plan.mode === 'idle') {
      phase = 'idle';
      // A doubt left here (a link-only restaurant's: any other returned above) is read a minute later, as below.
      const delayMs = doubt ? Math.min(plan.delayMs, LIMITS.recheckMs) : plan.delayMs;
      store.writeState({ lastTickAt: t.toISOString(), nextTickAt: new Date(t.getTime() + delayMs).toISOString() });
      return { delayMs, phase };
    }

    phase = plan.mode === 'fast' ? 'watching_fast' : 'watching';
    // A paced platform (DoorDash) sweeps a few dates per tick: a table seen early is held at once, not
    // after every date and size went through the pacer. Between chunks the pacer sets the pace; a
    // finished pass rests for the slow interval (2026-10-22).
    let dates = plan.dates;
    let delayMs = plan.delayMs;
    // The sweep moves on, and is saved for the next start, once its chunk's listing answered: a start while a chunk is
    // read (the pacer makes a listing wait minutes), or a listing that threw, reads that chunk again rather than leave
    // it for a whole sweep.
    const chunked = plan.mode === 'slow' && Boolean(rules.datesPerTick);
    if (chunked) {
      if (!sweep || sweep.day !== plan.dates[0] || sweep.next >= plan.dates.length) sweep = { day: plan.dates[0], next: 0 };
      dates = plan.dates.slice(sweep.next, sweep.next + rules.datesPerTick);
      if (sweep.next + rules.datesPerTick < plan.dates.length) delayMs = 0;
    }
    const sizes = rules.partySizes ?? [rules.partySize];
    const res = await listEverySize(dates, sizes, rules, plan.mode === 'fast'
      ? { fastUntil: t.getTime() + plan.endsInMs }
      : { fastUntil: 0, ownWindowAt: t.getTime() + plan.fastInMs, opened: () => opensInMs() === 0 });
    // Removed on the dashboard meanwhile (store.mjs forgetRestaurant): its loop ends now, and nobody wants a link or a hold any
    // more. A hold would find no rules after it was made, and nothing would let it go.
    if (store.removed?.aborted) return { delayMs: 0, phase };
    if (chunked) {
      sweep.next += rules.datesPerTick;
      try { store.writeState({ sweep }); } catch { /* disk trouble: a start reads this chunk again */ }
    }
    if (res.status === 'ok') lastOkAt = now().toISOString();
    const datesOf = days => [...new Set(days.map(d => d.date))];
    const openDates = datesOf(res.openDays);
    const waitingDates = datesOf(res.waiting);
    store.appendObservation({ at: t.toISOString(), mode: plan.mode, dates, ...(sizes.length > 1 ? { partySizes: sizes } : {}),
      status: res.status, http: res.httpStatus, ms: res.ms, slots: res.slots.map(brief), ...(res.counted != null ? { counted: res.counted } : {}),
      ...(res.horizon ? { horizon: res.horizon } : {}), ...(openDates.length ? { openDays: openDates } : {}),
      ...(waitingDates.length ? { waiting: waitingDates } : {}) });
    // The switch for every restaurant, read at every check, so a change needs no restart.
    const again = rules.alertSameTableAgain !== false;
    forgetStale(t, again);
    if (res.status === 'ok') noteMisses(res, dates, sizes, rules, t, again);
    saveLinks();

    const wanted = res.slots.filter(s => modeFor(s, rules).mode !== 'skip');
    const top = list => rankSlots(list, rules.preferredTime).slice(0, LIMITS.maxCandidates);
    // The link sent ahead of a hold says who is booking, so each try sends it, but fast watching sees the
    // same table every couple of seconds: once per 10 minutes.
    const firstSighting = s => {
      const last = linkedAt.get(slotKey(s));
      if (last !== undefined && t.getTime() - last < LIMITS.linkRealertMs) return false;
      linkedAt.set(slotKey(s), t.getTime());
      return true;
    };
    // A link alert counts as sent only once a chat app took it, so a failed one goes out again on the
    // next check.
    const alertOnce = async (s, makeText, ev, link) => {
      if (announced.has(slotKey(s))) return;
      event(...ev);
      if (await notifier.send('slotAlert', makeText(), { link })) markLinked(s);
    };
    // Tables already linked are left out before the best few are taken, so a new one is linked while older
    // ones stay open; of several seatings at one time, the first one's link goes.
    const sendLinks = async list => {
      const news = new Map();
      for (const s of list) if (!announced.has(slotKey(s)) && !news.has(slotKey(s))) news.set(slotKey(s), s);
      for (const s of top([...news.values()])) await alertOnce(s, () => msg.slotAlert(s, linkFor(s)), ['slot_alert', { slot: brief(s) }], linkFor(s));
    };
    // A table read before the check ended in a 429, a block, a challenge or a lost login is not
    // dropped: its link goes out before the bot backs off.
    // Once its login is known to be out, a restaurant that only sends links learns nothing new from a watch-tab search
    // that asks for a login: that is a failed search, and watching goes on. So is a login asked for by a watch tab of its
    // own, DoorDash's anonymous one, which never carries the account's cookies.
    const loginWall = res.status === 'logged_out' && (res.watchTab === true || (noLogin && store.readState().loggedOut === true));
    // A wall does not return, so its tables go on below, once.
    if (res.status !== 'ok' && res.status !== 'error' && !loginWall) await sendLinks(wanted);
    if (res.status === 'logged_out' && !loginWall) return loggedOut(now(), 'list');
    // From when the answer came, not when the check began: paced checks can take tens of seconds, so
    // a rest counted from the start would end before the time that the site asked for (2026-10-22).
    if (res.status === 'challenge') return challenge(now());
    if (res.status === 'blocked' || res.status === 'rate_limited') return blocked(now(), res);
    if (res.status === 'error' || loginWall) {
      setError(loginWall ? `Table search answered that a login is needed (HTTP ${res.httpStatus})` : `Table search failed (HTTP ${res.httpStatus})`);
      event('list_error', { http: res.httpStatus, ...(loginWall ? { loginWall: true } : {}) });
      if (loginWall) await loginWallSearch();
    } else if (state.backoff) {
      store.writeState({ backoff: null });
    }
    if (res.status === 'ok') {
      wallStreak = 0;
      wallTold = false;
    }

    // A slot the user was asked about stays quiet for 30 minutes, whatever the answer.
    const recentlyAsked = s => {
      const at = asked.get(slotKey(s));
      return at !== undefined && t.getTime() - at < LIMITS.askAgainMs;
    };
    const cooling = state.holdCooldownUntil && Date.parse(state.holdCooldownUntil) > t.getTime();
    // A platform the bot cannot hold on yet gets the same link-only alerts as a refusal cooldown.
    const linkOnly = cooling || rules.canHold === false;
    if (linkOnly) {
      await sendLinks(wanted);
    } else {
      for (const s of top(wanted.filter(x => !recentlyAsked(x)))) {
        let decision = modeFor(s, rules);
        if (decision.mode === 'auto' && othersBooked()) {
          event('auto_asks_other_booked', { slot: brief(s), ruleId: decision.ruleId });
          decision = { mode: 'approve', ruleId: null, maxChargeUsd: null };
        }
        const link = linkFor(s);
        if (firstSighting(s)) {
          // The link goes out now, beside the hold: the person has it at once, and can book the
          // table in their own browser if the bot cannot. The hold does not wait for the chat app.
          event('slot_found', { slot: brief(s), mode: decision.mode });
          notifier.send('slotFound', msg.slotFound(s, link,
            { auto: decision.mode === 'auto', cap: decision.maxChargeUsd, testMode: rules.testMode, holdIsReal: rules.holdIsReal !== false }), { link })
            .then(ok => { if (ok) markLinked(s); });
        }
        const outcome = await attempt(s, decision, link);
        if (outcome !== 'lost') break; // one hold per tick; a lost race tries the next candidate
      }
    }
    // DoorDash counts tables the parser could not read (the page changed): the day's link, once while it
    // lasts, so the user books by hand instead of the bot reading it as "no tables" (2026-11-10).
    // DashPass-only tables (2026-12-02) are understood: their times and a plain alert, no saved answer, and
    // only if one of those times is wanted. Neither alert goes out for a day the user does not want, and each
    // has its own link record, so one does not silence the other.
    for (const u of res.unread) {
      const { date, partySize, count, dashpass = 0, times = [], raw } = u;
      const day = { date, time: unreadMark(u), partySize };
      if (announced.has(slotKey(day)) || !wantsDay(date, rules)) continue;
      const link = linkFor({ date, partySize });
      if (day.time === '$') {
        if (times.length && times.every(time => modeFor({ date, time, partySize }, rules).mode === 'skip')) continue;
        await alertOnce(day, () => msg.dashpassOnly(date, partySize, times, count, link), ['dashpass_only', { date, partySize, count, dashpass, times, file: null }], link);
        continue;
      }
      setError(`Could not read ${count} DoorDash ${count === 1 ? 'table' : 'tables'} (${date}, for ${partySize})`);
      const file = saveAnswer(`unread-${date}-p${partySize}`, raw);
      await alertOnce(day, () => msg.slotsUnread(date, partySize, count, link), ['slots_unread', { date, partySize, count, dashpass, times, file }], link);
    }
    countUnread(res, dates);
    await sendDayLinks([...res.openDays, ...res.waiting]);
    // A hold attempt may have hit a login wall or a challenge; then no wake-up is "expected", so the
    // missed-window check must not fire when the backoff ends. A login wall the session check has yet to
    // look at is looked at within a minute, also at the end of a slow sweep.
    // A restaurant that only sends links watches on through a logout, so its next check is expected all the same. A
    // doubt raised by its own slot read returned above through loggedOut(), which expects none, as for any restaurant.
    const after = store.readState();
    const loginQuiet = !noLogin && (after.loggedOut || doubt !== null);
    const quiet = loginQuiet || (after.backoff && Date.parse(after.backoff.until) > now().getTime());
    if (doubt) delayMs = Math.min(delayMs, LIMITS.recheckMs);
    store.writeState({ lastTickAt: t.toISOString(), nextTickAt: quiet ? null : new Date(now().getTime() + delayMs).toISOString() });
    if (memBooked || after.booked) phase = 'booked';
    else if (phase === 'holding') phase = plan.mode === 'fast' ? 'watching_fast' : 'watching';
    return { delayMs, phase };
  }

  const isBooked = () => Boolean(memBooked || store.readState().booked);

  return { init, tick, off, decide, status, clearBooked, handoffDone, isBooked };
}
