import { BadSetting, cdpPort, checkDataDir, dashboardPort, loadSettings, ranAsProgram } from './env.mjs';
import { createStore, dataDir } from './store.mjs';
import { createChannels } from './channels/index.mjs';
import { chatsOf, createNotifier, scopedNotifier, startListening } from './notifier.mjs';
import { createMachine } from './machine.mjs';
import { createCommands } from './commands.mjs';
import { createFleet } from './fleet.mjs';
import { createDashboard } from './dashboard/server.mjs';
import { writeTokenFile } from './dashboard/token.mjs';
import { createLookup } from './lookup.mjs';
import { createChromeLink, closeDeadTabs } from './browser.mjs';
import { bounded } from './bounded.mjs';
import { createDailyDigest } from './digest.mjs';
import { setTimeZone, getTimeZone } from './time.mjs';
import { createDoorDashAdapter, restaurantPage, DOORDASH_PACE, DOORDASH_COOLDOWN, DOORDASH_WATCH } from './platforms/doordash.mjs';
import { createResyAdapter, venuePage, RESY_SILENCE, RESY_REREADS } from './platforms/resy.mjs';
import { createFakeAdapter } from './platforms/adapter.mjs';
import { msg } from './messages.mjs';
import { isRunning, openPage } from './open-page.mjs';
import { autoRulesLeft, newWindowInMs, timeZoneOf } from './rules.mjs';

export { loadEnv } from './env.mjs'; // where it lives now; the tests still import it from here

// A sleep that signal cuts short, or skips when it has aborted already.
const realSleep = (ms, signal) => new Promise(resolve => {
  const wake = () => { clearTimeout(timer); signal?.removeEventListener('abort', wake); resolve(); };
  const timer = setTimeout(wake, signal?.aborted ? 0 : ms);
  signal?.addEventListener('abort', wake);
});
export const EXIT_ALREADY_RUNNING = 2;
export const EXIT_BAD_SETTING = 3; // run.mjs does not start the bot again after this one
const ATTACH_LIMIT_MS = 30_000;
// Longer than any step a loop legitimately waits in: a tick held by another restaurant's fast window
// (at most 15 minutes) plus an approval (about 5), or an idle nap (15).
export const STALL_MS = 30 * 60_000;

const METHODS = ['listSlots', 'hold', 'checkout', 'screenshot', 'findConfirm', 'confirm', 'release', 'checkSession', 'slotLink'];

// The machine keeps one adapter object; this forwards to whichever live adapter is connected.
export function delegating(ref) {
  const a = { targetUrl: () => ref.current?.targetUrl() ?? '' };
  for (const m of METHODS) {
    a[m] = (...args) => {
      if (!ref.current) throw new Error('bot Chrome is not connected');
      return ref.current[m](...args);
    };
  }
  return a;
}

// A page of a site the bot watches; an address that cannot be read counts as one (it is never kept open for).
const onBotSite = url => { try { return /(^|\.)(resy|doordash)\.com$/.test(new URL(url).hostname); } catch { return true; } };

// A tab asked for within limitMs. One that Chrome opens after that is closed again, so a slow Chrome leaves no
// blank tab behind.
async function tabWithin(open, limitMs, what) {
  const asked = Promise.resolve().then(open);
  try {
    return await bounded(asked, limitMs, what);
  } catch (err) {
    asked.then(tab => Promise.resolve().then(() => tab?.close?.()).catch(() => {}), () => {});
    throw err;
  }
}

// A tab of the normal window at this address. Playwright lists there the tabs of contexts another connection made
// too, and a DoorDash watch tab shows the restaurant's page, so the address alone could pick an anonymous tab. A
// tab that cannot be read is read again (passed over once, it got a second booking tab at the same address); one
// that still cannot be read is not taken.
async function normalTabAt({ link, browser, context, url, limitMs }) {
  for (const p of context.pages()) {
    if (!p.url().startsWith(url)) continue;
    const read = () => bounded(link.inNormalContext({ browser, context, page: p }), limitMs, 'reading a tab');
    if (await read().catch(() => read()).catch(() => false)) return p;
  }
  return null;
}

// One link to the bot Chrome for the whole bot (browser.mjs createChromeLink): one connection and one watch
// window that stays minimized, with a tab for each restaurant, and every tab the bot opens comes in the
// background. With a connection and a watch window for each loop, as before 2026-12-12, each new tab brought the
// bot Chrome in front of the app the user was in.
// Logged-in tab for holds; a tab in the anonymous watch window for watching, which needs no account and
// never carries its cookies. If either tab closes or crashes, or Chrome disconnects, onLost fires once
// for this attachment and the loop attaches again. Never closes the user's Chrome.
// Each restaurant has its own booking tab, found again by its page, so a reconnect never opens a
// second one.
// limitMs bounds each tab call: playwright-core 1.64 sends them with no timeout, and one that Chrome never
// answers would leave a restaurant's loop silent for good.
// link: the bot's link to its Chrome. There is no default: a test run whose attach fell back on a connection of
// its own reached the live bot Chrome (2026-12-12).
async function attachTabs({ store, home, makeAdapter, link, onLost, previous, limitMs = ATTACH_LIMIT_MS }) {
  if (!link) throw new Error("an attach needs the bot's link to its Chrome (browser.mjs createChromeLink)");
  const homeUrl = home(store.readRules().target);
  previous?.dispose?.();
  const browser = await link.browser();
  let context;
  let page;
  let watchPage;
  try {
    context = browser.contexts()[0];
    if (!context) throw new Error(`bot Chrome has no browser context (is the bot Chrome running? Opening Table Sniper starts it)`);
    page = await normalTabAt({ link, browser, context, url: homeUrl, limitMs })
      ?? await tabWithin(() => link.normalTab({ browser, context }), limitMs, 'new booking tab');
    // The booking tab is found again by its address. A blank one cannot be, so every re-attach opened another
    // blank tab in the normal window (2026-10-18). It shows the restaurant's page before the watch tab is asked
    // for, so an attach that fails there leaves no blank tab either.
    if (!page.url().startsWith(homeUrl)) await page.goto(homeUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
    watchPage = await tabWithin(() => link.watchTab(browser), limitMs, 'new watch tab');
  } catch (err) {
    // Never again through the connection that just failed: the next try connects anew.
    link.drop(browser);
    throw err;
  }
  let disposed = false;
  const lost = () => { if (!disposed) { disposed = true; onLost(); } };
  browser.on('disconnected', lost);
  // Closed or replaced, an attachment takes its listeners off: the connection outlives it, and every attach
  // added one that nothing took off.
  const unlisten = () => {
    try { browser.off?.('disconnected', lost); } catch { /* the connection is gone */ }
    for (const p of [page, watchPage]) {
      try { p?.off?.('close', lost); p?.off?.('crash', lost); } catch { /* the tab is gone */ }
    }
  };
  for (const p of [page, watchPage]) {
    p.on('close', lost);
    p.on('crash', lost);
  }
  const adapter = makeAdapter({ page, watchPage, getTarget: () => store.readRules().target, log: e => store.appendEvent(e),
    newTab: () => link.normalTab({ browser, context }) });
  const quietly = (fn, what) => bounded(Promise.resolve().then(fn), limitMs, what).catch(() => {});
  // The old watch tab closes once the new one is open, so the watch window never empties: Chrome would close it
  // and the next tab would open a new one. Not waited for: on a connection that hangs it held the new
  // attachment for 30 s.
  if (previous?.watchPage) quietly(() => previous.watchPage.close(), 'closing the old watch tab');
  // A tab that closed before the listeners above were added never fires them (a dead tab still
  // closing after the heal): report it lost now.
  if (page.isClosed?.() || watchPage.isClosed?.()) lost();
  // For a restaurant switched off (2026-12-05): its watch tab and booking tab close, which is no lost tab.
  // The booking tab closes only while a tab of another site stays open in the normal window (where the user
  // logs in), which no loop closes or uses: two loops switched off at the same moment each saw the other's
  // booking tab and both closed theirs, and the window and the bot Chrome closed with them. A tab of another
  // connection's context, which Playwright lists with them, is none of them. Otherwise, or when the tabs
  // cannot be read, it goes blank and stays.
  const close = async () => {
    disposed = true;
    unlisten();
    await quietly(() => watchPage.close(), 'closing the watch tab');
    let keeper = false;
    try {
      for (const p of page.context().pages()) {
        if (p === page || onBotSite(p.url())) continue;
        if (await bounded(link.inNormalContext({ browser, context, page: p }), limitMs, 'reading a tab').catch(() => false)) { keeper = true; break; }
      }
    } catch { keeper = false; }
    if (keeper) await quietly(() => page.close(), 'closing the booking tab');
    else await quietly(() => page.goto('about:blank'), 'blanking the booking tab');
  };
  return { adapter, browser, watchPage, dispose: () => { disposed = true; unlisten(); }, close };
}

export function attachDoorDash({ store, link, onLost = () => {}, previous = null, limitMs }) {
  // Every DoorDash restaurant shares the pacer and, after a 429, the rest.
  const makeAdapter = opts => createDoorDashAdapter({ ...opts, pace: DOORDASH_PACE, cooldown: DOORDASH_COOLDOWN, watch: DOORDASH_WATCH });
  return attachTabs({ store, home: restaurantPage, makeAdapter, link, onLost, previous, limitMs });
}

export function attachResy({ store, link, onLost = () => {}, previous = null, limitMs }) {
  const makeAdapter = opts => createResyAdapter({ ...opts, silence: RESY_SILENCE, rereads: RESY_REREADS });
  return attachTabs({ store, home: venuePage, makeAdapter, link, onLost, previous, limitMs });
}

// Platform → how its loop attaches to the bot Chrome.
export const ATTACH = { doordash: attachDoorDash, resy: attachResy };

// Three failed ticks in a row: tell the user once and ask the loop to re-attach.
export function createFailureAlarm({ notifier, threshold = 3 }) {
  let count = 0;
  return {
    ok() { count = 0; },
    async fail(err) {
      count++;
      if (count !== threshold) return false;
      await notifier.send('tickErrors', msg.tickErrors(count, String(err?.message ?? err)));
      return true;
    },
  };
}

// The DoorDash restaurants are one group: once one holds a booking, the others' auto rules ask first, so
// the bot never books two of them by itself.
export function othersBooked(entries, self) {
  return self.platform === 'doordash' && entries.some(o => o.id !== self.id && o.platform === 'doordash' && o.machine.isBooked());
}

// The same group: another DoorDash restaurant, switched on or not, still has an auto rule running. Then a booking stays locked
// after its day, so the bot never books two of them by itself. Rules unreadable for a moment count as running: the lock is kept
// until the next check. A restaurant removed on the dashboard, whose loop is ending, has none.
export function othersHaveAuto(entries, self, today) {
  if (self.platform !== 'doordash') return false;
  return entries.some(o => {
    if (o.id === self.id || o.platform !== 'doordash' || o.store.removed?.aborted) return false;
    try { return autoRulesLeft(o.store.readRules(), today); } catch { return true; }
  });
}

// Whether the bot is too busy for a restaurant lookup on platform (src/lookup.mjs), which adds calls and a tab: while a
// restaurant watches fast or holds a table, and while one on that platform backs off after a block or a robot check.
// DoorDash lookups also keep to the shared 429 cooldown, in the lookup itself.
export const lookupBusy = fleet => platform => fleet.status().some(s => s.phase === 'watching_fast' || s.phase === 'holding'
  || (s.phase === 'backoff' && s.platform === platform));

// The restaurants share one Chrome: those about to attach at the same time share one pass over its
// tabs, and the tabs it closed are logged once. closeDead: closeDeadTabs on the bot Chrome's port.
export function createHealer({ closeDead, log = () => {} }) {
  let running = null;
  return () => {
    running ??= (async () => {
      const closed = await closeDead();
      if (closed.length) log({ kind: 'dead_tabs_closed', tabs: closed.map(t => t.url) });
      return closed;
    })().finally(() => { running = null; });
    return running;
  };
}

// Loops whose current step began more than STALL_MS ago: something Chrome or the network never answered, which
// would leave a loop, or the whole bot, silent for good. since: when the computer last woke; time asleep is
// not a stall.
export function findStalled(entries, at, limitMs = STALL_MS, since = 0) {
  return entries.filter(e => typeof e.beat === 'number' && at - Math.max(e.beat, since) > limitMs);
}

// Checked every minute. A check that comes far later than that means the computer slept: the loops' timers
// were asleep too, so they get STALL_MS from the wake-up before they count as stalled. Without that, every
// long sleep would end in a restart. onStall gets [{ entry, minutes }] once.
export function createWatchdog({ entries, now = () => Date.now(), onStall, limitMs = STALL_MS, sleptMs = 3 * 60_000 }) {
  let last = null;
  let since = 0;
  let fired = false;
  return {
    check() {
      const at = now();
      const slept = last !== null && at - last > sleptMs;
      last = at;
      if (slept) { since = at; return; }
      const stalled = findStalled(entries, at, limitMs, since);
      if (!stalled.length || fired) return;
      fired = true;
      onStall(stalled.map(entry => ({ entry, minutes: Math.round((at - Math.max(entry.beat, since)) / 60_000) })));
    },
  };
}

// The stalled-loop alert, then the exit after which run.mjs starts the bot again. The send answers once one app has the
// alert; the exit then waits for the other apps, but at most limitMs: the watchdog fires only once, so a delivery that
// never settles (discord.js sleeping out a long 429) must not keep a stalled bot up for good.
export async function stallExit({ notifier, text, abort, exit, limitMs = 60_000, setTimer = setTimeout }) {
  await notifier.send('crashed', text);
  await Promise.race([notifier.idle(), new Promise(resolve => setTimer(resolve, limitMs))]);
  abort();
  exit(1);
}

// Chrome's DevTools endpoint answers: Chrome itself is up, whatever this process can or cannot attach.
// Without a port it throws, as the calls in browser.mjs do: false would say that Chrome is down.
export async function isChromeUp(port) {
  if (!port) throw new Error('port is required');
  try {
    return (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    return false;
  }
}

// A nap between two checks can take a quarter of an hour, and the time of a release can be entered meanwhile, minutes before it.
// So the nap of a restaurant that is being watched goes in slices, and after each one the loop looks whether a fast window is
// open that the last check did not know of. Any other change waits for the end of the nap. In the other phases (resting after
// a refusal, paused, booked, logged out) the loop comes back every minute and sleeps as before.
const NAP_SLICE_MS = 30_000;
const WATCHES = new Set(['watching', 'watching_fast', 'idle']);
const rulesOf = store => { try { return store.readRules(); } catch { return null; } }; // null: they cannot be read just now

// In how many ms such a window is open. known: the restaurant's settings as the last check read them.
function opensIn(store, known, at) {
  const rules = rulesOf(store);
  return rules ? newWindowInMs(known, rules, at) : Infinity;
}

// Lasts as long as one timer of ms would, by the clock that timers go by, which runs on while the computer sleeps. opens, asked
// after each slice, can only end it sooner.
async function nap(ms, sleep, signal, opens) {
  const end = performance.now() + ms;
  let left = ms;
  let next = Infinity;
  do {
    const slice = Math.min(left, NAP_SLICE_MS, next);
    await sleep(slice, signal);
    left = Math.min(left - slice, end - performance.now());
  } while (left > 0 && !signal?.aborted && (next = opens()) > 0);
}

// How often a switched-off restaurant's loop looks at its switch: switched on, it starts within this time.
export const OFF_CHECK_MS = 10_000;

// One restaurant's loop: attach its platform's tabs when needed, tick, sleep. Stops once the
// restaurant is no longer in rules.json; the other restaurants keep running.
// heal: closes the bot Chrome's tabs that stopped answering (createHealer); chromeNotifier: alerts about
// the one Chrome every restaurant shares go out once for the whole bot, not once per restaurant.
// enabled: the restaurant's switch. Off, it has no tabs and makes no calls; tabs it had close at its next
// check (2026-12-05).
// chromePort: the bot Chrome's port, for the log. chromeUp: whether that Chrome is up (isChromeUp on that port).
export async function runLoop({ entry, notifier, chromeNotifier = notifier, attach, heal = async () => [], fake = false, sleep = realSleep,
  exists = () => true, enabled = () => true, makeFake = createFakeAdapter, now = () => Date.now(), chromePort, chromeUp }) {
  // Aborts when the restaurant is removed on the dashboard (store.mjs forgetRestaurant). The loop then ends at once, or after
  // the check it is in, also when the same restaurant is back on the list by then: that one gets a loop and a machine of its
  // own from the roster below, once this loop has ended.
  const { removed } = entry.store;
  let downSince = null;
  let attachment = null;
  const alarm = createFailureAlarm({ notifier });
  // The watchdog in main() reads this: when each step began (findStalled).
  const beat = () => { entry.beat = now(); };
  const detach = async why => {
    entry.ref.current = null;
    if (!attachment?.close) return; // no tabs: never attached, or closed already
    const a = attachment;
    // The connection stays with the link for the next switch-on, which attaches afresh.
    attachment = null;
    try { await a.close(); } catch { /* Chrome trouble: the tabs go with it */ }
    entry.store.appendEvent({ kind: 'tabs_closed', why });
  };
  // A booking that nobody has heard of yet (tellBooked in machine.mjs). A check tells it, but a restaurant that is off or whose Chrome is
  // not there makes none.
  let toldAt = -Infinity;
  const tellBooked = async () => {
    if (now() - toldAt < 60_000) return;
    toldAt = now();
    try { await entry.machine.tellBooked?.(); } catch { /* disk trouble: tried again in a minute */ }
  };
  // A switch flipped while the loop runs is logged, so the daily summary counts the restaurant from its
  // switch-on and calls no off hours a gap. The state at the loop's start is no switch.
  let wasOn = null;
  while (!removed?.aborted && exists()) {
    const on = enabled();
    if (wasOn !== null && on !== wasOn) {
      try { entry.store.appendEvent({ kind: on ? 'switched_on' : 'switched_off' }); } catch { /* disk trouble: only the summary misses it */ }
    }
    wasOn = on;
    if (!on) {
      beat();
      await detach('switched off');
      downSince = null;
      try { entry.machine.off?.(); } catch { /* disk trouble: tried again at the next check */ }
      await tellBooked();
      beat();
      await sleep(OFF_CHECK_MS, removed);
      continue;
    }
    if (!entry.ref.current) {
      beat();
      await tellBooked();
      beat();
      try {
        if (fake) {
          entry.ref.current = makeFake();
        } else {
          await heal().catch(() => []);
          let lost = false;
          attachment = await attach({ store: entry.store, previous: attachment, onLost: () => { lost = true; entry.ref.current = null; } });
          // A tab lost while attaching would leave a dead adapter here: try again instead.
          if (lost) throw new Error('a bot tab closed while attaching');
          entry.ref.current = attachment.adapter;
        }
        downSince = null;
        entry.store.appendEvent({ kind: 'chrome_connected', fake, port: chromePort });
      } catch (err) {
        // Windows can leave a renderer suspended after a standby (seen live), and then no attach
        // finishes although Chrome answers. Restarting this process does not help, so it does not
        // restart itself. Log it, never retry through the connection that just failed (the next try
        // heals the tabs first), and after 5 minutes ask for the one step that is left.
        if (downSince === null) entry.store.appendEvent({ kind: 'attach_failed', error: String(err?.message ?? err).slice(0, 200) });
        downSince ??= now();
        if (attachment) {
          attachment.dispose?.();
          const old = attachment.watchPage;
          if (old?.close) await bounded(Promise.resolve().then(() => old.close()), ATTACH_LIMIT_MS, 'closing the old watch tab').catch(() => {});
        }
        attachment = null;
        if (now() - downSince > 5 * 60_000) {
          if (await chromeUp()) await chromeNotifier.send('chromeStuck', msg.chromeStuck());
          else await chromeNotifier.send('chromeDown', msg.chromeDown());
        }
        beat();
        await sleep(30_000, removed);
        continue;
      }
    }
    let delayMs = 60_000;
    let phase = null;
    const known = rulesOf(entry.store); // the check reads the same, before anything else can happen
    beat();
    try {
      ({ delayMs, phase } = await entry.machine.tick());
      alarm.ok();
    } catch (err) {
      entry.store.appendEvent({ kind: 'tick_error', error: String(err?.message ?? err) });
      console.error(`[${entry.id}] tick failed:`, err?.message ?? err);
      if (await alarm.fail(err)) entry.ref.current = null; // re-attach after repeated failures
    }
    beat();
    if (known && WATCHES.has(phase)) await nap(delayMs, sleep, removed, () => opensIn(entry.store, known, now()));
    else await sleep(delayMs, removed);
  }
  entry.beat = null; // an ended loop is not a stall
  await detach('restaurant removed');
  // Its sent links go too: added again, it starts fresh, as one switched off and on.
  try { entry.machine.off?.(); } catch { /* disk trouble: its links stay until their dates pass */ }
  entry.store.appendEvent({ kind: 'loop_stopped', why: 'restaurant removed from rules.json' });
}

// Restaurants added to rules.json while the bot runs get their own loop at the next sync (2026-12-05), so the
// list can grow without a restart. A loop that ended (its restaurant was taken out) leaves the list, so the
// same id can come back later. onAdded: a restaurant added after the first sync, so the daily summary counts
// it from then.
export function createRoster({ entries, makeEntry, startLoop, onAdded = () => {} }) {
  let started = false;
  return {
    sync(restaurants) {
      const first = !started;
      started = true;
      for (const x of restaurants) {
        if (entries.some(e => e.id === x.id)) continue;
        const entry = makeEntry(x);
        entries.push(entry);
        if (!first) { try { onAdded(entry); } catch { /* disk trouble: only the summary misses it */ } }
        Promise.resolve(startLoop(entry))
          .catch(err => console.error(`[${x.id}] loop failed:`, err?.message ?? err))
          .finally(() => {
            const i = entries.indexOf(entry);
            if (i >= 0) entries.splice(i, 1);
          });
      }
    },
  };
}

// open: show the dashboard in the browser once it is there. The Table Sniper app asks for that.
export async function main({ env = loadSettings(), fake = process.argv.includes('--fake'), open = process.argv.includes('--open') } = {}) {
  checkDataDir(env);
  const store = createStore(dataDir(env));
  const rules = store.readRules(); // reads a v1 file as v2 without writing; fails fast on a broken one
  setTimeZone(timeZoneOf(rules)); // once per start: a zone saved while running takes effect at the next start
  const { channels, problems } = createChannels(env);
  for (const p of problems) console.error(p);
  const notifier = createNotifier({ channels, log: e => store.appendEvent(e) });
  // One entry per restaurant in rules.json, kept in step with the file by the roster below (2026-12-05).
  const entries = [];
  const makeEntry = x => {
    const scoped = store.forRestaurant(x.id);
    const name = () => { try { return scoped.readRules().name; } catch { return x.name; } };
    const restaurantNotifier = scopedNotifier(notifier, { scope: x.id, name });
    const ref = { current: null };
    const machine = createMachine({ adapter: delegating(ref), store: scoped, notifier: restaurantNotifier,
      othersBooked: () => othersBooked(entries, x), othersAutoLeft: today => othersHaveAuto(entries, x, today) });
    machine.init();
    return { id: x.id, name, platform: x.platform, store: scoped, ref, machine, notifier: restaurantNotifier };
  };
  const fleet = createFleet(entries);
  const port = dashboardPort(env);
  const chromePort = cdpPort(env); // every call to the bot Chrome below is given this one
  // The one link to the bot Chrome (browser.mjs); it connects only when a loop or a lookup asks.
  const link = createChromeLink({ port: chromePort });
  // A pasted link the catalog and the list do not know is looked up from a tab of the watch window, sharing the DoorDash
  // restaurants' pacer, never while the bot is busy (lookupBusy, src/lookup.mjs). Fake mode has no Chrome: only the catalog adds.
  const lookup = fake ? null : createLookup({ link, pace: DOORDASH_PACE, cooldown: DOORDASH_COOLDOWN, watch: DOORDASH_WATCH,
    busy: lookupBusy(fleet) });
  // The zone set above: a catalog restaurant added while the bot runs is scheduled in it (src/adding.mjs).
  const dashboard = createDashboard({ store, fleet, port, channels: channels.map(c => c.name), chats: chatsOf(channels), lookup, timeZone: getTimeZone() });
  let actualPort;
  try {
    actualPort = await dashboard.listen();
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      console.error(`table-sniper is already running (port ${port} is taken). Exiting.`);
      if (open && await isRunning(port)) await openPage(`http://127.0.0.1:${port}`);
      return EXIT_ALREADY_RUNNING;
    }
    throw err;
  }
  // Only now, holding the port (the single-instance lock), convert v1 files on disk.
  store.migrate();
  // The Claude Desktop extension finds the bot by this file. Written only now, holding the port, so a start refused by the
  // lock leaves the running bot's token in place. A failure costs the extension, not the bot.
  try {
    writeTokenFile(store.dir, { url: `http://127.0.0.1:${actualPort}`, token: dashboard.token });
  } catch (err) {
    try { store.appendEvent({ kind: 'token_file_failed', error: String(err?.message ?? err) }); } catch { /* disk trouble: the bot runs on */ }
  }
  console.log(`dashboard: http://127.0.0.1:${port}`);
  if (open) openPage(`http://127.0.0.1:${port}`);
  const onUpdate = createCommands({ store, fleet });
  const listening = new AbortController(); // aborted just before the one exit, so no channel is left polling
  startListening(channels, onUpdate, { signal: listening.signal });
  const on = rules.restaurants.filter(x => x.enabled !== false).map(x => x.name);
  await notifier.send('status', msg.started(on, rules.restaurants.length - on.length), { menu: true });

  const exists = id => () => {
    try { return store.readRules().restaurants.some(x => x.id === id); } catch { return true; } // unreadable for a moment: keep going
  };
  const enabledOf = id => {
    let last = true;
    return () => {
      try { last = store.readRules().restaurants.find(x => x.id === id)?.enabled !== false; } catch { /* unreadable for a moment: keep the last answer */ }
      return last;
    };
  };
  const heal = createHealer({ closeDead: () => closeDeadTabs({ port: chromePort }), log: e => store.appendEvent(e) });
  const startLoop = e => {
    const attach = ATTACH[e.platform];
    if (!attach && !fake) {
      console.error(`[${e.id}] this version cannot watch ${e.platform} yet`);
      return new Promise(() => {}); // never ends, so the roster does not start it again
    }
    return runLoop({ entry: e, notifier: e.notifier, chromeNotifier: notifier, attach: attach && (o => attach({ ...o, link })), heal, fake,
      chromePort, chromeUp: () => isChromeUp(chromePort), exists: exists(e.id), enabled: enabledOf(e.id) });
  };
  const roster = createRoster({ entries, makeEntry, startLoop, onAdded: e => e.store.appendEvent({ kind: 'restaurant_added' }) });
  roster.sync(rules.restaurants);
  setInterval(() => {
    try { roster.sync(store.readRules().restaurants); } catch { /* unreadable for a moment: the next sync */ }
  }, OFF_CHECK_MS).unref();
  // A stalled loop never reports itself, so the alert comes from outside it: tell the user, then exit so
  // run.mjs starts the bot again in 30 s, and the fresh start heals the tabs first.
  const watchdog = createWatchdog({ entries, onStall: async stalled => {
    for (const { entry, minutes } of stalled) store.appendEvent({ kind: 'loop_stalled', restaurant: entry.id, minutes });
    await stallExit({ notifier, text: msg.loopStalled(stalled.map(s => s.entry.name())), abort: () => listening.abort(),
      exit: code => process.exit(code) });
  } });
  setInterval(() => watchdog.check(), 60_000).unref();
  // Once a day, what the bot watched; a summary that does not come at 22:00 (in the bot's zone) means the bot was not
  // running. Sent at most once per day, tried again each minute until then.
  setInterval(createDailyDigest({ store, notifier }), 60_000).unref();
  // The loops come and go with the rules; the bot itself runs until it is stopped.
  await new Promise(() => {});
}

if (ranAsProgram(import.meta.url, process.argv[1])) {
  main().then(code => process.exit(code ?? 0), err => {
    const isSetting = err instanceof BadSetting; // then the sentence is enough, and a stack trace would look like a fault of the bot
    console.error(isSetting ? err.message : err);
    process.exit(isSetting ? EXIT_BAD_SETTING : 1);
  });
}
