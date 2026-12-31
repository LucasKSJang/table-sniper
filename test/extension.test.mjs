import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createStore } from '../src/store.mjs';
import { createDashboard } from '../src/dashboard/server.mjs';
import { writeTokenFile } from '../src/dashboard/token.mjs';
import { createApi } from '../extension/server/api.mjs';
import { TOOLS, createTools } from '../extension/server/tools.mjs';
import { EIGHTYSIX, PRESETS, baseRules, seededDir } from './rules-fixtures.mjs';

// The Claude Desktop extension's tools (extension/server/) over a real dashboard on port 0. The extension finds the
// dashboard by the token file in the bot's data folder, as it does on a person's computer.
const withCarbone = () => ({ ...baseRules(), restaurants: [structuredClone(EIGHTYSIX), { ...structuredClone(PRESETS.carbone), enabled: false }] });
const fleet = { status: () => [{ id: 'eightysix', phase: 'watching' }] };

async function start({ rules = withCarbone(), lookup = null, now, status = fleet.status } = {}) {
  const store = createStore(seededDir('ts-ext-', rules));
  const dash = createDashboard({ store, fleet: { ...fleet, status }, port: 0, lookup, ...(now ? { now } : {}) });
  const port = await dash.listen();
  writeTokenFile(store.dir, { url: `http://127.0.0.1:${port}`, token: dash.token });
  const api = createApi({ dataDir: store.dir });
  return { store, dash, api, tools: createTools(api) };
}
const restaurant = (store, id) => store.readRules().restaurants.find(x => x.id === id);
const ids = store => store.readRules().restaurants.map(x => x.id);
const settle = () => new Promise(r => setImmediate(r));
// Waits that give up, so a call that never settles fails its test instead of keeping a dashboard open.
const within = (p, ms = 2000) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('no answer in time')), ms).unref())]);
async function until(cond, ms = 2000) {
  for (const end = Date.now() + ms; !cond();) {
    if (Date.now() > end) throw new Error('it never happened');
    await new Promise(r => setTimeout(r, 5));
  }
}

test('the extension finds the bot by its token file and writes with no Origin', async () => {
  const { store, dash, tools } = await start();
  try {
    const listed = JSON.parse(await tools.list_restaurants({}));
    assert.deepEqual(listed.restaurants.map(x => x.id), ['eightysix', 'carbone']);
    assert.equal(listed.timeZone, 'America/New_York');
    assert.deepEqual(listed.restaurants[0], { id: 'eightysix', name: 'The Eighty Six', platform: 'doordash', on: true, linkOnly: false,
      testMode: true, wants: [], robotCheck: false, phase: 'watching' });
    const eightysix = restaurant(store, 'eightysix');
    // A PUT from Node's fetch, which sends no Origin header: the dashboard refuses a write whose Origin is not its own.
    await tools.switch_restaurant({ id: 'carbone', on: true });
    assert.equal(restaurant(store, 'carbone').enabled, true);
    assert.deepEqual(restaurant(store, 'eightysix'), eightysix);
  } finally {
    await dash.close();
  }
});

test('the extension reads the token file again after a 403 or a refused connection', async () => {
  const store = createStore(seededDir('ts-ext-', withCarbone()));
  const first = createDashboard({ store, fleet, port: 0, token: 'tok' });
  const port = await first.listen();
  let second = null;
  let third = null;
  try {
    // No token file yet: the bot has never run with this data folder.
    await assert.rejects(createTools(createApi({ dataDir: store.dir })).show_status({}),
      { message: "Start the bot once, or set the data folder in the extension's settings." });
    writeTokenFile(store.dir, { url: `http://127.0.0.1:${port}`, token: 'old' });
    let reads = 0;
    const readFile = (...args) => { reads++; return fs.promises.readFile(...args); };
    const tools = createTools(createApi({ dataDir: store.dir, readFile }));
    await assert.rejects(tools.show_status({}),
      { message: "The bot did not accept the extension's token, even after reading the token file again. Restart the bot, then try again." });
    assert.equal(reads, 2);
    writeTokenFile(store.dir, { url: `http://127.0.0.1:${port}`, token: 'tok' });
    assert.deepEqual(JSON.parse(await tools.show_status({})), fleet.status());
    assert.equal(reads, 3);
    // The bot restarts with a new token, on another port; the old one refuses the connection.
    second = createDashboard({ store, fleet, port: 0, token: 'tok2' });
    const port2 = await second.listen();
    await first.close();
    await settle();
    writeTokenFile(store.dir, { url: `http://127.0.0.1:${port2}`, token: 'tok2' });
    assert.deepEqual(JSON.parse(await tools.show_status({})), fleet.status());
    assert.equal(reads, 4);
    // It restarts once more while two calls are made at once: each reads the file again and is made once more.
    third = createDashboard({ store, fleet, port: 0, token: 'tok3' });
    const port3 = await third.listen();
    await second.close();
    await settle();
    writeTokenFile(store.dir, { url: `http://127.0.0.1:${port3}`, token: 'tok3' });
    const both = await Promise.all([tools.show_status({}), tools.show_status({})]);
    assert.deepEqual(both.map(text => JSON.parse(text)), [fleet.status(), fleet.status()]);
    assert.equal(reads, 6);
    // The bot stops, and nothing listens at the url the file names.
    await third.close();
    await settle();
    await assert.rejects(tools.show_status({}), { message: `The bot is not running at http://127.0.0.1:${port3}.` });
  } finally {
    await first.close();
    await second?.close();
    await third?.close();
  }
});

test('a sixth restaurant is refused with the bot\'s words', async () => {
  const rules = withCarbone();
  for (let i = 1; i <= 4; i++) {
    rules.restaurants.push({ ...structuredClone(PRESETS.carbone), id: `c${i}`, name: `C${i}`, enabled: true,
      schedule: { ...PRESETS.carbone.schedule, fastWindows: [{ start: `0${i}:00`, end: `0${i}:05` }], fastIntervalSec: { min: 12, max: 15 } } });
  }
  const { store, dash, tools } = await start({ rules });
  try {
    assert.equal(store.readRules().restaurants.filter(x => x.enabled).length, 5);
    await assert.rejects(tools.switch_restaurant({ id: 'carbone', on: true }), /Up to 5 restaurants can be on at once/);
    assert.equal(restaurant(store, 'carbone').enabled, false);
  } finally {
    await dash.close();
  }
});

test('set_wanted_times replaces the wanted times', async () => {
  const { store, dash, tools } = await start();
  try {
    const wants = [{ days: ['fri', 'sat'], from: '18:00', to: '21:00' }, { days: ['sun'], from: null, to: null }];
    assert.equal(await tools.set_wanted_times({ id: 'carbone', wants }), 'The wanted days and times of Carbone are replaced.');
    assert.deepEqual(restaurant(store, 'carbone').wants,
      [{ days: ['fri', 'sat'], timeFrom: '18:00', timeTo: '21:00' }, { days: ['sun'], timeFrom: null, timeTo: null }]);
    // list_restaurants gives them in the shape set_wanted_times takes, so Claude can pass an entry back as it is.
    const listed = JSON.parse(await tools.list_restaurants({}));
    assert.deepEqual(listed.restaurants.find(x => x.id === 'carbone').wants, wants);
  } finally {
    await dash.close();
  }
});

test("pause and resume go through the bot's endpoints", async () => {
  const calls = [];
  const api = { request: async (method, path, opts = {}) => {
    calls.push([method, path, opts.body, opts.headers]);
    return path === '/api/pause'
      ? { status: 200, body: { pause: {}, text: '⏸ Paused until Tue 12/22 7:00 AM (New York time).' }, headers: {} }
      : { status: 200, body: { resumed: 1, text: '▶ Watching again.' }, headers: {} };
  } };
  const tools = createTools(api);
  assert.equal(await tools.pause({ until: '7am' }), '⏸ Paused until Tue 12/22 7:00 AM (New York time).');
  assert.equal(await tools.resume({}), '▶ Watching again.');
  assert.deepEqual(calls, [['POST', '/api/pause', { kind: '7am' }, undefined], ['POST', '/api/resume', undefined, undefined]]);
  // The bot's refusal of a kind is passed on as it is; the extension makes no second check.
  const refusing = createTools({ request: async () => ({ status: 400, body: { errors: ['kind must be 1h, 7am or inf.'] }, headers: {} }) });
  await assert.rejects(refusing.pause({ until: 'week' }), /^Error: kind must be 1h, 7am or inf\.$/);
});

test('pause and resume change the rules of a real bot', async () => {
  const { store, dash, tools } = await start();
  try {
    assert.match(await tools.pause({ until: 'inf' }), /Paused until you resume/);
    assert.equal(store.readRules().pauses.length, 1);
    assert.equal(await tools.resume({}), '▶ Watching again.');
    assert.deepEqual(store.readRules().pauses, []);
    assert.equal(await tools.resume({}), 'Nothing is paused right now.');
  } finally {
    await dash.close();
  }
});

test("remove_restaurant sends the DELETE and passes the bot's words on", async () => {
  const { store, dash, tools } = await start({ rules: { ...withCarbone(), restaurants: [structuredClone(EIGHTYSIX), { ...structuredClone(PRESETS.carbone), enabled: true }] } });
  try {
    await assert.rejects(tools.remove_restaurant({ id: 'carbone' }), /^Error: Switch Carbone off before removing it\.$/);
    assert.ok(ids(store).includes('carbone'));
    await assert.rejects(tools.remove_restaurant({ id: 'nope' }), /^Error: That restaurant is not on the list\.$/);
  } finally {
    await dash.close();
  }
});

// The bot keeps a restaurant whose table waits for an answer, and says so in its words.
test('remove_restaurant passes on why a restaurant with a table waiting is kept', async () => {
  const status = () => [{ id: 'eightysix', phase: 'watching' },
    { id: 'carbone', phase: 'holding', awaiting: { holdId: 'h1', slot: { date: '2026-12-26', time: '19:30', partySize: 2 } }, hold: null }];
  const { store, dash, tools } = await start({ status });
  try {
    await assert.rejects(tools.remove_restaurant({ id: 'carbone' }),
      /^Error: Carbone has a table waiting for your answer\. Answer it first, then remove the restaurant\.$/);
    assert.ok(ids(store).includes('carbone'));
  } finally {
    await dash.close();
  }
});

test('remove_restaurant removes a switched-off restaurant, and escapes its id', async () => {
  const { store, dash, tools } = await start();
  try {
    assert.equal(await tools.remove_restaurant({ id: 'carbone' }), 'Removed Carbone from the list.'); // by its name, not its id
    assert.deepEqual(ids(store), ['eightysix']);
    const calls = [];
    const spy = createTools({ request: async (method, path) => { calls.push([method, path]); return { status: 404, body: { errors: ['That restaurant is not on the list.'] }, headers: {} }; } });
    await assert.rejects(spy.remove_restaurant({ id: 'a/b ?' }));
    assert.deepEqual(calls, [['DELETE', '/api/restaurants/a%2Fb%20%3F']]);
  } finally {
    await dash.close();
  }
});

// Two restaurants of one page, and one on Resy: all invented.
const QUILLFISH_LINK = 'https://www.doordash.com/reservations/r/quillfishny';
const QUILLFISH = '22222222-2222-4222-8222-222222222222';
const STEAK = '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f';

// A pasted restaurant has no release time, and no tool can give it one: Claude is told where the person does.
const NO_RELEASE = 'The bot doesn\'t know when its new tables come out. If the restaurant announces a time, ask the person to open it on the dashboard and enter that time and the number of days ahead under "When new tables come out". That can only be done there.';

test('add_restaurant asks for the release time of a restaurant only where the bot has none', async () => {
  const { dash, tools } = await start();
  try {
    assert.equal(await tools.add_restaurant({ link: 'https://resy.com/cities/new-york-ny/venues/lilia' }),
      'Added Lilia to the list with the id lilia. It starts switched off, sending links only and in test mode.');
    assert.ok((await tools.add_restaurant({ link: 'https://www.doordash.com/reservations/r/thecornerstore' })).endsWith(` in test mode. ${NO_RELEASE}`));
  } finally {
    await dash.close();
  }
});

test('add_restaurant passes on the bot\'s choice of restaurants', async () => {
  // The quillfishny page serves two restaurants: with no store id the lookup answers the choice, with one it finds that store.
  const choices = [{ storeId: QUILLFISH, name: 'Quillfish NYC' }, { storeId: STEAK, name: 'Quillfish Steak' }];
  const lookup = { resolve: async (parsed, { storeId }) => (storeId
    ? { ok: true, found: { platform: 'doordash', name: choices.find(c => c.storeId === storeId).name, doordash: { slug: 'quillfishny', storeId }, robotCheck: false } }
    : { ok: true, choices }) };
  const { store, dash, tools } = await start({ lookup });
  try {
    const text = await tools.add_restaurant({ link: QUILLFISH_LINK });
    for (const word of ['Quillfish NYC', QUILLFISH, 'Quillfish Steak', STEAK, 'store_id']) assert.ok(text.includes(word), word);
    assert.deepEqual(ids(store), ['eightysix', 'carbone']);
    // The second call, with the store the person chose, adds it; once it is listed, the bot refuses it with its id.
    assert.equal(await tools.add_restaurant({ link: QUILLFISH_LINK, store_id: QUILLFISH }),
      `Added Quillfish NYC to the list with the id quillfishnyc. It starts switched off, sending links only and in test mode. ${NO_RELEASE}`);
    assert.deepEqual(ids(store), ['eightysix', 'carbone', 'quillfishnyc']);
    assert.deepEqual(restaurant(store, 'quillfishnyc').doordash, { slug: 'quillfishny', storeId: QUILLFISH });
    assert.equal(await tools.add_restaurant({ link: QUILLFISH_LINK, store_id: QUILLFISH }),
      'That restaurant is already on the list. Its id on the list is quillfishnyc.');
    assert.deepEqual(ids(store), ['eightysix', 'carbone', 'quillfishnyc']);
  } finally {
    await dash.close();
  }
});

test('add_restaurant passes on what to do with an older Resy link', async () => {
  const { store, dash, tools } = await start();
  try {
    await assert.rejects(tools.add_restaurant({ link: 'https://resy.com/cities/ny/lilia?date=2027-01-21&seats=2' }),
      { message: 'That is an older kind of Resy link. Open it in your browser, then copy the address from there and paste it here.' });
    assert.deepEqual(ids(store), ['eightysix', 'carbone']);
  } finally {
    await dash.close();
  }
});

test('the manifest lists the extension\'s tools and its version', () => {
  const read = file => JSON.parse(fs.readFileSync(new URL(`../extension/${file}`, import.meta.url), 'utf8'));
  const manifest = read('manifest.json');
  assert.deepEqual(manifest.tools, TOOLS);
  assert.equal(manifest.version, read('package.json').version);
  const lock = read('package-lock.json');
  assert.deepEqual([lock.version, lock.packages[''].version], [manifest.version, manifest.version]);
  // A removal takes the record of a booking with it, which Claude can tell the person before it is done.
  assert.match(TOOLS.find(t => t.name === 'remove_restaurant').description, /any booking it has recorded\. A reservation the person has at the restaurant stays\./);
  // Its description names every change the tools make.
  for (const verb of ['list', 'add', 'remove', 'switch on and off', 'pause', 'resume']) assert.match(manifest.description, new RegExp(`\\b${verb}\\b`), verb);
});

const MARROWBYS_LINK = 'https://resy.com/cities/new-york-ny/venues/marrowbys';
const MARROWBYS = { platform: 'resy', name: "Marrowby's", resy: { venueId: 900001, slug: 'marrowbys', location: 'new-york-ny' }, robotCheck: false };
// A lookup that answers found only once its signal is aborted, as one whose call was already out could. releaseAll
// answers every call still waiting, so a failing test leaves no request open.
function abortableLookup() {
  const signals = [];
  const releases = [];
  let firstCall;
  const asked = new Promise(r => { firstCall = r; });
  const lookup = { resolve: (parsed, { signal }) => new Promise(r => {
    const release = () => r({ ok: true, found: MARROWBYS });
    signals.push(signal);
    releases.push(release);
    if (signal.aborted) release();
    else signal.addEventListener('abort', release, { once: true });
    firstCall();
  }) };
  return { lookup, signals, asked, releaseAll: () => releases.forEach(release => release()) };
}

// Claude cancels the call while the bot looks the restaurant up.
test('a cancelled add_restaurant call adds nothing', { timeout: 10_000 }, async () => {
  const held = abortableLookup();
  const { store, dash, tools } = await start({ lookup: held.lookup });
  try {
    const before = ids(store);
    const cancel = new AbortController();
    const call = tools.add_restaurant({ link: MARROWBYS_LINK }, { signal: cancel.signal });
    await within(held.asked);
    cancel.abort();
    await assert.rejects(within(call), { name: 'AbortError' });
    await until(() => held.signals[0].aborted);
    await settle();
    await settle();
    assert.deepEqual(ids(store), before);
    assert.equal(held.signals[0].aborted, true);
  } finally {
    held.releaseAll();
    await dash.close();
  }
});

test('an add_restaurant call cut off by its time limit says that nothing was added', { timeout: 10_000 }, async () => {
  const held = abortableLookup();
  const { store, dash, api } = await start({ lookup: held.lookup });
  try {
    const before = ids(store);
    // The wrapper records the time limit the tool asks for, then shortens it.
    const limits = [];
    const tools = createTools({ request: (method, path, options) => {
      limits.push(options.timeoutMs);
      return api.request(method, path, { ...options, timeoutMs: 500 });
    } });
    await assert.rejects(within(tools.add_restaurant({ link: MARROWBYS_LINK })),
      { message: 'The lookup took longer than Claude can wait, so nothing was added. Paste the link on the dashboard instead, or try again in a few minutes.' });
    assert.deepEqual(limits, [55_000]);
    await within(held.asked);
    await until(() => held.signals[0].aborted);
    await settle();
    await settle();
    assert.deepEqual(ids(store), before);
  } finally {
    held.releaseAll();
    await dash.close();
  }
});

// A chat command or the page changes the rules between a tool's read and its write.
test('a write refused because the rules changed meanwhile is read and applied once more, never more', async () => {
  const { store, dash } = await start();
  try {
    let changesMeanwhile = 1;
    const writes = [];
    const meddling = async (url, init) => {
      const res = await fetch(url, init);
      if (init.method === 'PUT') writes.push(res.status);
      if (init.method === 'GET' && new URL(url).pathname === '/api/rules' && changesMeanwhile-- > 0) {
        const r = store.readRules();
        r.restaurants[0].testMode = !r.restaurants[0].testMode;
        store.writeRules(r, 'telegram');
      }
      return res;
    };
    const tools = createTools(createApi({ dataDir: store.dir, fetch: meddling }));
    await tools.switch_restaurant({ id: 'carbone', on: true });
    assert.deepEqual(writes, [409, 200]);
    assert.equal(restaurant(store, 'carbone').enabled, true);
    assert.equal(restaurant(store, 'eightysix').testMode, false); // the change made meanwhile is kept
    changesMeanwhile = Infinity;
    writes.length = 0;
    await assert.rejects(tools.switch_restaurant({ id: 'carbone', on: false }),
      { message: 'The rules changed again while saving, so nothing was changed. Call the tool again.' });
    assert.deepEqual(writes, [409, 409]);
    assert.equal(restaurant(store, 'carbone').enabled, true);
  } finally {
    await dash.close();
  }
});

// Claude makes independent tool calls at once, as for "switch on these three".
test('rule writes made at once wait their turn, so all of them land', async () => {
  const rules = withCarbone();
  for (let i = 1; i <= 3; i++) {
    rules.restaurants.push({ ...structuredClone(PRESETS.carbone), id: `c${i}`, name: `C${i}`, enabled: false,
      schedule: { ...PRESETS.carbone.schedule, fastWindows: [{ start: `0${i}:00`, end: `0${i}:05` }], fastIntervalSec: { min: 12, max: 15 } } });
  }
  const { store, dash } = await start({ rules });
  try {
    const asked = [];
    const writes = [];
    const counting = async (url, init) => {
      asked.push(`${init.method} ${new URL(url).pathname}`);
      const res = await fetch(url, init);
      if (init.method === 'PUT') writes.push(res.status);
      return res;
    };
    const tools = createTools(createApi({ dataDir: store.dir, fetch: counting }));
    const texts = await Promise.all(['c1', 'c2', 'c3'].map(id => tools.switch_restaurant({ id, on: true })));
    assert.deepEqual(texts, ['C1 is switched on.', 'C2 is switched on.', 'C3 is switched on.']);
    assert.deepEqual(writes, [200, 200, 200]);
    // A call that fails, or one cancelled while it waits, holds up none of the calls after it; the cancelled one asks the
    // bot nothing.
    asked.length = 0;
    writes.length = 0;
    const cancel = new AbortController();
    const calls = [
      tools.switch_restaurant({ id: 'nope', on: true }),
      tools.switch_restaurant({ id: 'c1', on: false }, { signal: cancel.signal }),
      tools.switch_restaurant({ id: 'c2', on: false }),
    ];
    cancel.abort();
    const [unknown, cancelled, last] = await Promise.allSettled(calls);
    assert.equal(unknown.reason?.message, 'No restaurant on the list has the id "nope". list_restaurants gives the ids.');
    assert.equal(cancelled.reason?.name, 'AbortError');
    assert.equal(last.value, 'C2 is switched off.');
    assert.deepEqual(asked, ['GET /api/rules', 'GET /api/rules', 'PUT /api/rules']);
    assert.deepEqual(writes, [200]);
    assert.deepEqual(store.readRules().restaurants.filter(x => x.enabled).map(x => x.id), ['eightysix', 'c1', 'c3']);
  } finally {
    await dash.close();
  }
});
