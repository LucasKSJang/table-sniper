import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as boardModule from '../src/dashboard/board.mjs';
import { offlineLine, footerLine, tickerLines } from '../src/dashboard/board.mjs';

const html = fs.readFileSync(new URL('../src/dashboard/index.html', import.meta.url), 'utf8');
const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

test('the dashboard script compiles', () => {
  const js = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
  assert.doesNotThrow(() => new vm.Script(js));
});

// The board is the home view. Its logic lives in board.mjs, which the one classic script loads once; runPage below swaps
// that one import for the module this test imported. glass.mjs draws how the windows come and go.
test('the page loads board.mjs once, and glass.mjs', () => {
  assert.equal(script.split("import('/board.mjs')").length - 1, 1);
  assert.equal(script.split("import('/glass.mjs')").length - 1, 1);
  assert.equal((html.match(/<script\b/g) ?? []).length, 1);
});

test("the board's sections are present", () => {
  for (const id of ['board-header', 'next-drop', 'tickets', 'watching', 'off-chips', 'tables-seen', 'ticker', 'footer']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
});

test('Doto loads from the repo', () => {
  const face = /@font-face \{[^}]*\}/.exec(html)?.[0] ?? '';
  assert.match(face, /font-family: 'Doto'/);
  assert.match(face, /url\('\/assets\/doto\.woff2'\)/);
  assert.match(face, /font-weight: 600 900/); // one variable file serves every weight
  assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic|<script src="http/);
  assert.doesNotMatch(html, /\b(?:src|href)="(?:https?:)?\/\/|url\(['"]?(?:https?:)?\/\//); // no request leaves the computer
});

test('plates crossfade and stop under reduced motion', () => {
  for (const n of [1, 2, 3]) assert.match(html, new RegExp(`<img class="d${n}" src="/assets/plate-${n}\\.jpg" alt="">`));
  assert.match(html, /\.photo img \{[^}]*animation: plate 18s infinite/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\) \{[^@]*animation: none/);
});

test('stacks below 760px', () => {
  const small = /@media \(max-width: 760px\) \{([^@]*?)\n\}/.exec(html)?.[1] ?? '';
  assert.match(small, /\.tickets \{[^}]*flex-direction: column/); // the tickets stack
  assert.match(small, /\.watch-row \{[^}]*grid-template-areas/); // each row folds onto two lines
  assert.match(small, /\.photo \{[^}]*width: 620px/);
});

// What the first look in a real browser fixed.
test('the countdown takes its size from its column, and below 760px from the screen', () => {
  assert.match(html, /\.drop-text \{[^}]*container-type: inline-size/);
  assert.match(html, /\.countdown \{[^}]*font-size: clamp\(52px, 22\.2cqi, 136px\)/); // never under the tickets beside it
  const small = /@media \(max-width: 760px\) \{([^@]*?)\n\}/.exec(html)?.[1] ?? '';
  assert.match(small, /\.countdown \{ font-size: clamp\(52px, 16vw, 136px\); \}/);
});

test('the page names its own icon, so the browser asks for no favicon.ico', () => {
  assert.match(html, /<link rel="icon" href="data:image\/svg\+xml,[^"]+">/);
});

test('the board stays still behind an open sheet, drawer or dialog', () => {
  assert.match(html, /html:has\(body > \.sheet:not\(\[hidden\]\)\) \{[^}]*overflow: hidden/);
  for (const id of ['add-sheet', 'panel', 'settings', 'dialog']) assert.match(html, new RegExp(`\\n<div id="${id}" class="sheet\\b`), id);
});

test('below 760px the pause menu opens under Pause all, inside the screen', () => {
  const small = /@media \(max-width: 760px\) \{([^@]*?)\n\}/.exec(html)?.[1] ?? '';
  assert.match(small, /\.pause-wrap \{[^}]*position: static/); // the header pill places the menu, wherever Pause all wraps to
  assert.match(small, /\.menu \{[^}]*right: 8px; width: min\(320px, calc\(100% - 16px\)\)/);
  // Where anchor positioning runs, the menu follows Pause all along its row, kept 8px inside the pill.
  const anchored = /@supports \(anchor-name: --pause-all\) \{\s*@media \(max-width: 760px\) \{([^@]*?)\n {2}\}\n\}/.exec(html)?.[1] ?? '';
  assert.match(anchored, /#pause-all \{ anchor-name: --pause-all; \}/);
  assert.match(anchored, /\.menu \{ position-anchor: --pause-all; left: clamp\(8px, anchor\(left\), calc\(100% - 208px\)\); right: auto; width: 200px; \}/);
});

test('a range keeps its two inputs together, and the rules fold below 760px', () => {
  for (const [from, to] of [['w-tfrom', 'w-tto'], ['r-from', 'r-to'], ['r-tfrom', 'r-tto'], ['w-min', 'w-max'], ['w-sfrom', 'w-sto']]) {
    assert.match(html, new RegExp(`<span class="pair"><input id="${from}"[^>]*> to <input id="${to}"[^>]*></span>`), from);
  }
  assert.match(html, /<input id="p-from"[^>]*> to <input id="p-to"[^>]*>/);
  const small = /@media \(max-width: 760px\) \{([^@]*?)\n\}/.exec(html)?.[1] ?? '';
  assert.match(small, /\.row > \.pair \{[^}]*flex: 1 1 100%/);
  assert.match(small, /#rules tr \{[^}]*display: grid/); // a rule per card, its Delete beside it
  assert.match(small, /#rules-box thead \{[^}]*display: none/);
  const narrowest = /@media \(max-width: 374px\) \{([^@]*?)\n\}/.exec(html)?.[1] ?? '';
  assert.match(narrowest, /\.pair \{ flex-wrap: wrap; \}/);
});

test('the slow interval input follows the platform minimum', () => {
  assert.match(html, /SLOW_MIN = \{ doordash: 1, resy: 1 \}/); // DoorDash's pacer caps the rate (2026-10-22)
  assert.match(html, /\$\('w-every'\)\.min = SLOW_MIN\[x\.platform\]/);
});

// Every restaurant of the list has a switch, red when it is on, and only so many can be on.
import { ON_MAX, TOO_MANY_ON, validateRules } from '../src/rules.mjs';
import { msg, statusText } from '../src/messages.mjs';

test('the page caps how many are on with the same number and words as the server', () => {
  assert.match(html, /const ON_MAX = Number\('__ON_MAX__'\)/);
  const words = /const TOO_MANY_ON = `([^`]+)`/.exec(html)?.[1];
  assert.equal(words?.replace('${ON_MAX}', String(ON_MAX)), TOO_MANY_ON);
});

test('the settings no longer switch a restaurant: saving them keeps its switch as it is', () => {
  assert.doesNotMatch(html, /id="s-on"/);
  assert.doesNotMatch(html, /enabled: \$\('s-on'\)/);
});

// 2026-10-22: a restaurant can watch several party sizes ("2,4").
test('the party field shows and saves several party sizes', () => {
  assert.match(html, /<input id="s-party" placeholder="2" aria-labelledby="party-title" aria-describedby="party-how">/);
  assert.equal(html.match(/partySize: sizes\[0\], partySizes: sizes/g).length, 2); // its own Save, and Save settings
});

// Slot dates and times are wall-clock strings in the bot's zone: the page reads them from their parts, never through
// new Date(), which would read them in the browser's zone.
test('the page never reads a slot date through the browser zone', () => {
  const uses = [...script.matchAll(/new Date\(([^)]*)\)/g)].map(m => m[1]);
  for (const u of uses) assert.match(u, /^(Date\.UTC\(|Date\.now\(|iso$|ms$)/, u);
  assert.doesNotMatch(script, /Date\.parse\([^)]*\b(date|time|slot)\b/);
});

// The page's script runs here against a small stand-in for the browser: elements exist only for the ids the page has (plus
// the ones the script makes), and the API answers as the server does.
import { baseRules, PRESETS as NEUTRAL, EIGHTYSIX } from './rules-fixtures.mjs';
import { CATALOG, catalogEntry, catalogView, fromCatalog } from '../src/catalog.mjs';
import { newRestaurant } from '../src/adding.mjs';
// Switched on and out of test mode, as most of the tests below need them.
const PRESETS = Object.fromEntries(Object.entries(NEUTRAL).map(([id, x]) => [id, { ...x, enabled: true, testMode: false }]));

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
const EMPTY_REPORT = { ticks: 0, appearances: 0, byHour: {}, byOffset: {} };
const BOARD = (extra = {}) => ({ nextDrop: null, pause: null, channels: ['Telegram'], onCount: 1, rosterCount: 1, week: [], ...extra });
// The next drop as the board gives it: at, when the tables come out, and from, when the bot begins to check fast for them.
const DROP = (id, name, at) => ({ id, name, at, from: new Date(Date.parse(at) - 120_000).toISOString() });

// What the stand-in elements hold: their children, texts among them, and attributes. As in a browser, an element's text is that
// of everything in it, and setting it replaces all of that by one text.
const textOf = n => (n == null ? '' : typeof n !== 'object' ? String(n) : n.text ?? n.children.map(textOf).join(''));
const walk = (n, out = []) => {
  if (n && typeof n === 'object') {
    out.push(n);
    for (const c of n.children ?? []) walk(c, out);
  }
  return out;
};
const hasClass = (n, cls) => typeof n.className === 'string' && n.className.split(' ').includes(cls);
const allByClass = (n, cls) => walk(n).filter(x => hasClass(x, cls));
const byClass = (n, cls) => allByClass(n, cls)[0];
const buttonsIn = n => walk(n).filter(x => x.tag === 'button');

// A request that never answers: like a browser's fetch, it ends only when the page aborts it.
function hang(signal, request = {}) {
  request.open = true;
  return new Promise((_, reject) => signal?.addEventListener('abort', () => {
    request.open = false;
    reject(new DOMException('This operation was aborted', 'AbortError'));
  }));
}

async function runPage(rules, {
  putStatus = 200, zone = 'America/New_York', city = 'New York', status = [], postReply = { result: 'accepted', text: 'Done.' },
  report = EMPTY_REPORT, addReply = null, board = BOARD(), catalog = null, events = [], now = null,
  pauseReply = { pause: null, text: 'Paused.' }, resumeReply = { resumed: 1, text: 'Resumed.' }, statusHangs = false,
  narrow = false, // a window 760px wide or narrower, where the layout stacks
  start = {}, // what `live` holds from the start: a board that is late or fails, a refused read
  translated = false, // the browser translates the page
  printing = false, // a new ticket's print animation runs until endPrints(); else nothing animates, as under reduced motion
  glass = null, // what glass.mjs gives; null: the browser can't load it
} = {}) {
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
  const tags = new Map([...html.matchAll(/<([a-z][a-z0-9]*)\b[^>]*\sid="([^"]+)"/g)].map(m => [m[2], m[1]]));
  const startTags = new Map([...html.matchAll(/<[a-z][^>]*\sid="([^"]+)"[^>]*>/g)].map(m => [m[1], m[0]]));
  const startTexts = new Map([...html.matchAll(/<([a-z][a-z0-9]*)\b[^>]*\sid="([^"]+)"[^>]*>([^<]*)<\/\1>/g)].map(m => [m[2], m[3]]));
  const doc = { activeElement: null }; // the element with focus: focus() moves it
  // The browser's page translation: a moment after the page writes a text, unless it is marked translate="no", another one
  // stands in its place, in <font><font>. swaps: each text it took, in order.
  const swaps = [];
  let due = false;
  const wrote = () => { if (translated && !due) { due = true; setImmediate(() => { due = false; for (const e of els.values()) translate(e); }); } };
  const translate = e => {
    if (e.attrs.translate === 'no' || e.tag === 'font') return;
    e.children = e.children.map(n => {
      if (n.text === undefined) { translate(n); return n; }
      if (!n.text.trim()) return n;
      swaps.push(n.text);
      const [outer, inner] = [make('font'), make('font')];
      inner.children = [{ text: `«${n.text}»` }];
      outer.children = [inner];
      documentChanged();
      return outer;
    });
  };
  // The browser's observers. A change of the document is told before the next task starts, whoever made it; one of a size, when
  // the page is laid out again and before it is painted (frame() below). size: what live.layout says, [x, y, width, height].
  const watchers = { document: new Set(), size: new Set() };
  const sizeOf = e => live.layout(e).slice(2).join('x');
  let telling = false;
  const documentChanged = () => {
    if (telling) return;
    telling = true;
    queueMicrotask(() => { telling = false; for (const fn of watchers.document) fn([]); });
  };
  class MutationObserver {
    constructor(fn) { this.fn = fn; }
    observe(target, how) { if (target === els.get('page') && ['subtree', 'childList', 'characterData', 'attributes'].every(k => how[k])) watchers.document.add(this.fn); }
  }
  class ResizeObserver {
    constructor(fn) { this.fn = fn; this.told = new Map(); watchers.size.add(this); }
    observe(e, how) { assert.equal(how?.box, 'border-box'); this.told.set(e, null); } // what it is told first: that it is there
    unobserve(e) { this.told.delete(e); }
    disconnect() { this.told.clear(); }
  }
  // entered: how often an element was put in. Each time, a browser starts its animations over, and the focus in it is lost.
  const enter = xs => {
    for (const x of xs) if (x?.tag) x.entered = (x.entered ?? 0) + 1;
    documentChanged();
    wrote();
  };
  const make = tag => {
    const e = {
      tag, tagName: tag.toUpperCase(), children: [], style: {}, attrs: {}, value: '', checked: false, hidden: false, disabled: false, className: '', title: '',
      get textContent() { return textOf(this); },
      set textContent(t) { this.replaceChildren(...(t === '' ? [] : [{ text: String(t) }])); },
      append(...xs) { this.children.push(...xs); enter(xs); },
      replaceChildren(...xs) { this.children = xs; enter(xs); },
      removeChild(x) { this.children = this.children.filter(c => c !== x); documentChanged(); },
      offsetParent: null, get offsetLeft() { return live.layout(this)[0]; }, get offsetTop() { return live.layout(this)[1]; },
      get offsetWidth() { return live.layout(this)[2]; }, get offsetHeight() { return live.layout(this)[3]; },
      getBoundingClientRect() { const [left, top, width, height] = live.layout(this); return { left, top, right: left + width, bottom: top + height }; },
      insertBefore(x, next) { this.removeChild(x); this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, x); enter([x]); },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      removeAttribute(k) { delete this.attrs[k]; },
      focus(how) { doc.activeElement = e; e.focusedWith = how; },
      // The element's own running animations, as the browser reports them: only a printing ticket has one.
      getAnimations() { return live.printing && e.className.split(' ').includes('print') ? [e.print ??= printOf()] : []; },
    };
    const list = () => e.className.split(' ').filter(Boolean);
    e.classList = {
      add: (...cs) => { e.className = [...new Set([...list(), ...cs])].join(' '); },
      remove: (...cs) => { e.className = list().filter(c => !cs.includes(c)).join(' '); },
      toggle: (c, force) => {
        const on = force === undefined ? !list().includes(c) : Boolean(force);
        if (on) e.classList.add(c); else e.classList.remove(c);
        return on;
      },
      contains: c => list().includes(c),
    };
    return e;
  };
  const els = new Map([...ids].map(id => {
    const tag = startTags.get(id) ?? '';
    const e = Object.assign(make(tags.get(id) ?? 'div'), { hidden: /\shidden(?=[\s>])/.test(tag) });
    if (startTexts.get(id)) e.children = [{ text: startTexts.get(id) }];
    const said = /\stranslate="([^"]*)"/.exec(tag);
    if (said) e.attrs.translate = said[1];
    return [id, e];
  }));
  const reply = (body, headers = {}, code = 200) => ({ ok: code < 400, status: code, json: async () => body, headers: { get: k => headers[k] ?? null } });
  // conflict: another writer (the chat, another tab) changes the rules just before the page's next write, which the bot
  // then refuses (409). mutate: another writer changes them just before the page's next read, so the page reads the
  // change with its new revision. putReply: answers a write in the bot's place, [code, body], or null to let it through.
  const prints = []; // the print animations reported so far; endPrints() ends them
  const printOf = () => {
    let end;
    const finished = new Promise(resolve => { end = resolve; });
    prints.push(end);
    return { animationName: 'print', finished };
  };
  const live = { status, board, events, catalog, statusFails: false, statusHangs, statusRequests: [], now, narrow, printing,
    layout: () => [0, 0, 0, 0], // where an element stands and how large it is: [x, y, width, height]
    forbidden: false, rulesHang: false, conflict: null, mutate: null, putReply: null, deleteReply: null, deleteFails: false, reloads: 0, boardWaits: null, boardFails: false, rulesWait: null, rulesFail: false, ...start };
  const puts = []; // the writes the bot took
  const tries = []; // every write the page sent, taken or refused
  const posts = [];
  const deletes = [];
  const calls = [];
  const log = []; // requests and alerts, in order
  let current = structuredClone(rules);
  let version = 0; // the rules' revision: every write on the bot moves it on
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, url });
    log.push(`${method} ${url}`);
    if (live.forbidden && method === 'GET') return reply({ error: 'bad token' }, {}, 403); // the bot restarted: a new token
    if (method === 'PUT' && url === '/api/rules') {
      const body = JSON.parse(init.body);
      tries.push({ body: structuredClone(body), rev: init.headers['x-rules-rev'] });
      if (live.conflict) {
        live.conflict(current);
        live.conflict = null;
        version += 1;
        return reply({ errors: [msg.rulesChanged(['telegram'])] }, {}, 409);
      }
      if (init.headers['x-rules-rev'] !== `rev${version}`) return reply({ errors: [msg.rulesChanged(['telegram'])] }, {}, 409); // made from an older copy
      const answer = live.putReply?.(body);
      if (answer) return reply(answer[1], {}, answer[0]);
      if (putStatus >= 400) return reply({ error: 'Could not write rules.json' }, {}, putStatus);
      puts.push({ body: structuredClone(body), rev: init.headers['x-rules-rev'] });
      current = body;
      version += 1;
      const rev = `rev${version}`;
      if (live.putWaits) await live.putWaits; // the bot has it already, and the page has not heard so yet
      return reply({ ok: true }, { 'x-rules-rev': rev });
    }
    if (url === '/api/rules') {
      if (live.rulesHang) return hang(init.signal);
      if (live.rulesWait) await live.rulesWait;
      if (live.rulesFail) throw new TypeError('Failed to fetch');
      if (live.mutate) {
        live.mutate(current);
        live.mutate = null;
        version += 1;
      }
      return reply(structuredClone(current), { 'x-rules-rev': `rev${version}` });
    }
    if (url === '/api/status') {
      if (live.statusFails) throw new TypeError('Failed to fetch');
      if (live.statusHangs) {
        // A bot that takes the request and never answers.
        const request = {};
        live.statusRequests.push(request);
        return hang(init.signal, request);
      }
      return reply(structuredClone(live.status));
    }
    if (method === 'DELETE' && url.startsWith('/api/restaurants/')) {
      deletes.push(url);
      if (live.deleteFails) throw new TypeError('Failed to fetch');
      if (live.deleteReply) return reply(live.deleteReply[1], {}, live.deleteReply[0]);
      const x = current.restaurants.find(r => r.id === decodeURIComponent(url.slice('/api/restaurants/'.length)));
      if (!x) return reply({ reason: 'not_found', errors: ['That restaurant is not on the list.'] }, {}, 404);
      if (x.enabled) return reply({ reason: 'on', errors: [`Switch ${x.name} off before removing it.`] }, {}, 409);
      current = { ...current, restaurants: current.restaurants.filter(r => r !== x) };
      version += 1;
      return reply({ ok: true, removed: x.id, name: x.name });
    }
    if (method === 'POST' && url === '/api/reset-booked') {
      posts.push({ path: url, body: JSON.parse(init.body) });
      return reply({ ok: true });
    }
    if (url === '/api/board') {
      if (live.boardWaits) await live.boardWaits;
      if (live.boardFails) throw new TypeError('Failed to fetch');
      return reply(structuredClone(live.board));
    }
    if (url === '/api/catalog') return reply(structuredClone(live.catalog ?? catalogView(current)));
    if (method === 'POST' && (url === '/api/decide' || url === '/api/handoff')) {
      posts.push({ path: url, body: JSON.parse(init.body) });
      if (live.answerWaits) await live.answerWaits;
      return reply(postReply);
    }
    if (method === 'POST' && (url === '/api/pause' || url === '/api/resume')) {
      posts.push({ path: url, body: JSON.parse(init.body || '{}') });
      version += 1; // the bot wrote the pause into the rules, and its board says so from now on
      const pause = url === '/api/pause' ? { until: null } : null;
      live.board = { ...live.board, pause, nextDrop: live.board.nextDrop && { ...live.board.nextDrop, pause } };
      return reply(url === '/api/pause' ? pauseReply : resumeReply);
    }
    if (method === 'POST' && url === '/api/restaurants' && addReply) {
      const body = JSON.parse(init.body);
      posts.push({ path: url, body });
      const [code, answer] = await addReply(body, init.signal);
      if (code === 201) {
        current.restaurants.push(structuredClone(answer.restaurant));
        version += 1;
      }
      return reply(answer, {}, code);
    }
    if (url.startsWith('/api/report')) {
      if (live.reportWaits) await live.reportWaits;
      return reply(report);
    }
    if (url.startsWith('/api/events')) return reply(structuredClone(live.events));
    return reply({ error: 'not found' }, {}, 404);
  };
  const alerts = [];
  const intervals = [];
  const timeouts = [];
  const session = new Map();
  // The browser's media queries: only the narrow layout's can be on, and narrowTo() resizes the window across it.
  const NARROW = '(max-width: 760px)';
  const mediaListeners = [];
  const matchMedia = media => ({
    media,
    get matches() { return media === NARROW && live.narrow; },
    addEventListener: (type, fn) => { if (type === 'change' && media === NARROW) mediaListeners.push(fn); },
    removeEventListener() {},
  });
  const first = { click: [], pointerdown: [], input: [], focusout: [] }; // who hears of these before what was clicked or typed in
  Object.assign(doc, {
    addEventListener: (type, fn, capture) => { assert.equal(capture, true); first[type].push(fn); },
    getElementById: id => els.get(id) ?? null,
    createElement: make,
    createTextNode: text => ({ text }),
    querySelectorAll: () => [],
  });
  const ctx = vm.createContext({
    document: doc,
    fetch, localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: { getItem: k => session.get(k) ?? null, setItem: (k, v) => session.set(k, String(v)) },
    location: { reload: () => { live.reloads += 1; } },
    setInterval: (fn, ms) => intervals.push({ fn, ms }),
    setTimeout: (fn, ms) => timeouts.push({ fn, ms, cleared: false }),
    clearTimeout: id => { if (timeouts[id - 1]) timeouts[id - 1].cleared = true; },
    alert: m => { alerts.push(m); log.push(`ALERT ${m}`); },
    confirm: () => { throw new Error('the page asks in its own dialog, never with window.confirm'); },
    console, AbortController, matchMedia, MutationObserver, ResizeObserver,
    __board: boardModule, __glass: glass, __now: () => live.now,
  });
  if (now !== null) new vm.Script('Date.now = () => __now();').runInContext(ctx);
  const js = script.replaceAll('__TIME_ZONE__', zone).replaceAll('__ZONE_CITY__', city).replace("import('/board.mjs')", 'Promise.resolve(__board)')
    .replace("import('/glass.mjs')", "(__glass ? Promise.resolve(__glass) : Promise.reject(new TypeError('Failed to fetch')))");
  new vm.Script(js).runInContext(ctx);
  wrote(); // the translator finds the page as it was served
  await new Promise(r => setImmediate(r));
  const every = async ms => { for (const t of intervals.filter(x => x.ms === ms)) t.fn(); await settle(); };
  return {
    $: id => els.get(id), els, puts, tries, posts, deletes, alerts, calls, log, live, intervals, timeouts, every, doc, swaps,
    poll: async () => { for (const t of intervals) t.fn(); await settle(); },
    narrowTo: async on => {
      live.narrow = on;
      for (const fn of mediaListeners) fn({ matches: on, media: NARROW });
      await settle();
    },
    // A click as the browser tells it: to who listens first, then to its target and up through the given ancestors, until one stops
    // it. nth: 2 for the second click of a double click, 0 for a press with a key.
    click: (nth, target, ...up) => {
      const e = { target, detail: nth, stopped: false, stopPropagation() { e.stopped = true; }, stopImmediatePropagation() { e.stopped = true; }, preventDefault() { e.prevented = true; } };
      for (const fn of [...first.click, ...[target, ...up].map(n => n.onclick)]) if (!e.stopped) fn?.(e);
      return e;
    },
    // Where a finger or the mouse button goes down. The click comes when it is let go.
    down: target => { for (const fn of first.pointerdown) fn({ target }); },
    // Something typed in a field. Safari tells nobody while half of a time or a date is there, only when the field is left.
    typed: (id, value) => {
      const target = Object.assign(els.get(id), { value });
      for (const fn of first.input) fn({ target });
      target.oninput?.();
    },
    left: id => { for (const fn of first.focusout) fn({ target: els.get(id) }); },
    endPrints: async () => {
      for (const end of prints) end();
      await settle();
    },
    // How many elements the page has the sizes of told.
    watched: () => [...watchers.size].reduce((n, w) => n + w.told.size, 0),
    // The browser's next frame: it lays the page out, tells what has another size by now, and paints.
    frame: async () => {
      for (const w of watchers.size) {
        const other = [...w.told].filter(([e, was]) => sizeOf(e) !== was).map(([target]) => ({ target }));
        for (const { target } of other) w.told.set(target, sizeOf(target));
        if (other.length) w.fn(other);
      }
      await settle();
    },
  };
}

// A restaurant's status as the fleet reports it.
const NAMES = { eightysix: 'The Eighty Six', carbone: 'Carbone', oresh: "Or'esh" };
const st = (id, extra = {}) => ({
  id, name: NAMES[id] ?? id, platform: id === 'carbone' ? 'resy' : 'doordash', enabled: true, phase: 'watching', testMode: true, linkOnly: false,
  target: NAMES[id] ?? id, lastTickAt: null, nextTickAt: null, hold: null, booked: null, backoff: null, lastError: null, lastErrorAt: null,
  lastOkAt: null, pause: null, holdCooldownUntil: null, watchingLoggedOut: false, awaiting: null, handoffs: [], ...extra,
});
const listOf = (...xs) => ({ ...baseRules(), restaurants: xs.map(x => structuredClone(x)) });
const rowsOf = page => page.$('rows').children;
const chipsOf = page => allByClass(page.$('off-chips'), 'chip');
const ticketsOf = page => page.$('tickets').children;

test('the page polls the status every 5 s, and the board, the report and the events every minute', async () => {
  const page = await runPage(baseRules());
  assert.deepEqual(page.intervals.map(t => t.ms).sort((a, b) => a - b), [1000, 5000, 60000]);
  let before = page.calls.length;
  await page.every(60000);
  assert.deepEqual(page.calls.slice(before).map(c => c.url.split('?')[0]).sort(), ['/api/board', '/api/events', '/api/report']);
  before = page.calls.length;
  await page.every(5000);
  assert.deepEqual(page.calls.slice(before).map(c => c.url), ['/api/status']);
});

test('the header counts the restaurants on and shows the clock in the bot zone', async () => {
  const now = Date.parse('2026-12-21T15:00:05Z');
  const page = await runPage(listOf(EIGHTYSIX, { ...PRESETS.oresh, enabled: false }), { now, zone: 'Asia/Tokyo', city: 'Tokyo' });
  assert.equal(page.$('watch-count').textContent, 'Watching 1 of 2');
  assert.equal(page.$('clock').textContent, '12:00:05 AM');
  assert.equal(page.$('zone-city').textContent, 'TOKYO');
});

// 10:48:58 PM is three characters wider than 22:48:58. Beside the city, it would push a button of the header onto another line.
test('in a narrower window the city stands under the clock, and a time never breaks before its AM or PM', async () => {
  assert.match(html, /\n@media \(max-width: 1100px\) \{\n  \.clock-box \{ flex-direction: column; align-items: flex-start; gap: 0; \}/);
  assert.match(html, /\n\.at \{ white-space: nowrap; \}/);
  const now = Date.parse('2026-12-21T13:56:57Z');
  const page = await runPage(baseRules(), { now, board: BOARD({ nextDrop: DROP('eightysix', 'The Eighty Six', '2026-12-21T14:00:00Z') }) });
  const times = allByClass(page.$('drop-line'), 'at');
  assert.deepEqual(times.map(e => [e.textContent, e.attrs.translate]), [['9:00 AM', 'no'], ['8:58', 'no'], ['9:05 AM', 'no']]); // and not the name before them
});

// The ones on are rows of 02 Watching now and the ones off are chips under it. The palette has no green, so a booked
// restaurant says so on a paper tag, as its Booked ticket does.
test('each restaurant has its own switch: a row when on, red, a booked one marked, and a grey chip when off', async () => {
  const booked = { at: '2026-12-19T15:00:00Z', slot: { date: '2026-12-26', time: '19:00', partySize: 2 }, reservationId: null, via: 'confirm' };
  const status = [st('eightysix'), st('carbone', { phase: 'booked', booked }), st('oresh', { enabled: false, phase: 'disabled' })];
  const page = await runPage(listOf(EIGHTYSIX, PRESETS.carbone, { ...PRESETS.oresh, enabled: false }), { status });
  const rows = rowsOf(page);
  assert.deepEqual(rows.map(r => byClass(r, 'name').textContent), ['The Eighty Six', 'Carbone']);
  for (const r of rows) {
    assert.equal(byClass(r, 'sw').attrs.role, 'switch');
    assert.equal(byClass(r, 'sw').attrs['aria-checked'], 'true');
  }
  assert.equal(byClass(rows[0], 'sub').textContent, 'DoorDash · 2 people · asks before booking');
  assert.equal(byClass(rows[0], 'tag').classList.contains('booked'), false);
  assert.equal(byClass(rows[1], 'tag').textContent, 'Booked');
  assert.equal(byClass(rows[1], 'tag').classList.contains('booked'), true);
  const chips = chipsOf(page);
  assert.deepEqual(chips.map(c => byClass(c, 'name').textContent), ["Or'esh"]);
  assert.equal(byClass(chips[0], 'sw').attrs.role, 'switch');
  assert.equal(byClass(chips[0], 'sw').attrs['aria-checked'], 'false');
  assert.equal(page.$('off-chips').hidden, false);
  assert.match(textOf(page.$('off-chips')), /^Not watching · 1/);
  assert.match(html, /\.sw\[aria-checked="true"\] \.track \{[^}]*background: var\(--red\)/); // red when on
  assert.match(html, /\.tag\.booked \{[^}]*background: var\(--paper\)/); // marked when booked
  assert.match(html, /\.chip \{[^}]*color: var\(--muted\)/); // grey when off
  // A chip's switch turns the restaurant on at once, which makes it a row.
  await byClass(chips[0], 'sw').onclick();
  assert.equal(page.puts.length, 1);
  assert.deepEqual(page.puts[0].body.restaurants.map(x => x.enabled), [true, true, true]);
  assert.deepEqual(rowsOf(page).map(r => byClass(r, 'name').textContent), ['The Eighty Six', 'Carbone', "Or'esh"]);
  assert.equal(page.$('off-chips').hidden, true);
  // A name shows that restaurant's settings.
  byClass(rowsOf(page)[1], 'name').onclick();
  assert.equal(page.$('s-name').value, 'Carbone');
});

test('a sixth restaurant is refused with the same words as the server, and nothing is saved', async () => {
  const six = CATALOG.slice(0, ON_MAX + 1).map((e, i) => fromCatalog(e, { enabled: i < ON_MAX }));
  const page = await runPage({ version: 2, pauses: [], restaurants: six });
  assert.equal(rowsOf(page).length, ON_MAX);
  await byClass(chipsOf(page)[0], 'sw').onclick();
  assert.equal(page.$('cap-note').hidden, false);
  assert.equal(page.$('cap-note').textContent, TOO_MANY_ON);
  assert.deepEqual(page.puts, []);
});

// A double tap turned a restaurant on and off again, or got a 409 alert that blamed Telegram; and the chips
// were rebuilt every 5 seconds, which could swallow a tap (2026-12-05).
test('a switch ignores taps while a save is under way, and the chips are rebuilt only when they changed', async () => {
  const off = st('oresh', { enabled: false, phase: 'disabled' });
  const page = await runPage(listOf(EIGHTYSIX, { ...PRESETS.oresh, enabled: false }), { status: [st('eightysix', { lastTickAt: '2026-12-21T15:00:00Z' }), off] });
  const row = rowsOf(page)[0];
  const sw = byClass(row, 'sw');
  const chip = chipsOf(page)[0];
  page.live.status = [st('eightysix', { lastTickAt: '2026-12-21T15:00:05Z', phase: 'watching_fast' }), off];
  await page.poll();
  assert.equal(rowsOf(page)[0], row);
  assert.equal(byClass(row, 'sw'), sw);
  assert.equal(chipsOf(page)[0], chip);
  assert.equal(byClass(row, 'tag').textContent, 'Fast watching'); // the cells still follow the checks
  const first = sw.onclick();
  const second = sw.onclick();
  await Promise.all([first, second]);
  assert.equal(page.puts.length, 1);
  assert.equal(page.puts[0].body.restaurants[0].enabled, false);
  assert.equal(page.puts[0].rev, 'rev0');
  assert.match(script, /if \(switching\) return;/);
});

test('the last error shows its time, and greys out once checks went fine after it', async () => {
  const failing = st('eightysix', { lastError: 'The page did not load', lastErrorAt: '2026-10-12T15:17:30Z', lastOkAt: '2026-10-12T15:10:00Z' });
  const page = await runPage(baseRules(), { status: [failing] });
  const err = () => byClass(rowsOf(page)[0], 'err');
  assert.match(err().textContent, /^The page did not load · Mon 10\/12 11:17 AM$/);
  assert.equal(err().classList.contains('muted'), false);
  page.live.status = [{ ...failing, lastOkAt: '2026-10-12T15:20:00Z' }];
  await page.poll();
  assert.match(err().textContent, /^The page did not load · Mon 10\/12 11:17 AM · working again since$/);
  assert.equal(err().classList.contains('muted'), true);
});

// A link-only restaurant watches on without a login, whether one ran out or there never was one. Its row and its panel say so, and
// not in the color of a warning: nothing is wrong, and there is nothing to do.
test('a restaurant that watches on without a login shows that next to its status', async () => {
  const words = 'No login needed for links';
  for (const watchingLoggedOut of [true, false]) {
    const page = await runPage(baseRules(), { status: [st('eightysix', { watchingLoggedOut })] });
    await openFor(page, 'The Eighty Six');
    const pills = allByClass(page.$('status'), 'pill');
    assert.deepEqual([walk(byClass(rowsOf(page)[0], 'state')).some(n => n.textContent === words), pills.some(n => n.textContent === words)], [watchingLoggedOut, watchingLoggedOut]);
    assert.ok(!pills.some(n => n.textContent === words && n.classList.contains('warn')));
  }
  assert.match(html, /\.lapse \{[^}]*color: var\(--muted\)/);
});

test('the rows come from the rules, so a restaurant just removed never shows', async () => {
  const gone = { id: 'gone', name: 'gone', target: 'gone', phase: 'removed', testMode: false, lastTickAt: null, nextTickAt: null,
    hold: null, booked: null, backoff: null, lastError: null, pause: null };
  const page = await runPage(baseRules(), { status: [st('eightysix'), gone] });
  assert.deepEqual(rowsOf(page).map(r => byClass(r, 'name').textContent), ['The Eighty Six']);
  assert.doesNotMatch(textOf(page.$('rows')) + textOf(page.$('off-chips')), /gone|Removed/);
});

// No release time at all.
test('the empty next drop says how to set one', async () => {
  const page = await runPage(baseRules(), { board: BOARD({ nextDrop: null }) });
  assert.equal(page.$('drop-name').textContent, 'No release time set yet');
  assert.equal(textOf(page.$('drop-line')), 'Switch on a restaurant and tell the bot when its new tables come out, and the next release counts down here.');
  assert.equal(page.$('countdown').textContent, '--:--:--');
});

// The bot checks nothing where a table is booked, or where it waits for a login: "you hear about them first" was not true there.
test('the first line says so when the bot waits for no release, because every table is booked or a login is missing', async () => {
  const page = await runPage(baseRules(), { board: BOARD({ nextDrop: null, unwatched: true }) });
  assert.deepEqual([page.$('drop-name').textContent, page.$('drop-name').attrs.translate], ['No release to wait for', 'yes']);
  assert.equal(textOf(page.$('drop-line')), "The restaurants with a release time are booked or need a login first, so the bot isn't waiting for new tables there.");
});

// Someone who has just installed the bot sees a countdown to a restaurant they may not know, and nothing to do next.
test('until days, times or people are chosen, the first screen says what the bot looks for, and leads to where they are chosen', async () => {
  const NEW = { ...PRESETS.carbone, wants: [], rules: [] };
  const TOO = { ...EIGHTYSIX, wants: [], rules: [] };
  const drop = BOARD({ nextDrop: DROP('carbone', 'Carbone', '2026-12-21T15:00:00Z') });
  const start = page => (page.$('start').hidden ? null : textOf(page.$('start-say')));
  const page = await runPage(listOf(TOO, NEW), { now: TODAY, board: drop });
  assert.equal(start(page), "For now you'll hear about every table for 2 people, on any day and at any time.");
  assert.match(html, /<button id="start-go" class="btn small light">Choose days, times and people<\/button>/);
  page.live.layout = e => (e === page.$('party-box') ? [0, 480, 590, 200] : e === page.$('panel-head') ? [0, 0, 640, 110] : [0, 0, 0, 0]);
  page.$('start-go').onclick();
  assert.deepEqual([page.$('panel').hidden, page.$('panel-title').textContent, page.$('panel-card').scrollTop, page.doc.activeElement === dayBoxes(page)[0]], [false, 'Carbone', 370, true]);
  dayBoxes(page)[4].checked = true;
  await page.$('w-add').onclick();
  assert.equal(start(page), null);
  // It is said only where it is so: not of restaurants that look for other sizes, nor with a rule, a pause, or none on.
  const says = async (list, board = drop) => start(await runPage(listOf(...list), { now: TODAY, board }));
  assert.equal(await says([TOO, { ...NEW, partySizes: [2, 4] }]), "For now you'll hear about every table, on any day and at any time.");
  assert.equal(await says([{ ...NEW, partySizes: [2, 4] }]), "For now you'll hear about every table for 2 or 4 people, on any day and at any time.");
  assert.equal(await says([{ ...NEW, rules: [{ id: 'r1', type: 'exclude', dateFrom: '2027-01-01', dateTo: '2027-01-02', timeFrom: null, timeTo: null }] }, TOO]), null);
  assert.equal(await says([NEW, TOO], { ...drop, pause: { until: null } }), null);
  assert.equal(await says([{ ...NEW, enabled: false }]), null);
  // With no release to count down to, it leads to the first restaurant that is on.
  const none = await runPage(listOf({ ...TOO, enabled: false }, NEW), { now: TODAY });
  none.$('start-go').onclick();
  assert.equal(none.$('panel-title').textContent, 'Carbone');
});

test('while everything is paused, the header says so instead of a count', async () => {
  const count = page => [page.$('watch-count').textContent, page.$('live').className];
  const page = await runPage(baseRules(), { now: TODAY });
  assert.deepEqual(count(page), ['Watching 1 of 1', 'live']);
  page.live.board = { ...page.live.board, pause: { until: null } };
  await page.every(60000);
  assert.deepEqual(count(page), ['Paused', 'live off']);
  page.live.board = { ...page.live.board, pause: null };
  await page.every(60000);
  assert.deepEqual(count(page), ['Watching 1 of 1', 'live']);
});

// Switched, a restaurant moves between the rows and the chips, and its switch is a new one there.
test('a switch pressed with the keyboard keeps the focus', async () => {
  const page = await runPage(listOf(EIGHTYSIX, PRESETS.carbone), { now: TODAY });
  const press = async sw => {
    sw.focus();
    const done = sw.onclick();
    page.doc.activeElement = page.doc.body = {}; // as the browser does once the switch is gone
    await done;
  };
  await press(byClass(rowsOf(page)[1], 'sw'));
  const chip = byClass(chipsOf(page)[0], 'sw');
  assert.deepEqual([chip.attrs['aria-label'], page.doc.activeElement === chip], ['Watch Carbone', true]);
  await press(chip);
  assert.equal(page.doc.activeElement, byClass(rowsOf(page)[1], 'sw'));
});

// A list written before the line under a name existed was drawn when the rules came and again, taller, when the board did,
// so a switch could move from under a tap.
const later = () => { let go; const wait = new Promise(resolve => { go = resolve; }); return { wait, go: async () => { go(); await settle(); } }; };
const passes = async (page, ms) => { // the page's timers of that length go off
  for (const t of page.timeouts.filter(x => x.ms === ms && !x.cleared)) { t.cleared = true; t.fn(); }
  await settle();
};
const LINED = () => BOARD({ nextDrop: DROP('eightysix', 'The Eighty Six', '2026-12-21T22:00:00Z'), about: { eightysix: 'Steakhouse', carbone: 'Italian' } });
const TWO = () => listOf(EIGHTYSIX, { ...PRESETS.carbone, enabled: false });
const listed = page => [...rowsOf(page), ...chipsOf(page)].map(n => [byClass(n, 'name').textContent, byClass(n, 'about')?.textContent ?? null]);
const WITH_LINES = [['The Eighty Six', 'Steakhouse'], ['Carbone', 'Italian']];
const WITHOUT_LINES = [['The Eighty Six', null], ['Carbone', null]];
const boardsAsked = page => page.calls.filter(c => c.url === '/api/board').length;

test('the list is drawn once, with its lines, whichever of the rules and the board answers last', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  for (const which of ['boardWaits', 'rulesWait']) {
    const late = later();
    const page = await runPage(TWO(), { now, board: LINED(), start: { [which]: late.wait } });
    assert.ok(page.calls.slice(0, 2).some(c => c.url === '/api/board') && page.calls.slice(0, 2).some(c => c.url === '/api/rules'), which); // asked for together
    await page.every(1000);
    assert.deepEqual(listed(page), [], which);
    assert.equal(page.$('rows-empty').hidden, true, which); // and nothing says the list is empty
    assert.equal(page.$('drop-name').textContent, '', which);
    assert.equal(page.$('countdown').textContent, '--:--:--', which); // left as the page has it, dim
    await late.go();
    assert.deepEqual(listed(page), WITH_LINES, which);
    assert.equal(page.$('drop-name').textContent, 'The Eighty Six', which);
    assert.match(textOf(page.$('drop-line')), /on DoorDash at 5:00 PM\. The bot checks fast/, which);
    const first = [rowsOf(page)[0], chipsOf(page)[0]];
    await passes(page, 2000);
    await page.poll();
    assert.deepEqual([rowsOf(page)[0] === first[0], chipsOf(page)[0] === first[1]], [true, true], which);
  }
});

test('a board that is 2 seconds late does not hold the list back, and its lines come when it answers', async () => {
  const late = later();
  const page = await runPage(TWO(), { board: LINED(), status: [held()], start: { boardWaits: late.wait } });
  assert.deepEqual([listed(page), ticketNames(page)], [[], []]);
  await passes(page, 2000);
  assert.deepEqual(ticketNames(page), ['The Eighty Six']); // the tickets above the list come with it
  assert.deepEqual(listed(page), WITHOUT_LINES);
  assert.equal(page.$('drop-name').textContent, '');
  await page.every(5000);
  assert.equal(boardsAsked(page), 1); // not asked again while the first request is open
  await late.go();
  assert.deepEqual(listed(page), WITH_LINES);
  assert.equal(page.$('drop-name').textContent, 'The Eighty Six');
});

test('a board that fails leaves the list without lines, and is asked again with the status poll until it answers', async () => {
  const page = await runPage(TWO(), { board: LINED(), start: { boardFails: true } });
  assert.deepEqual(listed(page), WITHOUT_LINES);
  for (const id of ['drop-name', 'drop-line']) assert.equal(textOf(page.$(id)), '', id); // nothing untrue is said
  assert.equal(page.$('countdown').textContent, '--:--:--'); // left as the page has it, dim
  await page.every(5000);
  assert.equal(boardsAsked(page), 2);
  page.live.boardFails = false;
  await page.every(5000);
  assert.equal(boardsAsked(page), 3);
  assert.deepEqual(listed(page), WITH_LINES);
  assert.equal(page.$('drop-name').textContent, 'The Eighty Six');
  await page.every(5000);
  assert.equal(boardsAsked(page), 3); // every minute from now on
});

// The tickets stand above the list at 760px and narrower, so tickets that came late would push it down as well.
test('the tickets do not wait for the report, which is asked for after the events', async () => {
  const late = later();
  const page = await runPage(baseRules(), { status: [held()], start: { reportWaits: late.wait } });
  assert.deepEqual(ticketNames(page), ['The Eighty Six']);
  const urls = page.calls.map(c => c.url.split('?')[0]);
  assert.ok(urls.indexOf('/api/events') < urls.indexOf('/api/report'));
  await late.go();
  assert.notEqual(textOf(page.$('report')), '');
});

test('refused rules still reload the page at load, and rules that fail still say so', async () => {
  const refused = await runPage(TWO(), { start: { forbidden: true } });
  assert.equal(refused.live.reloads, 1);
  const failed = await runPage(TWO(), { board: LINED(), status: [], start: { rulesFail: true, statusFails: true } });
  assert.match(failed.$('status').textContent, /^Cannot reach the bot: /);
  assert.equal(failed.$('drop-name').textContent, 'The Eighty Six'); // what did come is shown
});

test('the first line is empty in the page itself, and keeps its height', () => {
  assert.match(html, /<h1 id="drop-name"><\/h1>/);
  assert.match(html, /<p id="drop-line" class="drop-line"><\/p>/);
  assert.match(html, /<div id="countdown" class="countdown dim" translate="no">--:--:--<\/div>/);
  assert.match(html, /\n#drop-name:empty \{ min-height: 1em; margin-bottom: 48px; \}/);
  assert.match(html, /\n\.countdown \{[^}]*white-space: nowrap;/); // its dashes would break onto a second line
  assert.match(html, /\n\.drop-line:empty \{ min-height: 3em; \}/);
  const small = /@media \(max-width: 760px\) \{([^@]*?)\n\}/.exec(html)?.[1] ?? '';
  assert.match(small, /\n  #drop-name:empty \{ margin-bottom: 44px; \}/);
  assert.match(small, /\n  \.drop-line:empty \{ min-height: 4\.5em; \}/);
});

test('the line of the next drop goes when there is no next drop', async () => {
  const page = await runPage(TWO(), { now: Date.parse('2026-12-21T15:00:00Z'), board: LINED() });
  assert.deepEqual([page.$('drop-about').textContent, page.$('drop-about').hidden], ['Steakhouse', false]);
  page.live.board = BOARD({ nextDrop: null, about: LINED().about });
  await page.every(60000);
  assert.equal(page.$('drop-name').textContent, 'No release time set yet');
  assert.deepEqual([page.$('drop-about').textContent, page.$('drop-about').hidden], ['', true]);
});

test('01 counts down to the hour the tables come out, names it and says when the bot checks fast', async () => {
  const now = Date.parse('2026-12-21T13:56:57Z'); // 08:56:57 in New York
  const at = '2026-12-21T14:00:00Z'; // the 9:00 release of The Eighty Six, whose window begins at 8:58
  const page = await runPage(baseRules(), { now, board: BOARD({ nextDrop: DROP('eightysix', 'The Eighty Six', at) }) });
  assert.equal(page.$('drop-name').textContent, 'The Eighty Six');
  assert.equal(page.$('countdown').textContent, '00:03:03');
  assert.equal(textOf(page.$('drop-line')),
    'The Eighty Six puts out new tables on DoorDash at 9:00 AM. The bot checks fast from 8:58 to 9:05 AM, so you hear about them first.');
  const drops = byClass(rowsOf(page)[0], 'drops');
  assert.equal(byClass(drops, 'num').textContent, '00·03·03'); // its row counts down with it
  assert.equal(byClass(drops, 'sub').textContent, '14 days ahead');
  page.live.now += 1000;
  await page.every(1000);
  assert.equal(page.$('countdown').textContent, '00:03:02');
  // Once the tables are due, the page asks the bot for the next one.
  page.live.now = Date.parse(at) + 1000;
  const asked = page.calls.filter(c => c.url === '/api/board').length;
  await page.every(1000);
  assert.equal(page.$('countdown').textContent, '00:00:00');
  assert.equal(page.calls.filter(c => c.url === '/api/board').length, asked + 1);
});

// While a pause is on, the bot checks nothing, a release included. The board says until when it is paused now, and until when at
// the next drop (undefined: it is not).
const CHECKS_FAST = 'The Eighty Six puts out new tables on DoorDash at 9:00 AM. The bot checks fast from 8:58 to 9:05 AM, so you hear about them first.';
const pausedLine = (until, is = 'is') => `The Eighty Six is next on DoorDash at 9:00 AM, but the bot ${is} paused until ${until}, so it won't check for tables then.`;
const dropShows = page => [textOf(page.$('drop-line')), page.$('countdown').classList.contains('dim')];
const dropBoard = (at, ...untils) => { // one until: the same pause holds then
  const [pause, atStart] = [untils[0], untils.at(-1)].map(until => (until === undefined ? null : { until }));
  return BOARD({ nextDrop: { ...DROP('eightysix', 'The Eighty Six', at), pause: atStart }, pause });
};
test('a pause that holds when the tables come out says so in place of the fast checks, and dims the countdown', async () => {
  const now = Date.parse('2026-12-21T13:56:57Z'); // Monday, 08:56:57 in New York
  const at = '2026-12-21T14:00:00Z';
  const cases = [
    [[undefined], [CHECKS_FAST, false]],
    [[null], [pausedLine('you resume it'), true]],
    [['2026-12-21T15:30:00Z'], [pausedLine('10:30 AM'), true]],
    [['2026-12-21T14:03:00Z'], [pausedLine('9:03 AM'), true]],
    [['2026-12-22T12:00:00Z'], [pausedLine('Tue Dec 22 at 7:00 AM'), true]],
    [['2026-12-21T13:57:00Z', undefined], [CHECKS_FAST, false]], // it ends before
    // Planned, and not begun: with nothing in force until then, and after another one has ended.
    [[undefined, '2026-12-21T15:30:00Z'], [pausedLine('10:30 AM', 'will be'), true]],
    [[undefined, null], [pausedLine('you resume it', 'will be'), true]],
    [['2026-12-21T13:57:00Z', '2026-12-21T15:30:00Z'], [pausedLine('10:30 AM', 'will be'), true]],
  ];
  for (const [untils, wanted] of cases) {
    const what = untils.map(String).join(', then ');
    const page = await runPage(baseRules(), { now, board: dropBoard(at, ...untils) });
    assert.deepEqual(dropShows(page), wanted, what);
    assert.equal(page.$('countdown').textContent, '00:03:03', what); // it goes on counting
    assert.equal(page.$('drop-name').textContent, 'The Eighty Six');
  }
  // The day is the bot's own: in Tokyo it is 22:56 then, and the pause ends after midnight.
  const tokyo = await runPage(baseRules(), { now, zone: 'Asia/Tokyo', city: 'Tokyo', board: dropBoard(at, '2026-12-21T15:30:00Z') });
  assert.equal(textOf(tokyo.$('drop-line')), pausedLine('Tue Dec 22 at 12:30 AM').replace('9:00 AM', '11:00 PM'));
  // The tables of tomorrow say so, paused or not.
  const evening = Date.parse('2026-12-22T01:00:00Z'); // Monday, 20:00
  const tomorrow = '2026-12-22T14:00:00Z';
  const says = async (...untils) => dropShows(await runPage(baseRules(), { now: evening, board: dropBoard(tomorrow, ...untils) }))[0];
  assert.equal(await says(undefined), CHECKS_FAST.replace('at 9:00', 'tomorrow at 9:00'));
  assert.equal(await says(null), pausedLine('you resume it').replace('at 9:00', 'tomorrow at 9:00'));
  assert.equal(await says(undefined, '2026-12-22T15:30:00Z'), pausedLine('Tue Dec 22 at 10:30 AM', 'will be').replace('at 9:00', 'tomorrow at 9:00'));
  // With no next drop there is nothing to miss.
  const none = await runPage(baseRules(), { now, board: BOARD({ pause: { until: null } }) });
  assert.match(dropShows(none)[0], /^Switch on a restaurant/);
});

// Its window begins the evening before, and that evening is when a person has to be ready.
test('tables that come out at midnight are named for tonight, and a window that stands for no release is told as before', async () => {
  const says = async (x, now, nextDrop) => textOf((await runPage(listOf(x), { now: Date.parse(now), board: BOARD({ nextDrop }) })).$('drop-line'));
  const nightOwl = { ...structuredClone(PRESETS.carbone), id: 'nightowl', name: 'Night Owl', schedule: { ...PRESETS.carbone.schedule, fastWindows: [{ start: '23:58', end: '00:05' }] } };
  const midnight = DROP('nightowl', 'Night Owl', '2026-12-22T05:00:00Z');
  const line = 'Night Owl puts out new tables on Resy tonight at 12:00 AM. The bot checks fast from 11:58 PM to 12:05 AM, so you hear about them first.';
  assert.equal(await says(nightOwl, '2026-12-21T15:00:00Z', midnight), line); // Monday, 10:00
  assert.equal(await says(nightOwl, '2026-12-21T05:01:00Z', midnight), line); // a minute into that Monday
  assert.equal(await says(nightOwl, '2026-12-22T04:59:00Z', midnight), line); // 23:59, when the bot checks fast already
  assert.equal(await says(nightOwl, '2026-12-21T15:00:00Z', { ...midnight, pause: { until: null } }),
    "Night Owl is next on Resy tonight at 12:00 AM, but the bot will be paused until you resume it, so it won't check for tables then.");
  const byHand = { ...structuredClone(EIGHTYSIX), schedule: { ...EIGHTYSIX.schedule, fastWindows: [{ start: '08:50', end: '09:02' }] } };
  const at = '2026-12-21T13:50:00Z';
  assert.equal(await says(byHand, '2026-12-21T13:00:00Z', { id: 'eightysix', name: 'The Eighty Six', at, from: at }),
    'The Eighty Six is next on DoorDash. The bot checks fast from 8:50 to 9:02 AM, when its new tables are due, so you hear about them first.');
  assert.equal(await says(byHand, '2026-12-21T01:00:00Z', { id: 'eightysix', name: 'The Eighty Six', at, from: at }),
    'The Eighty Six is next on DoorDash. The bot checks fast tomorrow from 8:50 to 9:02 AM, when its new tables are due, so you hear about them first.');
});

test('a pause that is planned, begins or ends shows in the first line at once, and the answers under it wait their second', async () => {
  const now = Date.parse('2026-12-21T13:50:00Z');
  const at = '2026-12-21T14:00:00Z';
  for (const narrow of [false, true]) {
    const page = await runPage(baseRules(), { now, narrow, board: dropBoard(at), status: [held()] });
    const [ticket] = ticketsOf(page);
    const shows = async (what, run, wanted) => {
      await awake(page);
      assert.ok(answering(ticket), what);
      await run();
      assert.deepEqual(dropShows(page), wanted, what);
      assert.ok(asleep(ticket), what);
      await buttonsIn(ticket)[0].onclick();
      assert.deepEqual(page.posts.filter(p => p.path === '/api/decide'), [], what);
    };
    const elsewhere = pause => { // the chat's doing: the status says so first, and the board that it has asked for says until when
      page.live.board = dropBoard(at, pause ? null : undefined);
      page.live.status = [{ ...held(), pause }];
      return page.every(5000);
    };
    const [on, off] = [[pausedLine('you resume it'), true], [CHECKS_FAST, false]];
    await shows('Pause all', () => page.$('pause-inf').onclick(), on);
    await shows('Resume', () => page.$('pause-all').onclick(), off);
    await shows('paused in the chat', () => elsewhere(PAUSED), on);
    await shows('resumed in the chat', () => elsewhere(null), off);
    // Planned in Settings, whose save asks for the board, and begun: the status says so first.
    page.live.board = dropBoard(at, undefined, '2026-12-21T14:03:00Z');
    page.$('p-from').value = '2026-12-21T08:55';
    page.$('p-to').value = '2026-12-21T09:03';
    await shows('planned', () => page.$('p-add').onclick().then(settle), [pausedLine('9:03 AM', 'will be'), true]);
    page.live.board = dropBoard(at, '2026-12-21T14:03:00Z');
    page.live.status = [{ ...held(), pause: { ...PAUSED, to: '2026-12-21T09:03' } }];
    await shows('its beginning', () => page.every(5000), [pausedLine('9:03 AM'), true]);
    // It runs out while the bot does not answer, so that no board says so: the page knows by the clock.
    page.live.boardFails = true;
    page.live.now = Date.parse('2026-12-21T14:03:00Z');
    await shows('the end of the pause', () => page.every(1000), off);
  }
});

test('the empty list says how to add one', async () => {
  const page = await runPage({ version: 2, pauses: [], restaurants: [] }, { board: BOARD({ onCount: 0, rosterCount: 0 }) });
  assert.equal(page.$('watch-count').textContent, 'No restaurants yet');
  assert.equal(page.$('rows-empty').textContent, 'No restaurants on the list yet. Use Add a restaurant to paste a Resy or DoorDash link.');
  assert.equal(page.$('rows-empty').hidden, false);
  assert.deepEqual(rowsOf(page), []);
  assert.equal(page.$('off-chips').hidden, true);
  assert.equal(page.$('drop-name').textContent, 'No release time set yet');
  await page.poll();
  assert.deepEqual(page.alerts, []);
});

test('Pause all offers three choices and shows the bot\'s own words, and while a pause holds it resumes', async () => {
  for (const [id, label] of [['pause-1h', '1 hour'], ['pause-7am', 'Until 7 AM'], ['pause-inf', 'Until I resume']]) {
    assert.match(html, new RegExp(`<button id="${id}"[^>]*>${label}</button>`));
  }
  const page = await runPage(baseRules(), { status: [st('eightysix')],
    pauseReply: { pause: { id: 'p1', from: '2026-12-21T10:00', to: null, source: 'dashboard' }, text: '⏸ Paused until you resume.' },
    resumeReply: { resumed: 1, text: '▶ Watching again.' } });
  assert.equal(page.$('pause-menu').hidden, true);
  page.$('pause-all').onclick();
  assert.equal(page.$('pause-menu').hidden, false);
  await page.$('pause-inf').onclick();
  assert.deepEqual(page.posts.filter(p => p.path === '/api/pause').map(p => p.body), [{ kind: 'inf' }]);
  assert.equal(page.$('toast').textContent, '⏸ Paused until you resume.');
  assert.equal(page.$('pause-menu').hidden, true);
  assert.equal(page.$('pause-all').textContent, 'Resume'); // at once, not with the next poll
  // The pause rewrote the rules on the bot, so the next save carries their new revision instead of being refused (409).
  page.$('a-again').checked = false;
  await page.$('a-again').onchange();
  assert.equal(page.puts.at(-1).rev, 'rev1');
  // While a pause holds, the same button resumes.
  await page.$('pause-all').onclick();
  assert.equal(page.posts.filter(p => p.path === '/api/resume').length, 1);
  assert.equal(page.$('toast').textContent, '▶ Watching again.');
  assert.equal(page.$('pause-all').textContent, 'Pause all');
  assert.equal(page.$('pause-menu').hidden, true);
  assert.doesNotMatch(script, /⏸|▶|Paused until|Nothing is paused/); // the words are the bot's
});

// The page read the pause from the statuses. An empty list has none, so the button never said Resume there, and each click
// added another pause.
test('with an empty list too, Pause all turns into Resume, and a click made while paused resumes', async () => {
  const none = { version: 2, pauses: [], restaurants: [] };
  const page = await runPage(none, { board: BOARD({ onCount: 0, rosterCount: 0 }) });
  page.$('pause-all').onclick();
  await page.$('pause-1h').onclick();
  assert.equal(page.$('pause-all').textContent, 'Resume');
  await page.poll();
  assert.equal(page.$('pause-all').textContent, 'Resume'); // no status says so, and none is needed
  const boards = () => page.calls.filter(c => c.url === '/api/board').length;
  const before = boards();
  await page.every(5000);
  assert.equal(boards(), before); // nor does one that says nothing ask the board again
  await page.$('pause-all').onclick();
  assert.equal(page.$('pause-menu').hidden, true);
  assert.equal(page.$('pause-all').textContent, 'Pause all');
  assert.deepEqual(page.posts, [{ path: '/api/pause', body: { kind: '1h' } }, { path: '/api/resume', body: {} }]);
  // A page opened while the bot is paused says Resume from its first board on.
  const later = await runPage(none, { board: BOARD({ onCount: 0, rosterCount: 0, pause: { until: null } }) });
  assert.deepEqual([later.$('pause-all').textContent, later.$('pause-all').attrs['aria-haspopup']], ['Resume', 'false']);
});

test('when a pause runs out the button turns back by itself, on the second', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const page = await runPage({ version: 2, pauses: [], restaurants: [] }, { now, board: BOARD({ pause: { until: '2026-12-21T15:01:00.000Z' } }) });
  const after = async ms => { page.live.now = now + ms; await page.every(1000); return page.$('pause-all').textContent; };
  assert.deepEqual([await after(59_000), await after(60_000)], ['Resume', 'Pause all']);
  assert.equal(page.$('pause-all').attrs['aria-haspopup'], 'true');
  assert.equal(page.$('pause-menu').hidden, true);
  // A click does what the button says, also between the end of the pause and the second that shows it.
  const late = await runPage({ version: 2, pauses: [], restaurants: [] }, { now, board: BOARD({ pause: { until: '2026-12-21T15:01:00.000Z' } }) });
  late.live.now = now + 60_500;
  await late.$('pause-all').onclick();
  assert.deepEqual([late.posts, late.$('pause-menu').hidden], [[{ path: '/api/resume', body: {} }], true]);
});

// A pause that began in the chat, or in another window, turned the button into Resume and left the menu open under it.
const PAUSED = { id: 'p1', from: '2026-12-21T10:00', to: null, source: 'telegram' };
test('the pause menu closes when a pause begins elsewhere, and what changes elsewhere shows with the next status', async () => {
  const cases = [
    ['a list, by the status', baseRules(), 5000],
    ['a list, by the board', baseRules(), 60_000],
    ['an empty list, by the board', { version: 2, pauses: [], restaurants: [] }, 60_000],
  ];
  for (const [what, rules, ms] of cases) {
    const page = await runPage(rules, { status: rules.restaurants.map(x => st(x.id)) });
    const elsewhere = pause => { // the bot answers so from now on
      page.live.board = BOARD({ pause: pause && { until: null } });
      page.live.status = rules.restaurants.map(x => st(x.id, pause ? { phase: 'paused', pause } : {}));
    };
    const shown = () => [page.$('pause-all').textContent, page.$('pause-menu').hidden, page.$('pause-all').attrs['aria-expanded']];
    page.$('pause-all').onclick();
    await page.poll();
    assert.deepEqual(shown(), ['Pause all', false, 'true'], what); // nothing changed: it stays open
    elsewhere(PAUSED);
    await page.every(ms);
    assert.deepEqual(shown(), ['Resume', true, 'false'], what);
    elsewhere(null);
    await page.every(ms);
    assert.deepEqual(shown(), ['Pause all', true, 'false'], what);
    assert.deepEqual(page.posts, [], what);
    page.$('pause-all').onclick();
    assert.deepEqual(shown(), ['Pause all', false, 'true'], what); // and it opens as before
  }
});

test('the board is asked with a status only while the two say different things about the pause', async () => {
  const page = await runPage(baseRules(), { status: [st('eightysix', { phase: 'paused', pause: PAUSED })], board: BOARD({ pause: { until: null } }) });
  const boards = () => page.calls.filter(c => c.url === '/api/board').length;
  const before = boards();
  await page.every(5000);
  assert.equal(boards(), before);
  page.live.status = [st('eightysix')]; // it ended a moment ago, and the board that says so fails to answer
  page.live.boardFails = true;
  await page.every(5000);
  assert.deepEqual([boards(), page.$('pause-all').textContent], [before + 1, 'Resume']);
  page.live.boardFails = false;
  page.live.board = BOARD();
  await page.every(5000);
  assert.deepEqual([boards(), page.$('pause-all').textContent], [before + 2, 'Pause all']);
  await page.every(5000);
  assert.equal(boards(), before + 2);
});

test('until the board has answered once, the statuses say whether the bot is paused', async () => {
  const page = await runPage(baseRules(), { status: [st('eightysix', { phase: 'paused', pause: PAUSED })], start: { boardFails: true } });
  await page.every(5000);
  assert.equal(page.$('pause-all').textContent, 'Resume');
  await page.$('pause-all').onclick();
  assert.deepEqual(page.posts, [{ path: '/api/resume', body: {} }]);
  page.live.status = [st('eightysix')];
  await page.every(5000);
  assert.equal(page.$('pause-all').textContent, 'Pause all');
});

// The bot stops while the page is open.
test('a failed poll shows the offline line and retries', async () => {
  const page = await runPage(baseRules(), { now: 1_000_000, status: [st('eightysix')] });
  assert.equal(page.$('offline').hidden, true);
  page.live.statusFails = true;
  page.live.now += 10_000;
  await page.every(5000);
  assert.equal(page.$('offline').hidden, true); // two missed polls are not an outage yet
  page.live.now += 5_000;
  await page.every(5000);
  assert.equal(page.$('offline').hidden, false);
  assert.equal(page.$('offline').textContent, offlineLine(0, 15_000));
  assert.match(script, /offlineLine\(/);
  assert.doesNotMatch(script, /clearInterval/); // the poll keeps its timer
  page.live.statusFails = false;
  page.live.now += 5_000;
  await page.every(5000);
  assert.equal(page.$('offline').hidden, true);
});

// A bot that takes a request and never answers. The page gives a read up after 10 seconds, sends one status request at
// a time, and the clock's tick shows the offline line, so nothing waits on a request that hangs.
const openStatus = page => page.live.statusRequests.filter(r => r.open).length;
const giveUp = async page => { // ten seconds pass: the page's timers for the reads still open go off
  for (const t of page.timeouts.filter(x => x.ms === 10_000 && !x.cleared)) { t.cleared = true; t.fn(); }
  await settle();
};

test('a bot that hangs gets the offline line 15 s after its last answer, while the request is still open', async () => {
  const page = await runPage(baseRules(), { now: 1_000_000, status: [st('eightysix')] });
  page.live.statusHangs = true;
  await page.every(5000);
  assert.equal(openStatus(page), 1);
  for (let s = 1; s < 15; s++) {
    page.live.now += 1000;
    await page.every(1000);
  }
  assert.equal(page.$('offline').hidden, true); // 14 s: not an outage yet
  page.live.now += 1000;
  await page.every(1000);
  assert.equal(openStatus(page), 1); // still no answer, and the line does not wait for one
  assert.equal(page.$('offline').hidden, false);
  assert.equal(page.$('offline').textContent, offlineLine(0, 15_000));
});

test('a status request that hangs at load stops neither the clock nor the other polls', async () => {
  const now = Date.parse('2026-12-21T15:00:05Z');
  const page = await runPage(listOf(EIGHTYSIX), { now, statusHangs: true });
  assert.deepEqual(page.intervals.map(t => t.ms).sort((a, b) => a - b), [1000, 5000, 60000]);
  assert.equal(page.$('watch-count').textContent, 'Watching 1 of 1');
  page.live.now += 1000;
  await page.every(1000);
  assert.equal(page.$('clock').textContent, '10:00:06 AM');
  const before = page.calls.length;
  await page.every(60000);
  assert.deepEqual(page.calls.slice(before).map(c => c.url.split('?')[0]).sort(), ['/api/board', '/api/events', '/api/report']);
  // Ten seconds on, the page gives the request up and says so, and the first round of the board is complete.
  assert.equal(page.timeouts.filter(t => t.ms === 10_000 && !t.cleared).length, 1); // only the status is still open
  await giveUp(page);
  assert.equal(openStatus(page), 0);
  assert.equal(page.$('status').textContent, "Cannot reach the bot: The bot didn't answer within 10 seconds.");
  assert.equal(textOf(page.$('ticker-track')), 'Nothing new right now. Links, holds and bookings show up here as they happen.');
});

test('a status poll is skipped while the one before it is open, and the next one goes out once it ends', async () => {
  const page = await runPage(baseRules(), { now: 1_000_000 });
  page.live.statusHangs = true;
  for (let i = 1; i <= 12; i++) { // a minute of polls and ticks
    page.live.now += 5000;
    await page.every(5000);
    await page.every(1000);
    assert.ok(openStatus(page) <= 1, `${openStatus(page)} status requests open after poll ${i}`);
  }
  assert.equal(page.live.statusRequests.length, 1); // the other eleven polls were skipped
  await giveUp(page);
  assert.equal(openStatus(page), 0);
  await page.every(5000);
  assert.equal(page.live.statusRequests.length, 2);
  assert.equal(openStatus(page), 1);
});

// The ticker names restaurants as the statuses do. It reads 200 events, so that the links of a busy day are among them.
test('the ticker names restaurants from the statuses and reads 200 events', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const events = [
    { at: '2026-12-21T14:40:00Z', kind: 'slot_alert', restaurant: 'eightysix', slot: { date: '2026-12-26', time: '19:30', partySize: 2 } },
    { at: '2026-12-21T14:50:00Z', kind: 'tick_error', restaurant: 'eightysix', error: 'boom' },
  ];
  const page = await runPage(baseRules(), { now, events, status: [st('eightysix', { name: 'The 86' })] });
  const [line] = tickerLines(events, now, { eightysix: 'The 86' });
  assert.match(line, /The 86/);
  assert.ok(textOf(page.$('ticker-track')).includes(line));
  assert.doesNotMatch(textOf(page.$('ticker-track')), /boom/);
  const asked = page.calls.filter(c => c.url.startsWith('/api/events'));
  assert.ok(asked.length > 0);
  assert.ok(asked.every(c => c.url === '/api/events?limit=200'));
});

test('a line leaves the strip once its event is a day old', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const events = [{ at: new Date(now - 86_400_000 + 30_000).toISOString(), kind: 'blocked', restaurant: 'eightysix' }];
  const page = await runPage(baseRules(), { now, events, status: [st('eightysix', { name: 'The 86' })] });
  assert.ok(textOf(page.$('ticker-track')).includes(tickerLines(events, now, { eightysix: 'The 86' })[0]));
  page.live.now += 60_000;
  await page.every(60_000);
  assert.equal(textOf(page.$('ticker-track')), 'Nothing new right now. Links, holds and bookings show up here as they happen.');
});

// The restaurant's name leads everywhere.
test('each ticker line keeps its whole text and sets its restaurant apart', async () => {
  const at = '2026-12-21T14:41:00Z';
  const slot = { date: '2026-12-26', time: '19:30', partySize: 2 };
  const events = [{ at, kind: 'booked', restaurant: 'eightysix', slot }, { at, kind: 'slot_alert', restaurant: 'carbone', slot }, { at, kind: 'blocked', restaurant: 'gone' }];
  const names = { eightysix: 'A', carbone: '<b>Table</b>' };
  const now = Date.parse(at) + 60_000;
  const page = await runPage(baseRules(), { now, events, status: [st('eightysix', { name: 'A' }), st('carbone', { name: '<b>Table</b>' })] });
  const lines = tickerLines(events, now, names);
  const groups = page.$('ticker-track').children;
  assert.equal(groups.length, 2); // the lines and their copy
  for (const g of groups) {
    assert.deepEqual(g.children.map(textOf), lines);
    assert.deepEqual(g.children.map(l => allByClass(l, 'nm').map(textOf)), [['gone'], ['<b>Table</b>'], ['A']]);
  }
  assert.doesNotMatch(script, /innerHTML/);
});

test("every ticket opens with its restaurant's name, then its stamp", async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const at = '2026-12-21T14:41:00Z';
  const slot = { date: '2026-12-26', time: '19:30', partySize: 2 };
  const cases = [
    ['Held for you', { status: [held()] }],
    ['Waiting for you', { status: [holding('carbone', 'h5', '2099-01-01T12:00:00Z')] }],
    ['Did you book it?', { status: [asked('carbone', 'h2', at)] }],
    ['Table found', { status: [st('carbone')], events: [{ at, kind: 'slot_found', restaurant: 'carbone', slot, mode: 'hold' }] }],
    ['Link sent', { status: [st('carbone')], events: [{ at, kind: 'slot_alert', restaurant: 'carbone', slot }] }],
    ['Booked', { status: [st('carbone', { booked: { at, slot, reservationId: null, via: 'confirm' } })] }],
    ['Check booking', { status: [st('carbone', { booked: { at, slot, reservationId: null, via: 'confirm', uncertain: true } })] }],
  ];
  for (const [stamp, opts] of cases) {
    const paper = byClass(ticketsOf(await runPage(baseRules(), { now, ...opts }))[0], 'paper');
    assert.ok(hasClass(paper.children[0], 'ticket-name'), stamp);
    assert.ok(hasClass(paper.children[1], 'ticket-top'), stamp);
    assert.ok(hasClass(paper.children[2], 'ticket-slot'), stamp);
    assert.equal(byClass(paper, 'stamp').textContent, stamp);
  }
});

test("a longer name steps down in size on its ticket", async () => {
  for (const [length, size] of [[1, ''], [6, ''], [8, ''], [9, 'm'], [15, 'm'], [16, 'l'], [28, 'l'], [29, 'xl'], [40, 'xl']]) {
    const page = await runPage(baseRules(), { status: [{ ...held(), name: 'n'.repeat(length) }] });
    assert.equal(byClass(ticketsOf(page)[0], 'ticket-name').className, size ? `ticket-name ${size}` : 'ticket-name', String(length));
  }
});

test('the size steps count characters, so an emoji counts once, and a ticket with no name is still drawn', async () => {
  for (const [length, size] of [[8, ''], [15, ' m'], [28, ' l'], [29, ' xl']]) {
    const page = await runPage(baseRules(), { status: [{ ...held(), name: `${'n'.repeat(length - 1)}\u{1F355}` }] });
    assert.equal(byClass(ticketsOf(page)[0], 'ticket-name').className, `ticket-name${size}`, String(length));
  }
  const nameless = await runPage(baseRules(), { status: [{ ...held(), id: undefined, name: undefined }] });
  assert.equal(byClass(ticketsOf(nameless)[0], 'ticket-name').className, 'ticket-name');
});

test("the restaurant's name leads the tickets, the drop, the rows, the chips, the panel and the add list", () => {
  const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
  const big = css.slice(0, css.indexOf('@media (max-width: 760px)'));
  const rule = sel => [...big.matchAll(/^([^{}\n]+) \{([^}]*)\}/gm)].filter(m => m[1] === sel).map(m => m[2]).join(' ');
  const pins = {
    '.ticket-name': ['margin: -2px 0 9px', 'font-size: 38px', 'font-weight: 800', 'letter-spacing: -1.4px', 'line-height: 1;', 'overflow-wrap: anywhere', 'text-wrap: balance'],
    '.ticket-name.m': ['font-size: 31px', 'letter-spacing: -1px', 'line-height: 1.04'],
    '.ticket-name.l': ['font-size: 25px', 'letter-spacing: -0.7px', 'line-height: 1.08'],
    '.ticket-name.xl': ['font-size: 21px', 'letter-spacing: -0.5px', 'line-height: 1.12'],
    // A ticket under another one shows its name and its day and time, also when the name takes two lines.
    '.ticket.covered .ticket-name.l': ['font-size: 21px', 'letter-spacing: -0.5px', 'line-height: 1.12'],
    '.ticket.covered .paper': ['padding-top: 12px'], '.ticket.covered .ticket-name': ['margin-bottom: 6px'], '.ticket.covered .ticket-slot': ['margin-top: 6px'],
    '.ticket-slot': ['margin-top: 9px', 'font-size: 15px', 'font-weight: 500', 'color: var(--ink)'],
    '.tix': ['height: 584px'],
    '.ticket': ['will-change: transform'],
    '.ticket.pos-0': ['top: 304px'], '.ticket.pos-1': ['top: 186px'], '.ticket.pos-2': ['top: 68px'], '.ticket.pos-3': ['top: -48px'],
    '#drop-name': ['font-size: clamp(40px, 11.6cqi, 72px)', 'letter-spacing: -2px', 'text-wrap: balance'],
    '.who .name': ['font-size: 24px', 'font-weight: 700', 'letter-spacing: -0.5px', 'line-height: 1.15'],
    '.chip .name': ['font-size: 16px', 'font-weight: 600', 'color: var(--text)'],
    '.chip .name:hover': ['color: var(--amber)'],
    '#panel-title': ['font-size: 32px', 'letter-spacing: -0.9px', 'line-height: 1.1'],
    '.sheet-head h2': ['font-size: 22px'], // Settings and Add keep theirs
    '.cat-name': ['font-size: 19px', 'font-weight: 700', 'letter-spacing: -0.3px'],
    '.ticker-track .nm': ['color: var(--text)'],
  };
  for (const sel of ['#drop-name', '.drop-line', '.who .name', '.chip .name', '#panel-title', '.cat-name']) pins[sel] = [...(pins[sel] ?? []), 'overflow-wrap: anywhere']; // a name of one long word
  for (const [sel, wants] of Object.entries(pins)) for (const w of wants) assert.ok(`${rule(sel)};`.includes(w), `${sel} { ${w} }`);
});

test('the footer says the bot runs on your own computer and where alerts go', async () => {
  const two = await runPage(baseRules(), { board: BOARD({ channels: ['Telegram', 'Discord'] }) });
  assert.equal(two.$('footer').children.map(textOf).join(' '), footerLine(['Telegram', 'Discord']));
  const none = await runPage(baseRules(), { board: BOARD({ channels: [] }) });
  assert.equal(none.$('footer').children.map(textOf).join(' '), footerLine([]));
});

test("Tables seen shows a dot-matrix bar for each of the bot zone's last seven days, and the week's count", async () => {
  const now = Date.parse('2026-12-21T16:00:00Z'); // Monday the 21st in New York, already the 22nd in Tokyo
  const week = [{ date: '2026-12-19', count: 4 }, { date: '2026-12-21', count: 2 }];
  const ny = await runPage(baseRules(), { now, board: BOARD({ week }) });
  const bars = ny.$('bars').children;
  assert.deepEqual(bars.map(b => byClass(b, 'bar-day').textContent), ['15', '16', '17', '18', '19', '20', '21']);
  assert.deepEqual(bars.map(b => byClass(b, 'bar-fill').style.height), ['0px', '0px', '0px', '0px', '80px', '0px', '40px']);
  assert.equal(bars[6].classList.contains('today'), true);
  assert.equal(ny.$('week-count').textContent, '6');
  assert.equal(ny.$('week-line').textContent, 'tables came and went over the last 7 days. Saturday the 19th was the busiest day, with 4.');
  const tokyo = await runPage(baseRules(), { now, zone: 'Asia/Tokyo', board: BOARD({ week }) });
  assert.equal(byClass(tokyo.$('bars').children[6], 'bar-day').textContent, '22');
  // A tie names no single day, and a quiet week says only the count.
  const tie = await runPage(baseRules(), { now, board: BOARD({ week: [{ date: '2026-12-19', count: 4 }, { date: '2026-12-21', count: 4 }] }) });
  assert.equal(tie.$('week-line').textContent, 'tables came and went over the last 7 days. The busiest days had 4 each.');
  const today = await runPage(baseRules(), { now, board: BOARD({ week: [{ date: '2026-12-21', count: 1 }] }) });
  assert.equal(today.$('week-line').textContent, 'table came and went over the last 7 days. Today is the busiest day so far, with 1.');
  const quiet = await runPage(baseRules(), { now, board: BOARD({ week: [] }) });
  assert.equal(quiet.$('week-count').textContent, '0');
  assert.equal(quiet.$('week-line').textContent, 'tables came and went over the last 7 days.');
});

// One switch for every restaurant, "Alert again for the same table", on by default, saved through the rules API like
// the other settings.
test('the alert-again switch shows on when the rules do not mention it, and off when they switch it off', async () => {
  const on = await runPage(baseRules());
  await settle();
  assert.equal(on.$('a-again').checked, true);
  const off = await runPage({ ...baseRules(), alertSameTableAgain: false });
  await settle();
  assert.equal(off.$('a-again').checked, false);
});

test('flipping the alert-again switch saves it at once through the rules API, leaving every restaurant as it was', async () => {
  const page = await runPage(baseRules());
  await settle();
  page.$('a-again').checked = false;
  const saving = page.$('a-again').onchange();
  assert.equal(page.$('a-again').disabled, true); // no second tap while the save is under way
  await saving;
  assert.equal(page.$('a-again').disabled, false);
  assert.equal(page.puts.length, 1);
  assert.equal(page.puts[0].body.alertSameTableAgain, false);
  assert.equal(page.puts[0].rev, 'rev0'); // the copy it was read from, so a stale page is refused (409)
  assert.deepEqual(page.puts[0].body.restaurants, baseRules().restaurants);
  assert.deepEqual(page.puts[0].body.pauses, baseRules().pauses);
  page.$('a-again').checked = true;
  await page.$('a-again').onchange();
  assert.equal(page.puts[1].body.alertSameTableAgain, true);
  assert.equal(page.$('a-again').checked, true);
  assert.deepEqual(page.alerts, []);
});

// "Tables for DashPass members" works the same way. DashPass is DoorDash's, so without a DoorDash restaurant on the list there is
// nothing to switch.
test('the DashPass switch shows what is saved, saves at once, and goes back when the save fails', async () => {
  for (const [value, on] of [[undefined, true], [true, true], [false, false]]) {
    const page = await runPage({ ...baseRules(), alertDashPassTables: value });
    page.$('settings-open').onclick();
    assert.equal(page.$('a-dashpass').checked, on, String(value));
  }
  const page = await runPage(baseRules());
  page.$('a-dashpass').checked = false;
  const saving = page.$('a-dashpass').onchange();
  assert.equal(page.$('a-dashpass').disabled, true);
  await saving;
  assert.deepEqual([page.$('a-dashpass').disabled, page.$('a-dashpass').checked], [false, false]);
  assert.deepEqual([page.puts.length, page.puts[0].rev, page.puts[0].body], [1, 'rev0', { ...baseRules(), alertDashPassTables: false }]);
  assert.equal(textOf(page.$('toast')), 'Tables for DashPass members: off');
  const refused = await runPage(baseRules(), { putStatus: 500 });
  refused.$('a-dashpass').checked = false;
  await refused.$('a-dashpass').onchange();
  assert.deepEqual([refused.$('a-dashpass').checked, refused.$('a-dashpass').disabled], [true, false]);
});

test('the DashPass switch is there while a DoorDash restaurant is on the list, on or off', async () => {
  assert.match(settingsHtml, /<div id="dashpass-row"[^>]*>[^]*id="a-dashpass"/);
  const shown = async restaurants => {
    const page = await runPage({ ...baseRules(), restaurants });
    page.$('settings-open').onclick();
    return !page.$('dashpass-row').hidden;
  };
  assert.equal(await shown([PRESETS.carbone, { ...EIGHTYSIX, enabled: false }]), true);
  assert.equal(await shown([PRESETS.carbone]), false);
  assert.equal(await shown([]), false);
});

// A failed save showed the whole page again from the rules, so what was typed in a restaurant's settings and not
// saved yet was lost. The switch alone goes back to what is saved.
test('a failed save puts the alert-again switch back as saved and leaves the rest of the page as it was', async () => {
  const page = await runPage(baseRules(), { putStatus: 500 });
  await settle();
  page.$('s-party').value = '4'; // typed, not saved yet
  page.$('a-again').checked = false;
  await page.$('a-again').onchange();
  assert.equal(page.alerts.length, 1);
  assert.equal(page.$('a-again').checked, true);
  assert.equal(page.$('a-again').disabled, false);
  assert.equal(page.$('s-party').value, '4');
});

test('a save from the page keeps the time zone', async () => {
  const page = await runPage({ ...baseRules(), timeZone: 'Asia/Tokyo' });
  await settle();
  page.$('a-again').checked = false;
  await page.$('a-again').onchange();
  assert.equal(page.puts[0].body.timeZone, 'Asia/Tokyo');
});

test('the page shows times in the zone it was served with', async () => {
  const status = [{ id: 'eightysix', phase: 'watching', testMode: true, target: 'The Eighty Six', lastTickAt: '2026-10-12T15:17:30Z', nextTickAt: null }];
  const lastCheck = page => page.$('status').children[1].children.map(c => c.textContent);
  const tokyo = await runPage(baseRules(), { zone: 'Asia/Tokyo', status });
  await settle();
  assert.equal(lastCheck(tokyo)[0], 'Last check: ');
  assert.match(lastCheck(tokyo)[1], /^Tue 10\/13 12:17 AM$/);
  const ny = await runPage(baseRules(), { status });
  await settle();
  assert.match(lastCheck(ny)[1], /^Mon 10\/12 11:17 AM$/);
  // The template names no zone of its own (the server fills the zone in).
  assert.doesNotMatch(html, /America\/New_York|New York time/);
});

test("the report's bars are named by the hour, and start at one line whatever the hour", async () => {
  const page = await runPage(baseRules(), { report: { ticks: 9, appearances: 6, byHour: { '09': 3, 12: 1, 22: 2 }, byOffset: {} } });
  await settle();
  const rows = allByClass(page.$('report'), 'row');
  assert.deepEqual(rows.map(r => [r.children[0].textContent, r.children[0].attrs.translate, r.children[2].textContent]),
    [['9 AM', 'no', '3'], ['12 PM', 'no', '1'], ['10 PM', 'no', '2']]);
  assert.match(html, /\n#report \.row > :first-child \{ min-width: 44px; \}/);
});

test("the report's opening times show the local field", async () => {
  const page = await runPage(baseRules(), { report: { ticks: 2, appearances: 0, byHour: {}, byOffset: {},
    opens: [{ at: '2026-10-13T14:00:04Z', local: '2026-10-13 23:00', horizon: '2026-11-12' }] } });
  await settle();
  assert.ok(page.$('report').children.some(c => c.textContent === 'New dates opened at: Tue 10/13 11:00 PM (through Thu 11/12)'));
});

// What waits for an answer is a ticket of 01 Next drop, and a tap on its buttons answers it through the API.
const held = (choices = ['confirm', 'manual', 'cancel']) => ({ id: 'eightysix', name: 'The Eighty Six', phase: 'holding', testMode: false, target: 'The Eighty Six',
  lastTickAt: null, nextTickAt: null, handoffs: [],
  awaiting: { holdId: 'h1', slot: { date: '2026-10-20', time: '19:00', partySize: 2 }, deadline: '2099-01-01T12:00:00Z', choices } });
// A ticket that comes to the front, and at 760px and narrower the whole stack when its order changes, takes no
// answer for a second and until the ticket's print has ended. awake() lets that second pass.
const awake = async page => {
  for (const t of page.timeouts.filter(x => x.ms === 1000 && !x.cleared)) {
    t.cleared = true;
    t.fn();
  }
  await settle();
};
const asleep = n => buttonsIn(n).length > 0 && buttonsIn(n).every(b => b.inert === true);
const answering = n => buttonsIn(n).length > 0 && buttonsIn(n).every(b => b.inert === false);

test('what waits for an answer has no list of its own', () => {
  assert.doesNotMatch(html, /id="asks-box"|id="asks"/);
});

test('a held table shows its choices and a click posts the decision', async () => {
  const page = await runPage(baseRules(), { status: [held()], postReply: { result: 'accepted', text: 'Sending you the link to book it yourself.' } });
  const [ticket] = ticketsOf(page);
  assert.equal(byClass(ticket, 'stamp').textContent, 'Held for you');
  assert.equal(byClass(ticket, 'ticket-name').textContent, 'The Eighty Six');
  assert.equal(byClass(ticket, 'ticket-slot').textContent, 'Tue, Oct 20 · 7:00 PM · 2 people');
  assert.deepEqual(buttonsIn(ticket).map(b => b.textContent), ['Book it for me', "I'll book it myself", 'Skip']);
  await awake(page);
  const running = buttonsIn(ticket)[1].onclick();
  assert.ok(buttonsIn(ticket).every(b => b.disabled === true));
  await running;
  assert.deepEqual(page.posts, [{ path: '/api/decide', body: { holdId: 'h1', decision: 'manual' } }]);
  assert.equal(page.$('toast').textContent, 'Sending you the link to book it yourself.');
});

// A held ticket offers only the buttons its hold offers. A DoorDash hold has no "I'll book it myself": offering it there
// would release a real hold.
test('a held ticket with two choices shows exactly two buttons', async () => {
  const page = await runPage(baseRules(), { status: [held(['confirm', 'cancel'])] });
  const [ticket] = ticketsOf(page);
  assert.deepEqual(buttonsIn(ticket).map(b => b.textContent), ['Book it for me', 'Skip']);
  await awake(page);
  await buttonsIn(ticket)[1].onclick();
  assert.deepEqual(page.posts, [{ path: '/api/decide', body: { holdId: 'h1', decision: 'cancel' } }]);
});

test('an open hand-off offers I booked it and I didn\'t', async () => {
  const status = [{ ...held(), awaiting: null, handoffs: [{ holdId: 'h2', slot: { date: '2026-10-21', time: '19:00', partySize: 4 }, at: '2026-10-20T12:00:00Z' }] }];
  const page = await runPage(baseRules(), { status, postReply: { result: 'accepted', text: 'Recorded as booked.' } });
  const [ticket] = ticketsOf(page);
  assert.equal(byClass(ticket, 'stamp').textContent, 'Did you book it?');
  assert.equal(byClass(ticket, 'ticket-slot').textContent, 'Wed, Oct 21 · 7:00 PM · 4 people');
  assert.deepEqual(buttonsIn(ticket).map(b => b.textContent), ['I booked it', "I didn't"]);
  await awake(page);
  await buttonsIn(ticket)[0].onclick();
  assert.deepEqual(page.posts, [{ path: '/api/handoff', body: { holdId: 'h2', booked: true } }]);
  assert.equal(page.$('toast').textContent, 'Recorded as booked.');
});

test('nothing waiting hides the list', async () => {
  const page = await runPage(baseRules(), { status: [{ ...held(), awaiting: null }] });
  assert.deepEqual(ticketsOf(page), []);
});

test('polling again with nothing changed keeps the same buttons', async () => {
  const page = await runPage(baseRules(), { status: [held()] });
  const first = ticketsOf(page)[0];
  const buttons = buttonsIn(first);
  await page.poll();
  assert.equal(ticketsOf(page)[0], first);
  assert.deepEqual(buttonsIn(ticketsOf(page)[0]), buttons);
});

// A hold that expires while its ticket is on screen.
test('an expired decision drops the ticket with a plain line', async () => {
  for (const result of ['expired', 'unknown']) {
    const page = await runPage(baseRules(), { status: [held()], postReply: { result, text: 'That table was already released.' } });
    await awake(page);
    await buttonsIn(ticketsOf(page)[0])[0].onclick();
    assert.equal(page.$('toast').textContent, 'That table was already released.', result);
    assert.deepEqual(ticketsOf(page), [], result);
    assert.deepEqual(page.alerts, [], result);
    await page.poll(); // the status can still list the hold for a moment: its ticket stays gone
    assert.deepEqual(ticketsOf(page), [], result);
  }
  assert.doesNotMatch(script, /already released/); // the words are the bot's own
});

test('the other tickets say Table found, Link sent and Booked', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const events = [
    { at: '2026-12-21T14:41:00Z', kind: 'slot_found', restaurant: 'carbone', slot: { date: '2026-12-26', time: '19:30', partySize: 2 }, mode: 'hold' },
    { at: '2026-12-21T14:20:00Z', kind: 'slot_alert', restaurant: 'eightysix', slot: { date: '2026-12-27', time: '20:00', partySize: 4 } },
  ];
  const booked = { at: '2026-12-14T17:00:00Z', slot: { date: '2026-12-28', time: '18:00', partySize: 2 }, reservationId: null, via: 'confirm' };
  const status = [st('eightysix'), st('carbone', { phase: 'booked', booked })];
  const page = await runPage(listOf(EIGHTYSIX, PRESETS.carbone), { now, events, status });
  const tickets = ticketsOf(page);
  assert.deepEqual(tickets.map(t => byClass(t, 'stamp').textContent), ['Table found', 'Link sent', 'Booked']);
  assert.deepEqual(tickets.map(t => byClass(t, 'when').textContent), ['9:41 AM', '9:20 AM', 'Dec 14']);
  assert.deepEqual(tickets.map(t => byClass(t, 'ticket-slot').textContent),
    ['Sat, Dec 26 · 7:30 PM · 2 people', 'Sun, Dec 27 · 8:00 PM · 4 people', 'Mon, Dec 28 · 6:00 PM · 2 people']);
  assert.deepEqual(tickets.flatMap(buttonsIn), []);
  // A booking in front says where its confirmation is.
  const alone = await runPage(listOf(PRESETS.carbone), { now, status: [st('carbone', { phase: 'booked', booked })] });
  assert.equal(byClass(ticketsOf(alone)[0], 'ticket-line').textContent, 'The bot pressed the final button, and the confirmation is in your Resy account.');
});

// Above 760px the tickets overlap, so only the front one answers. A click, Enter or Space on a covered ticket brings it
// to the front and answers nothing. At 760px and narrower every ticket shows and answers.
const asked = (id, holdId, at) => st(id, { handoffs: [{ holdId, slot: { date: '2026-10-21', time: '20:00', partySize: 2 }, at }] });
const holding = (id, holdId, deadline) => st(id, { phase: 'holding',
  awaiting: { holdId, slot: { date: '2026-10-22', time: '19:30', partySize: 2 }, deadline, choices: ['confirm', 'manual', 'cancel'] } });
const ticketNames = page => ticketsOf(page).map(t => byClass(t, 'ticket-name').textContent);
const keyPress = key => ({ key, prevented: false, preventDefault() { this.prevented = true; } });
const covered = t => hasClass(t, 'covered') && t.attrs.role === 'button' && t.tabIndex === 0;
const plain = t => !hasClass(t, 'covered') && t.attrs.role === undefined && t.tabIndex !== 0 && !t.onclick && !t.onkeydown;

test('a covered ticket hides its buttons, so nothing of them peeks out from under the front one', () => {
  assert.match(html, /\.ticket\.covered :is\(\.t-main, \.t-row\) \{ visibility: hidden; \}/);
  assert.match(html, /\.ticket\.covered \{[^}]*cursor: pointer/);
  assert.match(html, /\.ticket:focus-visible \{[^}]*outline: 2px solid var\(--amber\)/);
});

test('above 760px only the front ticket answers, and a click on a covered one brings it to the front and sends nothing', async () => {
  const status = [held(), asked('carbone', 'h2', '2026-10-20T12:00:00Z')];
  const page = await runPage(baseRules(), { status, postReply: { result: 'accepted', text: 'Recorded as booked.' } });
  assert.deepEqual(ticketNames(page), ['The Eighty Six', 'Carbone']); // the hold first, the hand-off under it
  await awake(page);
  const [front, under] = ticketsOf(page);
  assert.ok(plain(front));
  assert.ok(answering(front));
  // The hand-off is covered: its buttons take no click and no Tab focus, and pressing them anyway does nothing.
  assert.ok(covered(under));
  assert.equal(under.attrs['aria-label'], 'Show Carbone');
  assert.deepEqual(buttonsIn(under).map(b => [b.textContent, b.inert]), [['I booked it', true], ["I didn't", true]]);
  for (const b of buttonsIn(under)) await b.onclick?.();
  const sent = page.calls.length;
  under.onclick({ target: under });
  await settle();
  assert.deepEqual(page.posts, []);
  assert.equal(page.calls.length, sent); // the click only raised the ticket: no request at all
  assert.deepEqual(ticketNames(page), ['Carbone', 'The Eighty Six']);
  const [raised, hold] = ticketsOf(page);
  assert.ok(hasClass(raised, 'pos-0') && plain(raised));
  assert.equal(page.doc.activeElement, raised); // the focus is on the raised ticket itself, not on the page
  assert.equal(raised.tabIndex, -1);
  assert.ok(covered(hold) && asleep(hold)); // the hold waits under it now
  // The raised ticket's answers wait a second: a tap that lands meanwhile does nothing.
  assert.ok(asleep(raised));
  await buttonsIn(raised)[0].onclick();
  assert.deepEqual(page.posts, []);
  await awake(page);
  assert.ok(answering(raised) && asleep(hold));
  await buttonsIn(raised)[0].onclick();
  assert.deepEqual(page.posts, [{ path: '/api/handoff', body: { holdId: 'h2', booked: true } }]);
  assert.equal(page.$('toast').textContent, 'Recorded as booked.');
});

test("with two holds, the covered one's Book it for me cannot act until a click brings that ticket to the front", async () => {
  const page = await runPage(baseRules(), { status: [held(), holding('oresh', 'h3', '2099-01-01T13:00:00Z')] });
  assert.deepEqual(ticketNames(page), ['The Eighty Six', "Or'esh"]); // the sooner deadline first, as the board orders them
  await awake(page);
  const under = ticketsOf(page)[1];
  assert.ok(covered(under));
  assert.deepEqual(buttonsIn(under).map(b => [b.textContent, b.inert]), [['Book it for me', true], ["I'll book it myself", true], ['Skip', true]]);
  for (const b of buttonsIn(under)) await b.onclick?.();
  under.onclick({ target: under });
  await settle();
  assert.deepEqual(page.posts, []);
  assert.deepEqual(ticketNames(page), ["Or'esh", 'The Eighty Six']);
  await awake(page);
  await buttonsIn(ticketsOf(page)[0])[0].onclick();
  assert.deepEqual(page.posts, [{ path: '/api/decide', body: { holdId: 'h3', decision: 'confirm' } }]);
});

test('above 760px Tab reaches a covered ticket, and Enter or Space brings it to the front with the focus on it', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const events = [{ at: '2026-12-21T14:20:00Z', kind: 'slot_alert', restaurant: 'oresh', slot: { date: '2026-12-27', time: '20:00', partySize: 4 } }];
  const page = await runPage(baseRules(), { now, events, status: [held(), asked('carbone', 'h2', '2026-12-21T12:00:00Z'), st('oresh')] });
  assert.deepEqual(ticketNames(page), ['The Eighty Six', 'Carbone', "Or'esh"]);
  assert.deepEqual(ticketsOf(page).slice(1).map(t => [t.tabIndex, t.attrs['aria-label']]), [[0, 'Show Carbone'], [0, "Show Or'esh"]]);
  const enter = keyPress('Enter');
  ticketsOf(page)[1].onkeydown(enter);
  await settle();
  assert.ok(enter.prevented);
  assert.deepEqual(ticketNames(page), ['Carbone', 'The Eighty Six', "Or'esh"]);
  // The focus is on the raised ticket itself, outside the Tab order, while its answers wait their second.
  const raised = ticketsOf(page)[0];
  assert.equal(page.doc.activeElement, raised);
  assert.equal(raised.tabIndex, -1);
  assert.ok(asleep(raised));
  // Space too, here on a ticket with no buttons; the others keep the board's order.
  const space = keyPress(' ');
  ticketsOf(page)[2].onkeydown(space);
  await settle();
  assert.ok(space.prevented);
  assert.deepEqual(ticketNames(page), ["Or'esh", 'The Eighty Six', 'Carbone']);
  const front = ticketsOf(page)[0];
  assert.equal(page.doc.activeElement, front);
  assert.equal(front.tabIndex, -1);
  // Any other key leaves a covered ticket where it is.
  const other = keyPress('a');
  ticketsOf(page)[1].onkeydown(other);
  await settle();
  assert.ok(!other.prevented);
  assert.deepEqual(ticketNames(page), ["Or'esh", 'The Eighty Six', 'Carbone']);
  assert.deepEqual(page.posts, []);
});

test('a raise lasts through the redraws and while its ticket is on the board, and a raised ticket that is not due gives way to a new answer', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const status = [held(), asked('carbone', 'h2', '2026-12-21T12:00:00Z'), st('oresh')];
  const page = await runPage(baseRules(), { now, status });
  ticketsOf(page)[1].onclick({});
  await settle();
  const front = ticketsOf(page)[0];
  await page.every(1000);
  await page.every(5000);
  await page.every(60000);
  assert.deepEqual(ticketNames(page), ['Carbone', 'The Eighty Six']);
  assert.equal(ticketsOf(page)[0], front); // not even rebuilt
  // A new found or sent table joins behind it.
  page.live.events = [{ at: '2026-12-21T14:50:00Z', kind: 'slot_alert', restaurant: 'oresh', slot: { date: '2026-12-27', time: '20:00', partySize: 4 } }];
  await page.every(60000);
  assert.deepEqual(ticketNames(page), ['Carbone', 'The Eighty Six', "Or'esh"]);
  // So does a new hand-off: the raised hand-off is due, so it stays in front.
  page.live.events = [];
  page.live.status = [held(), asked('carbone', 'h2', '2026-12-21T12:00:00Z'), asked('oresh', 'h4', '2026-12-21T13:00:00Z')];
  await page.poll();
  assert.deepEqual(ticketNames(page), ['Carbone', 'The Eighty Six', "Or'esh"]);
  await page.poll();
  assert.deepEqual(ticketNames(page), ['Carbone', 'The Eighty Six', "Or'esh"]);
  // Another ticket leaving keeps the raise.
  page.live.status = status;
  await page.every(5000);
  assert.deepEqual(ticketNames(page), ['Carbone', 'The Eighty Six']);
  // The raised ticket leaving ends its raise: a sent ticket raised, gone, then back takes its place in the board's order.
  const sent = [{ at: '2026-12-21T14:50:00Z', kind: 'slot_alert', restaurant: 'oresh', slot: { date: '2026-12-27', time: '20:00', partySize: 4 } }];
  page.live.events = sent;
  await page.every(60000);
  ticketsOf(page)[2].onclick({});
  await settle();
  assert.deepEqual(ticketNames(page), ["Or'esh", 'The Eighty Six', 'Carbone']); // one raise at a time: the rest in the board's order
  page.live.events = [];
  await page.every(60000);
  assert.deepEqual(ticketNames(page), ['The Eighty Six', 'Carbone']);
  page.live.events = sent;
  await page.every(60000);
  assert.deepEqual(ticketNames(page), ['The Eighty Six', 'Carbone', "Or'esh"]);
  // A raised ticket that is not due gives way to a new answer, and the board's order comes back.
  ticketsOf(page)[2].onclick({});
  await settle();
  assert.deepEqual(ticketNames(page), ["Or'esh", 'The Eighty Six', 'Carbone']);
  page.live.status = [held(), asked('carbone', 'h2', '2026-12-21T12:00:00Z'), asked('oresh', 'h4', '2026-12-21T13:00:00Z')];
  await page.every(5000);
  assert.deepEqual(ticketNames(page), ['The Eighty Six', "Or'esh", 'Carbone', "Or'esh"]);
  assert.deepEqual(page.posts, []);
});

test('at 760px and narrower every ticket shows and answers, and a click or key on a ticket reorders nothing', async () => {
  const status = [held(), asked('carbone', 'h2', '2026-10-20T12:00:00Z')];
  const page = await runPage(baseRules(), { status, narrow: true, postReply: { result: 'accepted', text: 'Recorded as booked.' } });
  assert.deepEqual(ticketNames(page), ['The Eighty Six', 'Carbone']);
  assert.ok(ticketsOf(page).every(plain));
  await awake(page);
  assert.ok(ticketsOf(page).every(answering));
  await buttonsIn(ticketsOf(page)[1])[0].onclick();
  assert.deepEqual(page.posts, [{ path: '/api/handoff', body: { holdId: 'h2', booked: true } }]);
  assert.deepEqual(ticketNames(page), ['The Eighty Six', 'Carbone']);
});

test("when the window narrows to 760px, a raised ticket that is not due gives way to the board's order, and a due one stays in front", async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const events = [{ at: '2026-12-21T14:20:00Z', kind: 'slot_alert', restaurant: 'oresh', slot: { date: '2026-12-27', time: '20:00', partySize: 4 } }];
  const page = await runPage(baseRules(), { now, events, status: [held(), asked('carbone', 'h2', '2026-12-21T12:00:00Z'), st('oresh')] });
  const answers = () => ticketsOf(page).filter(t => buttonsIn(t).length);
  ticketsOf(page)[2].onclick({});
  await settle();
  assert.deepEqual(ticketNames(page), ["Or'esh", 'The Eighty Six', 'Carbone']);
  await page.narrowTo(true);
  assert.deepEqual(ticketNames(page), ['The Eighty Six', 'Carbone', "Or'esh"]);
  assert.ok(ticketsOf(page).every(plain));
  assert.ok(answers().every(asleep)); // the stack moved: its answers wait a second
  await awake(page);
  assert.ok(answers().every(answering));
  await page.narrowTo(false); // wider again: the raise does not come back, and the hand-off is covered again
  assert.deepEqual(ticketNames(page), ['The Eighty Six', 'Carbone', "Or'esh"]);
  assert.ok(covered(ticketsOf(page)[1]));
  // A raised hand-off is due, so it stays in front when the window narrows. The order holds, but every ticket moved, so
  // the answers wait their second.
  ticketsOf(page)[1].onclick({});
  await settle();
  await awake(page);
  await page.narrowTo(true);
  assert.deepEqual(ticketNames(page), ['Carbone', 'The Eighty Six', "Or'esh"]);
  assert.ok(answers().every(asleep));
  await awake(page);
  assert.ok(answers().every(answering));
  assert.deepEqual(page.posts, []);
});

// The front ticket could change under the pointer, so a tap answered another table. A due front ticket stays in front
// while it is on the board, and a ticket that comes to the front waits a second (and until its print has ended) before
// it takes an answer.
test('a hold that arrives while another is in front joins behind it, so a tap aimed at Book it for me books the table shown', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  // Or'esh's hold comes on the 5 s poll with a later deadline, then with a sooner one, which the board would put first.
  for (const deadline of ['2199-01-01T11:00:00Z', '2098-01-01T11:00:00Z']) {
    const page = await runPage(baseRules(), { now, status: [held(), st('oresh')] });
    await awake(page);
    assert.deepEqual(ticketNames(page), ['The Eighty Six']);
    page.live.status = [held(), holding('oresh', 'h3', deadline)];
    await page.every(5000);
    assert.deepEqual(ticketNames(page), ['The Eighty Six', "Or'esh"], deadline);
    const front = ticketsOf(page)[0];
    assert.ok(answering(front), deadline); // the front did not change, so its answers stay awake
    assert.ok(covered(ticketsOf(page)[1]), deadline);
    await buttonsIn(front)[0].onclick();
    assert.deepEqual(page.posts, [{ path: '/api/decide', body: { holdId: 'h1', decision: 'confirm' } }], deadline);
  }
});

test('when the front hold lapses, the hand-off that comes to the front takes no answer for a second', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const soon = st('oresh', { phase: 'holding', awaiting: { holdId: 'h9', slot: { date: '2026-12-27', time: '19:00', partySize: 2 }, deadline: '2026-12-21T15:00:03Z', choices: ['confirm', 'cancel'] } });
  const page = await runPage(baseRules(), { now, status: [soon, asked('carbone', 'h2', '2026-12-21T12:00:00Z')] });
  await awake(page);
  assert.deepEqual(ticketNames(page), ["Or'esh", 'Carbone']);
  page.live.now = now + 4000;
  await page.every(1000);
  assert.deepEqual(ticketNames(page), ['Carbone']);
  const front = ticketsOf(page)[0];
  assert.deepEqual(buttonsIn(front).map(b => [b.textContent, b.inert]), [['I booked it', true], ["I didn't", true]]);
  await buttonsIn(front)[0].onclick(); // the tap aimed at Or'esh's Book it for me
  assert.deepEqual(page.posts, []);
  await awake(page);
  assert.ok(answering(front));
  await buttonsIn(front)[0].onclick();
  assert.deepEqual(page.posts, [{ path: '/api/handoff', body: { holdId: 'h2', booked: true } }]);
});

test("a hand-off in front stays there when a hold arrives, and once it is answered the board's order picks the next front", async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const handoff = asked('carbone', 'h2', '2026-12-21T12:00:00Z');
  const page = await runPage(baseRules(), { now, status: [handoff, st('oresh')] });
  await awake(page);
  page.live.status = [handoff, holding('oresh', 'h3', '2026-12-21T15:04:00Z')];
  await page.every(5000);
  assert.deepEqual(ticketNames(page), ['Carbone', "Or'esh"]); // the board puts the hold first; the hand-off in front stays
  assert.ok(answering(ticketsOf(page)[0]));
  assert.ok(covered(ticketsOf(page)[1]));
  page.live.status = [st('carbone'), holding('oresh', 'h3', '2026-12-21T15:04:00Z')];
  await page.every(5000);
  assert.deepEqual(ticketNames(page), ["Or'esh"]);
  assert.ok(asleep(ticketsOf(page)[0]));
  await awake(page);
  assert.ok(answering(ticketsOf(page)[0]));
});

test('a front ticket that is not due gives way to a new hold, whose answers wait their second', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const events = [{ at: '2026-12-21T14:20:00Z', kind: 'slot_alert', restaurant: 'oresh', slot: { date: '2026-12-27', time: '20:00', partySize: 4 } }];
  const page = await runPage(baseRules(), { now, events, status: [st('eightysix'), st('oresh')] });
  await awake(page);
  assert.deepEqual(ticketNames(page), ["Or'esh"]);
  page.live.status = [held(), st('oresh')];
  await page.every(5000);
  assert.deepEqual(ticketNames(page), ['The Eighty Six', "Or'esh"]);
  assert.ok(asleep(ticketsOf(page)[0]));
  await awake(page);
  assert.ok(answering(ticketsOf(page)[0]));
});

test('a ticket that comes to the front takes no answer for a second, nor until its print has ended', async () => {
  // The print ends last.
  const page = await runPage(baseRules(), { status: [held()], printing: true });
  const front = ticketsOf(page)[0];
  assert.ok(hasClass(front, 'print') && asleep(front));
  await awake(page);
  assert.ok(asleep(front)); // a second has passed, but the ticket still prints
  await buttonsIn(front)[0].onclick();
  assert.deepEqual(page.posts, []);
  await page.endPrints();
  assert.ok(answering(front));
  // The second ends last.
  const other = await runPage(baseRules(), { status: [held()], printing: true });
  await other.endPrints();
  assert.ok(asleep(ticketsOf(other)[0]));
  await awake(other);
  assert.ok(answering(ticketsOf(other)[0]));
  await buttonsIn(ticketsOf(other)[0])[0].onclick();
  assert.deepEqual(other.posts, [{ path: '/api/decide', body: { holdId: 'h1', decision: 'confirm' } }]);
});

test('under reduced motion nothing prints, and the answers still wait the full second', async () => {
  assert.match(html, /@media \(prefers-reduced-motion: reduce\) \{[^@]*\.ticket\.print[^@]*\{ animation: none; \}/);
  const page = await runPage(baseRules(), { status: [held()] }); // the page finds no print running
  const front = ticketsOf(page)[0];
  assert.ok(asleep(front));
  await buttonsIn(front)[0].onclick();
  assert.deepEqual(page.posts, []);
  await awake(page);
  assert.ok(answering(front));
});

test('at 760px and narrower, any change in the order of the stack puts every answer to sleep for a second', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const handoff = asked('carbone', 'h2', '2026-12-21T12:00:00Z');
  const page = await runPage(baseRules(), { now, narrow: true, status: [held(), handoff, st('oresh')] });
  const all = () => ticketsOf(page).filter(t => buttonsIn(t).length);
  await awake(page);
  assert.ok(all().every(answering));
  await page.poll(); // nothing changed: the answers stay awake
  assert.ok(all().every(answering));
  // A hand-off arrives and joins the stack behind the hold in front, which moves Carbone down.
  page.live.status = [held(), handoff, asked('oresh', 'h4', '2026-12-21T13:00:00Z')];
  await page.every(5000);
  assert.deepEqual(ticketNames(page), ['The Eighty Six', "Or'esh", 'Carbone']);
  assert.ok(all().every(asleep));
  for (const b of ticketsOf(page).flatMap(buttonsIn)) await b.onclick();
  assert.deepEqual(page.posts, []);
  await awake(page);
  assert.ok(all().every(answering));
  // A ticket leaving moves the rest up: asleep again.
  page.live.status = [held(), st('carbone'), asked('oresh', 'h4', '2026-12-21T13:00:00Z')];
  await page.every(5000);
  assert.deepEqual(ticketNames(page), ['The Eighty Six', "Or'esh"]);
  assert.ok(all().every(asleep));
  await awake(page);
  assert.ok(all().every(answering));
});

// The line of a hold in front follows its restaurant's test mode. A stale one would say that the bot stops before the
// final button while a tap books for real. The line moves the buttons under it, so the answers wait again.
test("switching test mode under a waiting front hold changes its line within one poll, and its answers wait again", async () => {
  const TEST_LINE = 'Test mode is on, so the bot stops just before the final button.';
  const RESY_LINE = "This table isn't secured yet. The bot books it the moment you tap Book it for me.";
  const hand = asked('oresh', 'h2', '2026-10-20T12:00:00Z');
  const rules = listOf(EIGHTYSIX, PRESETS.carbone, PRESETS.oresh);
  for (const [id, realLine] of [['eightysix', null], ['carbone', RESY_LINE]]) {
    for (const narrow of [false, true]) {
      for (const testMode of [true, false]) {
        const label = `${id}, narrow ${narrow}, test mode ${testMode} first`;
        const status = on => [{ ...holding(id, 'h5', '2099-01-01T12:00:00Z'), testMode: on }, hand];
        const line = on => (on ? TEST_LINE : realLine);
        const shownLine = page => byClass(ticketsOf(page)[0], 'ticket-line')?.textContent ?? null;
        const page = await runPage(rules, { status: status(testMode), narrow });
        const takers = () => (narrow ? ticketsOf(page) : ticketsOf(page).slice(0, 1));
        await awake(page);
        assert.equal(shownLine(page), line(testMode), label);
        assert.equal(takers().length, narrow ? 2 : 1, label);
        // Nothing shown changed: the same tickets, still awake, and no new wait.
        const before = ticketsOf(page)[0];
        const waits = page.timeouts.filter(t => t.ms === 1000).length;
        await page.poll();
        assert.equal(ticketsOf(page)[0], before, label);
        assert.equal(page.timeouts.filter(t => t.ms === 1000).length, waits, label);
        assert.ok(takers().every(answering), label);
        page.live.status = status(!testMode);
        await page.every(5000);
        assert.equal(shownLine(page), line(!testMode), label);
        assert.ok(takers().every(asleep), label);
        for (const b of takers().flatMap(buttonsIn)) await b.onclick();
        assert.deepEqual(page.posts, [], label);
        await awake(page);
        assert.ok(takers().every(answering), label);
        await buttonsIn(ticketsOf(page)[0])[0].onclick();
        assert.deepEqual(page.posts, [{ path: '/api/decide', body: { holdId: 'h5', decision: 'confirm' } }], label);
      }
    }
  }
});

// At 760px and narrower every ticket takes answers, and only the top one said what an answer does: that a Resy table is not
// secured yet, that test mode stops the bot, or what I booked it is for.
test('at 760px and narrower every ticket that takes answers says what they do, and above it only the front one', async () => {
  const TEST_LINE = 'Test mode is on, so the bot stops just before the final button.';
  const RESY_LINE = "This table isn't secured yet. The bot books it the moment you tap Book it for me.";
  const HAND_LINE = 'The bot sent you the link and keeps watching. Once you have booked, tap I booked it so the bot does not book it again.';
  const resy = testMode => ({ ...holding('carbone', 'h2', '2099-01-01T13:00:00Z'), testMode });
  const booked = { at: '2026-12-20T15:00:00Z', slot: { date: '2026-12-26', time: '19:00', partySize: 2 }, reservationId: null, via: 'auto' };
  const last = st('tatiana', { platform: 'resy', phase: 'booked', booked });
  const status = [{ ...holding('eightysix', 'h1', '2099-01-01T12:00:00Z'), testMode: false }, resy(false), asked('oresh', 'h3', '2026-12-21T12:00:00Z'), last];
  const lines = page => ticketsOf(page).map(t => byClass(t, 'ticket-line')?.textContent ?? null);
  const small = await runPage(baseRules(), { now: TODAY, status, narrow: true });
  assert.deepEqual(ticketNames(small), ['The Eighty Six', 'Carbone', "Or'esh", 'tatiana']);
  assert.deepEqual(lines(small), [null, RESY_LINE, HAND_LINE, null]); // DoorDash holds the table, and a booking takes no answer
  // A line follows its restaurant's test mode in a lower ticket too, and moves the answers under it.
  await awake(small);
  small.live.status = [status[0], resy(true), ...status.slice(2)];
  await small.every(5000);
  assert.deepEqual(lines(small), [null, TEST_LINE, HAND_LINE, null]);
  assert.ok(takersOf(small, true).every(asleep));
  await awake(small);
  assert.ok(takersOf(small, true).every(answering));
  const wide = await runPage(baseRules(), { now: TODAY, status: [resy(true), ...status.slice(2)] });
  assert.deepEqual(lines(wide), [TEST_LINE, null, null]);
  await wide.narrowTo(true);
  assert.deepEqual(lines(wide), [TEST_LINE, HAND_LINE, null]);
  await wide.narrowTo(false);
  assert.deepEqual(lines(wide), [TEST_LINE, null, null]);
  // On top a booking has its line at any width.
  for (const narrow of [false, true]) assert.match(lines(await runPage(baseRules(), { now: TODAY, narrow, status: [last] }))[0], /^The bot pressed the final button, and the confirmation is in your Resy account\.$/);
});

// The name heads its ticket, so a longer or shorter one moves the buttons under it: by 9 px for one that steps down a size.
test('renaming a restaurant while its table waits puts the answers to sleep for a second', async () => {
  const hand = (name = 'Carbone') => ({ ...asked('carbone', 'h2', '2026-10-20T12:00:00Z'), name });
  const LONG = 'The Eighty Six Steakhouse';
  for (const narrow of [false, true]) {
    const page = await runPage(baseRules(), { narrow, status: [held(), hand()] });
    const takers = () => (narrow ? ticketsOf(page) : ticketsOf(page).slice(0, 1));
    await awake(page);
    page.live.status = [{ ...held(), name: LONG }, hand()];
    await page.every(5000);
    assert.deepEqual(ticketNames(page), [LONG, 'Carbone']);
    assert.ok(takers().every(asleep));
    for (const b of takers().flatMap(buttonsIn)) await b.onclick();
    assert.deepEqual(page.posts, []);
    await awake(page);
    assert.ok(takers().every(answering));
    await page.poll(); // the same name again: nothing waits
    assert.ok(takers().every(answering));
    // A name further back moves nothing above 760px, where only the front ticket answers. In the stack it does.
    page.live.status = [{ ...held(), name: LONG }, hand('Carbone and Friends of Carbone')];
    await page.every(5000);
    assert.equal(ticketNames(page)[1], 'Carbone and Friends of Carbone');
    assert.ok(takers().every(narrow ? asleep : answering));
    await awake(page);
    await buttonsIn(ticketsOf(page)[0])[0].onclick();
    assert.deepEqual(page.posts, [{ path: '/api/decide', body: { holdId: 'h1', decision: 'confirm' } }]);
  }
});

test('a front ticket that still waits is never cut from the four, and its answer still answers it', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const ids = ['r1', 'r2', 'r3', 'r4', 'r5'];
  const cases = [
    // Hand-offs come newest first, so the four after the first outrank it; holds soonest first, so the front one lapses last.
    ['hand-offs', (id, i) => asked(id, `h-${id}`, `2026-12-21T1${i}:00:00Z`), ['r1', 'r5', 'r4', 'r3'], ['r5', 'r4', 'r3', 'r2'],
      { path: '/api/handoff', body: { holdId: 'h-r1', booked: true } }],
    ['holds', (id, i) => holding(id, `h-${id}`, `2099-01-01T1${5 - i}:00:00Z`), ['r1', 'r5', 'r4', 'r3'], ['r5', 'r4', 'r3', 'r2'],
      { path: '/api/decide', body: { holdId: 'h-r1', decision: 'confirm' } }],
  ];
  for (const [label, make, withFront, without, post] of cases) {
    for (const narrow of [false, true]) {
      const all = ids.map(make);
      const page = await runPage(baseRules(), { now, narrow, status: all.slice(0, 1) });
      await awake(page);
      page.live.status = all.slice(0, 4);
      await page.every(5000);
      await awake(page);
      page.live.status = all;
      await page.every(5000);
      assert.deepEqual(ticketNames(page), withFront, label);
      if (narrow) await awake(page); // the stack below moved
      const front = ticketsOf(page)[0];
      assert.ok(answering(front), label);
      await buttonsIn(front)[0].onclick();
      assert.deepEqual(page.posts, [post], label);
      page.live.status = all.slice(1); // answered: the board's order again, with the one that had dropped out
      await page.every(5000);
      assert.deepEqual(ticketNames(page), without, label);
    }
  }
});

test('a raised ticket that waits for nothing still leaves when four newer ones outrank it', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const sent = (id, minute) => ({ at: `2026-12-21T14:${minute}:00Z`, kind: 'slot_alert', restaurant: id, slot: { date: '2026-12-27', time: '20:00', partySize: 2 } });
  const events = [sent('r1', 10), sent('r2', 20)];
  const page = await runPage(baseRules(), { now, events, status: ['r1', 'r2', 'r3', 'r4', 'r5'].map(id => st(id)) });
  ticketsOf(page)[1].onclick({});
  await settle();
  assert.deepEqual(ticketNames(page), ['r1', 'r2']);
  page.live.events = [...events, sent('r3', 30), sent('r4', 40), sent('r5', 50)];
  await page.every(60000);
  assert.deepEqual(ticketNames(page), ['r5', 'r4', 'r3', 'r2']);
});

// Paste a Resy or DoorDash link to add a restaurant, in the sheet that the header's Add a restaurant opens.
// Lilia is in the catalog; the other restaurants here are invented: two of one DoorDash page, and one on Resy (PASTED).
const HERON = '11111111-1111-4111-8111-111111111111';
const QUILLFISH = '22222222-2222-4222-8222-222222222222';
const LILIA = 'https://resy.com/cities/new-york-ny/venues/lilia';
// A restaurant as the bot adds it from a link: switched off, and with no release time.
const PASTED = newRestaurant({ platform: 'resy', name: "Marrowby's", resy: { venueId: 900001, slug: 'marrowbys', location: 'new-york-ny' } }, new Set());
const added = page => page.posts.filter(p => p.path === '/api/restaurants').map(p => p.body);

test('Add a restaurant offers a link and the New York list', async () => {
  const sheet = html.slice(html.indexOf('<div id="add-sheet"'), html.indexOf('<div id="toast"'));
  for (const id of ['add-link', 'add-go', 'add-note', 'add-choices']) assert.match(sheet, new RegExp(`id="${id}"`), id);
  assert.match(sheet, /<h3 id="catalog-head"[^>]*>From the New York list<\/h3>/);
  // Where a link comes from, before anyone has to ask.
  assert.match(sheet, /Open the restaurant's booking page on Resy or DoorDash in your browser, copy the address from the bar at the top and paste it here\.<\/p>\s*<div class="add-row">/);
  const page = await runPage(baseRules(), { addReply: () => [201, { ok: true, restaurant: fromCatalog(catalogEntry('lilia')) }] });
  assert.equal(page.$('add-sheet').hidden, true);
  await page.$('add-open').onclick();
  assert.equal(page.$('add-sheet').hidden, false);
  assert.equal(page.$('page').inert, true); // the sheet is modal: the board behind it takes no focus
  const open = catalogView(baseRules()).restaurants.filter(r => r.listed === null);
  const adds = buttonsIn(page.$('catalog'));
  assert.deepEqual(adds.map(b => b.textContent), open.map(() => 'Add'));
  assert.equal(page.$('catalog-head').hidden, false);
  const lilia = open.findIndex(r => r.id === 'lilia');
  await adds[lilia].onclick();
  assert.deepEqual(added(page), [{ link: open[lilia].link }]);
  assert.equal(page.$('s-name').value, catalogEntry('lilia').name);
  assert.equal(buttonsIn(page.$('catalog')).length, open.length - 1); // listed now
  page.$('add-close').onclick();
  assert.equal(page.$('add-sheet').hidden, true);
  assert.equal(page.$('page').inert, false);
  // With every catalog restaurant listed, the heading goes too.
  const full = await runPage(baseRules(), { catalog: { restaurants: catalogView(baseRules()).restaurants.map(r => ({ ...r, listed: r.id })) } });
  await full.$('add-open').onclick();
  assert.equal(full.$('catalog-head').hidden, true);
  assert.deepEqual(buttonsIn(full.$('catalog')), []);
});

test('a pasted link is added, selected, and the field cleared', async () => {
  const page = await runPage(baseRules(), { addReply: () => [201, { ok: true, restaurant: fromCatalog(catalogEntry('lilia')) }] });
  await settle();
  page.$('add-link').value = `  ${LILIA} `;
  await page.$('add-go').onclick();
  assert.deepEqual(added(page), [{ link: LILIA }]);
  assert.equal(page.$('add-link').value, '');
  assert.equal(page.$('s-name').value, catalogEntry('lilia').name);
  const inSheet = p => (p.$('add-note').hidden ? null : p.$('add-note').textContent);
  for (const said of [page.$('toast').textContent, inSheet(page)]) assert.equal(said, `${catalogEntry('lilia').name} is on the list, switched off. Switch it on when you're ready.`);
  assert.equal(page.$('add-go').disabled, false);
  assert.deepEqual(page.alerts, []);
  // One that the bot does not know the release time of, as most pasted ones are, asks for it.
  const unknown = await runPage(baseRules(), { addReply: () => unknown.live.addFails ?? [201, { ok: true, restaurant: PASTED }] });
  unknown.$('add-link').value = 'https://resy.com/cities/new-york-ny/venues/marrowbys';
  await unknown.$('add-go').onclick();
  for (const said of [unknown.$('toast').textContent, inSheet(unknown)]) assert.equal(said, "Marrowby's is on the list, switched off. If it announces when its new tables come out, open it and enter the time.");
  // The page's note is gone in six seconds. The sheet keeps the sentence until it is opened anew or something else is said there.
  unknown.$('add-close').onclick();
  await unknown.$('add-open').onclick();
  assert.equal(inSheet(unknown), null);
  // What went wrong while the sheet was closed is still there.
  unknown.$('add-link').value = LILIA;
  unknown.live.addFails = [409, { reason: 'listed', errors: ['That restaurant is already on the list.'] }];
  await unknown.$('add-go').onclick();
  unknown.$('add-close').onclick();
  await unknown.$('add-open').onclick();
  assert.equal(inSheet(unknown), 'That restaurant is already on the list.');
});

// Enter in the link field adds, and the page stops waiting after 150 s (the bot drops the lookup when the request closes).
test('Enter in the link field adds, and an add with no answer gives up after 150 s', async () => {
  let aborted = false;
  const page = await runPage(baseRules(), { addReply: (body, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })); });
  }) });
  page.$('add-link').value = LILIA;
  await page.$('add-link').onkeydown({ key: 'Enter', isComposing: true, preventDefault() {} }); // Enter that ends a composition
  assert.deepEqual(added(page), []);
  const run = page.$('add-link').onkeydown({ key: 'Enter', isComposing: false, preventDefault() {} });
  await settle();
  assert.deepEqual(added(page), [{ link: LILIA }]);
  const limit = page.timeouts.find(t => t.ms === 150_000 && !t.cleared);
  assert.ok(limit, 'the add has a time limit');
  limit.fn();
  await run;
  assert.equal(aborted, true);
  assert.equal(page.$('add-note').textContent, "The bot didn't answer in time. Try again in a minute.");
  assert.equal(page.$('add-go').disabled, false);
  assert.equal(page.$('add-link').value, LILIA);
});

test('a DoorDash page with several restaurants asks which one, and the answer is posted', async () => {
  const link = 'https://www.doordash.com/reservations/r/quillfishny';
  const answers = [
    [200, { choices: [{ storeId: HERON, name: 'The Glass Heron' }, { storeId: QUILLFISH, name: 'Quillfish NYC' }] }],
    [201, { ok: true, restaurant: fromCatalog(catalogEntry('lilia')) }],
  ];
  const page = await runPage(baseRules(), { addReply: () => answers.shift() });
  await settle();
  page.$('add-link').value = link;
  await page.$('add-go').onclick();
  assert.equal(page.$('add-choices').hidden, false);
  assert.equal(page.$('add-note').hidden, false);
  assert.equal(page.$('add-note').textContent, 'This DoorDash page shows more than one restaurant. Which one do you mean?');
  assert.deepEqual(page.$('add-choices').children.map(c => c.textContent), ['The Glass Heron', 'Quillfish NYC']);
  assert.equal(page.$('add-go').disabled, false);
  await page.$('add-choices').children[1].onclick();
  assert.deepEqual(added(page), [{ link }, { link, storeId: QUILLFISH }]);
  assert.equal(page.$('add-choices').hidden, true);
  assert.equal(page.$('add-link').value, '');
});

test("a refused add shows the server's words and keeps the link", async () => {
  const page = await runPage(baseRules(), { addReply: () => [409, { reason: 'listed', errors: ['That restaurant is already on the list.'], id: 'eightysix' }] });
  await settle();
  page.$('add-link').value = '   '; // an empty field sends nothing
  await page.$('add-go').onclick();
  assert.equal(page.$('add-note').textContent, "Paste the restaurant's link first.");
  assert.deepEqual(added(page), []);
  page.$('add-link').value = ' https://www.doordash.com/reservations/r/theeightysix';
  await page.$('add-go').onclick();
  assert.equal(page.$('add-note').textContent, 'That restaurant is already on the list.');
  assert.equal(page.$('add-note').hidden, false);
  assert.equal(page.$('add-link').value, ' https://www.doordash.com/reservations/r/theeightysix');
  assert.equal(page.$('add-go').disabled, false);
  assert.deepEqual(page.alerts, []);
  // A 403 means the page's token is from before the bot restarted: say so instead of the server's words.
  const stale = await runPage(baseRules(), { addReply: () => [403, { errors: ['Forbidden'] }] });
  await settle();
  stale.$('add-link').value = LILIA;
  await stale.$('add-go').onclick();
  assert.equal(stale.$('add-note').textContent, 'The bot restarted since this page was opened. Reload the page, then try again.');
  assert.deepEqual(stale.alerts, []);
});

test('a second tap while the lookup runs sends nothing', async () => {
  let release;
  const pending = new Promise(r => { release = r; });
  const page = await runPage(baseRules(), { addReply: async () => { await pending; return [201, { ok: true, restaurant: fromCatalog(catalogEntry('lilia')) }]; } });
  await settle();
  page.$('add-link').value = LILIA;
  const first = page.$('add-go').onclick();
  const second = page.$('add-go').onclick();
  assert.equal(page.$('add-go').disabled, true);
  assert.equal(page.$('add-note').textContent, 'Looking it up. This can take a minute or two.');
  await settle();
  assert.equal(added(page).length, 1);
  assert.equal(page.$('add-go').disabled, true);
  release();
  await Promise.all([first, second]);
  assert.equal(added(page).length, 1);
  assert.equal(page.$('add-go').disabled, false);
});

// While one restaurant is being added no other can be: every Add in the sheet waits, and the one that was pressed says so. The
// list's stayed awake before, and a tap on one did nothing.
const LINK = 'the link';
const addButtons = page => new Map([[LINK, page.$('add-go')], ...page.$('catalog').children.map(row => [byClass(row, 'cat-name').textContent, buttonsIn(row)[0]])]);
// What every Add shows: [the ones that wait, { the one that says something else: what it says }].
function addsShow(page) {
  const all = [...addButtons(page)];
  return [all.filter(([, b]) => b.disabled).length, Object.fromEntries(all.map(([k, b]) => [k, b.textContent]).filter(([k, text]) => text !== (k === LINK ? 'Add a restaurant' : 'Add')))];
}
// Opens the sheet of a page whose next add answers only when the test says so: answer([status, body]) or answer(an error).
async function sheetOf(o = {}) {
  const held = {};
  const page = await runPage(baseRules(), { addReply: (body, signal) => new Promise((resolve, reject) => {
    held.answer = async reply => { if (reply instanceof Error) reject(reply); else resolve(reply); await settle(); };
    signal.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')));
  }), ...o });
  await page.$('add-open').onclick();
  return { page, held, adds: () => addButtons(page).size };
}
const LISTED = [409, { reason: 'listed', errors: ['That restaurant is already on the list.'], id: 'eightysix' }];

test('while one restaurant is being added every Add waits, and the one that was pressed says so', async () => {
  assert.match(html, /<button id="add-go"[^>]*>Add a restaurant<\/button>/);
  const starts = [
    [LINK, async page => { page.$('add-link').value = LILIA; page.$('add-go').onclick(); }],
    [LINK, async page => { page.$('add-link').value = LILIA; page.$('add-link').onkeydown({ key: 'Enter', isComposing: false, preventDefault() {} }); }],
    ['Lilia', async page => { addButtons(page).get('Lilia').onclick(); }],
  ];
  for (const [pressed, start] of starts) {
    const { page, held, adds } = await sheetOf();
    await start(page);
    await settle();
    assert.deepEqual(addsShow(page), [adds(), { [pressed]: 'Adding…' }], pressed);
    if (pressed !== LINK) assert.equal(addButtons(page).get(pressed).attrs['aria-label'], 'Adding Lilia');
    assert.equal(addButtons(page).get('Carbone').attrs['aria-label'], 'Add Carbone');
    // No second add starts, whatever is pressed meanwhile.
    page.$('add-link').value = 'https://resy.com/cities/new-york-ny/venues/tatiana';
    for (const b of addButtons(page).values()) b.onclick();
    page.$('add-link').onkeydown({ key: 'Enter', isComposing: false, preventDefault() {} }); // not awaited: an add that did start would never answer
    await settle();
    assert.deepEqual(added(page), [{ link: LILIA }], pressed);
    await held.answer([201, { ok: true, restaurant: fromCatalog(catalogEntry('lilia')) }]);
    assert.deepEqual(addsShow(page), [0, {}], pressed);
    assert.equal(addButtons(page).has('Lilia'), false); // it is on the list now
  }
});

test('the Adds work again after an answer, an error and a wait that was given up', async () => {
  const ends = {
    'a choice of restaurants': held => held.answer([200, { choices: [{ storeId: HERON, name: 'The Glass Heron' }, { storeId: QUILLFISH, name: 'Quillfish NYC' }] }]),
    'a refusal': held => held.answer(LISTED),
    'no connection': held => held.answer(new TypeError('Failed to fetch')),
    'the time limit': async (held, page) => { page.timeouts.find(t => t.ms === 150_000 && !t.cleared).fn(); await settle(); },
  };
  for (const [what, end] of Object.entries(ends)) {
    const { page, held, adds } = await sheetOf();
    addButtons(page).get('Lilia').onclick();
    await settle();
    assert.deepEqual(addsShow(page), [adds(), { Lilia: 'Adding…' }], what);
    await end(held, page);
    assert.deepEqual(addsShow(page), [0, {}], what);
    assert.equal(addButtons(page).get('Lilia').attrs['aria-label'], 'Add Lilia', what);
    addButtons(page).get('Carbone').onclick(); // and the next add goes out
    await settle();
    assert.equal(added(page).length, 2, what);
  }
});

// A browser takes the focus from a button that is disabled and gives it to the page. Whoever pressed Add with the keyboard
// is back on it when the add fails, and stays where they went meanwhile.
test('an Add pressed with the keyboard has the focus again after an error', async () => {
  for (const pressed of [LINK, 'Lilia']) {
    for (const went of [false, true]) {
      const { page, held } = await sheetOf();
      page.doc.body = {};
      page.$('add-link').value = LILIA;
      const button = addButtons(page).get(pressed);
      button.focus();
      button.onclick();
      page.doc.activeElement = went ? page.$('add-close') : page.doc.body; // as the browser does once the button waits
      await settle();
      await held.answer(LISTED);
      assert.equal(page.doc.activeElement, went ? page.$('add-close') : button, `${pressed}, went on: ${went}`);
      if (!went) assert.equal(button.focusedWith?.preventScroll, true); // the reason stays in view, above a long list
    }
  }
});

test("a choice of a DoorDash page goes on with the link's add, whose button says so", async () => {
  const { page, held, adds } = await sheetOf();
  page.$('add-link').value = 'https://www.doordash.com/reservations/r/quillfishny';
  page.$('add-go').onclick();
  await settle();
  await held.answer([200, { choices: [{ storeId: HERON, name: 'The Glass Heron' }, { storeId: QUILLFISH, name: 'Quillfish NYC' }] }]);
  page.$('add-choices').children[1].onclick();
  await settle();
  assert.deepEqual(addsShow(page), [adds(), { [LINK]: 'Adding…' }]);
  await held.answer(LISTED);
  assert.deepEqual(addsShow(page), [0, {}]);
});

test('a sheet closed and opened again during an add still waits for it', async () => {
  const { page, held, adds } = await sheetOf();
  addButtons(page).get('Lilia').onclick();
  await settle();
  const before = addButtons(page).get('Lilia');
  page.$('add-close').onclick();
  await page.$('add-open').onclick();
  assert.notEqual(addButtons(page).get('Lilia'), before); // the list is read and drawn again
  assert.deepEqual(addsShow(page), [adds(), { Lilia: 'Adding…' }]);
  await held.answer(LISTED);
  assert.deepEqual(addsShow(page), [0, {}]);
});

test("a restaurant behind Resy's robot check says so in its settings", async () => {
  const behind = await runPage({ ...baseRules(), restaurants: [{ ...structuredClone(PRESETS.carbone), robotCheck: true }] });
  await settle();
  assert.equal(behind.$('s-robot').hidden, false);
  assert.match(html, /<p id="s-robot"[^>]*>Resy asks for a robot check before booking at this restaurant\. The bot never solves it\. It sends you the link, and you finish the booking yourself\.<\/p>/);
  const plain = await runPage(baseRules());
  await settle();
  assert.equal(plain.$('s-robot').hidden, true);
});

// A click on a restaurant opens its panel (mode, test mode and its editors), and the header opens Settings (the same-table
// switch, the pauses and the time zone). Both are modal, like the add sheet, and every question is asked in the page's own
// dialog.
const panelHtml = html.slice(html.indexOf('<div id="panel"'), html.indexOf('<div id="settings"'));
const settingsHtml = html.slice(html.indexOf('<div id="settings"'), html.indexOf('<div id="dialog"'));
const sheetHtml = html.slice(html.indexOf('<div id="add-sheet"'), html.indexOf('<div id="panel"'));
const TODAY = Date.parse('2026-12-21T15:00:00Z'); // Monday the 21st, 10:00 in New York
const autoRule = (id, dateTo = '2027-01-31') => ({ id, type: 'auto', dateFrom: '2026-12-22', dateTo, timeFrom: null, timeTo: null, note: '', maxChargeUsd: null });
const nameButtons = page => [...rowsOf(page), ...chipsOf(page)].map(n => byClass(n, 'name'));
const openFor = async (page, name) => {
  const b = nameButtons(page).find(x => x.textContent === name);
  b.focus();
  b.onclick({ stopPropagation() {} });
  await settle();
};
const dialogText = page => (page.$('dialog').hidden ? null : page.$('dialog-text').textContent);
const answer = async (page, yes) => { page.$(yes ? 'dialog-yes' : 'dialog-no').onclick(); await settle(); };
// Runs a control's handler, then answers the question it asks (if it asks one); returns what was asked.
async function askedBy(page, run, yes) {
  const done = run();
  await settle();
  const asked = dialogText(page);
  if (asked !== null) await answer(page, yes);
  await done;
  return asked;
}
const pressed = page => ['m-links', 'm-hold', 'm-book'].filter(id => page.$(id).attrs['aria-pressed'] === 'true');
const rulesReads = page => page.calls.filter(c => c.method === 'GET' && c.url === '/api/rules').length;
const dayBoxes = page => walk(page.$('w-days')).filter(n => n.type === 'checkbox');
// A click that bubbles from its target up through the given ancestors, unless a handler stops it.
function tap(target, ...up) {
  const e = { target, stopped: false, stopPropagation() { e.stopped = true; } };
  const result = target.onclick?.(e);
  for (const n of up) {
    if (e.stopped) break;
    n.onclick?.(e);
  }
  return result;
}

test('every editor id survives', () => {
  // The restaurant tabs became the rows and chips of 02; a click on one opens that restaurant's panel.
  for (const id of ['rows', 'off-chips', 'panel', 'settings', 'dialog']) assert.match(html, new RegExp(`id="${id}"`), id);
  for (const id of ['wants', 'w-days', 'w-add', 'rules', 'r-add', 's-test', 's-party', 's-pref', 's-days', 's-name', 's-about', 's-platform',
    'w-fast', 'w-off', 'w-off-all', 'w-min', 'w-max', 'w-sfrom', 'w-sto', 'w-every', 's-save', 'b-reset', 's-robot', 's-remove', 'status', 'report']) {
    assert.match(panelHtml, new RegExp(`id="${id}"`), `${id} in the panel`);
  }
  for (const id of ['pauses', 'p-add', 'a-again']) assert.match(settingsHtml, new RegExp(`id="${id}"`), `${id} in Settings`);
  for (const id of ['add-link', 'add-go', 'add-note', 'add-choices']) assert.match(sheetHtml, new RegExp(`id="${id}"`), `${id} in the add sheet`);
  assert.doesNotMatch(html, /id="editors"/); // they are in the panel, in Settings and in the add sheet alone
  assert.match(html, /<header id="board-header"[\s\S]*<button id="settings-open"[^>]*>Settings<\/button>[\s\S]*<\/header>/);
});

test('a click on a row opens its panel, and a click on its switch only switches', async () => {
  const page = await runPage(listOf(EIGHTYSIX, PRESETS.carbone));
  const row = rowsOf(page)[1];
  tap(byClass(row, 'sub'), row); // anywhere on the row
  await settle();
  assert.equal(page.$('panel').hidden, false);
  assert.equal(page.$('panel-title').textContent, 'Carbone');
  assert.equal(page.$('s-name').value, 'Carbone');
  assert.ok(page.calls.some(c => c.url === '/api/report?restaurant=carbone'));
  page.$('panel-close').onclick();
  assert.equal(page.$('panel').hidden, true);
  const first = rowsOf(page)[0];
  await tap(byClass(first, 'sw'), first);
  assert.equal(page.$('panel').hidden, true);
  assert.equal(page.puts.length, 1);
});

test('remove asks first, and only for a restaurant that is off', async () => {
  const page = await runPage(listOf(EIGHTYSIX, { ...PRESETS.oresh, enabled: false }),
    { status: [st('eightysix'), st('oresh', { enabled: false, phase: 'disabled' })] });
  await openFor(page, 'The Eighty Six');
  assert.equal(page.$('s-remove').disabled, true);
  assert.equal(page.$('s-remove-note').textContent, 'Switch it off first.');
  assert.equal(page.$('s-remove-note').hidden, false);
  await page.$('s-remove').onclick();
  assert.equal(dialogText(page), null);
  page.$('panel-close').onclick();
  await openFor(page, "Or'esh");
  assert.equal(page.$('s-remove').disabled, false);
  assert.equal(page.$('s-remove-note').hidden, true);
  assert.equal(await askedBy(page, () => page.$('s-remove').onclick(), false),
    "Remove Or'esh from the list? Its wanted times and rules go with it, and so does any booking the bot has recorded. A reservation you have at the restaurant stays.");
  assert.deepEqual(page.deletes, []); // a no sends nothing
  const run = page.$('s-remove').onclick();
  await settle();
  assert.deepEqual(page.deletes, []); // nothing until the yes
  const reads = rulesReads(page);
  await answer(page, true);
  await run;
  assert.deepEqual(page.deletes, ['/api/restaurants/oresh']);
  assert.ok(rulesReads(page) > reads); // the rules are read again
  assert.equal(page.$('panel').hidden, true);
  assert.deepEqual(chipsOf(page), []);
  assert.equal(page.$('watch-count').textContent, 'Watching 1 of 1');
  assert.equal(page.$('toast').textContent, "Or'esh was removed from the list.");
  // Its booking kept the rules of the other DoorDash restaurants asking.
  const booked = { at: '2026-12-19T15:00:00Z', slot: { date: '2026-12-26', time: '19:00', partySize: 2 }, reservationId: null, via: 'confirm' };
  const pair = await runPage(listOf({ ...EIGHTYSIX, testMode: false, rules: [autoRule('a1')] }, { ...PRESETS.oresh, enabled: false }),
    { now: TODAY, status: [st('eightysix'), st('oresh', { enabled: false, phase: 'disabled', booked })] });
  await openFor(pair, "Or'esh");
  assert.match(await askedBy(pair, () => pair.$('s-remove').onclick(), false), /the bot has recorded\. The auto-book rules at The Eighty Six then book by themselves again\. A reservation/);
});

// A refusal carries errors, an unexpected failure only error; "undefined" never shows.
test("a refused removal shows the bot's words, an unexpected one its error, and otherwise a plain line", async () => {
  const cases = [
    [[500, { error: 'rules.json could not be written' }], 'rules.json could not be written'],
    [[409, { reason: 'on', errors: ["Switch Or'esh off before removing it."] }], "Switch Or'esh off before removing it."],
    [[409, { reason: 'pending', errors: ["Or'esh has a table waiting for your answer. Answer it first, then remove the restaurant."] }],
      "Or'esh has a table waiting for your answer. Answer it first, then remove the restaurant."],
    [[404, { reason: 'not_found', errors: ['That restaurant is not on the list.'] }], 'That restaurant is not on the list.'],
    [[502, {}], 'Could not remove it. Try again in a minute.'],
    ['no answer', 'Could not remove it. Try again in a minute.'],
  ];
  for (const [reply, words] of cases) {
    const page = await runPage(listOf(EIGHTYSIX, { ...PRESETS.oresh, enabled: false }));
    await openFor(page, "Or'esh");
    if (reply === 'no answer') page.live.deleteFails = true;
    else page.live.deleteReply = reply;
    await askedBy(page, () => page.$('s-remove').onclick(), true);
    assert.equal(page.$('s-remove-note').textContent, words, String(reply[0]));
    assert.equal(page.$('s-remove-note').hidden, false, String(reply[0]));
    assert.equal(page.$('panel').hidden, false, String(reply[0]));
    assert.equal(page.$('s-remove').disabled, false, String(reply[0])); // it can be tried again
    assert.doesNotMatch(`${page.$('s-remove-note').textContent} ${page.$('toast').textContent}`, /undefined/);
    assert.deepEqual(page.alerts, []);
  }
});

test('the mode control offers the three modes', async () => {
  const seg = /<div id="s-mode"[^>]*>([\s\S]*?)<\/div>/.exec(panelHtml)?.[1] ?? '';
  assert.deepEqual([...seg.matchAll(/<button[^>]*>([^<]+)<\/button>/g)].map(m => m[1]), ['Links only', 'Hold for my OK', 'Book under my rule']);
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  assert.deepEqual(pressed(page), ['m-hold']);
  assert.equal(await askedBy(page, () => page.$('m-links').onclick(), true), null); // one click, no question
  assert.equal(page.puts.length, 1);
  assert.equal(page.puts[0].body.restaurants[0].linkOnly, true);
  assert.deepEqual(pressed(page), ['m-links']);
  assert.equal(byClass(rowsOf(page)[0], 'sub').textContent, 'DoorDash · 2 people · links only');
  await page.$('m-hold').onclick();
  assert.equal(page.puts[1].body.restaurants[0].linkOnly, false);
  assert.deepEqual(pressed(page), ['m-hold']);
});

// Resy holds nothing (holdIsReal: false), so a table it offers is not secured until the booking goes through. Where the page
// says the bot holds the table, a Resy restaurant gets its own words.
test('on Resy nothing on the page says that the bot holds the table', async () => {
  const page = await runPage(listOf(EIGHTYSIX, PRESETS.carbone), { now: TODAY });
  await openFor(page, 'Carbone');
  assert.deepEqual(pressed(page), ['m-hold']);
  assert.equal(page.$('mode-line').textContent, "The bot finds a table and asks you before booking it. On Resy the table isn't secured until you say yes.");
  page.$('panel-close').onclick();
  await openFor(page, 'The Eighty Six');
  assert.deepEqual(pressed(page), ['m-hold']);
  assert.equal(page.$('mode-line').textContent, 'The bot holds a table it finds and asks you before booking it.');
  const frontOf = async status => {
    const [front] = ticketsOf(await runPage(listOf(EIGHTYSIX, PRESETS.carbone), { status }));
    return [byClass(front, 'stamp').textContent, byClass(front, 'ticket-line')?.textContent ?? null];
  };
  const resy = testMode => ({ ...holding('carbone', 'h5', '2099-01-01T12:00:00Z'), testMode });
  const TEST_LINE = 'Test mode is on, so the bot stops just before the final button.';
  assert.deepEqual(await frontOf([resy(false)]), ['Waiting for you', "This table isn't secured yet. The bot books it the moment you tap Book it for me."]);
  assert.deepEqual(await frontOf([resy(true)]), ['Waiting for you', TEST_LINE]);
  assert.deepEqual(await frontOf([held()]), ['Held for you', null]); // DoorDash keeps its words
  assert.deepEqual(await frontOf([{ ...held(), testMode: true }]), ['Held for you', TEST_LINE]);
  // The longest stamp there is: beside the time left, it needs the room between its letters in the two narrowest tickets.
  const waiting = await runPage(listOf(EIGHTYSIX, PRESETS.carbone), { status: [resy(false), { ...held(), awaiting: { ...held().awaiting, deadline: '2099-01-02T12:00:00Z' } }] });
  assert.deepEqual(ticketsOf(waiting).map(t => byClass(t, 'stamp').className), ['stamp hot blink long', 'stamp hot blink']);
  assert.match(html, /\n\.ticket:is\(\.pos-2, \.pos-3\) \.ticket-top:has\(\.stamp\.long\) \{ letter-spacing: 0; \}/);
  // Its row and its panel, while the table waits for an answer and before, while the bot opens the booking window.
  const hold = { id: 'h5', slot: { date: '2026-12-26', time: '19:30', partySize: 2 }, expiresAt: '2026-12-21T15:05:00Z' };
  const wordsOf = async (id, more) => {
    const status = [st(id, { phase: 'holding', ...more })];
    const p = await runPage(listOf(EIGHTYSIX, PRESETS.carbone), { now: TODAY, status });
    const row = rowsOf(p).find(r => byClass(r, 'name').textContent === NAMES[id]);
    await openFor(p, NAMES[id]);
    return [byClass(row, 'tag').textContent, allByClass(p.$('status'), 'pill')[0].textContent, textOf(p.$('status')).match(/([A-Z][a-z]+ [a-z]+): Sat 12\/26 7:30 PM/)?.[1] ?? null];
  };
  const waits = { awaiting: { holdId: 'h5', slot: hold.slot, deadline: '2026-12-21T15:04:40Z', choices: ['confirm', 'cancel'] }, hold };
  assert.deepEqual(await wordsOf('carbone', waits), ['Waiting 4:40', 'Waiting', 'Booking window']);
  assert.deepEqual(await wordsOf('carbone', {}), ['Working on it', 'Working on it', null]);
  assert.deepEqual(await wordsOf('eightysix', waits), ['Held 4:40', 'Holding a table', 'Held table']);
  assert.deepEqual(await wordsOf('eightysix', {}), ['Holding a table', 'Holding a table', null]);
});

test("the chat's Status has the word of the list for a Resy table and for a booking the bot is not sure of", async () => {
  const slot = { date: '2026-12-26', time: '19:30', partySize: 2 };
  const states = [
    ['Working on it', { phase: 'holding' }],
    ['Waiting', { phase: 'holding', awaiting: { holdId: 'h5', slot, deadline: '2026-12-21T15:04:40Z', choices: ['confirm', 'cancel'] } }],
    ['Check booking', { phase: 'booked', booked: { at: '2026-12-20T15:00:00Z', slot, reservationId: null, via: 'auto', uncertain: true } }],
    ['Booked', { phase: 'booked', booked: { at: '2026-12-20T15:00:00Z', slot, reservationId: null, via: 'auto' } }],
  ];
  for (const [word, more] of states) {
    const status = st('carbone', more);
    const page = await runPage(listOf(PRESETS.carbone), { now: TODAY, status: [status] });
    assert.equal(byClass(rowsOf(page)[0], 'tag').children[0].textContent, word);
    assert.ok(statusText(status).split('\n').includes(`Status: ${word}`), word);
  }
});

test('a booking known only by its day shows the day on its ticket and in the panel', async () => {
  const slot = { date: '2026-12-26', time: null, partySize: null };
  const page = await runPage(listOf(PRESETS.carbone), { now: TODAY,
    status: [st('carbone', { phase: 'booked', booked: { at: '2026-12-20T15:00:00Z', slot, reservationId: null, via: 'manual' } })] });
  const [ticket] = ticketsOf(page);
  assert.equal(byClass(ticket, 'stamp').textContent, 'Booked');
  assert.match(textOf(ticket), /Sat, Dec 26/);
  await openFor(page, 'Carbone');
  const box = textOf(page.$('status'));
  assert.match(box, /Booked: Sat 12\/26(?! )/);
  assert.doesNotMatch(textOf(ticket) + box, /null/);
});

// The bot pressed the final button and could not read the result. Only the front ticket has the line that says so.
test('a booking the bot is not sure of is never called booked: its ticket, in front or behind, its row and its panel say to check it', async () => {
  const slot = { date: '2026-12-26', time: '19:00', partySize: 2 };
  const booking = (uncertain, more) => st('carbone', { phase: 'booked', booked: { at: '2026-12-20T15:00:00Z', slot, reservationId: null, via: 'approve', uncertain, ...more } });
  const stamps = page => ticketsOf(page).map(t => byClass(t, 'stamp').textContent);
  const page = await runPage(listOf(EIGHTYSIX, PRESETS.carbone), { now: TODAY, status: [held(), booking(true)] });
  assert.deepEqual(stamps(page), ['Held for you', 'Check booking']);
  const tag = () => byClass(rowsOf(page)[1], 'tag').textContent;
  assert.equal(tag(), 'Check booking');
  await openFor(page, 'Carbone');
  const status = () => [allByClass(page.$('status'), 'pill')[0].textContent, textOf(page.$('status')).match(/([\w ]+): Sat 12\/26 7:00 PM/)?.[1]];
  assert.deepEqual(status(), ['Check booking', 'Check booking']);
  page.$('panel-close').onclick();
  // Behind the front one it shows nothing else of the booking, so it is drawn again when only that changes.
  page.live.status = [held(), booking(undefined)];
  await page.every(5000);
  assert.deepEqual([stamps(page), tag()], [['Held for you', 'Booked'], 'Booked']);
  await openFor(page, 'Carbone');
  assert.deepEqual(status(), ['Booked', 'Booked']);
  // A restaurant that has just started again, before its first check, has the booking all the same, and so has one switched off.
  page.live.status = [held(), { ...booking(true), phase: 'starting' }];
  await page.every(5000);
  assert.deepEqual([tag(), status()], ['Check booking', ['Starting', 'Check booking']]);
  page.live.status = [held(), { ...booking(true), phase: 'disabled', enabled: false }];
  await page.every(5000);
  assert.deepEqual(status(), ['Off', 'Check booking']);
});

// A click that makes the bot book for real asks first, and leaving Book under my rule deletes its auto rules only after a
// yes. A no writes nothing and leaves the control as it was.
test('leaving Book under my rule deletes its active auto rules only after a yes', async () => {
  const exclude = { id: 'x1', type: 'exclude', dateFrom: '2026-12-24', dateTo: '2026-12-24', timeFrom: null, timeTo: null, note: '' };
  const page = await runPage(listOf({ ...PRESETS.carbone, rules: [autoRule('a1'), autoRule('a0', '2026-12-01'), exclude] }), { now: TODAY });
  await openFor(page, 'Carbone');
  assert.deepEqual(pressed(page), ['m-book']);
  assert.equal(await askedBy(page, () => page.$('m-hold').onclick(), false), 'This deletes the 1 auto-book rule of Carbone. Delete it?');
  assert.deepEqual(page.tries, []);
  assert.deepEqual(pressed(page), ['m-book']);
  await askedBy(page, () => page.$('m-hold').onclick(), true);
  assert.equal(page.puts.length, 1);
  assert.deepEqual(page.puts[0].body.restaurants[0].rules.map(r => r.id), ['a0', 'x1']); // past auto rules and excludes stay
  assert.deepEqual(pressed(page), ['m-hold']);
});

test('Book under my rule with test mode off asks first, in the words of modeChange', async () => {
  const two = { ...structuredClone(PRESETS.oresh), linkOnly: true, rules: [autoRule('a1'), autoRule('a2')] };
  const page = await runPage(listOf({ ...PRESETS.carbone, linkOnly: true, rules: [autoRule('a1')] }, two), { now: TODAY });
  await openFor(page, 'Carbone');
  assert.deepEqual(pressed(page), ['m-links']);
  assert.equal(await askedBy(page, () => page.$('m-book').onclick(), false),
    'With test mode off, the bot books and pays without asking when a table at Carbone matches your auto-book rule. Switch to Book under my rule?');
  assert.deepEqual(page.tries, []);
  assert.deepEqual(pressed(page), ['m-links']);
  await askedBy(page, () => page.$('m-book').onclick(), true);
  assert.equal(page.puts.length, 1);
  assert.equal(page.puts[0].body.restaurants[0].linkOnly, false);
  assert.deepEqual(pressed(page), ['m-book']);
  page.$('panel-close').onclick();
  await openFor(page, "Or'esh");
  assert.equal(await askedBy(page, () => page.$('m-book').onclick(), false),
    "With test mode off, the bot books and pays without asking when a table at Or'esh matches any of your 2 auto-book rules. Switch to Book under my rule?");
  assert.equal(page.puts.length, 1);
  // With test mode on, nothing can be booked for real, so the switch is one click.
  const testing = await runPage(listOf({ ...EIGHTYSIX, linkOnly: true, rules: [autoRule('a1')] }), { now: TODAY });
  await openFor(testing, 'The Eighty Six');
  assert.equal(await askedBy(testing, () => testing.$('m-book').onclick(), true), null);
  assert.equal(testing.puts[0].body.restaurants[0].linkOnly, false);
});

test('Book under my rule without a rule opens the rule form, and saving the rule switches the mode after a yes', async () => {
  const page = await runPage(listOf({ ...PRESETS.carbone, linkOnly: true }), { now: TODAY });
  await openFor(page, 'Carbone');
  await page.$('m-book').onclick();
  assert.equal(dialogText(page), null);
  assert.deepEqual(page.tries, []); // the mode changes once a rule is saved
  assert.deepEqual(pressed(page), ['m-links']);
  assert.equal(page.$('r-type').value, 'auto');
  assert.equal(page.$('r-hint').hidden, false);
  assert.equal(page.doc.activeElement, page.$('r-from'));
  page.$('r-from').value = '2026-12-24';
  page.$('r-to').value = '2026-12-26';
  assert.equal(await askedBy(page, () => page.$('r-add').onclick(), false), FOR_REAL);
  assert.deepEqual(page.tries, []);
  assert.equal(await askedBy(page, () => page.$('r-add').onclick(), true), FOR_REAL);
  assert.equal(page.puts.length, 1);
  const saved = page.puts[0].body.restaurants[0];
  assert.equal(saved.linkOnly, false);
  assert.deepEqual(saved.rules.map(r => [r.type, r.dateFrom, r.dateTo, r.maxChargeUsd]), [['auto', '2026-12-24', '2026-12-26', null]]);
  assert.deepEqual(pressed(page), ['m-book']);
  assert.equal(page.$('r-hint').hidden, true);
});

test('an auto-book rule added in Hold for my OK asks first when test mode is off, and only once', async () => {
  const page = await runPage(listOf(PRESETS.carbone), { now: TODAY });
  await openFor(page, 'Carbone');
  assert.deepEqual(pressed(page), ['m-hold']);
  page.$('r-type').value = 'auto';
  page.$('r-from').value = '2026-12-24';
  page.$('r-cap').value = '50';
  assert.equal(await askedBy(page, () => page.$('r-add').onclick(), false),
    'With test mode off, the bot books and pays without asking when a table at Carbone matches your auto-book rule. Switch to Book under my rule?');
  assert.deepEqual(page.tries, []);
  await askedBy(page, () => page.$('r-add').onclick(), true);
  assert.equal(page.puts.length, 1);
  assert.deepEqual(page.puts[0].body.restaurants[0].rules.map(r => [r.dateFrom, r.dateTo, r.maxChargeUsd]), [['2026-12-24', '2026-12-24', 50]]);
  assert.deepEqual(pressed(page), ['m-book']);
  // Where the bot books by itself already, the rule asks its own question instead.
  page.$('r-type').value = 'auto';
  page.$('r-from').value = '2026-12-28';
  page.$('r-to').value = '2026-12-30';
  const own = 'Once this rule is added, the bot books and pays for tables at Carbone from Mon, Dec 28 to Wed, Dec 30 without asking. Add it?';
  assert.equal(await askedBy(page, () => page.$('r-add').onclick(), false), own);
  assert.equal(page.puts.length, 1);
  assert.equal(await askedBy(page, () => page.$('r-add').onclick(), true), own);
  assert.deepEqual([page.puts.length, page.$('toast').textContent],
    [2, 'The rule is saved. The bot books and pays for tables at Carbone from Mon, Dec 28 to Wed, Dec 30 without asking.']);
  // An exclude rule asks nothing.
  page.$('r-type').value = 'exclude';
  page.$('r-from').value = '2027-01-02';
  assert.equal(await askedBy(page, () => page.$('r-add').onclick(), true), null);
  assert.deepEqual([page.puts.length, page.$('toast').textContent], [3, 'The rule is saved. The bot leaves out tables at Carbone on Sat, Jan 2.']);
});

// It asked "the bot books and pays without asking" also where the bot then booked nothing: on links only, and in test mode.
const addRule = (page, from, to = '') => {
  page.$('r-type').value = 'auto';
  page.$('r-from').value = from;
  page.$('r-to').value = to;
  return askedBy(page, () => page.$('r-add').onclick(), false);
};
const FOR_REAL = 'With test mode off, the bot books and pays without asking when a table at Carbone matches your auto-book rule. Switch to Book under my rule?';
const NO_TEST = name => `With test mode off, the bot presses the final reservation button for real. Turn it off for ${name}?`;
const NO_TEST_BOOKS = name => `With test mode off, the bot books and pays without asking when a table at ${name} matches your auto-book rule. Turn test mode off?`;
const switchTestOff = page => { page.$('s-test').checked = false; return page.$('s-test').onchange(); };
test('on links only an auto-book rule is saved without a question, and the question comes when the restaurant is switched to booking', async () => {
  const page = await runPage(listOf({ ...PRESETS.carbone, linkOnly: true }), { now: TODAY });
  await openFor(page, 'Carbone');
  assert.equal(await addRule(page, '2026-12-24'), null);
  assert.equal(page.$('toast').textContent, 'The rule is saved. It starts to work when you switch Carbone to Book under my rule.');
  assert.deepEqual(page.puts.map(p => [p.body.restaurants[0].linkOnly, p.body.restaurants[0].rules.length]), [[true, 1]]);
  assert.deepEqual(pressed(page), ['m-links']);
  assert.equal(await askedBy(page, () => page.$('m-book').onclick(), false), FOR_REAL);
  assert.deepEqual([page.puts.length, pressed(page)], [1, ['m-links']]);
  assert.equal(await askedBy(page, () => page.$('m-book').onclick(), true), FOR_REAL);
  assert.deepEqual([page.puts.length, pressed(page)], [2, ['m-book']]);
});

test('in test mode an auto-book rule is saved without a question, and the question comes when test mode is switched off', async () => {
  // From Hold for my OK, and from Links only by way of Book under my rule, which opens the rule form and switches with the rule.
  for (const linkOnly of [false, true]) {
    const page = await runPage(listOf({ ...EIGHTYSIX, linkOnly }), { now: TODAY });
    await openFor(page, 'The Eighty Six');
    if (linkOnly) await page.$('m-book').onclick();
    assert.equal(await addRule(page, '2026-12-24', '2026-12-26'), null);
    assert.equal(page.$('toast').textContent, 'The rule is saved. Test mode is on, so the bot stops just before the final button.');
    assert.deepEqual([page.puts.length, pressed(page)], [1, ['m-book']]);
    assert.equal(await askedBy(page, () => switchTestOff(page), false), NO_TEST_BOOKS('The Eighty Six'));
    assert.deepEqual([page.puts.length, page.$('s-test').checked], [1, true]);
    assert.equal(await askedBy(page, () => switchTestOff(page), true), NO_TEST_BOOKS('The Eighty Six'));
    assert.equal(page.puts[1].body.restaurants[0].testMode, false);
  }
});

test('a restaurant on links only and in test mode, as a new one is, books for real only after a yes, whichever ends first', async () => {
  const fresh = { ...PRESETS.carbone, linkOnly: true, testMode: true };
  const ways = [
    ['the mode first', [[page => page.$('m-book').onclick(), null], [switchTestOff, NO_TEST_BOOKS('Carbone')]]],
    ['test mode first', [[switchTestOff, NO_TEST('Carbone')], [page => page.$('m-book').onclick(), FOR_REAL]]],
  ];
  for (const [what, steps] of ways) {
    const page = await runPage(listOf(fresh), { now: TODAY });
    await openFor(page, 'Carbone');
    assert.equal(await addRule(page, '2026-12-24'), null, what);
    assert.equal(page.$('toast').textContent, 'The rule is saved. It starts to work when you switch Carbone to Book under my rule.', what);
    const asked = [];
    for (const [step] of steps) asked.push(await askedBy(page, () => step(page), true));
    assert.deepEqual(asked, steps.map(([, question]) => question), what);
    const x = page.puts.at(-1).body.restaurants[0];
    assert.deepEqual([x.linkOnly, x.testMode, x.rules.length], [false, false, 1], what);
  }
});

// Where no question comes in between, the second click of a double click added the rule again.
test('a double click on Add saves the rule once, and a rule that is there already is not added again', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  page.doc.body = {};
  page.$('r-type').value = 'auto';
  page.$('r-from').value = '2026-12-24';
  const add = page.$('r-add');
  // The second click comes while the save is under way: Add waits for it, and keeps the focus.
  const answer = later();
  page.live.putWaits = answer.wait;
  add.focus();
  const first = add.onclick();
  page.doc.activeElement = page.doc.body; // as the browser does once the button waits
  await settle();
  assert.deepEqual([add.disabled, page.tries.length], [true, 1]);
  await add.onclick();
  await answer.go();
  await first;
  assert.deepEqual([add.disabled, page.tries.length, page.doc.activeElement === add], [false, 1, true]);
  const SAVED = 'The rule is saved. Test mode is on, so the bot stops just before the final button.';
  assert.equal(page.$('toast').textContent, SAVED);
  // It comes once the save is over, and the form has started over: a browser counts the clicks.
  await add.onclick({ detail: 2 });
  assert.deepEqual([page.tries.length, page.$('toast').textContent], [1, SAVED]);
  // The same rule once more, and then another one, also after a save that failed.
  const type = from => { page.$('r-type').value = 'auto'; page.$('r-from').value = from; };
  type('2026-12-24');
  await add.onclick({ detail: 1 });
  assert.deepEqual([add.disabled, page.tries.length, page.$('rules').children.length], [false, 1, 1]);
  assert.equal(page.$('toast').textContent, "This restaurant already has that rule, so it wasn't added again. Test mode is on, so the bot stops just before the final button.");
  assert.equal(page.$('r-from').value, '2026-12-24'); // it stays to be changed
  page.$('r-from').value = '2026-12-25';
  page.live.putReply = () => [500, { error: 'Could not write rules.json' }];
  await add.onclick();
  assert.deepEqual([add.disabled, page.alerts.length, page.puts.length], [false, 1, 1]);
  page.live.putReply = null;
  await add.onclick();
  assert.deepEqual([page.puts.length, page.$('rules').children.length], [2, 2]);
});

// Were it to start on Auto-book, a person who wants to leave days out and misses that field would have the bot book on them. On
// Exclude, the second of two Auto-book rules would leave its day out instead. So it starts on neither.
const RULE_FIELDS = ['r-from', 'r-to', 'r-tfrom', 'r-tto', 'r-cap', 'r-note'];
const ruleForm = page => [page.$('r-type').value, page.$('r-cap').hidden ? 'no cap' : 'a cap', RULE_FIELDS.map(id => page.$(id).value).join('')];
const chooseType = (page, type) => { page.$('r-type').value = type; page.$('r-type').onchange(); };
const missing = page => [page.$('r-missing').hidden ? null : page.$('r-missing').textContent, [...page.els].find(([, e]) => e === page.doc.activeElement)?.[0]];
test('the rule form starts without a type, and goes back to that once a rule is added', async () => {
  assert.match(panelHtml, /<select id="r-type"[^>]*><option value="">Choose…<\/option><option value="auto">Auto-book<\/option><option value="exclude">Exclude<\/option><\/select>/);
  assert.match(panelHtml, /<p id="r-missing" class="note" role="alert" hidden><\/p>/);
  assert.match(panelHtml, /<input id="r-cap"[^>]* hidden>/);
  assert.match(panelHtml, /<span id="r-books" hidden> Auto-book /);
  const page = await runPage(listOf(EIGHTYSIX, PRESETS.carbone), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  const start = ['', 'no cap', ''];
  assert.deepEqual([ruleForm(page), page.$('r-books').hidden], [start, true]);
  // Whoever misses the first field is asked for it, and nothing that was typed is lost.
  page.$('r-from').value = '2026-12-28';
  page.$('r-to').value = '2027-03-31';
  page.$('r-add').focus();
  await page.$('r-add').onclick();
  assert.deepEqual([page.tries, page.alerts, missing(page), ruleForm(page)], [[], [], ['Choose Auto-book or Exclude first.', 'r-type'], ['', 'no cap', '2026-12-282027-03-31']]);
  chooseType(page, 'exclude');
  page.$('r-type').oninput(); // as a browser tells it with the change
  assert.equal(missing(page)[0], null);
  await page.$('r-add').onclick();
  assert.equal(page.$('toast').textContent, 'The rule is saved. The bot leaves out tables at The Eighty Six from Mon, Dec 28 to Wed, Mar 31.');
  assert.deepEqual(page.puts[0].body.restaurants[0].rules.map(r => [r.type, r.dateFrom, r.dateTo, 'maxChargeUsd' in r]), [['exclude', '2026-12-28', '2027-03-31', false]]);
  assert.deepEqual(ruleForm(page), start);
  // Chosen by hand, Auto-book shows its cap and what is said of it, for one rule.
  chooseType(page, 'auto');
  assert.deepEqual([ruleForm(page), page.$('r-books').hidden], [['auto', 'a cap', ''], false]);
  Object.assign(page.$('r-from'), { value: '2026-12-26' });
  Object.assign(page.$('r-tfrom'), { value: '19:00' });
  Object.assign(page.$('r-tto'), { value: '21:00' });
  Object.assign(page.$('r-cap'), { value: '20' });
  Object.assign(page.$('r-note'), { value: 'A note' });
  await page.$('r-add').onclick();
  assert.deepEqual(page.puts[1].body.restaurants[0].rules.map(r => [r.type, r.timeFrom, r.maxChargeUsd, r.note]), [['exclude', null, undefined, ''], ['auto', '19:00', 20, 'A note']]);
  assert.deepEqual([ruleForm(page), page.$('r-books').hidden], [start, true]);
  // With no day in it, there is no rule to add yet, nor with a field that a browser can make nothing of: half a time reads as no
  // time, which is the whole day, and half a cap as no cap.
  chooseType(page, 'auto');
  await page.$('r-add').onclick({ detail: 1 });
  assert.deepEqual(missing(page), ['Enter the first date, then press Add.', 'r-from']);
  page.$('r-from').value = '2026-12-30';
  page.$('r-from').oninput();
  assert.equal(missing(page)[0], null);
  for (const id of ['r-to', 'r-tfrom', 'r-tto', 'r-cap']) {
    page.$(id).validity = { badInput: true };
    await page.$('r-add').onclick({ detail: 1 });
    assert.deepEqual(missing(page), [id.startsWith('r-t') && id !== 'r-to' ? 'This time is missing a part, such as AM or PM. Finish it or clear it, then press Add.'
      : 'One field is only half filled in. Finish it or clear it, then press Add.', id]);
    page.$(id).validity = { badInput: false };
  }
  assert.deepEqual([page.tries.length, page.alerts], [2, []]);
  // What was typed for one restaurant is not there for the next, nor what was said of it.
  page.$('panel-close').onclick();
  await openFor(page, 'Carbone');
  assert.deepEqual([ruleForm(page), missing(page)[0]], [start, null]);
  // A cap that is not shown stops nothing.
  page.$('r-cap').validity = { badInput: true };
  chooseType(page, 'exclude');
  page.$('r-from').value = '2027-01-02';
  await page.$('r-add').onclick();
  assert.equal(page.puts.length, 3);
});

// Safari draws the time of day, or the day, into a field that is empty, so it reads as one that is set.
test('an empty field for a time or a day is marked as blank, so that Safari can say so there', async () => {
  const fields = [...html.matchAll(/<input id="([^"]+)" type="(?:time|date|datetime-local)"/g)].map(m => m[1]);
  assert.equal(fields.length, html.match(/<input [^>]*type="(?:time|date|datetime-local)"/g).length);
  assert.match(html, /@supports \(font: -apple-system-body\) \{[^@]*input\.blank:not\(:focus\)::-webkit-datetime-edit \{ opacity: 0; \}/);
  const page = await runPage(listOf(EIGHTYSIX, PASTED), { now: TODAY });
  const blank = () => fields.filter(id => page.$(id).classList.contains('blank'));
  await openFor(page, 'The Eighty Six');
  const start = ['n-time', 'w-tfrom', 'w-tto', 'r-from', 'r-to', 'r-tfrom', 'r-tto', 'p-from', 'p-to'];
  assert.deepEqual(blank(), start);
  const but = (...ids) => start.filter(id => !ids.includes(id));
  page.typed('w-tfrom', '18:00');
  page.typed('w-tto', '21:00');
  assert.deepEqual(blank(), but('w-tfrom', 'w-tto'));
  dayBoxes(page)[4].checked = true;
  await page.$('w-add').onclick();
  assert.deepEqual(blank(), start); // the form has started over
  // What stands in a field that is left half filled in stays to be seen.
  page.$('r-tfrom').validity = { badInput: true };
  page.left('r-tfrom');
  assert.deepEqual(blank(), but('r-tfrom'));
  page.$('r-tfrom').validity = { badInput: false };
  page.typed('r-from', '2026-12-28');
  assert.deepEqual(blank(), but('r-from'));
  page.$('panel-close').onclick();
  await answer(page, false);
  await openFor(page, "Marrowby's");
  assert.deepEqual(blank(), start);
  page.typed('n-time', '10:00');
  page.typed('n-days', '30');
  await page.$('n-save').onclick();
  assert.deepEqual(blank(), but('n-time'));
});

// Half a time reads as no time, and no time is the whole day: a person who typed 6:00 and no PM was sent tables from noon on.
const wantsAsk = page => (page.$('w-missing').hidden ? null : page.$('w-missing').textContent);
test('wanted days and times that are not complete are asked for beside the form, and none of it is saved', async () => {
  assert.match(panelHtml, /<p id="w-missing" class="note" role="alert" hidden><\/p>/);
  const page = await runPage(listOf(EIGHTYSIX, PRESETS.carbone), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  const [from, to] = ['w-tfrom', 'w-tto'].map(page.$);
  const friday = dayBoxes(page)[4];
  const asks = async (text, field) => {
    await page.$('w-add').onclick();
    assert.deepEqual([wantsAsk(page), page.doc.activeElement === field, page.tries, page.alerts], [text, true, [], []]);
  };
  from.value = '18:00';
  await asks('Pick at least one day, then press Add.', dayBoxes(page)[0]);
  friday.checked = true;
  page.$('w-days').onchange(); // as a browser tells it of a box in there
  assert.equal(wantsAsk(page), null);
  await asks('Fill in both times, or leave both empty for the whole day.', to);
  Object.assign(from, { value: '' });
  Object.assign(to, { value: '21:00' });
  await asks('Fill in both times, or leave both empty for the whole day.', from);
  to.value = '';
  for (const field of [from, to]) {
    field.validity = { badInput: true };
    await asks('This time is missing a part, such as AM or PM. Finish it or clear it, then press Add.', field);
    field.validity = { badInput: false };
    field.oninput();
    assert.equal(wantsAsk(page), null);
  }
  Object.assign(from, { value: '21:00' });
  Object.assign(to, { value: '18:00' });
  await asks('The second time is earlier than the first. Change one of them, then press Add.', to);
  from.value = '18:00';
  to.value = '18:00'; // one time alone is fine: a table at the start and at the end counts
  await page.$('w-add').onclick();
  assert.deepEqual(page.puts.map(p => p.body.restaurants[0].wants.at(-1)), [{ days: ['fri'], timeFrom: '18:00', timeTo: '18:00' }]);
  // Then the form starts over, as the rule form does: the days of one line would otherwise go into the next one too. The second click
  // of a double click comes to that empty form.
  await page.$('w-add').onclick({ detail: 2 });
  const shows = () => [dayBoxes(page).some(c => c.checked), from.value, to.value, wantsAsk(page)];
  assert.deepEqual(shows(), [false, '', '', null]);
  // What was typed for one restaurant is not there for the next, nor what was said of it.
  dayBoxes(page)[0].checked = true;
  from.value = '19:00';
  await page.$('w-add').onclick();
  page.$('panel-close').onclick();
  await openFor(page, 'Carbone');
  assert.deepEqual(shows(), [false, '', '', null]);
});

// Whoever does not know that every table counts at first wonders at the many links. So the row says it, and leads to where it is changed.
test("a row says for which days and times the restaurant is wanted, and a click on that opens the panel right there", async () => {
  const page = await runPage(listOf({ ...EIGHTYSIX, wants: [] }, PRESETS.carbone), { now: TODAY });
  const wanted = i => byClass(rowsOf(page)[i], 'wants');
  assert.deepEqual([wanted(0).tag, wanted(0).textContent, wanted(0).attrs['aria-label']],
    ['button', 'Any day, any time', 'Any day, any time. Choose the days and times you want at The Eighty Six']);
  // How many people come stands right above, and starts where the panel's head ends.
  page.live.layout = e => (e === page.$('party-box') ? [0, 480, 590, 200] : e === page.$('panel-head') ? [0, 0, 640, 110] : [0, 0, 0, 0]);
  let row = 0;
  rowsOf(page)[0].onclick = () => { row += 1; };
  wanted(0).onclick({ stopPropagation() { row -= 1; } });
  assert.deepEqual([row, page.$('panel').hidden, page.$('panel-title').textContent, page.$('panel-card').scrollTop], [-1, false, 'The Eighty Six', 370]);
  assert.deepEqual([page.doc.activeElement === dayBoxes(page)[0], page.doc.activeElement.focusedWith?.preventScroll], [true, true]);
  assert.equal(page.$('wants').textContent, 'Any day, any time');
  // The row follows what is chosen there.
  dayBoxes(page)[4].checked = true;
  dayBoxes(page)[5].checked = true;
  page.$('w-tfrom').value = '18:00';
  page.$('w-tto').value = '21:00';
  await page.$('w-add').onclick();
  assert.equal(wanted(0).textContent, 'Fri and Sat, 6:00–9:00 PM');
  // Where two wishes do not fit on a line, it breaks between them and not in the middle of a time.
  dayBoxes(page)[6].checked = true;
  await page.$('w-add').onclick();
  assert.deepEqual([wanted(0).textContent, allByClass(wanted(0), 'wish').map(w => w.textContent)],
    ['Fri and Sat, 6:00–9:00 PM · Sun, any time', ['Fri and Sat, 6:00–9:00 PM ·', 'Sun, any time']]);
});

// Opened in its middle, a panel showed neither whose it is nor how to close it.
test('the head of a panel stays in view with its name and Close, and what scrolls under it fades out', async () => {
  assert.match(html, /\.side-card \.sheet-head \{[^}]*position: sticky; top: 0;/);
  assert.match(html, /\.side-card \{[^}]*scroll-padding-top: \d+px/); // what gets the focus or is scrolled to does not stop under it
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
  const fades = id => page.$(`${id}-head`).classList.contains('over');
  page.live.layout = e => (e === page.$('party-box') ? [0, 480, 590, 200] : [0, 0, 0, 0]);
  byClass(rowsOf(page)[0], 'wants').onclick({ stopPropagation() {} });
  assert.equal(fades('panel'), true);
  page.$('panel-close').onclick();
  // A browser keeps the scroll position of a window that is hidden. The next one begins at its top.
  await openFor(page, 'The Eighty Six');
  assert.deepEqual([page.$('panel-card').scrollTop, fades('panel')], [0, false]);
  page.$('panel-card').scrollTop = 40;
  page.$('panel-card').onscroll();
  assert.equal(fades('panel'), true);
  page.$('panel-close').onclick();
  page.$('settings-card').scrollTop = 40;
  page.$('settings-open').onclick();
  assert.deepEqual([page.$('settings-card').scrollTop, fades('settings')], [0, false]);
  page.$('settings-card').scrollTop = 40;
  page.$('settings-card').onscroll();
  assert.equal(fades('settings'), true);
});

test('a save of wanted times that failed keeps what was picked', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY, putStatus: 500 });
  await openFor(page, 'The Eighty Six');
  dayBoxes(page)[4].checked = true;
  page.$('w-tfrom').value = '18:00';
  page.$('w-tto').value = '21:00';
  await page.$('w-add').onclick();
  assert.deepEqual([dayBoxes(page)[4].checked, page.$('w-tfrom').value, page.$('w-tto').value], [true, '18:00', '21:00']);
});

test('the rule form asks for dates and times in their order, and for both times', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  chooseType(page, 'exclude');
  const asks = async (fields, text, id) => {
    for (const [x, value] of Object.entries(fields)) page.$(x).value = value;
    await page.$('r-add').onclick();
    assert.deepEqual([missing(page), page.tries, page.alerts], [[text, id], [], []]);
  };
  await asks({ 'r-from': '2027-01-09', 'r-to': '2027-01-02' }, 'The last date is before the first. Change one of them, then press Add.', 'r-to');
  await asks({ 'r-to': '', 'r-tfrom': '18:00' }, 'Fill in both times, or leave both empty for the whole day.', 'r-tto');
  await asks({ 'r-tto': '17:00' }, 'The second time is earlier than the first. Change one of them, then press Add.', 'r-tto');
  page.$('r-tto').value = '21:00';
  await page.$('r-add').onclick();
  assert.deepEqual(page.puts[0].body.restaurants[0].rules.map(r => [r.dateFrom, r.dateTo, r.timeFrom, r.timeTo]), [['2027-01-09', '2027-01-09', '18:00', '21:00']]);
});

test('what is typed in the rule form stays when the panel is filled again, a type chosen by hand included', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  chooseType(page, 'auto');
  page.$('r-from').value = '2026-12-26';
  page.$('r-cap').value = '20';
  const typed = ['auto', 'a cap', '2026-12-2620'];
  page.live.mutate = r => { r.restaurants[0].daysAhead = 9; r.restaurants[0].rules = [autoRule('a9')]; }; // in another tab
  await page.$('pause-inf').onclick();
  assert.equal(page.$('toast').textContent, CHANGED('The Eighty Six'));
  assert.deepEqual(ruleForm(page), typed);
  await page.$('m-links').onclick(); // and at a change of this page
  await page.$('s-save').onclick();
  await page.every(60_000);
  assert.deepEqual([page.puts.length, ruleForm(page)], [2, typed]);
  // A save that the bot refuses leaves it, too, and so does a no.
  page.live.putReply = () => [500, { error: 'Could not write rules.json' }];
  await page.$('r-add').onclick();
  assert.deepEqual([page.alerts.length, ruleForm(page)], [1, typed]);
});

test('the form is on Auto-book while the page asks for such a rule, and only then by itself', async () => {
  const asking = async more => {
    const page = await runPage(listOf({ ...EIGHTYSIX, linkOnly: true, ...more }), { now: TODAY });
    await openFor(page, 'The Eighty Six');
    return page;
  };
  const [start, asked] = [['', 'no cap', ''], ['auto', 'a cap', '']];
  const page = await asking();
  chooseType(page, 'exclude');
  page.$('r-from').value = '2027-01-01'; // a day to leave out: no rule that books begins with it
  await page.$('m-book').onclick();
  assert.deepEqual([page.$('r-hint').hidden, ruleForm(page)], [false, asked]);
  // Asked once more, the page keeps what is typed, as it does with days that were typed before any type; and a rule of the other
  // kind does not end its asking.
  const before = await asking();
  before.$('r-from').value = '2026-12-26';
  await before.$('r-add').onclick();
  await before.$('m-book').onclick();
  assert.deepEqual([ruleForm(before), missing(before)[0]], [['auto', 'a cap', '2026-12-26'], null]);
  page.$('r-from').value = '2026-12-26';
  await page.$('m-book').onclick();
  assert.deepEqual(ruleForm(page), ['auto', 'a cap', '2026-12-26']);
  chooseType(page, 'exclude');
  await page.$('r-add').onclick();
  assert.deepEqual([page.puts.length, page.$('r-hint').hidden, ruleForm(page)], [1, false, asked]);
  page.$('r-from').value = '2026-12-27';
  await page.$('r-add').onclick();
  assert.deepEqual([page.puts[1].body.restaurants[0].rules.map(r => r.type), pressed(page)], [['exclude', 'auto'], ['m-book']]);
  assert.deepEqual([page.$('r-hint').hidden, ruleForm(page)], [true, start]);
  // Another mode ends the asking, and what the page had put there, but not what the person chose.
  for (const byHand of [false, true]) {
    const other = await asking();
    if (byHand) chooseType(other, 'auto');
    await other.$('m-book').onclick();
    other.$('r-from').value = '2026-12-26';
    await other.$('m-hold').onclick();
    assert.deepEqual([other.$('r-hint').hidden, ruleForm(other)], [true, byHand ? ['auto', 'a cap', '2026-12-26'] : start]);
  }
  // So does the mode there is: whoever goes back to it has changed their mind.
  const back = await asking();
  await back.$('m-book').onclick();
  await back.$('m-links').onclick();
  assert.deepEqual([back.$('r-hint').hidden, ruleForm(back), back.tries], [true, start, []]);
});

// The cap is compared with the charge at the booking alone (autoAllowed in rules.mjs).
test('the rule form says what the cap does, and that it does not count a fee for cancelling', () => {
  const said = panelHtml.slice(panelHtml.indexOf('id="r-add"')).match(/<p class="muted">(.*?)<\/p>/)[1];
  assert.equal(said.replace(/<\/?span[^>]*>/g, ''), 'Leave the times empty for the whole day. Auto-book books and pays without asking, unless the charge is over your cap. '
    + 'The cap counts what you pay when the table is booked, not a fee for cancelling late or not coming.');
  assert.match(said, /<span class="danger">books and pays without asking<\/span>/);
});

test('test mode switches on at once, and asks before it switches off', async () => {
  const page = await runPage(listOf(EIGHTYSIX));
  await openFor(page, 'The Eighty Six');
  assert.equal(page.$('s-test').checked, true);
  page.$('s-test').checked = false;
  const run = page.$('s-test').onchange();
  await settle();
  assert.equal(dialogText(page), 'With test mode off, the bot presses the final reservation button for real. Turn it off for The Eighty Six?');
  assert.equal(page.$('s-test').checked, true); // nothing changes before a yes
  await answer(page, false);
  await run;
  assert.deepEqual(page.tries, []);
  assert.equal(page.$('s-test').checked, true);
  page.$('s-test').checked = false;
  await askedBy(page, () => page.$('s-test').onchange(), true);
  assert.equal(page.puts.length, 1);
  assert.equal(page.puts[0].body.restaurants[0].testMode, false);
  assert.equal(page.$('s-test').checked, false);
  page.$('s-test').checked = true;
  assert.equal(await askedBy(page, () => page.$('s-test').onchange(), true), null);
  assert.equal(page.puts[1].body.restaurants[0].testMode, true);
  // Save settings leaves test mode to its own switch.
  page.$('s-test').checked = false; // as if flipped and not answered
  await page.$('s-save').onclick();
  assert.equal(page.puts[2].body.restaurants[0].testMode, true);
});

test('the same-table switch is in Settings and on by default', async () => {
  assert.match(settingsHtml, /id="a-again"/);
  assert.doesNotMatch(html.replace(settingsHtml, ''), /id="a-again"/);
  assert.match(script, /\$\('a-again'\)\.checked = rules\.alertSameTableAgain !== false/);
  for (const [value, on] of [[undefined, true], [true, true], [false, false]]) {
    const page = await runPage({ ...baseRules(), alertSameTableAgain: value });
    page.$('settings-open').onclick();
    assert.equal(page.$('a-again').checked, on, String(value));
  }
});

test('the time zone saves through the rules, shows the bot\'s refusal as it is, and says when it takes effect', async () => {
  assert.match(settingsHtml, /<p id="tz-note"[^>]*hidden><\/p>\s*<p[^>]*>Takes effect when the bot restarts\.<\/p>/);
  const page = await runPage({ ...baseRules(), timeZone: 'Asia/Tokyo' }, { zone: 'Asia/Tokyo', city: 'Tokyo' });
  page.$('settings-open').onclick();
  assert.equal(page.$('tz').value, 'Asia/Tokyo');
  page.live.putReply = body => { const v = validateRules(body); return v.ok ? null : [400, { errors: v.errors }]; };
  page.$('tz').value = 'Mars/Olympus';
  await page.$('tz-save').onclick();
  assert.equal(page.$('tz-note').hidden, false);
  assert.equal(page.$('tz-note').textContent, "That isn't a time zone name, like America/New_York or Europe/London.");
  assert.deepEqual(page.puts, []);
  assert.deepEqual(page.alerts, []);
  page.$('tz').value = ' Europe/London ';
  await page.$('tz-save').onclick();
  assert.equal(page.puts.length, 1);
  assert.equal(page.puts[0].body.timeZone, 'Europe/London');
  assert.deepEqual(page.puts[0].body.restaurants, baseRules().restaurants);
  assert.equal(page.$('tz-note').hidden, true);
  // Rules that name no zone show the zone the bot runs in.
  const plain = await runPage(baseRules(), { zone: 'America/Chicago', city: 'Chicago' });
  plain.$('settings-open').onclick();
  assert.equal(plain.$('tz').value, 'America/Chicago');
});

// As the chat and the summary write a day and a range. English reads a tilde as "about".
test('the tables of the panel and of Settings write days as the chat does, and a range of times or dates with a dash', async () => {
  const wants = [{ days: ['fri', 'sat'], timeFrom: '18:00', timeTo: '21:00' }, { days: ['sun'], timeFrom: null, timeTo: null }];
  const ruled = [{ ...autoRule('r1'), dateFrom: '2026-12-24', dateTo: '2026-12-26', timeFrom: '19:00', timeTo: '20:00' },
    { id: 'x1', type: 'exclude', dateFrom: '2027-01-01', dateTo: '2027-01-01', timeFrom: null, timeTo: null, note: '' },
    { id: 'x2', type: 'exclude', dateFrom: '2027-01-04', dateTo: '2027-12-31', timeFrom: null, timeTo: null, note: '' }];
  const pauses = [{ id: 'p1', from: '2026-12-24T18:00', to: '2026-12-25T07:00', source: 'dashboard' }, { id: 'p2', from: '2026-12-28T09:00', to: null, source: 'telegram' }];
  const page = await runPage({ ...listOf({ ...EIGHTYSIX, wants, rules: ruled }), pauses }, { now: TODAY });
  await openFor(page, 'The Eighty Six');
  const table = id => page.$(id).children.map(tr => tr.children.slice(0, -1).map(textOf)); // without its Delete
  assert.deepEqual(table('wants'), [['Fri Sat', '6:00–9:00 PM'], ['Sun', 'All day']]);
  assert.deepEqual(table('rules').map(row => row.slice(0, 3)), [['Auto-book', 'Thu 12/24 – Sat 12/26', '7:00–8:00 PM'], ['Exclude', 'Fri 1/1', 'All day'],
    ['Exclude', 'Mon 1/4 – Fri 12/31/2027', 'All day']]); // a day that is most of a year away, with its year
  page.$('panel-close').onclick();
  page.$('settings-open').onclick();
  assert.deepEqual(table('pauses'), [['Thu 12/24 6:00 PM – Fri 12/25 7:00 AM', 'Dashboard'], ['Mon 12/28 9:00 AM until you resume', 'Telegram']]);
  assert.doesNotMatch(html, / ~ /);
});

// The page and a chat command, or two tabs, can change the rules at the same time. Every PUT /api/rules the panel and Settings
// make carries the revision the page read the rules at; when the bot refuses it (409), the page loads what changed and says so,
// and never writes over it. The routes that take no revision (pause, resume, decide, hand-off, add, remove, Forget this booking)
// stay as they are.
const WRITE_RULES = () => ({
  ...baseRules(),
  pauses: [{ id: 'p1', from: '2099-01-01T10:00', to: null, source: 'telegram' }],
  restaurants: [{ ...structuredClone(EIGHTYSIX), testMode: false, wants: [{ days: ['fri'], timeFrom: '18:00', timeTo: '21:00' }],
    rules: [{ id: 'x1', type: 'exclude', dateFrom: '2099-01-01', dateTo: '2099-01-02', timeFrom: null, timeTo: null, note: '' }] }],
});
const WRITES = [
  ['the mode', 'panel', page => page.$('m-links').onclick()],
  ['test mode', 'panel', page => { page.$('s-test').checked = true; return page.$('s-test').onchange(); }],
  ['a wanted time', 'panel', page => { dayBoxes(page)[4].checked = true; return page.$('w-add').onclick(); }],
  ['deleting a wanted time', 'panel', page => buttonsIn(page.$('wants'))[0].onclick()],
  ['a rule', 'panel', page => { page.$('r-type').value = 'exclude'; page.$('r-from').value = '2099-02-01'; return page.$('r-add').onclick(); }],
  ['deleting a rule', 'panel', page => buttonsIn(page.$('rules'))[0].onclick()],
  ['the settings', 'panel', page => page.$('s-save').onclick()],
  ['when new tables come out', 'panel', page => { page.$('n-time').value = '10:00'; page.$('n-days').value = '30'; return page.$('n-save').onclick(); }],
  ['the same-table switch', 'settings', page => { page.$('a-again').checked = false; return page.$('a-again').onchange(); }],
  ['a pause', 'settings', page => { page.$('p-from').value = '2099-03-01T10:00'; return page.$('p-add').onclick(); }],
  ['deleting a pause', 'settings', page => buttonsIn(page.$('pauses'))[0].onclick()],
  ['the time zone', 'settings', page => { page.$('tz').value = 'Asia/Tokyo'; return page.$('tz-save').onclick(); }],
];
async function writerPage(where) {
  const page = await runPage(WRITE_RULES(), { now: TODAY });
  if (where === 'panel') await openFor(page, 'The Eighty Six');
  else page.$('settings-open').onclick();
  return page;
}

const NOTES = { 'the time zone': 'tz-note', 'when new tables come out': 'n-note' }; // where a refusal shows that is no alert
test('every write sends x-rules-rev and a 409 reloads', async () => {
  const words = msg.rulesChanged(['telegram']);
  for (const [what, where, write] of WRITES) {
    const page = await writerPage(where);
    await write(page);
    assert.deepEqual(page.tries.map(t => t.rev), ['rev0'], what);
    assert.equal(page.puts.length, 1, what);
    // Another writer got there first.
    const raced = await writerPage(where);
    raced.live.conflict = rules => { rules.restaurants[0].name = 'Renamed in the chat'; };
    const from = raced.log.length;
    await write(raced);
    assert.deepEqual(raced.tries.map(t => t.rev), ['rev0'], what);
    assert.deepEqual(raced.puts, [], `${what}: nothing written over`);
    const after = raced.log.slice(from);
    const put = after.indexOf('PUT /api/rules');
    const reread = after.indexOf('GET /api/rules', put);
    assert.ok(put >= 0 && reread > put, `${what}: the rules are read again after the refusal`);
    if (NOTES[what]) assert.deepEqual([raced.$(NOTES[what]).textContent, raced.alerts], [words, []], what);
    else {
      const said = after.findIndex(l => l.startsWith('ALERT ') && l.includes(words));
      assert.ok(said > reread, `${what}: the page says so once the new rules are in`);
    }
    assert.equal(byClass(rowsOf(raced)[0], 'name').textContent, 'Renamed in the chat', `${what}: the change made elsewhere shows`);
    // Made again, the change goes with the bot's new revision.
    await write(raced);
    assert.equal(raced.tries.at(-1).rev, 'rev1', what);
    assert.equal(raced.puts.length, 1, what);
  }
});

test('the panel, Settings and the dialog are modal: focus moves in and back, and Escape or a tap outside closes them', async () => {
  for (const [id, label] of [['panel', 'panel-title'], ['settings', 'settings-title']]) {
    assert.match(html, new RegExp(`<div id="${id}"[^>]*role="dialog" aria-modal="true" aria-labelledby="${label}"[^>]*hidden>`), id);
  }
  assert.match(html, /<div id="dialog"[^>]*role="alertdialog" aria-modal="true" aria-labelledby="dialog-text"[^>]*hidden>/);
  const page = await runPage(listOf(EIGHTYSIX));
  await openFor(page, 'The Eighty Six');
  assert.equal(page.$('panel').hidden, false);
  assert.equal(page.$('page').inert, true);
  assert.equal(page.doc.activeElement, page.$('panel-close')); // focus moves in
  // A question from the panel: the panel goes inert under it, and Escape answers No.
  page.$('s-test').focus();
  page.$('s-test').checked = false;
  const run = page.$('s-test').onchange();
  await settle();
  assert.equal(page.$('dialog').hidden, false);
  assert.equal(page.$('panel').inert, true);
  assert.equal(page.doc.activeElement, page.$('dialog-no'));
  page.doc.onkeydown({ key: 'Escape' });
  await run;
  assert.equal(page.$('dialog').hidden, true);
  assert.equal(page.$('panel').hidden, false); // one Escape closes only the question
  assert.equal(page.$('panel').inert, false);
  assert.equal(page.doc.activeElement, page.$('s-test')); // focus goes back
  assert.deepEqual(page.tries, []);
  // A tap outside the question is a No as well; a tap inside it is not.
  page.$('s-test').checked = false;
  const again = page.$('s-test').onchange();
  await settle();
  page.$('dialog').onclick({ target: page.$('dialog-text') });
  assert.equal(page.$('dialog').hidden, false);
  page.$('dialog').onclick({ target: page.$('dialog') });
  assert.equal(page.$('dialog').hidden, true);
  await again;
  assert.deepEqual(page.tries, []);
  // Escape closes the panel, and focus goes back to the restaurant's name.
  page.doc.onkeydown({ key: 'Escape' });
  assert.equal(page.$('panel').hidden, true);
  assert.equal(page.$('page').inert, false);
  assert.equal(page.doc.activeElement, byClass(rowsOf(page)[0], 'name'));
  // Settings opens from the header the same way, and a tap outside it closes it.
  page.$('settings-open').focus();
  page.$('settings-open').onclick();
  assert.equal(page.$('settings').hidden, false);
  assert.equal(page.$('page').inert, true);
  assert.equal(page.doc.activeElement, page.$('settings-close'));
  page.$('settings').onclick({ target: page.$('pauses') });
  assert.equal(page.$('settings').hidden, false);
  page.$('settings').onclick({ target: page.$('settings') });
  assert.equal(page.$('settings').hidden, true);
  assert.equal(page.$('page').inert, false);
  assert.equal(page.doc.activeElement, page.$('settings-open'));
  // A tap outside the panel closes it too.
  await openFor(page, 'The Eighty Six');
  page.$('panel').onclick({ target: page.$('panel') });
  assert.equal(page.$('panel').hidden, true);
});

// Text selected with the mouse and let go beside the window is a click on both of them together, so on the shade.
test('a press that began in a window does not close it when it is let go beside it', async () => {
  const page = await runPage(listOf(EIGHTYSIX));
  for (const [box, open, inside] of [['settings', () => page.$('settings-open').onclick(), 'tz'], ['add-sheet', () => page.$('add-open').onclick(), 'add-link'], ['panel', () => openFor(page, 'The Eighty Six'), 'panel-close']]) {
    await open();
    page.down(page.$(inside));
    page.click(1, page.$(box));
    assert.equal(page.$(box).hidden, false, box);
    page.down(page.$(box));
    page.click(1, page.$(box));
    assert.equal(page.$(box).hidden, true, box);
  }
  // Of a question, that would be a No.
  await openFor(page, 'The Eighty Six');
  page.$('s-test').checked = false;
  const run = page.$('s-test').onchange();
  await settle();
  page.down(page.$('dialog-text'));
  page.click(1, page.$('dialog'));
  assert.equal(page.$('dialog').hidden, false);
  page.down(page.$('dialog'));
  page.click(1, page.$('dialog'));
  assert.equal(page.$('dialog').hidden, true);
  await run;
});

// What glass.mjs draws is in test/glass.test.mjs. This stand-in writes down what the page asks it for.
function drawn() {
  const told = [];
  const g = { told, last: null, createGlass: () => ({
    open: (box, from) => { told.push({ what: 'open', box, from, shows: !box.hidden, focus: g.page?.doc.activeElement }); },
    close: (box, from) => { told.push({ what: 'close', box, from, shows: !box.hidden }); },
    pressed: () => g.last,
  }) };
  return g;
}

test('each window grows out of what was pressed, and goes back into it', async () => {
  const glass = drawn();
  const page = await runPage(listOf(EIGHTYSIX, { ...PRESETS.oresh, enabled: false }), { glass });
  // It is drawn while the window shows: after it has opened, and before it closes.
  const goes = (box, from, open, close) => {
    open();
    close();
    assert.deepEqual(glass.told.map(t => [t.what, t.box === page.$(box), t.shows]), [['open', true, true], ['close', true, true]], box);
    for (const t of glass.told) assert.ok(t.from() === from(), `${box}, ${t.what}`);
    assert.equal(page.$(box).hidden, true);
    glass.told.length = 0;
  };
  goes('settings', () => page.$('settings-open'), () => page.$('settings-open').onclick(), () => page.$('settings-close').onclick());
  goes('add-sheet', () => page.$('add-open'), () => page.$('add-open').onclick(), () => page.$('add-close').onclick());
  goes('pause-menu', () => page.$('pause-all'), () => page.$('pause-all').onclick(), () => page.$('pause-all').onclick());
  goes('pause-menu', () => page.$('pause-all'), () => page.$('pause-all').onclick(), () => page.doc.onkeydown({ key: 'Escape' }));
  // A restaurant's panel comes from its row, or its chip while it is off.
  goes('panel', () => rowsOf(page)[0], () => byClass(rowsOf(page)[0], 'name').onclick(), () => page.$('panel-close').onclick());
  goes('panel', () => chipsOf(page)[0], () => byClass(chipsOf(page)[0], 'name').onclick(), () => page.$('panel-close').onclick());
  // The page's question comes from whatever asked it.
  await openFor(page, 'The Eighty Six');
  glass.told.length = 0;
  glass.last = page.$('s-test');
  page.$('s-test').checked = false;
  const run = page.$('s-test').onchange();
  await settle();
  glass.last = page.$('dialog-no'); // pressed meanwhile
  page.$('dialog-no').onclick();
  await run;
  assert.deepEqual(glass.told.map(t => [t.what, t.box === page.$('dialog'), t.from() === page.$('s-test')]), [['open', true, true], ['close', true, true]]);
});

test('a panel goes back into its row where that is by then, and into nothing once the restaurant is off the list', async () => {
  const glass = drawn();
  const page = await runPage(listOf({ ...PRESETS.oresh, enabled: false }), { glass });
  byClass(chipsOf(page)[0], 'name').onclick();
  const [{ from }] = glass.told;
  assert.ok(from() === chipsOf(page)[0]);
  page.live.mutate = rules => { rules.restaurants[0].enabled = true; }; // the chat switches it on
  await page.$('pause-1h').onclick(); // and the page reads the rules again
  assert.equal(rowsOf(page).length, 1);
  assert.ok(from() === rowsOf(page)[0]);
  page.live.mutate = rules => { rules.restaurants = []; };
  await page.$('pause-1h').onclick();
  assert.equal(from(), null);
});

// The browser scrolls to what gets the focus. On its way a window can still stand below the screen, and would be scrolled out of its place.
test('a window has the focus before it moves', async () => {
  const glass = drawn();
  const page = await runPage(listOf(EIGHTYSIX), { glass });
  glass.page = page;
  page.$('settings-open').onclick();
  page.$('settings-close').onclick();
  page.$('add-open').onclick();
  page.$('add-close').onclick();
  byClass(rowsOf(page)[0], 'name').onclick();
  const opened = glass.told.filter(t => t.what === 'open');
  [['settings', 'settings-close'], ['add-sheet', 'add-link'], ['panel', 'panel-close']].forEach(([box, focus], i) => {
    assert.deepEqual([opened[i].box === page.$(box), opened[i].focus === page.$(focus)], [true, true], box);
  });
});

test('a window that is open already is not drawn again', async () => {
  const glass = drawn();
  const page = await runPage(listOf(EIGHTYSIX), { glass });
  page.$('settings-open').onclick();
  page.$('settings-open').onclick();
  assert.equal(glass.told.length, 1);
  page.$('settings-close').onclick();
  page.$('settings-close').onclick();
  page.doc.onkeydown({ key: 'Escape' }); // nor is the pause menu, which was not open
  assert.equal(glass.told.length, 2);
});

test('where glass.mjs cannot load, or fails to start, windows open and close at once', async () => {
  for (const glass of [null, { createGlass() { throw new Error('too old'); } }]) {
    const page = await runPage(listOf(EIGHTYSIX), { glass });
    for (const [box, open, close] of [['settings', 'settings-open', 'settings-close'], ['add-sheet', 'add-open', 'add-close'], ['pause-menu', 'pause-all', 'pause-all']]) {
      page.$(open).onclick();
      assert.equal(page.$(box).hidden, false, box);
      page.$(close).onclick();
      assert.equal(page.$(box).hidden, true, box);
    }
  }
});

// A window opens under the pointer. The second click of a double click on Pause all pressed 1 hour in the menu that it opened, and
// one on a restaurant's name closed its panel again.
test('of a double click that opens or closes a window, the second click presses nothing', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { status: [held()] });
  await awake(page);
  const holds = () => ['settings', 'add-sheet', 'panel', 'pause-menu'].filter(id => !page.$(id).hidden);
  const second = (...on) => {
    const before = [holds(), page.posts.length];
    const e = page.click(2, ...on);
    assert.deepEqual([e.stopped, e.prevented, holds(), page.posts.length], [true, true, ...before]);
  };
  // On what opens a window, it meets the window: something in it, or the shade beside it.
  page.click(1, page.$('pause-all'));
  second(page.$('pause-1h'));
  second(page.$('pause-all'));
  page.click(1, page.$('pause-all'));
  assert.deepEqual(holds(), []);
  second(page.$('pause-all')); // and where one closed, what was under it
  page.click(1, page.$('settings-open'));
  second(page.$('settings'));
  second(page.$('settings-close'));
  page.click(1, page.$('settings'));
  assert.deepEqual(holds(), []);
  second(buttonsIn(ticketsOf(page)[0])[0]); // Book it for me
  page.click(1, byClass(rowsOf(page)[0], 'name'));
  second(page.$('panel'));
  // The next click is one of its own, and so is a press with a key.
  page.click(1, page.$('panel-close'));
  page.click(1, page.$('pause-all'));
  page.click(0, page.$('pause-1h'));
  await settle();
  assert.deepEqual(page.posts.map(p => p.path), ['/api/pause']);
});

test('a double click that opens nothing is two clicks', async () => {
  const page = await runPage(listOf(EIGHTYSIX));
  const pressed = [];
  const button = { onclick: e => pressed.push(e.detail) };
  page.click(1, page.$('settings-open'));
  for (const nth of [1, 2, 3]) page.click(nth, button);
  assert.deepEqual(pressed, [1, 2, 3]);
});

test('what a window is made of: glass that moves on its own, or none where the browser or the person wants none', () => {
  const css = html.slice(0, html.indexOf('</style>'));
  for (const id of ['add-sheet', 'panel', 'settings', 'dialog']) {
    assert.match(html, new RegExp(`<div id="${id}"[^>]*>\\s*<i class="scrim"></i>\\s*<div class="[a-z-]+-card glass"[^>]*>`), id);
  }
  assert.match(html, /<div id="pause-menu" class="menu glass" hidden>/);
  // Only what has no filter, blur or shade of its own around it can show the page through its glass.
  for (const plain of [/\n\.sheet \{([^}]*)\}/, /\n\.nav \{([^}]*)\}/]) assert.doesNotMatch(plain.exec(css)[1], /filter|opacity|background/);
  assert.match(css, /\n\.flowing\.glass, \.flowing > \.glass:not\(\.lens\) \{[^}]*transform-origin: 0 0;[^}]*background: none;[^}]*backdrop-filter: none/);
  assert.match(css, /\n\.sheet > \.glass:not\(\.lens\) \{ position: relative; \}/); // the lens stays where glass.mjs puts it
  assert.match(css, /\n\.lens \{ position: fixed; pointer-events: none;/);
  // The lens has the blur of the glass it becomes, and glass.mjs takes a share of it while the lens is thin. Some Safaris draw no
  // blur at all if there is a variable in it (WebKit bugs 289800 and 297620).
  assert.match(css, /\n\.glass \{[^}]*; -webkit-backdrop-filter: (blur\(\d+px\) saturate\(\d+%\)); backdrop-filter: \1;/);
  assert.doesNotMatch(/\n\.lens \{[^}]*\}/.exec(css)[0], /backdrop-filter/);
  assert.doesNotMatch(css, /backdrop-filter:[^;}]*var\(/);
  assert.match(css, /\n\.unseen > \* \{ pointer-events: none; \}/); // what is in the card, not the card: that takes the click
  assert.match(css, /\n\.ghost \{ display: contents; pointer-events: none; \}/);
  const solid = '\\.glass, \\.lens \\{ background: #211813;';
  assert.match(css, new RegExp(`@supports not \\(\\(backdrop-filter: blur\\(1px\\)\\) or \\(-webkit-backdrop-filter: blur\\(1px\\)\\)\\) \\{ ${solid}`));
  assert.match(css, new RegExp(`@media \\(prefers-reduced-transparency: reduce\\), \\(prefers-contrast: more\\), \\(forced-colors: active\\) \\{ ${solid}[^}]*backdrop-filter: none`));
  assert.match(css, /@media \(prefers-contrast: more\) \{ \.glass \{ border-color:/);
});

test('the board does not move under a window, and nothing springs under reduced motion', () => {
  assert.match(html, /\nhtml \{ scrollbar-gutter: stable; \}/);
  const calm = /@media \(prefers-reduced-motion: reduce\) \{([^@]*?)\n\}/.exec(html)[1];
  assert.match(calm, /#toast, #toast\.there \{ transition: none; \}/);
  assert.match(calm, /#toast \{ translate: 0 0; scale: 1; \}/);
  assert.match(calm, /:is\(\.btn, [^{]*\):active \{ scale: 1; \}/);
});

// A button that shrinks under the pointer leaves its edge: a press there would be let go beside it, and be no click.
test('a pressed button gives a little, and its edge still takes the release', () => {
  const buttons = ':is\\(\\.btn, \\.menu button, \\.t-main, \\.t-alt, \\.t-skip\\)';
  const [, scale] = new RegExp(`\\n${buttons}:active \\{ scale: ([\\d.]+);`).exec(html);
  const [, wider] = new RegExp(`\\n${buttons}:active::after \\{ content: ''; position: absolute; inset: -(\\d+)%; \\}`).exec(html);
  assert.match(html, new RegExp(`\\n${buttons} \\{ position: relative; `));
  assert.ok(Number(scale) * (1 + (2 * Number(wider)) / 100) >= 1, `${scale} and ${wider}%`);
});

test('every question is asked in the page\'s own dialog, never with window.confirm', () => {
  assert.doesNotMatch(script, /(?<![\w.$])confirm\(/);
});

// A bot restart reloaded the page at once, throwing away what was typed. It waits now while the add sheet, a panel or the
// dialog is open, or while an input has focus, and the next refused poll tries again.
test('a refused read reloads the page only once nothing is open and nothing is being typed', async () => {
  const page = await runPage(baseRules(), { status: [st('eightysix')] });
  page.live.forbidden = true;
  for (const open of [() => openFor(page, 'The Eighty Six'), () => page.$('settings-open').onclick(), () => page.$('add-open').onclick()]) {
    await open();
    await page.every(5000);
    assert.equal(page.live.reloads, 0);
    page.doc.onkeydown({ key: 'Escape' });
  }
  await openFor(page, 'The Eighty Six');
  await page.every(5000);
  // While it waits, the panel says why its status stopped, and a save says what to do instead of "bad token".
  assert.equal(page.$('status').textContent, 'The bot restarted since this page was opened, so the page reloads once you close this panel.');
  page.live.putReply = () => [403, { error: 'bad token' }];
  await page.$('s-save').onclick();
  assert.equal(page.alerts.at(-1), 'Could not save:\nThe bot restarted since this page was opened. Reload the page, then try again.');
  page.live.putReply = null;
  page.$('s-test').checked = false;
  const asking = page.$('s-test').onchange(); // a question is open
  await settle();
  page.doc.onkeydown({ key: 'Escape' }); // closes the question
  await asking;
  await page.every(5000);
  assert.equal(page.live.reloads, 0); // the panel is still open
  page.doc.onkeydown({ key: 'Escape' });
  page.doc.activeElement = page.$('tz'); // an input has focus
  await page.every(5000);
  assert.equal(page.live.reloads, 0);
  page.doc.activeElement = page.$('add-open');
  await page.every(5000);
  assert.equal(page.live.reloads, 1);
});

test('a save that went through stands when reading the rules back fails, and the next poll reads them', async () => {
  const page = await runPage(baseRules(), { status: [st('eightysix')] });
  page.$('settings-open').onclick();
  page.live.rulesHang = true;
  page.$('a-again').checked = false;
  const run = page.$('a-again').onchange();
  await settle();
  assert.equal(page.puts.length, 1);
  await giveUp(page); // ten seconds without an answer
  await run;
  assert.deepEqual(page.alerts, []); // no "Could not save"
  assert.equal(page.$('toast').textContent, "Saved, but the page couldn't load the rules again. It tries again in a few seconds.");
  assert.equal(page.$('a-again').checked, false); // it shows what was saved
  page.live.rulesHang = false;
  const reads = rulesReads(page);
  await page.every(5000);
  assert.equal(rulesReads(page), reads + 1);
  page.$('a-again').checked = true;
  await page.$('a-again').onchange();
  assert.equal(page.puts.at(-1).rev, 'rev1'); // not refused as made from an older copy
});

test('a switch or a save asks for the board again, so 01 Next drop follows at once', async () => {
  const page = await runPage(listOf(EIGHTYSIX, { ...PRESETS.oresh, enabled: false }));
  const boards = () => page.calls.filter(c => c.url === '/api/board').length;
  let before = boards();
  await byClass(chipsOf(page)[0], 'sw').onclick();
  assert.equal(boards(), before + 1);
  await openFor(page, 'The Eighty Six');
  before = boards();
  await page.$('s-save').onclick();
  assert.equal(boards(), before + 1);
  // A failed save changes nothing, so the board is not asked again.
  const failing = await runPage(listOf(EIGHTYSIX), { putStatus: 500 });
  before = failing.calls.filter(c => c.url === '/api/board').length;
  await byClass(rowsOf(failing)[0], 'sw').onclick();
  assert.equal(failing.calls.filter(c => c.url === '/api/board').length, before);
});

test('Forget this booking says what it does before it does it and posts the restaurant, and the report asks for the restaurant shown', async () => {
  assert.match(panelHtml, /<button id="b-reset"[^>]* hidden>Forget this booking<\/button>/);
  assert.match(script, /JSON\.stringify\(\{ restaurant: x\.id \}\)/);
  assert.match(script, /\/api\/report\$\{id \? `\?restaurant=\$\{encodeURIComponent\(id\)\}`/);
  const booked = { at: '2026-12-19T15:00:00Z', slot: { date: '2026-12-26', time: '19:00', partySize: 2 }, reservationId: null, via: 'confirm' };
  const odd = { ...structuredClone(EIGHTYSIX), id: 'a&b', name: 'A and B' };
  const page = await runPage(listOf(EIGHTYSIX, odd), { status: [st('eightysix'), st('a&b', { name: 'A and B', phase: 'booked', booked })] });
  await openFor(page, 'A and B');
  assert.ok(page.calls.some(c => c.url === '/api/report?restaurant=a%26b'));
  assert.equal(await askedBy(page, () => page.$('b-reset').onclick(), false),
    "The bot forgets this booking and watches A and B for tables again. The reservation itself stays as it is, so cancel that at DoorDash if you don't want it. Forget it?");
  assert.deepEqual(page.posts, []);
  await askedBy(page, () => page.$('b-reset').onclick(), true);
  assert.deepEqual(page.posts, [{ path: '/api/reset-booked', body: { restaurant: 'a&b' } }]);
  assert.equal(page.$('toast').textContent, 'Watching again');
  // Booked by a rule that is still there, the bot may book again as soon as it has forgotten.
  const ruled = await runPage(listOf({ ...PRESETS.carbone, rules: [autoRule('a1')] }), { now: TODAY, status: [st('carbone', { phase: 'booked', booked: { ...booked, via: 'auto' } })] });
  await openFor(ruled, 'Carbone');
  assert.equal(await askedBy(ruled, () => ruled.$('b-reset').onclick(), false), "The bot forgets this booking and watches Carbone for tables again. The reservation itself stays as it is, "
    + "so cancel that at Resy if you don't want it. An auto-book rule still covers days to come, so the bot may then book another table by itself. Forget it?");
  assert.deepEqual(ruled.posts, []);
  // On DoorDash the others' rules have been asking first because of it. A second booking there keeps them asking.
  const live = { testMode: false, linkOnly: false, rules: [autoRule('a1')] };
  const group = listOf({ ...EIGHTYSIX, ...live }, { ...PRESETS.oresh, enabled: true, testMode: false }, { ...PRESETS.carbone, ...live });
  const both = more => [st('eightysix', more), st('oresh', { phase: 'booked', booked }), st('carbone')];
  const pair = await runPage(group, { now: TODAY, status: both({}) });
  await openFor(pair, "Or'esh");
  const plain = "The bot forgets this booking and watches Or'esh for tables again. The reservation itself stays as it is, so cancel that at DoorDash if you don't want it. Forget it?";
  assert.equal(await askedBy(pair, () => pair.$('b-reset').onclick(), false), plain.replace(' Forget it?', ' The auto-book rules at The Eighty Six then book by themselves again. Forget it?'));
  pair.live.status = both({ phase: 'booked', booked });
  await pair.every(5000);
  assert.equal(await askedBy(pair, () => pair.$('b-reset').onclick(), false), plain);
});

test('Forget this booking is there only while the restaurant of the panel has a booking recorded', async () => {
  const booked = { at: '2026-12-19T15:00:00Z', slot: { date: '2026-12-26', time: '19:00', partySize: 2 }, reservationId: null, via: 'confirm' };
  const list = (...ids) => ['eightysix', 'carbone', 'oresh'].map(id => (ids.includes(id) ? st(id, { phase: 'booked', booked }) : st(id)));
  const page = await runPage(listOf(EIGHTYSIX, PRESETS.carbone, PRESETS.oresh), { now: TODAY, status: list('carbone') });
  const hidden = () => page.$('b-reset').hidden;
  const open = async name => { // what it shows at once, before the bot has answered, and what it shows then
    page.$('panel-close').onclick();
    nameButtons(page).find(x => x.textContent === name).onclick({ stopPropagation() {} });
    const first = hidden();
    await settle();
    return [first, hidden()];
  };
  assert.deepEqual([await open('The Eighty Six'), await open('Carbone'), await open("Or'esh")], [[true, true], [false, false], [true, true]]);
  // A booking that comes while the panel is open, one that the bot is not sure of, and one that is forgotten.
  page.live.status = list('oresh');
  await page.every(5000);
  assert.equal(hidden(), false);
  page.live.status[2] = st('oresh', { phase: 'disabled', enabled: false, booked: { ...booked, uncertain: true } });
  await page.every(5000);
  assert.equal(hidden(), false);
  const forget = askedBy(page, () => page.$('b-reset').onclick(), true);
  page.live.status = list();
  await forget;
  assert.equal(hidden(), true);
});

// A mode or test-mode click saves at once; what is typed in the same panel and not saved yet stays as typed.
test('a one-click change in the panel keeps what is typed in its fields', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  page.$('s-party').value = '2,4';
  page.$('w-fast').value = '09:58-10:05';
  await page.$('m-links').onclick();
  assert.equal(page.puts.length, 1);
  assert.equal(page.$('s-party').value, '2,4');
  assert.equal(page.$('w-fast').value, '09:58-10:05');
  // A panel opened again shows what is saved.
  page.$('panel-close').onclick();
  await answer(page, false);
  await openFor(page, 'The Eighty Six');
  assert.equal(page.$('s-party').value, '2');
});

// The panel's one question about releases (2026-12-22), in place of three fields of the schedule: a time and a number of days.
// What Save makes of them, and the words of the line, are in release-time.test.mjs.
const pastedPage = async (extra = {}, opts = {}) => {
  const page = await runPage(listOf(EIGHTYSIX, { ...PASTED, ...extra }), { now: TODAY, ...opts });
  await openFor(page, "Marrowby's");
  return page;
};
const answerRelease = (page, time, days) => {
  page.$('n-time').value = time;
  page.$('n-days').value = days;
  return page.$('n-save').onclick();
};
const questionShows = page => ['n-time', 'n-days'].map(id => String(page.$(id).value));
const scheduleShows = page => ['s-days', 'w-fast', 'w-off'].map(id => String(page.$(id).value));
const questionLine = page => ['n-saved', 'n-state'].map(id => page.$(id).textContent).join(''); // its two parts, as they stand in it
const questionNote = page => (page.$('n-note').hidden ? null : page.$('n-note').textContent);

// It is the first thing a pasted restaurant lacks, so it stands high in the panel: a person told to open it sees it at once.
test('right after the mode the panel asks when new tables come out, with a label for each field', () => {
  assert.deepEqual([...panelHtml.matchAll(/<h([1-6])\b[^>]*>([^<]+)<\/h\1>/g)].map(m => `${m[1]} ${m[2]}`), ['2 Restaurant', '3 Status', '3 Mode', '3 When new tables come out',
    '3 Party sizes', '3 Wanted days and times', '3 Rules', '3 Settings', '3 Watching schedule', '3 Checks and tables seen', '3 Remove']);
  const box = /<section class="ed" role="group" aria-labelledby="n-title" aria-describedby="n-line">([\s\S]*?)\n {4}<\/section>/.exec(panelHtml)?.[1] ?? '';
  assert.match(box, /<h3 id="n-title">When new tables come out<\/h3>/);
  assert.ok(box.includes('Most restaurants put out new tables at the same time every day, for a date some weeks ahead. Tell the bot when, and it checks much more often in those minutes.'));
  assert.match(box, /<label class="field">Time \(__ZONE_CITY__ time\) <input id="n-time" type="time"><\/label>/);
  assert.match(box, /<label class="field">Days ahead <input id="n-days" type="number" min="0" max="45"[^>]*><\/label>/);
  assert.match(box, /<button id="n-save"[^>]*>Save<\/button>/);
  assert.match(box, /<p id="n-note" class="note" role="alert" hidden><\/p>/);
  // Heard when it is saved. Not atomic: a word that only goes is no news, and the rest is not read out again while somebody types.
  assert.match(box, /<p id="n-line" role="status" aria-atomic="false"><span id="n-saved"><\/span><span id="n-state"><\/span><\/p>/);
});

test('a time and a number of days are saved at once for the restaurant shown, and the panel says what they do', async () => {
  const page = await pastedPage();
  assert.equal(page.$('n-ask').hidden, false);
  assert.deepEqual(questionShows(page), ['', '']); // the 14 days it looks ahead are no answer of the person's
  assert.equal(questionLine(page), "The bot doesn't know when Marrowby's puts out new tables. If its website or its page on Resy lists a time, enter it above. If not, leave both fields empty. Either way, the bot checks for tables once the restaurant is switched on.");
  assert.equal(questionNote(page), null);
  page.$('n-save').focus();
  await answerRelease(page, '10:00', '30');
  assert.deepEqual(page.tries.map(t => t.rev), ['rev0']);
  assert.deepEqual(page.puts[0].body.restaurants, [EIGHTYSIX, boardModule.withRelease(PASTED, '10:00', 30)]);
  assert.equal(questionLine(page), 'Saved. Once you switch it on in the list, the bot checks often around 10:00 AM (9:58 to 10:05 AM), when tables for Wed, Jan 20 come out.');
  assert.deepEqual([questionShows(page), scheduleShows(page)], [['10:00', '30'], ['30', '09:58-10:05', '']]);
  assert.deepEqual([page.$('toast').textContent, page.$('toast').classList.contains('show')], ['', false]); // it would cover the line
  assert.equal(page.doc.activeElement, page.$('n-save'));
  assert.deepEqual([questionNote(page), page.alerts], [null, []]);
  // Saved again as it is, it stays as it is, and another number of days alone shows as well.
  await page.$('n-save').onclick();
  assert.deepEqual(page.puts[1].body, page.puts[0].body);
  await answerRelease(page, '10:00', '21');
  assert.deepEqual(scheduleShows(page), ['21', '09:58-10:05', '']);
});

test('Saved stands in the line until something is typed again or the panel is opened anew, and what follows it stays as it is', async () => {
  const says = 'Once you switch it on in the list, the bot checks often around 10:00 AM (9:58 to 10:05 AM), when tables for Wed, Jan 20 come out.';
  const goes = { 'the time': page => page.$('n-time').oninput(), 'the days': page => page.$('n-days').oninput() };
  for (const [what, type] of Object.entries(goes)) {
    const page = await pastedPage();
    await answerRelease(page, '10:00', '30');
    await page.every(1000); // the clock runs on, and the polls
    await page.every(5000);
    assert.equal(questionLine(page), `Saved. ${says}`, what);
    const state = page.$('n-state').children[0];
    type(page);
    assert.deepEqual([questionLine(page), page.$('n-state').children[0] === state], [says, true], what);
    await page.$('n-save').onclick();
    assert.equal(questionLine(page), `Saved. ${says}`, what);
    page.$('panel-close').onclick();
    await openFor(page, "Marrowby's");
    assert.equal(questionLine(page), says, what);
  }
  // A refusal is no save, whatever was saved before it.
  const page = await pastedPage();
  await answerRelease(page, '10:00', '30');
  page.live.putReply = () => [403, { error: 'bad token' }];
  await page.$('n-save').onclick();
  assert.deepEqual([questionLine(page), questionNote(page) !== null], [says, true]);
  await answerRelease(page, '10:00', '300');
  assert.equal(questionLine(page), says);
});

test('the line answers as soon as the bot has it, also when reading the rules back takes long', async () => {
  const page = await pastedPage();
  page.live.rulesHang = true;
  const run = answerRelease(page, '10:00', '30');
  await settle();
  assert.match(questionLine(page), /^Saved\. Once you switch it on in the list, the bot/);
  await giveUp(page);
  await run;
});

test('on DoorDash it fills in the dates to check as well', async () => {
  const page = await runPage(listOf(fromCatalog(catalogEntry('cornerstore'), { enabled: true })), { now: TODAY });
  await openFor(page, 'The Corner Store');
  assert.equal(questionLine(page), "The bot doesn't know when The Corner Store puts out new tables. If its website or its page on DoorDash lists a time, enter it above. If not, leave both fields empty. The bot keeps checking for tables either way.");
  await answerRelease(page, '17:00', '14');
  assert.deepEqual(page.puts[0].body.restaurants[0].schedule.fastOffsetsDays, [14]);
  assert.deepEqual(scheduleShows(page), ['14', '16:58-17:05', '14']);
  assert.equal(questionLine(page), 'Saved. The bot checks often around 5:00 PM (4:58 to 5:05 PM), when tables for Mon, Jan 4 come out.');
  page.$('w-off').value = '7'; // changed below, the question follows
  await page.$('s-save').onclick();
  assert.deepEqual(questionShows(page), ['17:00', '7']);
  assert.equal(questionLine(page), 'The bot checks often around 5:00 PM (4:58 to 5:05 PM), when tables for Mon, Dec 28 come out.');
});

test('saving it keeps what is typed in the other fields of the panel, which Save settings then saves with it', async () => {
  const page = await pastedPage();
  const typed = { 's-party': '2,4', 's-pref': '20:15', 's-name': "Marrowby's Pier", 's-about': 'Diner · The Pier', 'w-min': '20', 'w-max': '25', 'w-sfrom': '08:00', 'w-sto': '23:00', 'w-every': '5',
    'w-tfrom': '18:00', 'r-from': '2026-12-24', 'r-note': 'A note' };
  for (const [id, value] of Object.entries(typed)) page.$(id).value = value;
  page.$('s-days').value = '3'; // the three that it writes itself show what was saved
  page.$('w-fast').value = '16:58-17:05';
  await answerRelease(page, '10:00', '30');
  assert.deepEqual(Object.fromEntries(Object.keys(typed).map(id => [id, page.$(id).value])), typed);
  assert.deepEqual(scheduleShows(page), ['30', '09:58-10:05', '']);
  assert.equal(page.puts[0].body.restaurants[1].name, "Marrowby's"); // and nothing of it was saved
  await page.$('s-save').onclick();
  const saved = page.puts[1].body.restaurants[1];
  assert.deepEqual([saved.name, saved.partySizes, saved.daysAhead], ["Marrowby's Pier", [2, 4], 30]);
  assert.deepEqual(saved.schedule, { fastWindows: [{ start: '09:58', end: '10:05' }], fastOffsetsDays: [], fastIntervalSec: { min: 20, max: 25 }, slow: { from: '08:00', to: '23:00', everyMin: 5 } });
});

test('what is typed in the two fields and not saved stays through a change of another control, and goes with the panel', async () => {
  const page = await pastedPage();
  Object.assign(page.$('n-time'), { value: '10:00' });
  Object.assign(page.$('n-days'), { value: '30' });
  await page.$('m-hold').onclick();
  assert.deepEqual([page.puts.length, questionShows(page)], [1, ['10:00', '30']]);
  assert.match(questionLine(page), /^The bot doesn't know when/); // it was not saved, and the line does not say so
  page.$('panel-close').onclick();
  await answer(page, false);
  await openFor(page, "Marrowby's");
  assert.deepEqual([questionShows(page), page.puts.length], [['', ''], 1]);
});

const press = (page, id, key = 'Enter', more = {}) => page.$(id).onkeydown({ key, isComposing: false, preventDefault() {}, ...more });
test('Enter in a field of the panel or of Settings presses the button that saves it, once for each press', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  const saves = async (id, more) => { const n = page.tries.length; await press(page, id, 'Enter', more); return page.tries.length - n; };
  const x = () => page.puts.at(-1).body.restaurants[0];
  page.$('s-party').value = '4';
  assert.deepEqual([await saves('s-party', { repeat: true }), await saves('s-party', { isComposing: true }), await saves('s-party'), x().partySizes], [0, 0, 1, [4]]);
  dayBoxes(page)[4].checked = true;
  Object.assign(page.$('w-tfrom'), { value: '18:00' });
  Object.assign(page.$('w-tto'), { value: '21:00' });
  const first = press(page, 'w-tto'); // pressed again before the bot has answered, it is the same line
  assert.deepEqual([await saves('w-tto'), await first.then(() => page.puts.length), x().wants.length], [0, 2, EIGHTYSIX.wants.length + 1]);
  chooseType(page, 'exclude');
  page.$('r-from').value = '2027-01-02';
  assert.deepEqual([await saves('r-from'), x().rules.map(r => r.dateFrom)], [1, ['2027-01-02']]);
  page.$('s-pref').value = '20:00';
  assert.deepEqual([await saves('s-pref'), x().preferredTime], [1, '20:00']);
  page.$('panel-close').onclick();
  page.$('settings-open').onclick();
  page.$('p-from').value = '2026-12-22T10:00';
  assert.deepEqual([await saves('p-from'), page.puts.at(-1).body.pauses.map(p => [p.from, p.to])], [1, [['2026-12-22T10:00', null]]]);
  page.$('tz').value = 'Asia/Tokyo';
  assert.deepEqual([await saves('tz'), page.puts.at(-1).body.timeZone], [1, 'Asia/Tokyo']);
});

// A double click on Save sent the same save twice. The bot refused the second one as made from an older copy, and the page said that
// the rules had changed meanwhile, which was not so.
test('a save pressed twice is one save, and nothing is said to have changed meanwhile', async () => {
  const typed = { 'party-save': ['s-party', '4'], 's-save': ['s-pref', '20:00'], 'tz-save': ['tz', 'Asia/Tokyo'] };
  for (const [button, [field, value]] of Object.entries(typed)) {
    for (const slow of [false, true]) { // slow: the bot has not answered the first press yet
      const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
      if (button === 'tz-save') page.$('settings-open').onclick(); else await openFor(page, 'The Eighty Six');
      page.$(field).value = value;
      let answers = () => {};
      if (slow) page.live.putWaits = new Promise(resolve => { answers = resolve; });
      const first = page.$(button).onclick();
      if (slow) await settle();
      const second = page.$(button).onclick();
      answers();
      await Promise.all([first, second]);
      assert.deepEqual([page.tries.length, page.puts.length, page.alerts, page.$('tz-note').hidden], [1, 1, [], true], `${button}, slow: ${slow}`);
    }
  }
});

// Between the bot's answer to a save and the page's next read of the rules, any other save was refused as well.
test('a save made before the page has read the rules again is taken', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  let reads;
  page.live.rulesWait = new Promise(resolve => { reads = resolve; });
  page.$('s-party').value = '4';
  const first = page.$('party-save').onclick();
  await settle();
  assert.equal(page.puts.length, 1);
  page.$('s-party').value = '6';
  const second = page.$('party-save').onclick();
  await settle();
  assert.deepEqual([page.tries.length, page.puts.length, page.puts.at(-1).body.restaurants[0].partySizes, page.alerts], [2, 2, [6], []]);
  reads();
  await Promise.all([first, second]);
  assert.deepEqual([page.$('s-party').value, page.alerts], ['6', []]);
});

// How many people come decides which tables a person hears of, and its Save stood at the end of the panel, far below the field.
const partyNote = page => (page.$('party-missing').hidden ? null : page.$('party-missing').textContent);
test('the party sizes have a Save of their own, take what people write, and say what is wrong beside the field', async () => {
  const page = await runPage(listOf({ ...EIGHTYSIX, partySizes: [2, 4] }), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  assert.equal(page.$('s-party').value, '2, 4');
  page.$('w-fast').value = '09:58-10:05'; // typed further down and not saved
  page.$('s-party').value = '4 to 6';
  await page.$('party-save').onclick();
  const { partySize, partySizes, ...rest } = page.puts[0].body.restaurants[0];
  assert.deepEqual([partySize, partySizes, rest.schedule], [4, [4, 5, 6], EIGHTYSIX.schedule]);
  assert.deepEqual([page.$('s-party').value, page.$('w-fast').value, page.$('toast').textContent],
    ['4, 5, 6', '09:58-10:05', 'The bot now looks for a table for 4, 5 or 6 people at The Eighty Six.']);
  page.$('s-party').value = 'two';
  for (const button of ['party-save', 's-save']) {
    page.doc.activeElement = null;
    await page.$(button).onclick();
    assert.deepEqual([partyNote(page), page.doc.activeElement === page.$('s-party'), page.tries.length],
      ['Enter how many people come, from 1 to 8. For more than one size, put a comma between them, such as 2, 4.', true, 1], button);
    page.$('s-party').oninput();
    assert.equal(partyNote(page), null);
  }
  assert.deepEqual(page.alerts, []);
});

// Picked days that nobody added went with the panel, and the person waited for the wrong tables.
const unsavedAsk = page => (page.$('dialog').hidden ? null : textOf(page.$('dialog-text')));
const closes = async page => { page.$('panel-close').onclick(); await settle(); };
const FILL = {
  'w-add': [page => { dayBoxes(page)[4].checked = true; }, "The days and times you picked for The Eighty Six aren't saved yet."],
  'r-add': [page => { chooseType(page, 'exclude'); page.$('r-from').value = '2027-01-02'; }, "The rule you filled in for The Eighty Six isn't saved yet."],
  's-save': [page => { page.$('s-pref').value = '20:00'; }, "Your changes to the settings of The Eighty Six aren't saved yet."],
  'party-save': [page => { page.$('s-party').value = '4'; }, "The party size you entered for The Eighty Six isn't saved yet."],
};
test('Save in the question of a closing panel waits for the same save on its way, and the panel closes', async () => {
  for (const [button, [enter]] of Object.entries(FILL).filter(([b]) => ['s-save', 'party-save'].includes(b))) {
    const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
    await openFor(page, 'The Eighty Six');
    enter(page);
    let answers;
    page.live.putWaits = new Promise(resolve => { answers = resolve; });
    const pressed = page.$(button).onclick();
    await settle();
    await closes(page);
    page.$('dialog-yes').onclick();
    await settle();
    assert.deepEqual([page.tries.length, page.$('panel').hidden], [1, false], button);
    answers();
    await pressed;
    await settle();
    assert.deepEqual([page.tries.length, page.$('panel').hidden, page.alerts], [1, true, []], button);
  }
});

test('a panel in which something was entered and not saved asks before it closes, and saves it on the way out', async () => {
  for (const [button, [enter, what]] of Object.entries(FILL)) {
    const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
    await openFor(page, 'The Eighty Six');
    enter(page);
    await closes(page);
    assert.deepEqual([unsavedAsk(page), page.$('dialog-yes').textContent, page.$('dialog-no').textContent, page.doc.activeElement === page.$('dialog-yes')],
      [`${what} Save before you close?`, 'Save', "Don't save", true], button);
    page.doc.onkeydown({ key: 'Escape' }); // back to the panel, with all that was entered
    await settle();
    assert.deepEqual([unsavedAsk(page), page.$('panel').hidden, page.tries.length], [null, false, 0], button);
    page.$('panel').onclick({ target: page.$('panel') }); // beside the panel
    await answer(page, true);
    assert.deepEqual([page.$('panel').hidden, page.puts.length], [true, 1], button);
    await openFor(page, 'The Eighty Six');
    await closes(page); // nothing is left to save
    assert.deepEqual([unsavedAsk(page), page.$('panel').hidden], [null, true], button);
    await openFor(page, 'The Eighty Six');
    enter(page);
    page.doc.onkeydown({ key: 'Escape' });
    await answer(page, false);
    assert.deepEqual([page.$('panel').hidden, page.puts.length], [true, 1], button);
  }
  const page = await pastedPage();
  page.$('n-time').value = '10:00';
  await closes(page);
  assert.equal(unsavedAsk(page), "The time when new tables come out at Marrowby's isn't saved yet. Save before you close?");
  await answer(page, true); // the number of days is missing: the panel stays and says so
  assert.deepEqual([page.$('panel').hidden, questionNote(page) !== null, page.tries.length], [false, true, 0]);
});

test('what cannot be saved at closing keeps the panel open, and several things are saved one after the other', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  for (const [enter] of Object.values(FILL)) enter(page);
  await closes(page);
  assert.equal(unsavedAsk(page), "Some of what you entered here isn't saved yet. Save before you close?");
  await answer(page, true);
  const x = page.puts.at(-1).body.restaurants[0];
  assert.deepEqual([page.$('panel').hidden, page.puts.length, x.partySizes, x.preferredTime, x.wants.length, x.rules.length],
    [true, 3, [4], '20:00', EIGHTYSIX.wants.length + 1, EIGHTYSIX.rules.length + 1]); // Save settings takes the party size with it
  await openFor(page, 'The Eighty Six');
  page.$('w-tfrom').value = '18:00'; // and no day
  await closes(page);
  await answer(page, true);
  assert.deepEqual([page.$('panel').hidden, wantsAsk(page)], [false, 'Pick at least one day, then press Add.']);
  dayBoxes(page)[4].checked = true;
  page.$('w-tto').value = '21:00';
  page.live.putReply = () => [500, { error: 'Could not write rules.json' }];
  await closes(page);
  await answer(page, true);
  assert.deepEqual([page.$('panel').hidden, page.alerts.length, page.$('w-tfrom').value], [false, 1, '18:00']);
});

test('a type that was chosen for a rule counts as entered, and one that was taken back does not', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  chooseType(page, 'auto');
  await closes(page);
  assert.equal(unsavedAsk(page), "The rule you filled in for The Eighty Six isn't saved yet. Save before you close?");
  page.doc.onkeydown({ key: 'Escape' });
  await settle();
  chooseType(page, '');
  await closes(page);
  assert.deepEqual([unsavedAsk(page), page.$('panel').hidden], [null, true]);
});

// Saved on the way out, a rule that makes the bot book by itself asks that question all the same, and a No keeps the panel and the rule.
test('a rule that books by itself still asks for a yes when it is saved at closing', async () => {
  const page = await runPage(listOf({ ...EIGHTYSIX, linkOnly: false, testMode: false, rules: [] }), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  chooseType(page, 'auto');
  page.$('r-from').value = '2027-01-02';
  for (const yes of [false, true]) {
    await closes(page);
    await answer(page, true);
    const question = unsavedAsk(page);
    assert.ok(question !== null && !question.endsWith('Save before you close?'), `${question}`);
    assert.equal(page.puts.length, 0);
    await answer(page, yes);
    assert.deepEqual([unsavedAsk(page), page.$('panel').hidden, page.puts.length, page.$('r-from').value], [null, yes, yes ? 1 : 0, yes ? '' : '2027-01-02']);
  }
});

test('a panel that was opened for another restaurant while the first one was being saved stays open', async () => {
  const page = await runPage(TWO(), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  page.$('s-party').value = '4';
  await closes(page);
  const written = later();
  page.live.putWaits = written.wait;
  await answer(page, true);
  await openFor(page, 'Carbone');
  await written.go();
  await settle();
  assert.deepEqual([page.$('panel').hidden, textOf(page.$('panel-title')), page.puts.length], [false, 'Carbone', 1]);
});

test('Settings asks too, for a pause or a time zone that was entered and not saved', async () => {
  const page = await runPage(baseRules(), { now: TODAY });
  const shut = async () => { page.$('settings-close').onclick(); await settle(); };
  page.$('settings-open').onclick();
  await shut();
  assert.deepEqual([unsavedAsk(page), page.$('settings').hidden], [null, true]);
  page.$('settings-open').onclick();
  page.$('p-from').value = '2026-12-22T10:00';
  await shut();
  assert.equal(unsavedAsk(page), "The pause you filled in isn't saved yet. Save before you close?");
  await answer(page, true);
  assert.deepEqual([page.$('settings').hidden, page.puts[0].body.pauses.map(p => p.from)], [true, ['2026-12-22T10:00']]);
  page.$('settings-open').onclick();
  page.$('tz').value = 'Asia/Tokyo';
  page.doc.onkeydown({ key: 'Escape' });
  await settle();
  assert.equal(unsavedAsk(page), "The time zone you entered isn't saved yet. Save before you close?");
  await answer(page, false);
  assert.deepEqual([page.$('settings').hidden, page.puts.length], [true, 1]);
  page.$('settings-open').onclick();
  assert.equal(page.$('tz').value, 'America/New_York');
});

const pauseNote = page => (page.$('p-missing').hidden ? null : page.$('p-missing').textContent);
test('a pause without a start, or that ends before it starts, is asked about beside its form', async () => {
  const page = await runPage(baseRules(), { now: TODAY });
  page.$('settings-open').onclick();
  const add = async (from, to) => {
    Object.assign(page.$('p-from'), { value: from });
    Object.assign(page.$('p-to'), { value: to });
    await page.$('p-add').onclick();
    return pauseNote(page);
  };
  assert.equal(await add('', '2026-12-22T10:00'), 'Enter when the pause starts, then press Add.');
  assert.equal(await add('2026-12-22T10:00', '2026-12-22T10:00'), 'The pause ends before it starts. Change one of the two, then press Add.');
  page.$('p-to').validity = { badInput: true };
  assert.equal(await add('2026-12-22T10:00', ''), 'One field is only half filled in. Finish it or clear it, then press Add.');
  page.$('p-to').validity = { badInput: false };
  assert.deepEqual([page.tries, page.alerts], [[], []]);
  assert.equal(await add('2026-12-22T10:00', '2026-12-22T12:00'), null);
  assert.deepEqual(page.puts[0].body.pauses.map(p => [p.from, p.to, p.source]), [['2026-12-22T10:00', '2026-12-22T12:00', 'dashboard']]);
  assert.deepEqual([page.$('p-from').value, page.$('p-to').value, page.$('toast').textContent], ['', '', 'The pause is saved.']); // a second press adds none
});

// 6 PM to midnight: 12:00 AM is the first minute of a day, so the bot refused it as an end before the start.
test('an evening can end at midnight, among the wanted times and in a rule', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  const times = (ids, from, to) => { page.$(ids[0]).value = from; page.$(ids[1]).value = to; };
  const last = key => { const y = page.puts.at(-1).body.restaurants[0][key].at(-1); return [y.timeFrom, y.timeTo]; };
  for (const [from, to, saved] of [['18:00', '00:00', ['18:00', '23:59']], ['00:00', '00:00', ['00:00', '00:00']]]) {
    dayBoxes(page)[4].checked = true;
    times(['w-tfrom', 'w-tto'], from, to);
    await page.$('w-add').onclick();
    assert.deepEqual(last('wants'), saved);
    chooseType(page, 'exclude');
    page.$('r-from').value = '2027-01-02';
    times(['r-tfrom', 'r-tto'], from, to);
    await page.$('r-add').onclick();
    assert.deepEqual(last('rules'), saved);
  }
  assert.equal(page.alerts.length, 0);
});

// To hold a table the bot needs the login, and without one it does not even check. A person who chose that mode heard nothing more.
test('a mode that needs a login says in the panel that the bot does not check without one', async () => {
  const note = page => (page.$('mode-login').hidden ? null : textOf(page.$('mode-login')));
  const HOLD = { ...PRESETS.carbone, linkOnly: false, rules: [] };
  const status = more => [st('carbone', more)];
  const says = async (x, more) => {
    const page = await runPage(listOf(x), { now: TODAY, status: status(more) });
    await openFor(page, 'Carbone');
    return note(page);
  };
  const RESY = "This mode needs your Resy login. Until you log in, the bot doesn't check Carbone and sends no links. Go to the regular window of the bot's Chrome, not the incognito one, type resy.com into the address bar and log in. Links only needs no login.";
  assert.equal(await says(HOLD, { phase: 'logged_out' }), RESY);
  assert.equal(await says(HOLD, {}), null);
  assert.equal(await says({ ...HOLD, linkOnly: true }, { watchingLoggedOut: true }), null);
  assert.equal(await says({ ...HOLD, enabled: false }, { phase: 'logged_out' }), null);
  // At once when the mode is chosen, and gone with the login.
  const page = await runPage(listOf({ ...HOLD, linkOnly: true }), { now: TODAY, status: status({ watchingLoggedOut: true }) });
  await openFor(page, 'Carbone');
  await page.$('m-hold').onclick();
  assert.equal(note(page), RESY);
  page.live.status = status({});
  await page.every(5000);
  assert.equal(note(page), null);
});
test('Enter in either field of the question presses its Save', async () => {
  for (const id of ['n-time', 'n-days']) {
    const page = await pastedPage();
    page.$('n-time').value = '10:00';
    page.$('n-days').value = '30';
    page.$(id).focus();
    await press(page, id, 'Tab');
    await press(page, id, 'Enter', { isComposing: true }); // it ends a composition
    assert.deepEqual(page.tries, []);
    await press(page, id);
    assert.deepEqual(page.puts.map(p => p.body.restaurants[1]), [boardModule.withRelease(PASTED, '10:00', 30)], id);
    assert.match(questionLine(page), /^Saved\. Once you switch it on in the list, the bot/);
    assert.equal(page.doc.activeElement, page.$(id));
    page.$('n-days').value = '300';
    await press(page, id);
    assert.equal(questionNote(page), 'The bot can look at most 45 days ahead.');
  }
});

// The question can be filled in and left, and the big button at the end of the panel pressed: that said Saved, and the bot had no
// release (2026-12-22).
test('Save settings saves what is typed in the question too, in one write', async () => {
  const page = await pastedPage();
  page.$('n-time').value = '10:00';
  page.$('n-days').value = '30';
  page.$('s-party').value = '2,4';
  await page.$('s-save').onclick();
  assert.deepEqual(page.puts.map(p => p.body.restaurants[1]), [boardModule.withRelease({ ...PASTED, partySizes: [2, 4] }, '10:00', 30)]);
  assert.deepEqual([questionShows(page), scheduleShows(page)], [['10:00', '30'], ['30', '09:58-10:05', '']]);
  assert.match(questionLine(page), /^Once you switch it on in the list, the bot checks often around 10:00 AM/);
  assert.deepEqual([page.$('toast').textContent, page.alerts], ['Saved', []]);
  // Only one of the two changed, on DoorDash with its date to check.
  const oresh = await runPage(listOf(fromCatalog(catalogEntry('oresh'))), { now: TODAY });
  await openFor(oresh, "Or'esh");
  oresh.$('n-days').value = '14';
  await oresh.$('s-save').onclick();
  assert.deepEqual(oresh.puts[0].body.restaurants, [boardModule.withRelease(fromCatalog(catalogEntry('oresh')), '10:00', 14)]);
  assert.deepEqual(scheduleShows(oresh), ['14', '09:58-10:10', '14']);
});

test('when a field that the question fills was changed as well, that one counts, and the question shows what was saved', async () => {
  const changed = { 'Fast watching': ['w-fast', '16:58-17:05', ['17:00', '14']], 'Days ahead': ['s-days', '21', ['', '']] };
  for (const [what, [id, value, shows]] of Object.entries(changed)) {
    const page = await pastedPage();
    page.$('n-time').value = '10:00';
    page.$('n-days').value = '30';
    page.$(id).value = value;
    await page.$('s-save').onclick();
    const { daysAhead, schedule } = page.puts[0].body.restaurants[1];
    assert.deepEqual([page.puts.length, daysAhead, schedule.fastWindows.length], [1, id === 's-days' ? 21 : 14, id === 'w-fast' ? 1 : 0], what);
    assert.deepEqual([questionShows(page), page.$(id).value], [shows, value], what);
    // The question was not saved, and the note does not let it pass for saved.
    assert.equal(page.$('toast').textContent, `Saved, except for what you entered under "When new tables come out", because you also changed ${what} further down. Enter it there again and press its Save button.`);
  }
  const oresh = await runPage(listOf(fromCatalog(catalogEntry('oresh'))), { now: TODAY });
  await openFor(oresh, "Or'esh");
  oresh.$('n-days').value = '14';
  oresh.$('w-off').value = '5';
  await oresh.$('s-save').onclick();
  assert.deepEqual([oresh.puts[0].body.restaurants[0].schedule.fastOffsetsDays, oresh.puts[0].body.restaurants[0].daysAhead, questionShows(oresh)], [[5], 7, ['10:00', '5']]);
  assert.match(oresh.$('toast').textContent, /because you also changed Dates to check further down\./);
  // It names the fields that counted in its place, and says nothing of it where nothing was entered there.
  const all = await pastedPage();
  Object.assign(all.$('n-time'), { value: '10:00' });
  for (const [id, value] of [['n-days', '30'], ['s-days', '21'], ['w-fast', '16:58-17:05']]) all.$(id).value = value;
  await all.$('s-save').onclick();
  assert.match(all.$('toast').textContent, /because you also changed Days ahead and Fast watching further down\./);
  for (const [id, value] of [['s-days', '28'], ['w-fast', '09:58-10:05']]) all.$(id).value = value;
  await all.$('s-save').onclick();
  assert.equal(all.$('toast').textContent, 'Saved');
  // Also when what was typed there comes to the same as before: the question does not go on showing what was not saved.
  const same = await pastedPage();
  same.$('n-time').value = '10:00';
  same.$('n-days').value = '30';
  same.$('s-days').value = '014';
  await same.$('s-save').onclick();
  assert.deepEqual([same.puts[0].body.restaurants[1].daysAhead, questionShows(same)], [14, ['', '']]);
  // Changed to the very number that the question has, there is nothing to choose between: both are saved.
  const page = await pastedPage();
  page.$('n-time').value = '10:00';
  page.$('n-days').value = '30';
  page.$('s-days').value = '30';
  await page.$('s-save').onclick();
  assert.deepEqual(page.puts[0].body.restaurants[1], boardModule.withRelease({ ...PASTED, partySizes: [2] }, '10:00', 30));
  assert.equal(page.$('toast').textContent, 'Saved');
});

test('an answer to Save settings that comes late leaves alone what is typed for another restaurant by then', async () => {
  const page = await runPage(listOf(PASTED, fromCatalog(catalogEntry('oresh'))), { now: TODAY });
  await openFor(page, "Marrowby's");
  const answer = later();
  page.live.putWaits = answer.wait;
  page.$('n-time').value = '10:00';
  page.$('n-days').value = '30';
  const saving = page.$('s-save').onclick();
  await settle();
  page.$('panel-close').onclick();
  await openFor(page, "Or'esh");
  page.$('n-days').value = '21';
  await answer.go();
  await saving;
  await settle();
  assert.deepEqual([page.puts.map(x => x.body.restaurants[0].daysAhead), questionShows(page), page.$('toast').textContent], [[30], ['10:00', '21'], 'Saved']);
});

test('Save settings saves nothing while the question cannot be saved, says why under it and goes there', async () => {
  const cases = [['half a time', '', '30', 'n-time', 'Enter the whole time, such as 10:00 AM.'], ['no number', '10:00', '', 'n-days', 'Enter the days ahead as a whole number, such as 30.'],
    ['300 days', '10:00', '300', 'n-days', 'The bot can look at most 45 days ahead.']];
  for (const [what, time, days, field, words] of cases) {
    const page = await pastedPage();
    page.$('n-time').value = time;
    page.$('n-days').value = days;
    page.$('s-party').value = '2,4';
    page.$('s-save').focus();
    await page.$('s-save').onclick();
    assert.deepEqual([page.tries, page.alerts, questionNote(page), questionShows(page), page.$('s-party').value], [[], [], words, [time, days], '2,4'], what);
    assert.equal(page.doc.activeElement, page.$(field), what);
    page.$('n-time').value = '10:00';
    page.$('n-days').value = '30';
    await page.$('s-save').onclick();
    assert.deepEqual([page.puts[0].body.restaurants[1].partySizes, page.puts[0].body.restaurants[1].daysAhead, questionNote(page)], [[2, 4], 30, null], what);
  }
  // Half a time and nothing else: the field reads as empty, as it was, and only the browser knows better.
  const half = await pastedPage();
  half.$('n-time').validity = { badInput: true };
  await half.$('s-save').onclick();
  assert.deepEqual([half.tries, questionNote(half)], [[], 'Enter the whole time, such as 10:00 AM.']);
  // The fields further down count when they were changed, whatever stands in the question.
  const page = await pastedPage();
  page.$('n-days').value = '300';
  page.$('w-fast').value = '16:58-17:05';
  await page.$('s-save').onclick();
  assert.deepEqual([page.puts.length, questionShows(page), questionNote(page)], [1, ['17:00', '14'], null]);
});

test('what cannot be saved is said under the two fields, and nothing is sent', async () => {
  const page = await pastedPage();
  for (const [time, days, words] of [['', '30', 'Enter the whole time, such as 10:00 AM.'], ['10:00', '', 'Enter the days ahead as a whole number, such as 30.'], ['10:00', '300', 'The bot can look at most 45 days ahead.']]) {
    await answerRelease(page, time, days);
    assert.equal(questionNote(page), words);
    assert.deepEqual(questionShows(page), [time, days]);
  }
  assert.deepEqual([page.tries, page.alerts], [[], []]);
  await answerRelease(page, '10:00', '30');
  assert.deepEqual([page.puts.length, questionNote(page)], [1, null]);
  // The words of one restaurant do not follow to another one.
  await answerRelease(page, '10:00', '46');
  page.$('panel-close').onclick();
  await openFor(page, 'The Eighty Six');
  assert.equal(questionNote(page), null);
});

test("the bot's own refusal shows there too: the limit that restaurants with the same release share, and a restart", async () => {
  const others = ['carbone', 'torrisi', 'lilia'].map(id => fromCatalog(catalogEntry(id), { enabled: true, partySizes: [2, 4] }));
  const page = await runPage(listOf({ ...PASTED, enabled: true, partySizes: [2, 4] }, ...others), { now: TODAY });
  await openFor(page, "Marrowby's");
  page.live.putReply = body => { const v = validateRules(body); return v.ok ? null : [400, { errors: v.errors }]; };
  await answerRelease(page, '10:00', '30');
  assert.equal(questionNote(page), "Marrowby's, Carbone, Torrisi and Lilia put out new tables at about the same time. To watch them all from 9:58 AM on, the bot would have to check Resy 40 times a minute, and the limit is 30. Switch one of them off, or choose fewer party sizes.");
  assert.deepEqual([page.puts, page.alerts, questionShows(page)], [[], [], ['10:00', '30']]);
  await answerRelease(page, '11:00', '30');
  assert.deepEqual([page.puts.length, questionNote(page)], [1, null]);
  page.live.putReply = () => [403, { error: 'bad token' }];
  await page.$('n-save').onclick();
  assert.equal(questionNote(page), 'The bot restarted since this page was opened. Reload the page, then try again.');
  // A bot that is stopped says nothing itself, and the browser only "Failed to fetch".
  page.live.putReply = () => { throw new TypeError('Failed to fetch'); };
  await answerRelease(page, '12:00', '30');
  const stopped = "The bot isn't answering, so this isn't saved yet. Save it again once the bot runs.";
  assert.deepEqual([questionNote(page), questionShows(page)], [stopped, ['12:00', '30']]);
  await page.$('s-save').onclick();
  assert.deepEqual(page.alerts, [`Could not save:\n${stopped}`]);
});

test('another number that is saved while the last one is still under way is saved after it', async () => {
  for (const [when, hold] of [['the rules are read back', 'rulesWait'], ['the bot writes', 'putWaits']]) {
    const page = await pastedPage();
    const answer = later();
    page.live[hold] = answer.wait;
    const first = answerRelease(page, '10:00', '31');
    await settle();
    const second = answerRelease(page, '10:00', '28');
    await settle();
    assert.equal(page.tries.length, 1, when);
    await answer.go();
    await Promise.all([first, second]);
    await settle();
    assert.deepEqual([page.tries.map(x => x.rev), page.puts.map(x => x.body.restaurants[1].daysAhead)], [['rev0', 'rev1'], [31, 28]], when);
    assert.deepEqual([questionShows(page), page.alerts], [['10:00', '28'], []], when);
    assert.match(questionLine(page), /^Saved\. .* tables for Mon, Jan 18 come out\.$/, when);
  }
  // The same once more, while the rules are read back: there is nothing to save, and the line goes on saying that it is saved.
  const same = await pastedPage();
  const read = later();
  same.live.rulesWait = read.wait;
  const pressed = answerRelease(same, '10:00', '30');
  await settle();
  assert.match(questionLine(same), /^Saved\. /);
  const again = same.$('n-save').onclick();
  await read.go();
  await Promise.all([pressed, again]);
  await settle();
  assert.equal(same.puts.length, 1);
  assert.match(questionLine(same), /^Saved\. .* tables for Wed, Jan 20 come out\.$/);
  // A restaurant that was removed elsewhere meanwhile has nothing left to save.
  const gone = await pastedPage();
  const removed = later();
  gone.live.rulesWait = removed.wait;
  const both = [answerRelease(gone, '10:00', '31')];
  await settle();
  both.push(answerRelease(gone, '10:00', '28'));
  gone.live.mutate = r => { r.restaurants = r.restaurants.filter(x => x.id !== PASTED.id); };
  await removed.go();
  await Promise.all(both);
  await settle();
  assert.deepEqual([gone.tries.length, gone.alerts], [1, []]);
  // Pressed for one restaurant, it is saved there, and says nothing in the panel of another one that is open by then.
  const page = await pastedPage();
  const answer = later();
  page.live.rulesWait = answer.wait;
  const all = [answerRelease(page, '10:00', '31'), answerRelease(page, '10:00', '28')];
  await settle();
  page.$('panel-close').onclick();
  await openFor(page, 'The Eighty Six');
  await answer.go();
  await Promise.all(all);
  assert.deepEqual([page.puts.map(x => x.body.restaurants[1].daysAhead), page.puts.every(x => x.body.restaurants[0].daysAhead === 14)], [[31, 28], true]);
  assert.match(questionLine(page), /^The Eighty Six puts out new tables/);
});

test('a second tap while it is being saved sends nothing, and the button keeps the focus', async () => {
  const page = await pastedPage();
  const answer = later();
  page.live.putWaits = answer.wait;
  await answerRelease(page, '10:00', '300');
  page.$('n-save').focus();
  const first = answerRelease(page, '10:00', '30');
  assert.equal(questionNote(page), null); // what the last try came to is no answer to this one
  const second = page.$('n-save').onclick();
  await settle();
  assert.equal(page.$('n-save').disabled, false); // a browser takes the focus from a button that is disabled
  await answer.go();
  await Promise.all([first, second]);
  assert.deepEqual([page.tries.length, questionNote(page), page.alerts], [1, null, []]);
  const next = page.$('n-save').onclick(); // and the next one saves again
  assert.equal(page.$('n-saved').textContent, ''); // said once more, so that it is heard once more
  await next;
  assert.deepEqual([page.tries.length, page.$('n-saved').textContent], [2, 'Saved. ']);
});

test('a restaurant with one release shows it in the two fields, and one with three has a sentence and no fields', async () => {
  const once = fromCatalog(catalogEntry('eightysix'), { enabled: true });
  const thrice = { ...once, schedule: { ...once.schedule, fastWindows: [['08:58', '09:05'], ['16:58', '17:05'], ['23:58', '00:05']].map(([start, end]) => ({ start, end })), fastOffsetsDays: [0, 14] } };
  const page = await runPage(listOf(thrice, fromCatalog(catalogEntry('oresh'), { enabled: true }), PRESETS.carbone), { now: TODAY });
  await openFor(page, "Or'esh");
  assert.deepEqual([page.$('n-ask').hidden, questionShows(page)], [false, ['10:00', '7']]);
  assert.equal(questionLine(page), 'The bot checks often around 10:00 AM (9:58 to 10:10 AM), when tables for Mon, Dec 28 come out.');
  page.$('panel-close').onclick();
  await openFor(page, 'The Eighty Six');
  assert.deepEqual([page.$('n-ask').hidden, questionShows(page)], [true, ['', '']]);
  assert.equal(questionLine(page), 'The Eighty Six puts out new tables at 9:00 AM, 5:00 PM and 12:00 AM, 14 days ahead. You can change that under Watching schedule.');
  page.$('panel-close').onclick();
  await openFor(page, 'Carbone');
  assert.equal(page.$('n-ask').hidden, true);
  assert.equal(questionLine(page), 'Carbone puts out new tables between 9:58 AM and 10:05 AM and between 11:50 AM and 12:02 PM, 31 days ahead. You can change that under Watching schedule.');
});

test('the line follows the switch at once, and the clock of the bot', async () => {
  const page = await pastedPage(boardModule.withRelease(PASTED, '10:00', 30));
  const line = () => questionLine(page);
  assert.match(line(), /^Once you switch it on in the list, the bot checks often/);
  const chip = chipsOf(page).find(c => byClass(c, 'name').textContent === "Marrowby's");
  await byClass(chip, 'sw').onclick();
  assert.equal(line(), 'The bot checks often around 10:00 AM (9:58 to 10:05 AM), when tables for Wed, Jan 20 come out.');
  page.live.now = Date.parse('2026-12-21T15:05:00Z'); // 10:05 in New York: today's minutes are over
  await page.every(1000);
  assert.equal(line(), 'The bot checks often around 10:00 AM (9:58 to 10:05 AM), when tables for Thu, Jan 21 come out.');
  const tokyo = await pastedPage(boardModule.withRelease(PASTED, '10:00', 30), { zone: 'Asia/Tokyo', city: 'Tokyo' }); // the 22nd there, 00:00
  assert.match(questionLine(tokyo), /when tables for Thu, Jan 21 come out\.$/);
});

test('saving it leaves the answers of a waiting ticket awake', async () => {
  for (const narrow of [false, true]) {
    const page = await pastedPage({ enabled: true }, { narrow, status: [held()] });
    await awake(page);
    const [ticket] = ticketsOf(page);
    const waits = () => page.timeouts.filter(t => t.ms === 1000).length;
    const before = waits();
    await answerRelease(page, '10:00', '30');
    await seconds(page, 2);
    assert.equal(byClass(rowsOf(page)[1], 'num').textContent, '10:00 AM'); // the list under it did change
    assert.deepEqual([answering(ticket), waits()], [true, before]);
  }
});

test('in the list a restaurant without a release time says Not set, in words that a translator may take', async () => {
  const page = await runPage(listOf({ ...PASTED, enabled: true }, EIGHTYSIX), { now: TODAY });
  const drops = i => ['num', 'sub'].map(c => byClass(byClass(rowsOf(page)[i], 'drops'), c));
  const shown = i => drops(i).map(n => n.textContent);
  const marked = i => drops(i)[0].attrs.translate;
  assert.deepEqual([shown(0), marked(0)], [['Not set', 'checked every 10 min'], 'yes']);
  assert.deepEqual([shown(1), marked(1)], [['5:00 PM', '14 days ahead'], 'no']);
  await openFor(page, "Marrowby's");
  await answerRelease(page, '12:00', '30');
  assert.deepEqual([shown(0), marked(0)], [['12:00 PM', '30 days ahead'], 'no']);
});

// The line under each name: the restaurant's cuisine and neighborhood, its own from the rules, or the built-in list's
// from the board's answer.
const aboutIn = n => { const x = allByClass(n, 'about'); assert.ok(x.length <= 1); return x.length ? textOf(x[0]) : null; };
const shownText = (page, id) => (page.$(id).hidden ? null : page.$(id).textContent);
const kids = n => n.children.map(c => c.className);
const withAbout = (x, about, extra = {}) => ({ ...structuredClone(x), about, ...extra });

test("the line under a name is the restaurant's own text, else the board's, and an own empty one shows nothing", async () => {
  const cases = [['Own · Text', 'Board · Text', 'Own · Text'], ['', 'Board · Text', null], [undefined, 'Board · Text', 'Board · Text'],
    [undefined, undefined, null], ['  ', undefined, null], ['<b>Pizza</b> · Nolita', undefined, '<b>Pizza</b> · Nolita']];
  for (const [own, listed, wanted] of cases) {
    const label = JSON.stringify([own, listed]);
    const x = own === undefined ? EIGHTYSIX : withAbout(EIGHTYSIX, own);
    const off = { ...structuredClone(PRESETS.carbone), enabled: false, ...(own === undefined ? {} : { about: own }) };
    const board = BOARD({ nextDrop: DROP('eightysix', 'The Eighty Six', '2026-12-21T22:00:00Z'), ...(listed === undefined ? {} : { about: { eightysix: listed, carbone: listed } }) });
    const page = await runPage(listOf(x, off), { now: TODAY, board, status: [held()] });
    const who = byClass(rowsOf(page)[0], 'who');
    assert.equal(aboutIn(who), wanted, label);
    assert.deepEqual(kids(who), wanted ? ['name', 'about', 'sub'] : ['name', 'sub'], label);
    assert.equal(shownText(page, 'drop-about'), wanted, label);
    const [chip] = chipsOf(page);
    assert.equal(aboutIn(chip), wanted, label);
    assert.deepEqual(kids(chip), wanted ? ['chip-who', 'sw mini'] : ['name', 'sw mini'], label);
    assert.equal(chip.className, wanted ? 'chip two' : 'chip', label);
    const paper = byClass(ticketsOf(page)[0], 'paper');
    assert.equal(aboutIn(paper), wanted, label);
    assert.deepEqual(kids(paper).slice(0, wanted ? 3 : 2), wanted ? ['ticket-name m', 'about', 'ticket-top'] : ['ticket-name m', 'ticket-top'], label);
    await openFor(page, 'The Eighty Six');
    assert.equal(shownText(page, 'panel-about'), wanted, label);
    assert.equal(page.$('s-about').value, wanted ?? '', label);
  }
  assert.match(html, /<h1 id="drop-name">[^<]*<\/h1>\s*<div id="drop-about" class="about" hidden><\/div>\s*<div id="countdown"/);
  assert.match(html, /<h2 id="panel-title"[^>]*>[^<]*<\/h2><div id="panel-about" class="about" hidden><\/div><div id="panel-sub"/);
  assert.match(html, /<input id="s-name"><\/label>\s*<label class="field">Cuisine and neighborhood <input id="s-about"><\/label>/);
});

test('the Add list shows the line under each name, and nothing where there is none', async () => {
  const [a, b, c] = catalogView({ restaurants: [] }).restaurants;
  const page = await runPage(baseRules(), { catalog: { restaurants: [{ ...a, about: 'Steakhouse · West Village' }, { ...b, about: '' }, { ...c, about: undefined }] } });
  await page.$('add-open').onclick();
  const rows = page.$('catalog').children;
  assert.deepEqual(rows.map(aboutIn), ['Steakhouse · West Village', null, null]);
  assert.deepEqual(rows.map(r => kids(r.children[0])), [['cat-name', 'about', 'sub'], ['cat-name', 'sub'], ['cat-name', 'sub']]);
});

test("a click on a chip's second line opens its panel too", async () => {
  const page = await runPage(listOf(EIGHTYSIX, withAbout(PRESETS.carbone, 'Italian · Greenwich Village', { enabled: false })), { now: TODAY });
  const who = byClass(chipsOf(page)[0], 'chip-who');
  tap(byClass(who, 'about'), who);
  await settle();
  assert.equal(page.$('panel').hidden, false);
  assert.equal(page.$('panel-title').textContent, 'Carbone');
});

test('above 760px only the front ticket has the line, and a raised one gains it; at 760px every ticket has it', async () => {
  const board = BOARD({ about: { eightysix: 'Steakhouse', carbone: 'Italian' } });
  const status = [held(), asked('carbone', 'h2', '2026-10-20T12:00:00Z')];
  const page = await runPage(baseRules(), { board, status });
  assert.deepEqual(ticketsOf(page).map(aboutIn), ['Steakhouse', null]);
  ticketsOf(page)[1].onclick({});
  await settle();
  assert.deepEqual(ticketNames(page), ['Carbone', 'The Eighty Six']);
  assert.deepEqual(ticketsOf(page).map(aboutIn), ['Italian', null]);
  const small = await runPage(baseRules(), { board, status, narrow: true });
  assert.deepEqual(ticketsOf(small).map(aboutIn), ['Steakhouse', 'Italian']);
});

test("a board's answer that brings the line puts it everywhere at once, and the ticket's answers wait their second", async () => {
  for (const narrow of [false, true]) {
    const nextDrop = DROP('eightysix', 'The Eighty Six', '2026-12-21T22:00:00Z');
    const page = await runPage(listOf(EIGHTYSIX, { ...PRESETS.carbone, enabled: false }), { now: TODAY, narrow, board: BOARD({ nextDrop }), status: [held()] });
    await openFor(page, 'The Eighty Six');
    await awake(page);
    page.live.board = BOARD({ nextDrop, about: { eightysix: 'Steakhouse · West Village', carbone: 'Italian · Greenwich Village' } });
    await page.every(60000);
    assert.equal(aboutIn(rowsOf(page)[0]), 'Steakhouse · West Village');
    assert.ok(hasClass(rowsOf(page)[0], 'sel')); // the row drawn again keeps the open panel's mark
    assert.equal(aboutIn(chipsOf(page)[0]), 'Italian · Greenwich Village');
    assert.equal(shownText(page, 'drop-about'), 'Steakhouse · West Village');
    assert.equal(shownText(page, 'panel-about'), 'Steakhouse · West Village');
    assert.equal(page.$('s-about').value, 'Steakhouse · West Village');
    const [ticket] = ticketsOf(page);
    assert.equal(aboutIn(ticket), 'Steakhouse · West Village');
    assert.ok(asleep(ticket));
    await buttonsIn(ticket)[0].onclick();
    assert.deepEqual(page.posts, []);
    await awake(page);
    assert.ok(answering(ticket));
    const [row] = rowsOf(page);
    const [chip] = chipsOf(page);
    await page.poll(); // nothing changed: nothing is drawn again and nothing waits
    assert.deepEqual([rowsOf(page)[0] === row, chipsOf(page)[0] === chip, ticketsOf(page)[0] === ticket], [true, true, true]);
    assert.ok(answering(ticket));
  }
});

test('Cuisine and neighborhood saves only when it changed, and an emptied field takes the line away', async () => {
  const board = BOARD({ about: { eightysix: 'Steakhouse · West Village' } });
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY, board });
  await openFor(page, 'The Eighty Six');
  await page.$('s-save').onclick();
  assert.equal('about' in page.puts[0].body.restaurants[0], false); // the built-in list's text is not copied into the rules
  page.$('s-about').value = '  Steakhouse · West Village ';
  await page.$('s-save').onclick();
  assert.equal('about' in page.puts[1].body.restaurants[0], false);
  page.$('s-about').value = ' Chophouse · West Village ';
  await page.$('s-save').onclick();
  assert.equal(page.puts[2].body.restaurants[0].about, 'Chophouse · West Village');
  assert.equal(aboutIn(rowsOf(page)[0]), 'Chophouse · West Village');
  assert.equal(shownText(page, 'panel-about'), 'Chophouse · West Village');
  await page.$('s-save').onclick();
  assert.equal(page.puts[3].body.restaurants[0].about, 'Chophouse · West Village'); // unchanged, and kept
  page.$('s-about').value = '';
  await page.$('s-save').onclick();
  assert.equal(page.puts[4].body.restaurants[0].about, '');
  assert.equal(aboutIn(rowsOf(page)[0]), null);
  assert.equal(shownText(page, 'panel-about'), null);
  // Too long: the bot's own words, and what was typed stays.
  const words = 'about must be one line of at most 60 characters';
  page.live.putReply = body => (body.restaurants[0].about?.length > 60 ? [400, { errors: [words] }] : null);
  page.$('s-about').value = 'x'.repeat(61);
  await page.$('s-save').onclick();
  assert.equal(page.puts.length, 5);
  assert.deepEqual(page.alerts, [`Could not save:\n${words}`]);
  assert.equal(page.$('s-about').value, 'x'.repeat(61));
});

test('Cuisine and neighborhood keeps what is typed, and the board never fills over it or the fields beside it', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { now: TODAY });
  await openFor(page, 'The Eighty Six');
  page.$('s-party').value = '2,4';
  page.live.board = BOARD({ about: { eightysix: 'Steakhouse' } });
  await page.every(60000);
  assert.deepEqual([page.$('s-about').value, page.$('s-party').value], ['Steakhouse', '2,4']);
  page.$('s-about').value = 'Chophouse';
  page.live.board = BOARD({ about: { eightysix: 'Steakhouse · West Village' } });
  await page.every(60000);
  await page.$('m-links').onclick();
  assert.deepEqual([page.$('s-about').value, page.$('s-party').value], ['Chophouse', '2,4']);
  // Changed elsewhere: the save is refused and the field shows what is saved now, as Name does.
  page.live.conflict = rules => { rules.restaurants[0].about = 'Grill · Chelsea'; };
  await page.$('s-save').onclick();
  assert.equal(page.$('s-about').value, 'Grill · Chelsea');
  page.$('panel-close').onclick();
  await openFor(page, 'The Eighty Six');
  assert.equal(page.$('s-about').value, 'Grill · Chelsea');
});

test('the line under a name has its size in each place', () => {
  const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
  const has = (sel, body) => assert.ok(css.includes(`\n${sel} { ${body} }`), `${sel} { ${body} }`);
  assert.match(css, /--soft: #ddd0c2;/);
  has('.about', 'color: var(--soft); letter-spacing: -0.1px; overflow-wrap: anywhere;');
  has('.who .about', 'margin-top: 3px; font-size: 15px; line-height: 1.3;');
  has('.who .about + .sub', 'margin-top: 4px; font-size: 12.5px;');
  has('#drop-about', 'margin-top: 8px; font-size: 20px; letter-spacing: -0.2px; line-height: 1.3;');
  has('.ticket .about', 'margin: -3px 0 10px; color: var(--paper-muted); font-size: 14px; line-height: 1.3;');
  has('.chip.two', 'padding: 7px 2px 8px 18px; border-radius: 22px;');
  has('.chip .about', 'margin-top: 1px; color: var(--muted); font-size: 12.5px; line-height: 1.3;');
  has('#panel-about', 'margin-top: 4px; font-size: 16px; line-height: 1.3;');
  has('.cat-row .about', 'margin-top: 2px; font-size: 14px; line-height: 1.3;');
  const small = /@media \(max-width: 760px\) \{([^@]*?)\n\}/.exec(html)?.[1] ?? '';
  assert.match(small, /#drop-about \{ font-size: 17px; \}/);
  assert.match(small, /\.chip \{ width: 100%; justify-content: space-between; \}/);
});

// Added back, a restaurant can have a link in the log of the last day before the bot has a status for it (10 seconds at most).
test('a ticket is headed by the name the rules give while its restaurant has no status yet', async () => {
  const events = [{ at: '2026-12-21T14:40:00Z', kind: 'slot_alert', restaurant: 'oresh', slot: { date: '2026-12-26', time: '19:30', partySize: 2 } }];
  const page = await runPage(listOf(EIGHTYSIX, { ...PRESETS.oresh, enabled: false }), { now: Date.parse('2026-12-21T15:00:00Z'), events, status: [st('eightysix')] });
  assert.deepEqual(ticketNames(page), ["Or'esh"]);
  // The status names it from then on, as in the ticker.
  page.live.status.push(st('oresh', { name: "Or'esh Grill", enabled: false, phase: 'disabled' }));
  await page.every(5000);
  assert.deepEqual(ticketNames(page), ["Or'esh Grill"]);
});

// What stands above the tickets moves them when it changes, so a tap on Skip could book a table.
test('whatever changes above the tickets puts their answers to sleep at that moment, for a second', async () => {
  const now = Date.parse('2026-12-21T15:00:00Z');
  const drop = (name, at = '2026-12-21T22:00:00Z', about = 'Italian') => BOARD({ nextDrop: DROP('carbone', name, at), about: { carbone: about } });
  const changes = [
    ['a longer name', async page => { page.live.board = drop('Ambassadors Clubhouse'); await page.every(60000); }],
    ['its line', async page => { page.live.board = drop('Carbone', undefined, 'Italian · Greenwich Village'); await page.every(60000); }],
    ['its sentence', async page => { page.live.board = drop('Carbone', '2026-12-22T22:00:00Z'); await page.every(60000); }],
    ['no next drop', async page => { page.live.board = BOARD({ nextDrop: null }); await page.every(60000); }],
    ['the offline line', async page => { page.live.statusFails = true; page.live.now += 15_000; await page.every(5000); }],
    ['the offline line, by the clock', async page => { page.live.now += 15_000; await page.every(1000); }],
    ['the count', async page => { page.live.conflict = r => { r.restaurants[0].enabled = false; }; await byClass(rowsOf(page)[0], 'sw').onclick(); }],
    // By the board alone, which a status that says so has asked for: no other answer comes with it.
    ['Resume', async page => { page.live.board = { ...drop('Carbone'), pause: { until: null } }; page.live.status = page.live.status.map(s => ({ ...s, pause: PAUSED })); await page.every(5000); }],
    ['Pause all, by the clock', async page => { page.live.now += 1000; await page.every(1000); }, { until: '2026-12-21T15:00:02.000Z' }],
  ];
  for (const narrow of [false, true]) for (const [what, change, pause = null] of changes) {
    const page = await runPage(listOf(EIGHTYSIX, PRESETS.carbone), { now, narrow, board: { ...drop('Carbone'), pause }, status: [held(), st('carbone')] });
    await awake(page);
    const [ticket] = ticketsOf(page);
    assert.ok(answering(ticket), what);
    // The countdown runs above them all the time: its digits move nothing.
    page.live.now += 1000;
    await page.every(1000);
    assert.ok(answering(ticket), what);
    // At the moment the text changes, before anything else runs.
    const button = buttonsIn(ticket)[0];
    const at = [];
    const watch = (id, prop) => {
      const e = page.$(id); let v = e[prop];
      Object.defineProperty(e, prop, { configurable: true, get: () => v, set(x) { if (x !== v) { v = x; queueMicrotask(() => at.push(button.inert)); } } });
    };
    for (const id of ['drop-name', 'drop-about', 'offline', 'pause-all', 'watch-count']) watch(id, 'textContent');
    await change(page);
    assert.ok(at.every(Boolean), `${what}: asleep in the same task`);
    if (what !== 'its sentence') assert.ok(at.length, what);
    assert.equal(ticketsOf(page)[0], ticket, what); // not drawn again: the same buttons went to sleep
    assert.ok(asleep(ticket), what);
    await buttonsIn(ticket)[0].onclick();
    assert.deepEqual(page.posts, [], what);
    await awake(page);
    assert.ok(answering(ticket), what);
    await page.every(1000);
    assert.ok(answering(ticket), what); // and nothing starts a second wait
  }
});

// A browser that translates the page puts other words in place of the page's (Chrome offers it to a reader of another language).
// The page read some of its words back to decide what to do: under a translation the pause menu shut by itself, a click while
// paused added another pause, and texts were written over the translation every second. It decides from values of its own now,
// and names and times are marked, so that a translator leaves them alone ("Carbone" is Italian for coal).
const DECEMBER = '2026-12-21T15:00:00Z';
// A page that shows something everywhere: rows and chips, a ticket of each kind, the ticker, the next drop, and an error.
const NAMED = { eightysix: 'Zebra Nine', carbone: 'Zebra Ten', oresh: 'Zebra Eleven', lilia: 'Zebra Twelve', humm: 'Zebra Thirteen' };
const everywhere = () => {
  const rule = { ...autoRule('r1'), timeFrom: '19:00', timeTo: '20:00' };
  const named = (x, more = {}) => ({ ...structuredClone(x), name: NAMED[x.id], about: 'Italian · SoHo', wants: [{ days: ['fri'], timeFrom: '18:00', timeTo: '22:00' }], rules: [{ ...rule, id: `${x.id}-r` }], ...more });
  const slot = { date: '2026-12-26', time: '19:30', partySize: 2 };
  const rules = { ...listOf(named(EIGHTYSIX), named(PRESETS.carbone), named(PRESETS.oresh), named(fromCatalog(catalogEntry('lilia'))), named(fromCatalog(catalogEntry('humm')))),
    pauses: [{ id: 'p9', from: '2026-12-24T18:00', to: '2026-12-25T07:00', source: 'dashboard' }] };
  const of = (id, more) => st(id, { name: NAMED[id], target: NAMED[id], lastTickAt: '2026-12-21T14:59:48Z', nextTickAt: '2026-12-21T15:10:00Z', ...more });
  const status = [
    of('eightysix', { phase: 'holding', testMode: false, awaiting: { holdId: 'h1', slot, deadline: '2026-12-21T15:04:00Z', choices: ['confirm', 'manual', 'cancel'] } }),
    of('carbone', { handoffs: [{ holdId: 'h2', slot, at: '2026-12-21T12:00:00Z' }], lastError: 'Table search failed (HTTP 500)', lastErrorAt: '2026-12-21T14:30:00Z', lastOkAt: '2026-12-21T14:20:00Z' }),
    of('oresh', { phase: 'booked', booked: { at: '2026-12-19T15:00:00Z', slot, reservationId: null, via: 'confirm' } }),
    of('lilia', { enabled: false, phase: 'disabled' }), of('humm', { enabled: false, phase: 'disabled' }),
  ];
  const events = [{ at: '2026-12-21T14:40:00Z', kind: 'slot_alert', restaurant: 'eightysix', slot: { ...slot, time: '20:45' } }, { at: '2026-12-21T14:41:00Z', kind: 'booking_uncertain', restaurant: 'carbone', slot }];
  const board = BOARD({ nextDrop: DROP('carbone', NAMED.carbone, '2026-12-21T22:00:00Z'), week: [{ date: '2026-12-20', count: 4 }] });
  return { rules, opts: { translated: true, now: Date.parse(DECEMBER), status, events, board, report: { ticks: 12, appearances: 3, byHour: { '09': 3 }, byOffset: { 7: 3 } } } };
};
// Seconds of the page's clock pass, with the polls that come due.
const seconds = async (page, n) => { for (let i = 1; i <= n; i++) { page.live.now += 1000; await page.every(1000); if (i % 5 === 0) await page.every(5000); } };

test('the page never reads its words back from the document', () => {
  assert.deepEqual([...script.matchAll(/.*\.textContent(?!\s*=[^=]).*|.*\b(?:innerText|innerHTML|outerText|nodeValue)\b.*/g)].map(m => m[0].trim()), []);
});

test('on a page the browser translates, the pause menu stays open, a choice pauses, and the next click resumes', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { translated: true, now: Date.parse(DECEMBER), status: [st('eightysix')] });
  const shown = () => [page.$('pause-all').textContent, page.$('pause-menu').hidden, page.$('pause-all').attrs['aria-expanded']];
  page.$('pause-all').onclick();
  await seconds(page, 6);
  assert.deepEqual(shown(), ['«Pause all»', false, 'true']);
  await page.$('pause-1h').onclick();
  await seconds(page, 6);
  assert.deepEqual(shown(), ['«Resume»', true, 'false']);
  await page.$('pause-all').onclick();
  await seconds(page, 6);
  assert.deepEqual(shown(), ['«Pause all»', true, 'false']);
  assert.deepEqual(page.posts, [{ path: '/api/pause', body: { kind: '1h' } }, { path: '/api/resume', body: {} }]);
});

test('on a translated page the answers wake after their second and stay awake, and sleep again only for a change of the page', async () => {
  for (const narrow of [false, true]) {
    const { rules, opts } = everywhere();
    const page = await runPage(rules, { ...opts, narrow });
    const takers = () => (narrow ? ticketsOf(page).filter(t => buttonsIn(t).length) : ticketsOf(page).slice(0, 1));
    assert.ok(takers().every(asleep));
    await awake(page);
    for (let i = 0; i < 12; i++) {
      await seconds(page, 1);
      if (i % 5 === 0) await page.every(5000);
      assert.ok(takers().every(answering), `second ${i + 1}, narrow ${narrow}`);
    }
    await page.every(60000);
    assert.ok(takers().every(answering), `after the board, narrow ${narrow}`);
    page.live.board = { ...page.live.board, pause: { until: null } }; // the button above them says Resume now
    await page.every(60000);
    assert.ok(takers().every(asleep));
    await awake(page);
    await seconds(page, 6);
    assert.ok(takers().every(answering));
    await buttonsIn(ticketsOf(page)[0])[0].onclick();
    assert.deepEqual(page.posts, [{ path: '/api/decide', body: { holdId: 'h1', decision: 'confirm' } }]);
  }
});

// A ticket that came or went behind the front one had the whole pile drawn again: under a translation the front ticket fell back to
// the page's own words until the translator had followed, and its answers, awake all the while, moved by up to 19 px.
test('a ticket keeps its element while it shows the same, whatever comes and goes behind it, so a translation of it stays', async () => {
  const places = page => ticketsOf(page).map(t => /\bpos-(\d)/.exec(t.className)[1]).join('');
  const prints = n => n.className.split(' ').includes('print');
  for (const translated of [false, true]) {
    const { rules, opts } = everywhere();
    const page = await runPage(rules, { ...opts, translated });
    await awake(page);
    const before = [ticketsOf(page).length, ticketNames(page)];
    const [front, second] = ticketsOf(page);
    const stay = () => [ticketsOf(page)[0] === front, ticketsOf(page)[1] === second, front.entered, second.entered];
    const STAY = [true, true, 1, 1]; // nor were they taken out and put in again, which would print them again
    const watched = page.watched();
    page.live.answerWaits = later().wait; // a tap whose answer is still on its way
    buttonsIn(front)[0].onclick();
    const from = page.swaps.length;
    page.live.events = [...opts.events, { at: '2026-12-21T14:55:00Z', kind: 'slot_alert', restaurant: 'oresh', slot: { date: '2026-12-27', time: '18:15', partySize: 2 } }];
    await page.every(60000);
    assert.notDeepEqual([ticketsOf(page).length, ticketNames(page)], before); // one has come
    assert.deepEqual([stay(), places(page)], [STAY, '0123'], `translated: ${translated}`);
    assert.ok(answering(front));
    assert.ok(buttonsIn(front).every(b => b.disabled)); // no second tap on it meanwhile
    assert.deepEqual(page.swaps.slice(from).filter(t => ['Held for you', 'Book it for me', 'Did you book it?'].includes(t)), []);
    // It goes again.
    page.live.events = opts.events;
    await page.every(60000);
    assert.deepEqual([[ticketsOf(page).length, ticketNames(page)], stay(), places(page)], [before, STAY, '0123'.slice(0, before[0])]);
    assert.equal(page.watched(), watched); // and nothing that is gone is watched any more
    assert.ok(answering(front));
    // What it shows itself changes: it is drawn again, without printing again, and waits. The one behind it stays where it is.
    const change = async more => {
      page.live.status = page.live.status.map(x => (x.id === 'eightysix' ? { ...x, ...more(x) } : x));
      await page.every(5000);
      return ticketsOf(page)[0];
    };
    const renamed = await change(() => ({ name: 'Zebra Nine Grill' }));
    assert.deepEqual([renamed === front, prints(front), prints(renamed), asleep(renamed)], [false, true, false, true]);
    assert.deepEqual([ticketsOf(page)[1] === second, second.entered, places(page)], [true, 1, '0123'.slice(0, before[0])]);
    const fewer = await change(x => ({ awaiting: { ...x.awaiting, choices: ['confirm', 'cancel'] } }));
    assert.deepEqual([fewer === renamed, buttonsIn(renamed).length, buttonsIn(fewer).length], [false, 3, 2]);
  }
});

// The rule behind the others. The page knows what it writes itself, but a translator writes when it has the words, a window is
// resized, a font comes late. A translation that lands after the answers are awake, and takes another line, would push them down
// by 17 px, and a press on the upper edge of Skip would book the table.
const takersOf = (page, narrow) => (narrow ? ticketsOf(page).filter(t => buttonsIn(t).length) : ticketsOf(page).slice(0, 1));
test('whatever moves the answers puts them to sleep before the next press can reach them, for a second', async () => {
  for (const narrow of [false, true]) {
    let low = 0; // how much lower than at first the answers stand
    const heights = new Map(); // of the boxes that have grown
    const { rules, opts } = everywhere();
    const page = await runPage(rules, { ...opts, translated: false, narrow,
      start: { layout: e => [20, /^t-/.test(e.className) ? 200 + low : 0, 300, heights.get(e) ?? 100] } });
    const takers = () => takersOf(page, narrow);
    const wake = async () => {
      await awake(page);
      assert.ok(takers().every(answering));
    };
    await page.frame();
    await wake();
    // Words in the document that the page did not write: told before the next task, so no press falls between.
    low += 17;
    page.$('drop-line').append({ text: ' So erfahren Sie es zuerst.' });
    await null;
    assert.ok(takers().every(asleep), 'words');
    await wake();
    // The layout alone, with no word changed: told before the page is painted. Each box that an answer's place depends on.
    const [first] = takers();
    const boxes = { page: page.$('page'), header: page.$('board-header'), 'offline line': page.$('offline'), 'first line': page.$('drop-text'), tickets: page.$('tickets'), ticket: first, answer: buttonsIn(first)[0] };
    for (const [what, box] of Object.entries(boxes)) {
      low += 17;
      heights.set(box, 117);
      await page.frame();
      assert.ok(takers().every(asleep), `${what}, narrow ${narrow}`);
      await wake();
    }
    // An answer that grows, or stands further to the side, is under another pointer too.
    for (const what of ['wider', 'aside']) {
      const [x, y, w, h] = page.live.layout(buttonsIn(first)[0]);
      page.live.layout = e => (/^t-/.test(e.className) ? (what === 'wider' ? [x, y, w + 9, h] : [x - 9, y, w, h]) : [0, 0, 300, 100]);
      page.$('drop-line').append({ text: '.' });
      await null;
      assert.ok(takers().every(asleep), what);
      await wake();
    }
  }
});

test('answers that move while they wait have their whole second from that moment', async () => {
  let low = 0;
  const { rules, opts } = everywhere();
  const page = await runPage(rules, { ...opts, translated: false, start: { layout: e => [20, /^t-/.test(e.className) ? 200 + low : 0, 300, 100] } });
  const [front] = ticketsOf(page);
  const [first] = page.timeouts.filter(t => t.ms === 1000 && !t.cleared); // the second of the first drawing
  low += 17;
  page.$('drop-line').append({ text: ' So erfahren Sie es zuerst.' });
  await null;
  first.cleared = true;
  first.fn();
  await settle();
  assert.ok(asleep(front));
  await awake(page);
  assert.ok(answering(front));
  // A ticket drawn again during such a wait waits as well, though nothing about it is another table or stands elsewhere.
  low += 17;
  page.$('drop-line').append({ text: ' Und als Erste.' });
  await null;
  page.live.status[0].awaiting.choices.push('one the page does not know');
  await page.every(5000);
  assert.notEqual(ticketsOf(page)[0], front);
  assert.ok(asleep(ticketsOf(page)[0]));
  await awake(page);
  assert.ok(answering(ticketsOf(page)[0]));
});

test('what does not move the answers leaves them awake, also when it never stops', async () => {
  for (const narrow of [false, true]) {
    let n = 0; // everything but the answers moves and grows, all the time
    const still = new Set();
    const { rules, opts } = everywhere();
    const page = await runPage(rules, { ...opts, translated: false, narrow, start: { layout: e => (still.has(e) ? [20, 200, 300, 44] : [n, n, 300 + n, 100 + n]) } });
    for (const t of takersOf(page, narrow)) for (const b of buttonsIn(t)) still.add(b);
    await seconds(page, 1);
    await page.frame();
    await awake(page);
    const waits = page.timeouts.filter(t => t.ms === 1000).length;
    for (let i = 1; i <= 60; i++) {
      n += 7;
      await seconds(page, 1); // the clock, the countdown, the time left on a ticket, the ages of the checks
      if (i % 5 === 0) await page.every(5000);
      await page.frame();
      assert.ok(takersOf(page, narrow).every(answering), `second ${i}, narrow ${narrow}`);
    }
    assert.equal(page.timeouts.filter(t => t.ms === 1000).length, waits);
  }
});

test('on a translated page the offline line comes once and goes, and the answers wait a second each time, no longer', async () => {
  const { rules, opts } = everywhere();
  const page = await runPage(rules, opts);
  const [front] = ticketsOf(page);
  await awake(page);
  page.live.statusFails = true;
  await seconds(page, 20);
  assert.equal(page.$('offline').hidden, false);
  assert.equal(page.$('offline').textContent, `«${offlineLine(0, 15_000)}»`);
  assert.ok(asleep(front)); // the line pushed it down
  await awake(page);
  const waits = page.timeouts.filter(t => t.ms === 1000).length;
  await seconds(page, 10);
  assert.ok(answering(front));
  assert.equal(page.timeouts.filter(t => t.ms === 1000).length, waits); // it was not written again, so nothing waits again
  page.live.statusFails = false;
  await seconds(page, 5);
  assert.equal(page.$('offline').hidden, true);
  assert.ok(asleep(front));
  await awake(page);
  await seconds(page, 5);
  assert.ok(answering(front));
});

test('the page writes only what has changed, so a translation stays as it is', async () => {
  const { rules, opts } = everywhere();
  const page = await runPage(rules, opts);
  await openFor(page, NAMED.carbone); // with the panel's status box
  await seconds(page, 5);
  const before = page.swaps.length;
  await seconds(page, 15); // clocks, countdowns and ages run on
  assert.deepEqual(page.swaps.slice(before), []);
  await page.every(60000); // and a minute's answers that say the same
  assert.deepEqual(page.swaps.slice(before), []);
  assert.match(page.$('clock').textContent, /^10:00:2\d AM$/); // not that the clock stands still
});

test('no name of a restaurant and no time ever reaches a translator', async () => {
  const names = Object.values(NAMED);
  const kept = text => names.some(n => text.includes(n)) || /\d:\d\d/.test(text) || /\d+ (s|min|h) ago/.test(text);
  const { rules, opts } = everywhere();
  const catalog = { restaurants: catalogView({ restaurants: [] }).restaurants.slice(0, 2).map((r, i) => ({ ...r, name: `Zebra ${20 + i}`, listed: null })) };
  names.push('Zebra 20', 'Zebra 21', 'Zebra 30', 'Zebra 31');
  const answers = [[200, { choices: [{ storeId: HERON, name: 'Zebra 30' }, { storeId: QUILLFISH, name: 'Zebra 31' }] }], [201, { ok: true, restaurant: { ...fromCatalog(catalogEntry('tatiana')), name: 'Zebra 31' } }]];
  const page = await runPage(rules, { ...opts, catalog, addReply: () => answers.shift() });
  await seconds(page, 6);
  // The questions, and what the page says afterwards.
  await openFor(page, NAMED.lilia);
  await askedBy(page, () => page.$('s-remove').onclick(), false);
  page.live.deleteReply = [409, { reason: 'pending', errors: [`${NAMED.lilia} has a table waiting for your answer.`] }];
  await askedBy(page, () => page.$('s-remove').onclick(), true);
  await askedBy(page, () => page.$('m-hold').onclick(), true);
  page.$('s-test').checked = false;
  await askedBy(page, () => page.$('s-test').onchange(), true);
  page.live.deleteReply = null;
  page.live.status = page.live.status.filter(s => !['lilia', 'humm'].includes(s.id)); // the bot has no status of these two yet
  await page.every(5000);
  await askedBy(page, () => page.$('s-remove').onclick(), true);
  assert.equal(page.$('toast').textContent, `${NAMED.lilia}« was removed from the list.»`);
  await byClass(chipsOf(page)[0], 'sw').onclick();
  // The sheet: the list, a choice, and a restaurant added.
  await page.$('add-open').onclick();
  page.$('add-link').value = 'https://www.doordash.com/reservations/r/quillfishny';
  await page.$('add-go').onclick();
  await settle();
  await page.$('add-choices').children[1].onclick();
  await settle();
  // A removal elsewhere while its panel is open.
  page.$('add-close').onclick();
  await openFor(page, NAMED.humm);
  page.live.mutate = r => { r.restaurants = r.restaurants.filter(x => x.id !== 'humm'); };
  await page.$('pause-inf').onclick();
  await seconds(page, 6);
  // What the page says of a new rule, of a change made elsewhere, and of a pause over the next drop.
  await openFor(page, NAMED.oresh);
  await askedBy(page, () => page.$('b-reset').onclick(), false);
  await page.$('m-links').onclick();
  page.$('r-type').value = 'auto';
  page.$('r-from').value = '2026-12-24';
  await page.$('r-add').onclick();
  await settle();
  assert.equal(page.$('toast').textContent, `«The rule is saved. It starts to work when you switch »${NAMED.oresh}« to Book under my rule.»`);
  page.live.conflict = r => { r.restaurants.find(x => x.id === 'oresh').daysAhead = 5; };
  await page.$('s-save').onclick();
  await settle();
  assert.equal(page.$('toast').textContent, `${NAMED.oresh}« was changed somewhere else, so this panel now shows the new settings.»`);
  page.$('panel-close').onclick();
  page.live.board = { ...page.live.board, pause: { until: '2026-12-22T12:00:00Z' }, nextDrop: { ...page.live.board.nextDrop, pause: { until: '2026-12-22T12:00:00Z' } } };
  await page.every(60000);
  assert.match(page.$('drop-line').textContent, /^Zebra Ten« is next on Resy at »5:00 PM«, but the bot is paused until Tue Dec 22 at »7:00 AM«/);
  assert.ok(page.swaps.length > 60, `the translator took ${page.swaps.length} texts`);
  assert.deepEqual([...new Set(page.swaps.filter(kept))], []);
  // The marks are where the names are: each is shown whole, in an element of its own.
  const shownIn = (n, out = []) => { for (const c of n.children ?? []) { if (c.text !== undefined) { if (n.attrs.translate === 'no') out.push(c.text); } else shownIn(c, out); } return out; };
  const marked = [...page.els.values()].flatMap(e => shownIn(e));
  for (const name of [NAMED.eightysix, NAMED.carbone, NAMED.oresh, 'Zebra 20', 'Zebra 31']) assert.ok(marked.includes(name), name);
});

test('a booking leaves the pile when its date has passed on the clock of the bot, and its row keeps it', async () => {
  const booked = { at: '2026-12-14T17:00:00Z', slot: { date: '2026-12-21', time: '18:00', partySize: 2 }, reservationId: null, via: 'confirm' };
  const now = Date.parse('2026-12-22T03:00:00Z'); // the 21st, 22:00 in New York; the 22nd in Tokyo
  const opts = { now, status: [st('eightysix', { phase: 'booked', booked })] };
  const page = await runPage(baseRules(), opts);
  assert.deepEqual(ticketNames(page), ['The Eighty Six']);
  page.live.now = Date.parse('2026-12-22T05:00:01Z'); // past midnight in New York
  await page.every(1000);
  assert.deepEqual(ticketNames(page), []);
  assert.match(textOf(rowsOf(page)[0]), /Booked/);
  assert.deepEqual(ticketNames(await runPage(baseRules(), { ...opts, zone: 'Asia/Tokyo' })), []);
});

// Test mode is worth a warning color where the bot would hold or book. With links only it changes nothing.
test('test mode is told in the color of a warning only where the bot would hold or book', async () => {
  const page = await runPage(listOf(EIGHTYSIX, PRESETS.carbone), { now: TODAY, status: [st('eightysix'), st('carbone', { linkOnly: true })] });
  for (const [name, warns] of [['The Eighty Six', true], ['Carbone', false]]) {
    await openFor(page, name);
    const pill = allByClass(page.$('status'), 'pill').find(n => n.textContent === 'Test mode on');
    assert.equal(pill.classList.contains('warn'), warns, name);
    page.$('panel-close').onclick();
  }
});

// The name stands at the top of the panel already.
test("the panel's status says how the restaurant stands, without its name once more", async () => {
  const page = await runPage(listOf(EIGHTYSIX, PRESETS.carbone), { now: TODAY, status: [st('eightysix'), st('carbone', { testMode: false })] });
  for (const [name, pills] of [['The Eighty Six', ['Watching', 'Test mode on']], ['Carbone', ['Watching', 'Live mode']]]) {
    await openFor(page, name);
    assert.deepEqual(page.$('status').children[0].children.map(textOf), pills);
    assert.ok(!textOf(page.$('status')).includes(name), name);
    page.$('panel-close').onclick();
  }
});

// A restaurant added a moment ago, one added back included, has no status until the bot's roster has given it a loop (10
// seconds at most). Its panel showed the first restaurant's status until then: added back, it could look booked.
test('the panel of a restaurant the bot has no status for yet shows none, never that of another one', async () => {
  const booked = { at: '2026-12-19T15:00:00Z', slot: { date: '2026-12-26', time: '19:00', partySize: 2 }, reservationId: null, via: 'confirm' };
  const page = await runPage(listOf(EIGHTYSIX, { ...PRESETS.oresh, enabled: false }), { now: TODAY, status: [st('eightysix', { phase: 'booked', booked })] });
  const pills = () => allByClass(page.$('status'), 'pill').map(x => x.textContent);
  await openFor(page, "Or'esh");
  assert.deepEqual([pills(), page.$('status').textContent], [[], '-']);
  page.live.status.push(st('oresh', { enabled: false, phase: 'disabled' }));
  await page.every(5000);
  assert.deepEqual(pills(), ['Off', 'Test mode on']);
});

// A restaurant removed elsewhere (the chat, the extension) while its panel is open: the panel closes instead of showing
// another restaurant's settings under the same controls.
test('a panel whose restaurant is removed elsewhere closes', async () => {
  const page = await runPage(listOf(EIGHTYSIX, { ...PRESETS.oresh, enabled: false }));
  await openFor(page, "Or'esh");
  page.live.conflict = rules => { rules.restaurants.pop(); };
  page.$('r-type').value = 'exclude';
  page.$('r-from').value = '2099-01-01';
  await page.$('r-add').onclick();
  assert.equal(page.$('panel').hidden, true);
  assert.equal(page.$('page').inert, false);
  assert.ok(page.alerts.at(-1).includes(msg.rulesChanged(['telegram'])));
});

// A pause or resume answer reads the rules again, with their new revision. When it lands while a panel is open (the
// pause was sent just before the panel opened), the panel follows what changed elsewhere, so Save settings never writes
// the panel's old values with the new revision: that was the one way past the 409 check. What is typed stays when only
// the pauses changed.
test('a pause answer that lands while a panel is open refreshes it, so Save settings keeps a change made elsewhere', async () => {
  const page = await runPage(listOf(EIGHTYSIX, { ...PRESETS.oresh, enabled: false }), { now: TODAY });
  await openFor(page, "Or'esh");
  assert.equal(page.$('w-fast').value, '09:58-10:10');
  page.$('s-days').value = '21'; // typed, not saved yet
  page.live.mutate = rules => { rules.pauses.push({ id: 'p9', from: '2026-12-21T10:00', to: '2026-12-21T11:00', source: 'dashboard' }); };
  await page.$('pause-1h').onclick();
  assert.equal(page.$('s-days').value, '21'); // only the pauses changed
  page.live.mutate = rules => { rules.restaurants[1].schedule.fastWindows = [{ start: '16:58', end: '17:05' }]; }; // the chat's change
  await page.$('pause-inf').onclick();
  assert.equal(page.$('w-fast').value, '16:58-17:05');
  page.$('s-party').value = '4';
  await page.$('s-save').onclick();
  assert.equal(page.puts.length, 1);
  const oresh = page.puts[0].body.restaurants.find(r => r.id === 'oresh');
  assert.deepEqual(oresh.schedule.fastWindows, [{ start: '16:58', end: '17:05' }]); // not put back to 09:58-10:10
  assert.deepEqual(oresh.partySizes, [4]);
  assert.deepEqual(page.puts[0].body.pauses.map(p => p.id), ['p9']);
});

// Placed from the middle of the window, a note would have half of it at most: in a narrow window, a narrow column of four lines.
test('a note takes the width of its words, up to the window less a margin', () => {
  assert.match(html, /\n#toast \{[^}]*left: 50%;[^}]*width: max-content; max-width: min\(560px, calc\(100% - 32px\)\);[^}]*transform: translateX\(-50%\)/);
});

// Clicks would go through it: in a narrow window, one on "Paused until you resume." over a ticket would have pressed Book it for me.
test('a note takes the clicks on it until it has faded', async () => {
  const rule = name => new RegExp(`\\n${name} \\{([^}]*)\\}`).exec(html)[1];
  assert.match(rule('#toast'), /cursor: pointer; opacity: 0; pointer-events: none;.*translate: 0 18px; scale: \.9; transition: opacity \.2s;/);
  assert.equal(rule('#toast\\.show').trim(), 'opacity: 1;'); // all that ends when its time is over: it fades where it stands
  assert.match(rule('#toast\\.there'), /^ pointer-events: auto; translate: 0 0; scale: 1; transition: opacity \.2s, /);
  const page = await runPage(listOf(EIGHTYSIX));
  const note = page.$('toast');
  const says = async () => { page.$('a-again').checked = !page.$('a-again').checked; await page.$('a-again').onchange(); await settle(); };
  const is = () => ['show', 'there'].filter(c => note.classList.contains(c));
  await says();
  assert.deepEqual(is(), ['show', 'there']);
  await passes(page, 2500);
  assert.deepEqual(is(), ['there']); // it fades
  await passes(page, 250);
  assert.deepEqual(is(), []);
  // Closed by a click, it takes them for half a second, so the second click of a slow double click reaches nothing under it.
  await says();
  note.onclick();
  assert.deepEqual(is(), ['there']);
  note.onclick();
  await passes(page, 250);
  await passes(page, 2500);
  assert.deepEqual(is(), ['there']);
  await passes(page, 500);
  assert.deepEqual(is(), []);
  // A note that comes meanwhile stays its whole time, and takes its clicks.
  await says();
  note.onclick();
  await says();
  await passes(page, 500);
  assert.deepEqual(is(), ['show', 'there']);
  assert.equal(page.timeouts.filter(t => t.ms === 2500 && !t.cleared).length, 1); // nothing is left of the first one's time
});

// After an add, the note that says to open the restaurant lay over the edge of its panel, and over the line about its release.
test('a note makes room for a panel that opens, and one that comes afterwards stays', async () => {
  const page = await runPage(listOf(EIGHTYSIX, PASTED), { now: TODAY });
  const note = page.$('toast');
  const says = async () => { page.$('a-again').checked = !page.$('a-again').checked; await page.$('a-again').onchange(); await settle(); };
  const is = () => ['show', 'there'].filter(c => note.classList.contains(c));
  await says();
  assert.deepEqual(is(), ['show', 'there']);
  await openFor(page, "Marrowby's");
  assert.deepEqual(is(), ['there']); // it fades
  await passes(page, 250);
  assert.deepEqual(is(), []);
  await says();
  await openFor(page, "Marrowby's"); // it is open already
  assert.deepEqual(is(), ['show', 'there']);
  // It can also be the one that sends the person to the question. What Save comes to there stands in the panel, under it.
  await answerRelease(page, '10:00', '30');
  assert.deepEqual(is(), ['there']);
  assert.match(questionLine(page), /^Saved\. /);
});

// With the note gone, the next press, meant to click it away, reaches what was under it.
test('answers under a note wait a second once it goes or another one takes its place, and stay awake where it covered none', async () => {
  const places = [ // the note, as [x, y, width, height]; the answers of the first ticket stand at 0 to 44, those of the second at 200 to 244
    ['over the second', [40, 230, 310, 40], { narrow: true }, true],
    ['over the second, which is covered by the first', [40, 230, 310, 40], { narrow: false }, false],
    ['between the two', [40, 60, 310, 140], { narrow: true }, false],
    ['beside the second', [370, 230, 310, 40], { narrow: true }, false],
  ];
  for (const [what, note, how, over] of places) {
    const page = await runPage(listOf(EIGHTYSIX, PRESETS.carbone), { ...how, status: [held(), holding('carbone', 'h5', '2099-01-02T12:00:00Z')] });
    page.live.layout = e => (e === page.$('toast') ? note : /^t-/.test(e.className) ? [20, walk(ticketsOf(page)[1]).includes(e) ? 200 : 0, 350, 44] : [0, 0, 390, 100]);
    await page.frame();
    await awake(page);
    const takers = takersOf(page, how.narrow);
    const says = () => takers.map(t => (answering(t) ? 'awake' : asleep(t) ? 'asleep' : 'mixed'));
    const all = word => takers.map(() => word);
    const flip = async () => { page.$('a-again').checked = !page.$('a-again').checked; await page.$('a-again').onchange(); await settle(); }; // it says so, and moves nothing
    await flip();
    assert.deepEqual([page.$('toast').classList.contains('show'), says()], [true, all('awake')], what);
    await flip(); // another note in its place
    assert.deepEqual(says(), all(over ? 'asleep' : 'awake'), what);
    await awake(page);
    assert.deepEqual(says(), all('awake'), what);
    await passes(page, 2500);
    assert.deepEqual([page.$('toast').classList.contains('show'), says()], [false, all(over ? 'asleep' : 'awake')], what);
    await buttonsIn(takers.at(-1))[0].onclick();
    assert.equal(page.posts.length, over ? 0 : 1, what);
    if (over) {
      await awake(page);
      assert.deepEqual(says(), all('awake'), what);
    }
  }
});

// A long note is there for eight seconds, and nothing under it can be pressed.
test('a click on a note closes it, and the answers under it wait their second all the same', async () => {
  const page = await runPage(listOf(EIGHTYSIX), { status: [held()] });
  page.live.layout = e => (e === page.$('toast') ? [40, 20, 310, 40] : /^t-/.test(e.className) ? [20, 0, 350, 44] : [0, 0, 390, 100]);
  await page.frame();
  await awake(page);
  const [ticket] = ticketsOf(page);
  const shows = () => page.$('toast').classList.contains('show');
  const note = async () => { page.$('a-again').checked = !page.$('a-again').checked; await page.$('a-again').onchange(); await settle(); };
  await note();
  assert.deepEqual([shows(), answering(ticket)], [true, true]);
  page.$('toast').onclick();
  assert.deepEqual([shows(), asleep(ticket)], [false, true]);
  const waits = () => page.timeouts.filter(t => t.ms === 1000).length;
  const before = waits();
  page.$('toast').onclick(); // the second click of a double click, on the note that fades
  await passes(page, 2500); // when it would have gone by itself
  assert.equal(waits(), before); // neither makes the answers wait again
  await awake(page);
  assert.ok(answering(ticket));
  // The next note has its whole time.
  await note();
  assert.equal(shows(), true);
  await passes(page, 2500);
  assert.equal(shows(), false);
});

// Whatever an open panel shows of its restaurant can be changed in another tab, in a chat or by Claude. The page finds out when it
// reads the rules again, and the panel then changed under the person's hands without a word.
const CHANGED = name => `${name} was changed somewhere else, so this panel now shows the new settings.`;
const oreshPage = async () => {
  const page = await runPage(listOf(EIGHTYSIX, { ...PRESETS.oresh, enabled: false }), { now: TODAY, pauseReply: { pause: null, text: 'Paused.' } });
  await openFor(page, "Or'esh");
  return page;
};
test('a panel that shows what was changed somewhere else says why', async () => {
  const changes = [
    ['its schedule', x => { x.schedule.fastWindows = [{ start: '16:58', end: '17:05' }]; }],
    ['its wanted times', x => { x.wants = [{ days: ['fri'], timeFrom: null, timeTo: null }]; }],
    ['its rules', x => { x.rules = [autoRule('a9')]; }],
    ['its mode', x => { x.linkOnly = true; }],
    ['test mode', x => { x.testMode = true; }],
    ['its switch', x => { x.enabled = true; }],
    ['its name', x => { x.name = "Or'esh Grill"; }, "Or'esh Grill"],
  ];
  for (const [what, change, name = "Or'esh"] of changes) {
    const elsewhere = rules => change(rules.restaurants[1]);
    // Read again after a pause of this page.
    const paused = await oreshPage();
    paused.live.mutate = elsewhere;
    await paused.$('pause-inf').onclick();
    assert.equal(paused.$('toast').textContent, CHANGED(name), what);
    // After a save of this page that the bot refuses because of the change, which an alert says first: it would stand in front.
    const refused = await oreshPage();
    const toast = refused.$('toast');
    const put = toast.replaceChildren;
    toast.replaceChildren = (...nodes) => { put.apply(toast, nodes); refused.log.push(`TOAST ${toast.textContent}`); };
    refused.live.conflict = elsewhere;
    await refused.$('s-save').onclick();
    assert.equal(refused.alerts.length, 1, what);
    assert.equal(refused.log.at(-1), `TOAST ${CHANGED(name)}`, what);
    assert.ok(toast.classList.contains('show'), what);
    // After a save of this page that went through just before it.
    const saved = await oreshPage();
    saved.live.mutate = elsewhere;
    await saved.$('s-save').onclick();
    assert.equal(saved.puts.length, 1, what);
    assert.equal(saved.$('toast').textContent, CHANGED(name), what);
  }
});

test('a panel does not say so of what this page changed, nor of what it does not show', async () => {
  for (const [what, where, write] of WRITES) {
    const page = await writerPage(where);
    await write(page);
    await page.poll();
    assert.equal(page.puts.length, 1, what);
    assert.doesNotMatch(page.$('toast').textContent, /somewhere else/, what);
  }
  // Another restaurant, or the pauses.
  for (const elsewhere of [r => { r.restaurants[0].name = 'The 86'; }, r => { r.pauses.push({ id: 'p9', from: '2026-12-21T10:00', to: '2026-12-21T11:00', source: 'telegram' }); }]) {
    const page = await oreshPage();
    page.live.mutate = elsewhere;
    await page.$('pause-inf').onclick();
    assert.equal(page.$('toast').textContent, 'Paused.');
  }
  // With its panel closed.
  const closed = await oreshPage();
  closed.$('panel-close').onclick();
  closed.live.mutate = r => { r.restaurants[1].linkOnly = true; };
  await closed.$('pause-inf').onclick();
  assert.equal(closed.$('toast').textContent, 'Paused.');
  // The rules are read while a save of this page is on its way back: they hold the change already.
  const slow = await oreshPage();
  const answer = later();
  slow.live.putWaits = answer.wait;
  const save = slow.$('m-links').onclick();
  await settle();
  await slow.$('pause-inf').onclick();
  assert.equal(slow.$('toast').textContent, 'Paused.');
  assert.deepEqual(pressed(slow), ['m-links']);
  await answer.go();
  await save;
  assert.equal(slow.$('toast').textContent, "Or'esh is set to Links only.");
});

test('a pause answer after the open restaurant was removed elsewhere closes its panel, and no write lands on another restaurant', async () => {
  const page = await runPage(listOf(EIGHTYSIX, { ...PRESETS.oresh, enabled: false }), { now: TODAY });
  await openFor(page, "Or'esh");
  page.live.mutate = rules => { rules.restaurants = rules.restaurants.filter(r => r.id !== 'oresh'); }; // removed in the chat
  await page.$('pause-inf').onclick();
  assert.equal(page.$('panel').hidden, true);
  assert.equal(page.$('page').inert, false);
  assert.equal(page.$('toast').textContent, "Or'esh is no longer on the list.");
  // A control of the closed panel writes nothing: a write from the panel goes only to the restaurant whose panel is open,
  // never to the first one on the list.
  dayBoxes(page)[0].checked = true;
  page.$('r-type').value = 'exclude';
  page.$('r-from').value = '2099-01-01';
  const controls = [
    () => page.$('s-save').onclick(), () => page.$('w-add').onclick(), () => page.$('r-add').onclick(), () => page.$('m-links').onclick(),
    () => answerRelease(page, '10:00', '30'),
    () => { page.$('s-test').checked = !page.$('s-test').checked; return page.$('s-test').onchange(); },
    () => page.$('b-reset').onclick(), () => page.$('s-remove').onclick(),
    () => buttonsIn(page.$('rules'))[0]?.onclick(), () => buttonsIn(page.$('wants'))[0]?.onclick(),
  ];
  for (const run of controls) await askedBy(page, run, true);
  assert.deepEqual(page.tries, []);
  assert.deepEqual(page.posts.filter(p => p.path === '/api/reset-booked'), []);
  assert.deepEqual(page.deletes, []);
});
