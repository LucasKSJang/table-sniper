// npm run setup: the setup wizard (src/setup.mjs) on the terminal. Each answer is a line of the input, so the answers can be
// piped in too.
//   npm run setup -- --env-file <path>   reads and writes that file in place of .env, the only one the bot itself reads
//   --installed                          install.sh and install.ps1 start this with it, and the setup of an earlier time stays then
// Node has an --env-file of its own. It takes the one meant for a script too, and stops when that file is not there yet. So
// package.json starts this with "node --", after which Node leaves every option alone.
// An older Node stops at the syntax of the bot's files, with nothing a person can read. So this file keeps to what an old one
// knows (no ?. or ??), imports nothing of the bot up here, and loads the rest once it has seen the version.
import path from 'node:path';
import readline from 'node:readline';
import util from 'node:util';

const TOO_OLD = 'table-sniper needs Node 24 or newer. Get it from nodejs.org, then type npm run setup again.';
const USAGE = [
  'Start the setup like this:',
  '  npm run setup',
  'It writes the settings to .env, where the bot looks for them. For another file:',
  '  npm run setup -- --env-file <path>',
].join('\n');
const NOTHING = 'Nothing was saved.';
const LATER = 'table-sniper is installed. To go on with the setup later, paste the same line again.'; // with --installed
const CLOSED = new Error('closed'); // the input has ended

const secrets = []; // where a token or a password can be: the settings that hold one, and each answer
let ended = false;
let installed = false;
let written = false; // everything is in its place, and only whether to open the app is asked

const print = text => { if (!ended) process.stdout.write(text); };

// The last words, where the wizard has not said them, and the end. A Discord that never says goodbye would keep the process
// for another 30 seconds, so it is stopped here, but only once everything printed is out: a pipe takes it as fast as it is
// read. From here on nothing is printed and no answer is taken, so the last words stay true.
function end(code, words) {
  if (ended) return;
  if (words) print(`\n${words}\n`);
  ended = true;
  process.stdout.write('', () => process.exit(code));
}

// What an error must not show of those: the half of a Telegram token after its colon, any long word, and the name and the
// password in an address, as they were typed and as an address writes them (%40 for an @). The longest comes first, because a
// token that was once pasted cut short is a part of the whole one.
function secretParts() {
  const all = secrets.join('\n');
  const parts = all.match(/(?<=\d{3}:)[\w-]{3,}|[\w.-]{20,}/g) || [];
  for (const [address, login] of all.matchAll(/\w+:\/\/(\S+)@\S*/g)) {
    const { username = '', password = '' } = URL.parse(address) || {};
    parts.push(login, ...login.split(':'), username, password);
  }
  return parts.filter(part => part.length > 2).sort((a, b) => b.length - a.length);
}

// What went wrong, on one line and without those parts: an error can repeat the address of a request, and with it a token.
function inOneLine(err) {
  const text = String((err && err.message) || err).replace(/\s+/g, ' ').trim();
  return secretParts().reduce((t, part) => t.replaceAll(part, '(hidden)'), text);
}

// Ends the wizard early. runSetup writes its files and returns without a pause in between, so a Ctrl+C or a stray error comes
// either before the first file, and then these words are true, or once all are written. The setup is done then, whatever comes.
function stop(err) {
  if (written) {
    print('\n');
    return end(0);
  }
  return end(1, [err !== CLOSED && `Setup could not finish: ${inOneLine(err)}`, NOTHING, installed && LATER].filter(Boolean).join('\n'));
}

// The wizard's prompt, as src/setup.mjs wants it. The lines are taken from one iterator, because readline's own question()
// loses those that come before it asks, as piped answers do.
function createAsk() {
  const lines = readline.createInterface({ input: process.stdin, terminal: false })[Symbol.asyncIterator]();
  return async (question, { choices, defaultValue } = {}) => {
    print(`${question}${choices ? ` (${choices.join('/')})` : ''}${defaultValue ? ` [${defaultValue}]` : ''} `);
    const { value, done } = await lines.next();
    if (ended) return new Promise(() => {}); // a line after Ctrl+C is no answer: with a yes, the files would be written
    if (done) throw CLOSED;
    secrets.push(value);
    return value.trim();
  };
}

async function setup(file) {
  const { ROOT, loadEnv } = await import('../src/env.mjs');
  const { dataDir } = await import('../src/store.mjs');
  const { offerToOpen, runSetup, setupAfterInstall } = await import('../src/setup.mjs');
  const { channelSteps } = await import('../src/setup-channels.mjs');
  const { appPlace, isOurs, makeApp, openApp } = await import('./app.mjs');
  const { hasChrome } = await import('./start-chrome.mjs');
  const envFile = file ? path.resolve(file) : path.join(ROOT, '.env');
  const inFile = loadEnv(envFile);
  const settings = { ...inFile, ...process.env };
  for (const env of [inFile, process.env]) {
    secrets.push(env.TELEGRAM_BOT_TOKEN, env.SLACK_WEBHOOK_URL, env.DISCORD_WEBHOOK_URL, env.DISCORD_BOT_TOKEN, env.NTFY_TOPIC, env.NTFY_SERVER);
  }
  // The app starts the bot with its own settings, so there is none to make for another file.
  const place = file ? null : appPlace();
  const app = place && { file: place, isThere: isOurs({ file: place }), make: () => makeApp({ file: place }), open: () => openApp({ file: place }) };
  const io = { ask: createAsk(), say: text => print(`${text}\n`) };
  const result = await (installed ? setupAfterInstall : runSetup)({
    ...io, app, hasChrome: hasChrome(), envFile, dataDir: dataDir(settings), environment: process.env,
    // The wizard hands over what the file holds, and a server can be named in the process environment too.
    channelSteps: ({ env, ...prompt }) => channelSteps({ ...prompt, installed, env: { ...env, NTFY_SERVER: settings.NTFY_SERVER } }),
  });
  if (result.canOpen) {
    written = true;
    await offerToOpen({ ...io, app });
  }
  return result;
}

function start() {
  const refuse = (code, words) => { console.error(words); process.exitCode = code; };
  if (parseInt(process.versions.node, 10) < 24) return refuse(1, TOO_OLD);
  let file;
  try {
    const { values } = util.parseArgs({ options: { 'env-file': { type: 'string' }, installed: { type: 'boolean' } } });
    file = values['env-file'];
    installed = Boolean(values.installed);
  } catch {
    return refuse(2, USAGE);
  }
  if (file === '') return refuse(2, USAGE);
  process.on('SIGINT', () => stop(CLOSED)); // not once(): npm passes a Ctrl+C on, so it comes twice
  process.on('uncaughtException', stop);
  setup(file).then(({ wrote, upToDate }) => (wrote || upToDate ? end(0) : end(1, installed && LATER)), stop);
}

start();
