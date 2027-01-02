import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvalMessage, handoffButtons, fmtDate, fmtSlot, statusText, datePickerButtons, timePickerButtons, pauseButtons, restaurantPickerButtons, decideReply, handoffReply, MENU, fmtZoned, hostFor } from '../src/messages.mjs';
import { setTimeZone, DEFAULT_TIME_ZONE } from '../src/time.mjs';

test('fmtDate shows the weekday and M/D', () => {
  assert.equal(fmtDate('2026-10-26'), 'Mon 10/26');
});

test('approvalMessage shows slot, charge, policy, countdown and buttons bound to the hold id', () => {
  const m = approvalMessage({
    hold: { id: 'h-1' }, slot: { date: '2026-10-26', time: '19:00', partySize: 2 },
    checkout: { chargeNowUsd: 0, requireCard: true, seating: 'Dining Room', policyText: '$50 pp no-show fee' },
    deadline: 1_125_000, now: 1_000_000, testMode: false,
  });
  assert.match(m.text, /Mon 10\/26 7:00 PM · for 2/);
  assert.match(m.text, /Charge now: none \(a card is required as a guarantee\)/);
  assert.match(m.text, /\$50 pp no-show fee/);
  assert.match(m.text, /2 min 5 s/);
  assert.deepEqual(m.buttons[0].map(b => b.action), ['ok:h-1', 'no:h-1']);
});

test('approvalMessage flags test mode and shows a charged amount', () => {
  const m = approvalMessage({
    hold: { id: 'h' }, slot: { date: '2026-10-26', time: '19:00', partySize: 2 },
    checkout: { chargeNowUsd: 150, requireCard: false, seating: '', policyText: '' },
    deadline: 60_000, now: 0, testMode: true,
  });
  assert.match(m.text, /Test mode/);
  assert.match(m.text, /\$150\.00/);
});

test('the date picker offers today..+daysAhead for one restaurant, four per row, within the 64-byte callback limit', () => {
  const k = datePickerButtons('2026-10-12', 14, 'eightysix');
  const all = k.flat();
  assert.equal(all.length, 15);
  assert.equal(all[0].action, 'auto:d:eightysix:2026-10-12');
  assert.ok(k.every(row => row.length <= 4));
  const longest = datePickerButtons('2026-10-12', 45, 'a'.repeat(20)).flat();
  assert.ok(longest.every(b => Buffer.byteLength(b.action) <= 64));
});

test('restaurant picker, time picker, pause keyboard and menu carry their labels and actions', () => {
  const r = restaurantPickerButtons([{ id: 'eightysix', name: 'The Eighty Six' }, { id: 'carbone', name: 'Carbone' }]);
  assert.deepEqual(r.flat().map(b => [b.label, b.action]), [['The Eighty Six', 'auto:r:eightysix'], ['Carbone', 'auto:r:carbone']]);
  assert.deepEqual(timePickerButtons('2026-10-24', 'carbone').flat().map(b => b.action),
    ['auto:t:carbone:2026-10-24:all', 'auto:t:carbone:2026-10-24:eve']);
  assert.deepEqual(timePickerButtons('2026-10-24', 'carbone').flat().map(b => b.label), ['All day', 'Evening 6–9 PM']);
  assert.deepEqual(pauseButtons().flat().map(b => [b.label, b.action]), [['1 hour', 'pause:1h'], ['Until 7 AM', 'pause:7am'], ['Until I resume', 'pause:inf']]);
  assert.deepEqual(MENU.flat().map(c => c.label), ['Status', 'Pause', 'Resume', 'Add auto-book']);
  assert.deepEqual(MENU.flat().map(c => c.name), ['status', 'pause', 'resume', 'add-auto-book']);
  for (const c of MENU.flat()) {
    assert.match(c.name, /^[a-z-]{1,32}$/);
    assert.ok(c.description.length >= 1 && c.description.length <= 100);
  }
});

test('statusText summarises the bot in English with ET times', () => {
  const t = statusText({ phase: 'watching', testMode: true, target: 'The Eighty Six', lastTickAt: '2026-10-12T13:00:00.000Z',
    nextTickAt: null, hold: null, booked: null, backoff: null, lastError: null, pause: null });
  assert.match(t, /The Eighty Six/);
  assert.match(t, /Status: Watching/);
  assert.match(t, /Test mode: on/);
  assert.match(t, /Mon 10\/12 9:00 AM/);
});

// A restaurant can be set to links only: the bot watches there, and the user books.
test('statusText says when a restaurant only sends links', () => {
  const s = { phase: 'watching', testMode: false, target: 'The Eighty Six', lastTickAt: null, nextTickAt: null, hold: null, booked: null, backoff: null, lastError: null, pause: null };
  assert.match(statusText({ ...s, linkOnly: true }), /Booking: links only/);
  assert.doesNotMatch(statusText(s), /links only/);
});

// A link-only restaurant watches on through a lapsed login, so its status says both. The machine decides
// when that is true: only links, and watching.
test('statusText says when a restaurant watches on while its login is out', () => {
  const s = { phase: 'watching', testMode: false, target: 'Carbone', linkOnly: true, watchingLoggedOut: true, lastTickAt: null,
    nextTickAt: null, hold: null, booked: null, backoff: null, lastError: null, pause: null };
  assert.match(statusText(s), /^Login: not logged in \(links keep coming\)$/m);
  assert.doesNotMatch(statusText({ ...s, watchingLoggedOut: false }), /^Login:/m);
});

test('the logout alert of a restaurant that watches without the login says the links keep coming', () => {
  assert.match(msgs.login('Resy', { watching: true }), /^🔑 You were logged out of Resy\. Links keep coming/);
  assert.doesNotMatch(msgs.login('Resy', { watching: true }), /Watching restarts/);
  assert.match(msgs.login('Resy'), /Watching restarts by itself once you are logged in\.$/);
  assert.equal(msgs.loginOk({ watching: true }), '🔓 Login confirmed.');
  assert.equal(msgs.loginOk(), '🔓 Login confirmed. Watching again.');
});

// Someone who never logged in was not logged out either, and for links needs no login.
test('where no login was ever seen, the alert says that nobody is logged in, what that is needed for and where to type', () => {
  const how = site => `type ${site} into the address bar of the bot's Chrome, in its regular window, not the incognito one, and log in. If you don't see the regular window, look for it in the Dock.`;
  const host = hostFor('darwin');
  for (const [label, site] of [['Resy', 'resy.com'], ['DoorDash', 'doordash.com']]) {
    assert.equal(msgs.login(label, { watching: true, seen: false, host }), `🔑 The bot's Chrome isn't logged in to ${label}. You don't need that for links, and they keep coming. If you want the bot to hold or book a table, ${how(site)}`);
    assert.equal(msgs.login(label, { seen: false, host }), `🔑 The bot's Chrome isn't logged in to ${label}. The bot needs a login to hold or book a table, and it doesn't watch this restaurant until it has one. Please ${how(site)} Watching then starts by itself.`);
  }
  assert.equal(msgs.loginOk({ first: true }), '🔓 Login confirmed. Watching starts now.');
  assert.equal(msgs.loginOk({ first: true, watching: true }), '🔓 Login confirmed.');
});

// A refused hold and link-only alerts both carry the slot and a direct link.
import { msg as msgs } from '../src/messages.mjs';

test('refused and slot alerts carry the slot and the direct link', () => {
  const s = { date: '2026-10-26', time: '19:00', partySize: 2 };
  assert.match(msgs.refused(s, 'https://x/y'), /refused/);
  assert.match(msgs.refused(s, 'https://x/y'), /https:\/\/x\/y/);
  assert.match(msgs.slotAlert(s, 'https://x/y'), /Mon 10\/26 7:00 PM · for 2[\s\S]*https:\/\/x\/y/);
});

// Resy holds nothing, and a booking whose result the bot could not read may be none: the chat says what the dashboard says.
test('statusText never says that a Resy table is held, nor that a booking the bot is not sure of is booked', () => {
  const slot = { date: '2026-12-26', time: '19:30', partySize: 2 };
  const said = more => statusText({ platform: 'resy', phase: 'holding', testMode: false, target: 'Carbone', lastTickAt: null, nextTickAt: null, awaiting: null,
    hold: { id: 'h1', slot, expiresAt: '2026-12-21T15:05:00Z' }, booked: null, backoff: null, lastError: null, pause: null, ...more })
    .split('\n').filter(l => /^(Status|Held table|Booking window|Booked|Check booking): /.test(l));
  const awaiting = { holdId: 'h1', slot, deadline: '2026-12-21T15:04:40Z', choices: ['confirm', 'cancel'] };
  const until = 'Sat 12/26 7:30 PM (until Mon 12/21 10:05 AM)';
  assert.deepEqual(said({}), ['Status: Working on it', `Booking window: ${until}`]);
  assert.deepEqual(said({ awaiting }), ['Status: Waiting', `Booking window: ${until}`]);
  for (const more of [{}, { awaiting }]) assert.deepEqual(said({ ...more, platform: 'doordash' }), ['Status: Holding a table', `Held table: ${until}`]);
  const booked = { at: '2026-12-20T15:00:00Z', slot, reservationId: null, via: 'auto' };
  assert.deepEqual(said({ hold: null, phase: 'booked', booked }), ['Status: Booked', 'Booked: Sat 12/26 7:30 PM']);
  assert.deepEqual(said({ hold: null, phase: 'booked', booked: { ...booked, uncertain: true } }), ['Status: Check booking', 'Check booking: Sat 12/26 7:30 PM']);
  assert.deepEqual(said({ hold: null, phase: 'disabled', booked: { ...booked, uncertain: true } }), ['Status: Off', 'Check booking: Sat 12/26 7:30 PM']);
});

test('statusText says when holds are cooling down after a refusal', () => {
  const t = statusText({ phase: 'watching', testMode: false, target: 'The Eighty Six', lastTickAt: null, nextTickAt: null,
    hold: null, booked: null, backoff: null, lastError: null, pause: null, holdCooldownUntil: '2026-10-12T16:30:00.000Z' });
  assert.match(t, /Hold cooldown: until Mon 10\/12 12:30 PM/);
});

// These alerts say what happened and what to do.
test('uncertain, holdError, releaseFailed and testStop messages say what to do', () => {
  const s = { date: '2026-10-26', time: '19:00', partySize: 2 };
  assert.match(msgs.uncertain(s, 'https://x/y'), /result is unclear[\s\S]*https:\/\/x\/y[\s\S]*'Forget this booking'/);
  assert.match(msgs.holdError(s, 'https://x/y', 'HTTP 503'), /HTTP 503[\s\S]*https:\/\/x\/y/);
  assert.match(msgs.releaseFailed(s), /Could not release/);
  assert.match(msgs.testStop(s, { found: true, label: 'Reserve', enabled: true }), /'Reserve'[\s\S]*ready to tap/);
  assert.match(msgs.testStop(s, { found: false, label: null, enabled: false }), /was not found/);
  assert.match(msgs.testStop(s, null), /The bot did not look for the confirm button\./); // "not checked" read as a tick box
  assert.match(msgs.testStop(s, null), /\nThe held table was released\.$/);
  assert.equal(msgs.testStop(s, null, false), msgs.testStop(s, null).replace('\nThe held table was released.', '')); // releaseFailed says the rest
});

test('link messages count their tables in words that agree', () => {
  assert.match(msgs.slotsUnread('2026-10-26', 2, 1, 'u'), /DoorDash shows 1 table for 2 on Mon 10\/26, but the bot could not read it\./);
  assert.match(msgs.slotsUnread('2026-10-26', 2, 3, 'u'), /3 tables for 2 on Mon 10\/26, but the bot could not read them\./);
  assert.match(msgs.dashpassOnly('2026-10-26', 2, ['21:15'], 1, 'u'), /Mon 10\/26 9:15 PM · for 2 \(1 table, DashPass members only\)/);
  assert.match(msgs.dashpassOnly('2026-10-26', 2, ['20:45', '21:00'], 2, 'u'), /Mon 10\/26 8:45 PM, 9:00 PM · for 2 \(2 tables, DashPass members only\)/);
});

// The approval an auto rule falls back to is [✅ Confirm] on DoorDash but [✅ Bot books it] on Resy.
test('an auto rule\'s charge cap is explained without naming a button', () => {
  const text = msgs.slotFound({ date: '2026-10-26', time: '19:00', partySize: 2 }, 'u', { auto: true, cap: 50 });
  assert.match(text, /If the charge now is over \$50, it asks you first\./);
});

// The bot runs two windows; the login alert must name the right one. Someone who sees no such window has minimized it, or closed it:
// the bot opens a closed one again minimized (2026-12-27).
test('the login alert names the normal (not incognito) bot window, and where to look for it when it is minimized', () => {
  for (const [platform, place] of [['darwin', 'Dock'], ['win32', 'taskbar']]) {
    for (const watching of [false, true]) {
      const text = msgs.login('Resy', { watching, host: hostFor(platform) });
      assert.ok(text.includes(`regular window, not the incognito one. If you don't see the regular window, look for it in the ${place}.`), text);
    }
  }
});

// When holds or slot reads keep meeting a login wall that the session check does not see, each says what has stopped.
// Holds stop but links go on, and logging in again may help there; a slot read's 401 comes from the anonymous watch tab,
// where logging in again changes nothing, so it is not suggested.
test('the login mismatch alert for holds says only holding has stopped and sends the user to the normal window', () => {
  const text = msgs.loginMismatch('Resy', 'hold', { host: hostFor('darwin') });
  assert.match(text, /Resy's booking window/);
  assert.match(text, /says you are logged in/);
  assert.match(text, /only sends links/);
  assert.match(text, /regular window, not the incognito one, log out of your Resy account and log in again\. If you don't see the regular window, look for it in the Dock\.$/);
  assert.doesNotMatch(text, /table search|cannot see tables/);
});

test('the login mismatch alert for slot reads says watching has stopped and asks for no new login', () => {
  const text = msgs.loginMismatch('DoorDash', 'list');
  assert.match(text, /DoorDash's table search/);
  assert.match(text, /says you are logged in/);
  assert.match(text, /cannot see tables/);
  assert.doesNotMatch(text, /booking window|log in again/);
});

// The login check agrees the login is out, so the alert does not say it disagrees.
test('the login wall alert of a search while logged out does not say the login check finds you logged in', () => {
  const text = msgs.loginMismatch('DoorDash', 'list', { loggedIn: false });
  assert.equal(text, "⚠ DoorDash's table search keeps answering that a login is needed. Until that changes, the bot cannot see tables at this restaurant. It keeps trying.");
});

// The link of the table goes out ahead of the question, so somebody may have booked through it. Under that link is [I booked it], which stops
// the links too. Where no button is there, the question has the next best: [❌ Cancel] never locks the restaurant, and [📱 I'll book it] leads to
// an [I booked it] of its own.
test('the question ends with what to tap for a person who has booked through the link already', () => {
  const last = options => approvalMessage({
    hold: { id: 'h' }, slot: { date: '2026-10-26', time: '19:00', partySize: 2 },
    checkout: { chargeNowUsd: 0, requireCard: false, seating: '', policyText: '' },
    deadline: 60_000, now: 0, testMode: false, ...options,
  }).text.split('\n').at(-1);
  const resy = { holdIsReal: false, handoff: true };
  for (const platform of [{}, resy]) assert.equal(last({ ...platform, linkButton: true }), 'If you already booked it through the link, tap [I booked it] under that link instead.');
  assert.equal(last({}), 'If you already booked it through the link, tap ❌ Cancel.');
  assert.equal(last(resy), "If you already booked it through the link, tap [📱 I'll book it] and then [I booked it].");
});

// Alerts name the platform, DoorDash when they are told none.
test('platform-specific alerts name the platform', () => {
  const s = { date: '2026-10-26', time: '19:00', partySize: 2 };
  assert.match(msgs.login('Resy'), /logged out of Resy/);
  assert.match(msgs.blocked(429, 'Mon 10/26 10:00 AM', 'Resy'), /Resy refused the bot's requests \(HTTP 429\)/);
  assert.match(msgs.booked(s, 'approve', 'Resy'), /cancel it yourself on Resy/);
  assert.match(msgs.uncertain(s, 'https://x', 'Resy'), /reservations in the Resy app/);
  assert.match(msgs.refused(s, 'https://x', 'Resy'), /Resy refused the bot's hold/);
  assert.match(msgs.login(), /logged out of DoorDash/);
});

test('a switched-off restaurant shows as Off, and the start message lists the restaurants', () => {
  const t = statusText({ phase: 'disabled', testMode: false, target: 'Carbone', lastTickAt: null, nextTickAt: null,
    hold: null, booked: null, backoff: null, lastError: null, pause: null });
  assert.match(t, /Status: Off/);
  assert.match(statusText({ phase: 'removed', testMode: false, target: 'carbone', lastTickAt: null, nextTickAt: null,
    hold: null, booked: null, backoff: null, lastError: null, pause: null }), /Status: Removed from the list$/m);
  assert.match(msgs.started(['The Eighty Six', 'Carbone']), /The Eighty Six, Carbone/);
});

// The list can be long, so the start message names only the restaurants switched on.
test('the start message names the restaurants switched on and counts the rest in one line', () => {
  assert.equal(msgs.started(['Carbone', 'Lilia'], 3), '▶ table-sniper started. Watching: Carbone, Lilia\n3 restaurants are switched off and can be turned on from the dashboard.');
  assert.equal(msgs.started(['Carbone'], 0), '▶ table-sniper started. Watching: Carbone');
  assert.equal(msgs.started([], 2), '▶ table-sniper started. No restaurant is switched on.\n2 restaurants are switched off and can be turned on from the dashboard.');
  assert.equal(msgs.started(['Carbone'], 1), '▶ table-sniper started. Watching: Carbone\n1 restaurant is switched off and can be turned on from the dashboard.');
});

// An old error read as a broken bot. It now says when it happened, and when checks went fine after it.
test('statusText gives the last error its time, and says when checks went fine after it', () => {
  const s = { phase: 'watching', testMode: false, target: 'Carbone', lastTickAt: null, nextTickAt: null, hold: null, booked: null,
    backoff: null, pause: null, lastError: 'Table search failed (HTTP 0)', lastErrorAt: '2026-11-20T15:00:00.000Z', lastOkAt: '2026-11-20T15:01:00.000Z' };
  assert.match(statusText(s), /Last error: Table search failed \(HTTP 0\), Fri 11\/20 10:00 AM \(working again since\)/);
  assert.match(statusText({ ...s, lastOkAt: '2026-11-20T14:59:00.000Z' }), /Last error: Table search failed \(HTTP 0\), Fri 11\/20 10:00 AM$/m);
});

// A Resy date whose times could not be read still gets a link.
test('a day-level alert says the times are unknown and carries the link', () => {
  assert.equal(msgs.dayOpen('2026-10-21', 2, 'https://resy.com/x'),
    "🍽 A table for 2 is open on Wed 10/21. The bot couldn't read the times, so pick one on the page.\nCheck it: https://resy.com/x");
  // Resy's own page shows no times on such a network either.
  assert.equal(msgs.dayOpen('2026-10-21', 2, 'https://resy.com/x', { unanswered: true }),
    "🍽 A table for 2 is open on Wed 10/21. The bot couldn't read the times, so pick one on the page.\nCheck it: https://resy.com/x\nIf no times show up there, turn off Wi-Fi on your phone and open the link again.");
});

// One message names every party size whose times are unknown that day.
test('a day-level alert for two party sizes names both', () => {
  assert.equal(msgs.dayOpen('2026-10-21', [2, 4], 'https://resy.com/x'),
    "🍽 A table for 2 or 4 is open on Wed 10/21. The bot couldn't read the times, so pick one on the page.\nCheck it: https://resy.com/x");
});

// Resy opens a booking window but holds nothing, so the wording says so.
test('approvalMessage without a real hold says nothing is secured and offers three buttons', () => {
  const args = {
    hold: { id: 'h-1' }, slot: { date: '2026-10-21', time: '19:00', partySize: 2 },
    checkout: { chargeNowUsd: 100, requireCard: true, seating: 'Dining Room', policyText: '' },
    deadline: 280_000, now: 0, testMode: false, holdIsReal: false, handoff: true,
  };
  const m = approvalMessage(args);
  assert.match(m.text.split('\n')[0], /It is not secured yet: the bot books it the moment you tap ✅/);
  assert.match(m.text, /4 min 40 s/);
  assert.deepEqual(m.buttons[0].map(b => [b.label, b.action]),
    [['✅ Bot books it', 'ok:h-1'], ["📱 I'll book it", 'me:h-1'], ['❌ Cancel', 'no:h-1']]);
  assert.match(approvalMessage({ ...args, testMode: true }).text.split('\n')[0], /Test mode.*Confirming will not make a real booking/);
});

test('the hand-off message carries the link and the two follow-up buttons', () => {
  const text = msgs.handoff({ date: '2026-10-21', time: '19:00', partySize: 2 }, 'https://resy.com/cities/new-york-ny/venues/carbone?date=2026-10-21&seats=2');
  assert.match(text, /Wed 10\/21 7:00 PM · for 2/);
  assert.match(text, /https:\/\/resy\.com\/cities\/new-york-ny\/venues\/carbone\?date=2026-10-21&seats=2/);
  assert.match(text, /\[I booked it\]/);
  assert.deepEqual(handoffButtons('h-1')[0].map(b => [b.label, b.action]), [['I booked it', 'did:h-1'], ["I didn't", 'didnt:h-1']]);
});

test('a Resy approval\'s slot link says the bot is opening the booking window', () => {
  const s = { date: '2026-10-21', time: '19:00', partySize: 2 };
  assert.match(msgs.slotFound(s, 'https://x', { holdIsReal: false }), /opening the booking window[\s\S]*do not tap ✅: https:\/\/x/);
  // On DoorDash the bot does hold it.
  assert.match(msgs.slotFound(s, 'https://x'),
    /The bot is holding it now[\s\S]*\nIf the bot cannot book it, this link opens the table in your own browser: https:\/\/x\nDo not book it in both places\.$/);
});

// A restaurant whose auto rules still run stays locked after its booked day.
test('bookedHeld says why the restaurant stays locked and how to unlock it', () => {
  assert.equal(msgs.bookedHeld({ date: '2026-11-20', time: '19:00', partySize: 2 }),
    "🔒 The booking date Fri 11/20 7:00 PM has passed, but an auto-book rule is still running, so the bot keeps resting rather than booking again by itself. To watch again, press 'Forget this booking' on the dashboard.");
});

test('the message of an unclear booking says watching comes back by itself after the booked day', () => {
  assert.match(msgs.uncertain({ date: '2026-11-20', time: '19:00', partySize: 2 }, 'https://x'),
    /resumes after the booked date\. To resume sooner,[\s\S]*'Forget this booking'/);
});

// The link of a day whose times the bot could not read says which day it is and no more, and so does a booking made through it.
test('a booking known only by its day is told as the day', () => {
  const day = { date: '2027-01-15', time: null, partySize: null };
  assert.equal(fmtSlot(day), 'Fri 1/15');
  assert.equal(fmtSlot({ ...day, partySize: 2 }), 'Fri 1/15 · for 2');
  assert.equal(fmtSlot({ ...day, time: '19:30', partySize: 2 }), 'Fri 1/15 7:30 PM · for 2');
  assert.equal(msgs.bookedOver(day), '🔓 The booking date Fri 1/15 has passed, so watching resumes.');
  assert.match(msgs.bookedHeld(day), /^🔒 The booking date Fri 1\/15 has passed, but/);
  const status = statusText({ phase: 'booked', testMode: false, target: 'Carbone', lastTickAt: null, nextTickAt: null, hold: null,
    booked: { at: '2027-01-10T15:00:00.000Z', slot: day, reservationId: null, via: 'manual' }, backoff: null, lastError: null, pause: null });
  assert.ok(status.split('\n').includes('Booked: Fri 1/15'), status);
});

// Alerts that send the person to the computer the bot runs on call it that on every platform, and name the file that
// starts the bot there.
test('the host is "the computer" on every platform', () => {
  for (const platform of ['darwin', 'win32', 'linux']) assert.equal(hostFor(platform).computer, 'computer', platform);
  assert.deepEqual([hostFor('darwin').start, hostFor('darwin').window], ['start.command', 'Terminal window']);
  assert.deepEqual([hostFor('win32').start, hostFor('win32').window], ['start.bat', 'console window']);
  // The same words everywhere, but for the window it runs in and the place of a minimized one.
  const told = host => [msgs.missed({ start: '09:58', end: '10:05' }, host), msgs.chromeDown(host), msgs.chromeStuck(host), msgs.loopStalled(['Carbone'], host),
    msgs.answerOnDashboard(host), msgs.crashed(host), msgs.badSetting('TS_CDP_PORT must be a port number from 1024 to 65535', host)]
    .map(text => text.replaceAll(host.window, '<window>').replaceAll(host.minimized, '<place>'));
  for (const text of told(hostFor('darwin'))) assert.match(text, /\bthe computer\b/i, text);
  assert.deepEqual(told(hostFor('darwin')), told(hostFor('win32')));
});

// Whoever starts the bot with its app may never have seen the start file. The app also opens a Chrome that was closed.
test('alerts that send the user to the computer say what to open there', () => {
  const mac = hostFor('darwin');
  assert.equal(msgs.chromeDown(mac), "🔌 The bot's Chrome is closed, so nothing has been watched for over 5 minutes. Open Table Sniper on the computer again.");
  assert.match(msgs.chromeStuck(mac), /Close all of its windows, also the minimized ones in the Dock, then open Table Sniper on the computer again\.$/);
  assert.match(msgs.chromeStuck(hostFor('win32')), /also the minimized ones in the taskbar, then/);
  assert.match(msgs.loopStalled(['Carbone'], mac), /^🔌 Watching Carbone has been stuck .* within 2 minutes, open Table Sniper on the computer\.$/);
  assert.match(msgs.crashed(mac), /Check its Terminal window on the computer\.$/);
  assert.match(msgs.crashed(hostFor('win32')), /Check its console window on the computer\.$/);
  assert.equal(msgs.badSetting('TS_CDP_PORT must be a port number from 1024 to 65535', mac),
    '💥 The bot cannot start: TS_CDP_PORT must be a port number from 1024 to 65535. Put that right on the computer, then open Table Sniper again. Settings come from .env or from environment variables.');
  assert.equal(msgs.missed({ start: '09:58', end: '10:05' }, mac), '😴 The computer was asleep, so the 9:58–10:05 AM fast watching was missed.');
  assert.equal(msgs.answerOnDashboard(mac), 'To answer, open the dashboard on the computer the bot runs on.');
  assert.equal(msgs.chromeDown(), msgs.chromeDown(hostFor(process.platform)));
});

// The window for watching is always minimized, and since 2026-12-27 a closed regular one comes back so too: both can be open with
// nothing of them on the screen.
test('the alert after errors in a row says where to look for the windows it asks about', () => {
  assert.equal(msgs.tickErrors(3, 'no answer', hostFor('darwin')), "⚠ The bot hit 3 errors in a row (no answer).\nCheck that the bot's Chrome windows (the regular and the incognito one) are open. If you don't see them, look for them in the Dock. The bot will try to reconnect.");
  assert.match(msgs.tickErrors(3, 'no answer', hostFor('win32')), /look for them in the taskbar\./);
});

test("statusText and fmtZoned show the zone's wall clock", t => {
  setTimeZone('Asia/Tokyo');
  t.after(() => setTimeZone(DEFAULT_TIME_ZONE));
  const s = statusText({ phase: 'watching', testMode: true, target: 'The Eighty Six', lastTickAt: '2026-10-12T13:00:00.000Z', nextTickAt: null,
    hold: null, booked: null, backoff: { until: '2026-10-12T15:30:00.000Z', reason: 'challenge' }, lastError: null, pause: null });
  assert.match(s, /Last check: Mon 10\/12 10:00 PM/);
  assert.match(s, /Backing off: until Tue 10\/13 12:30 AM \(challenge\)/);
  assert.equal(fmtZoned('2026-10-12T13:00:00.000Z'), 'Mon 10/12 10:00 PM');
  assert.equal(fmtZoned(null), '-');
});

test("decideReply and handoffReply keep the chat's words", () => {
  const decide = [
    ['confirm', 'accepted', 'Confirming now.'], ['cancel', 'accepted', 'The bot lets this table go and keeps watching.'],
    ['manual', 'accepted', 'Sending you the link to book it yourself.'],
    ['confirm', 'unknown', 'That table was already released.'], ['cancel', 'expired', 'That table was already released.'],
  ];
  for (const [d, r, text] of decide) assert.equal(decideReply(d, r), text, `${d} ${r}`);
  const locked = "Nothing changed, because the bot has already recorded a booking of its own for this restaurant. If you don't have that reservation, press 'Forget this booking' on the dashboard first.";
  const still = "A booking is still recorded for this restaurant. To start watching again, tap [Watch again] under the bot's answer, or press 'Forget this booking' on the dashboard.";
  const nothing = 'Nothing was recorded: the bot restarted, or this button is old. If you booked it yourself, tap [I booked it] under the link of that table, or switch the restaurant off on the dashboard.';
  const handoff = [
    [true, 'accepted', 'Recorded as booked.'], [true, 'locked', locked], [true, 'unknown', nothing], [true, 'over', 'That day is over, so nothing was recorded.'],
    [false, 'accepted', 'Got it. The bot keeps watching.'], [false, 'locked', still], [false, 'unknown', 'Got it. The bot keeps watching.'],
  ];
  for (const [b, r, text] of handoff) assert.equal(handoffReply(b, r), text, `${b} ${r}`);
});

test('approvalUnsent names the channels set up', () => {
  assert.equal(msgs.approvalUnsent(['telegram']), 'Could not send the approval request to Telegram');
  assert.equal(msgs.approvalUnsent(['discord', 'ntfy']), 'Could not send the approval request to Discord or ntfy');
  assert.equal(msgs.approvalUnsent([]), 'Could not send the approval request: no alert app is set up in .env');
});
