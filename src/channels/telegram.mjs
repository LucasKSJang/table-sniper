import { readFile } from 'node:fs/promises';
import { NET_RETRY_MS, withNetRetry } from './net.mjs';
import { MENU } from '../messages.mjs';

export function toUpdate(u, owner) {
  const m = u.message;
  if (m && String(m.chat?.id) === owner && typeof m.text === 'string') {
    return { type: 'message', text: m.text.trim(), messageId: m.message_id };
  }
  const cq = u.callback_query;
  if (cq && String(cq.message?.chat?.id) === owner && String(cq.from?.id) === owner) {
    return { type: 'callback', id: cq.id, data: cq.data ?? '', messageId: cq.message.message_id };
  }
  return null;
}

// attemptTimeoutMs: one attempt that gets no answer gives up and is tried again, instead of waiting on
// undici's 5-minute defaults. A long poll gets its own timeout on top.
export function createTelegram({ token, chatId, fetchImpl = globalThis.fetch, apiBase = 'https://api.telegram.org', log = console.error, sleep,
  attemptTimeoutMs = 15_000, retryMs = NET_RETRY_MS }) {
  const owner = String(chatId);

  async function call(method, body, signal) {
    const isForm = body instanceof FormData;
    const limitMs = attemptTimeoutMs + (isForm ? 0 : (body?.timeout ?? 0) * 1000);
    // A network failure or no answer in time is retried. Telegram API errors below are never retried.
    const { res, json } = await withNetRetry(async attemptSignal => {
      const res = await fetchImpl(`${apiBase}/bot${token}/${method}`, {
        method: 'POST',
        headers: isForm ? undefined : { 'content-type': 'application/json' },
        body: isForm ? body : JSON.stringify(body),
        signal: attemptSignal,
      });
      return { res, json: await res.json() };
    }, { retryMs, timeoutMs: limitMs, signal, sleep });
    if (!json.ok) throw new Error(`telegram ${method} failed: ${json.description ?? res.status}`);
    return json.result;
  }

  return {
    sendMessage: (text, keyboard) => call('sendMessage', { chat_id: owner, text, ...(keyboard ? { reply_markup: keyboard } : {}) }),
    async sendPhoto(file, caption, keyboard) {
      const fd = new FormData();
      fd.set('chat_id', owner);
      fd.set('caption', String(caption).slice(0, 1024));
      if (keyboard) fd.set('reply_markup', JSON.stringify(keyboard));
      fd.set('photo', new Blob([await readFile(file)], { type: 'image/png' }), 'shot.png');
      return call('sendPhoto', fd);
    },
    answerCallback: (id, text) => call('answerCallbackQuery', { callback_query_id: id, ...(text ? { text } : {}) }),
    async poll(onUpdate, { signal, timeoutSec = 30 } = {}) {
      let offset = 0;
      while (!signal?.aborted) {
        let updates;
        try {
          updates = await call('getUpdates', { offset, timeout: timeoutSec, allowed_updates: ['message', 'callback_query'] }, signal);
        } catch (err) {
          if (signal?.aborted) break;
          log(`telegram poll: ${err.message}`);
          await new Promise(r => setTimeout(r, 5000));
          continue;
        }
        for (const u of updates) {
          offset = u.update_id + 1;
          const update = toUpdate(u, owner);
          if (!update) continue;
          try { await onUpdate(update); } catch (err) { log(`telegram handler: ${err.message}`); }
        }
      }
    },
  };
}

// What the setup asks Telegram. One try, with a short wait, because someone is waiting for the answer.
async function askOnce(token, method, { fetchImpl = globalThis.fetch, apiBase = 'https://api.telegram.org', timeoutMs = 10_000 } = {}) {
  const json = await (await fetchImpl(`${apiBase}/bot${token}/${method}`, { signal: AbortSignal.timeout(timeoutMs) })).json();
  if (!json.ok) throw new Error(json.description);
  return json.result;
}

// The bot's own username. Its link is https://t.me/ and that. The answer also shows that Telegram takes the token.
export async function telegramBotName(token, options) {
  const { username } = await askOnce(token, 'getMe', options);
  if (!/^\w+$/.test(username ?? '')) throw new Error('no username in the answer');
  return username;
}

// The chats that have messaged the bot, once each, in update order, with the last text of each. Used to fill in
// TELEGRAM_CHAT_ID. code: what followed /start in a chat that was opened with https://t.me/<the bot>?start=<code>.
export async function telegramChatIds(token, options) {
  const chats = new Map();
  for (const u of await askOnce(token, 'getUpdates', options)) {
    const c = u.message?.chat;
    if (!c) continue;
    const text = u.message.text ?? '';
    const code = text.match(/^\/start (\S+)$/)?.[1] ?? chats.get(String(c.id))?.code;
    chats.set(String(c.id), { name: c.username ?? c.first_name ?? '', ...(c.first_name && { firstName: c.first_name }), text, ...(code && { code }) });
  }
  return [...chats].map(([id, chat]) => ({ id, ...chat }));
}

// A channel-neutral reply's buttons and menu, as Telegram's reply_markup.
export function telegramMarkup({ buttons, menu } = {}) {
  if (buttons) return { inline_keyboard: buttons.map(row => row.map(b => ({ text: b.label, callback_data: b.action }))) };
  if (menu) return { keyboard: MENU.map(row => row.map(c => ({ text: c.label }))), resize_keyboard: true, is_persistent: true };
  return undefined;
}

// Run one update through the commands and show the reply the way Telegram always has: every tap is answered
// (with the toast, if any), then the message is sent.
export async function relayUpdate(api, onUpdate, update, log = console.error) {
  let reply = null;
  try { reply = await onUpdate(update); } catch (err) { log(`telegram handler: ${err.message}`); }
  // A refused answer (a tap made during a restart and delivered after it is "too old") must not drop the message:
  // the action has already run.
  if (update.type === 'callback') {
    try { await api.answerCallback(update.id, reply?.toast); } catch (err) { log(`telegram answer: ${err.message}`); }
  }
  if (reply?.message) await api.sendMessage(reply.message.text, telegramMarkup(reply.message));
}

// Telegram as a channel: the owner's chat gets every alert, with its photo, buttons and menu keyboard.
export function createTelegramChannel(options) {
  const api = createTelegram(options);
  const log = options.log ?? console.error;
  return {
    name: 'telegram',
    photos: true,
    async send(alert) {
      const markup = telegramMarkup(alert);
      if (alert.photo) await api.sendPhoto(alert.photo, alert.text, markup);
      else await api.sendMessage(alert.text, markup);
    },
    listen: (onUpdate, { signal } = {}) => api.poll(u => relayUpdate(api, onUpdate, { ...u, channel: 'telegram' }, log), { signal }),
  };
}
