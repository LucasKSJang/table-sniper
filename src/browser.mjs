import { chromium } from 'playwright-core';
import { bounded } from './bounded.mjs';

// What reaches the bot Chrome from here is told its port (env.mjs cdpPort). There is no default: a call that forgot the
// setting would reach the Chrome on 9286, which can be another bot's.

// One DevTools command over its own socket: the answer, or null when none comes in time.
export function askCdp(wsUrl, method, params = {}, timeoutMs = 5000) {
  return new Promise(resolve => {
    let ws = null;
    const done = answer => { clearTimeout(timer); try { ws?.close(); } catch { /* already closed */ } resolve(answer); };
    const timer = setTimeout(() => done(null), timeoutMs);
    try { ws = new WebSocket(wsUrl); } catch { done(null); return; }
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
    ws.onmessage = e => { try { const m = JSON.parse(e.data); if (m.id === 1) done(m); } catch { /* not ours */ } };
    ws.onerror = () => done(null);
  });
}

const getDevtoolsJson = port => async path => (await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(3000) })).json();

// Windows can leave a renderer of the bot Chrome suspended after a standby and never resume it (seen live).
// connectOverCDP waits for every tab, so each attach then times out for as long as that tab is there,
// although Chrome answers, and restarting the bot does not help. So ask every tab for `1` over its own socket
// and close the ones that do not answer (a suspended or crashed renderer never does); the bot opens its
// booking tabs again. When no tab answers, close nothing: that is Chrome or the computer, not one tab, and
// closing every tab would close the bot Chrome.
export async function closeDeadTabs({ port, timeoutMs = 5000, getJson = getDevtoolsJson(port), ask = askCdp,
  sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  if (!port) throw new Error('port is required');
  const tabs = (await getJson('/json/list')).filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
  const answers = await Promise.all(tabs.map(t => ask(t.webSocketDebuggerUrl, 'Runtime.evaluate', { expression: '1' }, timeoutMs)));
  const dead = tabs.filter((_, i) => answers[i] === null);
  if (!dead.length || dead.length === tabs.length) return [];
  const { webSocketDebuggerUrl } = await getJson('/json/version');
  for (const t of dead) await ask(webSocketDebuggerUrl, 'Target.closeTarget', { targetId: t.id }, timeoutMs);
  // Chrome answers closeTarget before the tab is gone. Wait (up to timeoutMs) until it has left, so a
  // re-attach right after cannot adopt a tab that is still closing.
  const ids = new Set(dead.map(t => t.id));
  for (let i = 0; i < Math.ceil(timeoutMs / 200); i++) {
    if (!(await getJson('/json/list')).some(t => ids.has(t.id))) break;
    await sleep(200);
  }
  return dead.map(t => ({ id: t.id, url: t.url }));
}

// Chrome's own view of a tab: its target id and the id of its context.
async function targetInfoOf(context, page, limitMs) {
  const s = await bounded(context.newCDPSession(page), limitMs, 'reading a tab');
  try {
    return (await bounded(s.send('Target.getTargetInfo'), limitMs, 'reading a tab')).targetInfo;
  } finally {
    s.detach().catch(() => {});
  }
}

// A tab Chrome opens in the background. Playwright's newPage() makes the new tab its window's active tab,
// which brings the bot Chrome in front of the app the user is in and takes the keyboard, and it restores a
// minimized window (tested on macOS); Chrome's own `background` flag does neither. The new tab is then found
// among Playwright's pages by its target id, also when a tab the user opens comes in at the same moment.
// contextId: Chrome's id of the context to open it in (none: its default one). minimizedWindow: open it in a new
// window of its own, minimized (the context has no window). A tab Playwright never reports is closed again, and
// so is one Chrome opens after the call gave up on it, so a failed try leaves no blank tab behind.
export async function openBackgroundTab({ session, context, contextId, minimizedWindow = false, limitMs = 30_000 }) {
  let told;
  const targetIdP = new Promise(resolve => { told = resolve; });
  // An id that cannot be read once is read again: a miss made the wait run out.
  const idOf = page => targetInfoOf(context, page, limitMs).then(i => i.targetId);
  const pageP = context.waitForEvent('page', { timeout: limitMs, predicate: async page => {
    const want = await targetIdP;
    return want !== null && (await idOf(page).catch(() => idOf(page)).catch(() => null)) === want;
  } });
  // Waited for below, or given up on with the call to open the tab. When Chrome never answered that call, the
  // wait gave up first with nothing listening, and an unhandled rejection ends the bot's process (2026-12-12).
  pageP.catch(() => {});
  let targetId;
  const opening = session.send('Target.createTarget', { url: 'about:blank', browserContextId: contextId, background: true,
    ...(minimizedWindow ? { newWindow: true, windowState: 'minimized' } : {}) });
  try {
    ({ targetId } = await bounded(opening, limitMs, 'new tab'));
  } catch (err) {
    told(null);
    // Chrome that answers late has opened the tab all the same.
    opening.then(late => session.send('Target.closeTarget', { targetId: late.targetId }), () => {}).catch(() => {});
    throw err;
  }
  told(targetId);
  try {
    return await bounded(pageP, limitMs + 1000, 'new tab');
  } catch (err) {
    await bounded(session.send('Target.closeTarget', { targetId }), limitMs, 'closing a tab').catch(() => {});
    throw err;
  }
}

// One connection to the bot Chrome for the whole bot, and in it one anonymous context for watching. With a
// connection and an anonymous context for each restaurant, as until 2026-12-12, the bot Chrome had a watch window
// per restaurant over the window the user logs in to. Now the watch window is one, minimized, with a tab per
// restaurant switched on; Chrome opens every tab the bot makes in the background. Watching never carries the
// account's cookies: the watch context is not the logged-in one. Its pages get no emulated viewport, since
// Playwright fits the window to an emulated one and so restores it when minimized.
// browser(): the connection, made again once Chrome lets it go or drop() forgets it (an attach that failed on
// it: the next try never goes through the connection that just failed). A dropped connection opens no more
// watch tabs; the restaurants still watching through it keep theirs until they attach again, and its window
// goes with its last tab. Closing that window took every restaurant's watch tab down, one in the middle of a
// booking included, whichever attach had failed.
// inNormalContext({ browser, context, page }): whether a tab Playwright lists with the normal window is one of
// its tabs. Playwright lists there the tabs of contexts another connection made too, such as a dropped
// connection's watch tabs, and a DoorDash watch tab shows the restaurant's page. The normal context is the one
// Chrome names its default, as Chrome 158 does; an incognito window the user opens is a context of its own,
// which no createBrowserContext made either.
// watchTab(browser): a new tab in that connection's watch window; normalTab({ browser, context }): a new tab in
// the normal window. With no tab left there (a person closed that window), it opens the window again, minimized
// like the watch window: Playwright's newPage(), used for it until 2026-12-27, put it in front of what they were
// doing. A connection opens its tabs one at a time, so the first tab alone opens a window; the next connection
// does not wait behind a tab stuck on a dropped one. A tab whose caller gave up (limitMs, as its attach does)
// before its turn came is not opened: while Chrome did not answer, each restaurant asked again every 30 s, and
// all those tabs would have opened for nobody once it answered.
export function createChromeLink({ port, connect = url => chromium.connectOverCDP(url), limitMs = 30_000 } = {}) {
  if (!port) throw new Error('port is required');
  let current = null;
  let connecting = null;
  const perBrowser = new WeakMap();
  const dropped = new WeakSet();
  const stateOf = browser => {
    let s = perBrowser.get(browser);
    if (!s) perBrowser.set(browser, s = { session: null, watch: null, queue: Promise.resolve() });
    return s;
  };
  const oneAtATime = (browser, fn) => {
    const s = stateOf(browser);
    const until = Date.now() + limitMs;
    const run = s.queue.then(() => {
      if (Date.now() >= until) throw new Error(`new tab: no answer in ${limitMs / 1000} s (another tab was still opening)`);
      return fn();
    });
    s.queue = run.catch(() => {});
    return run;
  };
  const sessionOf = browser => {
    const s = stateOf(browser);
    s.session ??= bounded(browser.newBrowserCDPSession(), limitMs, 'a DevTools session').catch(err => { s.session = null; throw err; });
    return s.session;
  };
  const ask = async (browser, method, params) => bounded((await sessionOf(browser)).send(method, params), limitMs, method);
  // Whether a context id is the normal window's: Chrome's default when it names one, else any context no
  // Target.createBrowserContext made.
  const normalIn = async browser => {
    const { browserContextIds, defaultBrowserContextId } = await ask(browser, 'Target.getBrowserContexts');
    const made = new Set(browserContextIds);
    return id => (defaultBrowserContextId ? id === defaultBrowserContextId : !made.has(id));
  };

  // Chrome lists every context made with Target.createBrowserContext; the one Playwright's newContext() adds is
  // the watch context. Another made at the same moment (by a script, say) leaves it unknown: a failure.
  async function watchOf(browser) {
    const s = stateOf(browser);
    if (s.watch && !s.watch.closed) return s.watch;
    const before = new Set((await ask(browser, 'Target.getBrowserContexts')).browserContextIds);
    const making = browser.newContext({ viewport: null });
    let context;
    try {
      context = await bounded(making, limitMs, 'new watch window');
    } catch (err) {
      // One that Chrome makes after all is closed again: left, it made the next new watch window see two
      // contexts appear at once.
      making.then(late => late.close().catch(() => {}), () => {});
      throw err;
    }
    const added = (await ask(browser, 'Target.getBrowserContexts')).browserContextIds.filter(id => !before.has(id));
    if (added.length !== 1) {
      await bounded(context.close(), limitMs, 'closing a watch window').catch(() => {});
      throw new Error(`new watch window: ${added.length} contexts appeared at once, so it cannot be told apart`);
    }
    const watch = { context, id: added[0], closed: false };
    context.on('close', () => { watch.closed = true; });
    s.watch = watch;
    return watch;
  }

  return {
    async browser() {
      if (current?.isConnected()) return current;
      connecting ??= (async () => {
        current = await connect(`http://127.0.0.1:${port}`);
        return current;
      })().finally(() => { connecting = null; });
      return connecting;
    },
    drop(browser) {
      if (current === browser) current = null;
      dropped.add(browser);
    },
    watchTab(browser) {
      const refused = () => new Error('new watch tab: its connection was dropped after a failed attach');
      return oneAtATime(browser, async () => {
        if (dropped.has(browser)) throw refused();
        const watch = await watchOf(browser);
        const tab = await openBackgroundTab({ session: await sessionOf(browser), context: watch.context, contextId: watch.id,
          minimizedWindow: watch.context.pages().length === 0, limitMs });
        // Dropped while the tab opened (another restaurant's attach failed meanwhile): closed again, so this
        // restaurant attaches on the new connection.
        if (dropped.has(browser)) {
          await bounded(tab.close(), limitMs, 'closing a watch tab').catch(() => {});
          throw refused();
        }
        return tab;
      });
    },
    async inNormalContext({ browser, context, page }) {
      const isNormal = await normalIn(browser);
      return isNormal((await targetInfoOf(context, page, limitMs)).browserContextId);
    },
    normalTab({ browser, context }) {
      return oneAtATime(browser, async () => {
        const isNormal = await normalIn(browser);
        const tab = (await ask(browser, 'Target.getTargets')).targetInfos.find(t => t.type === 'page' && isNormal(t.browserContextId));
        return openBackgroundTab({ session: await sessionOf(browser), context, contextId: tab?.browserContextId, minimizedWindow: !tab, limitMs });
      });
    },
  };
}
