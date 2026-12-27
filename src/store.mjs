import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startingRules } from './catalog.mjs';
import { resolveSetting } from './env.mjs';
import { sameWindow } from './schedule.mjs';
import { LEGACY_ID, validateRules, migrateRules, restaurantView, mergeView } from './rules.mjs';

export const DEFAULT_STATE = {
  booked: null, hold: null, backoff: null, lastTickAt: null, nextTickAt: null,
  challengeTimes: [], loggedOut: false, sessionCheckedAt: null, holdCooldownUntil: null,
};

// env: the settings (env.mjs loadSettings). process.env alone knows nothing of what .env sets.
export function dataDir(env = process.env) {
  return resolveSetting(env.TS_DATA_DIR || 'data');
}

const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Windows antivirus and indexers hold files for a moment; a rename then fails with EPERM/EBUSY.
// A booking record must survive that.
export function withRetry(fn, { tries = 6, waitMs = 100 } = {}) {
  for (let i = 1; ; i++) {
    try {
      return fn();
    } catch (err) {
      if (!BUSY.has(err?.code) || i >= tries) throw err;
      pause(waitMs * i);
    }
  }
}

// flush: on the disk itself before it takes the old file's place, for what a power cut right afterwards must not undo.
function writeAtomic(file, text, { flush = false } = {}) {
  const tmp = `${file}.${process.pid}.tmp`;
  withRetry(() => fs.writeFileSync(tmp, text, { flush }));
  withRetry(() => fs.renameSync(tmp, file));
}

export function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

const ofRestaurant = (line, id) => (line.restaurant ?? LEGACY_ID) === id;

// The fast windows that a change of the rules brings (entered) and those that it takes away (removed), by restaurant: the evening
// summary tells which were there when (src/digest.mjs). One whose start or end moves is both.
function changedWindows(before, after) {
  const entered = {};
  const removed = {};
  for (const x of after.restaurants) {
    const has = x.schedule.fastWindows;
    const had = before.restaurants.find(y => y.id === x.id)?.schedule.fastWindows ?? [];
    const came = has.filter(w => !had.some(v => sameWindow(v, w)));
    const went = had.filter(w => !has.some(v => sameWindow(v, w)));
    if (came.length) entered[x.id] = came;
    if (went.length) removed[x.id] = went;
  }
  return { ...(Object.keys(entered).length ? { entered } : {}), ...(Object.keys(removed).length ? { removed } : {}) };
}

export function createStore(dir = dataDir()) {
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  const f = name => path.join(dir, name);
  const append = (name, obj) => fs.appendFileSync(f(name), `${JSON.stringify(obj)}\n`);
  const readJson = name => {
    try { return JSON.parse(fs.readFileSync(f(name), 'utf8')); }
    catch (err) { throw new Error(`${name} is not valid JSON: ${err.message}`); }
  };
  const keepCopy = (name, backup) => withRetry(() => fs.copyFileSync(f(name), f(backup)));
  const removals = new Map(); // id -> an AbortController that forgetRestaurant aborts: it ends the views of forRestaurant
  const removalOf = id => {
    if (!removals.has(id)) removals.set(id, new AbortController());
    return removals.get(id);
  };

  const store = {
    dir,
    // A v1 file (one restaurant at the top level) is read as v2 in memory only; migrate() writes it.
    readRules() {
      if (!fs.existsSync(f('rules.json'))) writeAtomic(f('rules.json'), JSON.stringify(startingRules(), null, 2));
      let r = readJson('rules.json');
      if (r?.version === 1) r = migrateRules(r);
      const v = validateRules(r);
      if (!v.ok) throw new Error(`rules.json is invalid: ${v.errors.join('; ')}`);
      return r;
    },
    // Converts v1 files on disk, keeping the originals as *.v1.bak.json so the old code can still start
    // from them. Only main() calls this, once it holds the port: reading never writes, so a refused second
    // start or `npm run report` cannot convert the files under a running v1 bot. Returns what it converted.
    migrate() {
      const done = [];
      if (fs.existsSync(f('rules.json')) && readJson('rules.json')?.version === 1) {
        const v2 = migrateRules(readJson('rules.json'));
        const v = validateRules(v2);
        if (!v.ok) throw new Error(`rules.json (v1) could not be converted: ${v.errors.join('; ')}`);
        keepCopy('rules.json', 'rules.v1.bak.json');
        writeAtomic(f('rules.json'), JSON.stringify(v2, null, 2));
        store.appendEvent({ kind: 'rules_migrated', from: 1, to: 2 });
        done.push('rules');
      }
      if (fs.existsSync(f('state.json'))) {
        const saved = readJson('state.json');
        if (saved && typeof saved === 'object' && !saved.restaurants) {
          keepCopy('state.json', 'state.v1.bak.json');
          writeAtomic(f('state.json'), JSON.stringify(store.readStates(), null, 2));
          done.push('state');
        }
      }
      return done;
    },
    writeRules(rules, source) {
      const v = validateRules(rules);
      if (!v.ok) return v;
      let windows = {};
      try { windows = changedWindows(readJson('rules.json'), rules); } catch { /* no rules before, or none that can be read */ }
      writeAtomic(f('rules.json'), JSON.stringify(rules, null, 2));
      store.appendEvent({ kind: 'rules_changed', source, ...windows });
      return v;
    },
    // Identifies the rules file's current content, so a page holding an older copy can be refused
    // instead of overwriting changes made from a chat app or another tab.
    rulesRev() {
      store.readRules();
      return crypto.createHash('sha1').update(fs.readFileSync(f('rules.json'))).digest('hex').slice(0, 16);
    },
    // { restaurants: { <id>: state }, logins: see readLogin }. A v1 file (one restaurant's fields at the top) reads as the
    // legacy restaurant's state, in memory only; migrate() writes it.
    readStates() {
      if (!fs.existsSync(f('state.json'))) return { restaurants: {}, logins: {} };
      const saved = readJson('state.json');
      if (saved && typeof saved === 'object' && !saved.restaurants) {
        return { restaurants: Object.keys(saved).length ? { [LEGACY_ID]: saved } : {} };
      }
      return saved;
    },
    // Read and write in one synchronous step: two restaurants' loops never lose each other's fields.
    writeRestaurantState(id, patch, how) {
      const all = store.readStates();
      const next = { ...structuredClone(DEFAULT_STATE), ...(all.restaurants[id] ?? {}), ...patch };
      writeAtomic(f('state.json'), JSON.stringify({ ...all, restaurants: { ...all.restaurants, [id]: next } }, null, 2), how);
      return next;
    },
    // What the bot knows of the login on a platform, for all its restaurants together. seen: it has found one there. told: the
    // person has heard that there is none, which nobody who only wants links needs to hear twice. A file without logins is
    // older than they are: whoever ran the bot then may well have logged in, so there each counts as seen, for good.
    readLogin(platform) {
      const { logins } = store.readStates();
      return { seen: !logins, told: false, ...logins?.[platform] };
    },
    writeLogin(platform, patch) {
      const { logins, ...all } = store.readStates();
      if (logins && platform) writeAtomic(f('state.json'), JSON.stringify({ ...all, logins: { ...logins, [platform]: { ...logins[platform], ...patch } } }, null, 2));
    },
    // The links each restaurant has sent, so a restart sends none again for a table that stayed open (2026-12-20):
    // { restaurants: { <id>: { 'date time partySize': { seat, misses, seenAt, lookedAt } } } }, times in ms. The
    // machine decides which records to keep; a hand-broken file is a clear error, and the next save replaces it.
    readSentLinks() {
      if (!fs.existsSync(f('sent-links.json'))) return { restaurants: {} };
      const saved = readJson('sent-links.json');
      return saved?.restaurants && typeof saved.restaurants === 'object' ? saved : { restaurants: {} };
    },
    // Read and write in one synchronous step, as for the state: restaurants never lose each other's records.
    writeRestaurantSentLinks(id, records) {
      let restaurants = {};
      if (fs.existsSync(f('sent-links.json'))) {
        // A read that fails (busy, no permission) throws, and nothing is written over the others' links; only a file
        // that does not parse is replaced.
        const text = fs.readFileSync(f('sent-links.json'), 'utf8');
        try {
          const saved = JSON.parse(text);
          if (saved?.restaurants && typeof saved.restaurants === 'object') restaurants = { ...saved.restaurants };
        } catch { /* hand-broken: replaced */ }
      }
      if (Object.keys(records).length) restaurants[id] = records;
      else delete restaurants[id];
      writeAtomic(f('sent-links.json'), JSON.stringify({ restaurants }, null, 2));
    },
    // A restaurant removed from the list leaves no record, the lock of a booking and the links it sent included, so that added
    // again it starts clean. Its loop may be in the middle of a check just then, so the views made for it so far end here: what
    // they still write comes to nothing, also when the same id is back on the list by then. The logs stay.
    forgetRestaurant(id) {
      removals.get(id)?.abort();
      removals.delete(id);
      const all = store.readStates();
      if (Object.hasOwn(all.restaurants, id)) {
        delete all.restaurants[id];
        writeAtomic(f('state.json'), JSON.stringify(all, null, 2));
      }
      if (fs.existsSync(f('sent-links.json'))) store.writeRestaurantSentLinks(id, {});
    },
    appendObservation(o) { append('observations.jsonl', o); },
    appendEvent(e) { append('events.jsonl', { at: new Date().toISOString(), ...e }); },
    readObservations() { return readJsonl(f('observations.jsonl')); },
    readEvents(limit = 50) { return readJsonl(f('events.jsonl')).slice(-Math.max(limit, 1)); }, // Infinity: all of them
    shotPath(name) { return path.join(dir, 'shots', name); },

    // A store narrowed to one restaurant, with the v1 API the machine was written against. removed: a signal that aborts
    // when the restaurant is removed (forgetRestaurant). From then on the view stands for a restaurant that is not on the
    // list, whether its id is or not: it finds no rules and no record, and writes no record.
    forRestaurant(id) {
      const removed = removalOf(id).signal;
      const platform = () => store.readRules().restaurants.find(x => x.id === id)?.platform;
      return {
        dir,
        id,
        removed,
        readRules() {
          const view = removed.aborted ? null : restaurantView(store.readRules(), id);
          if (!view) throw new Error(`restaurant ${id} is not in rules.json`);
          return view;
        },
        writeRules(view, source) { return store.writeRules(mergeView(store.readRules(), id, view), source); },
        rulesRev: () => store.rulesRev(),
        readState() { return { ...structuredClone(DEFAULT_STATE), ...(removed.aborted ? {} : store.readStates().restaurants[id]) }; },
        writeState(patch, how) { return removed.aborted ? structuredClone(DEFAULT_STATE) : store.writeRestaurantState(id, patch, how); }, // how: see writeAtomic
        readLogin() { return store.readLogin(platform()); }, // on the restaurant's platform
        writeLogin(patch) { if (!removed.aborted) store.writeLogin(platform(), patch); },
        readSentLinks() { return (removed.aborted ? null : store.readSentLinks().restaurants[id]) ?? {}; },
        writeSentLinks(records) { if (!removed.aborted) store.writeRestaurantSentLinks(id, records); },
        appendObservation(o) { store.appendObservation({ restaurant: id, ...o }); },
        appendEvent(e) { store.appendEvent({ restaurant: id, ...e }); },
        readObservations() { return store.readObservations().filter(o => ofRestaurant(o, id)); },
        readEvents(limit = 50) {
          return readJsonl(f('events.jsonl')).filter(e => ofRestaurant(e, id)).slice(-Math.max(limit, 1));
        },
        shotPath(name) { return store.shotPath(`${id}-${name}`); },
      };
    },
  };
  return store;
}
