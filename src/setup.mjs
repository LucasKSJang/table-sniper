// The setup wizard (npm run setup, and the end of the installer): a few questions, a summary of what will be written and, after a yes, .env and
// rules.json. Nothing is written before that yes. Whoever starts it gives it a prompt: ask(question, { choices,
// defaultValue }) answers with the line as typed, trimmed, and rejects once the input ends, which ends the wizard. Its
// options only shape the hint next to the question. What an empty answer means and which answers will do is settled here
// (askText, askYesNo), so a test's answers and a person's are read alike.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CATALOG, fromCatalog, startingRules } from './catalog.mjs';
import { channelConfig } from './channels/index.mjs';
import { canKeepFiles, loadEnv } from './env.mjs';
import { clock12, dropTime } from './dashboard/board.mjs';
import { CHANNEL_LABELS, hostFor } from './messages.mjs';
import { ON_MAX, PLATFORMS, partySizesOf, timeZoneOf, validateRules } from './rules.mjs';
import { createStore, withRetry } from './store.mjs';
import { isValidTimeZone, NOT_A_TIME_ZONE, zoneCity } from './time.mjs';

// Asks until the answer will do, and gives it back. An empty answer means defaultValue. check takes the answer and returns
// what to say when it will not do, or null. choices only reach the hint: refusing every other answer is check's part.
export async function askText({ ask, say }, question, { choices, defaultValue, check = () => null } = {}) {
  for (;;) {
    const answer = await ask(question, { choices, defaultValue }) || defaultValue || '';
    const wrong = check(answer);
    if (!wrong) return answer;
    say(wrong);
  }
}

// True for yes, false for no. defaultValue is 'yes' or 'no'; without one, an empty answer is asked again.
export async function askYesNo(io, question, { defaultValue } = {}) {
  const answer = await askText(io, question, { choices: ['yes', 'no'], defaultValue,
    check: a => (/^(y|yes|n|no)$/i.test(a) ? null : 'Please type yes or no.') });
  return /^y/i.test(answer);
}

// The whole numbers in an answer such as "1, 2,2", each once and in the order typed. Null when there is anything else in it,
// or nothing.
export function numbersIn(answer) {
  const parts = answer.split(/[\s,]+/).filter(Boolean);
  return parts.length && parts.every(part => /^\d+$/.test(part)) ? [...new Set(parts.map(Number))] : null;
}

// The text of .env with some keys changed: each where it stands, or at the end when it is new. Every other line stays as
// it is. A key that stands there twice is changed twice, because the bot reads the last one.
export function mergeEnv(oldText, updates) {
  const found = new Set();
  let text = oldText.split('\n').map(line => {
    const at = line.indexOf('=');
    const key = line.slice(0, at).trim();
    if (at < 0 || !Object.hasOwn(updates, key)) return line;
    found.add(key);
    return `${key}=${updates[key]}${line.endsWith('\r') ? '\r' : ''}`;
  }).join('\n');
  const end = oldText.includes('\r\n') ? '\r\n' : '\n';
  for (const key of Object.keys(updates).filter(k => !found.has(k))) {
    if (text && !text.endsWith('\n')) text += end;
    text += `${key}=${updates[key]}${end}`;
  }
  return text;
}

// Puts a file in its place that only the user can read. It is written next to its place, closed to others from the start,
// and then moved there, so whoever looks finds the old file or the new one, whole. The place of a link is where it points,
// so the link stays. Windows knows no such modes: there the file gets the permissions of its folder.
export function writePrivate(file, text) {
  const place = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const tmp = `${place}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
    withRetry(() => fs.renameSync(tmp, place));
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* what went wrong first is what is reported */ }
    throw err;
  }
}

// The first free name for a copy of a file: rules.json.bak, then rules.json.bak-2 and so on. A copy is never written over,
// whoever made it: when a "no" to the list was a mistake, the first copy is all that is left of the person's own.
function copyName(file) {
  for (let n = 1; ; n++) {
    const name = `${file}.bak${n > 1 ? `-${n}` : ''}`;
    if (!fs.lstatSync(name, { throwIfNoEntry: false })) return name;
  }
}

// The zone a name stands for: US/Eastern is America/New_York.
const resolved = zone => new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;

// A zone's full name, or UTC. A short name can be another zone than it seems: EST has no summer time, so for a New Yorker
// who types it the bot would look an hour late from March on.
const isFullZone = a => isValidTimeZone(a) && (a.includes('/') || /^utc$/i.test(a));

// The zone as typed, but in its own capitals: the bot shows its city and compares its name.
async function askZone(io, suggested) {
  const typed = await askText(io, 'Which time zone should the bot use?', {
    defaultValue: isFullZone(suggested) ? suggested : undefined,
    check: a => (isFullZone(a) ? null : NOT_A_TIME_ZONE),
  });
  const zone = resolved(typed);
  return zone.toLowerCase() === typed.toLowerCase() ? zone : typed;
}

const isNewYork = zone => resolved(zone) === 'America/New_York';

// "16 restaurants, 3 switched on"
const tally = restaurants => {
  const on = restaurants.filter(x => x.enabled).length;
  return `${restaurants.length} ${restaurants.length === 1 ? 'restaurant' : 'restaurants'}, ${on || 'none'} switched on`;
};

async function askKeep(io, list, zone) {
  io.say(['', `Your list has ${tally(list.restaurants)}.`,
    `If you answer no, ${isNewYork(zone) ? 'you choose from the New York restaurants' : 'your new list starts empty'}.`,
    'This list is then kept as a copy.'].join('\n'));
  return askYesNo(io, 'Keep your restaurant list as it is?', { defaultValue: 'yes' });
}

const allOf = new Intl.ListFormat('en-GB', { type: 'conjunction' });
const oneOf = new Intl.ListFormat('en-GB', { type: 'disjunction' });

const catalogLine = (entry, i) => {
  const times = entry.schedule.fastWindows.map(w => clock12(dropTime(w))).join(', ');
  const where = `${PLATFORMS[entry.platform].label}${times ? ` at ${times}` : ', no set release time'}`;
  return `${String(i + 1).padStart(2)}. ${entry.name}: ${entry.about}, ${where}`;
};

// The catalog entries the user picks by their numbers, in the order typed.
async function askWhich(io) {
  const answer = await askText(io, 'Which ones should the bot watch?', { defaultValue: 'none', check: a => {
    if (/^none$/i.test(a)) return null;
    const numbers = numbersIn(a);
    if (!numbers?.every(n => n >= 1 && n <= CATALOG.length)) {
      return `Please type numbers from 1 to ${CATALOG.length}, separated by commas, such as 1,7.`;
    }
    return numbers.length > ON_MAX ? `The bot can watch up to ${ON_MAX} restaurants at once. Please type fewer numbers.` : null;
  } });
  return (numbersIn(answer) ?? []).map(n => CATALOG[n - 1]);
}

async function askSizes(io, name) {
  const answer = await askText(io, `How many people for ${name}?`, { defaultValue: '2', check: a => {
    const sizes = numbersIn(a);
    return sizes?.length <= 3 && sizes.every(n => n >= 1 && n <= 8) ? null
      : 'Please type 1 to 3 numbers from 1 to 8, separated by commas, such as 2 or 2,4.';
  } });
  return numbersIn(answer);
}

// The catalog as the user's list: on, with their party sizes, are the restaurants in sizes (entry -> its sizes).
const listOf = sizes => CATALOG.map(e => fromCatalog(e, sizes.has(e)
  ? { enabled: true, partySize: sizes.get(e)[0], partySizes: sizes.get(e) } : {}));
const isRefused = sizes => !validateRules({ version: 2, pauses: [], restaurants: listOf(sizes) }).ok;
const without = (sizes, entry) => new Map([...sizes].filter(([e]) => e !== entry));

// The list with the restaurants the user chooses switched on. The rules can refuse a choice too: restaurants whose tables
// come out at the same time share their platform's limit, and three of them for three party sizes each go over it. The
// choice is then made again here, before the alert apps, instead of ending the wizard after them.
async function chooseRestaurants(io) {
  io.say(['', 'These New York restaurants come with the bot.',
    'New tables come out at the time shown. The bot checks most often around then.',
    ...CATALOG.map(catalogLine),
    `Choose up to ${ON_MAX} by their numbers, separated by commas, such as 1,7.`].join('\n'));
  for (;;) {
    const chosen = await askWhich(io);
    if (chosen.length) io.say('\nFor each restaurant you can give up to 3 party sizes, such as 2,4.\nYou choose the days and times later, on the dashboard.');
    const sizes = new Map();
    for (const e of chosen) sizes.set(e, await askSizes(io, e.name));
    // Refused with nothing chosen too, the mistake is in the catalog, and runSetup stops with it.
    if (!isRefused(sizes) || isRefused(new Map())) return listOf(sizes);
    // Leaving out each restaurant that makes no difference leaves those that are too much together.
    const clash = chosen.reduce((left, e) => (isRefused(without(left, e)) ? without(left, e) : left), sizes);
    io.say(['', allOf.format([...clash.keys()].map(e => e.name)),
      'release their tables at the same time. With this many party sizes the bot would',
      'have to check them too often then.',
      'Please choose again, with fewer of these restaurants or fewer party sizes.'].join('\n'));
  }
}

// Whether the list is still the one the bot makes at its first start (store.mjs readRules); only its zone can be another. Then
// the bot was started before the setup, and nothing in the list is the user's.
const isStartingList = list => isDeepStrictEqual({ ...list, timeZone: null }, { ...startingRules(), timeZone: null });

// The restaurants of a new list, or null when the list that is there stays. The catalog's release times are New York times,
// so in any other zone there is nothing to choose: a new list starts empty, and one that is empty already is left as it is.
async function askRestaurants(io, list, zone) {
  const isEmpty = list !== null && !list.restaurants.length;
  if (list && !isEmpty && !isStartingList(list) && await askKeep(io, list, zone)) return null;
  if (isNewYork(zone)) return chooseRestaurants(io);
  io.say(['', 'The restaurants that come with the bot are in New York, and their tables come',
    'out at New York times. In another time zone the bot would look at the wrong',
    'hours, so the list stays empty until you add to it. Once the bot runs, use',
    '"Add a restaurant" on its dashboard and paste a link from Resy or DoorDash.',
    'If you want tables in New York, stop here with Ctrl+C, start the setup again',
    'and give America/New_York as the time zone.'].join('\n'));
  return isEmpty ? null : [];
}

// What rules.json gets when `now` is what it holds, or null for no file: the zone and, unless the list stays, the new
// restaurants. The rest of the file is the bot's and stays as it was: the pauses, and whether a table is alerted again.
const rulesAfter = (now, { zone, restaurants }) => ({
  ...(now ?? { version: 2, alertSameTableAgain: true, pauses: [] }), timeZone: zone, ...(restaurants && { restaurants }),
});

// Whether other restaurants take the place of those in `now`, which is then copied first.
const isReplaced = (now, { restaurants }) => Boolean(now && restaurants) && !isDeepStrictEqual(now.restaurants, restaurants);

// What the answers change in .env as it is now: the keys, and its text after them. With no key the file is neither copied
// nor written. A setting that is not there counts as empty.
function envAfter(envFile, updates) {
  const now = loadEnv(envFile);
  const changes = Object.fromEntries(Object.entries(updates).filter(([key, value]) => value !== (now[key] ?? '')));
  return { keys: Object.keys(changes), text: mergeEnv(fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '', changes) };
}

// The restaurants' part of the summary. list: the one that is there, or null. restaurants: a new list's, or null when that
// one stays. apps: the alert apps that will be on.
function restaurantLines({ list, zone, restaurants, apps }) {
  if (!restaurants) {
    if (!list.restaurants.length) return ['  Restaurants: your list is empty, and stays so until you add to it'];
    const lines = [`  Restaurants: your list stays as it is (${tally(list.restaurants)})`];
    const was = timeZoneOf(list);
    if (resolved(was) !== resolved(zone)) {
      lines.push(`  Its times are not converted: 9:00 AM in ${zoneCity(was)} becomes 9:00 AM in ${zoneCity(zone)}.`);
    }
    return lines;
  }
  const on = restaurants.filter(x => x.enabled);
  const off = restaurants.length - on.length;
  const lines = on.length
    ? ['  Restaurants to watch:', ...on.map(x => `    ${x.name}, for ${oneOf.format(partySizesOf(x).map(String))}`)]
    : ['  Restaurants to watch: none yet'];
  if (off) lines.push(`  Restaurants on the list, switched off: ${off}`);
  if (on.length && apps.length) lines.push('  When a table opens, the bot sends you a link and you book it yourself.');
  else if (on.length) { // with no app the bot prints its alerts (src/notifier.mjs)
    lines.push('  When a table opens, the bot shows the link in its own window,', '  and you book it yourself.');
  }
  return lines;
}

// The names of the alert apps that these settings set up.
function appsIn(settings) {
  const config = channelConfig(settings);
  return Object.keys(CHANNEL_LABELS).filter(name => config[name]).map(name => CHANNEL_LABELS[name]);
}

// Whether folder is inside home, as Windows sees it: capitals and small letters are the same there, and another drive is elsewhere.
function isInside(folder, home) {
  const way = path.win32.relative(home, folder);
  return way.split('\\')[0] !== '..' && !path.win32.isAbsolute(way);
}

// What the yes is asked for. A setting is named, never shown: one of them is a token. keys: the settings that change.
// copies: the names for a copy of .env and of the list, or null where none is made. app: the Table Sniper app, or null. isFirst: nothing
// was set up here when the questions began. Then all of it is new, and the folder says enough about where it goes. home: the person's own
// user folder.
function summary({ list, zone, restaurants, settings, keys, copies, envFile, rulesFile, platform, app, isFirst, home }) {
  const apps = appsIn(settings);
  const lines = [
    '', 'This is what the setup will save:',
    `  Time zone: ${zone}`,
    ...restaurantLines({ list, zone, restaurants, apps }),
    `  Alert apps: ${allOf.format(apps) || 'none'}`,
  ];
  const folder = path.dirname(envFile);
  if (isFirst && !copies.env && !copies.list && path.dirname(path.dirname(rulesFile)) === folder) {
    lines.push("Your settings stay on this computer, in the bot's folder:", `  ${folder}`);
    if (platform === 'win32' && !isInside(folder, home)) {
      lines.push('Other people who use this computer may be able to read them, because the folder', 'is outside your own user folder.');
    }
    if (app) {
      // Where only an administrator may write to the Applications folder of a Mac, the app goes into the user's own (scripts/app.mjs).
      const isTheirs = platform === 'darwin' && path.dirname(app.file) === path.join(home, 'Applications');
      lines.push(...(isTheirs ? ['The Table Sniper app, which starts the bot, goes into the Applications folder', 'inside your home folder.']
        : [`The Table Sniper app, which starts the bot, goes into ${hostFor(platform).apps}.`]));
      if (app.isThere) lines.push('It replaces the Table Sniper app you have now.');
    }
    return lines.join('\n');
  }
  lines.push(
    `  Settings that change in ${path.basename(envFile)}: ${keys.join(', ') || 'none, so this file is not written'}`,
    'This is where it goes:',
  );
  if (keys.length) lines.push(`  ${envFile}`);
  if (copies.env) lines.push(`    The file you have now is kept as ${path.basename(copies.env)}.`);
  lines.push(`  ${rulesFile}`);
  if (copies.list) lines.push(`    The list you have now is replaced, and kept as ${path.basename(copies.list)}.`);
  if (app) lines.push(`  ${app.file}`, '    This is the app that starts the bot from this folder.');
  if (keys.length && platform === 'win32') {
    lines.push('On Windows .env gets the permissions of its folder. Inside your own user folder,',
      'other accounts on this computer cannot read it.');
  }
  if (copies.list) {
    lines.push(`If the bot is running now, close its ${hostFor(platform).window} first: it takes up the new`,
      'list at once, but a new time zone or alert app only when it starts again.');
  }
  return lines.join('\n');
}

const GUIDE = 'https://github.com/LucasKSJang/table-sniper/blob/main/docs/SETUP.md';

// What is left for the user to do. port: the dashboard's. copies: those the summary did not name, as [what, file]. hasApp: whether the
// Table Sniper app was made. restaurants: the list as it is now. sends: whether an alert app brings the links and the evening's summary
// (src/digest.mjs). elsewhere: the bot's time zone, when it is not that of this computer. isFirst: whether this was the first setup, so
// that no bot can be running. A login is no step of its own: a restaurant on Links only needs none, since it is watched in the
// anonymous window.
function nextSteps({ platform, port, copies, hasApp, hasChrome, restaurants, sends, elsewhere, isFirst }) {
  const host = hostFor(platform);
  const chrome = ['Get Google Chrome from google.com/chrome. The bot needs it, and it is not on', 'this computer yet.'];
  const start = hasApp ? [
    'Open the Table Sniper app.', host.search,
    "It starts the bot and the bot's own Chrome, and opens the dashboard.",
    `You can also double-click ${host.start} in the table-sniper folder.`,
  ] : [
    `Start the bot: double-click ${host.start} in the table-sniper folder.`,
    "It opens the bot's own Chrome too.",
  ];
  if (!isFirst) start.push(`If the bot is already running, close its ${host.window} first: it reads the`, 'new settings only when it starts.');
  const on = restaurants.filter(x => x.enabled);
  const choose = on.length ? [
    'On the dashboard, choose the days and times you want. Until then you get',
    'links for any day and any time.',
  ] : [
    'On the dashboard, switch on a restaurant, or add one with its link from Resy',
    'or DoorDash. Then choose the days and times you want.',
  ];
  const hasChosen = on.length > 0 && on.every(x => x.wants?.length);
  return [
    '', ...copies.map(([what, file]) => `The ${what} that was there until now is kept as ${path.basename(file)}.`),
    'Everything is saved. This is what to do next:',
    ...[...(hasChrome ? [] : [chrome]), start, ...(hasChosen ? [] : [choose])]
      .flatMap((lines, i) => lines.map((line, j) => `${j ? '  ' : `${i + 1}.`} ${line}`)),
    '',
    "You don't have to log in anywhere to get links. If you want the bot to hold or",
    'book tables, the setup guide shows where to log in:',
    GUIDE,
    'The bot never asks for your passwords.',
    '',
    ...(sends ? ["You'll get a message on your phone as soon as the bot starts."] : []),
    'It can take days until a table opens at a popular restaurant.',
    ...(!sends ? ['"Last check" on the dashboard shows you that the bot is watching.']
      : elsewhere ? [`Every evening at 10 PM (${elsewhere}) you get a summary, so`, 'you know that the bot is watching.']
        : ['Every evening at 10 PM you get a summary, so you know that the bot is watching.']),
    `While the bot runs, its dashboard is at http://127.0.0.1:${port} in your browser.`,
  ].join('\n');
}

// Makes the Table Sniper app and says whether it is there now. Without it the bot has a start file as well, so nothing has to be done
// again for it.
function makeApp(app, say) {
  try { app?.make(); } catch (err) {
    say(`The Table Sniper app was not made. ${err.message}`);
    return false;
  }
  return Boolean(app);
}

// envFile and dataDir have no default, so a call that forgets one cannot reach the files of a running bot. channelSteps
// asks about the alert apps and returns their .env keys. environment: the process environment, which the bot puts over .env
// (loadSettings). app: the Table Sniper app, as { file, isThere, make, open } with its place, whether one that the setup made is there already,
// what makes it and what opens it, or null for none.
// Answers { wrote, canOpen }: whether everything was written, and whether opening the app now starts a bot with these settings.
export async function runSetup({ ask, say, envFile, dataDir, channelSteps, environment = {}, app = null, hasChrome = true,
  systemZone = Intl.DateTimeFormat().resolvedOptions().timeZone, platform = process.platform, home = os.homedir() }) {
  const io = { ask, say };
  const rulesFile = path.join(dataDir, 'rules.json');
  const stop = (...lines) => { say([...lines, 'Nothing was saved.'].join('\n')); return { wrote: false }; };

  const readList = () => (fs.existsSync(rulesFile) ? createStore(dataDir).readRules() : null);
  const unreadable = err => stop('Your restaurant list cannot be read, so setup stops here.', `The file: ${rulesFile}`,
    `What is wrong with it: ${err.message}`, 'Correct it, or move it to another folder to start a new list.',
    'Then start the setup again.');
  const env = loadEnv(envFile);
  // This stands before the first question: noticed only when the files are written, it would leave a new .env and no list.
  if (!canKeepFiles(dataDir)) {
    return stop(`The bot cannot keep its files in ${dataDir}, so setup stops here.`, { ...env, ...environment }.TS_DATA_DIR
      ? 'TS_DATA_DIR names this folder. Correct it, or connect the disk that the folder is on.' : 'You need the right to write there.',
    'Then start the setup again.');
  }
  const isFirst = ![envFile, rulesFile].some(file => fs.existsSync(file));
  let list; // the one of an earlier run, or null
  try { list = readList(); } catch (err) { return unreadable(err); }

  say(['This sets up table-sniper: the time zone, the restaurants and your alert app.',
    'Nothing is saved until you say yes at the end. Ctrl+C stops it before that.',
    'Where a question suggests an answer, press Enter to take it.', ''].join('\n'));
  // The list's own zone comes first: Enter, pressed on a trip, must not move a New York list to another zone.
  const zone = await askZone(io, list ? timeZoneOf(list) : systemZone);
  const answers = { zone, restaurants: await askRestaurants(io, list, zone) };
  const v = validateRules(rulesAfter(list, answers));
  if (!v.ok) return stop('The bot would refuse this restaurant list, so setup stops here.', ...v.errors);
  const updates = await channelSteps({ ask, say, env, platform });

  // The bot may be running, and setting up an app takes minutes, so both files are read again: for the summary, and once
  // more right before each is written.
  let now;
  try { now = readList(); } catch (err) { return unreadable(err); }
  const settings = { ...loadEnv(envFile), ...updates };
  const { keys } = envAfter(envFile, updates);
  const copies = {
    env: keys.length && fs.existsSync(envFile) ? copyName(envFile) : null,
    list: isReplaced(now, answers) ? copyName(rulesFile) : null,
  };
  say(summary({ list: now ?? list, ...answers, settings, keys, copies, envFile, rulesFile, platform, app, isFirst, home }));
  if (!await askYesNo(io, 'Save these settings?')) return stop();

  // Nothing is awaited from here on, so a Ctrl+C that the prompt handles comes after every file or before the first.
  const written = [];
  const unnamed = []; // copies made under a name the summary did not give, as [what, file]
  const put = (file, text) => { writePrivate(file, text); written.push(file); };
  // Copies a file that is about to be replaced. name: the one the summary gave. Writing can take a moment, so a file that
  // changed meanwhile is copied again.
  const keepCopy = (what, file, name) => {
    let old;
    do {
      old = fs.readFileSync(file);
      const copy = copyName(file);
      put(copy, old);
      if (copy !== name) unnamed.push([what, copy]);
    } while (!fs.readFileSync(file).equals(old));
  };
  const putList = () => {
    const textOf = () => { try { return fs.readFileSync(rulesFile, 'utf8'); } catch { return null; } };
    const before = textOf();
    try {
      const saved = createStore(dataDir).writeRules(rulesAfter(readList() ?? list, answers), 'setup');
      if (!saved.ok) throw new Error(saved.errors.join(' '));
    } finally {
      // The store logs the change once the list is written, so the list can be the new one although its log failed.
      if (textOf() !== before) written.push(rulesFile);
    }
  };
  try {
    readList(); // a list that broke meanwhile stops the wizard before anything is written
    if (envAfter(envFile, updates).keys.length) {
      if (fs.existsSync(envFile)) keepCopy(path.basename(envFile), envFile, copies.env);
      put(envFile, envAfter(envFile, updates).text);
    } else if (platform !== 'win32' && fs.existsSync(envFile) && (fs.statSync(envFile).mode & 0o777) !== 0o600) {
      fs.chmodSync(envFile, 0o600); // private whether it is written or not; of a link, this is the file it points to
    }
    if (isReplaced(readList(), answers)) keepCopy('list', rulesFile, copies.list);
    putList();
  } catch (err) {
    say([`Setup could not finish: ${err.message}`,
      written.length ? `Already saved: ${written.join(', ')}` : 'Nothing was saved.',
      'Once that is mended, start the setup again.'].join('\n'));
    return { wrote: false };
  }
  const hasApp = makeApp(app, text => say(`\n${text}`));
  const { TS_DASHBOARD_PORT } = { ...settings, ...environment };
  say(nextSteps({ platform, port: TS_DASHBOARD_PORT || 8686, copies: unnamed, hasApp, hasChrome, isFirst,
    restaurants: answers.restaurants ?? (now ?? list).restaurants, sends: appsIn({ ...settings, ...environment }).length > 0,
    elsewhere: !(isValidTimeZone(systemZone) && resolved(systemZone) === resolved(zone)) && zone }));
  return { wrote: true, canOpen: isFirst && hasApp && hasChrome };
}

// The last question of a first setup. Opening the app is the first of the next steps, and here a word does it.
export async function offerToOpen({ ask, say, app }) {
  say('');
  if (!await askYesNo({ ask, say }, 'Open the Table Sniper app now?', { defaultValue: 'yes' })) return say('You can close this window.');
  let opened = false;
  try { opened = app.open(); } catch { /* then the person opens it */ }
  return say(opened ? [
    'A new window opens in a moment, and the bot runs in it. Leave that one open.',
    'Your browser shows the dashboard as soon as the bot runs.',
  ].join('\n') : 'The app did not open. Please open it yourself, as step 1 says.');
}

// What follows the line that installs the bot, and later brings it up to date (install.sh, install.ps1). A new bot is set up at once, and
// so is one whose setup was stopped before the yes. What is set up already stays, unless the person wants the questions again. Takes what
// runSetup takes, and answers the same or { upToDate: true }.
export async function setupAfterInstall(options) {
  const { ask, say, envFile, dataDir, app = null, platform = process.platform } = options;
  if (![envFile, path.join(dataDir, 'rules.json')].some(file => fs.existsSync(file))) return runSetup(options);
  const hasApp = makeApp(app, say); // the new version can have changed it
  say('table-sniper is up to date, and your restaurants and settings are as they were.');
  if (await askYesNo({ ask, say }, 'Would you like to go through the setup questions again?', { defaultValue: 'no' })) return runSetup(options);
  const host = hostFor(platform);
  say(hasApp ? `\nOpen the Table Sniper app to start the bot.\n${host.search}`
    : `\nTo start the bot, double-click ${host.start} in the table-sniper folder.`);
  return { upToDate: true };
}
