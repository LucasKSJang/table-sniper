import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pauseButtons, approvalMessage, handoffButtons } from '../src/messages.mjs';
import { createTelegramChannel, createTelegram, telegramBotName, telegramChatIds, toUpdate, telegramMarkup, relayUpdate } from '../src/channels/telegram.mjs';

function fakeFetch(results) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const r = results.length > 1 ? results.shift() : results[0];
    return { status: 200, json: async () => (typeof r === 'function' ? r(url, init) : r) };
  };
  fn.calls = calls;
  return fn;
}

test('sendMessage posts JSON with the owner chat id and keyboard', async () => {
  const f = fakeFetch([{ ok: true, result: { message_id: 7 } }]);
  const tg = createTelegram({ token: 'T', chatId: 42, fetchImpl: f });
  assert.equal((await tg.sendMessage('hi', { inline_keyboard: [] })).message_id, 7);
  assert.equal(f.calls[0].url, 'https://api.telegram.org/botT/sendMessage');
  assert.deepEqual(JSON.parse(f.calls[0].init.body), { chat_id: '42', text: 'hi', reply_markup: { inline_keyboard: [] } });
});

test('a Telegram error surfaces as an exception', async () => {
  const tg = createTelegram({ token: 'T', chatId: 42, fetchImpl: fakeFetch([{ ok: false, description: 'Bad Request' }]) });
  await assert.rejects(() => tg.sendMessage('x'), /Bad Request/);
});

test('sendPhoto uploads multipart with caption and keyboard', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-tg-')), 'a.png');
  fs.writeFileSync(file, Buffer.from([137, 80, 78, 71]));
  const f = fakeFetch([{ ok: true, result: { message_id: 8 } }]);
  const tg = createTelegram({ token: 'T', chatId: 42, fetchImpl: f });
  await tg.sendPhoto(file, 'cap', { inline_keyboard: [[{ text: 'a', callback_data: 'b' }]] });
  const body = f.calls[0].init.body;
  assert.ok(body instanceof FormData);
  assert.equal(body.get('chat_id'), '42');
  assert.equal(body.get('caption'), 'cap');
  assert.equal(JSON.parse(body.get('reply_markup')).inline_keyboard[0][0].callback_data, 'b');
  assert.equal((await body.get('photo').arrayBuffer()).byteLength, 4);
});

test('toUpdate keeps only the owner chat and the owner as button presser', () => {
  assert.deepEqual(toUpdate({ update_id: 1, message: { message_id: 3, chat: { id: 42 }, text: ' Status ' } }, '42'), { type: 'message', text: 'Status', messageId: 3 });
  assert.equal(toUpdate({ update_id: 2, message: { message_id: 3, chat: { id: 99 }, text: 'Status' } }, '42'), null);
  assert.deepEqual(
    toUpdate({ update_id: 3, callback_query: { id: 'c', data: 'ok:h1', from: { id: 42 }, message: { message_id: 5, chat: { id: 42 } } } }, '42'),
    { type: 'callback', id: 'c', data: 'ok:h1', messageId: 5 });
  assert.equal(toUpdate({ update_id: 4, callback_query: { id: 'c', data: 'ok:h1', from: { id: 99 }, message: { message_id: 5, chat: { id: 42 } } } }, '42'), null);
});

test('poll advances the offset and only hands owner updates to the handler', async () => {
  const ac = new AbortController();
  const seen = [];
  const f = fakeFetch([
    { ok: true, result: [
      { update_id: 10, message: { message_id: 1, chat: { id: 42 }, text: 'a' } },
      { update_id: 11, message: { message_id: 2, chat: { id: 7 }, text: 'b' } },
    ] },
    () => { ac.abort(); return { ok: true, result: [] }; },
  ]);
  const tg = createTelegram({ token: 'T', chatId: 42, fetchImpl: f });
  await tg.poll(async u => { seen.push(u.text); }, { signal: ac.signal, timeoutSec: 0 });
  assert.deepEqual(seen, ['a']);
  assert.equal(JSON.parse(f.calls[1].init.body).offset, 12);
});

// The first TLS connection to api.telegram.org is sometimes reset (ECONNRESET, seen live), which would drop
// the startup message. An approval message must survive that.
const netError = code => Object.assign(new TypeError('fetch failed'), { cause: { code } });

test('a network error is retried, so one reset connection does not drop a message', async () => {
  let n = 0;
  const fetchImpl = async () => {
    n++;
    if (n === 1) throw netError('ECONNRESET');
    return { status: 200, json: async () => ({ ok: true, result: { message_id: 9 } }) };
  };
  const tg = createTelegram({ token: 'T', chatId: 42, fetchImpl, sleep: async () => {} });
  assert.equal((await tg.sendMessage('hi')).message_id, 9);
  assert.equal(n, 2);
});

// Three tries within 2 s are not enough when the network drops, so a send keeps trying for about half a minute.
test('network retries go on for about half a minute, and API errors are never retried', async () => {
  let n = 0;
  const waits = [];
  const down = createTelegram({ token: 'T', chatId: 42, sleep: async ms => { waits.push(ms); }, fetchImpl: async () => { n++; throw netError('ETIMEDOUT'); } });
  await assert.rejects(() => down.sendMessage('x'), /fetch failed/);
  assert.equal(n, 6);
  assert.deepEqual(waits, [500, 1500, 4000, 8000, 15000]);
  let m = 0;
  const api = createTelegram({ token: 'T', chatId: 42, sleep: async () => {},
    fetchImpl: async () => { m++; return { status: 400, json: async () => ({ ok: false, description: 'Bad Request' }) }; } });
  await assert.rejects(() => api.sendMessage('x'), /Bad Request/);
  assert.equal(m, 1);
});

test('an attempt that gets no answer gives up after its own limit and is tried again', { timeout: 5000 }, async () => {
  let n = 0;
  const fetchImpl = (url, init) => {
    n++;
    if (n === 1) return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    return Promise.resolve({ status: 200, json: async () => ({ ok: true, result: { message_id: 3 } }) });
  };
  const tg = createTelegram({ token: 'T', chatId: 42, fetchImpl, sleep: async () => {}, attemptTimeoutMs: 20 });
  assert.equal((await tg.sendMessage('hi')).message_id, 3);
  assert.equal(n, 2);
});

test('telegramChatIds lists each chat that wrote to the bot once, with what it wrote last', async () => {
  const f = fakeFetch([{ ok: true, result: [
    { update_id: 1, message: { chat: { id: 123, username: 'tester' }, text: '/start' } },
    { update_id: 2, message: { chat: { id: 123, username: 'tester' }, text: 'hi' } },
    { update_id: 3, message: { chat: { id: 456, first_name: 'Sam' }, text: 'hello' } },
    { update_id: 3, message: { chat: { id: 457, first_name: 'Ann', username: 'ann_b' }, text: 'hey' } },
    { update_id: 4, callback_query: { id: 'c', data: 'x', message: { chat: { id: 789 } } } },
  ] }]);
  assert.deepEqual(await telegramChatIds('T', { fetchImpl: f }), [{ id: '123', name: 'tester', text: 'hi' },
    { id: '456', name: 'Sam', firstName: 'Sam', text: 'hello' }, { id: '457', name: 'ann_b', firstName: 'Ann', text: 'hey' }]);
  assert.equal(f.calls[0].url, 'https://api.telegram.org/botT/getUpdates');
});

// The setup shows a link to the bot that ends in ?start= and a code. "Start" then sends "/start", a space and the code, so the chat
// that sent it is that of the person who sees the link.
test('telegramChatIds tells the code that a chat was started with, whatever it wrote after that', async () => {
  const from = (id, text) => ({ update_id: 1, message: { chat: { id, first_name: 'Sam' }, text } });
  const f = fakeFetch([{ ok: true, result: [from(1, '/start first'), from(1, '/start x7k2m9'), from(1, 'hi'), from(2, '/start'), from(3, 'I did /start x7k2m9')] }]);
  assert.deepEqual(await telegramChatIds('T', { fetchImpl: f }), [{ id: '1', text: 'hi', code: 'x7k2m9' }, { id: '2', text: '/start' },
    { id: '3', text: 'I did /start x7k2m9' }].map(chat => ({ name: 'Sam', firstName: 'Sam', ...chat })));
});

test("telegramBotName asks for the bot's own username, which its link is made of", async () => {
  const f = fakeFetch([{ ok: true, result: { id: 7, is_bot: true, first_name: 'Table alerts', username: 'jane_tables_bot' } }]);
  assert.equal(await telegramBotName('T', { fetchImpl: f }), 'jane_tables_bot');
  assert.equal(f.calls[0].url, 'https://api.telegram.org/botT/getMe');
  // A terminal shows it, so nothing else than a username will do.
  for (const username of [undefined, '', 'jane\u001b[2J_bot', 'jane tables']) {
    await assert.rejects(() => telegramBotName('T', { fetchImpl: fakeFetch([{ ok: true, result: { username } }]) }), /no username/);
  }
});

test('what Telegram said is thrown', async () => {
  const f = fakeFetch([{ ok: false, description: 'Unauthorized' }]);
  for (const ask of [telegramChatIds, telegramBotName]) await assert.rejects(() => ask('T', { fetchImpl: f }), /Unauthorized/);
});

// Someone waits at the prompt for it, and fetch alone waits five minutes.
test('the setup does not wait for a Telegram that does not answer', { timeout: 5000 }, async () => {
  const fetchImpl = (url, init) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal.reason)));
  for (const ask of [telegramChatIds, telegramBotName]) await assert.rejects(() => ask('T', { fetchImpl, timeoutMs: 20 }), { name: 'TimeoutError' });
});

test('with retryMs [] a send is tried once', async () => {
  let calls = 0;
  let slept = 0;
  const fetchImpl = async () => { calls++; throw new Error('fetch failed'); };
  const tg = createTelegram({ token: 'T', chatId: 42, fetchImpl, retryMs: [], sleep: async () => { slept++; } });
  await assert.rejects(() => tg.sendMessage('x'), /fetch failed/);
  assert.equal(calls, 1);
  assert.equal(slept, 0);
});

const WHOAMI = path.resolve(import.meta.dirname, '..', 'scripts', 'whoami.mjs');
test('whoami stops before any request when the token is missing', () => {
  const r = spawnSync(process.execPath, [WHOAMI], {
    env: { ...process.env, TELEGRAM_BOT_TOKEN: '' }, encoding: 'utf8',
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TELEGRAM_BOT_TOKEN is missing in \.env/);
});

// Anyone can write to a bot, under any name: one with a line of its own reads like another chat's.
test('whoami prints each name on one line, without what a terminal obeys or nobody sees', () => {
  const names = ['Jane', 'Sam)\nTELEGRAM_CHAT_ID=999   (Jane', '\u001b[2J\u001b[31mRed\u0007', '\u202eenaJ\u200b\u00ad', ' \t two  words\r\n', 'Zoë'];
  const result = names.map((first_name, i) => ({ update_id: i, message: { chat: { id: i + 1, first_name }, text: 'hi' } }));
  const fake = `globalThis.fetch = async () => ({ json: async () => (${JSON.stringify({ ok: true, result })}) });`;
  const r = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(fake)}`, WHOAMI], {
    env: { ...process.env, TELEGRAM_BOT_TOKEN: 'T' }, encoding: 'utf8',
  });
  assert.deepEqual([r.status, r.stderr], [0, '']);
  assert.deepEqual(r.stdout.split('\n'), [
    'TELEGRAM_CHAT_ID=1   (Jane)', 'TELEGRAM_CHAT_ID=2   (Sam) TELEGRAM_CHAT_ID=999 (Jane)', 'TELEGRAM_CHAT_ID=3   ([2J [31mRed)',
    'TELEGRAM_CHAT_ID=4   (enaJ)', 'TELEGRAM_CHAT_ID=5   (two words)', 'TELEGRAM_CHAT_ID=6   (Zoë)', '']);
});

test("telegramMarkup renders today's Telegram keyboards exactly", () => {
  assert.deepEqual(telegramMarkup({ buttons: pauseButtons() }),
    { inline_keyboard: [[{ text: '1 hour', callback_data: 'pause:1h' }], [{ text: 'Until 7 AM', callback_data: 'pause:7am' }], [{ text: 'Until I resume', callback_data: 'pause:inf' }]] });
  assert.deepEqual(telegramMarkup({ menu: true }),
    { keyboard: [[{ text: 'Status' }, { text: 'Pause' }, { text: 'Resume' }], [{ text: 'Add auto-book' }]], resize_keyboard: true, is_persistent: true });
  assert.equal(telegramMarkup({}), undefined);
});

function fakeApi() {
  const calls = [];
  return { calls,
    answerCallback: async (id, text) => { calls.push(['answer', id, text]); },
    sendMessage: async (text, markup) => { calls.push(['send', text, markup]); } };
}

test("relayUpdate answers a tap once, then sends the reply's message", async () => {
  const api = fakeApi();
  await relayUpdate(api, async () => ({ toast: 'Done.', message: { text: 'hi', buttons: pauseButtons() } }), { type: 'callback', id: 'c1', data: 'x' });
  assert.deepEqual(api.calls, [['answer', 'c1', 'Done.'], ['send', 'hi', telegramMarkup({ buttons: pauseButtons() })]]);
  const text = fakeApi();
  await relayUpdate(text, async () => ({ message: { text: 'menu', menu: true } }), { type: 'message', text: 'Status' });
  assert.deepEqual(text.calls, [['send', 'menu', telegramMarkup({ menu: true })]]);
});

test('relayUpdate still answers a tap when the handler throws', async () => {
  const api = fakeApi();
  const logged = [];
  await relayUpdate(api, async () => { throw new Error('boom'); }, { type: 'callback', id: 'c1', data: 'x' }, line => logged.push(line));
  assert.deepEqual(api.calls, [['answer', 'c1', undefined]]);
  assert.deepEqual(logged, ['telegram handler: boom']);
});

test('telegramMarkup renders the approval and hand-off buttons exactly as before', () => {
  const approval = h => approvalMessage({ hold: { id: 'h1' }, slot: { date: '2026-10-21', time: '19:00', partySize: 2 },
    checkout: { chargeNowUsd: 0, requireCard: false, seating: '', policyText: '' }, deadline: 60_000, now: 0, testMode: false, ...h });
  assert.deepEqual(telegramMarkup(approval({})), { inline_keyboard: [[{ text: '✅ Confirm', callback_data: 'ok:h1' }, { text: '❌ Cancel', callback_data: 'no:h1' }]] });
  assert.deepEqual(telegramMarkup(approval({ holdIsReal: false, handoff: true })),
    { inline_keyboard: [[{ text: '✅ Bot books it', callback_data: 'ok:h1' }, { text: "📱 I'll book it", callback_data: 'me:h1' }, { text: '❌ Cancel', callback_data: 'no:h1' }]] });
  assert.deepEqual(telegramMarkup({ buttons: handoffButtons('h1') }),
    { inline_keyboard: [[{ text: 'I booked it', callback_data: 'did:h1' }, { text: "I didn't", callback_data: 'didnt:h1' }]] });
});

test('the Telegram channel sends a photo with caption and keyboard, or the text alone', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-tg-')), 'a.png');
  fs.writeFileSync(file, Buffer.from([137, 80, 78, 71]));
  const f = fakeFetch([{ ok: true, result: { message_id: 8 } }]);
  const channel = createTelegramChannel({ token: 'T', chatId: 42, fetchImpl: f });
  assert.equal(channel.name, 'telegram');
  assert.equal(channel.photos, true);
  const buttons = [[{ label: 'Confirm', action: 'ok:h1' }]];
  const markup = { inline_keyboard: [[{ text: 'Confirm', callback_data: 'ok:h1' }]] };
  const alert = { kind: 'approval', title: 'table-sniper', text: 'hello', link: null, photo: null, buttons, menu: false };
  await channel.send({ ...alert, photo: file });
  assert.match(f.calls[0].url, /sendPhoto$/);
  assert.equal(f.calls[0].init.body.get('caption'), 'hello');
  assert.deepEqual(JSON.parse(f.calls[0].init.body.get('reply_markup')), markup);
  await channel.send(alert);
  assert.match(f.calls[1].url, /sendMessage$/);
  assert.deepEqual(JSON.parse(f.calls[1].init.body), { chat_id: '42', text: 'hello', reply_markup: markup });
});

// Everything the owner sends or taps goes through createTelegramChannel(...).listen. The fake fetch serves two
// polls (a message and a tap, then an abort) and records every other call; nothing reaches the network.
function listenFixture({ failAnswer = false } = {}) {
  const ac = new AbortController();
  const calls = [];
  let polls = 0;
  const fetchImpl = async (url, init) => {
    const method = url.split('/').pop();
    if (method === 'getUpdates') {
      polls++;
      if (polls > 1) { ac.abort(); return { status: 200, json: async () => ({ ok: true, result: [] }) }; }
      return { status: 200, json: async () => ({ ok: true, result: [
        { update_id: 1, message: { message_id: 1, chat: { id: 42 }, text: ' Status ' } },
        { update_id: 2, callback_query: { id: 'cb1', data: 'pause:1h', from: { id: 42 }, message: { message_id: 5, chat: { id: 42 } } } },
      ] }) };
    }
    calls.push({ method, body: JSON.parse(init.body) });
    if (method === 'answerCallbackQuery' && failAnswer) {
      return { status: 400, json: async () => ({ ok: false, description: 'Bad Request: query is too old and response timeout expired or query ID is invalid' }) };
    }
    return { status: 200, json: async () => ({ ok: true, result: {} }) };
  };
  const logs = [];
  const channel = createTelegramChannel({ token: 'T', chatId: 42, fetchImpl, sleep: async () => {}, log: line => logs.push(line) });
  const seen = [];
  const handler = async update => {
    seen.push(update);
    if (update.type === 'message') return { message: { text: 'menu', menu: true } };
    return { toast: 'Paused.', message: { text: 'Paused for 1 hour.', buttons: pauseButtons() } };
  };
  return { ac, calls, logs, seen, channel, handler };
}

test('listen hands the owner message and tap to the handler, shows the reply, and answers the tap with its toast', async () => {
  const f = listenFixture();
  await f.channel.listen(f.handler, { signal: f.ac.signal });
  assert.deepEqual(f.seen, [
    { type: 'message', text: 'Status', messageId: 1, channel: 'telegram' },
    { type: 'callback', id: 'cb1', data: 'pause:1h', messageId: 5, channel: 'telegram' },
  ]);
  assert.deepEqual(f.calls.map(c => c.method), ['sendMessage', 'answerCallbackQuery', 'sendMessage']);
  assert.deepEqual(f.calls[0].body, { chat_id: '42', text: 'menu', reply_markup: telegramMarkup({ menu: true }) });
  assert.deepEqual(f.calls[1].body, { callback_query_id: 'cb1', text: 'Paused.' });
  assert.deepEqual(f.calls[2].body, { chat_id: '42', text: 'Paused for 1 hour.', reply_markup: telegramMarkup({ buttons: pauseButtons() }) });
  assert.deepEqual(f.logs, []);
});

// A tap made during a restart and delivered after it is refused as too old. The action has run, so its
// confirmation must still reach the owner.
test('listen still sends the reply message when Telegram refuses the answer to a tap', async () => {
  const f = listenFixture({ failAnswer: true });
  await f.channel.listen(f.handler, { signal: f.ac.signal });
  assert.deepEqual(f.calls.map(c => c.method), ['sendMessage', 'answerCallbackQuery', 'sendMessage']);
  assert.equal(f.calls[2].body.text, 'Paused for 1 hour.');
  assert.deepEqual(f.calls[2].body.reply_markup, telegramMarkup({ buttons: pauseButtons() }));
  assert.equal(f.logs.length, 1);
  assert.match(f.logs[0], /query is too old/);
});
