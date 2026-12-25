import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The bot speaks English in the chat and on the dashboard, and so does its code. What this looks for is a letter of a non-Latin
// script.
const NON_LATIN = /(?!\p{Script=Latin})\p{L}/u;
const SRC = fileURLToPath(new URL('../src/', import.meta.url));

const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? files(p) : /\.(mjs|html|json|txt)$/.test(e.name) ? [p] : [];
});

test('no letter of a non-Latin script is anywhere in the bot or the dashboard', () => {
  const all = files(SRC);
  for (const name of [path.join('dashboard', 'index.html'), 'commands.mjs', 'catalog.json']) assert.ok(all.some(f => f.endsWith(name)), `${name} is scanned`);
  const found = [];
  for (const f of all) {
    fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (NON_LATIN.test(line)) found.push(`${path.relative(SRC, f)}:${i + 1}`); });
  }
  assert.deepEqual(found, []);
});

// The page's script runs only in a browser, so its words are checked in the source: the note under the watching schedule
// says how far fast watching can be set, an error that checks got over says so, and counts go through plural() ("1
// check", not "1 checks").
test('the dashboard words its notes and counts plainly', () => {
  const html = fs.readFileSync(path.join(SRC, 'dashboard', 'index.html'), 'utf8');
  assert.match(html, /\nconst plural = \(n, one, many\) => /);
  assert.match(html, /'The bot checks DoorDash about 5 times a minute, for all its restaurants together, however short the intervals are\. /); // the first four go at once
  assert.match(html, /Fast watching can be set to at most 40 checks a minute/);
  assert.match(html, /Fast watching can be set to at most 30 checks a minute/);
  assert.match(html, /' · working again since'/);
  assert.match(html, /plural\(r\.ticks, 'check', 'checks'\)/);
  assert.match(html, /plural\(r\.appearances, 'table seen', 'tables seen'\)/);
  assert.match(html, /plural\(Number\(d\), 'day', 'days'\)} ahead/);
  assert.doesNotMatch(html, /fine since|saves (only )?up to/);
});
