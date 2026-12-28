import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG } from '../src/catalog.mjs';
import { dropTime } from '../src/dashboard/board.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replaceAll('\r\n', '\n');
const PAGES = ['README.md', 'CONTRIBUTING.md', 'docs/SETUP.md', 'docs/GUIDE.md'];

// 09:00 as "9 AM", and noon and midnight by their names.
const spoken = time => ({ '00:00': 'midnight', '12:00': 'noon' }[time]
  ?? `${Number(time.slice(0, 2)) % 12 || 12}${time.endsWith(':00') ? '' : time.slice(2)} ${time < '12:00' ? 'AM' : 'PM'}`);
const list = new Intl.ListFormat('en-GB', { type: 'conjunction' }); // without a comma before "and"

test('the README lists each restaurant that comes with the bot, where to book it and when its new tables come out', () => {
  const rows = read('README.md').split('\n').filter(line => /^\|.*\| (Resy|DoorDash) \|/.test(line));
  assert.deepEqual(rows, CATALOG.map(e => {
    const times = e.schedule.fastWindows.map(dropTime).map(spoken);
    return `| ${e.name} | ${e.about.replace(' \u00b7 ', ', ')} | ${e.platform === 'resy' ? 'Resy' : 'DoorDash'} | ${times.length ? list.format(times) : 'no fixed time'} |`;
  }));
});

// The part of an address after the # that GitHub gives a heading.
const anchorsOf = markdown => {
  const seen = new Map();
  return markdown.replace(/^ *```.*?^ *```$/gms, '').split('\n').filter(line => /^#+ /.test(line)).map(line => {
    const name = line.replace(/^#+ /, '').toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-');
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    return n ? `${name}-${n}` : name;
  });
};
const linksOf = markdown => [...markdown.replace(/^ *```.*?^ *```$/gms, '').matchAll(/\]\(([^()\s]+)\)|(?:href|src|srcset)="([^"]+)"/g)].map(m => m[1] ?? m[2]);

test('each link and picture in the guides leads to a file, and to a heading in it, that is there', () => {
  let checked = 0;
  for (const page of PAGES) {
    for (const link of linksOf(read(page)).filter(l => !/^https?:/.test(l))) {
      const [file, anchor] = link.split('#');
      const target = file ? path.join(path.dirname(page), file) : page;
      assert.ok(fs.existsSync(path.join(ROOT, target)), `${page} links to ${link}`);
      if (anchor) assert.ok(anchorsOf(read(target)).includes(anchor), `${page} links to ${link}, and ${target} has no such heading`);
      checked++;
    }
  }
  assert.ok(checked > 50, `${checked} links`);
});

// test/install.test.mjs compares the README's lines with the scripts and the setup guide.
test('the picture guide has the same two lines to paste as the README', () => {
  const lines = file => read(file).split('\n').filter(line => /^(powershell|\/bin\/bash) -c /.test(line));
  assert.equal(lines('README.md').length, 2);
  assert.deepEqual(lines('docs/GUIDE.md'), lines('README.md'));
});
