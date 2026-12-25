import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarize } from '../src/report.mjs';
import { createStore } from '../src/store.mjs';
import { seededDir } from './rules-fixtures.mjs';
import { setTimeZone, DEFAULT_TIME_ZONE } from '../src/time.mjs';
const inZone = (t, zone) => { setTimeZone(zone); t.after(() => setTimeZone(DEFAULT_TIME_ZONE)); };

test('summarize counts new appearances per ET hour and days-ahead offset', () => {
  const obs = [
    { at: '2026-10-12T12:59:00Z', status: 'ok', dates: ['2026-10-26'], slots: [] },
    { at: '2026-10-12T13:00:02Z', status: 'ok', dates: ['2026-10-26'], slots: [{ date: '2026-10-26', time: '19:00' }, { date: '2026-10-26', time: '21:30' }] },
    { at: '2026-10-12T13:00:04Z', status: 'ok', dates: ['2026-10-26'], slots: [{ date: '2026-10-26', time: '19:00' }] },
    { at: '2026-10-12T13:00:06Z', status: 'blocked', dates: ['2026-10-26'], slots: [] },
    { at: '2026-10-12T21:00:00Z', status: 'ok', dates: ['2026-10-12', '2026-10-26'], slots: [{ date: '2026-10-12', time: '20:00' }] },
  ];
  const r = summarize(obs);
  assert.equal(r.ticks, 5);
  assert.equal(r.withSlots, 3);
  assert.equal(r.appearances, 3);
  assert.deepEqual(r.byHour, { '09': 2, '17': 1 });
  assert.deepEqual(r.byOffset, { '14': 2, '0': 1 });
  assert.equal(r.recent.at(-1).time, '20:00');
});

// The bot asked for the evening before, so the table counts there, and no further off than the bot looks.
test('summarize counts a table after midnight under its evening where its own date was not asked for', () => {
  const at = minute => `2026-10-12T13:${String(minute).padStart(2, '0')}:00Z`;
  const late = { date: '2026-10-27', time: '00:15' };
  const last = summarize([{ at: at(0), status: 'ok', dates: ['2026-10-25', '2026-10-26'], slots: [late] }, { at: at(5), status: 'ok', dates: ['2026-10-25', '2026-10-26'], slots: [late] }]);
  assert.deepEqual([last.appearances, last.byOffset, last.recent.map(r => [r.date, r.time])], [1, { 14: 1 }, [['2026-10-27', '00:15']]]);
  assert.deepEqual(summarize([{ at: at(0), status: 'ok', dates: ['2026-10-26', '2026-10-27'], slots: [late] }]).byOffset, { 15: 1 }); // its own date was asked for
  assert.equal(summarize([{ at: at(0), status: 'ok', dates: ['2026-10-26'], slots: [{ date: '2026-10-27', time: '06:00' }] }]).appearances, 0);
  assert.equal(summarize([{ at: at(0), status: 'ok', dates: ['2026-10-26'], slots: [late, { date: '2026-10-26', time: '00:15' }] }]).appearances, 2); // after two midnights
  // A damaged line of the log is passed over, and the tables beside it count.
  assert.equal(summarize([{ at: at(0), status: 'ok', dates: ['2026-10-26'], slots: [{ time: '00:15' }, { date: '2026-13-40', time: '00:15' }, late] }]).appearances, 1);
});

// When the calendar's last released date moves, a new date has just opened.
test('summarize lists when the calendar horizon moved', () => {
  const obs = [
    { at: '2026-10-13T13:58:00Z', status: 'ok', dates: [], slots: [], horizon: '2026-11-11' },
    { at: '2026-10-13T14:00:04Z', status: 'ok', dates: [], slots: [], horizon: '2026-11-12' },
    { at: '2026-10-13T14:05:00Z', status: 'ok', dates: [], slots: [], horizon: '2026-11-12' },
  ];
  assert.deepEqual(summarize(obs).opens, [{ at: '2026-10-13T14:00:04Z', local: '2026-10-13 10:00', horizon: '2026-11-12' }]);
  assert.deepEqual(summarize([]).opens, []);
});

test("summarize reads hours and dates in the bot's zone", t => {
  inZone(t, 'Asia/Tokyo');
  const r = summarize([
    { at: '2026-10-13T13:58:00Z', status: 'ok', dates: ['2026-10-14'], slots: [], horizon: '2026-11-11' },
    { at: '2026-10-13T14:00:04Z', status: 'ok', dates: ['2026-10-14'], slots: [{ date: '2026-10-14', time: '19:00' }], horizon: '2026-11-12' },
  ]);
  assert.deepEqual(r.byHour, { 23: 1 });
  assert.deepEqual(r.byOffset, { 1: 1 });
  assert.deepEqual(r.opens, [{ at: '2026-10-13T14:00:04Z', local: '2026-10-13 23:00', horizon: '2026-11-12' }]);
  assert.equal(r.recent[0].local, '2026-10-13 23:00');
});

test('npm run report reads the zone from rules.json', () => {
  const dir = seededDir('ts-report-');
  const store = createStore(dir);
  assert.equal(store.writeRules({ ...store.readRules(), timeZone: 'Asia/Tokyo' }, 'dashboard').ok, true);
  const obs = store.forRestaurant('eightysix');
  obs.appendObservation({ at: '2026-10-13T13:58:00Z', status: 'ok', dates: [], slots: [], horizon: '2026-11-11' });
  obs.appendObservation({ at: '2026-10-13T14:00:04Z', status: 'ok', dates: [], slots: [], horizon: '2026-11-12' });
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('../src/report.mjs', import.meta.url)), 'eightysix'],
    { env: { ...process.env, TS_DATA_DIR: dir }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout).eightysix.opens, [{ at: '2026-10-13T14:00:04Z', local: '2026-10-13 23:00', horizon: '2026-11-12' }]);
});

test('npm run report reads TS_DATA_DIR from the env file', () => {
  const dir = seededDir('ts-report-');
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, `TS_DATA_DIR=${dir}\n`);
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('../src/report.mjs', import.meta.url))],
    { env: { ...process.env, TS_ENV_FILE: file, TS_DATA_DIR: undefined }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(Object.keys(JSON.parse(run.stdout)), ['eightysix']); // that folder's list, not the repo's own data
});
