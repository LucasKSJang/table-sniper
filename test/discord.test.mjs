import { after as afterAll, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { sendTest } from '../src/channels/index.mjs';
import { approvalMessage, datePickerButtons, handoffButtons } from '../src/messages.mjs';
import {
  createDiscordChannel, discordMessages, slashCommands, toDiscordUpdate, relayInteraction, DISCORD_PERMISSIONS, discordInviteUrl,
} from '../src/channels/discord.mjs';

// Invented ids and token: nothing here is a real Discord user, server or bot.
const OWNER = '123456789012345678';
const STRANGER = '876543210987654321';
const TOKEN = 'invented-discord-token';

// When a test fails halfway, a login or a server of its own can go on. That would keep this file running for ever, and a CI
// job with it, so it fails instead.
afterAll(() => {
  setTimeout(() => {
    console.error('Something that a test in this file started is still running.');
    process.exit(1);
  }, 5000).unref();
});

// The names the fake shares with discord.js. The first test checks them against the real package.
const NAMES = {
  Events: { ClientReady: 'clientReady', InteractionCreate: 'interactionCreate' },
  GatewayIntentBits: { Guilds: 1 },
  MessageFlags: { Ephemeral: 64 },
};

// A fake discord.js. Each Client records its options and token and emits clientReady after login (the first
// `silent` clients never do, and their destroy() never resolves, as in discord.js 14.28.1). Its channels.fetch gives
// a channel that records what it is sent and the commands set on its server. loginErrors and fetchErrors: the errors
// the next logins and channel fetches throw, one each. goodbye: false gives clients whose destroy() never resolves, ready or
// not. logins() and destroys() count the calls across every client.
function fakeDiscord({ silent = 0, loginErrors = [], fetchErrors = [], commandsError = null, unsendable = 0, goodbye = true } = {}) {
  let unsendableLeft = unsendable;
  const clients = [];
  let loads = 0;
  let logins = 0;
  let destroys = 0;
  class Client extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.quiet = clients.length < silent;
      this.fetched = [];
      this.sent = [];
      this.commands = [];
      this.destroyed = false;
      clients.push(this);
      const client = this;
      this.channels = {
        async fetch(id) {
          client.fetched.push(id);
          const err = fetchErrors.shift();
          if (err) throw err;
          // A category or forum channel (or null) cannot be posted in: isSendable() is false for it.
          if (unsendableLeft > 0) { unsendableLeft--; return { isSendable: () => false }; }
          return {
            isSendable: () => true,
            send: async m => { client.sent.push(m); },
            guild: { commands: { set: async list => { if (commandsError) throw commandsError; client.commands.push(list); } } },
          };
        },
      };
    }
    async login(token) {
      logins++;
      this.token = token;
      const err = loginErrors.shift();
      if (err) throw err;
      if (!this.quiet) setImmediate(() => this.emit(NAMES.Events.ClientReady, this));
      return token;
    }
    async destroy() {
      destroys++;
      this.destroyed = true;
      if (this.quiet || !goodbye) await new Promise(() => {});
    }
  }
  return {
    clients, loads: () => loads, logins: () => logins, destroys: () => destroys,
    load: async () => { loads++; return { Client, ...NAMES }; },
  };
}

// A fake interaction: a button tap (customId) or a slash command (commandName), from the owner unless `user` says
// otherwise. Every answer is recorded in order; the one named `failing` throws.
function fakeInteraction({ user = OWNER, customId = null, commandName = null, failing = null } = {}) {
  const calls = [];
  const answer = name => async arg => {
    calls.push({ name, arg });
    if (name === failing) throw new Error('Unknown interaction');
  };
  return {
    id: 'i1', user: { id: user }, customId, commandName, calls,
    isButton: () => customId !== null,
    isChatInputCommand: () => commandName !== null,
    deferUpdate: answer('deferUpdate'), deferReply: answer('deferReply'), editReply: answer('editReply'),
    followUp: answer('followUp'), deleteReply: answer('deleteReply'),
  };
}
const names = interaction => interaction.calls.map(c => c.name);

const alert = over => ({ kind: 'slotAlert', title: 'Carbone', text: '[Carbone] hi', link: null, photo: null, buttons: null, menu: false, ...over });
const longText = () => Array.from({ length: 30 }, () => 'x'.repeat(99)).join('\n');
const quiet = () => {};

// Let pending promises and setImmediate callbacks run until `done()` holds, or for a while when nothing is expected.
// waitMs: how long to wait for something that takes its time.
const turn = () => new Promise(r => setImmediate(r));
async function until(done, waitMs = 0) {
  for (let i = 0; i < 200 && !done(); i++) await turn();
  for (const end = Date.now() + waitMs; Date.now() < end && !done();) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(done(), 'gave up waiting');
}
async function settle() {
  for (let i = 0; i < 20; i++) await turn();
}

test('the fake uses the names discord.js 14.28.1 exports', { timeout: 20_000 }, async () => {
  const real = await import('discord.js');
  assert.equal(real.version, '14.28.1');
  assert.equal(real.Events.ClientReady, 'clientReady');
  assert.equal(real.Events.InteractionCreate, 'interactionCreate');
  assert.equal(real.GatewayIntentBits.Guilds, 1);
  assert.equal(real.MessageFlags.Ephemeral, 64);
  for (const [group, values] of Object.entries(NAMES)) {
    for (const [key, value] of Object.entries(values)) assert.equal(real[group][key], value, `${group}.${key}`);
  }
});

test('package.json pins discord.js exactly', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(pkg.dependencies, { 'discord.js': '14.28.1', 'playwright-core': '1.64.0' });
});

test('the invite link asks for the bot, its slash commands and three permissions', () => {
  assert.equal(DISCORD_PERMISSIONS, 35840);
  assert.equal(discordInviteUrl('111111111111111111'),
    'https://discord.com/oauth2/authorize?client_id=111111111111111111&scope=bot%20applications.commands&permissions=35840');
});

test('discordMessages renders rows of buttons as Discord components', () => {
  const { text, buttons } = approvalMessage({ hold: { id: 'h1' }, slot: { date: '2026-10-21', time: '19:00', partySize: 2 },
    checkout: { chargeNowUsd: 0, requireCard: false, seating: '', policyText: '' }, deadline: 60_000, now: 0, testMode: false });
  assert.deepEqual(discordMessages(alert({ kind: 'approval', text, buttons })), [{
    content: text,
    components: [{ type: 1, components: [
      { type: 2, style: 2, label: '✅ Confirm', custom_id: 'ok:h1' },
      { type: 2, style: 2, label: '❌ Cancel', custom_id: 'no:h1' },
    ] }],
    allowedMentions: { parse: [] },
  }]);
  // A row of more than five buttons becomes rows of five. The menu adds nothing, and a reply's message may carry
  // its text alone.
  const seven = [Array.from({ length: 7 }, (_, i) => ({ label: `B${i}`, action: `b:${i}` }))];
  assert.deepEqual(discordMessages({ text: 'Pick one.', buttons: seven })[0].components.map(row => row.components.length), [5, 2]);
  assert.deepEqual(discordMessages({ text: 'table-sniper menu.', menu: true }),
    [{ content: 'table-sniper menu.', components: [], allowedMentions: { parse: [] } }]);
});

test('discordMessages splits text over 2000 characters at line ends', () => {
  const text = longText();
  assert.equal(text.length, 2999);
  const out = discordMessages({ text, buttons: handoffButtons('h1') });
  assert.equal(out.length, 2);
  const [first, second] = out;
  assert.ok(first.content.length <= 2000);
  assert.equal(text[first.content.length], '\n');
  assert.deepEqual(first.components, []);
  assert.deepEqual(second.components.flatMap(row => row.components.map(b => b.custom_id)), ['did:h1', 'didnt:h1']);
  assert.equal(out.map(m => m.content).join('\n'), text);
});

test('discordMessages cuts a line over 2000 characters hard, never inside an emoji', () => {
  const text = `${'x'.repeat(1999)}🍽${'y'.repeat(2500)}`;
  const out = discordMessages({ text });
  assert.deepEqual(out.map(m => m.content.length), [1999, 2000, 502]);
  assert.equal(out.map(m => m.content).join(''), text);
});

test('discordMessages moves rows past the fifth into another message', () => {
  const buttons = datePickerButtons('2026-12-20', 31, 'carbone');
  assert.equal(buttons.length, 8);
  assert.equal(buttons.flat().length, 32);
  const text = 'Carbone: which date should be auto-booked? (The bot books and pays without asking.)';
  const out = discordMessages({ text, buttons });
  assert.equal(out.length, 2);
  assert.equal(out[0].content, text);
  assert.equal(out[0].components.length, 5);
  assert.equal(out[1].components.length, 3);
  assert.equal('content' in out[1], false);
  const ids = out.flatMap(m => m.components.flatMap(row => row.components.map(b => b.custom_id)));
  assert.equal(ids.length, 32);
  assert.deepEqual(new Set(ids), new Set(buttons.flat().map(b => b.action)));
  for (const m of out) assert.deepEqual(m.allowedMentions, { parse: [] });
});

test('discordMessages attaches the photo to the first message', () => {
  const out = discordMessages(alert({ text: longText(), photo: '/tmp/invented-shot.png' }));
  assert.equal(out.length, 2);
  assert.deepEqual(out[0].files, [{ attachment: '/tmp/invented-shot.png', name: 'shot.png' }]);
  assert.equal('files' in out[1], false);
  assert.equal('files' in discordMessages(alert())[0], false);
});

test('slash commands come from the menu', () => {
  const commands = slashCommands();
  assert.deepEqual(commands.map(c => c.name), ['status', 'pause', 'resume', 'add-auto-book']);
  for (const c of commands) {
    assert.deepEqual(Object.keys(c), ['name', 'description']);
    assert.ok(c.description.length >= 1 && c.description.length <= 100, c.name);
  }
});

test('toDiscordUpdate keeps only the owner', { timeout: 5000 }, async () => {
  assert.deepEqual(toDiscordUpdate(fakeInteraction({ customId: 'ok:h1' }), OWNER), { type: 'callback', id: 'i1', data: 'ok:h1', channel: 'discord' });
  assert.equal(toDiscordUpdate(fakeInteraction({ customId: 'ok:h1', user: STRANGER }), OWNER), null);
  assert.deepEqual(toDiscordUpdate(fakeInteraction({ commandName: 'add-auto-book' }), OWNER), { type: 'message', text: 'Add auto-book', channel: 'discord' });
  assert.deepEqual(toDiscordUpdate(fakeInteraction({ commandName: 'menu' }), OWNER), { type: 'message', text: 'menu', channel: 'discord' });
  assert.equal(toDiscordUpdate(fakeInteraction({ commandName: 'status', user: STRANGER }), OWNER), null);
  assert.equal(toDiscordUpdate(fakeInteraction(), OWNER), null); // neither a button nor a slash command
  // Anyone else gets no answer at all.
  const stranger = fakeInteraction({ customId: 'ok:h1', user: STRANGER });
  let called = false;
  await relayInteraction(stranger, async () => { called = true; return { toast: 'Confirming now.' }; }, { ownerId: OWNER, log: quiet });
  assert.equal(called, false);
  assert.deepEqual(stranger.calls, []);
});

test('a tap is acknowledged before the handler runs', { timeout: 5000 }, async () => {
  // [I booked it] awaits fleet.handoff, which can take longer than Discord's 3 seconds.
  const tap = fakeInteraction({ customId: 'did:h1' });
  let finish;
  const handoff = new Promise(r => { finish = r; });
  const seen = [];
  const relay = relayInteraction(tap, async update => {
    tap.calls.push({ name: 'handler' });
    seen.push(update);
    await handoff;
    return { toast: 'Recorded as booked.' };
  }, { ownerId: OWNER, log: quiet });
  await until(() => tap.calls.length === 2);
  assert.deepEqual(names(tap), ['deferUpdate', 'handler']);
  finish();
  await relay;
  assert.deepEqual(names(tap), ['deferUpdate', 'handler', 'followUp']);
  assert.deepEqual(tap.calls[2].arg, { content: 'Recorded as booked.', flags: 64 });
  assert.deepEqual(seen, [{ type: 'callback', id: 'i1', data: 'did:h1', channel: 'discord' }]);

  // A reply's message follows the toast, as the messages discordMessages makes.
  const message = { text: 'Carbone: which date should be auto-booked?', buttons: datePickerButtons('2026-12-20', 31, 'carbone') };
  const pick = fakeInteraction({ customId: 'auto:r:carbone' });
  await relayInteraction(pick, async () => ({ toast: 'Pick a date.', message }), { ownerId: OWNER, log: quiet });
  assert.deepEqual(names(pick), ['deferUpdate', 'followUp', 'followUp', 'followUp']);
  assert.deepEqual(pick.calls.slice(2).map(c => c.arg), discordMessages(message));
});

test("a toast that cannot be shown does not drop the reply's message", { timeout: 5000 }, async () => {
  const logs = [];
  const message = { text: 'Paused for 1 hour.', buttons: [[{ label: 'Resume', action: 'resume' }]] };
  const tap = fakeInteraction({ customId: 'pause:1h' });
  tap.followUp = async arg => {
    tap.calls.push({ name: 'followUp', arg });
    if (arg.flags === 64) throw new Error('Unknown interaction');
  };
  await relayInteraction(tap, async () => ({ toast: 'Paused.', message }), { ownerId: OWNER, log: line => logs.push(line) });
  assert.deepEqual(names(tap), ['deferUpdate', 'followUp', 'followUp']);
  assert.deepEqual(tap.calls[2].arg, discordMessages(message)[0]);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /Unknown interaction/);
});

test("a slash command's first message edits the deferred reply", { timeout: 5000 }, async () => {
  const status = fakeInteraction({ commandName: 'status' });
  const seen = [];
  await relayInteraction(status, async u => { seen.push(u); return { message: { text: 'All quiet.', menu: true } }; }, { ownerId: OWNER, log: quiet });
  assert.deepEqual(seen, [{ type: 'message', text: 'Status', channel: 'discord' }]);
  assert.deepEqual(names(status), ['deferReply', 'editReply']);
  assert.deepEqual(status.calls[1].arg, { content: 'All quiet.', components: [], allowedMentions: { parse: [] } });

  const message = { text: 'Carbone: which date should be auto-booked?', buttons: datePickerButtons('2026-12-20', 31, 'carbone') };
  const auto = fakeInteraction({ commandName: 'add-auto-book' });
  await relayInteraction(auto, async () => ({ message }), { ownerId: OWNER, log: quiet });
  assert.deepEqual(names(auto), ['deferReply', 'editReply', 'followUp']);
  assert.deepEqual(auto.calls.slice(1).map(c => c.arg), discordMessages(message));

  // With no message, the "thinking" reply goes away, also when the handler throws.
  const nothing = fakeInteraction({ commandName: 'resume' });
  await relayInteraction(nothing, async () => null, { ownerId: OWNER, log: quiet });
  assert.deepEqual(names(nothing), ['deferReply', 'deleteReply']);
  const logs = [];
  const broken = fakeInteraction({ commandName: 'status' });
  await relayInteraction(broken, async () => { throw new Error('boom'); }, { ownerId: OWNER, log: line => logs.push(line) });
  assert.deepEqual(names(broken), ['deferReply', 'deleteReply']);
  assert.deepEqual(logs, ['discord handler: boom']);
});

test('a tap that cannot be acknowledged does nothing', { timeout: 5000 }, async () => {
  const tap = fakeInteraction({ customId: 'ok:h1', failing: 'deferUpdate' });
  const logs = [];
  let called = false;
  await relayInteraction(tap, async () => { called = true; return { toast: 'Confirming now.' }; }, { ownerId: OWNER, log: line => logs.push(line) });
  assert.equal(called, false);
  assert.deepEqual(names(tap), ['deferUpdate']);
  assert.deepEqual(logs, ['discord: Unknown interaction']);
});

test('the channel loads discord.js only when used, asks for the Guilds intent only, and registers the menu on its server', { timeout: 5000 }, async () => {
  const discord = fakeDiscord();
  const channel = createDiscordChannel({ token: TOKEN, channelId: 'C1', ownerId: OWNER, loadDiscord: discord.load, log: quiet });
  assert.equal(channel.name, 'discord');
  assert.equal(channel.photos, true);
  assert.equal(discord.loads(), 0);

  const table = alert({ text: '[Carbone] 🍽 Table open: Mon 12/21 7:00 PM · for 2\nBook it: https://example.test/book', link: 'https://example.test/book' });
  await channel.send(table);
  assert.equal(discord.loads(), 1);
  assert.equal(discord.clients.length, 1);
  const [client] = discord.clients;
  assert.deepEqual(client.options.intents, [1]);
  assert.equal(client.token, TOKEN);
  assert.deepEqual(client.fetched, ['C1']);
  assert.deepEqual(client.sent, discordMessages(table));

  const ac = new AbortController();
  const seen = [];
  const listening = channel.listen(async u => { seen.push(u); return null; }, { signal: ac.signal });
  await until(() => client.commands.length === 1);
  assert.deepEqual(client.commands, [slashCommands()]);
  const tap = fakeInteraction({ customId: 'pause:1h' });
  client.emit('interactionCreate', tap);
  await until(() => seen.length === 1);
  assert.deepEqual(seen, [{ type: 'callback', id: 'i1', data: 'pause:1h', channel: 'discord' }]);
  assert.deepEqual(names(tap), ['deferUpdate']);
  ac.abort();
  await listening;
  assert.equal(discord.clients.length, 1); // sending and listening share the one client
  assert.deepEqual(client.fetched, ['C1']); // and the channel it fetched

  await channel.close();
  assert.equal(client.destroyed, true);
});

test('a connection that never gets ready gives up', { timeout: 5000 }, async () => {
  const discord = fakeDiscord({ silent: 1 });
  const channel = createDiscordChannel({ token: TOKEN, channelId: 'C1', ownerId: OWNER, loadDiscord: discord.load, log: quiet, readyTimeoutMs: 20 });
  await assert.rejects(channel.send(alert()), /did not connect/);
  assert.equal(discord.clients[0].destroyed, true);
  // The failed connection is forgotten, so the next send tries again.
  await channel.send(alert());
  assert.equal(discord.clients.length, 2);
  assert.equal(discord.clients[1].sent.length, 1);
});

// A send that was on its way when the channel closed must not log in again by itself: nobody would end that login.
test('closing the channel while it connects leaves no login running', { timeout: 5000 }, async () => {
  for (const connects of [true, false]) {
    const discord = fakeDiscord({ silent: 1 });
    const channel = createDiscordChannel({ token: TOKEN, channelId: 'C1', ownerId: OWNER, loadDiscord: discord.load, log: quiet, readyTimeoutMs: 20 });
    const sending = channel.send(alert()).catch(() => {});
    await until(() => discord.logins() === 1);
    const [client] = discord.clients;
    const closing = channel.close();
    if (connects) {
      client.quiet = false;
      client.emit('clientReady', client);
    }
    await Promise.all([sending, closing]);
    await settle();
    assert.deepEqual(discord.clients.map(c => c.destroyed), [true], connects ? 'it gets ready' : 'it never gets ready');
  }
});

// Discord can leave a goodbye without an answer, and the library then waits half a minute, or for ever when it was connecting
// again. A login that is still going on ends at once, and nobody waits for that.
test('closing waits five seconds at most, and not for a login', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [what, options, waits] of [['no goodbye', { goodbye: false }, 5000], ['still connecting', { silent: 1 }, 0]]) {
    const discord = fakeDiscord(options);
    const channel = createDiscordChannel({ token: TOKEN, channelId: 'C1', ownerId: OWNER, loadDiscord: discord.load, log: quiet });
    channel.send(alert()).catch(() => {});
    await settle();
    let closed = false;
    channel.close().then(() => { closed = true; });
    await settle();
    assert.equal(discord.destroys(), 1, what);
    if (waits) {
      t.mock.timers.tick(waits - 1);
      await settle();
      assert.equal(closed, false, what);
      t.mock.timers.tick(1);
      await settle();
    }
    assert.equal(closed, true, what);
  }
});

// A Discord on this computer that the real discord.js logs in to: a first request, and then the gateway that its answer
// names. trouble is what goes wrong here until heal(). After it all works, and what was left without an answer gets one.
// connections are those that reached the gateway, logins how often a bot said there who it is, and messages what it posted.
const TROUBLES = ['no answer', 'refused', 'reset', '503', 'no handshake', 'no hello', 'no ready', 'no goodbye'];
// rest: more options for the library's own requests.
async function localDiscord(t, trouble = null, { rest = {} } = {}) {
  const local = { connections: [], logins: 0, messages: 0, open: () => local.connections.filter(c => !c.destroyed).length };
  const late = [];
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const frame = body => {
    const text = Buffer.from(JSON.stringify(body));
    return Buffer.concat([Buffer.from(text.length < 126 ? [0x81, text.length] : [0x81, 126, text.length >> 8, text.length & 255]), text]);
  };
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') local.messages++;
    if (req.url.includes('/channels/')) {
      const unanswered = { 'no channel': 'GET', 'no message': 'POST' }[trouble]; // only with these the channel is there
      if (!unanswered) return json(res, 404, { message: 'Unknown Channel', code: 10003 });
      const channel = { id: '222222222222222222', type: 1, recipients: [{ id: '3', username: 'invented', discriminator: '0' }] };
      return req.method === unanswered ? late.push(() => json(res, 200, channel)) : json(res, 200, channel);
    }
    const answer = () => json(res, 200, { url: `ws://127.0.0.1:${port}`, shards: 1,
      session_start_limit: { total: 1000, remaining: 999, reset_after: 60_000, max_concurrency: 1 } });
    if (trouble === 'no answer') late.push(answer);
    else answer();
    if (trouble === 'refused') server.close(); // from here on nobody listens
  });
  server.on('upgrade', (req, socket) => {
    local.connections.push(socket);
    socket.on('error', () => {});
    socket.on('end', () => socket.destroy()); // the bot has hung up
    const hello = () => socket.write(frame({ op: 10, d: { heartbeat_interval: 2_000_000_000 } })); // no heartbeat to count
    const ready = () => socket.write(frame({ op: 0, t: 'READY', s: 1, d: { v: 10, session_id: 'x', resume_gateway_url: `ws://127.0.0.1:${port}`,
      user: { id: '1', username: 'invented', discriminator: '0', bot: true }, guilds: [], application: { id: '1', flags: 0 } } }));
    const handshake = () => {
      const key = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
      if (trouble === 'no hello') late.push(hello);
      else hello();
    };
    const mute = trouble === 'no goodbye'; // for good: it says hello, and then never another word
    const nth = local.connections.length;
    socket.on('data', data => {
      if (mute) return;
      if ((data[0] & 15) === 8) return socket.end(Buffer.from([0x88, 0])); // a goodbye is answered
      local.logins++;
      if (trouble === 'no ready') late.push(ready);
      else if (trouble === 'drops') socket.write(frame({ op: 9, d: false })); // this login is refused: again, please
      else ready();
    });
    if (trouble === 'reset') socket.destroy();
    else if (trouble === '503') socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
    else if (trouble === 'no handshake' || (trouble === 'drops' && nth > 2)) late.push(handshake);
    else handshake();
    if (trouble === 'drops' && nth === 2) setTimeout(() => socket.destroy(), 200); // while the library waits to log in again
  });
  const listen = (at = 0) => new Promise(resolve => server.listen(at, '127.0.0.1', resolve));
  await listen();
  const { port } = server.address();
  const clients = [];
  t.after(() => {
    // A login that a test found going on must not go on for ever, or the test run would never end.
    for (const { ws } of clients) if (ws._ws) ws._ws.options.retrieveSessionInfo = () => new Promise(() => {});
    server.close();
    server.closeAllConnections();
    local.connections.forEach(c => c.destroy());
  });
  const lib = await import('discord.js');
  local.load = async () => ({ ...lib, Client: class extends lib.Client {
    constructor(options) { super({ ...options, rest: { api: `http://127.0.0.1:${port}/api`, ...rest } }); clients.push(this); }
  } });
  local.trouble = what => { trouble = what; };
  local.heal = async () => {
    if (trouble === 'refused') await listen(port);
    trouble = null;
    late.splice(0).forEach(answer => answer());
  };
  return local;
}
// discord.js waits half a second before it connects again.
const aWhile = () => new Promise(resolve => setTimeout(resolve, 1200));

// destroy() alone does not end a login that is going on in discord.js 14.28.1: it connects again later, or a late answer
// lets it in. Someone at the wizard would leave one behind with every try, and the running bot one a minute.
test('a login that is given up is over in discord.js too, whatever was wrong and whenever Discord works again', { timeout: 15_000 }, async t => {
  const ids = { channelId: '222222222222222222', ownerId: OWNER };
  const givesUp = {
    sendTest: async loadDiscord => {
      const env = { DISCORD_BOT_TOKEN: TOKEN, DISCORD_CHANNEL_ID: ids.channelId, DISCORD_OWNER_ID: ids.ownerId };
      assert.equal((await sendTest('discord', env, { loadDiscord, testTimeoutMs: 1000, closeTimeoutMs: 200 })).ok, false);
    },
    'close() at once': async loadDiscord => { // before the library is loaded
      const channel = createDiscordChannel({ token: TOKEN, ...ids, loadDiscord, log: quiet, readyTimeoutMs: 1000, closeTimeoutMs: 200 });
      await Promise.all([assert.rejects(channel.send(alert())), channel.close()]);
    },
    'close() later': async loadDiscord => {
      const channel = createDiscordChannel({ token: TOKEN, ...ids, loadDiscord, log: quiet, closeTimeoutMs: 200 });
      const sending = assert.rejects(channel.send(alert()));
      await new Promise(resolve => setTimeout(resolve, 700));
      await channel.close();
      await sending;
    },
  };
  const cases = Object.keys(givesUp).flatMap(how => TROUBLES.map(trouble => [how, trouble]));
  const after = await Promise.all(cases.map(async ([how, trouble]) => {
    const discord = await localDiscord(t, trouble);
    await givesUp[how](discord.load);
    const [tried, logins] = [discord.connections.length, discord.logins];
    assert.equal(tried > 0, !['no answer', 'refused'].includes(trouble), `${how}, ${trouble}: it got as far as that`);
    await discord.heal();
    await aWhile();
    return `${how}, ${trouble}: ${discord.logins - logins} logins, ${discord.connections.length - tried} new tries, ${discord.open()} open`;
  }));
  assert.deepEqual(after, cases.map(([how, trouble]) => `${how}, ${trouble}: 0 logins, 0 new tries, 0 open`));
});

// The library connects a session that broke again by itself, and closing the channel meanwhile must end that too.
test('a session whose connection broke can be closed, and stays closed', { timeout: 15_000 }, async t => {
  const cases = [
    ['closed in the pause before a new connection', null, () => new Promise(resolve => setTimeout(resolve, 100))],
    ['closed while the new one waits for its hello', 'no hello', discord => until(() => discord.connections.length === 2, 2000)],
    ['closed while the new one waits to be ready, and its goodbye gets no answer', 'no goodbye', async discord => {
      await until(() => discord.connections.length === 2, 2000);
      await new Promise(resolve => setTimeout(resolve, 100)); // for its hello
    }],
  ];
  const after = await Promise.all(cases.map(async ([when, trouble, untilThen]) => {
    const discord = await localDiscord(t);
    const channel = createDiscordChannel({ token: TOKEN, channelId: '222222222222222222', ownerId: OWNER, loadDiscord: discord.load, log: quiet, closeTimeoutMs: 200 });
    await assert.rejects(channel.send(alert()), /Unknown Channel/); // logged in, although this channel is not there
    assert.deepEqual([discord.logins, discord.open()], [1, 1]);
    discord.trouble(trouble);
    discord.connections[0].destroy();
    await untilThen(discord);
    const tried = discord.connections.length;
    const closing = await Promise.race([channel.close().then(() => 'it closes'), aWhile().then(() => 'close() never returns')]);
    await discord.heal();
    await aWhile();
    return `${when}: ${closing}, ${discord.logins - 1} logins, ${discord.connections.length - tried} new tries, ${discord.open()} open`;
  }));
  assert.deepEqual(after, cases.map(([when]) => `${when}: it closes, 0 logins, 0 new tries, 0 open`));
});

// discord.js repeats a request without an answer for a minute, and a late answer about the channel would lead to the message.
// By then the person has read that the test failed, and maybe sent another.
test('a test message that was given up on is not sent later', { timeout: 15_000 }, async t => {
  const env = { DISCORD_BOT_TOKEN: TOKEN, DISCORD_CHANNEL_ID: '222222222222222222', DISCORD_OWNER_ID: OWNER };
  await Promise.all([['no channel', 0], ['no message', 700]].map(async ([trouble, worksAfterMs]) => {
    const discord = await localDiscord(t, trouble, { rest: { timeout: 300 } }); // so it repeats one after 300 ms
    assert.deepEqual(await sendTest('discord', env, { loadDiscord: discord.load, testTimeoutMs: 500 }), { ok: false, error: 'Discord: no answer in 0.5 s' });
    const sent = discord.messages;
    assert.equal(sent > 0, trouble === 'no message', `${trouble}: it got as far as that`);
    await new Promise(resolve => setTimeout(resolve, worksAfterMs));
    await discord.heal();
    await aWhile();
    assert.deepEqual([discord.logins, discord.messages - sent, discord.open()], [1, 0, 0], trouble);
  }));
});

// discord.js waits 5 to 6.5 seconds between two logins. Its own wait goes on when the connection breaks meanwhile, and it then
// logs in on the next connection before that is open: an error that nobody takes, which ends the bot. This test has to last
// longer than that wait.
test('a connection that breaks in the wait before a login ends neither the bot nor the login', { timeout: 20_000 }, async t => {
  const discord = await localDiscord(t, 'drops');
  const channel = createDiscordChannel({ token: TOKEN, channelId: '222222222222222222', ownerId: OWNER, loadDiscord: discord.load, log: quiet });
  const sending = assert.rejects(channel.send(alert()), /Unknown Channel/); // logged in after all, although this channel is not there
  await new Promise(resolve => setTimeout(resolve, 7000));
  assert.deepEqual([discord.connections.length, discord.logins], [3, 1]);
  await discord.heal();
  await sending;
  assert.equal(discord.logins, 2);
  await channel.close();
});

// Discord takes one login in 5 seconds from a bot, and the wait for that is the bot's own.
test('two logins are at least five seconds apart, and a wait ends with its connection', { timeout: 5000 }, async t => {
  let ran = 0; // for how long the computer has been on, which no change of its clock touches
  let clock = Date.UTC(2026, 11, 22, 12);
  t.mock.method(performance, 'now', () => ran);
  t.mock.method(Date, 'now', () => clock);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const discord = fakeDiscord();
  await createDiscordChannel({ token: TOKEN, channelId: 'C1', ownerId: OWNER, loadDiscord: discord.load, log: quiet }).send(alert());
  const throttler = await discord.clients[0].options.ws.buildIdentifyThrottler();
  const log = [];
  const login = async name => {
    const connection = new AbortController();
    throttler.waitForIdentify(0, connection.signal).then(() => log.push(name), err => log.push(`${name}: ${err.name}`));
    await settle();
    return connection;
  };
  const after = async ms => { ran += ms; clock += ms; t.mock.timers.tick(ms); await settle(); };
  await login('first');
  assert.deepEqual(log, ['first'], 'at once');
  const breaks = await login('second');
  await after(2000);
  breaks.abort();
  await settle();
  await login('third');
  await after(2999);
  assert.deepEqual(log, ['first', 'second: AbortError'], 'after 4999 ms');
  await after(2000);
  assert.deepEqual(log, ['first', 'second: AbortError', 'third']);
  // Set back an hour, the clock made the next login wait for an hour, and set forward it let two come at once.
  for (const hours of [-1, 1]) {
    clock += hours * 3_600_000;
    log.length = 0;
    await login('next');
    await after(4999);
    assert.deepEqual(log, [], `${hours} h, after 4999 ms`);
    await after(2000);
    assert.deepEqual(log, ['next'], `${hours} h, after 6999 ms`);
  }
  const gone = new AbortController();
  gone.abort();
  await assert.rejects(throttler.waitForIdentify(0, gone.signal), { name: 'AbortError' }, 'one that broke before the wait');
});

// Discord takes 1,000 logins a day from a bot. One that makes more loses its token, and in a long outage each login can fail.
test('a day of failing logins stays below what Discord allows, and the first ones come soon', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(performance, 'now', () => Date.now()); // the mocked clock, which moves with the ticks
  const discord = fakeDiscord({ loginErrors: [new Error('Unexpected server response: 503')] });
  const channel = createDiscordChannel({ token: TOKEN, channelId: 'C1', ownerId: OWNER, loadDiscord: discord.load, log: quiet });
  await assert.rejects(channel.send(alert()), /503/);
  await channel.send(alert());
  const waits = await Promise.all(discord.clients.map(client => client.options.ws.buildIdentifyThrottler()));
  assert.equal(waits.length, 2);
  // One login after the other, for so long, by two clients in turn: Discord counts for the bot, whichever of them it is.
  const loginsFor = async ms => {
    const [at, end] = [[], Date.now() + ms];
    (async () => {
      for (let n = 0; Date.now() < end; n++) {
        await waits[n % 2].waitForIdentify(0, new AbortController().signal);
        at.push(Date.now() + ms - end);
      }
    })();
    while (Date.now() < end) {
      for (let i = 0; i < 10; i++) await null;
      t.mock.timers.tick(5000);
    }
    return at;
  };
  const day = await loginsFor(86_400_000);
  assert.ok(day.length > 500 && day.length < 900, `${day.length} logins in a day`);
  assert.ok(day[4] <= 60_000, 'a short trouble is over soon');
  assert.ok(day.slice(1).every((time, i) => time - day[i] >= 5000));
  t.mock.timers.tick(7_200_000);
  const firstMinute = logins => logins.filter(time => time <= 60_000);
  assert.deepEqual(firstMinute(await loginsFor(120_000)), firstMinute(day), 'as soon again after a quiet while');
});

// end() speaks to parts of the library that another version can have under other names.
test('a client is ended also when the library has changed inside', { timeout: 5000 }, async () => {
  const shards = shard => ({ _ws: { options: {}, strategy: { shards: new Map([[0, shard]]) } } });
  const rest = () => ({ options: { makeRequest: async () => 'an answer' } });
  for (const [ws, what, itsRest = rest()] of [
    [undefined, 'no ws'], [{}, 'no _ws'], [{ _ws: { strategy: { shards: new Map() } } }, 'no options'], [{ _ws: { options: {} } }, 'no strategy'],
    [{ _ws: { options: {}, strategy: {} } }, 'no shards'], [shards({ connection: null }), 'no timeoutAbortControllers'],
    [shards({ timeoutAbortControllers: new Map(), connection: {} }), 'a connection without on()'],
    [shards({ timeoutAbortControllers: new Map() }), 'no options of its requests', {}],
    [shards({ timeoutAbortControllers: new Map() }), 'options that cannot be changed', { options: Object.freeze(rest().options) }],
  ]) {
    const discord = fakeDiscord({ silent: 1 });
    const loadDiscord = async () => {
      const lib = await discord.load();
      return { ...lib, Client: class extends lib.Client { ws = ws; rest = itsRest; } };
    };
    const channel = createDiscordChannel({ token: TOKEN, channelId: 'C1', ownerId: OWNER, loadDiscord, log: quiet, readyTimeoutMs: 5 });
    await assert.rejects(channel.send(alert()), /did not connect/, what);
    assert.equal(discord.destroys(), 1, what);
    // What is still there is ended all the same: neither half depends on the other.
    if (ws?._ws?.options) assert.equal(typeof ws._ws.options.retrieveSessionInfo, 'function', what);
    if (itsRest.options && !Object.isFrozen(itsRest.options)) await assert.rejects(itsRest.options.makeRequest(), /has ended/, what);
  }
});

// Discord allows a bot about 1,000 logins a day. A wrong channel id, or a server the bot is not on yet, must cost
// none: the logged-in client stays, and only the channel is fetched again.
test('a channel that cannot be fetched keeps the client logged in, and the next send fetches it again', { timeout: 5000 }, async () => {
  const discord = fakeDiscord({ fetchErrors: [new Error('Missing Access'), new Error('Missing Access')] });
  const channel = createDiscordChannel({ token: TOKEN, channelId: 'C1', ownerId: OWNER, loadDiscord: discord.load, log: quiet });
  await assert.rejects(channel.send(alert()), /Missing Access/);
  await assert.rejects(channel.send(alert()), /Missing Access/);
  assert.equal(discord.destroys(), 0);
  await channel.send(alert());
  assert.equal(discord.logins(), 1);
  assert.equal(discord.destroys(), 0);
  assert.equal(discord.clients.length, 1);
  assert.deepEqual(discord.clients[0].fetched, ['C1', 'C1', 'C1']);
  assert.deepEqual(discord.clients[0].sent, discordMessages(alert()));
  // close ends the session: a send after it logs in again and fetches the channel with the new client.
  await channel.close();
  await channel.send(alert());
  assert.equal(discord.logins(), 2);
  assert.deepEqual(discord.clients[1].fetched, ['C1']);
  assert.equal(discord.clients[1].sent.length, 1);
});

// A fetch that resolves to null, a category or a forum channel is not an error to discord.js, but nothing can be
// posted in it. It must not be remembered: the next use fetches again, on the same login.
test('a channel the bot cannot post in is refused with a clear error, and the next send fetches it again', { timeout: 5000 }, async () => {
  const discord = fakeDiscord({ unsendable: 1 });
  const channel = createDiscordChannel({ token: TOKEN, channelId: 'C1', ownerId: OWNER, loadDiscord: discord.load, log: quiet });
  await assert.rejects(channel.send(alert()), { message: 'The Discord channel C1 is not a text channel the bot can post in.' });
  assert.equal(discord.logins(), 1);
  assert.equal(discord.destroys(), 0);
  await channel.send(alert());
  assert.equal(discord.logins(), 1);
  assert.deepEqual(discord.clients[0].fetched, ['C1', 'C1']);
  assert.deepEqual(discord.clients[0].sent, discordMessages(alert()));
});

test('listen tries again a minute after a failed connection; taps work without the slash commands, and failures are only logged', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const discord = fakeDiscord({ loginErrors: [new Error('getaddrinfo ENOTFOUND')], commandsError: new Error('Missing Access') });
  const logs = [];
  const channel = createDiscordChannel({ token: TOKEN, channelId: 'C1', ownerId: OWNER, loadDiscord: discord.load, log: line => logs.push(line) });
  const ac = new AbortController();
  const seen = [];
  const listening = channel.listen(async u => { seen.push(u); return { toast: 'Done.' }; }, { signal: ac.signal });
  await until(() => logs.length === 1);
  assert.deepEqual(logs, ['discord: getaddrinfo ENOTFOUND']);
  assert.equal(discord.clients[0].destroyed, true);
  t.mock.timers.tick(59_999);
  await settle();
  assert.equal(discord.clients.length, 1);
  t.mock.timers.tick(1);
  await until(() => logs.length === 2);
  assert.equal(logs[1], 'discord: could not register the slash commands: Missing Access');
  // The tap reaches the handler. Its answer is refused, which is logged rather than left to crash the bot.
  const tap = fakeInteraction({ customId: 'pause:1h', failing: 'followUp' });
  discord.clients[1].emit('interactionCreate', tap);
  await until(() => logs.length === 3);
  assert.deepEqual(names(tap), ['deferUpdate', 'followUp']);
  assert.deepEqual(seen, [{ type: 'callback', id: 'i1', data: 'pause:1h', channel: 'discord' }]);
  assert.equal(logs[2], 'discord: Unknown interaction');
  ac.abort();
  await listening;
});

test('listen fetches a channel it could not reach again a minute later, without logging in again', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const discord = fakeDiscord({ fetchErrors: [new Error('Unknown Channel')] });
  const logs = [];
  const channel = createDiscordChannel({ token: TOKEN, channelId: 'C1', ownerId: OWNER, loadDiscord: discord.load, log: line => logs.push(line) });
  const ac = new AbortController();
  const seen = [];
  const listening = channel.listen(async u => { seen.push(u); return null; }, { signal: ac.signal });
  await until(() => logs.length === 1);
  assert.deepEqual(logs, ['discord: Unknown Channel']);
  const [client] = discord.clients;
  assert.deepEqual(client.commands, []);
  t.mock.timers.tick(59_999);
  await settle();
  assert.deepEqual(client.fetched, ['C1']);
  t.mock.timers.tick(1);
  await until(() => client.commands.length === 1);
  assert.deepEqual(client.commands, [slashCommands()]);
  assert.deepEqual(client.fetched, ['C1', 'C1']);
  assert.equal(discord.logins(), 1);
  assert.equal(discord.destroys(), 0);
  assert.equal(discord.clients.length, 1);
  // Taps reach the handler as before.
  const tap = fakeInteraction({ customId: 'pause:1h' });
  client.emit('interactionCreate', tap);
  await until(() => seen.length === 1);
  assert.deepEqual(seen, [{ type: 'callback', id: 'i1', data: 'pause:1h', channel: 'discord' }]);
  assert.deepEqual(names(tap), ['deferUpdate']);
  ac.abort();
  await listening;
});
