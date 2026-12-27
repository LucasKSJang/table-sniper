import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeDeadTabs } from '../src/browser.mjs';

const PORT = 9399; // the bot Chrome's port in these tests; every connection to it is a fake

// Windows can leave a renderer of the bot Chrome suspended after a standby (seen live). Its tabs never
// answer, and connectOverCDP waits for every tab, so no attach can finish while they are there.
function chromeWithTabs(tabs, { closesAt = 1 } = {}) {
  const asked = [];
  let open = tabs;
  let listsAfterClose = 0;
  const closing = () => asked.some(a => a[1] === 'Target.closeTarget');
  // Chrome answers closeTarget at once; the tab leaves /json/list only after its renderer is torn down.
  const getJson = async path => {
    if (path === '/json/version') return { webSocketDebuggerUrl: 'ws://browser' };
    if (closing() && ++listsAfterClose >= closesAt) open = tabs.filter(t => !asked.some(a => a[2]?.targetId === t.id));
    return open;
  };
  const ask = async (url, method, params) => {
    asked.push([url, method, params]);
    if (method === 'Target.closeTarget') return { id: 1, result: { success: true } };
    return tabs.find(t => t.webSocketDebuggerUrl === url).dead ? null : { id: 1, result: { result: { type: 'number', value: 1 } } };
  };
  return { asked, getJson, ask, lists: () => listsAfterClose };
}
const tab = (id, url, { type = 'page', dead = false } = {}) => ({ id, type, url, webSocketDebuggerUrl: `ws://${id}`, dead });

test('closeDeadTabs closes the tabs that do not answer and leaves the rest', async () => {
  const c = chromeWithTabs([
    tab('A', 'https://www.doordash.com/reservations/r/theeightysix'),
    tab('B', 'https://www.doordash.com/reservations/r/450wbroadway', { dead: true }),
    tab('C', 'https://resy.com/cities/new-york-ny/venues/carbone'),
  ]);
  const closed = await closeDeadTabs({ port: PORT, getJson: c.getJson, ask: c.ask });
  assert.deepEqual(closed, [{ id: 'B', url: 'https://www.doordash.com/reservations/r/450wbroadway' }]);
  assert.deepEqual(c.asked.filter(a => a[1] === 'Target.closeTarget'), [['ws://browser', 'Target.closeTarget', { targetId: 'B' }]]);
});

test("closeDeadTabs asks only tabs: frames, workers and Chrome's own UI are left alone", async () => {
  const c = chromeWithTabs([
    tab('P', 'about:blank'),
    tab('F', 'https://js.stripe.com/v3/m-outer', { type: 'iframe', dead: true }),
    tab('W', 'https://www.google.com/recaptcha/enterprise/webworker.js', { type: 'worker', dead: true }),
    tab('U', 'chrome://omnibox-popup.top-chrome/', { type: 'browser_ui', dead: true }),
  ]);
  assert.deepEqual(await closeDeadTabs({ port: PORT, getJson: c.getJson, ask: c.ask }), []);
  assert.deepEqual(c.asked.map(a => a[0]), ['ws://P']);
});

test('closeDeadTabs closes nothing when no tab answers: closing every tab would close the bot Chrome', async () => {
  const c = chromeWithTabs([tab('A', 'https://www.doordash.com/x', { dead: true }), tab('B', 'about:blank', { dead: true })]);
  assert.deepEqual(await closeDeadTabs({ port: PORT, getJson: c.getJson, ask: c.ask }), []);
  assert.equal(c.asked.filter(a => a[1] === 'Target.closeTarget').length, 0);
});

// A re-attach on a live connection right after the heal could adopt the closing tab before its 'close' fired,
// and keep a dead booking tab.
test('closeDeadTabs returns only once the closed tabs have left Chrome', async () => {
  const c = chromeWithTabs([tab('A', 'about:blank'), tab('B', 'https://www.doordash.com/reservations/r/450wbroadway', { dead: true })], { closesAt: 3 });
  const closed = await closeDeadTabs({ port: PORT, getJson: c.getJson, ask: c.ask, sleep: async () => {} });
  assert.deepEqual(closed.map(t => t.id), ['B']);
  assert.equal(c.lists(), 3);
});

test('closeDeadTabs stops waiting for a closed tab after its time limit', async () => {
  const c = chromeWithTabs([tab('A', 'about:blank'), tab('B', 'https://www.doordash.com/x', { dead: true })], { closesAt: Infinity });
  await closeDeadTabs({ port: PORT, getJson: c.getJson, ask: c.ask, sleep: async () => {}, timeoutMs: 1000 });
  assert.equal(c.lists(), 5);
});

// One connection for the whole bot, one minimized watch window with a tab per restaurant, and every tab the bot
// opens comes in the background (2026-12-12). Without that, the bot Chrome had an anonymous watch window per
// restaurant over the window the user logs in to, and every new tab brought it in front of the app they were in.
import { openBackgroundTab, createChromeLink } from '../src/browser.mjs';
import { botChrome } from './fake-chrome.mjs';
const settle = () => new Promise(r => setImmediate(r));

// The bot Chrome's port is a setting (env.mjs cdpPort). A call that forgot it used to fall back on 9286, which can be
// another bot's Chrome; now it fails at once.
test('every Chrome call needs a port', async t => {
  const reached = [];
  t.mock.method(globalThis, 'fetch', async url => { reached.push(url); return { json: async () => [] }; });
  const connect = async url => { reached.push(url); return botChrome().browser; };
  const { getJson, ask } = chromeWithTabs([]);
  assert.throws(() => createChromeLink({ connect }), { message: 'port is required' });
  await assert.rejects(closeDeadTabs({ getJson, ask }), { message: 'port is required' });
  assert.deepEqual(reached, []);
  await createChromeLink({ port: PORT, connect }).browser();
  await closeDeadTabs({ port: PORT, ask });
  assert.deepEqual(reached, [`http://127.0.0.1:${PORT}`, `http://127.0.0.1:${PORT}/json/list`]);
});

test('a background tab: Chrome opens it behind the app in front, and its own page comes back, not a tab opened meanwhile', async () => {
  for (const report of ['later', 'early']) {
    const c = botChrome({ report });
    const tabP = openBackgroundTab({ session: c.session, context: c.normal, contextId: 'NORMAL' });
    const users = c.normal.add('USER'); // a tab the user opens at the same moment
    const page = await tabP;
    assert.notEqual(page, users);
    assert.match(page.targetId, /^T/);
    assert.deepEqual(c.opened(), [{ url: 'about:blank', browserContextId: 'NORMAL', background: true }]);
  }
});

test('a background tab can open a new window, minimized', async () => {
  const c = botChrome();
  await openBackgroundTab({ session: c.session, context: c.normal, contextId: 'NORMAL', minimizedWindow: true });
  assert.deepEqual(c.opened(), [{ url: 'about:blank', browserContextId: 'NORMAL', background: true, newWindow: true, windowState: 'minimized' }]);
});

test('a background tab Playwright never reports is closed again, and opening it fails', async () => {
  const c = botChrome({ report: 'never' });
  await assert.rejects(openBackgroundTab({ session: c.session, context: c.normal, contextId: 'NORMAL', limitMs: 30 }), /Timeout|no answer/);
  assert.deepEqual(c.sent.filter(s => s[0] === 'Target.closeTarget').map(s => s[1]), [{ targetId: 'T1' }]);
});

// Found 2026-12-12 by the test below: when Chrome never answered the call to open the tab, the wait for its page
// gave up first, with nothing listening, and an unhandled rejection ends the bot's process.
test('a background tab Chrome never answers fails with no answer, and leaves no unhandled rejection', async () => {
  const c = botChrome();
  c.session.send = () => new Promise(() => {});
  await assert.rejects(openBackgroundTab({ session: c.session, context: c.normal, contextId: 'NORMAL', limitMs: 30 }), /no answer/);
  await new Promise(r => setTimeout(r, 60)); // the page wait gives up too, by now
});

test('the link keeps one connection for the whole bot, and connects again once Chrome let it go or an attach dropped it', async () => {
  const worlds = [];
  const link = createChromeLink({ port: PORT, connect: async url => { assert.equal(url, `http://127.0.0.1:${PORT}`); const c = botChrome(); worlds.push(c); return c.browser; } });
  const [a, b, c] = await Promise.all([link.browser(), link.browser(), link.browser()]);
  assert.equal(worlds.length, 1);
  assert.ok(a === b && b === c);
  worlds[0].disconnect();
  const d = await link.browser();
  assert.equal(worlds.length, 2);
  link.drop(a); // an old connection: the current one stays
  assert.equal(await link.browser(), d);
  link.drop(d);
  assert.notEqual(await link.browser(), d);
  assert.equal(worlds.length, 3);
});

test('every watch tab goes into one anonymous context: the first opens a minimized window, the rest join it in the background', async () => {
  const c = botChrome();
  const link = createChromeLink({ port: PORT, connect: async () => c.browser });
  const browser = await link.browser();
  const tabs = await Promise.all([link.watchTab(browser), link.watchTab(browser), link.watchTab(browser)]);
  assert.deepEqual(c.made, ['C1']);
  assert.deepEqual(c.contexts.get('C1').options, { viewport: null }); // Playwright never resizes, so never restores, the window
  assert.equal(new Set(tabs).size, 3);
  assert.ok(tabs.every(t => c.contexts.get('C1').list.includes(t)));
  assert.deepEqual(c.opened(), [
    { url: 'about:blank', browserContextId: 'C1', background: true, newWindow: true, windowState: 'minimized' },
    { url: 'about:blank', browserContextId: 'C1', background: true },
    { url: 'about:blank', browserContextId: 'C1', background: true },
  ]);
});

test('once every watch tab is gone (its window closed), the next one opens the minimized window again', async () => {
  const c = botChrome();
  const link = createChromeLink({ port: PORT, connect: async () => c.browser });
  const browser = await link.browser();
  const tabs = [await link.watchTab(browser), await link.watchTab(browser)];
  for (const t of tabs) await t.close();
  await link.watchTab(browser);
  assert.deepEqual(c.made, ['C1']);
  assert.deepEqual(c.opened().map(o => o.windowState ?? '-'), ['minimized', '-', 'minimized']);
});

test('a watch context Chrome closed is made again, and a new connection gets its own', async () => {
  const worlds = [];
  const link = createChromeLink({ port: PORT, connect: async () => { const c = botChrome(); worlds.push(c); return c.browser; } });
  const first = await link.browser();
  await link.watchTab(first);
  await worlds[0].contexts.get('C1').close();
  await link.watchTab(first);
  assert.deepEqual(worlds[0].made, ['C1', 'C2']);
  worlds[0].disconnect();
  const second = await link.browser();
  await link.watchTab(second);
  assert.deepEqual(worlds[1].made, ['C1']);
  assert.equal(worlds[1].opened()[0].windowState, 'minimized');
});

test('a watch context that cannot be told apart from another made at the same moment is closed, and the tab fails', async () => {
  const c = botChrome();
  const newContext = c.browser.newContext;
  c.browser.newContext = async options => { c.made.push('SOMEONE-ELSE'); return newContext(options); };
  const link = createChromeLink({ port: PORT, connect: async () => c.browser });
  const browser = await link.browser();
  await assert.rejects(link.watchTab(browser), /watch window/);
  assert.equal(c.contexts.get('C2').closed, true);
  assert.deepEqual(c.opened(), []);
});

test('a tab in the normal window opens in the background, in the context no createBrowserContext made', async () => {
  const c = botChrome();
  c.normal.add('LOGIN'); // the tab the user logs in with
  const link = createChromeLink({ port: PORT, connect: async () => c.browser });
  const browser = await link.browser();
  await link.watchTab(browser);
  const tab = await link.normalTab({ browser, context: c.normal });
  assert.ok(c.normal.list.includes(tab));
  assert.deepEqual(c.opened().at(-1), { url: 'about:blank', browserContextId: 'NORMAL', background: true });
});

// A person closes the windows of the bot Chrome to have them out of the way. Playwright's newPage() opened the normal one
// again in front of the app they were in (2026-12-27).
test('with no tab left in the normal window, the next tab opens that window again, minimized and in the background, and the rest join it', async () => {
  const c = botChrome();
  const link = createChromeLink({ port: PORT, connect: async () => c.browser });
  const browser = await link.browser();
  await link.watchTab(browser); // the watch window is still open: no window for a normal tab
  const tabs = [await link.normalTab({ browser, context: c.normal }), await link.normalTab({ browser, context: c.normal })];
  assert.deepEqual(tabs.map(t => t.contextId), ['NORMAL', 'NORMAL']);
  assert.deepEqual(c.opened().slice(1).map(o => [o.background, o.newWindow ?? false, o.windowState ?? '-']), [
    [true, true, 'minimized'], [true, false, '-'],
  ]);
});

// While Chrome does not answer, the restaurants keep asking for tabs (each attach tries again every 30 s), and the
// tabs wait their turn. One whose caller gave up before its turn came is never opened: it would open for nobody,
// and after hours of a stuck Chrome hundreds of them would have opened at once when it answered again.
// Both callers give up at the same moment, so the clock is the test's own: by the real one, a timer can end a millisecond before
// Date.now() says so, and then the second was not over its time yet when its turn came.
test('a tab whose caller gave up while it waited its turn is never opened', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const c = botChrome({ report: 'early' });
  const send = c.session.send;
  let asked = 0;
  c.session.send = (method, params) => {
    if (method !== 'Target.createTarget') return send(method, params);
    asked++;
    return asked === 1 ? new Promise(() => {}) : send(method, params); // Chrome never answers the first
  };
  const link = createChromeLink({ port: PORT, connect: async () => c.browser, limitMs: 40 });
  const browser = await link.browser();
  const first = link.watchTab(browser);
  const second = link.normalTab({ browser, context: c.normal }); // asked at the same moment: it gives up as soon
  await settle();
  assert.equal(asked, 1); // the first waits for Chrome by now, and the second for its turn
  t.mock.timers.tick(40);
  await assert.rejects(first, /no answer/);
  await assert.rejects(second, /no answer/);
  assert.equal(asked, 1);
  await link.watchTab(browser); // a tab asked for now opens as usual
  assert.equal(asked, 2);
});

// Closing a dropped connection's watch window would take every restaurant's watch tab with it, one in the middle
// of a booking included, whichever restaurant's attach had failed. Dropped, a connection is forgotten and opens no
// more watch tabs; the restaurants still watching through it keep theirs, and its window goes once its last tab has.
test('a dropped connection keeps the watch tabs it has and opens no more', async () => {
  const worlds = [];
  const link = createChromeLink({ port: PORT, connect: async () => { const c = botChrome(); worlds.push(c); return c.browser; } });
  const first = await link.browser();
  const tab = await link.watchTab(first);
  link.drop(first);
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual([worlds[0].contexts.get('C1').closed, tab.isClosed()], [false, false]);
  await assert.rejects(link.watchTab(first), /dropped/);
  assert.equal(worlds[0].opened().length, 1);
  const second = await link.browser();
  assert.notEqual(second, first);
  await link.watchTab(second);
  assert.equal(worlds[1].opened()[0].windowState, 'minimized');
});

// A tab already opening when another restaurant's attach dropped its connection.
test('a watch tab that opens while its connection is dropped is closed again, and fails', async () => {
  const c = botChrome();
  const link = createChromeLink({ port: PORT, connect: async () => c.browser });
  const browser = await link.browser();
  const send = c.session.send;
  c.session.send = async (method, params) => {
    const r = await send(method, params);
    if (method === 'Target.createTarget') link.drop(browser);
    return r;
  };
  await assert.rejects(link.watchTab(browser), /dropped/);
  assert.deepEqual(c.contexts.get('C1').pages(), []);
});

// Playwright lists the tabs of contexts another connection made with the normal window's.
test('a tab of the normal window is told apart from a tab of another connection\'s context listed with it', async () => {
  const c = botChrome();
  const login = c.normal.add('LOGIN');
  const other = c.addForeignTab({ url: 'https://www.doordash.com/reservations/r/theeightysix' });
  const link = createChromeLink({ port: PORT, connect: async () => c.browser });
  const browser = await link.browser();
  assert.equal(await link.inNormalContext({ browser, context: c.normal, page: login }), true);
  assert.equal(await link.inNormalContext({ browser, context: c.normal, page: other }), false);
});

// One id that could not be read made the wait for the new tab run out (31 s).
test('a new tab whose id Chrome does not give the first time is still found', async () => {
  const c = botChrome();
  c.flakyIds.add('T1');
  const page = await openBackgroundTab({ session: c.session, context: c.normal, contextId: 'NORMAL', limitMs: 200 });
  assert.equal(page.targetId, 'T1');
});

// A watch context Chrome made after the link gave up on it was left behind, and the next new watch window could
// see two contexts appear and fail.
test('a watch context Chrome makes after the link gave up on it is closed again', async () => {
  const c = botChrome();
  const newContext = c.browser.newContext;
  let late;
  c.browser.newContext = options => new Promise(r => { late = () => r(newContext(options)); });
  const link = createChromeLink({ port: PORT, connect: async () => c.browser, limitMs: 30 });
  const browser = await link.browser();
  await assert.rejects(link.watchTab(browser), /no answer/);
  late();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(c.contexts.get('C1').closed, true);
});

// A tab Chrome opened after the call to open it had given up stayed open, unknown.
test('a background tab Chrome opens after the call gave up is closed again', async () => {
  const c = botChrome({ report: 'never' });
  const send = c.session.send;
  let answer;
  c.session.send = (method, params) => (method === 'Target.createTarget'
    ? new Promise(r => { answer = () => r(send(method, params)); })
    : send(method, params));
  await assert.rejects(openBackgroundTab({ session: c.session, context: c.normal, contextId: 'NORMAL', limitMs: 30 }), /no answer/);
  answer();
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(c.sent.filter(s => s[0] === 'Target.closeTarget').map(s => s[1]), [{ targetId: 'T1' }]);
});

// With the tabs of every connection in one line, a tab stuck on a dropped connection made the attaches on the new
// one fail (and drop it in turn).
test('a tab stuck on one connection does not hold up tabs on the next', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] }); // no time passes until the test says so
  const worlds = [];
  const link = createChromeLink({ port: PORT, connect: async () => { const c = botChrome({ report: 'early' }); worlds.push(c); return c.browser; }, limitMs: 300 });
  const first = await link.browser();
  worlds[0].session.send = () => new Promise(() => {}); // Chrome stopped answering this connection
  const order = [];
  link.watchTab(first).catch(() => order.push('the first gave up'));
  await settle(); // its turn has begun, and it waits on Chrome
  link.drop(first);
  const second = await link.browser();
  link.watchTab(second).then(() => order.push('the second opened'), () => order.push('the second gave up'));
  await settle();
  t.mock.timers.tick(300);
  await settle();
  assert.deepEqual(order, ['the second opened', 'the first gave up']);
});

// Taken for normal, any context no Target.createBrowserContext made would include an incognito window the user
// opens in the bot Chrome. Chrome names its default context: that is the normal one.
test('an incognito window in the bot Chrome is no normal window: its tabs are not taken, and no tab opens in it', async () => {
  const c = botChrome();
  const incognito = c.normal.add('INC', 'INCOGNITO'); // Playwright lists it with the normal window, and first
  const login = c.normal.add('LOGIN');
  const link = createChromeLink({ port: PORT, connect: async () => c.browser });
  const browser = await link.browser();
  assert.equal(await link.inNormalContext({ browser, context: c.normal, page: incognito }), false);
  assert.equal(await link.inNormalContext({ browser, context: c.normal, page: login }), true);
  await link.normalTab({ browser, context: c.normal });
  assert.equal(c.opened().at(-1).browserContextId, 'NORMAL');
});

test('on a Chrome that does not name its default context, the normal one is the one no createBrowserContext made', async () => {
  const c = botChrome({ namesDefault: false });
  const login = c.normal.add('LOGIN');
  const other = c.addForeignTab();
  const link = createChromeLink({ port: PORT, connect: async () => c.browser });
  const browser = await link.browser();
  assert.equal(await link.inNormalContext({ browser, context: c.normal, page: login }), true);
  assert.equal(await link.inNormalContext({ browser, context: c.normal, page: other }), false);
  await link.normalTab({ browser, context: c.normal });
  assert.equal(c.opened().at(-1).browserContextId, 'NORMAL');
});
