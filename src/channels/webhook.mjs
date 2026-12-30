// Slack, and Discord without a bot of one's own: a person makes an address there, and whatever is posted to it appears in their channel
// (an incoming webhook). Whoever has the address can write there, so it is a secret, and no error here holds it. Such a channel
// takes alerts alone: no photos, buttons or commands. What a button would do, a person does on the dashboard.
import { splitText } from './discord.mjs';
import { NET_RETRY_MS, realSleep, withNetRetry } from './net.mjs';
import { msg } from '../messages.mjs';

// The address in what a person pasted, which can have other words around it, or be there twice. Nothing for one that was cut short.
export const slackAddress = pasted => pasted.match(/https:\/\/hooks\.slack\.com\/services\/T\w+\/B\w+\/\w{16,}?(?=https:|\W|$)/)?.[0];
// The older host of Discord sends a post on to the newer one, and it arrives there as a mere visit. So the address is made anew.
export function discordAddress(pasted) {
  const [, id, secret] = pasted.match(/https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/(\d{17,20})\/([\w-]{30,}?)(?=https:|[^\w-]|$)/) ?? [];
  return id && `https://discord.com/api/webhooks/${id}/${secret}`;
}

// Discord asks every program for a name of this form.
const USER_AGENT = 'DiscordBot (https://github.com/LucasKSJang/table-sniper, 1.0)';

// What the service said, in one line: Discord answers in JSON, and Slack with a word such as no_service.
function refusal(label, res, text) {
  let said = text;
  try { said = JSON.parse(text).message; } catch { /* a word, or a page of a server in between */ }
  if (typeof said !== 'string' || !said.trim() || said.includes('<')) said = res.statusText || 'no detail';
  return new Error(`${label} answered ${res.status}: ${said.trim().slice(0, 200)}`);
}

// Posts one message. A dropped connection and a service in trouble are tried again on net.mjs's schedule, and "too many requests" after
// the wait that the service asks for and a second more for each message that waits already, as long as that comes to no more than
// waitMaxS seconds. Any other answer is final. waiting: how many messages of this channel wait at present.
async function post(label, url, message, waiting, { fetchImpl = globalThis.fetch, sleep = realSleep, attemptTimeoutMs = 15_000, retryMs = NET_RETRY_MS, waitMaxS = 60, headers }) {
  const body = JSON.stringify(message);
  const once = async signal => {
    const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body, signal });
    const text = await res.text();
    if (res.status >= 500) throw refusal(label, res, text);
    if (res.status < 300 && text.includes('<')) throw new Error(`no answer from ${label}, but a web page`); // a network that wants a sign-in, say
    return { res, text };
  };
  try {
    for (let left = waitMaxS; ;) {
      const { res, text } = await withNetRetry(once, { retryMs, timeoutMs: attemptTimeoutMs, sleep });
      if (res.status >= 200 && res.status < 300) return;
      const wait = res.status === 429 ? Math.max(1, Number(res.headers.get('retry-after')) || 0) + waiting.count : Infinity;
      if (wait > left) throw refusal(label, res, text);
      left -= wait;
      waiting.count++;
      try { await sleep(wait * 1000); } finally { waiting.count--; }
    }
  } catch (err) {
    throw new Error(String(err?.message ?? err).replaceAll(url, 'the address').replaceAll(url.split('/').at(-1), '(hidden)'));
  }
}

const textOf = alert => (alert.buttons ? `${alert.text}\n\n${msg.answerOnDashboard()}` : alert.text);

// Slack reads these three signs as its own: https://docs.slack.dev/messaging/formatting-message-text/
const forSlack = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// Every alert mentions the channel, because many people let Slack ring for mentions alone. The mention comes last, so that the
// notification starts with the restaurant.
export function createSlackChannel({ url, ...options }) {
  const waiting = { count: 0 };
  return {
    name: 'slack',
    photos: false,
    send: alert => post('Slack', url, { text: `${forSlack(textOf(alert))}\n<!channel>`, unfurl_links: false, unfurl_media: false }, waiting, options),
  };
}

// The words are those of a bot there (discord.mjs), and they ping nobody either. Discord wants the version of its API named. In one of
// the old versions it asks for a wait in milliseconds, not in seconds: https://docs.discord.com/developers/change-log ("V8").
export function createDiscordWebhook({ url, ...options }) {
  const versioned = url.replace('/api/', '/api/v10/');
  const waiting = { count: 0 };
  return {
    name: 'discord',
    photos: false,
    async send(alert) {
      for (const content of splitText(textOf(alert))) {
        await post('Discord', versioned, { content, allowed_mentions: { parse: [] } }, waiting, { ...options, headers: { 'user-agent': USER_AGENT } });
      }
    },
  };
}
