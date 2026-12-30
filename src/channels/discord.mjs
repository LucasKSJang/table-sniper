import { bounded } from '../bounded.mjs';
import { MENU } from '../messages.mjs';

// Discord's limits: characters in a message, buttons in a row, rows in a message.
const TEXT_MAX = 2000;
const ROW_MAX = 5;
const ROWS_MAX = 5;
const EPHEMERAL = 64; // MessageFlags.Ephemeral: only the person who tapped sees the message
const RETRY_MS = 60_000;

// View Channel (1024), Send Messages (2048) and Attach Files (32768): all the bot does in its one channel.
export const DISCORD_PERMISSIONS = 1024 + 2048 + 32768;

// The link that adds the bot to the owner's server, with the right to register its slash commands there.
export const discordInviteUrl = applicationId =>
  `https://discord.com/oauth2/authorize?client_id=${applicationId}&scope=bot%20applications.commands&permissions=${DISCORD_PERMISSIONS}`;

const reason = err => String(err?.message ?? err);
const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

// Parts of at most TEXT_MAX characters. Each ends at the last line end that fits, and that line end is dropped, so
// the parts joined with '\n' give the text back. A line longer than that is cut hard, never inside an emoji.
export function splitText(text) {
  const parts = [];
  let rest = text;
  while (rest.length > TEXT_MAX) {
    const lineEnd = rest.lastIndexOf('\n', TEXT_MAX);
    if (lineEnd > 0) {
      parts.push(rest.slice(0, lineEnd));
      rest = rest.slice(lineEnd + 1);
    } else {
      const cut = /[\uD800-\uDBFF]/.test(rest[TEXT_MAX - 1]) ? TEXT_MAX - 1 : TEXT_MAX;
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
  }
  return [...parts, rest];
}

// An alert, or a reply's message, as Discord messages: the text split to fit, the first five rows of buttons on its
// last part, and each five rows after that in a message of their own, so every button stays tappable. A photo goes
// on the first message. The menu adds nothing, since the slash commands are always there. No message pings anyone.
// Components are Discord's raw shapes: an action row is type 1, a button type 2, style 2 is the grey one.
export function discordMessages({ text, buttons, photo } = {}) {
  const rows = (buttons ?? []).flatMap(row => chunks(row, ROW_MAX)).map(row => ({
    type: 1, components: row.map(b => ({ type: 2, style: 2, label: b.label, custom_id: b.action })),
  }));
  const [first = [], ...more] = chunks(rows, ROWS_MAX);
  const messages = splitText(text ?? '').map(content => ({ content, components: [] }));
  messages.at(-1).components = first;
  messages.push(...more.map(components => ({ components })));
  if (photo) messages[0].files = [{ attachment: photo, name: 'shot.png' }];
  return messages.map(m => ({ ...m, allowedMentions: { parse: [] } }));
}

// The menu as slash commands, registered on the owner's server only, where they appear at once.
export const slashCommands = (menu = MENU) => menu.flat().map(({ name, description }) => ({ name, description }));

// Only the owner's button taps and slash commands count. A slash command arrives as its menu label, the words a
// Telegram user taps; anything else, and anyone else's, is null.
export function toDiscordUpdate(interaction, ownerId) {
  if (interaction.user?.id !== String(ownerId)) return null;
  if (interaction.isButton()) return { type: 'callback', id: interaction.id, data: interaction.customId, channel: 'discord' };
  if (interaction.isChatInputCommand()) {
    const text = MENU.flat().find(c => c.name === interaction.commandName)?.label ?? interaction.commandName;
    return { type: 'message', text, channel: 'discord' };
  }
  return null;
}

// Run one interaction through the commands. Discord shows "This interaction failed" unless an interaction is
// answered within 3 seconds, and a handler can take longer ([I booked it] awaits the hand-off), so it is acknowledged
// first. When even that fails, nothing has been done and tapping again is safe. A tap's toast is a message only the
// owner sees; a slash command's first message replaces its "thinking" reply, which goes away when there is none.
export async function relayInteraction(interaction, onUpdate, { ownerId, log = console.error }) {
  const update = toDiscordUpdate(interaction, ownerId);
  if (!update) return;
  const tap = update.type === 'callback';
  try {
    await (tap ? interaction.deferUpdate() : interaction.deferReply());
  } catch (err) {
    log(`discord: ${reason(err)}`);
    return;
  }
  let reply = null;
  try { reply = await onUpdate(update); } catch (err) { log(`discord handler: ${reason(err)}`); }
  const messages = reply?.message ? discordMessages(reply.message) : [];
  if (tap) {
    if (reply?.toast) {
      try { await interaction.followUp({ content: reply.toast, flags: EPHEMERAL }); } catch (err) { log(`discord: ${reason(err)}`); }
    }
    for (const m of messages) await interaction.followUp(m);
  } else if (messages.length) {
    await interaction.editReply(messages[0]);
    for (const m of messages.slice(1)) await interaction.followUp(m);
  } else {
    await interaction.deleteReply();
  }
}

// Resolves after `ms`, or as soon as `signal` aborts; with no `ms`, only when it aborts.
function wait(signal, ms) {
  return new Promise(resolve => {
    if (signal?.aborted) return resolve();
    let timer;
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    if (ms !== undefined) timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

// A promise made on first use and shared. Once it fails it is forgotten, so the next use makes it again.
function shared(make) {
  let current = null;
  return {
    get() {
      if (!current) {
        const attempt = make();
        attempt.catch(() => { if (current === attempt) current = null; });
        current = attempt;
      }
      return current;
    },
    forget() {
      const was = current;
      current = null;
      return was;
    },
  };
}

// The wait before a login, given to discord.js in place of its own. That one goes on when the connection breaks meanwhile
// (14.28.1), and the library then logs in on the next connection before it is open: an error that nobody takes, which ends the
// bot. This wait ends with its connection, as the library itself expects of one.
// Discord takes one login in 5 seconds and 1,000 a day, and a bot that makes more loses its token. So ten logins in an hour are
// 6 seconds apart, since one can travel faster than the one before it, and any more 2 minutes, however long an outage lasts.
// The time is performance.now(), which stays right when the computer's clock is set back or forward.
function loginWait() {
  let logins = []; // when those of the last hour were
  return {
    async waitForIdentify(shardId, signal) {
      const now = performance.now();
      logins = logins.filter(at => at > now - 3_600_000);
      const next = (logins.at(-1) ?? -Infinity) + (logins.length < 10 ? 6000 : 120_000);
      if (next > now) await wait(signal, next - now);
      signal.throwIfAborted();
      logins.push(performance.now());
    },
  };
}

// Ends a client, also one that is still connecting, or connecting again. For that one destroy() alone is not enough in
// discord.js 14.28.1: the library connects again half a second after a connection was refused or broke, a late answer to
// its first request still logs it in, and destroy() never resolves while a connection waits. So four of its own parts are
// set first, and test/discord.test.mjs tries each case with the library itself. A connection that does not answer the goodbye
// within goodbyeMs is cut.
async function end(client, goodbyeMs) {
  try { // no request from now on: not the message after a late answer about its channel, and none that the library repeats
    client.rest.options.makeRequest = () => Promise.reject(new Error('this Discord client has ended'));
  } catch { /* a client without this option */ }
  try {
    const gateway = client.ws._ws;
    gateway.options.retrieveSessionInfo = () => new Promise(() => {}); // asked before every connection: none is made now
    for (const { connection, timeoutAbortControllers } of gateway.strategy.shards.values()) {
      timeoutAbortControllers.clear();
      if (!connection) continue;
      connection.on('error', () => {}); // nobody else takes its last error, which would end the bot
      connection._closeTimeout = goodbyeMs; // half a minute otherwise
      if (connection.readyState === 0) connection.terminate(); // no answer to its handshake yet
    }
  } catch { /* a client without these parts: destroy() does what it can */ }
  await client.destroy();
}

// Discord as a channel: every alert goes to one channel on the owner's private server, and taps and slash commands
// come back over the gateway, an outgoing connection. discord.js is imported on the first send or listen, so a bot
// without Discord never loads it.
export function createDiscordChannel({ token, channelId, ownerId, loadDiscord = () => import('discord.js'), log = console.error,
  readyTimeoutMs = 20_000, closeTimeoutMs = 5000 }) {
  // One client per channel object, shared by sending and listening. A failure before it is ready (a refused login,
  // no connection, no ready in time, a close) ends it, and the next send or listen logs in again. Its goodbye is not waited
  // for: that can take as long as the ready that did not come.
  let stopLogin = () => {}; // makes a login that is still going on such a failure
  const throttler = loginWait(); // one for all of them: Discord counts the logins of the bot
  const session = shared(async () => {
    const { Client, GatewayIntentBits, Events } = await loadDiscord();
    const client = new Client({ intents: [GatewayIntentBits.Guilds], ws: { buildIdentifyThrottler: () => throttler } });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Discord did not connect within ${readyTimeoutMs / 1000} s`)), readyTimeoutMs);
        stopLogin = () => { clearTimeout(timer); reject(new Error('Discord was closed while it connected')); };
        client.once(Events.ClientReady, () => { clearTimeout(timer); resolve(); });
        client.login(token).catch(err => { clearTimeout(timer); reject(err); });
      });
    } catch (err) {
      end(client, closeTimeoutMs).catch(() => {});
      throw err;
    }
    // The channel, fetched by this client. A failed fetch (a wrong id, or a server the bot is not on yet) keeps the
    // client, and the next send or listen fetches again: Discord allows a bot about 1,000 logins a day, and listen
    // tries every minute.
    // A fetch that resolves to null, a category or a forum channel is refused the same way, so it is not remembered.
    const target = shared(async () => {
      const channel = await client.channels.fetch(channelId);
      if (!channel?.isSendable?.()) throw new Error(`The Discord channel ${channelId} is not a text channel the bot can post in.`);
      return channel;
    });
    return { client, Events, target };
  });

  async function connection() {
    const { client, Events, target } = await session.get();
    return { client, Events, channel: await target.get() };
  }

  return {
    name: 'discord',
    photos: true,
    async send(alert) {
      const { channel } = await connection();
      for (const message of discordMessages(alert)) await channel.send(message);
    },
    // Logs in and fetches the channel, trying again a minute after each failure, then hands every interaction to
    // relayInteraction until `signal` aborts. Buttons work even when the slash commands cannot be registered.
    async listen(onUpdate, { signal } = {}) {
      let conn = null;
      while (!conn && !signal?.aborted) {
        try {
          conn = await connection();
        } catch (err) {
          if (signal?.aborted) break;
          log(`discord: ${reason(err)}`);
          await wait(signal, RETRY_MS);
        }
      }
      if (!conn || signal?.aborted) return;
      const { client, channel, Events } = conn;
      const relay = interaction => relayInteraction(interaction, onUpdate, { ownerId, log }).catch(err => log(`discord: ${reason(err)}`));
      client.on(Events.InteractionCreate, relay);
      try {
        await channel.guild.commands.set(slashCommands());
      } catch (err) {
        log(`discord: could not register the slash commands: ${reason(err)}`);
      }
      await wait(signal);
      client.off(Events.InteractionCreate, relay);
    },
    // Ends a login that is still going on. For the goodbye of one that is ready it waits at most closeTimeoutMs, because the
    // library can wait for ever for one when it was connecting again.
    async close() {
      stopLogin();
      const ending = session.forget()?.then(({ client }) => end(client, closeTimeoutMs));
      await bounded(ending, closeTimeoutMs, 'closing').catch(() => {}); // a login that failed is over too
    },
  };
}
