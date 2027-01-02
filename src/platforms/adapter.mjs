/**
 * The contract every platform adapter implements. Each platform is a file in this folder with the same methods, and
 * another one would be another file.
 *
 * @typedef {{ date: string, time: string, partySize: number, storeId: string, seatingId: string, url: string, viaButton?: true, day?: string }} Slot
 *   viaButton: the site gave no link for this table, only a button, and the url is the bot's own. Such a table is not held.
 *   day: the date whose list shows this table, where that is another one (Resy lists a table after midnight under the evening before).
 * @typedef {{ id: string, expiresAt: Date|null, slot: Slot, raw?: object }} Hold
 * @typedef {{ chargeNowUsd: number|null, requireCard: boolean, seating: string, policyText: string, dashpassExclusive: boolean }} Checkout
 *   chargeNowUsd: null when the price could not be read (money.mjs); priceSeen then says what was there, for the log.
 * @typedef {'ok'|'logged_out'|'challenge'|'blocked'|'rate_limited'|'error'} FetchStatus
 *
 * @typedef {object} Adapter
 * @property {(q: {dates: string[], partySize: number}) => Promise<{status: FetchStatus, httpStatus: number, slots: Slot[], ms: number, retryAfterSec?: number|null}>} listSlots
 * @property {(slot: Slot) => Promise<{ok: true, hold: Hold} | {ok: false, reason: 'gone'|'refused'|'logged_out'|'challenge'|'ui_changed'|'error', detail?: string}>} hold
 *   'refused' = the platform refused the hold (DoorDash: 403 RESERVATION_HOLD_FAILED).
 * @property {(slot: Slot) => string} slotLink  absolute link a person can open to book that slot by hand
 * @property {(hold: Hold) => Promise<Checkout>} checkout
 * @property {(file: string) => Promise<string|null>} screenshot
 * @property {(hold: Hold) => Promise<{ok: true, reservationId: string} | {ok: false, reason: string}>} confirm
 * @property {(hold: Hold, how?: {booked?: boolean}) => Promise<void>} release  throws while the table may still be held
 *   booked = the person has just booked a table by hand, maybe this one, so an earlier reading of its day no longer counts.
 * @property {() => Promise<'ok'|'logged_out'|'challenge'|'unclear'>} checkSession  'unclear' = the page shows neither a login nor that there is none
 * @property {() => string} targetUrl
 * @property {() => Promise<{found: boolean, label: string|null, enabled: boolean}>} findConfirm  locate the final button, never click
 *
 * listSlots may also answer fresh: string[], the dates it read now (Resy answers the others from their last
 * reading); without it, every asked date counts as read now. Only those dates tell that a linked table is gone, or that a table the
 * person knows of is still there to be held.
 * openDays: string[], the dates that are open but whose times it could not read, which the machine tells the person after a
 * few checks. unanswered: string[], those of them that the site gave no answer about while it gives none about any date, which the
 * machine tells at once. waiting: string[], those that are open and have yet to be read, which nobody hears of until then, unless
 * that takes too long.
 * A listSlots that waits for its turns (DoorDash) is also given onAnswer({ date, slots, unread }), to call as soon as a date has
 * answered, and signal, which aborts once nobody needs the dates that still wait. It answers with unasked: string[], the dates it
 * never asked for, because of that or because the restaurant's own release window began. Nothing is known of those.
 * hold() may also fail with 'rate_limited' (back off) or 'error' (stop the tick).
 * A 'rate_limited' answer from either call carries retryAfterSec when the site sent Retry-After;
 * the machine never retries before it.
 * confirm() fails as { ok: false, uncertain, reason }: uncertain=true means a booking may exist.
 */

const DEFAULTS = {
  listSlots: { status: 'ok', httpStatus: 200, slots: [], ms: 5 },
  hold: { ok: false, reason: 'gone' },
  checkout: { chargeNowUsd: 0, requireCard: true, seating: 'Dining Room', policyText: '', dashpassExclusive: false },
  screenshot: null,
  findConfirm: { found: true, label: 'Reserve', enabled: true },
  confirm: { ok: true, reservationId: 'res-1' },
  release: undefined,
  checkSession: 'ok',
};

/** Scriptable fake: plan[method] is a value, a function, or a list consumed in order (the last item repeats). */
export function createFakeAdapter(plan = {}) {
  const calls = [];
  const fake = {
    calls,
    targetUrl: () => 'https://www.doordash.com/reservations/r/theeightysix',
    slotLink: slot => `https://www.doordash.com${slot.url ?? ''}`,
  };
  for (const name of Object.keys(DEFAULTS)) {
    fake[name] = async (...args) => {
      calls.push([name, ...args]);
      let v = name in plan ? plan[name] : DEFAULTS[name];
      if (Array.isArray(v)) v = v.length > 1 ? v.shift() : v[0];
      return typeof v === 'function' ? v(...args) : v;
    };
  }
  return fake;
}
