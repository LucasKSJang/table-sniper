import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../src/main.mjs';
import { msg } from '../src/messages.mjs';
import { CHANNEL_ENV_KEYS, DISCORD_TEST_S, channelConfig, createChannels, sendTest, sendOnce } from '../src/channels/index.mjs';
import { fakeDiscord } from './fake-discord.mjs';

// Invented values: nothing here is a real bot, channel, user or topic.
const TELEGRAM = { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_CHAT_ID: '42' };
const DISCORD = { DISCORD_BOT_TOKEN: 'invented-discord-token', DISCORD_CHANNEL_ID: '123456789012345678', DISCORD_OWNER_ID: '876543210987654321' };
const TOPIC = 'invented_topic_0123456789_abcdefghijk';
const NTFY = { NTFY_TOPIC: TOPIC, NTFY_SERVER: 'http://ntfy.invalid' };
// Put together here, because GitHub refuses a push with something that looks like a real address.
const SLACK_URL = ['https://hooks.slack.com/services', 'TINVENTED', 'BINVENTED', 'anInventedSecretOfSlack0'].join('/');
const DISCORD_URL = ['https://discord.com/api/webhooks', '123456789012345678', 'an-Invented_secret-of-Discord-0123456789'].join('/');
const SLACK = { SLACK_WEBHOOK_URL: SLACK_URL };
const DISCORD_ADDRESS = { DISCORD_WEBHOOK_URL: DISCORD_URL };
const ALL = { ...TELEGRAM, ...SLACK, ...DISCORD, ...NTFY };
const names = r => r.channels.map(c => c.name);
const boom = () => { throw new Error('must not be called'); };
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

// A fake fetch that records each call and answers with `answer` (a status and a JSON body), or throws `error`.
function fakeFetch({ status = 200, body = { ok: true, result: {} }, error = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
    if (error) throw error;
    return { status, statusText: '', headers: new Headers(), text: async () => JSON.stringify(body), json: async () => body, ok: status < 300 };
  };
  return { calls, fetchImpl };
}

test('.env.example lists exactly the channel keys, all empty', () => {
  const env = loadEnv(fileURLToPath(new URL('../.env.example', import.meta.url)));
  assert.deepEqual(Object.keys(env), CHANNEL_ENV_KEYS);
  assert.ok(Object.values(env).every(v => v === ''));
});

test('Telegram alone gives the Telegram channel and no lines', () => {
  const r = createChannels(TELEGRAM);
  assert.deepEqual(names(r), ['telegram']);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(createChannels({}), { channels: [], problems: [] });
});

test('channelConfig turns off a half-set channel with one plain line', () => {
  const cases = [
    [{ TELEGRAM_BOT_TOKEN: '123:abc' }, 'telegram', 'Telegram is off: TELEGRAM_CHAT_ID is missing in .env.'],
    [{ TELEGRAM_CHAT_ID: '42' }, 'telegram', 'Telegram is off: TELEGRAM_BOT_TOKEN is missing in .env.'],
    [{ ...DISCORD, DISCORD_OWNER_ID: '' }, 'discord', 'Discord is off: DISCORD_OWNER_ID is missing in .env.'],
    [{ DISCORD_BOT_TOKEN: DISCORD.DISCORD_BOT_TOKEN }, 'discord', 'Discord is off: DISCORD_CHANNEL_ID and DISCORD_OWNER_ID are missing in .env.'],
    [{ ...DISCORD, DISCORD_CHANNEL_ID: 'general' }, 'discord', "Discord is off: DISCORD_CHANNEL_ID must be the channel's id, 17 to 20 digits (Copy Channel ID, with Developer Mode on)."],
    [{ ...DISCORD, DISCORD_OWNER_ID: 'jane' }, 'discord', 'Discord is off: DISCORD_OWNER_ID must be your user id, 17 to 20 digits (Copy User ID, with Developer Mode on).'],
    [{ SLACK_WEBHOOK_URL: SLACK_URL.slice(0, -12) }, 'slack', 'Slack is off: SLACK_WEBHOOK_URL must be the whole address that Slack gave you. It starts with https://hooks.slack.com/services/.'],
    [{ DISCORD_WEBHOOK_URL: 'https://discord.com/channels/1/2' }, 'discord', 'Discord is off: DISCORD_WEBHOOK_URL must be the whole address from "Copy Webhook URL". It starts with https://discord.com/api/webhooks/.'],
    [{ NTFY_SERVER: 'https://ntfy.sh' }, 'ntfy', 'ntfy is off: NTFY_TOPIC is missing in .env.'],
    [{ NTFY_TOPIC: 'table-sniper-alerts' }, 'ntfy', 'ntfy is off: NTFY_TOPIC must be one that the setup made, or 32 to 64 letters, digits, - or _, so that nobody can guess it.'],
    [{ ...NTFY, NTFY_SERVER: 'ntfy.example.com' }, 'ntfy', 'ntfy is off: NTFY_SERVER must start with https:// or http://.'],
  ];
  for (const [part, off, line] of cases) {
    const base = off === 'telegram' ? {} : TELEGRAM;
    const config = channelConfig({ ...base, ...part });
    assert.deepEqual(config.problems, [line], line);
    assert.equal(config[off], null, line);
    if (off !== 'telegram') assert.ok(config.telegram, `${line}: Telegram stays on`);
    // The other channels still build.
    assert.ok(!names(createChannels({ ...base, ...part })).includes(off), line);
  }
  // Spaces count as nothing, and a server alone does not turn ntfy on.
  assert.deepEqual(channelConfig({ ...TELEGRAM, DISCORD_BOT_TOKEN: '  ', NTFY_TOPIC: ' ' }).problems, []);
  assert.deepEqual(channelConfig({ NTFY_TOPIC: ` ${TOPIC} ` }).ntfy, { topic: TOPIC, server: 'https://ntfy.sh' });
  assert.deepEqual(channelConfig({ NTFY_TOPIC: 'kmtr-qxdw-hvpn-brgc' }), { telegram: null, slack: null, discord: null, ntfy: { topic: 'kmtr-qxdw-hvpn-brgc', server: 'https://ntfy.sh' }, problems: [] });
});

test('all four set up build in order, and nothing connects', () => {
  for (const env of [ALL, { ...TELEGRAM, ...SLACK, ...DISCORD_ADDRESS, ...NTFY }]) {
    const r = createChannels(env, { fetchImpl: boom, loadDiscord: boom });
    assert.deepEqual(names(r), ['telegram', 'slack', 'discord', 'ntfy']);
    assert.deepEqual(r.problems, []);
  }
});

// The bot can do more than the address, and with both on every alert would come twice.
test('of the two ways to Discord the bot counts, and the address when the bot is not set up right', () => {
  const discord = env => createChannels(env).channels.filter(c => c.name === 'discord');
  const [bot, ...more] = discord({ ...DISCORD, ...DISCORD_ADDRESS });
  assert.deepEqual([typeof bot.listen, more], ['function', []]);
  for (const part of [{}, { DISCORD_BOT_TOKEN: DISCORD.DISCORD_BOT_TOKEN }, { ...DISCORD, DISCORD_OWNER_ID: 'jane' }]) {
    const env = { ...part, ...DISCORD_ADDRESS };
    assert.deepEqual(channelConfig(env).problems, []);
    assert.deepEqual(channelConfig(env).discord, { url: DISCORD_URL });
    assert.deepEqual(discord(env).map(c => c.listen), [undefined]);
  }
});

test('a line about an address does not show it', () => {
  for (const [key, url] of [['SLACK_WEBHOOK_URL', SLACK_URL], ['DISCORD_WEBHOOK_URL', DISCORD_URL]]) {
    const [line] = channelConfig({ [key]: url.replace('https', 'http') }).problems;
    assert.ok(!line.includes(url.split('/').at(-1)), line);
  }
});

test('sendTest sends one test message on the named channel only', async () => {
  const f = fakeFetch();
  const discord = fakeDiscord();
  assert.deepEqual(await sendTest('ntfy', ALL, { fetchImpl: f.fetchImpl, loadDiscord: discord.load }), { ok: true });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'http://ntfy.invalid/');
  assert.equal(f.calls[0].body.topic, TOPIC);
  assert.equal(f.calls[0].body.title, 'table-sniper');
  assert.equal(f.calls[0].body.message, msg.channelTest());
  assert.equal(discord.loads(), 0);
});

test('sendTest reaches Slack and Discord at their address, once, and nothing else', async () => {
  for (const [name, env, url] of [['slack', ALL, SLACK_URL],
    ['discord', { ...TELEGRAM, ...SLACK, ...DISCORD_ADDRESS }, DISCORD_URL.replace('/api/', '/api/v10/')]]) {
    const f = fakeFetch();
    assert.deepEqual(await sendTest(name, env, { fetchImpl: f.fetchImpl, loadDiscord: boom }), { ok: true });
    assert.deepEqual(f.calls.map(c => c.url), [url]);
    assert.ok((f.calls[0].body.text ?? f.calls[0].body.content).startsWith(msg.channelTest()));
    const refused = fakeFetch({ status: 404, body: { message: 'Unknown Webhook' } });
    assert.deepEqual(await sendTest(name, env, { fetchImpl: refused.fetchImpl }), { ok: false, error: `${name === 'slack' ? 'Slack' : 'Discord'} answered 404: Unknown Webhook` });
    const busy = fakeFetch({ status: 429, body: { message: 'slow down' } });
    assert.match((await sendTest(name, env, { fetchImpl: busy.fetchImpl })).error, /answered 429/, 'and it does not wait for its turn');
    assert.equal(busy.calls.length, 1);
  }
});

test('sendTest says what failed', async () => {
  const denied = fakeFetch({ status: 401, body: { error: 'unauthorized' } });
  const r = await sendTest('ntfy', ALL, { fetchImpl: denied.fetchImpl });
  assert.equal(r.ok, false);
  assert.match(r.error, /401/);
  assert.equal(denied.calls.length, 1);

  const down = fakeFetch({ error: new Error('fetch failed') });
  assert.deepEqual(await sendTest('ntfy', ALL, { fetchImpl: down.fetchImpl }), { ok: false, error: 'fetch failed' });
  assert.equal(down.calls.length, 1);

  assert.deepEqual(await sendTest('discord', {}), { ok: false, error: 'Discord is not set up in .env.' });
  assert.deepEqual(await sendTest('discord', { ...DISCORD, DISCORD_OWNER_ID: '' }),
    { ok: false, error: 'Discord is off: DISCORD_OWNER_ID is missing in .env.' });
  assert.deepEqual(await sendTest('slack', {}), { ok: false, error: 'Slack is not set up in .env.' });
  assert.deepEqual(await sendTest('signal', ALL), { ok: false, error: 'Unknown channel: signal.' });
});

// Discord has its own, longer wait, because the message goes over a connection that must be made first. It is the time that
// the wizard names on the screen, wherever Discord goes silent: discord.js alone waits a minute for the answer to a request.
test('sendTest answers within the time it names when Discord goes silent, and leaves no login running', { timeout: 5000 }, async t => {
  assert.equal(DISCORD_TEST_S, 20);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const options of [{ ready: false }, { silent: ['fetch'] }, { silent: ['send'] }]) {
    const what = JSON.stringify(options);
    const discord = fakeDiscord(options);
    const answers = [];
    sendTest('discord', DISCORD, { loadDiscord: discord.load }).then(answer => answers.push(answer));
    await settle();
    t.mock.timers.tick(DISCORD_TEST_S * 1000 - 1);
    await settle();
    assert.deepEqual([answers, discord.clients.map(c => c.destroyed)], [[], [false]], what);
    t.mock.timers.tick(1);
    await settle();
    assert.deepEqual(answers, [{ ok: false, error: 'Discord: no answer in 20 s' }], what);
    assert.deepEqual(discord.clients.map(c => c.destroyed), [true], what);
  }
});

// The message has arrived by then. Someone waits at the prompt for the word, and Discord may never say goodbye.
test('sendTest does not wait for the goodbye', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); // no time passes here
  const discord = fakeDiscord({ goodbye: false });
  const answers = [];
  sendTest('discord', DISCORD, { loadDiscord: discord.load }).then(answer => answers.push(answer));
  await settle();
  assert.deepEqual(answers, [{ ok: true }]);
  assert.deepEqual(discord.clients.map(c => [c.sent.length, c.destroyed]), [[1, true]]);
});

test('sendOnce sends to every channel and closes them', async () => {
  const f = fakeFetch();
  const discord = fakeDiscord();
  const sent = await sendOnce(ALL, 'crashed', msg.crashed(), { fetchImpl: f.fetchImpl, loadDiscord: discord.load, retryMs: [] });
  assert.ok(Array.isArray(sent) && sent.length === 1, `the first app to take it answers, got ${JSON.stringify(sent)}`);
  assert.deepEqual(f.calls.map(c => new URL(c.url).host).sort(), ['api.telegram.org', 'hooks.slack.com', 'ntfy.invalid']);
  assert.equal(discord.clients.length, 1);
  assert.equal(discord.clients[0].destroyed, true);
  assert.equal(discord.clients[0].sent.length, 1);
  // With no channel the notifier prints the alert instead; capture that line so the test output stays clean.
  const printed = [];
  const realLog = console.log;
  console.log = (...a) => { printed.push(a.join(' ')); };
  try {
    assert.equal(await sendOnce({}, 'crashed', msg.crashed(), { fetchImpl: boom }), null);
  } finally { console.log = realLog; }
  assert.deepEqual(printed, [`[alerts off] ${msg.crashed()}`]);
});

// The alert counts as sent once one app has it, so the crash alert must still reach a slower app before the channels
// close. A Discord closed while it connects loses the alert and logs in again on its own.
test('sendOnce closes the channels only after the slower one has sent', async () => {
  const f = fakeFetch();
  const discord = fakeDiscord();
  let connect;
  const connected = new Promise(resolve => { connect = resolve; });
  const sentAtClose = []; // how many messages each Discord client had sent when it was closed
  const loadDiscord = async () => {
    const lib = await discord.load();
    class SlowClient extends lib.Client {
      async login() { await connected; return super.login(); }
      async destroy() { sentAtClose.push(this.sent.length); return super.destroy(); }
    }
    return { ...lib, Client: SlowClient };
  };
  const sending = sendOnce({ ...TELEGRAM, ...DISCORD }, 'crashed', msg.crashed(), { fetchImpl: f.fetchImpl, loadDiscord, retryMs: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.length, 1); // Telegram has it; Discord is still connecting
  connect();
  assert.deepEqual(await sending, ['telegram']);
  assert.deepEqual(sentAtClose, [1]);
  assert.equal(discord.clients.length, 1);
});
