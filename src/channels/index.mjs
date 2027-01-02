import { createTelegramChannel } from './telegram.mjs';
import { createDiscordChannel } from './discord.mjs';
import { createNtfyChannel, isNtfyTopic } from './ntfy.mjs';
import { createDiscordWebhook, createSlackChannel, discordAddress, slackAddress } from './webhook.mjs';
import { bounded } from '../bounded.mjs';
import { createNotifier } from '../notifier.mjs';
import { msg, CHANNEL_LABELS } from '../messages.mjs';

export const CHANNEL_ENV_KEYS = [
  'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID',
  'SLACK_WEBHOOK_URL',
  'DISCORD_WEBHOOK_URL', 'DISCORD_BOT_TOKEN', 'DISCORD_CHANNEL_ID', 'DISCORD_OWNER_ID',
  'NTFY_TOPIC', 'NTFY_SERVER',
];

const ID = /^\d{17,20}$/;

const missing = keys => `${keys.join(' and ')} ${keys.length === 1 ? 'is' : 'are'} missing in .env.`;

// Which channels the .env turns on, and one plain line for each channel that is part-filled or mistyped. A channel
// with none of its keys set is off without a line. A bad channel stays off; the others are not affected. Discord is
// { token, channelId, ownerId } for a bot of the person's own, or { url } for an address: the bot counts when it is set up right,
// because it can do more. An address is a secret, so no line shows it.
export function channelConfig(env = {}) {
  const get = key => String(env[key] ?? '').trim();
  const problems = [];
  const out = { telegram: null, slack: null, discord: null, ntfy: null, problems };

  const token = get('TELEGRAM_BOT_TOKEN');
  const chatId = get('TELEGRAM_CHAT_ID');
  if (token && chatId) out.telegram = { token, chatId };
  else if (token || chatId) problems.push(`Telegram is off: ${missing([token ? 'TELEGRAM_CHAT_ID' : 'TELEGRAM_BOT_TOKEN'])}`);

  const slackUrl = slackAddress(get('SLACK_WEBHOOK_URL'));
  if (slackUrl) out.slack = { url: slackUrl };
  else if (get('SLACK_WEBHOOK_URL')) problems.push('Slack is off: SLACK_WEBHOOK_URL must be the whole address that Slack gave you. It starts with https://hooks.slack.com/services/.');

  const discordUrl = discordAddress(get('DISCORD_WEBHOOK_URL'));
  const dToken = get('DISCORD_BOT_TOKEN');
  const channelId = get('DISCORD_CHANNEL_ID');
  const ownerId = get('DISCORD_OWNER_ID');
  const absent = [['DISCORD_BOT_TOKEN', dToken], ['DISCORD_CHANNEL_ID', channelId], ['DISCORD_OWNER_ID', ownerId]]
    .filter(([, v]) => !v).map(([k]) => k);
  if (!absent.length && ID.test(channelId) && ID.test(ownerId)) out.discord = { token: dToken, channelId, ownerId };
  else if (discordUrl) out.discord = { url: discordUrl };
  else if (absent.length === 3 && !get('DISCORD_WEBHOOK_URL')) { /* not set up, no line */ }
  else if (absent.length === 3) problems.push('Discord is off: DISCORD_WEBHOOK_URL must be the whole address from "Copy Webhook URL". It starts with https://discord.com/api/webhooks/.');
  else if (absent.length) problems.push(`Discord is off: ${missing(absent)}`);
  else if (!ID.test(channelId)) problems.push("Discord is off: DISCORD_CHANNEL_ID must be the channel's id, 17 to 20 digits (Copy Channel ID, with Developer Mode on).");
  else problems.push('Discord is off: DISCORD_OWNER_ID must be your user id, 17 to 20 digits (Copy User ID, with Developer Mode on).');

  const topic = get('NTFY_TOPIC');
  const server = get('NTFY_SERVER');
  if (!topic && !server) { /* not set up, no line */ }
  else if (!topic) problems.push('ntfy is off: NTFY_TOPIC is missing in .env.');
  else if (!isNtfyTopic(topic)) problems.push('ntfy is off: NTFY_TOPIC must be one that the setup made, or 32 to 64 letters, digits, - or _, so that nobody can guess it.');
  else if (server && !/^https?:\/\//.test(server)) problems.push('ntfy is off: NTFY_SERVER must start with https:// or http://.');
  else out.ntfy = { topic, server: server || 'https://ntfy.sh' };

  return out;
}

function build(config, deps) {
  const { fetchImpl, loadDiscord, log, sleep, retryMs, attemptTimeoutMs, waitMaxS, readyTimeoutMs, closeTimeoutMs } = deps;
  const some = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  const channels = [];
  if (config.telegram) {
    channels.push(createTelegramChannel({ ...config.telegram, ...some({ fetchImpl, log, sleep, retryMs, attemptTimeoutMs }) }));
  }
  const posting = some({ fetchImpl, sleep, retryMs, attemptTimeoutMs, waitMaxS });
  if (config.slack) channels.push(createSlackChannel({ ...config.slack, ...posting }));
  if (config.discord?.url) channels.push(createDiscordWebhook({ ...config.discord, ...posting }));
  else if (config.discord) {
    channels.push(createDiscordChannel({ ...config.discord, ...some({ loadDiscord, log, readyTimeoutMs, closeTimeoutMs }) }));
  }
  if (config.ntfy) {
    channels.push(createNtfyChannel({ ...config.ntfy, ...some({ fetchImpl, sleep, retryMs, attemptTimeoutMs }) }));
  }
  return channels;
}

// The channels the .env turns on, in the order telegram, slack, discord, ntfy. Nothing connects until a send or a listen.
export function createChannels(env, deps = {}) {
  const config = channelConfig(env);
  return { channels: build(config, deps), problems: config.problems };
}

export async function closeChannels(channels) {
  for (const c of channels) {
    try { await c.close?.(); } catch { /* closing is best effort */ }
  }
}

// How many seconds a test message by a bot on Discord takes at most, with the login before it. The wizard says so on the screen.
export const DISCORD_TEST_S = 20;

// One test message on one channel, for the setup wizard. No retries and a short wait, so the answer is quick: 10 seconds at
// most, and DISCORD_TEST_S with a bot on Discord. It does not wait for the goodbye, because the answer is known before.
export async function sendTest(name, env, { testTimeoutMs = DISCORD_TEST_S * 1000, ...deps } = {}) {
  if (!Object.hasOwn(CHANNEL_LABELS, name)) return { ok: false, error: `Unknown channel: ${name}.` };
  const config = channelConfig(env);
  if (!config[name]) {
    const label = CHANNEL_LABELS[name];
    return { ok: false, error: config.problems.find(p => p.startsWith(`${label} is off`)) ?? `${label} is not set up in .env.` };
  }
  const [channel] = build({ [name]: config[name] }, { ...deps, retryMs: [], attemptTimeoutMs: 10_000, waitMaxS: 0 });
  try {
    const alert = { kind: 'status', title: 'table-sniper', text: msg.channelTest(), link: null, photo: null, buttons: null, noButtons: null, menu: false };
    await bounded(channel.send(alert), testTimeoutMs, CHANNEL_LABELS[name]);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  } finally {
    closeChannels([channel]);
  }
}

// One alert through every channel set up, from a process that has no notifier (the supervisor). Never throws.
// The send answers once one channel has the alert; the others finish before the channels close, since a Discord
// closed while it connects loses the alert.
export async function sendOnce(env, kind, text, deps = {}) {
  let channels = [];
  try {
    channels = createChannels(env, deps).channels;
    const notifier = createNotifier({ channels });
    const sent = await notifier.send(kind, text);
    await notifier.idle();
    return sent;
  } catch {
    return null;
  } finally {
    await closeChannels(channels);
  }
}
