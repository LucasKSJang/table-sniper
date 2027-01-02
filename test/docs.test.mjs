import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG } from '../src/catalog.mjs';
import { dropTime } from '../src/dashboard/board.mjs';
import { DIGEST_AT } from '../src/digest.mjs';
import { isNtfyTopic } from '../src/channels/ntfy.mjs';
import { bookedButtons, msg, watchAgainButtons } from '../src/messages.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replaceAll('\r\n', '\n');
const PAGES = ['README.md', 'CONTRIBUTING.md', 'docs/SETUP.md', 'docs/GUIDE.md'];

// 09:00 as "9 AM", and noon and midnight by their names.
const spoken = time => ({ '00:00': 'midnight', '12:00': 'noon' }[time]
  ?? `${Number(time.slice(0, 2)) % 12 || 12}${time.endsWith(':00') ? '' : time.slice(2)} ${time < '12:00' ? 'AM' : 'PM'}`);
const list = new Intl.ListFormat('en-GB', { type: 'conjunction' }); // without a comma before "and"
// How far ahead, as people say it. A restaurant that counts the day itself calls 20 days 21, and 29 days 30.
const ahead = days => ([29, 30].includes(days) ? '30 days' : days === 7 ? '1 week' : `${Math.ceil(days / 7)} weeks`);
// One restaurant puts out new tables by the month, which a time and a number of days can't say.
const BY_THE_MONTH = { ambassadors: 'mid-month, for all of the next month' };
const RESTAURANTS = CATALOG.map(e => {
  const time = list.format(e.schedule.fastWindows.map(dropTime).map(spoken));
  return [e.name, BY_THE_MONTH[e.id] ?? `${time || 'no time announced'}, ${ahead(e.daysAhead)} ahead`,
    e.platform === 'resy' ? 'Resy' : 'DoorDash', e.about.replace(' \u00b7 ', ', ')];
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

// All that the bot, its scripts and the setup can say, on one line. BLANK stands where they put a value in.
const BLANK = '\u0000';
const said = [...['src', 'scripts'].flatMap(dir => fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map(name => path.join(dir, name))), ...fs.readdirSync(ROOT)]
  .filter(name => /\.(mjs|html|sh|ps1|bat|command)$/.test(name)).map(read).join('\n')
  .replace(/['"`],\s*['"`]/g, ' ').replaceAll("\\'", "'").replaceAll('&quot;', '"').replace(/\$\{[^}]*\}|\$\w+/g, BLANK).replace(/\s+/g, ' ');
const isSaid = words => new RegExp(words.replace(/\.$/, '').split(' ').map(word => `(?:${word.replace(/[^\w\s]/g, '\\$&')}|\\S*${BLANK}\\S*)`).join(' ')).test(said);

// Someone who sees a message looks for its words in the guide.
test('the setup guide explains messages that the bot can show, by the words it has for them', () => {
  const others = ['Possible malware, Paste blocked', 'Sorry, this username is already taken.', 'Press any key to continue . . .',
    'npm.ps1 cannot be loaded because running scripts is disabled on this system.',
    'This script contains malicious content and has been blocked by your antivirus software.']; // of the Mac, Telegram and Windows
  const rows = read('docs/SETUP.md').split('\n## When something does not work\n')[1].split('\n## ')[0].split('\n').filter(line => line.startsWith('| "'));
  const messages = rows.flatMap(row => [...row.split(' | ')[0].matchAll(/"([^"]+)"/g)].map(m => m[1])).filter(words => !others.includes(words));
  assert.ok(messages.length > 20, `${messages.length} messages`);
  assert.deepEqual(messages.filter(words => !isSaid(words)), []);
  assert.equal(isSaid('The bot has won a table.'), false);
});

test("every text that names the hour of the evening's summary has the right one", () => {
  const hours = [...PAGES, 'docs/index.html', 'src/setup.mjs', 'src/digest.mjs'].flatMap(file => [...read(file).matchAll(/(?:every evening at|around) (\d+ [AP]M)/gi)].map(m => m[1]));
  assert.ok(hours.length > 4, `${hours.length} times`);
  assert.deepEqual([...new Set(hours)], [spoken(DIGEST_AT)]);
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

// Someone who has booked through a link looks for the button that they see, and after a tap by mistake for the way back.
test('the guides name the two buttons for a booking through a link by the words that are on them', () => {
  const labels = [bookedButtons('carbone', { date: '2027-01-15' }), watchAgainButtons('carbone', '2027-01-10T15:00:00.000Z')].map(([[button]]) => button.label);
  for (const file of ['README.md', 'docs/SETUP.md', 'docs/index.html']) assert.deepEqual(labels.filter(label => !plainly(read(file)).includes(`"${label}"`)), [], file);
});

test('the alert in the setup guide is one that the bot sends, with the button that is under it', () => {
  const table = { date: '2027-01-15', time: '19:30', partySize: 2 };
  const [[button]] = bookedButtons('carbone', table);
  const alert = `[Carbone] ${msg.slotAlert(table, 'https://resy.com/cities/new-york-ny/venues/carbone?date=2027-01-15&seats=2')}`;
  assert.ok(read('docs/SETUP.md').includes(`\n${alert}\n\n[ ${button.label} ]\n`), alert);
});

// The list that comes with the bot has New York restaurants only. A person in another city sees at once that the bot is for them too.
test('the README and the web page begin with the cities the bot works in, and say why its list is from New York', () => {
  const first = read('README.md').split('\n').find(line => line.startsWith('table-sniper is'));
  const top = page().match(/<p class="what">([^<]+)<\/p>/)[1];
  const cities = 'It works in New York, Los Angeles, Chicago, San Francisco, Miami and anywhere else restaurants take reservations on Resy or DoorDash.';
  for (const [where, text] of Object.entries({ 'the README': first, 'the web page': top })) assert.ok(text.includes(cities), `${where}: ${text}`);
  for (const file of ['README.md', 'docs/index.html']) assert.match(read(file), /New York was just the starting point because it[\u2019']s so hard to get a table there\./, file);
});

test('what the web page tells a search engine about itself is what it says', () => {
  const [app, faq] = JSON.parse(page().match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1])['@graph'];
  assert.deepEqual([app['@type'], app.name, app.offers.price], ['SoftwareApplication', 'table-sniper', '0']);
  assert.equal(faq['@type'], 'FAQPage');
  assert.deepEqual(faq.mainEntity.map(q => [q.name, q.acceptedAnswer.text]), questionsOf(read('README.md')));
  const meta = name => page().match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]+)">`))[1];
  const title = each(page(), 'title')[0];
  assert.match(title, /Resy and DoorDash reservation bot/);
  assert.ok(title.length <= 60 && meta('description').length <= 160, `${title.length} and ${meta('description').length} characters, and a search engine shows no more`);
  assert.deepEqual([meta('og:title'), meta('og:description')], [title, meta('description')]);
});

test('each link on the web page leads to something that is there', () => {
  const html = page();
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  let checked = 0;
  for (const [, name, link] of html.matchAll(/ (href|src|content)="([^"]+)"/g)) {
    const own = link.match(/^https:\/\/github\.com\/LucasKSJang\/table-sniper(?:\/blob\/main\/([^#]+))?(?:#(.+))?$/);
    if (own) {
      own[1] ??= 'README.md'; // which GitHub shows on the first page
      assert.ok(fs.existsSync(path.join(ROOT, own[1])), link);
      if (own[2]) assert.ok(anchorsOf(read(own[1])).includes(own[2]), link);
    } else if (name === 'href' && link.startsWith('#')) assert.ok(ids.includes(link.slice(1)), link);
    else if (link.startsWith('https://lucasksjang.github.io/table-sniper/')) assert.ok(fs.existsSync(path.join(ROOT, 'docs', new URL(link).pathname.slice('/table-sniper/'.length) || 'index.html')), link);
    else if (name !== 'content' && !/^[a-z]+:/.test(link)) assert.ok(fs.existsSync(path.join(ROOT, 'docs', link)), link);
    else continue;
    checked++;
  }
  assert.ok(checked > 10, `${checked} links`);
});

// Whoever tells a search engine about a change to the page (indexnow.org) names this file, and the search engine looks whether the key is there.
test('the key for telling search engines about the web page stands in the file that is named after it', () => {
  const [name, ...others] = fs.readdirSync(path.join(ROOT, 'docs')).filter(file => file.endsWith('.txt'));
  assert.deepEqual(others, []);
  assert.match(name, /^[0-9a-f]{32}\.txt$/);
  assert.equal(read(`docs/${name}`), name.replace('.txt', ''));
});

// Whoever takes over the code from the guide or from its picture would share it with everyone who does the same.
test('the ntfy topic that the guides show as an example is none that the bot takes', () => {
  for (const file of ['docs/SETUP.md', 'docs/index.html']) {
    const shown = read(file).match(/\b[a-z]{4}(?:-[a-z]{4}){3}\b/g);
    assert.ok(shown?.length, file);
    for (const topic of shown) assert.equal(isNtfyTopic(topic), false, `${file}: ${topic}`);
  }
});
