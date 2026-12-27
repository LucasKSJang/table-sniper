import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, readJsonl, DEFAULT_STATE, withRetry } from '../src/store.mjs';
import { startingRules } from '../src/catalog.mjs';
import { seededDir } from './rules-fixtures.mjs';

const empty = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ts-store-'));
const tmp = () => seededDir('ts-store-');
const readJson = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));

test('readRules writes the catalog, switched off, on first run', () => {
  const s = createStore(empty());
  assert.deepEqual(s.readRules(), startingRules());
  assert.ok(fs.existsSync(path.join(s.dir, 'rules.json')));
});

test('writeRules rejects invalid rules and keeps the old file', () => {
  const s = createStore(tmp());
  const r = s.readRules();
  r.restaurants[0].partySize = 9;
  assert.equal(s.writeRules(r, 'dashboard').ok, false);
  assert.equal(s.readRules().restaurants[0].partySize, 2);
});

test('writeRules saves valid rules and logs the change with its source', () => {
  const s = createStore(tmp());
  const r = s.readRules();
  r.restaurants[0].testMode = false;
  assert.equal(s.writeRules(r, 'telegram').ok, true);
  assert.equal(s.readRules().restaurants[0].testMode, false);
  const last = s.readEvents().at(-1);
  assert.equal(last.kind, 'rules_changed');
  assert.equal(last.source, 'telegram');
});

test('writeRules says which fast windows a change brings and takes away, and nothing of any other change', () => {
  const s = createStore(tmp());
  const change = fn => {
    const r = s.readRules();
    fn(r.restaurants[0]);
    assert.equal(s.writeRules(r, 'dashboard').ok, true);
    const { entered, removed } = s.readEvents().at(-1);
    return { entered, removed };
  };
  const none = { entered: undefined, removed: undefined };
  const [first, ...rest] = s.readRules().restaurants[0].schedule.fastWindows;
  const [ten, later, longer] = [{ start: '09:58', end: '10:05' }, { start: '10:00', end: '10:05' }, { start: '09:58', end: '10:10' }];
  assert.deepEqual(change(x => { x.schedule.fastWindows = [first, later]; }), { entered: { eightysix: [later] }, removed: { eightysix: rest } });
  assert.deepEqual(change(x => { x.schedule.fastWindows = [first, ten]; }), { entered: { eightysix: [ten] }, removed: { eightysix: [later] } });
  assert.deepEqual(change(x => { x.schedule.fastWindows = [longer, first]; }), { entered: { eightysix: [longer] }, removed: { eightysix: [ten] } });
  assert.deepEqual(change(x => { x.schedule.fastWindows = [first, longer]; }), none); // only their order
  assert.deepEqual(change(x => { x.schedule.fastWindows = [first]; }), { ...none, removed: { eightysix: [longer] } });
  assert.deepEqual(change(x => { x.daysAhead = 9; x.name = 'The 86'; x.schedule.slow.everyMin = 5; }), none);
  assert.deepEqual(change(x => { x.schedule.fastWindows = [first, ...rest]; }), { ...none, entered: { eightysix: rest } });
  // The rules before cannot be read: the change is saved and logged all the same.
  const good = s.readRules();
  fs.writeFileSync(path.join(s.dir, 'rules.json'), '{"version": 2');
  assert.equal(s.writeRules(good, 'dashboard').ok, true);
  assert.equal(s.readEvents().at(-1).kind, 'rules_changed');
});

test('readRules throws a clear error for a hand-broken rules.json', () => {
  const s = createStore(empty());
  fs.writeFileSync(path.join(s.dir, 'rules.json'), '{"version": 2');
  assert.throws(() => s.readRules(), /rules\.json/);
});

// The two files as the bot wrote them while it knew only one restaurant (version 1).
const V1_RULES = {
  version: 1,
  target: { platform: 'doordash', slug: 'theeightysix', storeId: 'a0b42bce-c259-483a-bf70-1729bbc3d5e4', name: 'The Eighty Six' },
  partySize: 2, daysAhead: 14, preferredTime: '19:00', testMode: false, rules: [], pauses: [],
  schedule: {
    fastWindows: [{ start: '08:58', end: '09:05' }, { start: '16:58', end: '17:05' }, { start: '23:58', end: '00:05' }],
    fastOffsetsDays: [0, 14], fastIntervalSec: { min: 3, max: 4.5 }, slow: { from: '07:00', to: '01:00', everyMin: 10 },
  },
};
const V1_STATE = {
  booked: null, hold: null, backoff: null, lastTickAt: '2026-10-14T00:30:00.000Z', nextTickAt: '2026-10-14T00:40:00.000Z',
  challengeTimes: [], loggedOut: false, sessionCheckedAt: '2026-10-13T19:00:00.000Z', holdCooldownUntil: '2026-10-12T22:30:00.000Z',
};

// Reading must never rewrite the files. A refused second start or `npm run report` would otherwise convert them under a
// v1 bot that still runs, which then fails every tick.
test('reading v1 files keeps their values and leaves the files untouched', () => {
  const s = createStore(empty());
  fs.writeFileSync(path.join(s.dir, 'rules.json'), JSON.stringify(V1_RULES));
  fs.writeFileSync(path.join(s.dir, 'state.json'), JSON.stringify(V1_STATE));
  const r = s.forRestaurant('eightysix');
  const view = r.readRules();
  assert.deepEqual([view.testMode, view.schedule.fastOffsetsDays, view.schedule.fastIntervalSec], [false, [0, 14], { min: 3, max: 4.5 }]);
  assert.equal(r.readState().holdCooldownUntil, V1_STATE.holdCooldownUntil);
  assert.deepEqual(readJson(s.dir, 'rules.json'), V1_RULES);
  assert.deepEqual(readJson(s.dir, 'state.json'), V1_STATE);
  assert.equal(fs.existsSync(path.join(s.dir, 'rules.v1.bak.json')), false);
  assert.equal(s.readEvents().filter(e => e.kind === 'rules_migrated').length, 0);
});

test('migrate converts v1 files once, keeps their values, and leaves backups', () => {
  const s = createStore(empty());
  fs.writeFileSync(path.join(s.dir, 'rules.json'), JSON.stringify(V1_RULES));
  fs.writeFileSync(path.join(s.dir, 'state.json'), JSON.stringify(V1_STATE));
  assert.deepEqual(s.migrate(), ['rules', 'state']);
  assert.equal(readJson(s.dir, 'rules.json').version, 2);
  assert.equal(readJson(s.dir, 'state.json').restaurants.eightysix.holdCooldownUntil, V1_STATE.holdCooldownUntil);
  assert.deepEqual(readJson(s.dir, 'rules.v1.bak.json'), V1_RULES);
  assert.deepEqual(readJson(s.dir, 'state.v1.bak.json'), V1_STATE);
  assert.equal(s.forRestaurant('eightysix').readRules().testMode, false);
  assert.deepEqual(s.migrate(), []);
  assert.equal(s.readEvents().filter(e => e.kind === 'rules_migrated').length, 1);
});

test('a restaurant store patches its own state over the defaults', () => {
  const s = createStore(tmp()).forRestaurant('eightysix');
  assert.deepEqual(s.readState(), DEFAULT_STATE);
  s.writeState({ booked: { reservationId: 'x' } });
  s.writeState({ lastTickAt: '2026-10-12T13:00:00.000Z' });
  const st = s.readState();
  assert.equal(st.booked.reservationId, 'x');
  assert.equal(st.lastTickAt, '2026-10-12T13:00:00.000Z');
  assert.equal(st.hold, null);
});

// Two restaurants' loops write the same file.
test('two restaurants keep separate state, and interleaved writes lose nothing', () => {
  const root = createStore(tmp());
  const a = root.forRestaurant('eightysix');
  const b = root.forRestaurant('carbone');
  a.writeState({ backoff: { until: 'x', reason: 'rate_limited', step: 1 } });
  b.writeState({ loggedOut: true });
  a.writeState({ lastTickAt: 't1' });
  assert.deepEqual([a.readState().backoff.reason, a.readState().loggedOut, a.readState().lastTickAt], ['rate_limited', false, 't1']);
  assert.deepEqual([b.readState().backoff, b.readState().loggedOut], [null, true]);
});

// Whether the bot ever found a login on a platform is kept beside the restaurants' records, one for all of a platform's.
test('a new state file knows of no login; what is noted there stays, for every restaurant of the platform', () => {
  const dir = empty();
  const root = createStore(dir); // the whole catalog: Carbone and Lilia on Resy, Or'esh on DoorDash
  const of = id => root.forRestaurant(id).readLogin();
  const none = { seen: false, told: false };
  assert.deepEqual([of('carbone'), of('oresh')], [none, none]);
  root.forRestaurant('carbone').writeState({ lastTickAt: 't1' });
  assert.deepEqual([of('carbone'), of('oresh')], [none, none]);
  root.forRestaurant('carbone').writeLogin({ told: true });
  assert.deepEqual([of('carbone'), of('lilia'), of('oresh')], [{ seen: false, told: true }, { seen: false, told: true }, none]);
  root.forRestaurant('oresh').writeLogin({ seen: true });
  root.forRestaurant('lilia').writeLogin({ seen: true });
  root.forRestaurant('carbone').writeState({ lastTickAt: 't2' });
  root.forgetRestaurant('carbone');
  const again = createStore(dir);
  assert.deepEqual([again.forRestaurant('lilia').readLogin(), again.forRestaurant('oresh').readLogin()], [{ seen: true, told: true }, { seen: true, told: false }]);
  assert.deepEqual(Object.keys(again.readStates().restaurants), []);
});

// Whoever ran the bot before it kept this may well have logged in, so the file it left counts as one that saw a login.
test('in a state file from before logins were kept, each counts as seen, and nothing is noted there', () => {
  for (const before of [{ restaurants: {} }, { restaurants: { carbone: { ...DEFAULT_STATE, loggedOut: true } } }, V1_STATE]) {
    const dir = empty();
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(before));
    const s = createStore(dir).forRestaurant('carbone');
    s.writeLogin({ told: true });
    assert.deepEqual(readJson(dir, 'state.json'), before);
    s.writeState({ lastTickAt: 't1' });
    assert.deepEqual(s.readLogin(), { seen: true, told: false });
    assert.deepEqual(Object.keys(readJson(dir, 'state.json')), ['restaurants']);
  }
});

test('a restaurant store tags its log lines and reads back its own; old lines count as The Eighty Six', () => {
  const root = createStore(tmp());
  root.appendObservation({ at: 'old', slots: [] }); // written before v2: no restaurant field
  root.forRestaurant('carbone').appendObservation({ at: 'c', slots: [] });
  root.forRestaurant('eightysix').appendEvent({ kind: 'held' });
  assert.deepEqual(root.forRestaurant('eightysix').readObservations().map(o => o.at), ['old']);
  assert.deepEqual(root.forRestaurant('carbone').readObservations().map(o => o.at), ['c']);
  assert.equal(root.readEvents().at(-1).restaurant, 'eightysix');
  assert.match(root.forRestaurant('carbone').shotPath('hold.png'), /carbone-hold\.png$/);
});

test('a restaurant store reads a v1-shaped view and writes it back into its own restaurant', () => {
  const root = createStore(tmp());
  const s = root.forRestaurant('eightysix');
  const view = s.readRules();
  assert.equal(view.target.slug, 'theeightysix');
  const pauses = [{ id: 'p1', from: '2026-10-12T12:00', to: null, source: 'telegram' }];
  assert.equal(s.writeRules({ ...view, testMode: false, pauses }, 'dashboard').ok, true);
  assert.equal(root.readRules().restaurants[0].testMode, false);
  assert.equal(root.readRules().pauses.length, 1);
  assert.throws(() => root.forRestaurant('nope').readRules(), /restaurant nope is not in rules\.json/);
});

test('jsonl logs round-trip and skip broken lines', () => {
  const s = createStore(tmp());
  s.appendObservation({ at: 'a', slots: [] });
  fs.appendFileSync(path.join(s.dir, 'observations.jsonl'), 'not json\n');
  s.appendObservation({ at: 'b', slots: [] });
  assert.deepEqual(s.readObservations().map(o => o.at), ['a', 'b']);
  assert.deepEqual(readJsonl(path.join(s.dir, 'missing.jsonl')), []);
});

test('writes are atomic: no temp files are left behind', () => {
  const s = createStore(tmp());
  s.readRules();
  s.forRestaurant('eightysix').writeState({ booked: null });
  assert.deepEqual(fs.readdirSync(s.dir).filter(f => f.endsWith('.tmp')), []);
});

// Antivirus can hold a file for a moment on Windows; a booking must still be recorded.
test('what must outlast a power cut is on the disk itself before the new file takes the place of the old one', t => {
  const store = createStore(seededDir('ts-store-'));
  const steps = [];
  const [write, rename] = [fs.writeFileSync, fs.renameSync];
  t.mock.method(fs, 'writeFileSync', (file, text, how) => { steps.push(['write', how?.flush === true]); return write(file, text, how); });
  t.mock.method(fs, 'renameSync', (a, b) => { steps.push(['rename']); return rename(a, b); });
  store.forRestaurant('eightysix').writeState({ lastTickAt: 'x' });
  store.forRestaurant('eightysix').writeState({ booked: null }, { flush: true });
  assert.deepEqual(steps, [['write', false], ['rename'], ['write', true], ['rename']]);
});

test('withRetry retries a busy file and gives up at once on other errors', () => {
  let n = 0;
  const v = withRetry(() => { if (++n < 3) throw Object.assign(new Error('busy'), { code: 'EPERM' }); return 'ok'; }, { waitMs: 1 });
  assert.deepEqual([v, n], ['ok', 3]);
  let m = 0;
  assert.throws(() => withRetry(() => { m++; throw Object.assign(new Error('nope'), { code: 'ENOENT' }); }, { waitMs: 1 }), /nope/);
  assert.equal(m, 1);
});

// The links already sent outlive a restart. Without that, a start would send the link of every table again that is still
// open. Each restaurant keeps its own records in data/sent-links.json.
const sentRecord = (seat, at) => ({ seat, misses: 0, seenAt: at, lookedAt: at + 60_000 });

test('each restaurant saves the links it sent and a new process reads them back, apart from the others', () => {
  const dir = tmp();
  const s = createStore(dir);
  s.forRestaurant('eightysix').writeSentLinks({ '2026-10-20 19:00 2': sentRecord('s1', 1_000) });
  s.forRestaurant('carbone').writeSentLinks({ '2026-10-21 19:30 2': sentRecord('', 2_000), '2026-10-22 * 2': sentRecord('', 3_000) });
  const again = createStore(dir);
  assert.deepEqual(again.forRestaurant('eightysix').readSentLinks(), { '2026-10-20 19:00 2': { seat: 's1', misses: 0, seenAt: 1_000, lookedAt: 61_000 } });
  assert.deepEqual(Object.keys(again.forRestaurant('carbone').readSentLinks()), ['2026-10-21 19:30 2', '2026-10-22 * 2']);
  assert.deepEqual(again.forRestaurant('oresh').readSentLinks(), {});
  assert.deepEqual(Object.keys(readJson(dir, 'sent-links.json').restaurants), ['eightysix', 'carbone']);
});

test('a restaurant with no sent links left leaves the file, and a missing file reads as none', () => {
  const dir = tmp();
  const s = createStore(dir).forRestaurant('carbone');
  assert.deepEqual(s.readSentLinks(), {});
  s.writeSentLinks({ '2026-10-21 19:30 2': sentRecord('', 2_000) });
  s.writeSentLinks({});
  assert.deepEqual(readJson(dir, 'sent-links.json'), { restaurants: {} });
});

test('a hand-broken sent-links.json reads as a clear error, and the next save replaces it', () => {
  const dir = tmp();
  const s = createStore(dir).forRestaurant('carbone');
  fs.writeFileSync(path.join(dir, 'sent-links.json'), '{"restaurants": {');
  assert.throws(() => s.readSentLinks(), /sent-links\.json/);
  s.writeSentLinks({ '2026-10-21 19:30 2': sentRecord('', 2_000) });
  assert.deepEqual(Object.keys(s.readSentLinks()), ['2026-10-21 19:30 2']);
});

test('a sent-links.json that is JSON but not of this shape reads as no links', () => {
  const dir = tmp();
  const root = createStore(dir);
  fs.writeFileSync(path.join(dir, 'sent-links.json'), '{"version": 1}');
  assert.deepEqual(root.forRestaurant('carbone').readSentLinks(), {});
  root.forRestaurant('carbone').writeSentLinks({ '2026-10-21 19:30 2': sentRecord('', 2_000) });
  assert.deepEqual(Object.keys(readJson(dir, 'sent-links.json')), ['restaurants']);
});

// Makes a file one that cannot be read, and gives back what ends that. On a Mac its mode does it. Windows has no such mode, but
// there a program can keep a file to itself, as a virus scanner does for a moment: UV_FS_O_EXLOCK, a flag of libuv that Node
// passes on and has no name for.
const UV_FS_O_EXLOCK = 0x10000000;
function unreadable(file) {
  if (process.platform === 'win32') {
    const held = fs.openSync(file, fs.constants.O_RDONLY | UV_FS_O_EXLOCK);
    return () => fs.closeSync(held);
  }
  fs.chmodSync(file, 0o000);
  return () => fs.chmodSync(file, 0o600);
}
const canRead = file => { try { fs.readFileSync(file); return true; } catch { return false; } };

// Taken for a broken file, one that cannot be read for a moment (busy, no permission) would be written over, and with it
// every other restaurant's links.
test('a sent-links.json that cannot be read just now is not written over, so the others keep their links', t => {
  const dir = tmp();
  const root = createStore(dir);
  root.forRestaurant('eightysix').writeSentLinks({ '2026-10-20 19:00 2': sentRecord('s1', 1_000) });
  const file = path.join(dir, 'sent-links.json');
  const readable = unreadable(file);
  try {
    // Root on a Mac, and on Windows a Git Bash that runs as administrator.
    if (canRead(file)) return t.skip('whoever runs this can read every file');
    assert.throws(() => root.forRestaurant('carbone').writeSentLinks({ '2026-10-21 19:30 2': sentRecord('', 2_000) }), /EACCES|EBUSY/);
  } finally {
    readable();
  }
  assert.deepEqual(Object.keys(root.readSentLinks().restaurants), ['eightysix']);
});

// A restaurant removed on the dashboard would leave its record in both files, so added again it would come back "Booked",
// backing off or silent about the tables it had linked. Its loop may still be in the middle of a check when it goes: what
// the loop writes from then on, through the view it was given, comes to nothing.
const TABLE = { date: '2026-10-20', time: '19:00', partySize: 2 };
const LOCKED = { booked: { at: '2026-10-12T13:00:00.000Z', slot: TABLE }, backoff: { until: '2026-10-12T14:00:00.000Z', reason: 'blocked', step: 3 } };

test('forgetting a restaurant drops its state and its sent links, and nothing of any other', () => {
  const dir = tmp();
  const root = createStore(dir);
  for (const id of ['eightysix', 'carbone', 'oresh']) {
    const s = root.forRestaurant(id);
    s.writeState({ ...LOCKED, lastTickAt: id });
    s.writeSentLinks({ '2026-10-20 19:00 2': sentRecord(id, 1_000) });
    s.appendEvent({ kind: 'booked', slot: TABLE });
    s.appendObservation({ at: '2026-10-12T13:00:00.000Z', slots: [TABLE] });
  }
  const text = name => fs.readFileSync(path.join(dir, name), 'utf8');
  const kept = name => { const file = readJson(dir, name); delete file.restaurants.carbone; return file; };
  const [state, links, events, observations] = [kept('state.json'), kept('sent-links.json'), text('events.jsonl'), text('observations.jsonl')];
  root.forgetRestaurant('carbone');
  assert.deepEqual(readJson(dir, 'state.json'), state);
  assert.deepEqual(readJson(dir, 'sent-links.json'), links);
  assert.deepEqual([text('events.jsonl'), text('observations.jsonl')], [events, observations]); // the logs stay
  root.forgetRestaurant('carbone'); // nothing left to drop
  assert.deepEqual([readJson(dir, 'state.json'), readJson(dir, 'sent-links.json')], [state, links]);
});

test('forgetting a restaurant that never had a record makes no file', () => {
  const dir = tmp();
  createStore(dir).forgetRestaurant('carbone');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['rules.json', 'shots']);
});

test('what is written for a restaurant after it was removed comes to nothing, also once the same restaurant is back', () => {
  const root = createStore(empty()); // the whole catalog, Carbone included
  const records = () => [root.readStates().restaurants.carbone, root.readSentLinks().restaurants.carbone];
  const removed = root.forRestaurant('carbone');
  removed.writeState(LOCKED);
  removed.writeSentLinks({ '2026-10-20 19:00 2': sentRecord('s1', 1_000) });
  root.forgetRestaurant('carbone');
  const late = () => { // what a check that ends late, and then the end of the loop, still write
    removed.writeState({ backoff: LOCKED.backoff, lastTickAt: 'late' });
    removed.writeSentLinks({ '2026-10-21 19:00 2': sentRecord('s2', 2_000) });
    removed.writeSentLinks({});
  };
  late();
  assert.deepEqual(records(), [undefined, undefined]);
  // Back on the list, it gets a view of its own: clean, and left alone by the old one.
  const back = root.forRestaurant('carbone');
  assert.deepEqual([back.readState(), back.readSentLinks()], [DEFAULT_STATE, {}]);
  back.writeState({ lastTickAt: 'new' });
  back.writeSentLinks({ '2026-10-22 19:00 2': sentRecord('s3', 3_000) });
  const mine = records();
  late();
  removed.writeLogin({ seen: true });
  assert.deepEqual([records(), back.readLogin()], [mine, { seen: false, told: false }]);
  // The old view is of a restaurant that is not on the list: nothing it asks answers with the new one's rules or record.
  assert.throws(() => removed.readRules(), /restaurant carbone is not in rules\.json/);
  assert.deepEqual([removed.readState(), removed.readSentLinks()], [DEFAULT_STATE, {}]);
  assert.equal(back.readRules().name, 'Carbone');
  assert.deepEqual([removed.removed.aborted, back.removed.aborted], [true, false]);
});

// A mistyped zone stops the start; it never becomes New York in silence.
test('readRules refuses a rules.json with an unknown time zone, and says so', () => {
  const dir = tmp();
  const s = createStore(dir);
  fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ ...s.readRules(), timeZone: 'America/NewYork' }));
  assert.throws(() => s.readRules(), { message: "rules.json is invalid: That isn't a time zone name, like America/New_York or Europe/London." });
});
