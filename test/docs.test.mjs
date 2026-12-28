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
const RESTAURANTS = CATALOG.map(e => {
  const times = e.schedule.fastWindows.map(dropTime).map(spoken);
  return [e.name, e.about.replace(' \u00b7 ', ', '), e.platform === 'resy' ? 'Resy' : 'DoorDash', times.length ? list.format(times) : 'no fixed time'];
});

test('the README lists each restaurant that comes with the bot, where to book it and when its new tables come out', () => {
  const rows = read('README.md').split('\n').filter(line => /^\|.*\| (Resy|DoorDash) \|/.test(line));
  assert.deepEqual(rows, RESTAURANTS.map(cells => `| ${cells.join(' | ')} |`));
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
const pasted = file => read(file).split('\n').filter(line => /^(powershell|\/bin\/bash) -c /.test(line));
test('the picture guide has the same two lines to paste as the README', () => {
  assert.equal(pasted('README.md').length, 2);
  assert.deepEqual(pasted('docs/GUIDE.md'), pasted('README.md'));
});

// docs/index.html is the project's page on the web (GitHub Pages serves the docs folder). It says some things that stand in the README too,
// so a change there belongs into the page as well.
const CODES = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' };
const wordsOf = html => html.replace(/<[^>]*>/g, '').replace(/&(#\d+|\w+);/g, (all, code) => (code[0] === '#' ? String.fromCodePoint(code.slice(1)) : CODES[code] ?? all)).replace(/\s+/g, ' ').trim();
const plainly = text => text.replaceAll('\u2019', "'").replaceAll('\u201c', '"').replaceAll('\u201d', '"');
const each = (html, tag) => [...html.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>(.*?)</${tag}>`, 'gs'))].map(m => m[1]);
const page = () => read('docs/index.html');
const questionsOf = markdown => markdown.split('\n## Questions and answers\n')[1].split('\n## ')[0].split('\n### ').slice(1).map(part => {
  const [question, ...answer] = part.split('\n');
  return [question, answer.join(' ').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replaceAll('`', '').replace(/\s+/g, ' ').trim()];
});

test('the web page has the same lines to paste, restaurants and questions as the README', () => {
  assert.deepEqual(each(page(), 'code').map(wordsOf).filter(line => line.includes(' -c ')), pasted('README.md'));
  const rows = each(each(page(), 'tbody')[0], 'tr').map(row => [...each(row, 'th'), ...each(row, 'td')].map(wordsOf).map(plainly));
  assert.deepEqual(rows, RESTAURANTS);
  const asked = each(page().split('id="questions"')[1].split('</section>')[0], 'article')
    .map(a => [wordsOf(each(a, 'h3')[0]), each(a, 'p').map(wordsOf).join(' ')].map(plainly));
  assert.deepEqual(asked, questionsOf(read('README.md')));
});

test('what the web page tells a search engine about itself is what it says', () => {
  const [app, faq] = JSON.parse(page().match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1])['@graph'];
  assert.deepEqual([app['@type'], app.name, app.offers.price], ['SoftwareApplication', 'table-sniper', '0']);
  assert.equal(faq['@type'], 'FAQPage');
  assert.deepEqual(faq.mainEntity.map(q => [q.name, q.acceptedAnswer.text]), questionsOf(read('README.md')));
  const description = page().match(/<meta name="description" content="([^"]+)">/)[1];
  assert.ok(description.length <= 160, `${description.length} characters`);
  assert.match(page(), /<title>[^<]*Resy and DoorDash reservation bot[^<]*<\/title>/);
});

test('each link on the web page leads to something that is there', () => {
  const html = page();
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  let checked = 0;
  for (const [, name, link] of html.matchAll(/ (href|src|content)="([^"]+)"/g)) {
    const own = link.match(/^https:\/\/github\.com\/LucasKSJang\/table-sniper\/blob\/main\/([^#]+)(?:#(.+))?$/);
    if (own) {
      assert.ok(fs.existsSync(path.join(ROOT, own[1])), link);
      if (own[2]) assert.ok(anchorsOf(read(own[1])).includes(own[2]), link);
    } else if (name === 'href' && link.startsWith('#')) assert.ok(ids.includes(link.slice(1)), link);
    else if (link.startsWith('https://lucasksjang.github.io/table-sniper/')) assert.ok(fs.existsSync(path.join(ROOT, 'docs', new URL(link).pathname.slice('/table-sniper/'.length) || 'index.html')), link);
    else continue;
    checked++;
  }
  assert.ok(checked > 10, `${checked} links`);
});
