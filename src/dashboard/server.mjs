import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { summarize } from '../report.mjs';
import { ON_MAX, LEGACY_ID } from '../rules.mjs';
import { getTimeZone, zoneCity, zonedParts, addDays } from '../time.mjs';
import { msg, decideReply, handoffReply, CHANNEL_LABELS } from '../messages.mjs';
import { nextDrop } from '../schedule.mjs';
import { pauseFor, resumeAll, pauseState, pauseText, resumeText } from '../pauses.mjs';
import { aboutOf, catalogView } from '../catalog.mjs';
import { lookUp, addFromLink, unexpectedFailure, STORE_ID } from '../adding.mjs';
import { newsOf } from './board.mjs';

const MAX_BODY = 256 * 1024;
// The catalog and add routes answer every failure as { reason, errors }, an unexpected one included.
const RESTAURANT_ROUTES = new Set(['/api/catalog', '/api/restaurants', '/api/lookup']);

// The only files served besides the page: the board's code, the font with its license and the three plates. Anything else is a 404.
const FILES = new Map([
  ['/board.mjs', { file: 'board.mjs', type: 'text/javascript; charset=utf-8', cache: 'no-cache' }],
  ['/glass.mjs', { file: 'glass.mjs', type: 'text/javascript; charset=utf-8', cache: 'no-cache' }],
  ['/assets/doto.woff2', { file: 'assets/doto.woff2', type: 'font/woff2', cache: 'max-age=86400' }],
  ['/assets/OFL.txt', { file: 'assets/OFL.txt', type: 'text/plain; charset=utf-8', cache: 'max-age=86400' }],
  ['/assets/plate-1.jpg', { file: 'assets/plate-1.jpg', type: 'image/jpeg', cache: 'max-age=86400' }],
  ['/assets/plate-2.jpg', { file: 'assets/plate-2.jpg', type: 'image/jpeg', cache: 'max-age=86400' }],
  ['/assets/plate-3.jpg', { file: 'assets/plate-3.jpg', type: 'image/jpeg', cache: 'max-age=86400' }],
]);
const WEEK_DAYS = 7;
const WEEK_CACHE_MS = 5 * 60_000;

// Every answer carries the same safety headers. The body is made before anything is written, so a body that cannot be
// made still leaves room for a 500.
function answerWith(res, code, body, type = 'application/json; charset=utf-8', extra = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, {
    'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', ...extra,
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooBig = false;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) tooBig = true;
      else chunks.push(c);
    });
    req.on('end', () => (tooBig
      ? reject(Object.assign(new Error('body too large'), { status: 413 }))
      : resolve(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });
}

// channels: the names of the alert apps set up, which the page lists. chats: those among them that take commands (notifier.mjs chatsOf).
// lookup: how a pasted link the catalog and the list do not know is looked up (src/lookup.mjs); null: no Chrome to look in.
// timeZone: the zone the bot schedules in, which main gives at start: the page shows its times in it, and an add reads the
// catalog's release times by it (src/adding.mjs addFromLink). None given: the page uses time.mjs's zone, and an add the
// zone the rules name.
export function createDashboard({ store, fleet, port = 8686, host = '127.0.0.1', token = crypto.randomBytes(24).toString('hex'), timeZone, channels = [],
  chats = [], lookup = null, now = () => new Date() }) {
  const page = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const pageZone = timeZone ?? getTimeZone();
  let actualPort = port;

  // The tables seen on each of the last days, per restaurant: { 'YYYY-MM-DD': { <id>: Set('date time partySize') } }. The
  // observations file runs to tens of megabytes, so one read serves five minutes of asks (the list is applied per ask).
  let seen = null;
  const tablesSeen = () => {
    const t = now().getTime();
    if (seen && t - seen.at < WEEK_CACHE_MS) return seen.days;
    const oldest = addDays(zonedParts(now(), pageZone).dateStr, -WEEK_DAYS);
    const days = {};
    for (const o of store.readObservations()) {
      const day = zonedParts(new Date(o.at), pageZone).dateStr;
      if (!(day >= oldest) || !Array.isArray(o.slots)) continue; // a bad 'at' gives NaN dates, which compare false
      const perRestaurant = ((days[day] ??= {})[o.restaurant ?? LEGACY_ID] ??= new Set());
      for (const s of o.slots) perRestaurant.add(`${s.date} ${s.time} ${s.partySize}`);
    }
    seen = { at: t, days };
    return days;
  };
  const weekCounts = ids => {
    const days = tablesSeen();
    const today = zonedParts(now(), pageZone).dateStr;
    return Array.from({ length: WEEK_DAYS }, (_, i) => {
      const date = addDays(today, i - (WEEK_DAYS - 1));
      return { date, count: ids.reduce((n, id) => n + (days[date]?.[id]?.size ?? 0), 0) };
    });
  };

  async function route(req, res) {
    const send = (...args) => answerWith(res, ...args);
    const hosts = [`127.0.0.1:${actualPort}`, `localhost:${actualPort}`];
    if (!hosts.includes(req.headers.host ?? '')) return send(421, { error: 'bad host' });
    // The parser refuses some paths, such as '//' and '/\' (a slash, then a backslash). Any web page open on this computer
    // can send one, and the throw used to stop the bot.
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host}`);
    } catch {
      return send(400, { error: 'bad path' });
    }
    if (req.method === 'GET' && url.pathname === '/') return send(200, page.replaceAll('__TOKEN__', token).replaceAll('__ON_MAX__', String(ON_MAX))
      .replaceAll('__TIME_ZONE__', pageZone).replaceAll('__ZONE_CITY__', zoneCity(pageZone)), 'text/html; charset=utf-8');
    const served = req.method === 'GET' ? FILES.get(url.pathname) : undefined;
    if (served) {
      try {
        return send(200, fs.readFileSync(new URL(`./${served.file}`, import.meta.url)), served.type, { 'cache-control': served.cache });
      } catch {
        return send(404, { error: 'not found' });
      }
    }
    if (!url.pathname.startsWith('/api/')) return send(404, { error: 'not found' });
    if (req.headers['x-dashboard-token'] !== token) return send(403, { error: 'bad token' });
    // A browser sends Origin with every write, so a write with the token and no Origin comes from outside a browser: the
    // Claude Desktop extension, which reads the token from its file; the token stays the secret. An Origin that is present
    // must be the dashboard's own, so a sandboxed page's 'null' is refused.
    if (req.method !== 'GET' && req.headers.origin !== undefined && !hosts.some(h => req.headers.origin === `http://${h}`)) {
      return send(403, { error: 'bad origin' });
    }
    try {
      if (req.method === 'GET' && url.pathname === '/api/status') return send(200, fleet.status());
      if (req.method === 'GET' && url.pathname === '/api/board') {
        const rules = store.readRules();
        // The bot checks nothing where a table is booked, or where it waits for a login.
        const resting = new Set(fleet.status().filter(s => s.booked || s.phase === 'logged_out').map(s => s.id));
        const drop = nextDrop(rules, now(), pageZone, x => !resting.has(x.id));
        return send(200, {
          nextDrop: drop && { ...drop, pause: pauseState(rules, new Date(drop.at), pageZone) }, // the pause that holds when the tables come out, begun or planned
          unwatched: !drop && nextDrop(rules, now(), pageZone) !== null, // there is a release, but only where the bot checks nothing
          pause: pauseState(rules, now(), pageZone),
          channels: channels.map(c => CHANNEL_LABELS[c] ?? c),
          onCount: rules.restaurants.filter(x => x.enabled === true).length,
          rosterCount: rules.restaurants.length,
          about: Object.fromEntries(rules.restaurants.map(x => [x.id, aboutOf(x)]).filter(([, text]) => text !== '')),
          week: weekCounts(rules.restaurants.map(x => x.id)),
        });
      }
      // The same pauses the chat makes, with the chat's own words for the answer.
      if (req.method === 'POST' && (url.pathname === '/api/pause' || url.pathname === '/api/resume')) {
        // The rules are read after the body arrives and nothing is awaited before the write, so a change made meanwhile is kept.
        if (url.pathname === '/api/pause') {
          let kind;
          try {
            kind = JSON.parse((await readBody(req)) || '{}')?.kind;
          } catch (err) {
            return send(err.status ?? 400, { errors: [err.status === 413 ? 'The request is too large.' : 'The request body is not valid JSON.'] });
          }
          const pause = pauseFor(kind, now(), 'dashboard', pageZone);
          if (!pause) return send(400, { errors: ['kind must be 1h, 7am or inf.'] });
          const rules = store.readRules();
          const v = store.writeRules({ ...rules, pauses: [...rules.pauses, pause] }, 'dashboard');
          return v.ok ? send(200, { pause, text: pauseText(pause, pageZone) }) : send(400, { errors: v.errors });
        }
        const { rules: next, resumed } = resumeAll(store.readRules(), now(), pageZone);
        if (resumed) {
          const v = store.writeRules(next, 'dashboard');
          if (!v.ok) return send(400, { errors: v.errors });
        }
        return send(200, { resumed, text: resumeText(resumed) });
      }
      if (req.method === 'GET' && url.pathname === '/api/rules') {
        return send(200, store.readRules(), undefined, { 'x-rules-rev': store.rulesRev() });
      }
      if (req.method === 'PUT' && url.pathname === '/api/rules') {
        let parsed;
        try {
          parsed = JSON.parse(await readBody(req));
        } catch (err) {
          return send(err.status ?? 400, { errors: [err.status === 413 ? 'The request is too large.' : 'The request is not valid JSON.'] });
        }
        const rev = req.headers['x-rules-rev'];
        if (!rev) return send(428, { errors: ['Reload the page and save again.'] });
        if (rev !== store.rulesRev()) {
          return send(409, { errors: [msg.rulesChanged(chats)] });
        }
        const v = store.writeRules(parsed, 'dashboard');
        // With the new revision, or the page's next save would be refused until it has read the rules again.
        return v.ok ? send(200, { ok: true }, undefined, { 'x-rules-rev': store.rulesRev() }) : send(400, { errors: v.errors });
      }
      // The machine also keeps the booked lock in memory, so the reset goes through it.
      if (req.method === 'POST' && url.pathname === '/api/reset-booked') {
        let id;
        try {
          id = JSON.parse((await readBody(req)) || '{}').restaurant;
        } catch {
          id = undefined;
        }
        if (typeof id !== 'string' || !fleet.clearBooked(id)) return send(400, { errors: ['Unknown restaurant.'] });
        store.appendEvent({ kind: 'booked_reset', source: 'dashboard', restaurant: id });
        return send(200, { ok: true });
      }
      // The same answers the chat apps give: the fleet decides, the words come from messages.mjs.
      if (req.method === 'POST' && (url.pathname === '/api/decide' || url.pathname === '/api/handoff')) {
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          return send(err.status ?? 400, { errors: [err.status === 413 ? 'The request is too large.' : 'The request body is not valid JSON.'] });
        }
        const { holdId, decision, booked } = body ?? {};
        if (typeof holdId !== 'string' || holdId === '') return send(400, { errors: ['holdId is missing.'] });
        if (url.pathname === '/api/decide') {
          if (!['confirm', 'cancel', 'manual'].includes(decision)) return send(400, { errors: ['decision must be confirm, cancel or manual.'] });
          const result = fleet.decide(holdId, decision);
          return send(200, { result, text: decideReply(decision, result) });
        }
        if (typeof booked !== 'boolean') return send(400, { errors: ['booked must be true or false.'] });
        const result = await fleet.handoff(holdId, booked);
        return send(200, { result, text: handoffReply(booked, result) });
      }
      if (req.method === 'GET' && url.pathname === '/api/catalog') return send(200, catalogView(store.readRules()));
      // Adding a restaurant from a pasted link, and looking one up without adding it: src/adding.mjs decides each answer.
      // A caller who hangs up (the page closed, or Claude's tool call timed out) aborts the signal, so nothing is added
      // behind their back.
      if (req.method === 'POST' && (url.pathname === '/api/restaurants' || url.pathname === '/api/lookup')) {
        const hangUp = new AbortController();
        res.on('close', () => { if (!res.writableEnded) hangUp.abort(); });
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          return send(err.status ?? 400, { reason: 'invalid', errors: [err.status === 413 ? 'The request is too large.' : 'The request body is not valid JSON.'] });
        }
        const { link, storeId = null } = body ?? {};
        if (typeof link !== 'string') return send(400, { reason: 'invalid', errors: ['The request needs a link.'] });
        if (storeId !== null && !(typeof storeId === 'string' && STORE_ID.test(storeId))) {
          return send(400, { reason: 'invalid', errors: ['storeId must be a DoorDash store id.'] });
        }
        const asked = { link, storeId: storeId ?? undefined, lookup, signal: hangUp.signal };
        const answer = url.pathname === '/api/lookup' ? await lookUp({ rules: store.readRules(), ...asked }) : await addFromLink({ store, ...asked, timeZone, now });
        return send(answer.status, answer.body);
      }
      // Removing a restaurant that is switched off, and its record with it. The bot's loop for it ends at once, or after the
      // check it is in. The rules are read and written with no await between, so a change made meanwhile is kept.
      if (req.method === 'DELETE' && url.pathname.startsWith('/api/restaurants/')) {
        let id = null;
        try {
          id = decodeURIComponent(url.pathname.slice('/api/restaurants/'.length));
        } catch { /* a bad escape names no restaurant */ }
        const rules = store.readRules();
        const x = id === null ? undefined : rules.restaurants.find(r => r.id === id);
        if (!x) return send(404, { reason: 'not_found', errors: ['That restaurant is not on the list.'] });
        if (x.enabled === true) return send(409, { reason: 'on', errors: [`Switch ${x.name} off before removing it.`] });
        // A table that waits for an answer keeps its restaurant: removed, a later Book it would fail and never let the table
        // go.
        const its = fleet.status().find(s => s.id === x.id);
        if (its?.awaiting || its?.hold) {
          return send(409, { reason: 'pending', errors: [`${x.name} has a table waiting for your answer. Answer it first, then remove the restaurant.`] });
        }
        if (its?.holding) {
          return send(409, { reason: 'pending', errors: [`The bot is working on a table at ${x.name} right now. Try again in a minute or two.`] });
        }
        const v = store.writeRules({ ...rules, restaurants: rules.restaurants.filter(r => r !== x) }, 'dashboard');
        if (!v.ok) return send(400, { errors: v.errors });
        // Only once it is off the list: a removal that is refused changes nothing.
        try {
          store.forgetRestaurant(x.id);
        } catch { /* disk trouble: what is left goes when the restaurant is added again (src/adding.mjs) */ }
        return send(200, { ok: true, removed: x.id, name: x.name });
      }
      if (req.method === 'GET' && url.pathname === '/api/report') {
        const list = store.readRules().restaurants;
        const asked = url.searchParams.get('restaurant');
        if (asked === null && !list.length) return send(200, summarize([]));
        const id = asked ?? list[0].id;
        if (!list.some(x => x.id === id)) return send(404, { error: 'unknown restaurant' });
        return send(200, summarize(store.forRestaurant(id).readObservations()));
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        return send(200, newsOf(store.readEvents(Infinity), Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 500)));
      }
      return send(404, { error: 'not found' });
    } catch (err) {
      if (RESTAURANT_ROUTES.has(url.pathname)) {
        const { status, body } = unexpectedFailure();
        return send(status, body);
      }
      return send(500, { error: String(err.message ?? err) });
    }
  }
  // Nothing a request does may stop the bot: a throw no route answered becomes a 500 while the answer has not begun, and
  // otherwise closes the connection, instead of an unhandled rejection that ends the process.
  const server = http.createServer((req, res) => {
    route(req, res).catch(() => {
      if (res.headersSent) return res.destroy();
      try {
        answerWith(res, 500, { error: 'The bot could not answer that request.' });
      } catch {
        res.destroy();
      }
    });
  });

  return {
    token,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        actualPort = server.address().port;
        resolve(actualPort);
      });
    }),
    close: () => new Promise(resolve => server.close(() => resolve())),
  };
}
