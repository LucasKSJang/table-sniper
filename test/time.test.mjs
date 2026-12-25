import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zonedParts, toMinutes, isTime, isDate, addDays, daysBetween, eveningOf, zonedToDate } from '../src/time.mjs';
import { DEFAULT_TIME_ZONE, isValidTimeZone, sameZone, setTimeZone, getTimeZone, zoneCity } from '../src/time.mjs';

test('zonedParts converts UTC to New York wall clock in EDT', () => {
  assert.deepEqual(zonedParts(new Date('2026-10-12T15:17:30Z')),
    { dateStr: '2026-10-12', timeStr: '11:17', minutes: 677, seconds: 30 });
});

test('zonedParts uses EST after DST ends on 2026-11-01', () => {
  assert.equal(zonedParts(new Date('2026-11-02T15:17:00Z')).timeStr, '10:17');
});

test('zonedParts rolls the date back across UTC midnight and prints midnight as 00', () => {
  const p = zonedParts(new Date('2026-10-13T03:30:00Z'));
  assert.equal(p.dateStr, '2026-10-12');
  assert.equal(p.timeStr, '23:30');
  assert.equal(zonedParts(new Date('2026-10-13T04:00:00Z')).timeStr, '00:00');
});

test('toMinutes, isTime and isDate validate strictly', () => {
  assert.equal(toMinutes('23:58'), 1438);
  assert.throws(() => toMinutes('24:00'));
  assert.equal(isTime('9:00'), false);
  assert.equal(isDate('2026-02-30'), false);
  assert.equal(isDate('2026-10-12'), true);
});

test('addDays and daysBetween cross month and year ends', () => {
  assert.equal(addDays('2026-10-31', 1), '2026-11-01');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(daysBetween('2026-10-12', '2026-10-26'), 14);
});

test('an evening runs until six in the morning, so a table after midnight belongs to the evening before', () => {
  const evening = (date, time) => eveningOf({ date, time });
  assert.deepEqual(['00:00', '05:59', '06:00', '19:00', '23:59'].map(time => evening('2027-01-01', time)), ['2026-12-31', '2026-12-31', '2027-01-01', '2027-01-01', '2027-01-01']);
  // The marks that stand in place of a time for a whole day, and a day without one, are no times.
  for (const time of ['*', '?', '$', '', null, undefined, '5:00', '25:00']) assert.equal(evening('2027-01-01', time), '2027-01-01', String(time));
  // What is no date stays what it is: it can come from a page or from a damaged file.
  for (const date of ['2026-13-40', '2026-02-30', 'tomorrow', '', null, undefined]) assert.equal(evening(date, '00:15'), date, String(date));
});

test('zonedToDate maps ET wall clock to the right instant on both sides of DST', () => {
  assert.equal(zonedToDate('2026-10-12T09:00').toISOString(), '2026-10-12T13:00:00.000Z');
  assert.equal(zonedToDate('2026-11-02T09:00').toISOString(), '2026-11-02T14:00:00.000Z');
  assert.throws(() => zonedToDate('2026-10-12 09:00'));
});

const at = s => new Date(s);
const iso = d => d.toISOString();
const SYD = 'Australia/Sydney';

test('New York is the zone until another is set', () => {
  assert.equal(DEFAULT_TIME_ZONE, 'America/New_York');
  assert.equal(getTimeZone(), 'America/New_York');
  assert.equal(zoneCity(), 'New York');
});

test('isValidTimeZone accepts IANA names and refuses offsets, typos and non-strings', () => {
  for (const z of ['America/New_York', 'Asia/Tokyo', 'Asia/Kolkata', 'Europe/Kyiv', 'America/Argentina/Buenos_Aires', 'UTC', 'Etc/GMT-9']) {
    assert.equal(isValidTimeZone(z), true, z);
  }
  for (const z of ['America/NewYork', 'New York', 'Mars/Phobos', '+09:00', '-0500', '', ' Asia/Tokyo', null, undefined, 9, {}]) {
    assert.equal(isValidTimeZone(z), false, String(z));
  }
});

test('sameZone compares what the names stand for, not what the clocks say today', () => {
  for (const name of ['America/New_York', 'US/Eastern', 'us/eastern']) assert.equal(sameZone(name, 'America/New_York'), true, name);
  assert.equal(sameZone('Japan', 'Asia/Tokyo'), true);
  // Toronto and Detroit have New York's time all year, and are zones of their own.
  for (const name of ['America/Toronto', 'America/Detroit', 'America/Chicago', 'Europe/London', 'UTC']) assert.equal(sameZone(name, 'US/Eastern'), false, name);
});

test('zoneCity names the city, and UTC for the UTC zones', () => {
  assert.deepEqual(['America/New_York', 'America/Argentina/Buenos_Aires', 'Asia/Kolkata', 'UTC', 'Etc/UTC', 'Etc/GMT-9', 'Etc/GMT+5'].map(z => zoneCity(z)),
    ['New York', 'Buenos Aires', 'Kolkata', 'UTC', 'UTC', 'UTC+9', 'UTC-5']);
});

test('setTimeZone changes the zone the helpers default to, and refuses an unknown one', t => {
  t.after(() => setTimeZone(DEFAULT_TIME_ZONE));
  setTimeZone('Asia/Tokyo');
  assert.equal(getTimeZone(), 'Asia/Tokyo');
  assert.equal(zoneCity(), 'Tokyo');
  assert.equal(zonedParts(at('2026-10-12T15:17:30Z')).dateStr, '2026-10-13');
  assert.equal(iso(zonedToDate('2026-10-12T09:00')), '2026-10-12T00:00:00.000Z');
  assert.throws(() => setTimeZone('Mars/Phobos'), /unknown time zone: Mars\/Phobos/);
  assert.equal(getTimeZone(), 'Asia/Tokyo');
});

// Kolkata is UTC+5:30.
test('zonedParts reads Tokyo and Kolkata, which keep one offset all year', () => {
  assert.deepEqual(zonedParts(at('2026-10-12T15:17:30Z'), 'Asia/Tokyo'), { dateStr: '2026-10-13', timeStr: '00:17', minutes: 17, seconds: 30 });
  assert.deepEqual(zonedParts(at('2026-10-12T15:17:30Z'), 'Asia/Kolkata'), { dateStr: '2026-10-12', timeStr: '20:47', minutes: 1247, seconds: 30 });
  assert.equal(zonedParts(at('2027-01-15T15:17:30Z'), 'Asia/Tokyo').timeStr, '00:17');
});

test('zonedToDate finds the instant in Tokyo and Kolkata', () => {
  assert.equal(iso(zonedToDate('2026-10-12T09:00', 'Asia/Tokyo')), '2026-10-12T00:00:00.000Z');
  assert.equal(iso(zonedToDate('2026-10-13T00:30', 'Asia/Tokyo')), '2026-10-12T15:30:00.000Z');
  assert.equal(iso(zonedToDate('2026-10-12T09:00', 'Asia/Kolkata')), '2026-10-12T03:30:00.000Z');
  assert.throws(() => zonedToDate('2026-02-30T09:00', 'Asia/Tokyo'), /bad datetime: 2026-02-30T09:00/);
});

test('on a spring-forward day a skipped time reads with the offset before the gap', () => {
  assert.equal(iso(zonedToDate('2027-03-14T01:59')), '2027-03-14T06:59:00.000Z');
  assert.equal(iso(zonedToDate('2027-03-14T02:30')), '2027-03-14T07:30:00.000Z'); // acts as 03:30 EDT
  assert.equal(iso(zonedToDate('2027-03-14T03:00')), '2027-03-14T07:00:00.000Z');
  assert.equal(iso(zonedToDate('2026-10-04T01:59', SYD)), '2026-10-03T15:59:00.000Z');
  assert.equal(iso(zonedToDate('2026-10-04T02:30', SYD)), '2026-10-03T16:30:00.000Z');
  assert.equal(iso(zonedToDate('2026-10-04T03:00', SYD)), '2026-10-03T16:00:00.000Z');
  assert.equal(iso(zonedToDate('2027-03-28T01:30', 'Europe/London')), '2027-03-28T01:30:00.000Z');
});

test('on a fall-back day a repeated time is its first occurrence', () => {
  assert.equal(iso(zonedToDate('2026-11-01T00:59')), '2026-11-01T04:59:00.000Z');
  assert.equal(iso(zonedToDate('2026-11-01T01:30')), '2026-11-01T05:30:00.000Z'); // EDT, not EST
  assert.equal(iso(zonedToDate('2026-11-01T02:00')), '2026-11-01T07:00:00.000Z');
  assert.equal(iso(zonedToDate('2027-04-04T02:30', SYD)), '2027-04-03T15:30:00.000Z');
  assert.equal(iso(zonedToDate('2027-04-04T03:00', SYD)), '2027-04-03T17:00:00.000Z');
  assert.deepEqual(['2027-04-03T15:30:00Z', '2027-04-03T16:30:00Z'].map(x => zonedParts(at(x), SYD).timeStr), ['02:30', '02:30']);
  assert.equal(iso(zonedToDate('2026-10-25T01:30', 'Europe/London')), '2026-10-25T00:30:00.000Z');
});

test('every minute of a switch day comes back as itself, except the skipped hour, which moves an hour later', () => {
  const days = [['America/New_York', '2027-03-14', 60], ['America/New_York', '2026-11-01', 0], [SYD, '2026-10-04', 60],
    [SYD, '2027-04-04', 0], ['Asia/Tokyo', '2026-10-04', 0], ['Asia/Kolkata', '2026-10-04', 0]];
  for (const [zone, day, skipped] of days) {
    let moved = 0;
    for (let m = 0; m < 1440; m++) {
      const hhmm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      const back = zonedParts(zonedToDate(`${day}T${hhmm}`, zone), zone);
      if (back.dateStr === day && back.timeStr === hhmm) continue;
      moved++;
      assert.deepEqual([back.dateStr, back.minutes], [day, m + 60], `${zone} ${day} ${hhmm}`);
    }
    assert.equal(moved, skipped, `${zone} ${day}`);
  }
});

// A computer set to another zone, or a CI runner in UTC, changes nothing.
test("the computer's own time zone changes nothing", () => {
  const SRC = fileURLToPath(new URL('../src/', import.meta.url));
  const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.(mjs|html)$/.test(e.name) ? [p] : [];
  });
  const LOCAL = /\.(get|set)(Hours|Minutes|Seconds|Date|Day|Month|FullYear)\(|getTimezoneOffset\(/;
  const found = files(SRC).flatMap(f => fs.readFileSync(f, 'utf8').split('\n')
    .flatMap((line, i) => (LOCAL.test(line) ? [`${path.relative(SRC, f)}:${i + 1}`] : [])));
  assert.deepEqual(found, []);
  const code = "const t = await import(process.argv[1]); console.log(JSON.stringify([t.zonedToDate('2026-11-01T01:30', 'America/New_York').toISOString(), t.zonedParts(new Date('2026-10-12T15:17:30Z'), 'Asia/Tokyo').timeStr]));";
  for (const TZ of ['UTC', 'Pacific/Kiritimati', 'America/Los_Angeles']) {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code, new URL('../src/time.mjs', import.meta.url).href],
      { env: { ...process.env, TZ }, encoding: 'utf8' });
    assert.deepEqual(JSON.parse(run.stdout), ['2026-11-01T05:30:00.000Z', '00:17'], `${TZ}: ${run.stderr}`);
  }
});

test('zonedToDate reads a far-future pause end such as 9999-12-31T23:59, and early years do not throw', () => {
  assert.equal(iso(zonedToDate('9999-12-31T23:59')), '+010000-01-01T04:59:00.000Z');
  assert.equal(iso(zonedToDate('9999-12-31T23:59', 'Asia/Tokyo')), '9999-12-31T14:59:00.000Z');
  assert.doesNotThrow(() => zonedToDate('0500-06-15T12:00', 'Asia/Tokyo'));
  assert.doesNotThrow(() => zonedToDate('1000-01-01T00:00'));
});

test('the New York-only names are gone', async () => {
  const time = await import('../src/time.mjs');
  const messages = await import('../src/messages.mjs');
  assert.deepEqual(['etParts', 'etToDate'].filter(k => k in time), []);
  assert.equal('fmtEt' in messages, false);
});
