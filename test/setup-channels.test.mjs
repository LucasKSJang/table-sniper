import './keep-out.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discordInviteUrl } from '../src/channels/discord.mjs';
import { channelConfig, sendTest } from '../src/channels/index.mjs';
import { newNtfyTopic } from '../src/channels/ntfy.mjs';
import { telegramBotName, telegramChatIds } from '../src/channels/telegram.mjs';
import { runSetup } from '../src/setup.mjs';
import { channelSteps } from '../src/setup-channels.mjs';
import { fakeDiscord } from './fake-discord.mjs';

// Invented values: no real bot, chat, server or topic.
const TOKEN = '123456789:invented-telegram-token';
const NO_NETWORK = new TypeError('fetch failed');
const BOT = 'tables_k7m2p9_bot';
const JANE = { id: '123', name: 'Jane' };
const SAM = { id: '7', name: 'Sam' };
const DISCORD_TOKEN = 'invented.discord.token';
const [APPLICATION, CHANNEL, OWNER] = ['111111111111111111', '222222222222222222', '333333333333333333'];
const OWN_SERVER = 'https://ntfy.example.com';
// Put together here, because GitHub refuses a push with something that looks like a real address.
const slackUrl = secret => ['https://hooks.slack.com/services', 'TINVENTED', 'BINVENTED', secret].join('/');
const discordUrl = secret => ['https://discord.com/api/webhooks', '123456789012345678', secret].join('/');
const SLACK_URL = slackUrl('anInventedSecretOfSlack0');
const DISCORD_URL = discordUrl('an-Invented_secret-of-Discord-0123456789');
const NEW_TOPIC = /^[a-z]{4}(-[a-z]{4}){3}$/;
// What an earlier run left in .env for each app.
const SET = {
  telegram: { TELEGRAM_BOT_TOKEN: '555555555:token-of-an-earlier-run', TELEGRAM_CHAT_ID: '42' },
  slack: { SLACK_WEBHOOK_URL: slackUrl('theSecretOfAnEarlierRun0') },
  discord: { DISCORD_BOT_TOKEN: 'earlier.discord.token', DISCORD_CHANNEL_ID: '444444444444444444', DISCORD_OWNER_ID: '555555555555555555' },
  ntfy: { NTFY_TOPIC: 'topic_of_an_earlier_run_0123456789', NTFY_SERVER: OWN_SERVER },
};

const DISCORD_ADDRESS_SET = { DISCORD_WEBHOOK_URL: discordUrl('the_secret-of-an_earlier-run-0123456789') };

const QUESTION = 'Press Enter to set up Telegram. If you already use Slack or Discord, you can';
const YOU = 'Is that you?';
const WRITE_TO_IT = 'Press "Start" there or send any message. Then press Enter here.';
const SUBSCRIBED = 'Press Enter once you have subscribed';
const ARRIVED = 'Did it arrive on your phone?';
const FAILED = 'Try again, re-enter, or skip this app?';
const LIST = `1. Telegram: alerts with buttons, free.
2. Slack: alerts without buttons, for people who already use Slack.
3. Discord: alerts with or without buttons, for people who already use Discord.
4. ntfy: alerts without buttons. It's the quickest to set up and needs no
   account, but on an iPhone its alerts can come late or not at all.`;
const WHICH_WAY = 'Which way would you like?';
const NO_BUTTONS = /Your alerts have no buttons[^]*"Links only"[^]*on the dashboard/;

// What someone types to set up each app, when all goes well.
const TELEGRAM = [TOKEN, 'yes']; // "Start" in the new chat came first, so the bot has a message, and it is theirs
const SLACK = [SLACK_URL];
const DISCORD = ['2', DISCORD_TOKEN, APPLICATION, CHANNEL, OWNER]; // the second way: a bot of their own
const QUICK_DISCORD = ['', DISCORD_URL]; // Enter takes the first way: an address
const NTFY = ['', '', 'yes']; // ntfy.sh, subscribed, and it arrived
const LEFT_AGAIN = ['', 's']; // with no app set up the wizard asks once more, and this leaves Telegram out

// Someone at the prompt who gives these answers in turn; after the last one the input has ended. screen is what they see: what
// the wizard says, and each question with the hint its prompt adds. What they type is left out.
function person(answers) {
  const p = {
    asked: [], said: [], screen: [], left: [...answers],
    say: text => { p.said.push(text); p.screen.push(text); },
    ask: async (question, { choices, defaultValue } = {}) => {
      p.asked.push(question);
      p.screen.push(`${question}${choices ? ` (${choices.join('/')})` : ''}${defaultValue ? ` [${defaultValue}]` : ''}`);
      if (!p.left.length) throw new Error('closed');
      return p.left.shift();
    },
  };
  return p;
}

const on = settings => Object.keys(SET).filter(name => channelConfig(settings)[name]);
const REFUSED = { ok: false, error: 'telegram sendMessage failed: Unauthorized' };
const onlyNtfyWorks = async name => (name === 'ntfy' ? { ok: true } : REFUSED);
const fakes = { sendTest: async () => ({ ok: true }), telegramBotName: async () => BOT, telegramChatIds: async () => [JANE], newNtfyTopic, discordInviteUrl };

// One run of the steps. Every service is a fake, unless a test brings another; the topic and the invite link are the real
// ones, which reach nothing. tests holds what was to be sent, as [app, its settings], and sentAfter the question before it.
// words is all that the wizard said, wherever its lines break.
const everyLine = [];
async function steps(answers, { env = {}, installed, platform, ...services } = {}) {
  const p = person(answers);
  const api = { ...fakes, ...services };
  const [tests, sentAfter] = [[], []];
  const sending = async (name, settings) => {
    tests.push([name, settings]);
    sentAfter.push(p.asked.at(-1));
    return api.sendTest(name, settings);
  };
  try {
    const updates = await channelSteps({ ask: p.ask, say: p.say, env, installed, platform, api: { ...api, sendTest: sending } });
    assert.deepEqual(p.left, [], 'every answer was asked for');
    const said = p.said.join('\n');
    return { updates, tests, sentAfter, asked: p.asked, said, words: said.replace(/\s+/g, ' '), screen: p.screen.join('\n'),
      on: on({ ...env, ...updates }), times: question => p.asked.filter(q => q.includes(question)).length };
  } finally {
    // Whatever happens, no token and no address reaches the screen: not the half of Telegram's that is the secret either.
    const screen = p.screen.join('\n');
    for (const token of [TOKEN, DISCORD_TOKEN, env.TELEGRAM_BOT_TOKEN, env.DISCORD_BOT_TOKEN]) {
      if (token) assert.ok(!screen.includes(token.split(':').at(-1) || token), 'a token is on the screen');
    }
    for (const url of [SLACK_URL, DISCORD_URL, env.SLACK_WEBHOOK_URL, env.DISCORD_WEBHOOK_URL]) {
      if (url) assert.ok(!screen.includes(url.split('/').at(-1)), 'an address is on the screen');
    }
    everyLine.push(...screen.split('\n'));
  }
}

test('Enter sets up Telegram alone', async () => {
  const run = await steps(['', ...TELEGRAM]);
  assert.ok(run.asked[0].includes(QUESTION));
  assert.deepEqual(run.updates, { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '123' });
  assert.deepEqual(run.tests, [['telegram', run.updates]]);
});

test('the first question says what Telegram is good for and what the bot cannot use, word for word', async () => {
  const { screen } = await steps(['', ...TELEGRAM]);
  assert.ok(screen.replaceAll('\n', ' ').startsWith(" Alerts go to your phone through Telegram. It's free, it works on iPhone and Android, "
    + "and you can answer the bot there with one tap. WhatsApp, iMessage and text messages can't be used. "
    + 'Press Enter to set up Telegram. If you already use Slack or Discord, you can type slack or discord instead. '
    + "On an Android phone, you can also type ntfy, which is the quickest to set up and doesn't need an account. "
    + 'Type o to see all the apps, or s to do this later. '), screen);
});

test('an answer it does not know brings back only the question, and not all that stands before it', async () => {
  for (const [answers, times] of [[['x', 'imessage', '', ...TELEGRAM], 3], [['', 's', '', ...TELEGRAM], 2]]) { // the second leaves Telegram out first
    const run = await steps(answers);
    assert.deepEqual([run.words.split('Alerts go to your phone through Telegram').length - 1, run.times(QUESTION)], [1, times]);
  }
});

// People type words where a key would do, and the name of the app they want.
test('words choose as well as the keys do', async () => {
  for (const typed of ['y', 'Yes', 'telegram', 'Telegram']) assert.deepEqual((await steps([typed, ...TELEGRAM])).on, ['telegram'], typed);
  for (const typed of ['skip', 'Later']) assert.deepEqual((await steps([typed])).asked.length, 1, typed);
  assert.deepEqual((await steps(['Slack', ...SLACK])).on, ['slack']);
  assert.deepEqual((await steps(['Discord', ...DISCORD])).on, ['discord']);
  assert.deepEqual((await steps(['ntfy', ...NTFY])).on, ['ntfy']);
  assert.deepEqual((await steps(['o', 'ntfy, Telegram', ...NTFY, ...TELEGRAM])).tests.map(([name]) => name), ['ntfy', 'telegram']);
  assert.deepEqual((await steps(['telegram, Telegram', ...TELEGRAM])).tests.map(([name]) => name), ['telegram'], 'each once');
});

test('s at the list of the other apps goes on without one too', async () => {
  for (const typed of ['s', 'S', 'skip']) {
    const run = await steps(['o', typed]);
    assert.deepEqual([run.updates, run.asked.length], [{}, 2]);
    assert.match(run.words, /You have no alert app now\./);
  }
});

// Most people type the name of the app they have. The question comes again right after this, and says what to type.
test('someone who asks for WhatsApp, iMessage or a text message hears why it is not there', async () => {
  const [whatsapp, texts] = ["WhatsApp only lets businesses send messages through a program, so the bot can't use it.",
    "The bot can't send iMessages, text messages or emails."];
  for (const [typed, why] of [['whatsapp', whatsapp], ['WhatsApp', whatsapp], ['Whats App please', whatsapp], ['imessage', texts], ['iMessage', texts],
    ['SMS', texts], ['text message', texts], ['e-mail', texts], ['gmail', texts]]) {
    const run = await steps([typed, '', ...TELEGRAM]);
    assert.ok(run.words.includes(why), `${typed}: ${run.words}`);
    assert.deepEqual([run.times(QUESTION), run.on], [2, ['telegram']]);
  }
  assert.ok((await steps(['o', 'whatsapp', 'telegram', ...TELEGRAM])).words.includes(whatsapp), 'at the list too');
  assert.doesNotMatch((await steps(['signal', '', ...TELEGRAM])).words, /WhatsApp only|The bot can't send/);
});

test('s at the first question goes on without an app, and says once what that means', async () => {
  for (const typed of ['s', 'S']) {
    const run = await steps([typed]);
    assert.deepEqual([run.updates, run.asked.length], [{}, 1]);
    assert.match(run.words, /You have no alert app now\./);
    assert.doesNotMatch(run.words, /left out/);
  }
  const kept = await steps(['no', 's'], { env: SET.telegram });
  assert.deepEqual([kept.updates, kept.on], [{}, ['telegram']]);
  assert.match(kept.said, /Your alert apps stay as they were: Telegram\./);
});

// @BotFather's reply holds the token and the link to the new chat. Whoever takes both in one go comes back to the terminal once.
test('"Start" in the new chat comes before the token, and then one yes is all that Telegram needs', async () => {
  const run = await steps(['', ...TELEGRAM]);
  const [copy, start] = ['It replies with a token', 'In the same reply, click the link that starts with t.me and press "Start"'].map(words => run.words.indexOf(words));
  assert.ok(copy > 0 && start > copy, run.words);
  assert.deepEqual(run.asked.slice(1), ['Paste the token here:', YOU]);
  assert.match(run.screen, /^Your bot has a message from Jane\.$/m);
  assert.doesNotMatch(run.words, /No message/);
});

test('someone who has not pressed "Start" yet hears where the chat is', async () => {
  const answers = [[], [], [JANE]];
  const run = await steps(['', TOKEN, '', '', 'yes'], { telegramChatIds: async () => answers.shift() });
  assert.equal(run.times(WRITE_TO_IT), 2);
  assert.match(run.words, new RegExp(`No message from you has arrived yet\\. Open the chat with your bot\\. The link to it is in @BotFather's reply: t\\.me/${BOT} If you can't find it, search Telegram for @${BOT}\\.`));
  assert.equal(run.updates.TELEGRAM_CHAT_ID, '123');
});

// A name that somebody has is refused, and thinking of one that nobody has takes people a while.
test('what is to be copied out of the window comes with the way to copy it', async () => {
  for (const [platform, copy] of [['darwin', 'drag over it and press Command-C.'], ['win32', 'drag over it, then right-click.']]) {
    assert.match((await steps(['', ...TELEGRAM], { platform })).said, new RegExp(`\\n   tables_\\w+_bot\\n   To copy it, ${copy}\\n`));
  }
});

test('the username it suggests is a new one each time, and one that Telegram takes', async () => {
  const names = await Promise.all([1, 2].map(async () => (await steps(['', ...TELEGRAM])).said.match(/^ {3}(\w+bot)$/m)[1]));
  assert.notEqual(names[0], names[1]);
  for (const name of names) assert.match(name, /^[a-z]\w{4,31}$/);
});

test('a token that Telegram refuses is said so before anything else is asked', async () => {
  const known = [new Error('Unauthorized'), BOT];
  const run = await steps(['', TOKEN, 'r', ...TELEGRAM], { telegramBotName: async () => { const it = known.shift(); if (it instanceof Error) throw it; return it; } });
  assert.match(run.words, /Telegram refused the token/);
  assert.deepEqual(run.asked.slice(1).map(q => q.slice(0, 20)), ['Paste the token here', FAILED.slice(0, 20), 'Paste the token here', YOU]);
});

test('o lists the other apps and takes several', async () => {
  const run = await steps(['o', '3,4', ...DISCORD, ...NTFY]);
  assert.ok(run.said.includes(LIST));
  const { NTFY_TOPIC, ...discord } = run.updates;
  assert.deepEqual(discord, { DISCORD_BOT_TOKEN: DISCORD_TOKEN, DISCORD_CHANNEL_ID: CHANNEL, DISCORD_OWNER_ID: OWNER });
  assert.deepEqual(run.tests, [['discord', discord], ['ntfy', { NTFY_TOPIC }]]);
});

test('an unknown answer asks again', async () => {
  const run = await steps(['x', '', ...TELEGRAM]);
  assert.equal(run.times(QUESTION), 2);
  assert.equal(run.updates.TELEGRAM_BOT_TOKEN, TOKEN);
});

test('only what is on the list chooses an app', async () => {
  const refused = ['', '5', '0', '2,5', 'Signal', 'ntfy, Signal', ','];
  const run = await steps(['0', ...refused, ' 4, 1,1', ...NTFY, ...TELEGRAM]); // a zero looks like an o
  assert.equal(run.times('Which apps should alerts go to? (numbers, separated by commas)'), refused.length + 1);
  assert.deepEqual(run.tests.map(([name]) => name), ['ntfy', 'telegram'], 'in the order typed, each once');
});

// Whoever finds a new bot can write to it first. The alerts, and the buttons that book a table, are the owner's alone, so an
// impatient second Enter must not decide whose they are.
test('whoever has written to the bot is named, and gets the alerts only after a typed yes', async () => {
  const run = await steps(['', TOKEN, '', '', 'yes']);
  assert.match(run.screen, /a message from Jane\.\nIs that you\? \(yes\/no\)$/m, 'with no answer suggested');
  assert.equal(run.times(YOU), 3);
  assert.equal(run.updates.TELEGRAM_CHAT_ID, '123');

  // Not them; Enter before they have written, so it is the same one again; then both are there.
  const chats = [[SAM], [SAM], [SAM, JANE]];
  const stranger = await steps(['', TOKEN, 'no', '', 'no', '', '2'], { telegramChatIds: async () => chats.shift() });
  assert.match(stranger.words, new RegExp(`someone else has written to your bot\\. It needs a message from you too\\. Open the chat with your bot\\..*@${BOT}\\.`));
  assert.equal(stranger.times(YOU), 2);
  assert.equal(stranger.updates.TELEGRAM_CHAT_ID, '123');
  assert.deepEqual(stranger.tests.map(([, settings]) => settings.TELEGRAM_CHAT_ID), ['123'], 'no test message goes to the stranger');
});

// Some people give themselves a name that nobody sees, and "a message from ." sounds as if it could be anyone's.
test('someone without a name to be seen is called that, with what they wrote', async () => {
  const filler = String.fromCodePoint(0x3164); // a letter without a shape, which people use for this
  for (const name of ['', '\u200b\u2063', filler, '\u2800 \u2800']) {
    const one = await steps(['', TOKEN, 'no', '', 'yes'], { telegramChatIds: async () => [{ id: '9', name, text: 'hello' }] });
    assert.match(one.screen, /^Your bot has a message from someone without a name, last message: "hello"\.\nIs that you\?/m);
    const two = await steps(['', TOKEN, '2'], { telegramChatIds: async () => [{ id: '9', name, text: 'hello' }, JANE] });
    assert.match(two.said, /^1\. someone without a name, last message: "hello"$/m);
    assert.equal(two.updates.TELEGRAM_CHAT_ID, '123');
  }
});

// The apple is a sign that Apple's fonts alone have, and Unicode has no name for it.
test('a name in any script is a name, and so are an emoji and the apple of a Mac', async () => {
  for (const name of ['\u0645\u062d\u0645\u062f', '\u3055\u304f\u3089', '\u{1f373}', '\uf8ff', '.']) {
    const run = await steps(['', TOKEN, 'yes'], { telegramChatIds: async () => [{ id: '9', name, text: 'hello' }] });
    assert.ok(run.screen.includes(`Your bot has a message from ${name}.`), JSON.stringify(name));
  }
});

// The running bot has read the message before setup asks for it, so none is left for setup.
test('someone whose bot may be running hears to close it when no message comes', async () => {
  for (const [token, want] of [[SET.telegram.TELEGRAM_BOT_TOKEN, true], [TOKEN, false]]) {
    const answers = [[], [JANE]];
    const run = await steps(['no', '', 'no', token, '', ...(want ? [''] : []), 'yes'], { env: SET.telegram, telegramChatIds: async () => answers.shift() });
    assert.equal(/If table-sniper is running, close its \w+ window first\. It would take your message\. Open the chat .*t\.me/.test(run.words), want, 'before the message is sent');
    assert.equal(/No message has arrived\. If table-sniper is still running, it has taken it\. Close its \w+ window first/.test(run.words), want, 'and when none has come');
  }
});

test('of several chats the person picks theirs by its number or its name', async () => {
  for (const [answer, id] of [['2', '123'], ['jane', '123'], ['JANE', '123'], ['1', '7']]) {
    const run = await steps(['', TOKEN, '3', 'Bob', answer], { telegramChatIds: async () => [{ ...SAM, text: 'hi' }, { ...JANE, text: '/start' }] });
    assert.match(run.said, /^1\. Sam, last message: "hi"\n2\. Jane, last message: "\/start"$/m);
    assert.equal(run.times('Which one are you?'), 3);
    assert.equal(run.updates.TELEGRAM_CHAT_ID, id);
  }
  // Someone who is not among them writes to the bot, and Enter looks again.
  const chats = [[SAM, { id: '8', name: 'Ann' }], [SAM, { id: '8', name: 'Ann' }, JANE]];
  const late = await steps(['', TOKEN, '', '3'], { telegramChatIds: async () => chats.shift() });
  assert.match(late.words, /not among them, write to your bot and press Enter/);
  assert.equal(late.updates.TELEGRAM_CHAT_ID, '123');
});

// A stranger can have the owner's name, or call themselves "me". The first one that fits must not get the alerts.
test('a name picks a chat only when it can mean no other', async () => {
  for (const [names, answer] of [[['Jane', 'jane'], 'Jane'], [['Jane ', 'Jane'], 'jane'], [['Ja\u200bne', 'Jane'], 'jane'], // a sign nobody sees
    [['me', 'Jane'], 'me'], [['Myself', 'Jane'], 'myself']]) {
    const chats = [{ id: '7', name: names[0], text: 'hi' }, { id: '123', name: names[1], text: 'hello' }];
    const run = await steps(['', TOKEN, answer, '2'], { telegramChatIds: async () => chats });
    assert.match(run.said, /^Please type the number in front of your name, such as 1\.$/m, answer);
    assert.equal(run.updates.TELEGRAM_CHAT_ID, '123');
  }
});

// Two names can look the same and be different, with a Cyrillic a. So what tells the chats apart is there for every one of them,
// and for the owner a way to change it.
test('each of several chats shows what it wrote last', async () => {
  const [plain, cyrillic, wide] = ['Jane', 'J\u0430ne', 'Jane\u200b'].map((name, i) => ({ id: String(i + 7), name, text: '/start' }));
  const chats = [[plain, cyrillic, wide], [plain, { ...cyrillic, text: `a line\nand ${'x'.repeat(50)}` }, { ...wide, text: '' }]];
  const run = await steps(['', TOKEN, '', '2'], { telegramChatIds: async () => chats.shift() });
  const lists = run.said.split('Your bot has messages from more than one person:\n').slice(1).map(list => list.split('\n').slice(0, 5));
  const hints = ['If you are not among them, write to your bot and press Enter.',
    'If two of them could be you, write something new to your bot and press Enter.'];
  assert.deepEqual(lists[0], ['1. Jane, last message: "/start"', '2. J\u0430ne, last message: "/start"', '3. Jane, last message: "/start"', ...hints]);
  assert.deepEqual(lists[1].slice(1, 3), [`2. J\u0430ne, last message: "a line and ${'x'.repeat(19)}…"`, '3. Jane, last message without text'],
    'on one line each, and no longer than that');
  assert.equal(run.updates.TELEGRAM_CHAT_ID, '8');
});

// People send the token to their new bot too, instead of pasting it here.
test('a token sent to the bot does not come back on the screen', async () => {
  for (const [text, shown] of [[TOKEN, '(your token)'], [`token: ${TOKEN}`, 'token: (your token)'], [`Hello, my token is ${TOKEN} ok`, 'Hello, my token is (your token…']]) {
    const run = await steps(['', TOKEN, '2'], { telegramChatIds: async () => [{ ...SAM, text: 'hi' }, { ...JANE, text }] });
    assert.ok(run.said.includes(`\n2. Jane, last message: "${shown}"\n`), run.said);
  }
});

// Whoever knows the bot's username can write to it, under any name.
test('the name of a chat cannot steer the terminal', async () => {
  const sam = { id: '7', name: 'Sam\u001b[2J\n1. Jane' };
  for (const [chats, answer] of [[[sam], 'yes'], [[sam, JANE], '2']]) {
    const run = await steps(['', TOKEN, answer], { telegramChatIds: async () => chats });
    assert.match(run.screen, /Sam \[2J 1\. Jane/);
    assert.ok(!run.screen.includes('\u001b'));
  }
  const twins = [{ id: '7', name: 'Jane', text: '\u001b[2J\n2. Jane' }, JANE];
  const { screen } = await steps(['', TOKEN, '2'], { telegramChatIds: async () => twins });
  assert.match(screen, /^1\. Jane, last message: "\[2J 2\. Jane"$/m);
  assert.ok(!screen.includes('\u001b'));
  // Signs without a shape of their own can turn the rest of the line around: "enaJ" then reads "Jane", and a 7 stands elsewhere.
  const turned = { id: '7', name: '\u202eenaJ', text: '\u2067hi\u2069 \u200f\u061c\u00ad\ufeff!' };
  for (const [chats, answer, line] of [[[turned], 'yes', /^Your bot has a message from enaJ\.$/m],
    [[turned, JANE], '2', /^1\. enaJ, last message: "hi !"$/m]]) {
    const run = await steps(['', TOKEN, answer], { telegramChatIds: async () => chats });
    assert.match(run.screen, line);
    assert.doesNotMatch(run.screen, /\p{Cf}/u);
  }
});

// The bot takes a tap only when the chat and the person tapping have one ID (telegram.mjs, toUpdate), which no group has.
test('a group is no chat for the alerts, because its buttons would do nothing', async () => {
  const group = { id: '-100200300', name: '' };
  const answers = [[group], [group, JANE]];
  const run = await steps(['', TOKEN, '', 'yes'], { telegramChatIds: async () => answers.shift() });
  assert.equal(run.times(WRITE_TO_IT), 1);
  assert.equal(run.updates.TELEGRAM_CHAT_ID, '123');
});

// It has to get to the phone, where a copy made on the computer is of no use.
test('the topic of ntfy is short enough to type on a phone, and nothing there is to be copied', async () => {
  const run = await steps(['o', '4', ...NTFY]);
  assert.deepEqual(Object.keys(run.updates), ['NTFY_TOPIC'], 'and no NTFY_SERVER while the server is ntfy.sh');
  assert.match(run.updates.NTFY_TOPIC, NEW_TOPIC);
  assert.match(run.screen, new RegExp(`type this topic in lowercase, including the hyphens:\\n   ${run.updates.NTFY_TOPIC}\\n`));
  assert.doesNotMatch(run.said, /copy/);
  assert.match(run.said, /ntfy\.sh sees the text of every alert/);
});

test('NTFY_SERVER is written unless it is ntfy.sh, and emptied when another one is no longer wanted', async () => {
  const local = 'http://127.0.0.1:8080';
  for (const [there, typed, offered, want] of [
    [undefined, '', 'https://ntfy.sh', undefined],
    [undefined, 'https://ntfy.sh/', 'https://ntfy.sh', undefined],
    [undefined, OWN_SERVER, 'https://ntfy.sh', OWN_SERVER],
    [undefined, `${OWN_SERVER}/my-topic`, 'https://ntfy.sh', OWN_SERVER],
    [local, '', local, local],
    [local, 'https://ntfy.sh', local, ''],
    ['https://ntfy.sh', '', 'https://ntfy.sh', undefined],
    ['ntfy.example.com', '', 'https://ntfy.sh', ''], // the bot refuses this one, so it is neither offered nor left there
  ]) {
    const env = there === undefined ? {} : { NTFY_SERVER: there };
    const run = await steps(['o', '4', typed, '', 'yes'], { env });
    const what = `${there ?? 'nothing'} in .env, then ${typed || 'Enter'}`;
    assert.ok(run.screen.includes(`[${offered}]`), what);
    assert.equal(run.words.includes('Press Enter for https://ntfy.sh'), offered === 'https://ntfy.sh', `${what}: Enter is what the wizard says it is`);
    assert.deepEqual([run.updates.NTFY_SERVER, 'NTFY_SERVER' in run.updates], [want, want !== undefined], what);
    const [[, tested]] = run.tests;
    assert.equal(channelConfig({ ...env, ...run.updates }).ntfy.server, channelConfig(tested).ntfy.server, `${what}: the test went where alerts will go`);
    assert.equal(run.said.includes('"Use another server"'), Boolean(want), `${what}: the app on the phone must know it too`);
  }
});

test('an ntfy address that will not do is asked for again', async () => {
  const refused = ['ntfy.example.com', 'yes', 'ftp://ntfy.example.com', 'https://'];
  const run = await steps(['o', '4', ...refused, OWN_SERVER, '', 'yes']);
  assert.equal(run.times('Which ntfy server'), refused.length + 1);
  assert.equal(run.updates.NTFY_SERVER, OWN_SERVER);
});

// ntfy takes a message for any topic, so only the person can say whether their phone has it.
test('an ntfy test waits for the subscription, and one that did not arrive shows the topic again', async () => {
  const run = await steps(['o', '4', '', '', 'no', 't', 'yes']);
  assert.match(run.screen, /Did it arrive on your phone\? \(yes\/no\)$/m, 'with no answer suggested');
  assert.deepEqual(run.sentAfter.map(q => [SUBSCRIBED, FAILED].find(x => q.includes(x))), [SUBSCRIBED, FAILED]);
  assert.equal(run.times(ARRIVED), 2);
  assert.equal(run.screen.split(run.updates.NTFY_TOPIC).length - 1, 2);

  const anew = await steps(['o', '4', '', '', 'no', 'r', ...NTFY]);
  const topics = new Set(anew.tests.map(([, settings]) => settings.NTFY_TOPIC));
  assert.equal(topics.size, 2, 'a new topic, in case the server refused the first');
  assert.deepEqual((await steps(['o', '4', '', '', 'no', 's', ...LEFT_AGAIN])).updates, {});
  const own = await steps(['o', '4', OWN_SERVER, '', 'no', 't', 'yes']);
  assert.equal(own.said.split(`"Use another server" there, and enter ${OWN_SERVER}`).length - 1, 2);
});

// ntfy.sh hands its messages to Google's service, which every iPhone needs and Android only without "Instant delivery". That service
// has let many of them go around the full hour since November 2026: https://github.com/binwiederhier/ntfy/issues/2249
test('ntfy.sh is not praised to someone with an iPhone, and someone with Android hears what to turn on', async () => {
  for (const answers of [['o', '4', ...NTFY], ['o', '4', '', '', 'no', 'r', ...NTFY]]) {
    const { words } = await steps(answers);
    assert.match(words, /On Android, turn on "Instant delivery" for this topic too/);
    assert.match(words, /On an iPhone, alerts through ntfy\.sh can be late or missing around the top of the hour, when many restaurants release their tables\. Telegram is more reliable there\./);
  }
  const own = await steps(['o', '4', OWN_SERVER, '', 'yes']);
  assert.doesNotMatch(own.words, /Instant delivery|top of the hour/, 'the app keeps a line of its own to such a server');
});

test('Enter is no answer to whether the test message arrived', async () => {
  const run = await steps(['o', '4', '', '', '', '', 'yes']);
  assert.equal(run.times(ARRIVED), 3);
});

test('an ntfy server typed before is suggested again after r', async () => {
  for (const [env, typed] of [[{}, OWN_SERVER], [{ NTFY_SERVER: 'http://192.168.1.5:8080' }, OWN_SERVER], [{ NTFY_SERVER: OWN_SERVER }, 'https://ntfy.sh']]) {
    const run = await steps(['o', '4', typed, '', 'no', 'r', ...NTFY], { env });
    assert.deepEqual(run.tests.map(([, settings]) => channelConfig(settings).ntfy.server), [typed, typed]);
  }
});

// Someone can have put a name and a password into the address in .env by hand. fetch refuses such an address, and says it.
test('a password in the address of an ntfy server is never shown', async () => {
  const refusing = async url => { throw new TypeError(`Request cannot be constructed from a URL that includes credentials: ${url}`); };
  const service = { sendTest: (name, settings) => sendTest(name, settings, { fetchImpl: refusing }) };
  for (const server of ['https://mary:hunter2@ntfy.example.com', 'https://mary:hun/ter2@ntfy.example.com/', 'https://mary:hunter2@']) {
    const kept = await steps(['no', 'o', '4', '', 's', ...LEFT_AGAIN], { env: { ...SET.ntfy, NTFY_SERVER: server }, ...service });
    assert.match(kept.words, /has a name and a password in it, and the bot cannot use such an address/);
    assert.doesNotMatch(kept.screen, /mary|hun|ter2/, server);
  }
  // Were it to work after all, the address is shown again when a message did not arrive.
  const works = await steps(['no', 'o', '4', '', 'no', 's', ...LEFT_AGAIN], { env: { ...SET.ntfy, NTFY_SERVER: 'https://mary:hunter2@ntfy.example.com' } });
  assert.match(works.screen, /and enter https:\/\/ntfy\.example\.com$/m);
  assert.doesNotMatch(works.screen, /mary|hunter2/);
  const typed = await steps(['o', '4', 'https://mary:hunter2@ntfy.example.com', '', 'no', 'r', ...NTFY]);
  assert.equal(typed.updates.NTFY_SERVER, OWN_SERVER);
  assert.doesNotMatch(typed.screen, /mary|hunter2/);
});

test('a failed channel test offers retry, re-enter and skip', async () => {
  const refuse = times => async () => (times-- > 0 ? REFUSED : { ok: true });
  const again = await steps(['', ...TELEGRAM, 'T', 't'], { sendTest: refuse(2) });
  assert.match(again.screen, /Telegram refused the token[^]*Try again, re-enter, or skip this app\? \(t\/r\/s\)/);
  assert.deepEqual([again.tests.length, again.updates.TELEGRAM_BOT_TOKEN], [3, TOKEN]);

  const other = '987654321:another-invented-token';
  const anew = await steps(['', ...TELEGRAM, '', 'retry', 'R', other, 'yes'], { sendTest: refuse(1) });
  assert.equal(anew.times(FAILED), 3, 'only t, r and s are answers');
  assert.deepEqual(anew.tests.map(([, settings]) => settings.TELEGRAM_BOT_TOKEN), [TOKEN, other]);
  assert.equal(anew.updates.TELEGRAM_BOT_TOKEN, other);

  const left = await steps(['o', '1,4', ...TELEGRAM, 'S', ...NTFY], { sendTest: onlyNtfyWorks });
  assert.deepEqual(Object.keys(left.updates), ['NTFY_TOPIC']);
});

test('someone whose alerts have no buttons hears that they book through the link, and where to answer the bot', async () => {
  for (const answers of [['4', ...NTFY], ['2', ...SLACK], ['3', ...QUICK_DISCORD], ['2,4', ...SLACK, ...NTFY]]) {
    assert.match((await steps(['o', ...answers])).said, NO_BUTTONS, answers[0]);
  }
  for (const answers of [['1,4', ...TELEGRAM, ...NTFY], ['2,3', ...SLACK, ...DISCORD]]) {
    assert.doesNotMatch((await steps(['o', ...answers])).said, NO_BUTTONS, 'a bot of their own has buttons for that');
  }
});

test('Slack needs one address', async () => {
  const run = await steps(['slack', ...SLACK]);
  assert.deepEqual(run.updates, { SLACK_WEBHOOK_URL: SLACK_URL });
  assert.deepEqual(run.tests, [['slack', run.updates]]);
  const [steps5, works] = ['5. Slack shows you an address', 'so Slack works.'].map(words => run.words.indexOf(words));
  assert.ok(steps5 > 0 && works > steps5, run.words);
  assert.match(run.words, /Every alert notifies everyone in the channel you choose/);
});

// Both hold the phone's notifications back while someone uses them on a computer, and each has a setting for it.
test('after its test message, Slack and Discord say what keeps a phone quiet', async () => {
  const [ofSlack, ofDiscord] = [/"Immediately, even if I'm active"/, /"Notifications" and select the shortest timeout for push notifications/];
  for (const [answers, label, words, others] of [[['slack', ...SLACK], 'Slack', ofSlack, ofDiscord], [['discord', ...QUICK_DISCORD], 'Discord', ofDiscord, ofSlack],
    [['discord', ...DISCORD], 'Discord', ofDiscord, ofSlack], [['', ...TELEGRAM], 'Telegram']]) {
    const after = (await steps(answers)).words.split(`so ${label} works.`)[1];
    if (words) assert.match(after, words);
    assert.doesNotMatch(after, others ?? /while you use/);
  }
});

test('Enter connects Discord with one address, and the other way makes a bot', async () => {
  const quick = await steps(['discord', ...QUICK_DISCORD]);
  assert.match(quick.screen, /Which way would you like\? \(1\/2\) \[1\]$/m);
  assert.deepEqual(quick.updates, { DISCORD_WEBHOOK_URL: DISCORD_URL });
  assert.doesNotMatch(quick.words, /Reset Token|Developer Mode/);
  const bot = await steps(['discord', 'x', '3', ...DISCORD]);
  assert.equal(bot.times(WHICH_WAY), 3);
  assert.deepEqual(Object.keys(bot.updates), Object.keys(SET.discord));
  assert.doesNotMatch(bot.words, /Copy Webhook URL/);
});

// With both in .env the bot would go on as before (channels/index.mjs), and a left address would still be a secret in a file.
test('someone who changes from one way of Discord to the other leaves nothing of the first', async () => {
  const toAddress = await steps(['no', 'o', '3', 'no', '1', DISCORD_URL], { env: SET.discord });
  assert.match(toAddress.screen, /Which way would you like\? \(1\/2\) \[2\]$/m, 'Enter keeps the way they have');
  assert.deepEqual(toAddress.updates, { DISCORD_WEBHOOK_URL: DISCORD_URL, DISCORD_BOT_TOKEN: '', DISCORD_CHANNEL_ID: '', DISCORD_OWNER_ID: '' });
  const toBot = await steps(['no', 'o', '3', 'no', ...DISCORD], { env: DISCORD_ADDRESS_SET });
  assert.match(toBot.screen, /Which way would you like\? \(1\/2\) \[1\]$/m);
  assert.deepEqual(toBot.updates, { DISCORD_BOT_TOKEN: DISCORD_TOKEN, DISCORD_CHANNEL_ID: CHANNEL, DISCORD_OWNER_ID: OWNER, DISCORD_WEBHOOK_URL: '' });
  for (const env of [SET.discord, DISCORD_ADDRESS_SET]) {
    const off = await steps(['no', ...['slack', ...SLACK]], { env });
    assert.deepEqual(off.on, ['slack']);
    for (const key of Object.keys(env)) assert.equal(off.updates[key], '', key);
  }
});

test('an address is found in what was pasted with it, and anything else is asked for again', async () => {
  for (const [number, before, key, url, others] of [
    ['2', [], 'SLACK_WEBHOOK_URL', SLACK_URL, ['', 'no_service', 'https://api.slack.com/apps/A0INVENTED/incoming-webhooks', SLACK_URL.slice(0, -12), DISCORD_URL]],
    ['3', [''], 'DISCORD_WEBHOOK_URL', DISCORD_URL, ['', 'Captain Hook', `https://discord.com/channels/${CHANNEL}/${OWNER}`, DISCORD_URL.slice(0, -20), SLACK_URL]],
  ]) {
    for (const pasted of [` ${url} `, `"${url}".`, `<${url}>`, `${key}=${url}`]) {
      assert.equal((await steps(['o', number, ...before, pasted])).updates[key], url, pasted);
    }
    const run = await steps(['o', number, ...before, ...others, url]);
    assert.equal(run.times('Paste the address here'), others.length + 1);
    assert.equal(run.words.split("That isn't the right address.").length - 1, others.length);
  }
});

// "Works", and not "is set up": nothing is written before the yes at the end of the wizard.
test('an app whose test message arrived is said to work', async () => {
  const run = await steps(['o', '1,2,3,4', ...TELEGRAM, ...SLACK, ...DISCORD, ...NTFY]);
  for (const name of ['Telegram', 'Slack', 'Discord', 'ntfy']) {
    assert.match(run.said, new RegExp(`^The test message has arrived, so ${name} works\\.$`, 'm'));
    // The others take a message for a phone that shows nothing. With ntfy the person has just seen it there.
    assert.equal(run.said.includes(`Let ${name} show notifications on your phone`), name !== 'ntfy', name);
  }
  // A bot on Discord alone takes that long (channels.test.mjs holds it to the time).
  assert.deepEqual(run.said.match(/^Sending a test message.*$/gm), ['Sending a test message through Telegram.', 'Sending a test message through Slack.',
    'Sending a test message through Discord. This can take up to 20 seconds.', 'Sending a test message through ntfy.']);
  assert.match((await steps(['o', '3', ...QUICK_DISCORD])).said, /^Sending a test message through Discord\.$/m);
});

test('discord writes its three keys', async () => {
  const run = await steps(['o', '3', ...DISCORD]);
  assert.deepEqual(run.updates, { DISCORD_BOT_TOKEN: DISCORD_TOKEN, DISCORD_CHANNEL_ID: CHANNEL, DISCORD_OWNER_ID: OWNER });
  assert.ok(run.said.includes(discordInviteUrl(APPLICATION)), 'the link that brings the bot to the server');
});

test('the token is found in what was pasted with it', async () => {
  for (const pasted of [`Use this token to access the HTTP API: ${TOKEN}`, ` ${TOKEN} `, `TELEGRAM_BOT_TOKEN=${TOKEN}`,
    `"${TOKEN}".`, `BotFather, [22 Dec 2026 at 12:30:15]: ${TOKEN}`]) {
    assert.equal((await steps(['', pasted, 'yes'])).updates.TELEGRAM_BOT_TOKEN, TOKEN, pasted);
  }
  const long = 'first_part_of_an_invented_one.second.third_part_of_an_invented_one';
  for (const pasted of [`Token: ${long}`, `"${long}"`, `Bot ${long} (copied from discord.com)`]) {
    const run = await steps(['o', '3', '2', pasted, ...DISCORD.slice(2)]);
    assert.equal(run.updates.DISCORD_BOT_TOKEN, long, pasted);
    assert.ok(!run.screen.includes(long));
  }
});

// The prompt takes a paste line by line, so the lines around the token arrive as answers of their own.
test("all of @BotFather's reply can be pasted", async () => {
  const pasted = [
    'Done! Congratulations on your new bot. You will find it at t.me/jane_tables_bot.', '',
    'Use this token to access the HTTP API:', TOKEN,
    'Keep your token secure and store it safely, it can be used by anyone to control your bot.', '',
    'For a description of the Bot API, see this page: https://core.telegram.org/bots/api',
  ];
  for (const waiting of [[[JANE]], [[], [], [], [JANE]]]) { // "Start" came before the token, or comes after all of it
    const run = await steps(['', ...pasted, 'yes'], { telegramChatIds: async () => waiting.shift() });
    assert.deepEqual(run.updates, { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '123' });
  }
});

test('what is no token is asked for again', async () => {
  const telegram = ['', 'jane_tables_bot', '123456789', '12:30', 't.me/jane_tables_bot'];
  assert.equal((await steps(['', ...telegram, ...TELEGRAM])).times('Paste the token here'), telegram.length + 1);
  const discord = ['', APPLICATION, 'Reset Token', 'help', `https://discord.com/developers/applications/${APPLICATION}/bot`];
  assert.equal((await steps(['o', '3', '2', ...discord, ...DISCORD.slice(1)])).times('Paste the token here'), discord.length + 1);
});

// Two IDs copied one after the other are easily the same one, and with a wrong user ID nobody can answer an alert.
test('an ID is a number of its own, also inside what was copied with it', async () => {
  const run = await steps(['o', '3', '2', DISCORD_TOKEN,
    '', 'Table alerts', '1234', '1'.repeat(21), `Application ID ${APPLICATION}`,
    'general', '#general', APPLICATION, `https://discord.com/channels/444444444444444444/${CHANNEL}`,
    'jane', CHANNEL, APPLICATION, `<@${OWNER}>`]);
  assert.deepEqual(['Application ID', 'channel ID', 'user ID'].map(what => run.times(what)), [5, 4, 4]);
  assert.deepEqual(run.updates, { DISCORD_BOT_TOKEN: DISCORD_TOKEN, DISCORD_CHANNEL_ID: CHANNEL, DISCORD_OWNER_ID: OWNER });
});

test('the apps that are set up are named, and Enter keeps them as they are', async () => {
  const run = await steps([''], { env: { ...SET.telegram, ...SET.ntfy } });
  assert.match(run.said, /Telegram and ntfy/);
  assert.match(run.screen, /Keep your alert apps as they are\? \(yes\/no\) \[yes\]$/);
  assert.deepEqual([run.updates, run.tests], [{}, []]);
});

test('the apps chosen are the whole set: another one is switched off, and that is said', async () => {
  const before = { ...SET.telegram, ...SET.slack, ...SET.ntfy };
  const run = await steps(['no', 'o', '3', ...DISCORD], { env: before });
  assert.deepEqual(run.on, ['discord']);
  for (const key of Object.keys(before)) assert.equal(run.updates[key], '', key);
  for (const name of ['Telegram', 'Slack', 'ntfy']) assert.match(run.said, new RegExp(`^${name} .* switched off`, 'm'));
  const [heads, question] = ['take the place of these', QUESTION].map(words => run.screen.indexOf(words));
  assert.ok(heads > 0 && heads < question, 'and before they choose, too');
  assert.doesNotMatch(run.said, /^Discord .* switched off/m);
  assert.doesNotMatch((await steps(['', ...TELEGRAM])).said, /switched off/, 'nor one that never was on');
});

test('a chosen app that is set up keeps its settings with Enter, and is tested with them', async () => {
  for (const [name, number, env, after] of [['telegram', '1', SET.telegram, []], ['slack', '2', SET.slack, []], ['discord', '3', SET.discord, []],
    ['discord', '3', DISCORD_ADDRESS_SET, []], ['ntfy', '4', SET.ntfy, ['yes']]]) {
    const run = await steps(['no', 'o', number, '', ...after], { env });
    assert.deepEqual(run.tests, [[name, env]]);
    assert.deepEqual({ ...env, ...run.updates }, env, 'nothing changes');
  }
  const both = { ...SET.discord, ...DISCORD_ADDRESS_SET }; // someone wrote them into .env by hand
  assert.deepEqual({ ...both, ...(await steps(['no', 'o', '3', ''], { env: both })).updates }, both, 'nor is anything taken away');
});

test('a chosen app gets new settings after a no, and when those it had fail their test', async () => {
  const run = await steps(['no', 'o', '1,4', 'no', ...TELEGRAM, 'no', 'https://ntfy.sh', '', 'yes'], { env: { ...SET.telegram, ...SET.ntfy } });
  assert.deepEqual([run.updates.TELEGRAM_BOT_TOKEN, run.updates.TELEGRAM_CHAT_ID, run.updates.NTFY_SERVER], [TOKEN, '123', '']);
  assert.match(run.updates.NTFY_TOPIC, NEW_TOPIC);
  const answers = [REFUSED, { ok: true }];
  const failed = await steps(['no', '', '', 'r', ...TELEGRAM], { env: SET.telegram, sendTest: async () => answers.shift() });
  assert.deepEqual(failed.updates, { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '123' });
});

// Discord shows a token only once, so a mistyped ID must not cost the person that token.
test('someone who re-enters an app keeps with Enter what was right', async () => {
  const [other, mine] = ['666666666666666666', '777777777777777777'];
  const answers = [{ ok: false, error: 'Unknown Channel' }, { ok: true }];
  const run = await steps(['o', '3', ...DISCORD, 'r', '', '', other, ''], { sendTest: async () => answers.shift() });
  assert.deepEqual(run.updates, { DISCORD_BOT_TOKEN: DISCORD_TOKEN, DISCORD_CHANNEL_ID: other, DISCORD_OWNER_ID: OWNER });
  const changed = await steps(['no', 'o', '3', 'no', '', '', APPLICATION, '', mine], { env: SET.discord });
  assert.deepEqual({ ...SET.discord, ...changed.updates }, { ...SET.discord, DISCORD_OWNER_ID: mine });
});

// On Discord a new token ends the old one, so someone who wants to keep theirs must not be led to "Reset Token" again.
test('the steps are short where there is something to keep, and say first that Enter keeps it', async () => {
  const once = error => { const answers = [{ ok: false, error }, { ok: true }]; return { sendTest: async () => answers.shift() }; };
  const [afterR, afterNo] = [true, false]; // after r the whole steps came before; after a no to "Keep its settings?" they never come
  const runs = [
    ['Discord', afterR, await steps(['o', '3', ...DISCORD, 'r', '', '', CHANNEL, ''], once('Unknown Channel'))],
    ['Discord', afterNo, await steps(['no', 'o', '3', 'no', '', '', APPLICATION, '', ''], { env: SET.discord })],
    ['Discord', afterR, await steps(['o', '3', ...QUICK_DISCORD, 'r', ''], once('Discord answered 404: Unknown Webhook')), 'quick'],
    ['Discord', afterNo, await steps(['no', 'o', '3', 'no', '', ''], { env: DISCORD_ADDRESS_SET }), 'quick'],
    ['Slack', afterR, await steps(['o', '2', ...SLACK, 'r', ''], once('Slack answered 404: no_service'))],
    ['Slack', afterNo, await steps(['no', 'o', '2', 'no', ''], { env: SET.slack })],
    ['Telegram', afterR, await steps(['', ...TELEGRAM, 'r', '', 'yes'], once('fetch failed'))],
    ['Telegram', afterNo, await steps(['no', '', 'no', '', '', 'yes'], { env: SET.telegram })],
    ['ntfy', afterR, await steps(['o', '4', '', '', 'no', 'r', ...NTFY])],
    ['ntfy', afterNo, await steps(['no', 'o', '4', 'no', ...NTFY], { env: SET.ntfy })],
  ];
  for (const [label, wholeStepsBefore, run, quick] of runs) {
    const [first, ...later] = run.said.split(`Setting up ${label} again.`);
    assert.equal(later.length, 1, label);
    assert.match(later[0].replace(/\s+/g, ' '), /^ Enter keeps what is there from before/, label);
    assert.doesNotMatch(later[0], /press "Reset Token"|Install/, label);
    assert.equal(/press "Reset Token"|\/newbot|Install/.test(first), wholeStepsBefore, `${label}: the whole steps come the first time only`);
    if (label === 'Discord' && !quick) assert.match(later[0], /Keep the token unless Discord refused it/);
    if (label === 'Slack' || quick) assert.match(later[0], /To find the address, /);
    // One line is for someone whose bot is gone. ntfy has no bot, and a new topic each time.
    const anew = !quick && { Telegram: /^If your bot is gone.*@BotFather \/newbot/, Discord: /^If your bot is gone.*"New Application".*"Bot" page/ }[label];
    const lines = later[0].split('\n').filter(line => /bot is gone|New Application|\/newbot|"Bot" page/.test(line));
    assert.equal(lines.length, anew ? 1 : 0, label);
    if (anew) assert.match(lines[0], anew);
  }
});

test('Discord is needed on the phone, for the alerts, and on this computer, for its steps', async () => {
  const { words } = await steps(['o', '3', ...DISCORD]);
  assert.match(words, /Discord app on your phone/);
  assert.match(words, /Discord on this computer too.*right-click/);
});

test('s leaves an app out at any of its questions, and the next app goes on', async () => {
  for (const [number, answers] of [['1', TELEGRAM], ['2', SLACK], ['3', DISCORD], ['3', QUICK_DISCORD]]) {
    for (let n = 0; n < answers.length; n++) {
      const run = await steps(['o', `${number},4`, ...answers.slice(0, n), n % 2 ? 'S' : 's', ...NTFY]);
      assert.deepEqual(run.tests.map(([name]) => name), ['ntfy']);
      assert.deepEqual(Object.keys(run.updates), ['NTFY_TOPIC']);
      assert.match(run.said, NO_BUTTONS, 'ntfy is all that is left');
    }
  }
  for (const answers of [['s'], ['', 's'], ['', '', 's']]) { // the last one at "Did it arrive on your phone?"
    assert.deepEqual((await steps(['o', '4,1', ...answers, ...TELEGRAM])).on, ['telegram']);
  }
  const kept = await steps(['no', 'o', '1,4', 's', ...NTFY], { env: SET.telegram }); // at "Keep its settings?"
  assert.deepEqual([kept.on, kept.tests.length], [['telegram', 'ntfy'], 1]);
});

test('with no app set up the wizard asks once more, and then says what that means', async () => {
  const none = await steps(['', 's', 'o', '3,4', 's', 's']);
  assert.equal(none.times(QUESTION), 2);
  assert.deepEqual([none.updates, none.tests], [{}, []]);
  for (const words of [/only in its own window/, /lets go of any table it holds/, /"Links only"/, /paste the line that installed the bot again, and type yes/]) {
    assert.match(none.words, words);
  }
  assert.match(none.words, /You have left out every app you chose/, 'why the question is there again');
  const withGit = await steps(['s'], { installed: false }); // no line installed that one
  assert.match(withGit.words, /until you add an app\. To add one, type npm run setup\.$/);
  assert.doesNotMatch(withGit.words, /paste/);
  const second = await steps(['', 's', '', ...TELEGRAM]);
  assert.deepEqual(second.on, ['telegram']);
  assert.doesNotMatch(second.words, /own window/);
});

// Skipping an app sets nothing up, and it takes nothing away: the network may just have been down.
test('an app that is left out keeps the settings it had, and when no app is set up anew all stay on', async () => {
  const one = await steps(['no', 'o', '1,4', '', 's', ...NTFY], { env: SET.telegram, sendTest: onlyNtfyWorks });
  assert.deepEqual([one.on, one.updates.TELEGRAM_BOT_TOKEN], [['telegram', 'ntfy'], undefined]);
  assert.match(one.said, /Telegram keeps the settings it had/);
  assert.doesNotMatch(one.said, NO_BUTTONS);

  const none = await steps(['no', 'o', '3', 's', '', '', 's'], { env: { ...SET.telegram, ...SET.ntfy }, sendTest: onlyNtfyWorks });
  assert.deepEqual(none.updates, {});
  assert.match(none.said, /stay as they were: Telegram and ntfy/);
  assert.doesNotMatch(none.words, /own window|switched off/);
});

// The channels' own code over a fake network, so the words meet what that code and the services really say. The answers are
// those of the services themselves, and Discord's the ones that discord.js 14.28.1 passes on.
const NO_ANSWER_IN_TIME = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
const network = answer => {
  const fetchImpl = async url => {
    const { status = 200, body } = answer(url);
    return { status, statusText: '', headers: new Headers(), json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
  };
  return { telegramBotName: token => telegramBotName(token, { fetchImpl }), telegramChatIds: token => telegramChatIds(token, { fetchImpl }),
    sendTest: (name, env) => sendTest(name, env, { fetchImpl }) };
};
// me, updates and sent: what Telegram says to each request, an error's description, or an Error when nothing answers.
const telegramSays = ({ me, updates, sent }) => network(url => {
  const [says, result] = url.endsWith('/getMe') ? [me, { username: BOT }]
    : url.endsWith('/getUpdates') ? [updates, [{ update_id: 1, message: { chat: { id: 123, first_name: 'Jane' }, text: '/start' } }]] : [sent, {}];
  if (says instanceof Error) throw says;
  return { body: says ? { ok: false, description: says } : { ok: true, result } };
});
const ntfySays = (status, error) => network(() => { if (status instanceof Error) throw status; return { status, body: { error } }; });
const slackSays = (status, body) => network(() => { if (status instanceof Error) throw status; return { status, body }; });
const addressSays = (status, message) => network(() => { if (status instanceof Error) throw status; return { status, body: { message } }; }); // Discord's
const discordSays = (options, limits) => ({ sendTest: (name, env) => sendTest(name, env, { loadDiscord: fakeDiscord(options).load, ...limits }) });
// Someone who has not typed npm ci has no discord.js. The error is the one Node itself gives.
const notInstalled = { sendTest: (name, env) => sendTest(name, env, { loadDiscord: () => import('a-package-that-is-not-there') }) };

test('each failure people will meet is said in plain words', async () => {
  const noTelegram = /No answer from Telegram — check the internet connection\./;
  const noDiscord = /No answer from Discord — check the internet connection\./;
  const running = 'Conflict: terminated by other getUpdates request; make sure that only one bot instance is running';
  const elsewhere = "Conflict: can't use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first";
  const noSlack = /No answer from Slack — check the internet connection\./;
  const allWell = [await steps(['o', '1,2,3,4', ...TELEGRAM, ...SLACK, ...DISCORD, ...NTFY]), await steps(['o', '3', ...QUICK_DISCORD])].map(run => run.words).join();
  for (const [number, answers, service, words] of [
    ['1', [TOKEN], telegramSays({ me: 'Unauthorized' }), /Telegram refused the token/],
    ['1', [TOKEN], telegramSays({ me: 'Not Found' }), /Telegram refused the token/],
    ['1', [TOKEN], telegramSays({ me: NO_NETWORK }), noTelegram],
    ['1', [TOKEN], telegramSays({ updates: 'Unauthorized' }), /Telegram refused the token/],
    ['1', [TOKEN], telegramSays({ updates: running }), /close the bot first/],
    ['1', [TOKEN], telegramSays({ updates: elsewhere }), /Another program is using this bot/],
    ['1', [TOKEN], telegramSays({ updates: NO_NETWORK }), noTelegram],
    ['1', [TOKEN], telegramSays({ updates: NO_ANSWER_IN_TIME }), noTelegram],
    ['1', TELEGRAM, telegramSays({ sent: 'Unauthorized' }), /Telegram refused the token/],
    ['1', TELEGRAM, telegramSays({ sent: 'Bad Request: chat not found' }), /Telegram does not let your bot write to you/],
    ['1', TELEGRAM, telegramSays({ sent: 'Forbidden: bot was blocked by the user' }), /Telegram does not let your bot write to you/],
    ['1', TELEGRAM, telegramSays({ sent: NO_NETWORK }), noTelegram],
    ['2', SLACK, slackSays(404, 'no_service'), /Slack doesn't recognize this address/],
    ['2', SLACK, slackSays(403, 'invalid_token'), /Slack doesn't recognize this address/],
    ['2', SLACK, slackSays(403, 'action_prohibited'), /Slack doesn't allow your app to post in this channel/],
    ['2', SLACK, slackSays(403, 'posting_to_general_channel_denied'), /Slack doesn't allow your app to post in this channel/],
    ['2', SLACK, slackSays(410, 'channel_is_archived'), /The channel for this address has been deleted or archived/],
    ['2', SLACK, slackSays(404, 'channel_not_found'), /The channel for this address has been deleted or archived/],
    ['2', SLACK, slackSays(429, 'rate_limited'), /Slack has asked the bot to wait a moment/],
    ['2', SLACK, slackSays(200, '<!doctype html><title>Welcome to our hotel</title>'), noSlack],
    ['2', SLACK, slackSays(NO_NETWORK), noSlack],
    ['2', SLACK, slackSays(NO_ANSWER_IN_TIME), noSlack],
    ['3', QUICK_DISCORD, addressSays(404, 'Unknown Webhook'), /Discord doesn't recognize this address/],
    ['3', QUICK_DISCORD, addressSays(401, 'Invalid Webhook Token'), /Discord doesn't recognize this address/],
    ['3', QUICK_DISCORD, addressSays(429, 'You are being rate limited.'), /Discord has asked the bot to wait a moment/],
    ['3', QUICK_DISCORD, addressSays(NO_NETWORK), noDiscord],
    ['3', DISCORD, discordSays({ fails: { login: new Error('An invalid token was provided.') } }), /Discord refused the token/],
    ['3', DISCORD, discordSays({ fails: { login: new Error('getaddrinfo ENOTFOUND discord.com') } }), noDiscord],
    ['3', DISCORD, { sendTest: async () => ({ ok: false, error: 'Discord did not connect within 20 s' }) }, noDiscord],
    ['3', DISCORD, discordSays({ silent: ['fetch'] }, { testTimeoutMs: 5 }), noDiscord],
    ['3', DISCORD, notInstalled, /not installed yet\. Stop here with Ctrl\+C, type npm ci, and [^]* start the setup again/],
    ['3', DISCORD, discordSays({ fails: { fetch: new Error('Missing Access') } }), /Your bot is not on your server yet[^]*discord\.com\/oauth2/],
    ['3', DISCORD, discordSays({ fails: { fetch: new Error('Unknown Channel') } }), /Discord does not know this channel/],
    ['3', DISCORD, discordSays({ fails: { send: new Error('Missing Permissions') } }), /may not write in this channel/],
    ['3', DISCORD, discordSays({ sendable: false }), /only write in a text channel/],
    ['4', ['', ''], ntfySays(NO_NETWORK), /No answer from ntfy\.sh — check the internet connection\./],
    ['4', ['', ''], ntfySays(NO_ANSWER_IN_TIME), /No answer from ntfy\.sh — check the internet connection\./],
    ['4', [OWN_SERVER, ''], ntfySays(NO_NETWORK), /No answer from ntfy\.example\.com — check the internet connection and the address/],
    ['4', ['', ''], ntfySays(403, 'forbidden'), /ntfy\.sh refused this topic/],
    ['4', [OWN_SERVER, ''], ntfySays(401, 'unauthorized'), /ntfy\.example\.com refused this topic/],
  ]) {
    const run = await steps(['o', number, ...answers, 's', ...LEFT_AGAIN], service);
    assert.equal(run.times(FAILED), 1);
    assert.match(run.words, words);
    assert.doesNotMatch(allWell, words, 'words that only a failure brings');
    assert.doesNotMatch(run.words, /did not work|getUpdates|webhook is active|fetch failed|aborted|ENOTFOUND|answered \d|no answer in|Cannot find|\d{3}:|_(service|found|prohibited|denied|token|archived|limited)|Unknown W|Invalid W/, `${words}, and no more`);
  }
});

// The address of every request to Telegram holds the token, and an error's text can name that address. steps() looks for the
// token on every screen.
test('what the wizard does not know is shown as the service said it, without the token', async () => {
  const failing = error => [{ telegramChatIds: async () => { throw new Error(error); } }, { sendTest: async () => ({ ok: false, error }) }, { telegramBotName: async () => { throw new Error(error); } }];
  for (const token of [TOKEN, encodeURIComponent(TOKEN)]) {
    for (const what of ['Something strange\nhappened', 'fetch failed', 'Unauthorized', 'Conflict', 'chat not found']) {
      const [lookup, sending, asking] = failing(`${what} at https://api.telegram.org/bot${token}/`);
      for (const [answers, service] of [[[TOKEN], asking], [[TOKEN], lookup], [TELEGRAM, sending]]) {
        const run = await steps(['', ...answers, 's', ...LEFT_AGAIN], service);
        const shown = /Telegram said: Something strange happened at https:\/\/api\.telegram\.org\/bot/.test(run.said);
        assert.equal(shown, what.startsWith('Something'), what);
      }
    }
  }
  // Of an address that anyone can post to, it is the end that is secret, and steps() looks for that too.
  for (const [url, answers, label] of [[SLACK_URL, ['2', ...SLACK], 'Slack'], [DISCORD_URL, ['3', ...QUICK_DISCORD], 'Discord']]) {
    const [, sending] = failing(`${label} answered 500: ${url} and /${url.split('/').at(-1)} are odd`);
    const run = await steps(['o', ...answers, 's', ...LEFT_AGAIN], sending);
    assert.match(run.said, new RegExp(`${label} said: 500: \\(your address\\) and /\\(your address\\) are odd`));
  }
  // A refusal by something in between, such as a company's firewall, says nothing about the address.
  for (const [answers, service, label] of [[['2', ...SLACK], slackSays(403, '<html>Blocked</html>'), 'Slack'], [['3', ...QUICK_DISCORD], addressSays(403, 'Forbidden'), 'Discord']]) {
    const run = await steps(['o', ...answers, 's', ...LEFT_AGAIN], service);
    assert.match(run.said, new RegExp(`${label} said: 403: `));
    assert.doesNotMatch(run.words, /recognize this address/);
  }
  const [, odd] = failing(`Odd: ${DISCORD_TOKEN}`);
  assert.match((await steps(['o', '3', ...DISCORD, 's', ...LEFT_AGAIN], odd)).said, /Discord said: Odd: /);
  const ntfy = await steps(['o', '4', '', '', 's', ...LEFT_AGAIN], ntfySays(507, 'insufficient storage'));
  assert.match(ntfy.said, /ntfy\.sh said: 507: insufficient storage/);
  // A token that is kept is one too, also one that an address writes in its own way. An odd one must not garble the words.
  for (const kept of [SET.telegram.TELEGRAM_BOT_TOKEN, '555555555:', '555555555:with a "note" after it', '555555555:clé-secrète']) {
    const env = { ...SET.telegram, TELEGRAM_BOT_TOKEN: kept };
    for (const shown of [kept, new URL(`https://api.telegram.org/bot${kept}`).pathname]) {
      const run = await steps(['no', '', '', 's', '', '', 's'], { env, ...failing(`Odd: ${shown}`)[1] });
      assert.match(run.said, /Telegram said: Odd: /);
      assert.doesNotMatch(run.screen, /note|secr/);
    }
  }
});

// Piped answers rely on this order (npm run setup < answers).
test('the questions come in one order', async () => {
  const run = await steps(['o', '1,2,3,4', ...TELEGRAM, ...SLACK, ...DISCORD, ...NTFY]);
  assert.deepEqual(run.asked.map(q => q.split('\n').at(-1)), [
    'Type o to see all the apps, or s to do this later.', 'Which apps should alerts go to? (numbers, separated by commas)',
    'Paste the token here:', YOU,
    'Paste the address here:',
    WHICH_WAY, 'Paste the token here:', 'Paste the Application ID here:', 'Paste the channel ID here:', 'Paste your user ID here:',
    'Which ntfy server should the alerts go through?', `${SUBSCRIBED}.`, ARRIVED,
  ]);
});

test('the end of the input ends the steps, and nothing is made of it', async () => {
  const answers = ['no', 'o', '1,2,3,4', 'no', ...TELEGRAM, ...SLACK, ...DISCORD, ...NTFY];
  for (let n = 0; n < answers.length; n++) {
    const p = person(answers.slice(0, n));
    await assert.rejects(channelSteps({ ask: p.ask, say: p.say, env: SET.telegram, api: fakes }), { message: 'closed' });
    assert.equal(p.asked.length, n + 1, 'no question comes after the end');
    assert.doesNotMatch(p.screen.join('\n'), /closed|did not work|left out/, `after ${n} answers`);
  }
});

test('the wizard writes what the steps answer with, and names the apps that will be on', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-apps-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const envFile = path.join(dir, '.env');
  const wizard = async answers => {
    const p = person(answers);
    const { wrote } = await runSetup({ ask: p.ask, say: p.say, envFile, dataDir: path.join(dir, 'data'), systemZone: 'America/New_York',
      platform: 'darwin', channelSteps: io => channelSteps({ ...io, api: { ...fakes, newNtfyTopic: () => SET.ntfy.NTFY_TOPIC } }) });
    assert.deepEqual([wrote, p.left], [true, []]);
    return { screen: p.screen.join('\n'), env: fs.readFileSync(envFile, 'utf8') };
  };
  const first = await wizard(['', '', '', ...TELEGRAM, 'yes']);
  assert.equal(first.env, `TELEGRAM_BOT_TOKEN=${TOKEN}\nTELEGRAM_CHAT_ID=123\n`);
  assert.match(first.screen, /Alert apps: Telegram$/m);
  const second = await wizard(['', '', 'no', 'o', '4', OWN_SERVER, '', 'yes', 'yes']);
  assert.equal(second.env, `TELEGRAM_BOT_TOKEN=\nTELEGRAM_CHAT_ID=\nNTFY_TOPIC=${SET.ntfy.NTFY_TOPIC}\nNTFY_SERVER=${OWN_SERVER}\n`);
  assert.match(second.screen, /Alert apps: ntfy$/m);
  const third = await wizard(['', '', '', 'yes']);
  assert.equal(third.env, second.env);
  assert.match(third.screen, /Alert apps: ntfy$/m);
});

// The last test of the file: it reads every line that the runs above put on the screen, and those of one of its own for when
// it runs alone. A line wider than a Terminal window breaks in the middle of a word. A link or an odd error may be longer.
test('no line is wider than a Terminal window', async () => {
  await steps(['o', '1,2,3,4', ...TELEGRAM, ...SLACK, ...DISCORD, ...NTFY]);
  await steps(['o', '3', ...QUICK_DISCORD]);
  const wide = everyLine.filter(line => line.length > 80 && !/https:\/\/\S{40}| said: /.test(line));
  assert.deepEqual([...new Set(wide)], []);
});
