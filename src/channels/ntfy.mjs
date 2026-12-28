import { randomInt } from 'node:crypto';
import { NET_RETRY_MS, withNetRetry } from './net.mjs';
import { msg } from '../messages.mjs';

const MAX_BYTES = 4096;

// Cut to at most `max` UTF-8 bytes at a character boundary, ending in an ellipsis.
function cutBytes(text, max) {
  if (Buffer.byteLength(text) <= max) return text;
  const room = max - Buffer.byteLength('…');
  let out = '';
  let used = 0;
  for (const ch of text) {
    const n = Buffer.byteLength(ch);
    if (used + n > room) break;
    out += ch;
    used += n;
  }
  return `${out}…`;
}

// The JSON ntfy publishes: the topic travels in the body, so any title or text is safe (no header limits).
export function ntfyPayload(alert, topic) {
  const prefix = `[${alert.title}] `;
  let message = alert.text.startsWith(prefix) ? alert.text.slice(prefix.length) : alert.text;
  if (alert.buttons) message += `\n\n${msg.answerOnDashboard()}`;
  const payload = {
    topic,
    title: alert.title,
    message: cutBytes(message, MAX_BYTES),
    priority: alert.link || alert.kind === 'approval' ? 4 : 3,
  };
  if (alert.link) payload.click = alert.link;
  return payload;
}

// Whoever knows the topic can read the alerts, and people type it on their phone. So it is 16 random letters (69 bits) in groups of four:
// small ones only, without vowels, which make words, and without the l, which looks like a 1.
const LETTERS = 'bcdfghjkmnpqrstvwxyz';
export const newNtfyTopic = () => Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('')).join('-');

// Whether nobody can guess a topic: one like that, or a long one, as the setup made them before and as people may choose their own.
const OURS = new RegExp(`^[${LETTERS}]{4}(?:-[${LETTERS}]{4}){3}$`);
export const isNtfyTopic = topic => OURS.test(topic) || /^[A-Za-z0-9_-]{32,64}$/.test(topic);

// ntfy as a channel: push notifications only. No photos, buttons or replies (a push user answers on the dashboard).
export function createNtfyChannel({ topic, server = 'https://ntfy.sh', fetchImpl = globalThis.fetch, sleep,
  attemptTimeoutMs = 15_000, retryMs = NET_RETRY_MS }) {
  const url = `${server.replace(/\/+$/, '')}/`;
  return {
    name: 'ntfy',
    photos: false,
    async send(alert) {
      const body = JSON.stringify(ntfyPayload(alert, topic));
      // A failed connection or no answer is retried; what ntfy said is checked afterwards and never retried.
      const { res, text } = await withNetRetry(async signal => {
        const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal });
        return { res, text: await res.text() };
      }, { retryMs, timeoutMs: attemptTimeoutMs, sleep });
      if (res.status < 200 || res.status > 299) {
        let detail;
        try { detail = JSON.parse(text).error; } catch { /* not JSON */ }
        throw new Error(`ntfy answered ${res.status}: ${detail || res.statusText || 'no detail'}`);
      }
    },
  };
}
