import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { newRestaurant } from '../src/adding.mjs';
import { CATALOG, catalogEntry, fromCatalog, startingRules } from '../src/catalog.mjs';
import { ROOT, loadEnv } from '../src/env.mjs';
import { validateRules } from '../src/rules.mjs';
import { hasChrome } from '../scripts/start-chrome.mjs';
import { askText, askYesNo, mergeEnv, numbersIn, offerToOpen, runSetup, setupAfterInstall, writePrivate } from '../src/setup.mjs';
import { createStore } from '../src/store.mjs';
import { ANSWERS, SAVED } from './first-setup.mjs';

// Invented values: no real bot or chat.
const TELEGRAM = { TELEGRAM_BOT_TOKEN: '123456:new-invented-token', TELEGRAM_CHAT_ID: '42' };
// A list someone made their own: wanted times and an auto-book rule at Carbone, and a restaurant added from its link.
const OWN = {
  version: 2, alertSameTableAgain: false, pauses: [],
  restaurants: [
    fromCatalog(catalogEntry('carbone'), { enabled: true, linkOnly: false, wants: [{ days: ['fri', 'sat'], timeFrom: '18:00', timeTo: '21:00' }],
      rules: [{ id: 'r1', type: 'auto', dateFrom: '2027-01-04', dateTo: '2027-01-08', timeFrom: null, timeTo: null, maxChargeUsd: 50 }] }),
    newRestaurant({ platform: 'resy', name: 'Dinner Place', resy: { venueId: 4242, slug: 'dinner-place', location: 'new-york-ny' } }, new Set()),
  ],
};

const KEEP = 'Keep your restaurant list as it is?';
const WHICH = 'Which ones should the bot watch?';
const WRITE = 'Save these settings?';
const NOT_A_ZONE = "That isn't a time zone name, like America/New_York or Europe/London.";
const POSIX = { skip: process.platform === 'win32' && 'Windows has no such file modes' };
const LINKS = { skip: !canLink() && 'this Windows lets nobody but an administrator make a link' };
const nothing = async () => ({}); // no setting changes
const pause = id => ({ id, from: '2027-01-02T10:00', to: null, source: 'telegram' });
const read = file => fs.readFileSync(file, 'utf8');
const mode = file => fs.statSync(file).mode & 0o777;
// Only the user can read it. On Windows that is up to its folder.
const assertPrivate = (file, why) => { if (process.platform !== 'win32') assert.equal(mode(file), 0o600, why); };

function canLink() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-link-'));
  try { fs.symlinkSync('nowhere', path.join(dir, 'link')); return true; } catch { return false; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function tempFolder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-setup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Someone at the prompt who gives these answers in turn; after the last one the input has ended. An answer can be a function
// that gives it: what happens elsewhere while they think. screen is what they see: what the wizard says, and each question
// with the hint its prompt adds and the answer typed after it. said is what came since the last question, and before holds
// the same for each question.
function person(answers) {
  const p = {
    asked: [], screen: [], said: [], before: {}, left: [...answers],
    say: text => { p.screen.push(text); p.said.push(text); },
    ask: async (question, { choices, defaultValue } = {}) => {
      p.asked.push(question);
      p.before[question] = p.said.splice(0).join('\n');
      const hint = `${choices ? ` (${choices.join('/')})` : ''}${defaultValue ? ` [${defaultValue}]` : ''}`;
      if (!p.left.length) throw new Error('closed');
      const next = p.left.shift();
      const answer = typeof next === 'function' ? next() : next;
      p.screen.push(`${question}${hint} ${answer}`);
      return answer;
    },
  };
  return p;
}

// The wizard's two files in a folder of their own, there from the start when a text is given.
function files(t, { env, rules } = {}) {
  const dir = tempFolder(t);
  const at = { dir, envFile: path.join(dir, '.env'), dataDir: path.join(dir, 'data'), rulesFile: path.join(dir, 'data', 'rules.json') };
  if (env !== undefined) fs.writeFileSync(at.envFile, env);
  if (rules !== undefined) {
    fs.mkdirSync(at.dataDir);
    fs.writeFileSync(at.rulesFile, typeof rules === 'string' ? rules : JSON.stringify(rules, null, 2));
  }
  return at;
}
const rulesIn = at => JSON.parse(read(at.rulesFile));
const onIn = at => rulesIn(at).restaurants.filter(x => x.enabled).map(x => x.id);
// What the running bot writes, from its dashboard or the phone.
const botWrites = (at, rules) => { createStore(at.dataDir).writeRules(rules, 'dashboard'); };
const contents = at => Object.fromEntries(fs.readdirSync(at.dir, { recursive: true }).map(name => path.join(at.dir, name))
  .filter(f => fs.statSync(f).isFile()).map(f => [path.relative(at.dir, f), read(f)]));

// One run of the wizard. channelSteps, the part that asks about the alert apps, is a stand-in that asks nothing.
const everyQuestion = [];
async function setup(at, answers, { channelSteps = async () => TELEGRAM, systemZone = 'America/New_York', platform = 'darwin',
  environment, app, hasChrome, home, wizard = runSetup } = {}) {
  const p = person(answers);
  try {
    const { wrote, upToDate, canOpen } = await wizard({ ask: p.ask, say: p.say, envFile: at.envFile, dataDir: at.dataDir, channelSteps, systemZone, platform, environment, app, hasChrome, home });
    assert.deepEqual(p.left, [], 'every answer was asked for');
    return { wrote, upToDate, canOpen, asked: p.asked, screen: p.screen.join('\n'), before: p.before, summary: p.before[WRITE], end: p.said.join('\n') };
  } finally {
    everyQuestion.push(...p.asked);
  }
}

test('writes .env mode 600 and valid rules', async t => {
  const at = files(t, { env: 'FOO=1\n' });
  fs.chmodSync(at.envFile, 0o644);
  const run = await setup(at, ['', '7,15', '4', '2,4', 'yes']);
  assert.equal(run.wrote, true);
  assertPrivate(at.envFile);
  assertPrivate(`${at.envFile}.bak`);
  const rules = rulesIn(at);
  assert.equal(validateRules(rules).ok, true);
  assert.equal(rules.timeZone, 'America/New_York');
  assert.equal(rules.alertSameTableAgain, true);
  assert.deepEqual(rules.restaurants.map(x => x.id), CATALOG.map(e => e.id));
  const on = rules.restaurants.filter(x => x.enabled);
  assert.deepEqual(on.map(x => [x.id, x.linkOnly, x.testMode, x.partySize, x.partySizes]),
    [['carbone', true, true, 4, [4]], ['lilia', true, true, 2, [2, 4]]]);
  assert.equal(createStore(at.dataDir).readEvents().at(-1).source, 'setup');
});

test('an .env that does not change becomes private all the same, with no copy and in the same file', POSIX, async t => {
  const at = files(t, { env: 'FOO=1\n' });
  await setup(at, ['', '7,15', '4', '2,4', 'yes']);
  const { ino } = fs.statSync(at.envFile);
  for (const [platform, want] of [['darwin', 0o600], ['win32', 0o644]]) { // Windows has no such mode to set
    fs.chmodSync(at.envFile, 0o644);
    await setup(at, ['', '', 'yes'], { platform });
    assert.equal(mode(at.envFile), want, platform);
  }
  assert.equal(fs.statSync(at.envFile).ino, ino);
  assert.equal(fs.existsSync(`${at.envFile}.bak-2`), false);
});

test('keeps unknown keys and backs up the old file', async t => {
  const old = '# mine\nFOO=1\nTELEGRAM_BOT_TOKEN=old\n';
  const at = files(t, { env: old });
  await setup(at, ['', '', 'yes']);
  assert.equal(read(at.envFile), '# mine\nFOO=1\nTELEGRAM_BOT_TOKEN=123456:new-invented-token\nTELEGRAM_CHAT_ID=42\n');
  assert.equal(read(`${at.envFile}.bak`), old);
});

// EST has no summer time, so from March the bot would look an hour late: names without a / are not what they seem.
test('asks again for a bad zone', async t => {
  const refused = ['New York', '+09:00', 'EST', 'est', 'EST5EDT', 'GMT', 'Japan'];
  const at = files(t);
  const run = await setup(at, [...refused, 'Europe/Paris', 'yes']);
  assert.equal(run.screen.split(NOT_A_ZONE).length - 1, refused.length);
  assert.equal(rulesIn(at).timeZone, 'Europe/Paris');
});

test('UTC is a zone too', async t => {
  const at = files(t);
  await setup(at, ['utc', 'yes']);
  assert.equal(rulesIn(at).timeZone, 'UTC');
});

test('a zone that would be refused is not suggested', async t => {
  const run = await setup(files(t), ['', 'Europe/Paris', 'yes'], { systemZone: 'EST' });
  assert.doesNotMatch(run.screen, /EST/);
});

test('refuses more than five restaurants', async t => {
  const at = files(t);
  const run = await setup(at, ['', '1,2,3,4,5,6', '1,2,3,4,5', '', '', '', '', '', 'yes']);
  assert.equal(run.asked.filter(q => q === WHICH).length, 2);
  assert.match(run.before[WHICH], /up to 5 restaurants/);
  assert.doesNotMatch(run.screen, /[Ss]witch one off/, 'the wizard has no switch');
  assert.deepEqual(onIn(at), ['eightysix', 'oresh', 'cornerstore', 'strakers', 'torrisi']);
});

test('party sizes must be 1-3 sizes from 1 to 8', async t => {
  const refused = ['0', '9', '2,9', '1,2,3,4', 'two', '2-4', '1.5', ','];
  const at = files(t);
  const run = await setup(at, ['', '7', ...refused, '4, 2,2', 'yes']);
  assert.equal(run.asked.filter(q => q.includes('Carbone')).length, refused.length + 1);
  const carbone = rulesIn(at).restaurants.find(x => x.id === 'carbone');
  assert.deepEqual([carbone.partySize, carbone.partySizes], [4, [4, 2]], 'in the order typed, each once');
});

test('a chosen restaurant passes validation with the default party size', async t => {
  const at = files(t);
  await setup(at, ['', '7', '', 'yes']);
  const rules = rulesIn(at);
  assert.equal(validateRules(rules).ok, true);
  const carbone = rules.restaurants.find(x => x.id === 'carbone');
  assert.deepEqual([carbone.enabled, carbone.partySize, carbone.partySizes], [true, 2, [2]]);
});

test('offers no catalog outside New York', async t => {
  const at = files(t);
  const run = await setup(at, ['Europe/London', 'yes']);
  for (const e of CATALOG) assert.ok(!run.screen.includes(e.name), e.name);
  assert.match(run.screen, /Add a restaurant/);
  const rules = rulesIn(at);
  assert.equal(validateRules(rules).ok, true);
  assert.deepEqual([rules.timeZone, rules.restaurants], ['Europe/London', []]);
});

test('US/Eastern counts as New York', async t => {
  const at = files(t);
  const run = await setup(at, ['US/Eastern', '7', '', 'yes']);
  assert.match(run.screen, /Carbone/);
  const rules = rulesIn(at);
  assert.equal(rules.timeZone, 'US/Eastern');
  // Read in New York's time, the catalog's release times hold.
  assert.deepEqual(rules.restaurants.find(x => x.id === 'carbone').schedule.fastWindows, [{ start: '09:58', end: '10:05' }]);
});

test('the list says what each restaurant is, where it takes bookings and when its tables are released', async t => {
  const { screen } = await setup(files(t), ['', '', 'yes']);
  const listed = screen.split('\n').filter(line => /^[ \d]\d\. .* · /.test(line));
  assert.equal(listed.length, 15);
  assert.equal(listed[0], ' 1. The Eighty Six: Steakhouse · West Village, DoorDash at 9:00 AM, 5:00 PM, 12:00 AM');
  assert.equal(listed[2], ' 3. The Corner Store: American · SoHo, DoorDash, no set release time');
  assert.equal(listed[14], '15. Lilia: Italian · Williamsburg, Resy at 10:00 AM');
});

test('only numbers from the list choose restaurants, and an empty answer chooses none', async t => {
  const refused = ['all', '16', '0', '1,16', 'Carbone', ','];
  const at = files(t);
  const run = await setup(at, ['', ...refused, '1, 7,7', '', '', 'yes']);
  assert.equal(run.screen.split('Please type numbers from 1 to 15').length - 1, refused.length);
  assert.deepEqual(rulesIn(at).restaurants.filter(x => x.enabled).map(x => x.id), ['eightysix', 'carbone']);
  for (const none of ['', 'None']) {
    const empty = files(t);
    const { screen } = await setup(empty, ['', none, 'yes']);
    assert.deepEqual(rulesIn(empty).restaurants, CATALOG.map(e => fromCatalog(e)));
    assert.doesNotMatch(screen, /party size/, 'there is no size to ask for');
  }
});

test('party sizes are asked in the order chosen, and the list keeps its own', async t => {
  const at = files(t);
  const run = await setup(at, ['', '15,1', '3', '4', 'yes']);
  assert.deepEqual(run.asked.map(q => ['Lilia', 'The Eighty Six'].find(name => q.includes(name))).filter(Boolean), ['Lilia', 'The Eighty Six']);
  assert.deepEqual(rulesIn(at).restaurants.filter(x => x.enabled).map(x => [x.name, x.partySizes]), [['The Eighty Six', [4]], ['Lilia', [3]]]);
});

// Torrisi, Carbone and Lilia release their tables at the same time. Watched for this many party sizes, they need more checks
// than the rules allow. Said only at the end, that would cost the person every answer, the alert apps' included.
test('restaurants that need too many checks at one time are chosen again, before the alert apps', async t => {
  const at = files(t);
  const channelSteps = async ({ ask }) => { await ask('Alert apps?'); return TELEGRAM; };
  const run = await setup(at, ['', '5,7,8,15', '2,4,6', '2,4', '2', '2,4', '5,7,15', '2', '2,4', '2,4', '', 'yes'], { channelSteps });
  assert.match(run.before[WHICH], /Torrisi, Carbone and Lilia/, 'those at one time, and not Tatiana');
  assert.match(run.before[WHICH], /fewer party sizes/);
  assert.doesNotMatch(run.screen, /fast watching|[Ss]witch one off/, 'the wizard can do neither');
  assert.equal(run.asked.indexOf('Alert apps?'), run.asked.length - 2);
  assert.deepEqual(rulesIn(at).restaurants.filter(x => x.enabled).map(x => x.partySizes), [[2], [2, 4], [2, 4]]);
});

// Only a mistake in the bot's own list can do this, so a copy of the source is given one.
test('a list refused for more than the choice stops the wizard, whatever is chosen', async t => {
  const dir = tempFolder(t);
  fs.cpSync(path.join(ROOT, 'src'), path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'catalog.json'), JSON.stringify(CATALOG.map(e => (e.id === 'strakers' ? { ...e, daysAhead: 99 } : e))));
  const { runSetup: wizard } = await import(pathToFileURL(path.join(dir, 'src', 'setup.mjs')));
  for (const answers of [['', '7', ''], ['', '']]) {
    const at = files(t);
    const run = await setup(at, answers, { wizard, channelSteps: () => assert.fail('the alert apps were asked about') });
    assert.equal(run.wrote, false);
    assert.match(run.end, /strakers: daysAhead must be 0-45\nNothing was saved\.$/);
    assert.deepEqual(contents(at), {});
  }
});

test('a second run keeps the list unless told otherwise', async t => {
  const kept = files(t, { rules: OWN });
  await setup(kept, ['Europe/London', 'yes', 'yes']);
  assert.deepEqual(rulesIn(kept), { ...OWN, timeZone: 'Europe/London' });
  assert.equal(fs.existsSync(`${kept.rulesFile}.bak`), false);

  const replaced = files(t, { rules: OWN });
  const old = read(replaced.rulesFile);
  await setup(replaced, ['', 'no', '1,15', '', '', 'yes']);
  const rules = rulesIn(replaced);
  assert.deepEqual([rules.restaurants.length, rules.alertSameTableAgain], [15, false], "the switch is not the list's");
  assert.deepEqual(rules.restaurants.filter(x => x.enabled).map(x => x.id), ['eightysix', 'lilia']);
  assert.equal(read(`${replaced.rulesFile}.bak`), old);
});

test('a list replaced twice is still on disk, under the name the summary gave', async t => {
  const at = files(t, { rules: OWN });
  const first = await setup(at, ['', 'no', '1', '', 'yes']);
  const between = rulesIn(at);
  const second = await setup(at, ['', 'no', '7', '', 'yes']);
  assert.deepEqual(JSON.parse(read(`${at.rulesFile}.bak`)), OWN);
  assert.deepEqual(JSON.parse(read(`${at.rulesFile}.bak-2`)), between);
  assert.match(first.summary, /kept as rules\.json\.bak\.$/m);
  assert.match(second.summary, /kept as rules\.json\.bak-2\.$/m);
});

test('a token changed twice is still on disk, under the name the summary gave', async t => {
  const at = files(t, { env: 'TELEGRAM_BOT_TOKEN=one\n' });
  const change = token => setup(at, ['', '', 'yes'], { channelSteps: async () => ({ TELEGRAM_BOT_TOKEN: token }) });
  const summaries = [(await change('two')).summary, (await change('three')).summary];
  assert.deepEqual(['', '.bak', '.bak-2'].map(end => read(`${at.envFile}${end}`)),
    ['TELEGRAM_BOT_TOKEN=three\n', 'TELEGRAM_BOT_TOKEN=one\n', 'TELEGRAM_BOT_TOKEN=two\n']);
  assert.match(summaries[0], /kept as \.env\.bak\.$/m);
  assert.match(summaries[1], /kept as \.env\.bak-2\.$/m);
});

test('a copy someone made by hand is not touched', async t => {
  const at = files(t, { env: 'FOO=1\n', rules: OWN });
  fs.writeFileSync(`${at.envFile}.bak`, 'mine\n');
  fs.writeFileSync(`${at.rulesFile}.bak`, 'mine too\n');
  await setup(at, ['', 'no', '', 'yes']);
  assert.deepEqual([read(`${at.envFile}.bak`), read(`${at.rulesFile}.bak`)], ['mine\n', 'mine too\n']);
  assert.equal(read(`${at.envFile}.bak-2`), 'FOO=1\n');
  assert.deepEqual(JSON.parse(read(`${at.rulesFile}.bak-2`)), OWN);
});

test('.env is neither copied nor written when no setting in it changes', async t => {
  const env = '# mine\nTELEGRAM_BOT_TOKEN="123456:new-invented-token"\nTELEGRAM_CHAT_ID=42\n';
  const at = files(t, { env });
  const { ino } = fs.statSync(at.envFile);
  const run = await setup(at, ['', '', 'yes']); // the same token and chat again
  assert.deepEqual([read(at.envFile), fs.statSync(at.envFile).ino], [env, ino]);
  assert.equal(fs.existsSync(`${at.envFile}.bak`), false);
  assert.match(run.summary, /Settings that change in \.env: none, so this file is not written$/m);
  assert.ok(!run.summary.includes(at.envFile), 'and it is not among the files to write');
  const bare = files(t);
  await setup(bare, ['', '', 'yes'], { channelSteps: async () => ({ NTFY_SERVER: '' }) });
  assert.equal(fs.existsSync(bare.envFile), false, 'nor made for a setting that stays empty');
});

test('a pause stays when the list is replaced, one from the phone meanwhile included', async t => {
  const both = [pause('p1'), pause('p2')];
  const at = files(t, { rules: { ...OWN, pauses: both.slice(0, 1) } });
  await setup(at, ['', 'no', '7', '', 'yes'], { channelSteps: async () => { botWrites(at, { ...OWN, pauses: both }); return {}; } });
  assert.deepEqual(rulesIn(at).pauses, both);
  assert.deepEqual(onIn(at), ['carbone']);
});

const EMPTY = { version: 2, timeZone: 'Europe/London', alertSameTableAgain: false, pauses: [pause('p1')], restaurants: [] };

// The wizard itself sends people to the dashboard to add a restaurant, and the alert apps take a while.
test('an empty list outside New York stays, with whatever is added to it meanwhile', async t => {
  const at = files(t, { rules: EMPTY });
  const added = { ...EMPTY, restaurants: [OWN.restaurants[1]] };
  const run = await setup(at, ['', 'yes'], { channelSteps: async () => { botWrites(at, added); return {}; } });
  assert.deepEqual(rulesIn(at), added);
  assert.equal(fs.existsSync(`${at.rulesFile}.bak`), false);
  assert.match(run.summary, /1 restaurant, none switched on/, 'the summary knows of it');
});

test('an empty list outside New York changes only its zone, and the summary says it is empty', async t => {
  const at = files(t, { rules: EMPTY });
  const run = await setup(at, ['Europe/Paris', 'yes']);
  assert.ok(!run.asked.includes(KEEP));
  assert.deepEqual(rulesIn(at), { ...EMPTY, timeZone: 'Europe/Paris' });
  assert.match(run.summary, /your list is empty/);
  assert.doesNotMatch(run.summary, /0 restaurants|as it is|becomes|replaced/);
});

test('in New York an empty list leads straight to choosing, and what was added meanwhile is copied', async t => {
  const at = files(t, { rules: EMPTY });
  const added = { ...EMPTY, restaurants: [OWN.restaurants[1]] };
  const run = await setup(at, ['America/New_York', '7', '', 'yes'], { channelSteps: async () => { botWrites(at, added); return {}; } });
  assert.ok(!run.asked.includes(KEEP));
  assert.deepEqual(onIn(at), ['carbone']);
  assert.deepEqual([rulesIn(at).alertSameTableAgain, rulesIn(at).pauses], [false, EMPTY.pauses]);
  assert.deepEqual(JSON.parse(read(`${at.rulesFile}.bak`)), added);
  assert.match(run.summary, /replaced, and kept as rules\.json\.bak\.$/m);
});

// Whoever starts the bot before the setup has the list it starts with. Enter at the question about it, the usual answer, kept
// that one, and they never got to choose.
test('a list that is still the one the bot starts with leads straight to choosing', async t => {
  const started = (change = () => {}) => {
    const at = files(t);
    const list = createStore(at.dataDir).readRules(); // the first start makes the file
    change(list);
    fs.writeFileSync(at.rulesFile, JSON.stringify(list, null, 2));
    return at;
  };
  for (const [timeZone, zone] of [[undefined, ''], ['Asia/Tokyo', 'America/New_York']]) {
    const at = started(list => { list.timeZone = timeZone; });
    const run = await setup(at, [zone, '7', '', 'yes']);
    assert.ok(!run.asked.includes(KEEP), timeZone);
    assert.deepEqual(onIn(at), ['carbone']);
    assert.match(run.summary, /replaced, and kept as rules\.json\.bak\.$/m);
  }
  // With none chosen it is no new list: only the zone is written.
  const none = started();
  const { summary } = await setup(none, ['', '', 'yes']);
  assert.doesNotMatch(summary, /replaced/);
  assert.deepEqual(contents(none)[path.join('data', 'rules.json')], JSON.stringify({ ...startingRules(), timeZone: 'America/New_York' }, null, 2));
  assert.equal(fs.existsSync(`${none.rulesFile}.bak`), false);
  // Elsewhere the list starts empty, as it does without the bot's first start.
  const london = started();
  assert.ok(!(await setup(london, ['Europe/London', 'yes'])).asked.includes(KEEP));
  assert.deepEqual(rulesIn(london).restaurants, []);
  for (const [what, change] of Object.entries({
    'one switched on': list => { list.restaurants[3].enabled = true; },
    'another party size': list => { Object.assign(list.restaurants[3], { partySize: 4, partySizes: [4] }); },
    'one taken out': list => { list.restaurants.pop(); }, 'one added': list => { list.restaurants.push(OWN.restaurants[1]); },
    'another order': list => { list.restaurants.reverse(); }, 'a pause': list => { list.pauses.push(pause('p1')); },
    'the switch for alerts': list => { list.alertSameTableAgain = false; },
  })) {
    assert.ok((await setup(started(change), ['', '', 'yes'])).asked.includes(KEEP), `with ${what} it is the user's`);
  }
});

test('the last words name the copies the summary could not know of', async t => {
  const at = files(t);
  const meanwhile = () => { botWrites(at, OWN); fs.writeFileSync(at.envFile, 'FOO=1\n'); return 'yes'; };
  const run = await setup(at, ['', '7', '', meanwhile]);
  assert.doesNotMatch(run.summary, /\.bak/);
  assert.match(run.end, /^The \.env that was there until now is kept as \.env\.bak\.$/m);
  assert.match(run.end, /^The list that was there until now is kept as rules\.json\.bak\.$/m);
  assert.deepEqual([read(`${at.envFile}.bak`), JSON.parse(read(`${at.rulesFile}.bak`))], ['FOO=1\n', OWN]);
  const known = await setup(files(t, { env: 'FOO=1\n', rules: OWN }), ['', 'no', '7', '', 'yes']);
  assert.doesNotMatch(known.end, /\.bak/, 'the summary has said those');
});

test('a list replaced by an equal one is not copied', async t => {
  const at = files(t);
  await setup(at, ['', '7', '', 'yes']);
  const run = await setup(at, ['', 'no', '7', '', 'yes']);
  assert.equal(fs.existsSync(`${at.rulesFile}.bak`), false);
  assert.doesNotMatch(run.summary, /replaced/);
});

// A file can be busy for a moment on Windows, and the writing then waits (store.mjs withRetry).
test('what the bot writes while the files are being written is not lost', async t => {
  const added = [...OWN.restaurants, { ...OWN.restaurants[1], id: 'late', name: 'Late Place' }];
  for (const [answers, busy, copies] of [
    [['', '', 'yes'], '.env', []],
    [['', 'no', '7', '', 'yes'], '.env', [{ ...OWN, pauses: [pause('p1')], restaurants: added }]],
    [['', 'no', '7', '', 'yes'], 'rules.json.bak', [OWN, { ...OWN, pauses: [pause('p1')], restaurants: added }]],
  ]) {
    const at = files(t, { env: 'TELEGRAM_BOT_TOKEN=old\n', rules: OWN });
    const real = fs.renameSync;
    let bot = () => { bot = null; fs.writeFileSync(at.rulesFile, JSON.stringify({ ...OWN, pauses: [pause('p1')], restaurants: added })); };
    const waits = t.mock.method(fs, 'renameSync', (from, to) => {
      if (path.basename(to) === busy) bot?.();
      return real(from, to);
    });
    const run = await setup(at, answers);
    waits.mock.restore();
    const what = `${answers[1] || 'kept'}, while ${busy} is written`;
    assert.deepEqual(rulesIn(at).pauses, [pause('p1')], what);
    assert.deepEqual(copies.map((_, i) => JSON.parse(read(`${at.rulesFile}.bak${i ? `-${i + 1}` : ''}`))), copies, what);
    if (!copies.length) assert.deepEqual(rulesIn(at).restaurants, added, what);
    assert.equal(run.end.includes('kept as rules.json.bak-2.'), copies.length === 2, what);
  }
});

test('the question about the list says what a no leads to', async t => {
  const off = OWN.restaurants.map(x => ({ ...x, enabled: false }));
  const newYork = await setup(files(t, { rules: { ...OWN, restaurants: off } }), ['', '', 'yes']);
  assert.match(newYork.before[KEEP], /2 restaurants, none switched on/);
  assert.match(newYork.before[KEEP], /you choose from the New York restaurants/);
  const london = await setup(files(t, { rules: OWN }), ['Europe/London', '', 'yes']);
  assert.match(london.before[KEEP], /2 restaurants, 1 switched on/);
  assert.match(london.before[KEEP], /your new list starts empty/);
});

test("the zone suggested is the computer's on a first run, and the list's on a second", async t => {
  const first = files(t);
  await setup(first, ['', 'yes'], { systemZone: 'Asia/Tokyo' });
  assert.equal(rulesIn(first).timeZone, 'Asia/Tokyo');
  for (const [timeZone, want] of [['Europe/Paris', 'Europe/Paris'], [undefined, 'America/New_York']]) {
    const at = files(t, { rules: { ...OWN, timeZone } });
    await setup(at, ['', '', 'yes'], { systemZone: 'Asia/Tokyo' });
    assert.equal(rulesIn(at).timeZone, want);
  }
});

test('the alert apps are asked about with the settings already in .env', async t => {
  const given = [];
  const channelSteps = async ({ env }) => { given.push(env); return {}; };
  await setup(files(t, { env: '# mine\nFOO=1\nTELEGRAM_BOT_TOKEN="123:old"\n' }), ['', '', 'yes'], { channelSteps });
  await setup(files(t), ['', '', 'yes'], { channelSteps });
  assert.deepEqual(given, [{ FOO: '1', TELEGRAM_BOT_TOKEN: '123:old' }, {}]);
});

// The bot may be running on a second run, and setting up an app takes minutes: a pause can come from the phone meanwhile.
test('what changes in the two files while the questions are answered is kept', async t => {
  const at = files(t, { env: 'FOO=1\n', rules: OWN });
  const channelSteps = async () => {
    botWrites(at, { ...OWN, pauses: [pause('p1')] });
    fs.appendFileSync(at.envFile, 'TS_DASHBOARD_PORT=8700\n');
    return { NTFY_TOPIC: 'invented' };
  };
  const run = await setup(at, ['Europe/London', '', 'yes'], { channelSteps });
  assert.deepEqual(rulesIn(at), { ...OWN, pauses: [pause('p1')], timeZone: 'Europe/London' });
  assert.equal(read(at.envFile), 'FOO=1\nTS_DASHBOARD_PORT=8700\nNTFY_TOPIC=invented\n');
  assert.ok(run.end.includes('http://127.0.0.1:8700'), 'and what is said goes by it');
});

test('a line added to .env while its copy is being written is not lost', async t => {
  const at = files(t, { env: 'TELEGRAM_BOT_TOKEN=old\n' });
  const real = fs.renameSync;
  let edit = () => { edit = null; fs.appendFileSync(at.envFile, 'MINE=1\n'); };
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(to) === '.env.bak') edit?.();
    return real(from, to);
  });
  await setup(at, ['', '', 'yes']);
  assert.equal(read(at.envFile), 'TELEGRAM_BOT_TOKEN=123456:new-invented-token\nMINE=1\nTELEGRAM_CHAT_ID=42\n');
  assert.equal(read(`${at.envFile}.bak-2`), 'TELEGRAM_BOT_TOKEN=old\nMINE=1\n');
});

test("a list that is moved away while the questions are answered is written again, or leaves what is the bot's", async t => {
  const own = { ...OWN, pauses: [pause('p1')] };
  const kept = files(t, { rules: own });
  await setup(kept, ['Europe/London', '', 'yes'], { channelSteps: async () => { fs.rmSync(kept.rulesFile); return {}; } });
  assert.deepEqual(rulesIn(kept), { ...own, timeZone: 'Europe/London' });
  const replaced = files(t, { rules: own });
  await setup(replaced, ['', 'no', '7', '', 'yes'], { channelSteps: async () => { fs.rmSync(replaced.rulesFile); return {}; } });
  assert.deepEqual(onIn(replaced), ['carbone']);
  assert.deepEqual([rulesIn(replaced).alertSameTableAgain, rulesIn(replaced).pauses], [false, own.pauses]);
});

test('a list that breaks before the writing is left alone, and nothing is written', async t => {
  const broken = '{"version": 2,';
  for (const list of [[''], ['no', '']]) {
    for (const late of [false, true]) { // while the alert apps are set up, or after the summary
      const at = files(t, { rules: OWN });
      const breaks = () => { fs.writeFileSync(at.rulesFile, broken); return 'yes'; };
      const channelSteps = async () => { if (!late) breaks(); return TELEGRAM; };
      const run = await setup(at, ['', ...list, ...(late ? [breaks] : [])], { channelSteps });
      assert.equal(run.wrote, false);
      assert.match(run.end, /not valid JSON/);
      assert.match(run.end, /Nothing was saved\./);
      assert.deepEqual(contents(at), { [path.join('data', 'rules.json')]: broken });
    }
  }
});

// Someone can start the bot in another window before the wizard is done, and its first start makes a list.
test('a list that appears while the questions are answered is copied before the new one takes its place', async t => {
  const at = files(t);
  const run = await setup(at, ['', '7', '', 'yes'], { channelSteps: async () => { botWrites(at, OWN); return {}; } });
  assert.match(run.summary, /replaced, and kept as rules\.json\.bak\.$/m);
  assert.deepEqual(JSON.parse(read(`${at.rulesFile}.bak`)), OWN);
  assert.equal(rulesIn(at).restaurants.length, 15);
});

test('a restaurant list that cannot be read stops the wizard before its first question', async t => {
  const refused = { ...OWN, restaurants: [{ ...OWN.restaurants[0], partySize: 9 }] };
  for (const [rules, why] of [['{"version": 2,', /not valid JSON/], [refused, /partySize must be 1-8/]]) {
    const at = files(t, { env: 'FOO=1\n', rules });
    const before = contents(at);
    const run = await setup(at, []);
    assert.deepEqual([run.wrote, run.asked], [false, []]);
    assert.ok(run.screen.includes(at.rulesFile), 'the file is named');
    assert.match(run.screen, why);
    assert.match(run.screen, /Nothing was saved\./);
    assert.deepEqual(contents(at), before);
  }
});

// It used to ask everything first, and then wrote .env before it failed.
test('a folder in which the bot cannot keep its files stops the wizard before its first question', async t => {
  for (const env of [undefined, 'FOO=1\n']) {
    const at = files(t, { env });
    fs.writeFileSync(at.dataDir, 'a file, where the folder should be');
    const before = contents(at);
    for (const [environment, why] of [[{}, 'You need the right to write there.'], [{ TS_DATA_DIR: at.dataDir }, 'TS_DATA_DIR names this folder. Correct it, or connect the disk that the folder is on.']]) {
      const run = await setup(at, [], { environment });
      assert.deepEqual([run.wrote, run.asked], [false, []]);
      assert.equal(run.screen, [`The bot cannot keep its files in ${at.dataDir}, so setup stops here.`, why, 'Then start the setup again.', 'Nothing was saved.'].join('\n'));
      assert.deepEqual(contents(at), before);
    }
  }
  // Named in .env, it is a setting as well.
  const at = files(t, { env: 'TS_DATA_DIR=/somewhere\n' });
  fs.writeFileSync(at.dataDir, '');
  assert.match((await setup(at, [])).screen, /TS_DATA_DIR names this folder/);
});

test('a folder that is not there yet is no trouble, and is made only after the last yes', async t => {
  const at = files(t);
  const channelSteps = async () => { assert.equal(fs.existsSync(at.dataDir), false); return TELEGRAM; };
  assert.equal((await setup(at, ['', '', 'no'], { channelSteps })).wrote, false);
  assert.equal(fs.existsSync(at.dataDir), false);
  assert.equal((await setup(at, ['', '', 'yes'], { channelSteps })).wrote, true);
  assert.equal(fs.existsSync(at.rulesFile), true);
});

test('writes nothing when the answers stop early', async t => {
  const channelSteps = async ({ ask }) => { await ask('Alert apps?'); return TELEGRAM; };
  for (const [there, answers] of [
    [{}, ['', '7,15', '', '', '', 'yes']],
    [{ env: 'FOO=1\n', rules: OWN }, ['', 'no', '7', '', '', 'yes']],
  ]) {
    for (let n = 0; n < answers.length; n++) {
      const at = files(t, there);
      const before = contents(at);
      await assert.rejects(setup(at, answers.slice(0, n), { channelSteps }), { message: 'closed' });
      assert.deepEqual(contents(at), before, `stopped after ${n} answers`);
    }
    assert.equal((await setup(files(t, there), answers, { channelSteps })).wrote, true, 'the last answer is the one that writes');
  }
});

test('only a yes to the summary writes: Enter is asked again, and a no writes nothing', async t => {
  for (const [there, answers] of [[{}, ['', '7', '', '', 'no']], [{ env: 'FOO=1\n', rules: OWN }, ['', 'no', '7', '', '', 'no']]]) {
    const at = files(t, there);
    const before = contents(at);
    const run = await setup(at, answers);
    assert.equal(run.wrote, false);
    assert.equal(run.end, 'Nothing was saved.');
    assert.deepEqual(contents(at), before);
  }
});

test('the summary says what will be written, and names the settings that change without their values', async t => {
  const at = files(t, { env: 'FOO=my-own-value\nTELEGRAM_BOT_TOKEN=old-token\nTELEGRAM_CHAT_ID=42\n' });
  const topic = 'invented_topic_0123456789_abcdefghijk';
  const channelSteps = async () => ({ TELEGRAM_BOT_TOKEN: 'new-token', TELEGRAM_CHAT_ID: '42', NTFY_TOPIC: topic });
  const { summary, screen } = await setup(at, ['', '7,15', '2,4,3', '1', 'yes'], { channelSteps });
  assert.match(summary, /America\/New_York/);
  assert.match(summary, /Carbone, for 2, 4 or 3\n.*Lilia, for 1\n/);
  assert.match(summary, /\b13\b/, 'the others are on the list');
  assert.match(summary, /Telegram and ntfy/);
  assert.match(summary, /TELEGRAM_BOT_TOKEN, NTFY_TOPIC$/m, 'the chat id stays what it was');
  for (const file of [at.envFile, '.env.bak', at.rulesFile]) assert.ok(summary.includes(file), file);
  for (const value of ['my-own-value', 'old-token', 'new-token', topic]) assert.ok(!screen.includes(value), value);
});

// Someone who sets up their first bot has never heard of .env, and names of files and settings look like something to be afraid of.
test('the first summary says where everything goes, and names no file and no setting', async t => {
  const answers = ['', '7', '', 'yes'];
  const at = files(t);
  const app = { file: '/Applications/Table Sniper.app', make: () => {} };
  const { summary } = await setup(at, answers, { app });
  assert.ok(summary.endsWith(`\n  Alert apps: Telegram\nYour settings stay on this computer, in the bot's folder:\n  ${at.dir}\n`
    + 'The Table Sniper app, which starts the bot, goes into your Applications folder.'), summary);
  assert.doesNotMatch(summary, /\.env|rules\.json|TELEGRAM_/);
  assert.match((await setup(files(t), answers, { app, platform: 'win32' })).summary, /\nThe Table Sniper app, which starts the bot, goes into the Start menu\.$/);
  assert.doesNotMatch((await setup(files(t), answers)).summary, /Table Sniper app/, 'where there is none');
  // Only an administrator may write to the Applications folder of a Mac, so for others the app goes into their own (scripts/app.mjs).
  const jane = files(t);
  const hers = { file: path.join(jane.dir, 'Applications', 'Table Sniper.app'), make: () => {} };
  assert.match((await setup(jane, answers, { app: hers, home: jane.dir })).summary, /goes into the Applications folder\ninside your home folder\.$/);
  // Someone who has the bot twice, or who deleted only its folder, has an app already.
  const again = files(t);
  assert.match((await setup(again, answers, { app: { ...app, isThere: true }, platform: 'win32', home: again.dir })).summary, /Start menu\.\nIt replaces the Table Sniper app you have now\.$/);
  // With a folder for the list elsewhere, one name would not say it all.
  const apart = files(t);
  const split = await setup({ ...apart, dataDir: path.join(apart.dir, 'elsewhere', 'data') }, answers);
  for (const file of [apart.envFile, path.join('elsewhere', 'data', 'rules.json')]) assert.ok(split.summary.includes(file), split.summary);
});

// Windows gives a file the permissions of its folder, and only the person's own user folder is closed to others.
test('on Windows the first summary says when others can read what is saved', async t => {
  const others = /\nOther people who use this computer may be able to read them, because the folder\nis outside your own user folder\.$/;
  const at = files(t);
  assert.match((await setup(at, ['', '7', '', 'yes'], { platform: 'win32', home: path.join(at.dir, 'jane') })).summary, others);
  const next = files(t);
  assert.match((await setup(next, ['', '7', '', 'yes'], { platform: 'win32', home: next.dir.slice(0, -1) })).summary, others, 'and one whose name only begins the same');
  const above = path.dirname(at.dir); // Windows takes capitals and small letters for the same, and a user folder can be a whole drive
  for (const home of [above, above.toUpperCase(), above + path.sep, path.parse(above).root]) {
    assert.doesNotMatch((await setup(files(t), ['', '7', '', 'yes'], { platform: 'win32', home })).summary, /Other people/, home);
  }
  assert.doesNotMatch((await setup(files(t), ['', '7', '', 'yes'], { home: path.join(at.dir, 'jane') })).summary, /Other people/, 'on a Mac the files are closed');
});

test('the summary names the alert apps that will be on, those of an earlier run included', async t => {
  const env = 'TELEGRAM_BOT_TOKEN=123:kept\nTELEGRAM_CHAT_ID=42\n';
  const same = await setup(files(t, { env }), ['', '', 'yes'], { channelSteps: nothing });
  assert.match(same.summary, /Alert apps: Telegram$/m);
  const without = await setup(files(t), ['', '', 'yes'], { channelSteps: nothing });
  assert.match(without.summary, /Alert apps: none$/m);
});

// Without an app the bot only prints its alerts (src/notifier.mjs).
test('the summary promises a link from the bot only when an alert app brings it', async t => {
  const sent = await setup(files(t), ['', '7', '', 'yes']);
  assert.match(sent.summary, /the bot sends you a link/);
  const printed = await setup(files(t), ['', '7', '', 'yes'], { channelSteps: nothing });
  assert.doesNotMatch(printed.summary, /sends you/);
  assert.match(printed.summary, /shows the link in its own window/);
});

test('the summary says whether the list stays, is replaced or is new', async t => {
  const kept = await setup(files(t, { rules: OWN }), ['', '', 'yes'], { channelSteps: nothing });
  assert.match(kept.summary, /2 restaurants, 1 switched on/);
  assert.doesNotMatch(kept.summary, /\.bak|New York becomes/);
  const moved = await setup(files(t, { rules: OWN }), ['Europe/London', '', 'yes']);
  assert.match(moved.summary, /9:00 AM in New York becomes 9:00 AM in London/, 'its times mean something else now');
  const replaced = await setup(files(t, { rules: OWN }), ['', 'no', '7', '', 'yes']);
  assert.match(replaced.summary, /replaced.*rules\.json\.bak/);
  const fresh = await setup(files(t), ['', '7', '', 'yes']);
  assert.doesNotMatch(fresh.summary, /\.bak/);
});

// A running bot looks at its list every ten seconds, and at its zone and its alert apps only when it starts. So it would watch
// the new restaurants in the old zone, and tell the old apps.
test('the summary has a running bot closed before its list is replaced, and says why', async t => {
  const replaced = async platform => (await setup(files(t, { rules: OWN }), ['', 'no', '7', '', 'yes'], { platform })).summary;
  assert.ok((await replaced('darwin')).endsWith(`
If the bot is running now, close its Terminal window first: it takes up the new
list at once, but a new time zone or alert app only when it starts again.`));
  assert.match(await replaced('win32'), /^If the bot is running now, close its console window first: /m);
  for (const [there, answers] of [[{ rules: OWN }, ['Europe/London', '', 'yes']], [{}, ['', '7', '', 'yes']], [{ rules: EMPTY }, ['', 'yes']]]) {
    assert.doesNotMatch((await setup(files(t, there), answers)).summary, /running/);
  }
});

test('a write that fails says why and names the files already written', async t => {
  const first = [{ env: 'FOO=1\n' }, ['', '', 'yes']];
  const same = [{ env: 'TELEGRAM_BOT_TOKEN=123456:new-invented-token\nTELEGRAM_CHAT_ID=42\n' }, ['', '', 'yes']];
  const replaced = [{ env: 'FOO=1\n', rules: OWN }, ['', 'no', '', 'yes']];
  const kept = [{ env: 'FOO=1\n', rules: OWN }, ['Europe/London', '', 'yes']];
  for (const [[there, answers], failing, written] of [
    [same, '.env', []], // only made private
    [first, '.env.bak', []],
    [first, 'rules.json', ['.env.bak', '.env']],
    [replaced, 'rules.json.bak', ['.env.bak', '.env']],
    [replaced, 'rules.json', ['.env.bak', '.env', 'data/rules.json.bak']],
    // The store logs the change once the list is written.
    [replaced, 'events.jsonl', ['.env.bak', '.env', 'data/rules.json.bak', 'data/rules.json']],
    [kept, 'events.jsonl', ['.env.bak', '.env', 'data/rules.json']],
  ]) {
    const at = files(t, there);
    fs.chmodSync(at.envFile, 0o644); // whatever this computer's own mode for new files
    const before = contents(at);
    const full = ['renameSync', 'appendFileSync', 'chmodSync'].map(name => {
      const real = fs[name];
      return t.mock.method(fs, name, (...args) => {
        if (args.slice(0, 2).some(arg => path.basename(String(arg)) === failing)) {
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        }
        return real(...args);
      });
    });
    const run = await setup(at, answers);
    full.forEach(m => m.mock.restore());
    assert.equal(run.wrote, false);
    assert.match(run.end, /no space left on device/);
    const named = /^Already saved: (.*)$/m.exec(run.end)?.[1].split(', ') ?? [];
    assert.deepEqual(named, written.map(name => path.join(at.dir, name)), `${failing} fails`);
    assert.equal(run.end.includes('Nothing was saved.'), written.length === 0);
    assert.doesNotMatch(run.end, /npm start/);
    if (!written.length) assert.deepEqual(contents(at), before);
  }
});

test("the next steps name this computer's scripts, and where the dashboard is", async t => {
  const answers = ['', '', 'yes'];
  const mac = await setup(files(t), answers, { platform: 'darwin' });
  const windows = await setup(files(t), answers, { platform: 'win32' });
  for (const [mine, theirs, name] of [[mac, windows, 'start.command'], [windows, mac, 'start.bat']]) {
    assert.deepEqual([mine.end.includes(name), theirs.end.includes(name)], [true, false], name);
    assert.ok(mine.end.includes('http://127.0.0.1:8686'));
    const [start, choose, more] = mine.end.replace(/\s+/g, ' ').split(/(?= \d\. )/).slice(1);
    assert.match(start, /^ 1\. Start the bot: double-click start\.\w+ in the table-sniper folder\. It opens the bot's own Chrome too\.$/);
    assert.match(choose, /^ 2\. On the dashboard, switch on a restaurant/);
    assert.match(choose, / You don't have to log in anywhere to get links\. If you want the bot to hold or book tables, the setup guide shows where to log in: https:\/\/github\.com\/LucasKSJang\/table-sniper\/blob\/main\/docs\/SETUP\.md The bot never asks for your passwords\./);
    assert.equal(more, undefined);
    assert.deepEqual(mine.end.split('\n').filter(line => line.length > 80), []);
  }
  const again = async platform => (await setup(files(t, { rules: OWN }), ['', '', 'yes'], { platform })).summary;
  assert.doesNotMatch(await again('darwin'), /permissions/);
  assert.match(await again('win32'), /permissions/, 'there .env is only as private as its folder');
  const env = 'TS_DASHBOARD_PORT=8700\n';
  for (const [environment, port] of [[undefined, 8700], [{ TS_DASHBOARD_PORT: '8701' }, 8701], [{ TS_DASHBOARD_PORT: '' }, 8686]]) { // as main.mjs reads it
    const moved = await setup(files(t, { env }), answers, { environment });
    assert.ok(moved.end.includes(`http://127.0.0.1:${port} `), `${port}`);
  }
});

// The bot looks at its settings only when it starts, and the first time none can be running.
test('someone who sets the bot up again hears to close it first', async t => {
  for (const [there, answers, again] of [[{}, ['', '7', '', 'yes'], false], [{ env: 'FOO=1\n' }, ['', '7', '', 'yes'], true], [{ rules: OWN }, ['', '', 'yes'], true]]) {
    const { end } = await setup(files(t, there), answers);
    assert.equal(end.replace(/\s+/g, ' ').includes('If the bot is already running, close its Terminal window first: it reads the new settings only when it starts.'), again);
  }
});

// Until they have chosen days and times they get links for every day, and nobody who has just answered all these questions knows that.
test('the next steps lead to what is still to be chosen on the dashboard', async t => {
  const steps = async (there, answers, how) => (await setup(files(t, there), answers, how)).end.replace(/\s+/g, ' ');
  const chosen = await steps({}, ['', '7', '', 'yes']);
  assert.match(chosen, / 2\. On the dashboard, choose the days and times you want\. Until then you get links for any day and any time\. /);
  assert.match(await steps({}, ['', '', 'yes']), / 2\. On the dashboard, switch on a restaurant, or add one with its link from Resy or DoorDash\. Then choose the days and times you want\. /);
  assert.match(await steps({}, ['Europe/London', 'yes']), / 2\. On the dashboard, switch on a restaurant, or add one /);
  assert.doesNotMatch(await steps({ rules: OWN }, ['', '', 'yes']), / 2\. /, 'they have chosen already');
  const undecided = { ...OWN, restaurants: OWN.restaurants.map(x => ({ ...x, wants: [] })) };
  assert.match(await steps({ rules: undecided }, ['', '', 'yes']), / 2\. On the dashboard, choose the days and times you want\. /);
});

// A stranger's bot can be silent for days, and looks broken then.
test('the next steps say how someone knows that the bot is watching', async t => {
  const { end } = await setup(files(t), ['', '7', '', 'yes']);
  assert.match(end.replace(/\s+/g, ' '), /You'll get a message on your phone as soon as the bot starts\. It can take days until a table opens at a popular restaurant\. Every evening at 10 PM you get a summary, so you know that the bot is watching\./);
  // It is 10 PM where the restaurants are, and so another time for someone who lives elsewhere.
  const elsewhere = await setup(files(t), ['America/New_York', '7', '', 'yes'], { systemZone: 'America/Los_Angeles' });
  assert.match(elsewhere.end.replace(/\s+/g, ' '), / Every evening at 10 PM \(America\/New_York\) you get a summary, so you know that the bot is watching\./);
  assert.deepEqual(elsewhere.end.split('\n').filter(line => line.length > 80), []);
  const unknown = await setup(files(t), ['America/New_York', '7', '', 'yes'], { systemZone: 'Etc/Unknown' }); // a computer that cannot tell
  assert.match(unknown.end, /at 10 PM \(America\/New_York\)/);
  const printed = await setup(files(t), ['', '7', '', 'yes'], { channelSteps: nothing });
  assert.match(printed.end.replace(/\s+/g, ' '), /It can take days until a table opens at a popular restaurant\. "Last check" on the dashboard shows you that the bot is watching\./);
  assert.doesNotMatch(printed.end, /summary|message/, 'nothing brings them');
});

test('someone who has just chosen restaurants hears where the days and times are chosen', async t => {
  const { before } = await setup(files(t), ['', '7', '', 'yes']);
  assert.match(before['How many people for Carbone?'], /You choose the days and times later, on the dashboard\.$/);
});

// The Table Sniper app (scripts/app.mjs), as the wizard gets it: where it goes, and what makes it.
test('the app is named in the summary, made after the yes, and the first way to start the bot', async t => {
  const answers = ['', '', 'yes'];
  const at = files(t);
  const made = [];
  const app = { file: '/Applications/Table Sniper.app', make: () => made.push(fs.existsSync(at.rulesFile)) };
  const refused = await setup(at, ['', '', 'no'], { app });
  assert.deepEqual([refused.end, made], ['Nothing was saved.', []]);
  const mac = await setup(at, answers, { app });
  assert.deepEqual(made, [true], 'the files are written first');
  assert.match(mac.summary, /The Table Sniper app, which starts the bot, goes into /);
  assert.match((await setup(at, answers, { app })).summary, /\n  \/Applications\/Table Sniper\.app\n    /, 'with its place, once it is not the first setup any more');
  const windows = await setup(files(t), answers, { platform: 'win32', app });
  for (const [run, keys, file] of [[mac, 'Press Command and the space bar, type table sniper and press Return.', 'start.command'], [windows, 'Press the Windows key, type table sniper and press Enter.', 'start.bat']]) {
    const [start, choose] = run.end.replace(/\s+/g, ' ').split(/(?= \d\. )/).slice(1);
    assert.ok(start.startsWith(` 1. Open the Table Sniper app. ${keys} It starts the bot and the bot's own Chrome, and opens the dashboard. `), start);
    assert.ok(start.includes(`double-click ${file} in the table-sniper folder`), start);
    assert.match(choose, /^ 2\. On the dashboard, /);
    assert.deepEqual(run.end.split('\n').filter(line => line.length > 80), []);
  }
});

test('an app that cannot be made is no reason to do the setup again: the start file is there', async t => {
  const at = files(t);
  const app = { file: '/Applications/Table Sniper.app', make: () => { throw new Error('There is another app called Table Sniper already: /Applications/Table Sniper.app'); } };
  const run = await setup(at, ['', '', 'yes'], { app });
  assert.equal(run.wrote, true);
  assert.ok(fs.existsSync(at.rulesFile));
  const [said, start] = run.end.replace(/\s+/g, ' ').split(' 1. ');
  assert.match(said, /The Table Sniper app was not made\. There is another app called Table Sniper already: \/Applications\/Table Sniper\.app/);
  assert.match(start, /^Start the bot: double-click start\.command in the table-sniper folder\./);
});

test('without Google Chrome the next steps begin with getting it', async t => {
  for (const app of [{ file: '/Applications/Table Sniper.app', make: () => {} }, undefined]) {
    const run = await setup(files(t), ['', '', 'yes'], { app, hasChrome: false });
    const [chrome, start, choose, more] = run.end.replace(/\s+/g, ' ').split(/(?= \d\. )/).slice(1);
    assert.equal(chrome, ' 1. Get Google Chrome from google.com/chrome. The bot needs it, and it is not on this computer yet.');
    assert.match(start, app ? /^ 2\. Open the Table Sniper app\./ : /^ 2\. Start the bot: /);
    assert.match(choose, /^ 3\. On the dashboard, /);
    assert.equal(more, undefined);
  }
});

// At the very first setup no bot can be running, so the app can do the first of the steps at once.
test('the app can be opened at the end of the first setup, and only where that starts the bot with these settings', async t => {
  const app = { file: '/Applications/Table Sniper.app', make: () => {}, open: () => true };
  const offered = async (there, answers, how) => Boolean((await setup(files(t, there), answers, { app, ...how })).canOpen);
  assert.equal(await offered({}, ['', '', 'yes']), true);
  assert.equal(await offered({}, ['', '', 'yes'], { wizard: setupAfterInstall }), true);
  assert.equal(await offered({}, ['', '', 'no']), false);
  assert.equal(await offered({}, ['', '', 'yes'], { hasChrome: false }), false, 'without Chrome it would only say that');
  assert.equal(await offered({}, ['', '', 'yes'], { app: undefined }), false);
  assert.equal(await offered({}, ['', '', 'yes'], { app: { ...app, make: () => { throw new Error('no room'); } } }), false);
  assert.equal(await offered({ env: 'FOO=1\n' }, ['', '', 'yes']), false, 'a bot can be running with the settings of before');
  assert.equal(await offered({ rules: OWN }, ['', '', 'yes']), false);
});

test('a yes or Enter opens the app and says which window to keep, a no leaves it, and one that does not open is no riddle', async () => {
  const KEEP = /^A new window opens in a moment, and the bot runs in it\. Leave that one open\. Your browser shows the dashboard as soon as the bot runs\.$/;
  const YOURSELF = /^The app did not open\. Please open it yourself, as step 1 says\./;
  for (const [answer, does, opened, says] of [['', () => true, 1, KEEP], ['yes', () => true, 1, KEEP], ['no', () => true, 0, /^You can close this window\.$/],
    ['yes', () => false, 1, YOURSELF], ['yes', () => { throw new Error('spawn open ENOENT'); }, 1, YOURSELF]]) {
    const p = person([answer]);
    let times = 0;
    await offerToOpen({ ask: p.ask, say: p.say, app: { open: () => { times += 1; return does(); } } });
    assert.deepEqual([p.asked, times], [['Open the Table Sniper app now?'], opened], answer);
    assert.match(p.said.join('\n').trim().replace(/\s+/g, ' '), says);
    assert.deepEqual(p.said.join('\n').split('\n').filter(line => line.length > 80), []);
  }
});

// What follows the line that installs the bot, and later brings it up to date (install.sh, install.ps1).
const AGAIN = 'Would you like to go through the setup questions again?';
const macAppThat = make => ({ file: '/Applications/Table Sniper.app', make });

test('after the first install the setup begins at once, and so it does for someone who stopped it before the yes', async t => {
  const at = files(t);
  let made = 0;
  const app = macAppThat(() => { made += 1; });
  const stopped = await setup(at, ['', '', 'no'], { app, wizard: setupAfterInstall });
  assert.deepEqual([stopped.wrote, made, contents(at)], [false, 0, {}]);
  const run = await setup(at, ['', '', 'yes'], { app, wizard: setupAfterInstall });
  assert.deepEqual([run.wrote, made, fs.existsSync(at.rulesFile)], [true, 1, true]);
  assert.ok(!run.asked.includes(AGAIN));
});

test('after an update the settings stay and the app is made again, and the setup begins only on a yes', async t => {
  for (const had of [{ env: 'FOO=1\n' }, { rules: OWN }, { env: 'FOO=1\n', rules: OWN }]) {
    const at = files(t, had);
    const before = contents(at);
    for (const [platform, answer, keys] of [['darwin', '', 'Press Command and the space bar, type table sniper and press Return.'],
      ['win32', 'no', 'Press the Windows key, type table sniper and press Enter.']]) {
      let made = 0;
      const run = await setup(at, [answer], { platform, app: macAppThat(() => { made += 1; }), wizard: setupAfterInstall });
      assert.deepEqual([run.upToDate, run.asked, made, contents(at)], [true, [AGAIN], 1, before]);
      assert.equal(run.screen, ['table-sniper is up to date, and your restaurants and settings are as they were.',
        `${AGAIN} (yes/no) [no] ${answer}`, '', 'Open the Table Sniper app to start the bot.', keys].join('\n'));
    }
    const again = await setup(at, ['yes', '', '', 'yes'], { wizard: setupAfterInstall });
    assert.deepEqual([again.wrote, again.asked.slice(0, 2)], [true, [AGAIN, 'Which time zone should the bot use?']]);
  }
});

test('after an update without an app, the start file starts the bot', async t => {
  const at = files(t, { env: 'FOO=1\n' });
  const app = macAppThat(() => { throw new Error('There is another app called Table Sniper already: /Applications/Table Sniper.app'); });
  const run = await setup(at, [''], { app, wizard: setupAfterInstall });
  assert.match(run.before[AGAIN], /The Table Sniper app was not made\. There is another app called Table Sniper already/);
  assert.equal(run.end, '\nTo start the bot, double-click start.command in the table-sniper folder.');
});

test('a zone typed in other capitals is written in its own', async t => {
  const at = files(t);
  await setup(at, ['america/new_york', '', 'yes']);
  assert.equal(rulesIn(at).timeZone, 'America/New_York');
});

test('an answer that will not do is said so and asked again, and an empty one means the default', async () => {
  const check = a => (['a', 'b'].includes(a) ? null : 'Please type a or b.');
  const p = person(['c', 'b', '', '', 'a', 'anything']);
  assert.equal(await askText(p, 'Which one?', { defaultValue: 'a', check }), 'b');
  assert.equal(await askText(p, 'Which one?', { defaultValue: 'a', check }), 'a');
  assert.equal(await askText(p, 'Which one?', { check }), 'a', 'with no default, an empty answer will not do');
  assert.equal(await askText(p, 'What?'), 'anything');
  assert.deepEqual(p.screen, ['Which one? [a] c', 'Please type a or b.', 'Which one? [a] b', 'Which one? [a] ',
    'Which one? ', 'Please type a or b.', 'Which one? a', 'What? anything']);
});

test('a default goes through the same check as an answer', async () => {
  const p = person(['', 'b']);
  assert.equal(await askText(p, 'Which one?', { defaultValue: 'z', check: a => (a === 'z' ? 'Not z.' : null) }), 'b');
});

test('yes or no takes y and n in any capitals, and nothing else', async () => {
  for (const [answers, defaultValue, want] of [
    [['yes'], undefined, true], [['Y'], 'no', true], [['NO'], undefined, false], [['n'], 'yes', false],
    [[''], 'yes', true], [[''], 'no', false], [['', 'sure', 'nope', 'yes'], undefined, true],
  ]) {
    const p = person(answers);
    assert.equal(await askYesNo(p, 'Go on?', { defaultValue }), want, answers.join());
    assert.deepEqual(p.left, []);
  }
  const p = person(['maybe', 'no']);
  await askYesNo(p, 'Go on?', { defaultValue: 'yes' });
  assert.deepEqual(p.screen, ['Go on? (yes/no) [yes] maybe', 'Please type yes or no.', 'Go on? (yes/no) [yes] no']);
});

test('numbersIn reads numbers between commas or spaces, each once', () => {
  for (const [answer, want] of [['2,4', [2, 4]], ['1, 2,2', [1, 2]], ['4 2', [4, 2]], [' 7 ,', [7]], ['10', [10]], ['0', [0]],
    ['', null], [',', null], ['all', null], ['1,two', null], ['2-4', null], ['-1', null], ['1.5', null]]) {
    assert.deepEqual(numbersIn(answer), want, JSON.stringify(answer));
  }
});

test('mergeEnv changes a key in its place, and a new one goes to the end', () => {
  assert.equal(mergeEnv('# mine\nFOO=1\nTELEGRAM_BOT_TOKEN=old\n\nBAR=2\n', { TELEGRAM_BOT_TOKEN: 'new', TELEGRAM_CHAT_ID: '42' }),
    '# mine\nFOO=1\nTELEGRAM_BOT_TOKEN=new\n\nBAR=2\nTELEGRAM_CHAT_ID=42\n');
  assert.equal(mergeEnv('', { A: '1', B: '2' }), 'A=1\nB=2\n');
  assert.equal(mergeEnv('# mine\nFOO=1', {}), '# mine\nFOO=1');
});

test('mergeEnv reads a line as the bot does', () => {
  assert.equal(mergeEnv('A=1', { B: '2' }), 'A=1\nB=2\n', 'a last line that does not end');
  assert.equal(mergeEnv('A=1\nA=2\n', { A: '3' }), 'A=3\nA=3\n', 'the bot reads the last of two');
  assert.equal(mergeEnv('  A = "1"\n', { A: '3' }), 'A=3\n', 'spaces and quotes');
  assert.equal(mergeEnv('#A=1\n# A=1\n', { A: '3' }), '#A=1\n# A=1\nA=3\n', 'a comment is no setting');
  assert.equal(mergeEnv('AB=1\nnot a setting\n', { A: '3' }), 'AB=1\nnot a setting\nA=3\n');
  assert.equal(mergeEnv('A=1\n', { A: '$&x=y' }), 'A=$&x=y\n', 'a value is taken as it is');
});

test('mergeEnv keeps the line endings Windows writes', () => {
  assert.equal(mergeEnv('# mine\r\nA=1\r\nB=2', { A: '3', C: '4' }), '# mine\r\nA=3\r\nB=2\r\nC=4\r\n');
});

test('writePrivate never leaves the text where others can read it, not even for a moment', POSIX, t => {
  const dir = tempFolder(t);
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, 'TOKEN=old\n');
  fs.chmodSync(file, 0o644);
  // After every call that could make, fill or move a file, the folder is searched for the new text in a file open to others.
  const { readdirSync, readFileSync, statSync } = fs;
  const seen = [];
  for (const name of ['openSync', 'writeSync', 'writeFileSync', 'appendFileSync', 'copyFileSync', 'chmodSync', 'renameSync', 'closeSync']) {
    const real = fs[name];
    t.mock.method(fs, name, (...args) => {
      const out = real(...args);
      for (const f of readdirSync(dir).map(n => path.join(dir, n))) {
        if (statSync(f).mode & 0o077 && readFileSync(f, 'utf8').includes('new')) seen.push(`${path.basename(f)} after ${name}`);
      }
      return out;
    });
  }
  writePrivate(file, 'TOKEN=new\n');
  assert.deepEqual(seen, []);
  assert.equal(mode(file), 0o600);
  assert.equal(read(file), 'TOKEN=new\n');
  assert.deepEqual(readdirSync(dir), ['.env']);
});

test('a linked .env is changed in the file it points to', LINKS, async t => {
  const at = files(t);
  const real = path.join(at.dir, 'my-settings');
  fs.writeFileSync(real, 'TELEGRAM_BOT_TOKEN=old\n');
  fs.symlinkSync(real, at.envFile);
  await setup(at, ['', '', 'yes']);
  assert.equal(fs.readlinkSync(at.envFile), real);
  assert.equal(read(real), 'TELEGRAM_BOT_TOKEN=123456:new-invented-token\nTELEGRAM_CHAT_ID=42\n');
  assertPrivate(real);
  assert.equal(read(`${at.envFile}.bak`), 'TELEGRAM_BOT_TOKEN=old\n');
  fs.chmodSync(real, 0o644);
  await setup(at, ['', '', 'yes']); // the same settings again
  assertPrivate(real, 'and it is the one that becomes private');
  assert.equal(fs.readlinkSync(at.envFile), real);
});

// Finder can lock a file, and then even its mode cannot be set.
test('an .env that is private and does not change is not touched', POSIX, async t => {
  const at = files(t, { env: 'FOO=1\n' });
  fs.chmodSync(at.envFile, 0o600);
  const real = fs.chmodSync;
  t.mock.method(fs, 'chmodSync', (file, ...rest) => {
    if (file === at.envFile) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    return real(file, ...rest);
  });
  const run = await setup(at, ['', '', 'yes'], { channelSteps: nothing });
  assert.equal(run.wrote, true, run.end);
});

test('a copy that is a link keeps its name, even when the file it points to is away', LINKS, async t => {
  const at = files(t, { env: 'FOO=1\n' });
  fs.symlinkSync(path.join(at.dir, 'on-another-disk'), `${at.envFile}.bak`);
  await setup(at, ['', '', 'yes']);
  assert.equal(fs.readlinkSync(`${at.envFile}.bak`), path.join(at.dir, 'on-another-disk'));
  assert.equal(read(`${at.envFile}.bak-2`), 'FOO=1\n');
});

test('writePrivate tries again when a file is busy for a moment, as a virus scanner can make it on Windows', t => {
  const file = path.join(tempFolder(t), '.env');
  const real = fs.renameSync;
  let busy = true;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (busy) { busy = false; throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); }
    return real(from, to);
  });
  writePrivate(file, 'TOKEN=new\n');
  assert.equal(read(file), 'TOKEN=new\n');
});

test('writePrivate writes into no file it did not make, and leaves nothing behind when it fails', t => {
  const dir = tempFolder(t);
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, 'TOKEN=old\n');
  fs.writeFileSync(`${file}.tmp-${process.pid}`, ''); // someone else's, or left by a run that was cut off
  assert.throws(() => writePrivate(file, 'TOKEN=new\n'), { code: 'EEXIST' });
  assert.equal(read(file), 'TOKEN=old\n');
  assert.deepEqual(fs.readdirSync(dir), ['.env']);

  const folder = path.join(dir, 'a folder');
  fs.mkdirSync(folder);
  assert.throws(() => writePrivate(folder, 'TOKEN=new\n'));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.env', 'a folder']);
});

// The copy of the old .env holds a token too, and so does the file on its way to .env. --no-index asks what the ignore
// rules say of .env.example; without it, git answers for the tracked file whatever they say.
test('the ignore file covers .env and its backup, and the Node that the installer puts here', { skip: !fs.existsSync(path.join(ROOT, '.git')) && 'needs a git repository' }, () => {
  const status = name => spawnSync('git', ['check-ignore', '-q', '--no-index', name], { cwd: ROOT }).status;
  assert.deepEqual(['.env', '.env.bak', '.env.bak-2', '.env.tmp-123', '.node/bin/node', '.env.example'].map(status), [0, 0, 0, 0, 0, 1]);
});

// The command itself, in a process of its own and in the words package.json has for npm run setup. None of this computer's own
// settings reach it. The answers are piped in, and the input ends after them unless it stays open. first: code that runs in
// it before anything else. root: the folder it is started in. terminal: it gets one of its own, and what is written to it is
// typed there. ended gives the exit code and all it printed. until waits for something to be so, but only while the command
// runs.
function command(t, at, { answers = [], open = false, args = ['--env-file', at.envFile], env = {}, first = '', root = ROOT, terminal = false } = {}) {
  const [, ...words] = JSON.parse(read(path.join(ROOT, 'package.json'))).scripts.setup.split(' ');
  const own = Object.entries(process.env).filter(([key]) => ['TS_ENV_FILE', 'TS_APPS_DIR'].includes(key) || !/^(TS|TELEGRAM|SLACK|DISCORD|NTFY)_/.test(key));
  const node = [process.execPath, '--import', `data:text/javascript,${encodeURIComponent(first)}`, ...words, ...args];
  // script makes the terminal. It wants a plain pipe to type from, not the socket that Node gives a child, hence the cat.
  const [file, ...rest] = terminal ? ['sh', '-c', 'cat | script -q /dev/null "$@"', 'sh', ...node] : node;
  const child = spawn(file, rest, {
    cwd: root, env: { ...Object.fromEntries(own), TZ: 'America/New_York', TS_DATA_DIR: at.dataDir, ...env } });
  t.after(() => child.kill('SIGKILL'));
  const run = { child, out: '', err: '' };
  for (const [stream, name] of [[child.stdout, 'out'], [child.stderr, 'err']]) stream.setEncoding('utf8').on('data', text => { run[name] += text; });
  run.ended = once(child, 'close').then(([code]) => ({ code, out: run.out, err: run.err }));
  run.until = async isSo => {
    while (!isSo()) {
      if (child.exitCode !== null || child.signalCode) assert.fail(`it ended too early:\n${run.out.slice(-500)}${run.err}`);
      await sleep(10);
    }
  };
  child.stdin.write(answers.map(answer => `${answer}\n`).join(''));
  if (!open) child.stdin.end();
  return run;
}

// An ntfy server on this computer. posts holds each message it was sent, with answer() for a server that is silent by itself.
async function ntfyServer(t, { silent = false } = {}) {
  const posts = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const answer = () => res.end('{}');
    posts.push({ method: req.method, url: req.url, ...JSON.parse(body), answer });
    if (!silent) answer();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { posts, address: `http://127.0.0.1:${server.address().port}` };
}

const LIMIT = { timeout: 20_000 };
const NOTHING = 'Nothing was saved.';
const LAST_WORDS = 'While the bot runs, its dashboard is at http://127.0.0.1:8686 in your browser.\n';
const OPEN_NOW = '\nOpen the Table Sniper app now? (yes/no) [yes] ';
const NO_APPS = ['', 's', '', 's']; // Telegram, left out both times the wizard asks

// What a Discord that never says goodbye does (30 seconds of it): the process does not end by itself.
const NEVER_ENDS = 'setInterval(() => {}, 1000);';

test('npm run setup works with piped answers', LIMIT, async t => {
  const at = files(t);
  const ntfy = await ntfyServer(t);
  const run = await command(t, at, { first: NEVER_ENDS, env: { NTFY_SERVER: ntfy.address },
    answers: ['', '1,2', '', '', 'o', '4', '', '', 'yes', ' yes '] }).ended;
  assert.equal(run.code, 0, run.out + run.err);
  const settings = loadEnv(at.envFile);
  assert.match(settings.NTFY_TOPIC, /^[a-z-]{19}$/);
  assert.deepEqual(settings, { NTFY_TOPIC: settings.NTFY_TOPIC, NTFY_SERVER: ntfy.address });
  assert.deepEqual(ntfy.posts.map(post => [post.method, post.url, post.topic]), [['POST', '/', settings.NTFY_TOPIC]]);
  assert.equal(validateRules(rulesIn(at)).ok, true);
  assert.deepEqual([rulesIn(at).timeZone, onIn(at)], ['America/New_York', ['eightysix', 'oresh']]);
  for (const prompt of ['Which time zone should the bot use? [America/New_York] ', `Which ntfy server should the alerts go through? [${ntfy.address}] `,
    'Press Enter once you have subscribed. ', 'Did it arrive on your phone? (yes/no) ']) assert.ok(run.out.includes(prompt), prompt);
  assert.ok(run.out.endsWith(LAST_WORDS));
  assert.equal(run.err, '');
});

test('the answers that GitHub gives a real install still lead to its end', LIMIT, async t => {
  const at = files(t);
  const ntfy = await ntfyServer(t);
  const run = await command(t, at, { env: { NTFY_SERVER: ntfy.address }, answers: ANSWERS }).ended;
  assert.equal(run.code, 0, run.out + run.err);
  assert.match(run.out, SAVED);
  assert.deepEqual([onIn(at), ntfy.posts.length], [['eightysix', 'carbone'], 1]);
});

// As for the bot itself (loadSettings): what is said and where the files go must be true for the bot that starts afterwards.
test('the settings are those of the env file, and over them those of the process environment', LIMIT, async t => {
  for (const both of [false, true]) {
    const at = files(t);
    const settings = (name, port) => ({ TS_DATA_DIR: path.join(at.dir, name), TS_DASHBOARD_PORT: port, NTFY_SERVER: `http://127.0.0.1:${port}` });
    const [inFile, inEnvironment] = [settings('from the file', '8701'), settings('from the environment', '8702')];
    fs.writeFileSync(at.envFile, Object.entries(inFile).map(([key, value]) => `${key}="${value}"\n`).join(''));
    const run = await command(t, at, { env: both ? inEnvironment : { TS_DATA_DIR: undefined },
      answers: ['', '', 'o', '4', 's', '', 's', 'yes'] }).ended; // ntfy, left out once it has named its server
    assert.equal(run.code, 0, run.out + run.err);
    for (const [one, there] of [[inFile, !both], [inEnvironment, both]]) {
      assert.equal(fs.existsSync(path.join(one.TS_DATA_DIR, 'rules.json')), there, one.TS_DATA_DIR);
      assert.equal(run.out.includes(`[${one.NTFY_SERVER}] `), there, one.NTFY_SERVER);
      assert.equal(run.out.includes(`its dashboard is at http://127.0.0.1:${one.TS_DASHBOARD_PORT} `), there, one.TS_DASHBOARD_PORT);
    }
  }
});

// A test must not open the repo's own .env (keep-out.mjs), and here that shows which file it was after.
test("without --env-file the settings are those of the bot's own .env", LIMIT, async t => {
  const run = await command(t, files(t), { args: [] }).ended;
  assert.equal(run.code, 1);
  assert.ok(run.out.includes(`a test must not open ${path.join(ROOT, '.env')}`), run.out + run.err);
});

// A copy of the bot in a folder of its own, because the app is made for the bot's own settings only, not with --env-file.
test('npm run setup makes the app for the folder it is in, and not when it writes another file', { timeout: 60_000, skip: !['darwin', 'win32'].includes(process.platform) && 'there is none here' }, async t => {
  const at = files(t);
  const copy = path.join(at.dir, 'table-sniper');
  for (const name of ['src', 'scripts', 'package.json']) fs.cpSync(path.join(ROOT, name), path.join(copy, name), { recursive: true });
  const apps = path.join(at.dir, 'apps');
  const answers = ['', '', ...NO_APPS, 'yes'];
  const other = await command(t, at, { answers, root: copy, env: { TS_APPS_DIR: apps } }).ended;
  assert.deepEqual([other.code, fs.existsSync(apps)], [0, false], other.out + other.err);
  const run = await command(t, at, { answers, root: copy, args: [], env: { TS_APPS_DIR: apps, TS_DATA_DIR: undefined } }).ended;
  assert.equal(run.code, 0, run.out + run.err);
  const [name] = fs.readdirSync(apps);
  assert.match(run.out, /The Table Sniper app, which starts the bot, goes into /);
  assert.doesNotMatch(run.out, /It replaces/);
  const made = path.join(apps, name);
  const text = process.platform === 'win32' ? fs.readFileSync(made, 'utf16le') + fs.readFileSync(made).subarray(1).toString('utf16le')
    : fs.readFileSync(path.join(made, 'Contents', 'MacOS', 'Table Sniper'), 'utf8');
  assert.ok(text.includes(fs.realpathSync(copy)), 'it starts the bot in this folder');
  const onceMore = async () => { // a first setup again, with what is in the folder of the apps now
    for (const saved of ['.env', 'data']) fs.rmSync(path.join(copy, saved), { recursive: true, force: true });
    const { code, out, err } = await command(t, at, { answers, root: copy, args: [], env: { TS_APPS_DIR: apps, TS_DATA_DIR: undefined } }).ended;
    assert.equal(code, 0, out + err);
    return out;
  };
  assert.match(await onceMore(), /\nIt replaces the Table Sniper app you have now\.\n/);
  fs.rmSync(made, { recursive: true });
  fs.writeFileSync(made, 'an app of somebody else with the same name');
  const beside = await onceMore();
  assert.doesNotMatch(beside, /It replaces/);
  assert.match(beside, /There is another (app|shortcut) called Table Sniper already/);
  assert.equal(fs.readFileSync(made, 'utf8'), 'an app of somebody else with the same name');
});

// What install.sh and install.ps1 start at their end, in a folder of its own.
const LATER = 'table-sniper is installed. To go on with the setup later, paste the same line again.';
test('--installed sets up a new bot, and leaves one that is set up as it is', { ...LIMIT, skip: !['darwin', 'win32'].includes(process.platform) && 'there is no installer here' }, async t => {
  const at = files(t);
  const copy = path.join(at.dir, 'table-sniper');
  for (const name of ['src', 'scripts', 'package.json']) fs.cpSync(path.join(ROOT, name), path.join(copy, name), { recursive: true });
  const apps = path.join(at.dir, 'apps');
  const how = { root: copy, args: ['--installed'], env: { TS_APPS_DIR: apps, TS_DATA_DIR: undefined } };
  const stopped = await command(t, at, { ...how, answers: ['', ''] }).ended;
  assert.deepEqual([stopped.code, stopped.err, fs.existsSync(path.join(copy, 'data')), fs.existsSync(apps)], [1, '', false, false]);
  assert.ok(stopped.out.endsWith(`\n${NOTHING}\n${LATER}\n`), stopped.out.slice(-300));
  const refused = await command(t, at, { ...how, answers: ['', '', ...NO_APPS, 'no'] }).ended;
  assert.equal(refused.code, 1);
  assert.match(refused.out, /To add one, paste the line that\ninstalled the bot again/);
  assert.ok(refused.out.endsWith(`${NOTHING}\n\n${LATER}\n`), refused.out.slice(-300));
  const first = await command(t, at, { ...how, answers: ['', '', ...NO_APPS, 'yes'] }).ended;
  assert.equal(first.code, 0, first.out + first.err);
  const asks = hasChrome() ? OPEN_NOW : ''; // and the end of the input is no yes
  assert.ok(first.out.endsWith(`${LAST_WORDS}${asks}${asks && '\n'}`), first.out.slice(-300));
  const rules = path.join(copy, 'data', 'rules.json');
  const [name] = fs.readdirSync(apps);
  const [list] = [read(rules), fs.rmSync(path.join(apps, name), { recursive: true })];
  const later = await command(t, at, { ...how, answers: [''] }).ended;
  assert.deepEqual([later.code, later.err, read(rules), fs.readdirSync(apps)], [0, '', list, [name]], later.out);
  assert.match(later.out, /^table-sniper is up to date, .*\n.* again\? \(yes\/no\) \[no\] \nOpen the Table Sniper app to start the bot\.\n.*\n$/);
});

// Under npm a Ctrl+C arrives twice: from the terminal, and from npm, which passes on its own.
const ctrlC = async run => { run.child.kill('SIGINT'); await sleep(20); run.child.kill('SIGINT'); };
const endInput = run => run.child.stdin.end();

// A first setup in a folder of its own, up to the question after the last one, with the command that opens an app caught: opened()
// gives what it was called with.
const HERE = { ...LIMIT, skip: !(['darwin', 'win32'].includes(process.platform) && hasChrome()) && 'it needs Google Chrome, and a system with the app' };
function firstSetup(t, answers = [], how = {}) {
  const at = files(t);
  const copy = path.join(at.dir, 'table-sniper');
  for (const name of ['src', 'scripts', 'package.json']) fs.cpSync(path.join(ROOT, name), path.join(copy, name), { recursive: true });
  const [apps, log] = [path.join(at.dir, 'apps'), path.join(at.dir, 'opened.txt')];
  const first = `const [cp, fs, module] = ['child_process', 'fs', 'module'].map(name => process.getBuiltinModule(name));
    const { spawnSync } = cp;
    cp.spawnSync = (file, args, ...rest) => {
      if (file !== 'open' && file !== process.env.ComSpec) return spawnSync(file, args, ...rest);
      fs.appendFileSync(${JSON.stringify(log)}, args.join(' '));
      return { status: 0 };
    };
    module.syncBuiltinESMExports();`;
  const run = command(t, at, { root: copy, args: ['--installed'], env: { TS_APPS_DIR: apps, TS_DATA_DIR: undefined }, first, answers: ['', '', 's', 'yes', ...answers], ...how });
  return { run, opened: () => (fs.existsSync(log) ? read(log) : null), app: () => path.join(apps, fs.readdirSync(apps)[0]) };
}

test('after the first setup a yes opens the app', HERE, async t => {
  const { run, opened, app } = firstSetup(t, ['yes']);
  const { code, out, err } = await run.ended;
  assert.deepEqual([code, err], [0, ''], out);
  assert.ok(opened().includes(app()), opened());
  assert.match(out, /Leave that one open/);
});

test('after the first setup a no opens nothing', HERE, async t => {
  const { run, opened } = firstSetup(t, ['no']);
  assert.equal((await run.ended).code, 0);
  assert.equal(opened(), null);
});

test('Ctrl+C at that question takes nothing back, since all is written', { ...HERE, skip: HERE.skip || (process.platform === 'win32' && 'Windows has no signal to send') }, async t => {
  const { run, opened } = firstSetup(t, [], { open: true });
  await run.until(() => run.out.endsWith(OPEN_NOW));
  await ctrlC(run);
  const { code, out, err } = await run.ended;
  assert.deepEqual([code, err, opened()], [0, '', null]);
  assert.ok(out.endsWith(`${OPEN_NOW}\n`) && !out.includes(NOTHING) && !out.includes(LATER), out.slice(-300));
});

test('Ctrl+C at any question, and the end of the input, write nothing and say so', LIMIT, async t => {
  const silent = await ntfyServer(t, { silent: true });
  const cases = [
    ['Which time zone should the bot use? [America/New_York] ', []],
    ['How many people for Carbone? [2] ', ['', '7']],
    ['Save these settings? (yes/no) ', ['', '', ...NO_APPS]],
  ].flatMap(([last, answers]) => [[last, answers, endInput], [last, answers, ctrlC]]);
  cases.push(['Sending a test message through ntfy.\n', ['', '', 'o', '4', '', ''], ctrlC]); // people press it while they wait too
  const possible = cases.filter(([, , how]) => how !== ctrlC || process.platform !== 'win32'); // Windows has no signal to send
  await Promise.all(possible.map(async ([last, answers, how]) => {
    const at = files(t, { env: 'FOO=1\n' });
    const run = command(t, at, { answers, open: true, first: NEVER_ENDS, env: { NTFY_SERVER: silent.address } });
    await run.until(() => run.out.includes(last));
    await how(run);
    const { code, out, err } = await run.ended;
    assert.deepEqual([code, err], [1, ''], last);
    assert.ok(out.endsWith(`${last}\n${NOTHING}\n`), out);
    assert.deepEqual(contents(at), { '.env': 'FOO=1\n' }, last);
  }));
});

test('a no at the end is no success, and is said once', LIMIT, async t => {
  const at = files(t);
  const run = await command(t, at, { answers: ['', '', ...NO_APPS, 'no'] }).ended;
  assert.deepEqual([run.code, run.err, run.out.split(NOTHING).length - 1], [1, '', 1]);
  assert.deepEqual(contents(at), {});
  assert.match(run.out, /To add one, type npm run setup\.\n/, 'here no line installed the bot');
});

// Someone reads the output more slowly than it comes. So much of it waits in the pipe that the command cannot end yet, and
// what happens in that time must not change what is true.
const SLOW = { ...LIMIT, skip: process.platform === 'win32' && 'Windows has no signal to send, and writes to a pipe in step with its reader' };
const MUCH = Array(3000).fill('not a zone');

test('with the files written, neither Ctrl+C nor a late error takes back the last words, and none are cut off', SLOW, async t => {
  const at = files(t);
  const late = `import fs from 'node:fs'; setInterval(() => { if (fs.existsSync(${JSON.stringify(at.rulesFile)})) throw new Error('too late'); }, 20);`;
  const run = command(t, at, { answers: [...MUCH, '', '', ...NO_APPS, 'yes'], open: true, first: late });
  run.child.stdout.pause();
  await run.until(() => fs.existsSync(at.rulesFile));
  await ctrlC(run);
  await sleep(200);
  run.child.stdout.resume();
  const { code, out, err } = await run.ended;
  assert.deepEqual([code, err], [0, '']);
  assert.ok(out.endsWith(LAST_WORDS), out.slice(-200));
  assert.ok(!out.includes(NOTHING) && !out.includes('too late'));
});

test('after Ctrl+C the wizard goes no further, whatever comes', SLOW, async t => {
  for (const [last, silent, comes] of [
    ['Save these settings? (yes/no) ', false, run => run.child.stdin.write('yes\n')],
    ['Sending a test message through ntfy.\n', true, (run, ntfy) => ntfy.posts[0].answer()],
  ]) {
    const at = files(t);
    const ntfy = await ntfyServer(t, { silent });
    const run = command(t, at, { answers: [...MUCH, '', '', 'o', '4', '', '', 'yes'], open: true, env: { NTFY_SERVER: ntfy.address } });
    run.child.stdout.pause();
    await run.until(() => ntfy.posts.length);
    await sleep(200); // it has said the last of it by now, with nobody to read that yet
    await ctrlC(run);
    comes(run, ntfy);
    await sleep(200);
    run.child.stdout.resume();
    const { code, out } = await run.ended;
    assert.equal(code, 1);
    assert.ok(out.endsWith(`${last}\n${NOTHING}\n`), out.slice(-300));
    assert.deepEqual(contents(at), {});
  }
});

// The script stands alone here, so whatever it loads of the bot is missing, and one that did so too early would end with that.
test('an older Node is told so before anything of the bot is loaded', LIMIT, async t => {
  const root = tempFolder(t);
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.copyFileSync(path.join(ROOT, 'scripts', 'setup.mjs'), path.join(root, 'scripts', 'setup.mjs'));
  for (const [version, tooOld] of [['23.11.1', true], ['9.11.2', true], ['24.0.0', false], ['100.0.0', false]]) {
    const first = `Object.defineProperty(process, 'versions', { value: { ...process.versions, node: '${version}' } });`;
    const run = await command(t, files(t), { root, first, open: true }).ended;
    assert.equal(run.code, 1, version);
    if (tooOld) {
      assert.deepEqual([run.out, run.err], ['', 'table-sniper needs Node 24 or newer. Get it from nodejs.org, then type npm run setup again.\n'], version);
    } else assert.match(run.out + run.err, /Cannot find module/, version);
  }
});

test('an unknown option, or --env-file without a path, says how to call it', LIMIT, async t => {
  await Promise.all([['--help'], ['--env-file'], ['--env-file='], ['--env-file', ''], ['some/.env']].map(async args => {
    const at = files(t);
    const { code, out, err } = await command(t, at, { args, open: true }).ended;
    assert.deepEqual([code, out], [2, ''], args.join(' '));
    assert.match(err, /^ {2}npm run setup -- --env-file <path>$/m);
    assert.doesNotMatch(err, / at |Error/, 'nothing for a programmer');
  }));
});

// The terminal itself reads the line, so what is typed shows and Backspace works, and it is the one that sends Ctrl+C.
test('in a terminal the typing is on the screen', { ...LIMIT, skip: process.platform !== 'darwin' && 'needs the script command of macOS' }, async t => {
  const at = files(t);
  const run = command(t, at, { terminal: true, open: true });
  await run.until(() => run.out.includes('[America/New_York] '));
  run.child.stdin.write('Nowherr\x7fe\r');
  await run.until(() => run.out.includes(NOT_A_ZONE) && run.out.split('[America/New_York] ').length === 3);
  run.child.stdin.write('\x03');
  await run.until(() => run.out.includes(NOTHING));
  run.child.stdin.end();
  const { out } = await run.ended;
  assert.match(out, /\[America\/New_York\] Nowherr\x08 \x08e\r\n/, JSON.stringify(out.slice(-400)));
  // The terminal shows the end of the input as ^D when it comes before the command has ended.
  assert.match(out, /\[America\/New_York\] \^C\r\nNothing was saved\.\r\n(\^D\x08\x08)?$/);
});

// Only a mistake or a broken computer leads here, so the errors are made: a folder in the place of .env, and a request that
// fails where nobody waits for it. Its error names the address, which has the token in it: one just typed, or one of .env.
test('an error nobody foresaw is said on one line, without a token', LIMIT, async t => {
  const folder = files(t);
  fs.mkdirSync(folder.envFile);
  const run = await command(t, folder, { open: true }).ended;
  assert.deepEqual([run.code, run.err], [1, '']);
  assert.match(run.out, /^\nSetup could not finish: E[A-Z]+: [^\n]+\nNothing was saved\.\n$/);

  const [typed, old] = ['123456789:invented-telegram-token', '987654321:token-of-an-earlier-run'];
  const first = "globalThis.fetch = url => new Promise(() => { setTimeout(() => { throw new Error(`no way to\\n${url}`); }); });";
  for (const [env, answers, secret] of [
    ['', ['', '', '', `Here it is: ${typed}`, ''], typed],
    [`TELEGRAM_BOT_TOKEN=${old}\nTELEGRAM_CHAT_ID=42\n`, ['', '', 'no', '', 'yes'], old],
  ]) {
    const at = files(t, { env });
    const { code, out, err } = await command(t, at, { first, answers, open: true }).ended;
    assert.deepEqual([code, err], [1, '']);
    assert.match(out, /\nSetup could not finish: no way to https:\/\/api\.telegram\.org\/bot\d+:\(hidden\)\/\w+\nNothing was saved\.\n$/);
    assert.ok(!out.includes(secret.split(':')[1]));
    assert.deepEqual(contents(at), { '.env': env });
  }
});

// Code that makes an error out of nowhere once the wizard asks for restaurants, two questions after the start.
const errorAtRestaurants = text => `const { write } = process.stdout; process.stdout.write = function (out, ...rest) {
  if (String(out).includes('Which ones')) setTimeout(() => { throw new Error(${JSON.stringify(text)}); });
  return write.call(this, out, ...rest); };`;

test('an error shows no secret, wherever it was set and however it was pasted', LIMIT, async t => {
  const secrets = where => ({ TELEGRAM_BOT_TOKEN: `123456789:telegram-token-in-the-${where}`,
    SLACK_WEBHOOK_URL: ['https://hooks.slack.com/services', 'T0', 'B0', `secretOfSlackInThe${where}`].join('/'),
    DISCORD_WEBHOOK_URL: `https://discord.com/api/webhooks/123456789012345678/secret-of-discord-in-the-${where}`,
    DISCORD_BOT_TOKEN: `first-part-of-the-discord.token.in-the-${where}`, NTFY_TOPIC: `topic-in-the-${where}-0123456789` });
  const [inFile, inEnvironment, pasted] = [secrets('file'), secrets('environment'), '555555555:pasted-cut-short-and-then-whole'];
  const text = [...Object.values(inFile), ...Object.values(inEnvironment), pasted].join(' ');
  const at = files(t, { env: Object.entries(inFile).map(([key, value]) => `${key}=${value}\n`).join('') });
  const { out } = await command(t, at, { first: errorAtRestaurants(text), env: inEnvironment, open: true,
    answers: [pasted.slice(0, -11), pasted, ''] }).ended; // the first paste has lost its end
  const hidden = '123456789:(hidden) https://hooks.slack.com/services/T0/B0/(hidden) https://discord.com/api/webhooks/123456789012345678/(hidden) (hidden) (hidden)';
  assert.equal(out.split('Setup could not finish: ')[1], `${hidden} ${hidden} 555555555:(hidden)\nNothing was saved.\n`);
});

// Such an address does not work with the bot, but someone can have written one. The host is no secret, and says which one it is.
test('an error shows no name and no password from the address of an ntfy server', LIMIT, async t => {
  const addresses = ['https://mary:hunter2@one.example.com', 'https://bob:left@right@two.example.com', 'https://eve:7/seven@three.example.com'];
  const shown = [...addresses, new URL(addresses[0]).href, new URL(addresses[1]).href, 'hunter2', 'user mary', 'left%40right'];
  const at = files(t, { env: `NTFY_SERVER=${addresses[0]}\n` });
  const { out } = await command(t, at, { first: errorAtRestaurants(shown.join(' ')), env: { NTFY_SERVER: addresses[1] }, open: true,
    answers: [addresses[2], ''] }).ended; // the third is pasted at the wrong question
  const said = out.split('Setup could not finish: ')[1];
  assert.doesNotMatch(said, /mary|hunter|bob|left|right|eve|seven/);
  for (const host of ['one', 'two', 'three']) assert.match(said, new RegExp(`@${host}\\.example\\.com`));
  assert.match(said, /user \(hidden\)/);
});

// The last test of the file: it reads the questions of every run above, and of one of its own for when it runs alone.
test('never asks for a password', async t => {
  await setup(files(t), ['', '7', '', 'yes']);
  assert.ok(everyQuestion.length >= 4);
  assert.deepEqual(everyQuestion.filter(q => /password/i.test(q)), []);
});
