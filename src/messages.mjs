import { zonedParts, addDays } from './time.mjs';
import { phaseWord, tableLabel, bookingLabel, clock12, clockRange } from './dashboard/board.mjs';

// Everything the bot says is in English; times are in the bot's time zone.
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function fmtDate(d) {
  const x = new Date(`${d}T00:00:00Z`);
  return `${WD[x.getUTCDay()]} ${x.getUTCMonth() + 1}/${x.getUTCDate()}`;
}
// What the messages call the computer the bot runs on, the file that starts the bot there and the window it then runs in. search: how
// a person opens the Table Sniper app there (scripts/app.mjs). apps: where that app is. minimized: where a minimized window is.
// copy: what to do with a text that the setup shows in its window.
export const hostFor = platform => (platform === 'darwin'
  ? { computer: 'computer', start: 'start.command', window: 'Terminal window', minimized: 'Dock', search: 'Press Command and the space bar, type table sniper and press Return.',
    apps: 'your Applications folder', copy: 'drag over it and press Command-C' }
  : { computer: 'computer', start: 'start.bat', window: 'console window', minimized: 'taskbar', search: 'Press the Windows key, type table sniper and press Enter.',
    apps: 'the Start menu', copy: 'drag over it, then right-click' });
export const HOST = hostFor(process.platform);

// 'Mon 10/26 7:30 PM', from the date and the time that a slot, a rule or a pause has. Of a booking that a person made through the link of
// a day, only the day may be known: its time, or its party size, is null then.
export const fmtWhen = (date, time) => (time ? `${fmtDate(date)} ${clock12(time)}` : fmtDate(date));
export const fmtSlot = s => `${fmtWhen(s.date, s.time)}${s.partySize ? ` · for ${s.partySize}` : ''}`;
const fmtUsd = n => `$${n.toFixed(2)}`;
export function fmtZoned(iso) {
  if (!iso) return '-';
  const p = zonedParts(new Date(iso));
  return fmtWhen(p.dateStr, p.timeStr);
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const seatingLine = text => (text ? `Seating: ${text}` : null);
const policyLine = text => (text ? `Policy: ${text.slice(0, 400)}` : null); // null when the platform gives none

// holdIsReal: false for Resy, whose booking window holds nothing. handoff: offer [📱 I'll book it]. linkButton: the person has the link of
// this table with [I booked it] under it.
export function approvalMessage({ hold, slot, checkout, deadline, now, testMode, holdIsReal = true, handoff = false, linkButton = false }) {
  const secs = Math.max(0, Math.round((deadline - now) / 1000));
  const head = holdIsReal
    ? (testMode ? '🧪 [Test mode] A table is on hold. Confirming will not make a real booking.' : '🍽 A table is on hold for you!')
    : (testMode ? '🧪 [Test mode] A table opened up. Confirming will not make a real booking.' : '🍽 A table opened up! It is not secured yet: the bot books it the moment you tap ✅.');
  const lines = [
    head,
    fmtSlot(slot),
    seatingLine(checkout.seating),
    checkout.chargeNowUsd === null ? "Charge now: the bot could not read it. Look at the price on the restaurant's page before you confirm."
      : `Charge now: ${checkout.chargeNowUsd > 0 ? fmtUsd(checkout.chargeNowUsd) : 'none'}${checkout.requireCard ? ' (a card is required as a guarantee)' : ''}`,
    policyLine(checkout.policyText),
    `⏳ Please tap within ${Math.floor(secs / 60)} min ${secs % 60} s.`,
    // The link went out when the table was found. [❌ Cancel] never locks the restaurant, so without that button a booking made through
    // the link goes through [📱] → [I booked it] on a hand-off platform.
    `If you already booked it through the link, tap ${linkButton ? '[I booked it] under that link instead' : handoff ? "[📱 I'll book it] and then [I booked it]" : '❌ Cancel'}.`,
  ].filter(Boolean);
  const row = handoff
    ? [{ label: '✅ Bot books it', action: `ok:${hold.id}` }, { label: "📱 I'll book it", action: `me:${hold.id}` }, { label: '❌ Cancel', action: `no:${hold.id}` }]
    : [{ label: '✅ Confirm', action: `ok:${hold.id}` }, { label: '❌ Cancel', action: `no:${hold.id}` }];
  return { text: lines.join('\n'), buttons: [row] };
}

// The follow-up to [📱 I'll book it]: [I booked it] locks the restaurant so the bot never books it twice.
export function handoffButtons(holdId) {
  return [[{ label: 'I booked it', action: `did:${holdId}` }, { label: "I didn't", action: `didnt:${holdId}` }]];
}

// Under an alert whose link the person books with: a table, or a day whose time or party size the alert does not know. The button says all
// of it itself, so it works after a restart too, until that day is over. Telegram takes 64 bytes, and the longest of these has 44.
export function bookedButtons(id, { date, time = null, partySize = null }) {
  return [[{ label: 'I booked it', action: `mine:${id}:${date}:${time ?? '*'}:${partySize ?? '*'}` }]];
}

// Under the answer to [I booked it]. at: when that booking was recorded, so that an old button ends no later one.
export function watchAgainButtons(id, at) {
  return [[{ label: 'Watch again', action: `again:${id}:${at}` }]];
}

export const CHANNEL_LABELS = { telegram: 'Telegram', slack: 'Slack', discord: 'Discord', ntfy: 'ntfy' };
const SITES = { DoorDash: 'doordash.com', Resy: 'resy.com' }; // what a person types to log in there
// The regular window of the bot's Chrome is where a login goes. A person may have minimized it, and one they closed comes back so
// (browser.mjs createChromeLink).
const findRegular = host => `If you don't see the regular window, look for it in the ${host.minimized}.`;

export const msg = {
  // checkout: the seating and the restaurant's policy. A rule books without the question that shows them, so the message does.
  booked: (slot, via, label = 'DoorDash', checkout = {}) => [
    `🎉 Booked! ${fmtSlot(slot)}${via === 'auto' ? ' (auto-book rule)' : ''}`,
    ...(via === 'auto' ? [seatingLine(checkout.seating), policyLine(checkout.policyText)] : []),
    `If you cannot make it, cancel it yourself on ${label}.`,
  ].filter(Boolean).join('\n'),
  // released: false when the table was not taken back, which releaseFailed then tells.
  testStop: (slot, button, released = true) => {
    const seen = !button ? 'The bot did not look for the confirm button.'
      : button.found ? `Confirm button: '${button.label}' (${button.enabled ? 'ready to tap' : 'not tappable yet'})`
        : '⚠ The confirm button was not found. Check this before going live.';
    return `🧪 Test mode stopped just before confirming: ${fmtSlot(slot)}\n${seen}${released ? '\nThe held table was released.' : ''}`;
  },
  releaseFailed: slot => `↩ Could not release the held table: ${fmtSlot(slot)}\nIt releases by itself within 5 minutes.`,
  uncertain: (slot, url, label = 'DoorDash') => `❓ The confirm button was tapped, but the result is unclear: ${fmtSlot(slot)}\nPlease check your reservations in the ${label} app: ${url}\nWatching has stopped to prevent a double booking, and it resumes after the booked date. To resume sooner, check first and then press 'Forget this booking' on the dashboard.`,
  holdError: (slot, url, detail) => `⚠ Something went wrong while holding a table (${detail}): ${fmtSlot(slot)}\nBook it yourself: ${url}`,
  released: (slot, why) => `↩ Released the held table (${why === 'cancel' ? 'cancelled' : 'timed out'}): ${fmtSlot(slot)}`,
  lost: (slot, ms) => `💨 Saw a table but lost it: ${fmtSlot(slot)} (the hold failed ${(ms / 1000).toFixed(1)} s after it was found)`,
  // watching: the restaurant only sends links, which need no login, so its watching goes on. seen: the bot has found a login
  // there before. Without one, nobody was logged out: the person never logged in, and may not want to.
  login: (label = 'DoorDash', { watching = false, seen = true, host = HOST } = {}) => {
    if (seen) {
      return watching
        ? `🔑 You were logged out of ${label}. Links keep coming, since watching needs no login; only holding a table does. Log in again in the bot's Chrome when you can, in the regular window, not the incognito one. ${findRegular(host)}`
        : `🔑 You were logged out of ${label}. Log in again in the bot's Chrome, in the regular window, not the incognito one. ${findRegular(host)} Watching restarts by itself once you are logged in.`;
    }
    const how = `type ${SITES[label]} into the address bar of the bot's Chrome, in its regular window, not the incognito one, and log in. ${findRegular(host)}`;
    return `🔑 The bot's Chrome isn't logged in to ${label}. ${watching
      ? `You don't need that for links, and they keep coming. If you want the bot to hold or book a table, ${how}`
      : `The bot needs a login to hold or book a table, and it doesn't watch this restaurant until it has one. Please ${how} Watching then starts by itself.`}`;
  },
  // first: the login was asked for and never there before, so nothing was watched before either.
  loginOk: ({ watching = false, first = false } = {}) => `🔓 Login confirmed.${watching ? '' : first ? ' Watching starts now.' : ' Watching again.'}`,
  // A restaurant that only sends links, whose login readings keep failing.
  loginCheckFailed: (label, n, detail) => `⚠ The bot could not check your ${label} login ${n} times in a row (${detail}). This restaurant only sends links, so watching goes on, but the bot cannot tell whether you are logged in.`,
  // Holds or slot reads keep meeting a login wall that the session check does not see. A hold's stops only the holding,
  // and a new login may mend it; a slot read's 401 comes from the anonymous watch tab, which a new login does not reach.
  // loggedIn false: the login check agrees the login is out.
  loginMismatch: (label = 'DoorDash', source = 'hold', { loggedIn = true, host = HOST } = {}) => (source === 'list'
    ? `⚠ ${label}'s table search keeps answering that a login is needed${loggedIn ? ', but the login check says you are logged in' : ''}. Until that changes, the bot cannot see tables at this restaurant. It keeps trying.`
    : `⚠ ${label}'s booking window keeps asking for a login, but the login check says you are logged in. Meanwhile the bot cannot hold tables and only sends links. In the bot's Chrome, in the regular window, not the incognito one, log out of your ${label} account and log in again. ${findRegular(host)}`),
  challenge: until => `🧩 A puzzle check or a block page appeared. The bot does not solve it and has stopped. It tries again at ${until}.`,
  blocked: (status, until, label = 'DoorDash') => `⛔ ${label} refused the bot's requests (HTTP ${status}). It rests until ${until} and then tries again, more slowly.`,
  missed: (w, host = HOST) => `😴 The ${host.computer} was asleep, so the ${clockRange(w.start, w.end)} fast watching was missed.`,
  chromeDown: (host = HOST) => `🔌 The bot's Chrome is closed, so nothing has been watched for over 5 minutes. Open Table Sniper on the ${host.computer} again.`,
  chromeStuck: (host = HOST) => `🔌 The bot's Chrome is open but has not connected for over 5 minutes. Close all of its windows, also the minimized ones in the ${host.minimized}, then open Table Sniper on the ${host.computer} again.`,
  loopStalled: (names, host = HOST) => `🔌 Watching ${names.join(', ')} has been stuck for over 30 minutes, so the bot is restarting. If the "started" message does not come within 2 minutes, open Table Sniper on the ${host.computer}.`,
  tickErrors: (n, detail, host = HOST) => `⚠ The bot hit ${n} errors in a row (${detail}).\nCheck that the bot's Chrome windows (the regular and the incognito one) are open. If you don't see them, look for them in the ${host.minimized}. The bot will try to reconnect.`,
  // url: null when the person has booked a table by hand meanwhile.
  confirmFailed: (slot, reason, url = null) => `⚠ Confirming failed: ${fmtSlot(slot)} (${reason}).${url ? ` Watching again.\nTry to book it yourself: ${url}` : ''}`,
  uiChanged: (slot, url) => `🛠 The page layout changed, so the bot could not go on: ${fmtSlot(slot)}\nBook it yourself: ${url}`,
  // names: the channels set up (notifier.names).
  approvalUnsent: names => (names.length
    ? `Could not send the approval request to ${names.map(n => CHANNEL_LABELS[n] ?? n).join(' or ')}`
    : 'Could not send the approval request: no alert app is set up in .env'),
  answerOnDashboard: (host = HOST) => `To answer, open the dashboard on the ${host.computer} the bot runs on.`,
  channelTest: () => 'This is a test message from table-sniper. Table alerts will arrive here.',
  // names: the channels that take commands, where the rules could have been changed.
  rulesChanged: (names = []) => `The rules changed meanwhile, from ${names.length ? `${names.map(n => CHANNEL_LABELS[n] ?? n).join(', ')} or ` : ''}another tab. The latest rules are loaded now; please make your change again.`,
  expiredTap: () => 'That table was already released.',
  crashed: (host = HOST) => `💥 The bot stopped more than 10 times in an hour, so it no longer restarts. Check its ${host.window} on the ${host.computer}.`,
  // problem: a sentence of env.mjs (settingProblem).
  badSetting: (problem, host = HOST) => `💥 The bot cannot start: ${problem}. Put that right on the ${host.computer}, then open Table Sniper again. Settings come from .env or from environment variables.`,
  // 2026-12-05: names only the restaurants switched on; the others are counted in one line.
  started: (names = [], off = 0) =>
    `▶ table-sniper started. ${names.length ? `Watching: ${names.join(', ')}` : 'No restaurant is switched on.'}${off ? `\n${msg.offCount(off)}` : ''}`,
  offCount: n => `${plural(n, 'restaurant is', 'restaurants are')} switched off and can be turned on from the dashboard.`,
  // A table that an auto-book rule wanted, and whose try the site has put off. tellBySwitch is for an app without buttons.
  notYet: (slot, url) => `⚠ The bot could not book it just now: ${fmtSlot(slot)}\nBook it yourself: ${url}\nThe bot tries again as soon as it can. Once you've booked it yourself, tell the bot, or it may book a second table.`,
  tellBySwitch: () => 'To tell it, turn this restaurant off on the dashboard.',
  refused: (slot, url, label = 'DoorDash') => `🚨 A table opened up, but ${label} refused the bot's hold: ${fmtSlot(slot)}\nTry to book it yourself now: ${url}\nFor the next 30 minutes the bot only sends links when tables open up.`,
  slotAlert: (slot, url) => `🍽 Table open: ${fmtSlot(slot)}\nBook it: ${url}`,
  // A line below an alert whose link the bot made itself.
  orItsPage: url => `If that link does not open the table, you can pick it on the restaurant's page: ${url}`,
  // The calendar says the date is open, but the times could not be read. partySizes: one or several, all in one message
  // for the day.
  dayOpen: (date, partySizes, url, { unanswered = false } = {}) => {
    const sizes = [].concat(partySizes);
    const forWhom = sizes.length > 1 ? `${sizes.slice(0, -1).join(', ')} or ${sizes.at(-1)}` : `${sizes[0]}`;
    return `🍽 A table for ${forWhom} is open on ${fmtDate(date)}. The bot couldn't read the times, so pick one on the page.\nCheck it: ${url}${
      unanswered ? '\nIf no times show up there, turn off Wi-Fi on your phone and open the link again.' : ''}`;
  },
  dashpassOnly: (date, partySize, times, count, url) =>
    `🍽 Table open: ${fmtDate(date)}${times.length ? ` ${times.map(t => clock12(t)).join(', ')}` : ''} · for ${partySize} (${plural(count, 'table', 'tables')}, DashPass members only). If you have DashPass, book it in the app now.\nCheck it: ${url}`,
  slotsUnread: (date, partySize, count, url) =>
    `👀 DoorDash shows ${plural(count, 'table', 'tables')} for ${partySize} on ${fmtDate(date)}, but the bot could not read ${count === 1 ? 'it' : 'them'}. Please check yourself.\nCheck it: ${url}`,
  // Sent the moment the bot starts holding a slot, with the link, so that the person can book it in their own browser
  // if the bot cannot. The wording says who is doing what, to avoid double bookings.
  slotFound: (slot, url, { auto = false, cap = null, testMode = false, holdIsReal = true } = {}) => {
    const head = `${testMode ? '🧪 [Test mode] ' : ''}🍽 Table open: ${fmtSlot(slot)}`;
    if (testMode) return `${head}\nThe bot is in test mode and stops just before confirming. To book it for real, use this link yourself: ${url}`;
    if (auto) {
      const capNote = cap === null ? '' : ` If the charge now is over $${cap}, it asks you first.`;
      return `${head}\n🤖 An auto-book rule applies, so the bot is booking it right now. Do not book it yourself; you will hear at once if it fails.${capNote}\n(The link, in case it fails: ${url})`;
    }
    if (!holdIsReal) {
      return `${head}\nThe bot is opening the booking window (5–10 s). A [✅ Bot books it] message follows shortly.\nTo book it yourself without waiting, use this link, and then do not tap ✅: ${url}`;
    }
    return `${head}\nThe bot is holding it now (10–20 s). If it gets the hold, a separate [Confirm] message follows.\nIf the bot cannot book it, this link opens the table in your own browser: ${url}\nDo not book it in both places.`;
  },
  handoff: (slot, url) => `📱 Please book it yourself: ${fmtSlot(slot)}\n${url}\nThe bot closes its booking window and keeps watching. Once you have booked, tap [I booked it] so the bot does not book it again.`,
  // 2026-12-05: a booking locks its restaurant only until its day has passed.
  bookedOver: slot => `🔓 The booking date ${fmtWhen(slot.date, slot.time)} has passed, so watching resumes.`,
  bookedHeld: slot => `🔒 The booking date ${fmtWhen(slot.date, slot.time)} has passed, but an auto-book rule is still running, so the bot keeps resting rather than booking again by itself. To watch again, press 'Forget this booking' on the dashboard.`,
  // The answer to [I booked it], with [Watch again] under it. An app without buttons gets undoOnDashboard in its place.
  manualBooked: slot => `🔒 Recorded: you booked ${fmtWhen(slot.date, slot.time)} yourself.\nYou won't get any more links for this restaurant until that day is over.`,
  undoOnDashboard: () => "To resume sooner, press 'Forget this booking' on the dashboard.",
  // on: whether the restaurant is switched on.
  watchAgain: (slot, { on = true } = {}) => `🔓 ${fmtWhen(slot.date, slot.time)} no longer counts as booked, so ${
    on ? 'watching resumes.' : 'the bot watches this restaurant again once you turn it on from the dashboard.'}`,
  captcha: (slot, url, label = 'Resy') => `🧩 ${label} put a robot check on booking this restaurant. The bot does not solve it: ${fmtSlot(slot)}\nBook it yourself: ${url}\nFor the next 30 minutes the bot only sends links when tables open up.`,
  alreadyBooked: slot => `⚠ Not confirmed, because a booking is already recorded: ${fmtSlot(slot)}`,
  noCard: (slot, url) => `💳 Resy has no card on file, so the bot cannot book: ${fmtSlot(slot)}\nBook it yourself: ${url}\nAdd a card in the Resy app under Account → Payment Methods.`,
};

// A restaurant's status in the chat, in the words of the dashboard.
export function statusText(s) {
  return [
    `📋 ${s.target} booking bot`,
    `Status: ${phaseWord(s)}`,
    `Test mode: ${s.testMode ? 'on' : 'off'}`,
    s.linkOnly ? 'Booking: links only when a table opens (you book it yourself)' : null,
    s.watchingLoggedOut ? 'Login: not logged in (links keep coming)' : null,
    `Last check: ${fmtZoned(s.lastTickAt)}`,
    s.nextTickAt ? `Next check: ${fmtZoned(s.nextTickAt)}` : null,
    s.hold ? `${tableLabel(s)}: ${fmtWhen(s.hold.slot.date, s.hold.slot.time)} (until ${fmtZoned(s.hold.expiresAt)})` : null,
    s.booked ? `${bookingLabel(s)}: ${fmtWhen(s.booked.slot.date, s.booked.slot.time)}` : null,
    s.pause ? `Paused: ${s.pause.to ? `until ${fmtWhen(...s.pause.to.split('T'))}` : 'until you resume'}` : null,
    s.backoff ? `Backing off: until ${fmtZoned(s.backoff.until)} (${s.backoff.reason})` : null,
    s.holdCooldownUntil ? `Hold cooldown: until ${fmtZoned(s.holdCooldownUntil)} (links only when a table opens)` : null,
    s.lastError ? `Last error: ${s.lastError}${s.lastErrorAt ? `, ${fmtZoned(s.lastErrorAt)}` : ''}${s.lastErrorAt && s.lastOkAt > s.lastErrorAt ? ' (working again since)' : ''}` : null,
  ].filter(Boolean).join('\n');
}

// The menu: rows of commands. A channel shows the label and, where it has commands (Discord), registers the name.
export const MENU = [
  [
    { label: 'Status', name: 'status', description: 'What each restaurant is doing now' },
    { label: 'Pause', name: 'pause', description: 'Pause every restaurant for a while' },
    { label: 'Resume', name: 'resume', description: 'End the pause and watch again' },
  ],
  [{ label: 'Add auto-book', name: 'add-auto-book', description: 'Let the bot book one date without asking' }],
];

// A button is { label, action }; action is the callback data. Buttons travel as rows.
export function pauseButtons() {
  return [
    [{ label: '1 hour', action: 'pause:1h' }],
    [{ label: 'Until 7 AM', action: 'pause:7am' }],
    [{ label: 'Until I resume', action: 'pause:inf' }],
  ];
}

export function restaurantPickerButtons(restaurants) {
  return restaurants.map(x => [{ label: x.name, action: `auto:r:${x.id}` }]);
}

export function datePickerButtons(today, daysAhead, rid) {
  const buttons = Array.from({ length: daysAhead + 1 }, (_, i) => {
    const d = addDays(today, i);
    return { label: fmtDate(d), action: `auto:d:${rid}:${d}` };
  });
  const rows = [];
  for (let i = 0; i < buttons.length; i += 4) rows.push(buttons.slice(i, i + 4));
  return rows;
}

export function timePickerButtons(date, rid) {
  return [[
    { label: 'All day', action: `auto:t:${rid}:${date}:all` },
    { label: 'Evening 6–9 PM', action: `auto:t:${rid}:${date}:eve` },
  ]];
}

// The answer to [Confirm] / [Cancel] / [I'll book it]: the decision's words, or the expired line.
export function decideReply(decision, result) {
  return result === 'accepted'
    ? { confirm: 'Confirming now.', cancel: 'The bot lets this table go and keeps watching.', manual: 'Sending you the link to book it yourself.' }[decision]
    : msg.expiredTap();
}

// The answer to [I booked it] / [I didn't], in the order the checks have always run.
export function handoffReply(booked, result) {
  if (result === 'locked') {
    return booked ? "Nothing changed, because the bot has already recorded a booking of its own for this restaurant. If you don't have that reservation, press 'Forget this booking' on the dashboard first."
      : "A booking is still recorded for this restaurant. To start watching again, tap [Watch again] under the bot's answer, or press 'Forget this booking' on the dashboard.";
  }
  if (result === 'over') return 'That day is over, so nothing was recorded.';
  if (!booked) return 'Got it. The bot keeps watching.';
  return result === 'accepted' ? 'Recorded as booked.'
    : 'Nothing was recorded: the bot restarted, or this button is old. If you booked it yourself, tap [I booked it] under the link of that table, or switch the restaurant off on the dashboard.';
}

// The answer to [I booked it] under the link of a table. Its button names the restaurant, which may have left the list since.
export function mineReply(result) {
  return result === 'unknown' ? 'Nothing was recorded, because this restaurant is no longer on the list.' : handoffReply(true, result);
}

// The answer to [Watch again] under the message of a booking made by hand.
export function watchAgainReply(result) {
  return { accepted: 'It no longer counts as booked.', none: 'No booking is recorded for this restaurant any more.',
    other: 'Nothing changed, because this button belongs to an earlier booking.', unknown: 'This restaurant is no longer on the list.' }[result];
}
