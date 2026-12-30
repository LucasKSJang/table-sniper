// The setup wizard's part about the alert apps (runSetup in setup.mjs calls channelSteps). It leads with Telegram, the one app
// in which everything works from the phone, names what is quicker for people who have Slack, Discord or Android, and lists all four
// for those who ask. Each app is set up step by step and proves itself with a test message. No token and no address that anyone
// can post to is ever shown: not in a question, a suggestion or an error.
import { randomInt } from 'node:crypto';
import { discordInviteUrl } from './channels/discord.mjs';
import { CHANNEL_ENV_KEYS, DISCORD_TEST_S, channelConfig, sendTest } from './channels/index.mjs';
import { newNtfyTopic } from './channels/ntfy.mjs';
import { telegramBotName, telegramChatIds } from './channels/telegram.mjs';
import { discordAddress, slackAddress } from './channels/webhook.mjs';
import { CHANNEL_LABELS, hostFor } from './messages.mjs';
import { askText, askYesNo, numbersIn } from './setup.mjs';

const NAMES = Object.keys(CHANNEL_LABELS); // in the order of LIST
const NTFY_SH = 'https://ntfy.sh';

// Many people look for WhatsApp first. Meta gives its way in to businesses only, and the "Agents" that let a person connect a program of
// their own from September 2026 on took no new ones by the middle of December (https://faq.whatsapp.com/1050934623978152).
const TELEGRAM_FIRST = [
  '',
  "Alerts go to your phone through Telegram. It's free, it works on iPhone and",
  'Android, and you can answer the bot there with one tap. WhatsApp, iMessage and',
  "text messages can't be used.",
].join('\n');

// ntfy is no advice for an iPhone (NTFY_SH_ONLY).
const QUESTION = [
  'Press Enter to set up Telegram. If you already use Slack or Discord, you can',
  'type slack or discord instead. On an Android phone, you can also type ntfy,',
  "which is the quickest to set up and doesn't need an account.",
  'Type o to see all the apps, or s to do this later.',
].join('\n');

const WHATSAPP = "WhatsApp only lets businesses send messages through a program, so the bot can't\nuse it.";
const TEXTS = "The bot can't send iMessages, text messages or emails.";

const LIST = [
  '1. Telegram: alerts with buttons, free.',
  '2. Slack: alerts without buttons, for people who already use Slack.',
  '3. Discord: alerts with or without buttons, for people who already use Discord.',
  "4. ntfy: alerts without buttons. It's the quickest to set up and needs no",
  '   account, but on an iPhone its alerts can come late or not at all.',
].join('\n');

// Only a bot of the person's own has buttons: the one in Telegram, or one they make in Discord.
const NO_BUTTONS = [
  '',
  'Your alerts have no buttons. You tap a link and book the table yourself. Every',
  'restaurant starts out that way ("Links only"). If you ever let the bot hold a',
  'table for you, you answer it on the dashboard, at this computer.',
].join('\n');

// With no app the bot prints its alerts, and it lets go of a hold that it can ask nobody about (machine.mjs, approval_unsent).
// installed: whether a line pasted into the terminal installed the bot. Someone who got it with Git has none.
const noApp = installed => [
  '',
  'You have no alert app now. The bot then shows its alerts only in its own window',
  'and lets go of any table it holds. So keep your restaurants on "Links only", the',
  ...(installed ? [
    'mode they start in, until you add an app. To add one, paste the line that',
    'installed the bot again, and type yes when it offers you the setup questions.',
  ] : ['mode they start in, until you add an app. To add one, type npm run setup.']),
].join('\n');

const allOf = new Intl.ListFormat('en-GB', { type: 'conjunction' });
const labels = names => allOf.format(names.map(name => CHANNEL_LABELS[name]));

// The apps that these settings turn on.
const appsOn = env => {
  const config = channelConfig(env);
  return NAMES.filter(name => config[name]);
};

// How the person leaves an app's steps before their end: out of the app, or back to its first question.
const SKIP = new Error('this app is left out');
const RESTART = new Error('this app is asked about again');

// The wizard's prompt while an app is set up: an s leaves the app out, whatever the question is.
const withSkip = ({ ask, say }) => ({ say, ask: async (question, options) => {
  const answer = await ask(question, options);
  if (/^s$/i.test(answer)) throw SKIP;
  return answer;
} });

// Does something that a service can refuse, and again as long as the person wants to. work answers with what went wrong, in
// plain words, or with nothing when it went well.
async function attempt(io, work) {
  for (;;) {
    const wrong = await work();
    if (!wrong) return;
    io.say(wrong);
    const next = await askText(io, 'Try again, re-enter, or skip this app?', {
      choices: ['t', 'r', 's'], check: a => (/^[tr]$/i.test(a) ? null : 'Please type t, r or s.'),
    });
    if (/r/i.test(next)) throw RESTART;
  }
}

// What comes from outside, on one line, without the control characters that a terminal would obey and without the signs that
// nobody sees. One of those turns the rest of its line around, so that a stranger's name reads like another.
export const oneLine = text => String(text).replace(/\p{Cf}/gu, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();

// The address of each request to Telegram holds the token, and an error's text can name that address. The half after the
// colon is the secret one, and it reads the same when an address writes the colon as %3A. An address also writes a space,
// a quote or an accent in its own way. Of an address that anyone can post to, the secret is what follows the last slash.
const without = (text, secret = '', shown) => [secret, secret.split(/[:/]/).at(-1)].flatMap(part => [part, encodeURI(part)]).filter(Boolean)
  .reduce((t, part) => t.replaceAll(part, shown), text);
const withoutToken = (text, token) => without(text, token, '(your token)');

// The errors of a request or a connection that got no answer, or one from something in between.
const NO_ANSWER = new RegExp(['fetch failed', 'abort', '[Tt]imeout', 'timed out', 'terminated', 'did not connect', 'no answer', 'not valid JSON',
  'ENOTFOUND', 'EAI_AGAIN', 'ECONN', 'ENET', 'EHOST', 'ETIMEDOUT', 'socket'].join('|'));

// What went wrong with an app, in plain words. What is not known here is shown as the service said it.
function inWords(name, given, error, host) {
  const said = without(withoutToken(oneLine(error), given.token), given.url, '(your address)').replace(/^(telegram \w+ failed:|(Slack|Discord|ntfy) answered) /, '');
  const who = name === 'ntfy' ? hostOf(given.server) : CHANNEL_LABELS[name];
  const known = APPS[name].explain(said, given, host);
  if (known) return known.join('\n');
  return NO_ANSWER.test(said) ? `No answer from ${who} — check the internet connection.` : `That did not work. ${who} said: ${said}`;
}

// What a person pastes can have other words around it: a sentence of @BotFather's, the name of a setting, quotes.
const telegramToken = a => a.match(/\d{3,}:[\w-]{3,}/)?.[0];
// Three parts with dots between them. One long word of another shape will do too, and Discord says whether it knows it. But
// a number is one of the IDs.
const discordToken = a => a.match(/[\w-]{20,}\.[\w-]{5,}\.[\w-]{20,}/)?.[0] ?? a.trim().match(/^(?!\d+$)[\w.-]{20,}$/)?.[0];
// The last one: in the link to a channel, its server's ID comes first.
const discordId = a => a.match(/(?<!\d)\d{17,20}(?!\d)/g)?.at(-1);
// A server's address without what follows it, such as a topic.
const serverIn = a => {
  const url = URL.parse(a);
  return url && /^https?:$/.test(url.protocol) ? url.origin : undefined;
};
// What a server is called on the screen: never its whole address, which can have a name and a password in it.
const hostOf = server => URL.parse(server)?.host || 'the ntfy server';

// what: a token or an address, which is as secret. had: the one given before, in .env or in this run. Enter keeps it, and the question
// says so without showing it.
async function askSecret(io, what, had, find, refusal) {
  const question = had ? `Paste the ${what} here, or press Enter to keep the one from before:` : `Paste the ${what} here:`;
  const answer = await askText(io, question, { check: a => (find(a) || (had && !a) ? null : refusal.join('\n')) });
  return find(answer) ?? had;
}

// others: the IDs given before this one. The same one again is a copy that went wrong. No test message would show that for
// the user's own ID, and then nobody could answer an alert.
async function askId(io, question, had, others) {
  const answer = await askText(io, question, { defaultValue: had, check: a => {
    const id = discordId(a);
    if (!id) return "That isn't an ID. An ID is a number of 17 to 20 digits.";
    return others.includes(id) ? 'You gave that number already. This ID is a different one.' : null;
  } });
  return discordId(answer);
}

// A username for the new bot that nobody is likely to have: Telegram refuses one that is taken. Without the letters and digits that
// look alike, since some people type it.
const freeUsername = () => `tables_${Array.from({ length: 6 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[randomInt(31)]).join('')}_bot`;

// What tells the chats apart, because two different names can look the same: the last thing each of them wrote, cut so that it
// stays on its line. That can be the token, sent to the bot instead of pasted here.
function lastMessage({ text }, token) {
  const signs = [...withoutToken(oneLine(text ?? ''), token)];
  return signs.length ? `, last message: "${signs.slice(0, 30).join('')}${signs.length > 30 ? '…' : ''}"` : ', last message without text';
}

// A name of signs that nobody sees is none: spaces, signs that only control others, letters without a shape, and an empty braille cell.
const NAMELESS = /^[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]*$/u;
const nameOf = ({ name }) => (NAMELESS.test(name) ? 'someone without a name' : oneLine(name));

// The chat that the alerts go to: that of the person at the prompt, and never that of a stranger who wrote to the bot first. So Enter
// alone takes nobody's. A group, which has a negative ID, will not do: the bot takes taps only in its owner's own chat (toUpdate in
// telegram.mjs).
async function askChat(io, given, { env, api, host }) {
  // The link in @BotFather's reply opens the chat in Telegram itself, also in a browser. One on this screen would open a page of
  // Telegram's that needs the app.
  const askToWrite = async why => {
    io.say(['', ...why, "Open the chat with your bot. The link to it is in @BotFather's reply:", `   t.me/${given.username}`,
      `If you can't find it, search Telegram for @${given.username}.`].join('\n'));
    await askText(io, 'Press "Start" there or send any message. Then press Enter here.');
  };
  // A running bot reads each message at once, and then Telegram has none left for setup.
  const running = given.token === env.TELEGRAM_BOT_TOKEN;
  if (running) await askToWrite([`If table-sniper is running, close its ${host.window} first. It would take your`, 'message.']);
  for (;;) {
    let chats = [];
    await attempt(io, async () => {
      try {
        chats = (await api.telegramChatIds(given.token)).filter(chat => !chat.id.startsWith('-'));
      } catch (err) {
        return inWords('telegram', given, err.message, host);
      }
    });
    if (!chats.length) {
      await askToWrite(!running ? ['No message from you has arrived yet.']
        : ['No message has arrived. If table-sniper is still running, it has taken it.', `Close its ${host.window} first.`]);
    } else if (chats.length === 1) {
      const [chat] = chats;
      io.say(`\nYour bot has a message from ${nameOf(chat)}${NAMELESS.test(chat.name) ? lastMessage(chat, given.token) : ''}.`);
      if (await askYesNo(io, 'Is that you?')) return chat.id;
      await askToWrite(['Then someone else has written to your bot. It needs a message from you too.']);
    } else {
      const names = chats.map(chat => oneLine(chat.name).toLowerCase());
      const called = name => chats.filter((_, i) => names[i] === name.toLowerCase());
      io.say(['', 'Your bot has messages from more than one person:',
        ...chats.map((chat, i) => `${i + 1}. ${nameOf(chat)}${lastMessage(chat, given.token)}`),
        'If you are not among them, write to your bot and press Enter.',
        'If two of them could be you, write something new to your bot and press Enter.'].join('\n'));
      // A name counts only when one chat has it. "me" is nobody's: a stranger can call themselves that too.
      const chosen = a => chats[Number(a) - 1] ?? (called(a).length > 1 || /^(me|myself|i)$/i.test(a) ? undefined : called(a)[0]);
      const answer = await askText(io, 'Which one are you?', {
        check: a => (!a || chosen(a) ? null : 'Please type the number in front of your name, such as 1.'),
      });
      if (answer) return chosen(answer).id;
    }
  }
}

// What the ntfy app on the phone must have. It uses ntfy.sh by itself.
const topicLines = ({ topic, server }) => [`   ${topic}`,
  ...(serverIn(server) === NTFY_SH ? [] : [`   Turn on "Use another server" there, and enter ${serverIn(server)}`])];

// A phone gets the messages of ntfy.sh through Google's service, which has let many of them go around the full hour since November 2026
// (https://github.com/binwiederhier/ntfy/issues/2249). With "Instant delivery" an Android phone has a line of its own to the server.
const NTFY_SH_ONLY = [
  'On Android, turn on "Instant delivery" for this topic too, or alerts can come',
  'late. On an iPhone, alerts through ntfy.sh can be late or missing around the top',
  'of the hour, when many restaurants release their tables. Telegram is more',
  'reliable there.',
];

// The first lines of an app's steps. again: something is there from before that Enter keeps, and the steps are short.
const opening = (label, again) => (again
  ? ['', `Setting up ${label} again. Enter keeps what is there from before, and s leaves`, `${label} out.`]
  : ['', `Setting up ${label}. To leave it out, type s at any question.`]);

// Either service can ask for a pause (HTTP 429).
const askedToWait = label => [`${label} has asked the bot to wait a moment. Give it a minute, then type t.`];

// Settings that another choice takes the place of.
const emptied = (env, keys) => Object.fromEntries(keys.filter(key => env[key]).map(key => [key, '']));

// Discord can be connected in two ways. The quick one is an address, as with Slack. The other one is a bot of the person's own, and only
// that has buttons. given.way: the one chosen in this run. Until then it is the one that the settings have.
const wayOf = ({ way, token }) => way ?? (token ? 'bot' : 'address');

async function askWay(io, had) {
  io.say(['', 'You can connect Discord in two ways.',
    "1. For a quick setup, copy one address from Discord. Your alerts won't have",
    '   buttons.',
    '2. To get alerts with buttons, create your own bot in ten steps. You can then',
    '   answer the bot and pause it from your phone.'].join('\n'));
  const answer = await askText(io, 'Which way would you like?', { choices: ['1', '2'], defaultValue: had === 'bot' ? '2' : '1',
    check: a => (/^[12]$/.test(a) ? null : 'Please type 1 or 2.') });
  return answer === '2' ? 'bot' : 'address';
}

const DISCORD_WAYS = {
  address: {
    async ask(io, given) {
      const again = Boolean(given.url);
      io.say((again ? [
        'To find the address, open the settings of your server, choose "Integrations" and',
        'then "Webhooks". Open the webhook and press "Copy Webhook URL".',
      ] : [
        '1. Install the Discord app on your phone to receive the alerts. Open Discord on',
        '   this computer too, in its app or at https://discord.com/app.',
        '2. To create a server for yourself, press + at the end of your list of servers',
        '   and then "Create My Own".',
        '3. Click the name of the server at the top, choose "Server Settings" and then',
        '   "Integrations", and press "Create Webhook".',
        '4. Open the new webhook in the list and press "Copy Webhook URL". Keep this',
        '   address to yourself, because anyone who has it can post in your channel.',
      ]).join('\n'));
      given.url = await askSecret(io, 'address', given.url, discordAddress, [
        "That isn't the right address. The one from Discord starts with",
        'https://discord.com/api/webhooks/. Press "Copy Webhook URL" to copy it.',
      ]);
    },
    keys: ({ url }, env) => ({ DISCORD_WEBHOOK_URL: url, ...emptied(env, ['DISCORD_BOT_TOKEN', 'DISCORD_CHANNEL_ID', 'DISCORD_OWNER_ID']) }),
    explain(said) {
      if (/^40[14]\b|unknown webhook|invalid webhook token/i.test(said)) {
        return ['Discord doesn\'t recognize this address. Press "Copy Webhook URL" to copy it',
          'again. Then type r and paste it.'];
      }
      if (/^429\b/.test(said)) return askedToWait('Discord');
    },
  },

  bot: {
    async ask(io, given, { api }) {
      const again = Boolean(given.token);
      io.say((again ? [
        'Keep the token unless Discord refused it: a new one ends the one you have.',
        'The Application ID is on the "General Information" page of',
        'https://discord.com/developers/applications.',
        'If your bot is gone, press "New Application" there. Its "Bot" page has a token.',
      ] : [
        'Your alerts will come from a bot of your own, in a server that is only for you.',
        '1. Install the Discord app on your phone, where the alerts will reach you. Open',
        '   Discord on this computer too, in its app or at https://discord.com/app: some',
        '   steps need a right-click.',
        '2. Open https://discord.com/developers/applications in your browser and log in.',
        '3. Press "New Application" and give it a name, such as Table alerts.',
        '4. Open the "Bot" page on the left, press "Reset Token" and confirm. Discord',
        '   shows the token only this once: copy it. Whoever has it can use your bot, so',
        '   keep it to yourself.',
      ]).join('\n'));
      given.token = await askSecret(io, 'token', given.token, discordToken,
        ['That isn\'t a token. On the "Bot" page, press "Reset Token" and then "Copy".']);
      if (!again) io.say('\n5. Open the "General Information" page on the left and copy the Application ID.');
      given.applicationId = await askId(io, 'Paste the Application ID here:', given.applicationId, []);
      given.invite = api.discordInviteUrl(given.applicationId);
      io.say(['', ...(again ? [
        'With this link your bot joins a server:',
        `   ${given.invite}`,
        'With "Developer Mode" on, a right-click on a channel or on your own name lets',
        'you copy its ID.',
      ] : [
        '6. In Discord itself, make a server for yourself: press + at the end of your',
        '   list of servers, then "Create My Own".',
        '7. Open this link in your browser, choose that server and press "Authorize".',
        '   Your bot then joins it:',
        `   ${given.invite}`,
        '8. In Discord\'s settings (the gear next to your name), open "Advanced" and turn',
        '   on "Developer Mode". It lets you copy the next two IDs.',
        '9. Right-click the channel that the alerts should go to, such as general, and',
        '   press "Copy Channel ID".',
      ])].join('\n'));
      given.channelId = await askId(io, 'Paste the channel ID here:', given.channelId, [given.applicationId]);
      if (!again) {
        io.say(['', '10. Right-click your own name in the list of members and press "Copy User ID".',
          '    Only the person with this ID can answer the alerts.'].join('\n'));
      }
      given.ownerId = await askId(io, 'Paste your user ID here:', given.ownerId, [given.applicationId, given.channelId]);
    },
    keys: ({ token, channelId, ownerId }, env) => ({
      DISCORD_BOT_TOKEN: token, DISCORD_CHANNEL_ID: channelId, DISCORD_OWNER_ID: ownerId, ...emptied(env, ['DISCORD_WEBHOOK_URL']),
    }),
    explain(said, { invite }) {
      if (/cannot find (package|module)/i.test(said)) { // discord.js: the only package the wizard itself needs
        return ['The part of the bot that talks to Discord is not installed yet. Stop here with',
          'Ctrl+C, type npm ci, and when that is done start the setup again. You can',
          'paste the same token then.'];
      }
      if (/invalid token|unauthorized|authentication failed/i.test(said)) {
        return ['Discord refused the token. On the "Bot" page, press "Reset Token" and then',
          '"Copy". Then type r and paste the new token.'];
      }
      if (/missing access/i.test(said)) {
        return ['Your bot is not on your server yet, or it may not see this channel.', ...(invite
          ? ['Open this link to let it join, then type t:', `   ${invite}`] : ['Type r to go through the steps again.'])];
      }
      if (/unknown channel/i.test(said)) {
        return ['Discord does not know this channel. Type r and copy the ID of the channel',
          "itself, not the server's."];
      }
      if (/missing permissions/i.test(said)) {
        return ['Your bot may not write in this channel. Let it send messages there and type t,',
          'or type r and choose another channel.'];
      }
      if (/is not a text channel/i.test(said)) {
        return ['Your bot can only write in a text channel, such as general. Type r and copy the',
          'ID of one.'];
      }
    },
  },
};

// Each app. ask puts what its settings are made of into given, where some can be from before. keys: those settings as .env
// has them. explain: the lines that say what a failure means and what to do about it, or nothing for one it does not know. onPhone: what
// else to do so that the alerts ring on the phone.
const APPS = {
  telegram: {
    async ask(io, given, services) {
      const again = Boolean(given.token);
      io.say([...opening('Telegram', again), ...(again ? [
        "The token is in @BotFather's reply.",
        'If your bot is gone, send @BotFather /newbot to make a new one.',
      ] : [
        "You'll get your alerts in a chat of your own, and you set it up now, in five",
        'steps. The account that sends them is free. Telegram calls it a bot because a',
        'program runs it.',
        "1. Install Telegram on your phone and sign up there, if you haven't yet. Then",
        '   open it on this computer too, so that you can copy and paste: in the app, or',
        '   at https://web.telegram.org. Either one shows a code, which you scan with',
        '   Telegram on your phone.',
        '2. Search for @BotFather, open the chat and press "Start". It is Telegram\'s own',
        '   account for making bots, and it has a blue check mark.',
        '3. Send it /newbot. It asks for a name, which can be anything, such as Table',
        '   alerts. Then it asks for a username. That has to end in bot, and nobody else',
        '   may have it yet, so you can take this one:',
        `   ${freeUsername()}`,
        `   To copy it, ${services.host.copy}.`,
        '4. It replies with a token made up of a number, a colon and a long string of',
        '   letters and digits. Copy it. Keep it to yourself, because anyone who has it',
        "   can read and send your bot's messages.",
        '5. In the same reply, click the link that starts with t.me and press "Start" in',
        "   the chat that opens. Your alerts will arrive there. The bot can't message you",
        '   until you do this. Then come back here.',
      ])].join('\n'));
      given.token = await askSecret(io, 'token', given.token, telegramToken, [
        "That isn't a token. A token is a number, a colon and a long string of letters",
        "and digits, all in one piece. It is in @BotFather's reply.",
      ]);
      await attempt(io, async () => {
        try { given.username = await services.api.telegramBotName(given.token); } catch (err) { return inWords('telegram', given, err.message, services.host); }
      });
      given.chatId = await askChat(io, given, services);
    },
    keys: ({ token, chatId }) => ({ TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chatId }),
    explain(said, given, host) {
      if (/unauthorized|^not found$/i.test(said)) {
        return ["Telegram refused the token. Copy it again from @BotFather's reply, all of it,",
          'then type r and paste it.'];
      }
      if (/conflict/i.test(said)) {
        return ['Another program is using this bot. If that is table-sniper, close the bot first',
          `(its ${host.window}), then type t. If not, make a bot for table-sniper alone:`,
          'send @BotFather /newbot, then type r and paste its token.'];
      }
      if (/blocked by the user|chat not found|initiate conversation/i.test(said)) {
        return ['Telegram does not let your bot write to you. Open your chat with it, press',
          '"Start" or "Restart", then type t.'];
      }
    },
  },

  slack: {
    async ask(io, given) {
      const again = Boolean(given.url);
      io.say([...opening('Slack', again), ...(again ? [
        'To find the address, go to https://api.slack.com/apps, open your app and then',
        '"Incoming Webhooks".',
      ] : [
        'Your alerts will come from a small Slack app of your own. It can only post in',
        "the channel you choose. You create it on Slack's website, in five steps.",
        "1. Install Slack on your phone and sign in. If your company doesn't let you add",
        "   apps, or you'd rather keep your alerts out of its workspace, create a free",
        '   workspace of your own at https://slack.com/get-started.',
        '2. On this computer, open https://api.slack.com/apps, sign in and press "Create',
        '   New App". If Slack asks how you want to start, choose "Pick features" or',
        '   "From scratch", whichever appears. Give the app a name, such as Table alerts,',
        '   and choose your workspace.',
        '3. Open "Incoming Webhooks" on the left and turn on "Activate Incoming',
        '   Webhooks".',
        '4. Every alert notifies everyone in the channel you choose. If you share the',
        '   workspace with others, create a private channel for yourself first. Then',
        '   press "Add New Webhook" at the bottom of the page, choose the channel and',
        '   confirm.',
        '5. Slack shows you an address that starts with https://hooks.slack.com/services/',
        '   and ends with a long string of letters and digits. Copy all of it. Keep it to',
        '   yourself, because anyone who has it can post in your channel.',
      ])].join('\n'));
      given.url = await askSecret(io, 'address', given.url, slackAddress, [
        "That isn't the right address. The one from Slack starts with",
        'https://hooks.slack.com/services/ and ends with a long string of letters and',
        'digits.',
      ]);
    },
    keys: ({ url }) => ({ SLACK_WEBHOOK_URL: url }),
    // Slack's own words: https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/
    explain(said) {
      const another = ['Press "Add New Webhook" again and choose another channel. Then type r and paste', 'the new address.'];
      if (/action_prohibited|general_channel_denied/i.test(said)) return ["Slack doesn't allow your app to post in this channel.", ...another];
      if (/channel_(is_archived|not_found)/i.test(said)) return ['The channel for this address has been deleted or archived.', ...another];
      if (/^404\b|no_(service|team|active_hooks)|invalid_token|team_disabled/i.test(said)) {
        return ["Slack doesn't recognize this address. Go back to the \"Incoming Webhooks\" page of",
          'your app and copy all of the address again. Then type r and paste it.'];
      }
      if (/^429\b/.test(said)) return askedToWait('Slack');
    },
    // By default Slack holds the phone's notifications back like this: https://slack.com/help/articles/201355156
    onPhone: [
      'Slack silences your phone while you use Slack on a computer, and for up to ten',
      'minutes afterward. To get every link on your phone right away, open',
      '"Preferences" in Slack on this computer, and then "Notifications". Under "When',
      'I\'m not active on desktop", choose "Immediately, even if I\'m active".',
    ],
  },

  discord: {
    async ask(io, given, services) {
      io.say(opening('Discord', Boolean(given.token || given.url)).join('\n'));
      if (!given.way) {
        given.way = await askWay(io, wayOf(given));
        io.say('');
      }
      await DISCORD_WAYS[given.way].ask(io, given, services);
    },
    keys: (given, env) => DISCORD_WAYS[wayOf(given)].keys(given, env),
    explain: (said, given) => DISCORD_WAYS[wayOf(given)].explain(said, given),
    // Its help pages do not mention this, but people who use it do.
    onPhone: [
      'Discord may delay phone notifications while you use it on a computer. To get',
      'every link sooner, open Discord\'s settings on this computer, choose',
      '"Notifications" and select the shortest timeout for push notifications.',
    ],
  },

  ntfy: {
    async ask(io, given, { env, api }) {
      const again = Boolean(given.topic);
      const suggested = serverIn(given.server ?? '') ?? serverIn(env.NTFY_SERVER ?? '') ?? NTFY_SH;
      io.say([...opening('ntfy', again),
        ...(again ? [] : ['The alerts appear on your phone as notifications. They go through a server.']),
        suggested === NTFY_SH ? `Press Enter for ${NTFY_SH}, a free server, unless you run one of your own.`
          : `Press Enter to keep the server you have, or type ${NTFY_SH} for a free one.`,
      ].join('\n'));
      given.server = serverIn(await askText(io, 'Which ntfy server should the alerts go through?', {
        defaultValue: suggested,
        check: a => (serverIn(a) ? null : `Please type the whole address, such as ${NTFY_SH}.`),
      }));
      given.topic = api.newNtfyTopic();
      io.say([
        '',
        ...(again ? ['Press + in the ntfy app and type this new topic in lowercase, with the hyphens:'] : [
          '1. Install the ntfy app on your phone, from the App Store or Google Play, and',
          '   let it show notifications.',
          '2. Press + in the app and type this topic in lowercase, including the hyphens:',
        ]),
        ...topicLines(given),
        ...(serverIn(given.server) === NTFY_SH ? NTFY_SH_ONLY : []),
        'Keep the topic to yourself: whoever knows it can read your alerts.',
        `${hostOf(given.server)} sees the text of every alert too.`,
      ].join('\n'));
      await askText(io, 'Press Enter once you have subscribed.');
    },
    // Without NTFY_SERVER the bot uses ntfy.sh, so another one in .env is emptied when ntfy.sh takes its place.
    keys({ topic, server }, env) {
      if (server !== NTFY_SH) return { NTFY_TOPIC: topic, NTFY_SERVER: server };
      return { NTFY_TOPIC: topic, ...(env.NTFY_SERVER && env.NTFY_SERVER !== NTFY_SH && { NTFY_SERVER: '' }) };
    },
    explain(said, { server }) {
      if (server.includes('@')) {
        return ['The address of your ntfy server has a name and a password in it, and the bot',
          'cannot use such an address. Type r to enter another one.'];
      }
      if (/^40[013]\b/.test(said)) {
        return [`${hostOf(server)} refused this topic. Type r to get a new one.`,
          'A server that asks for a password cannot be used: the bot has none to give.'];
      }
      if (NO_ANSWER.test(said) && serverIn(server) !== NTFY_SH) {
        return [`No answer from ${hostOf(server)} — check the internet connection and the address.`,
          'To enter another address, type r.'];
      }
    },
  },
};

// Asks for one app's settings and sends a test message with them, until one arrives. Answers with the app's .env keys. had:
// the settings that .env has for it, or null.
async function getWorking(io, name, had, services) {
  const label = CHANNEL_LABELS[name];
  const given = { ...had };
  let keep = false;
  if (had) {
    io.say(`\n${label} is set up already.`);
    keep = await askYesNo(io, 'Keep its settings?', { defaultValue: 'yes' });
  }
  for (;;) {
    try {
      if (!keep) await APPS[name].ask(io, given, services);
      const keys = APPS[name].keys(given, keep ? {} : services.env); // what is kept takes nothing away
      await attempt(io, async () => {
        io.say(`\nSending a test message through ${label}.${keys.DISCORD_BOT_TOKEN ? ` This can take up to ${DISCORD_TEST_S} seconds.` : ''}`);
        const { ok, error } = await services.api.sendTest(name, keys);
        if (!ok) return inWords(name, given, error, services.host);
        // A server takes a message for any topic, so only the person knows whether it reached their phone.
        if (name === 'ntfy' && !await askYesNo(io, 'Did it arrive on your phone?')) {
          return ['', 'Check that the app may show notifications, and that it has exactly this topic:', ...topicLines(given),
            'Then type t to send the test message again.'].join('\n');
        }
      });
      io.say(`The test message has arrived, so ${label} works.`);
      // The others also take a message for a phone that then shows nothing. With ntfy the person has just seen it there.
      if (name !== 'ntfy') io.say(`Let ${label} show notifications on your phone, so that you notice every link.`);
      if (APPS[name].onPhone) io.say(APPS[name].onPhone.join('\n'));
      return keys;
    } catch (err) {
      if (err !== RESTART) throw err;
      keep = false;
    }
  }
}

// The .env keys of an app that works, or null when the person leaves it out.
async function setUp(io, name, services) {
  const had = channelConfig(services.env)[name];
  try {
    return await getWorking(withSkip(io), name, had, services);
  } catch (err) {
    if (err !== SKIP) throw err;
    io.say(had ? `${CHANNEL_LABELS[name]} keeps the settings it had.` : `${CHANNEL_LABELS[name]} is left out.`);
    return null;
  }
}

// The apps an answer names, each once and in the order typed. Null when there is anything else in it, or nothing.
function appsNamed(answer) {
  const names = answer.toLowerCase().split(/[\s,]+/).filter(Boolean);
  return names.length && names.every(name => NAMES.includes(name)) ? [...new Set(names)] : null;
}

// The apps to set up: Telegram alone, those the person names or picks from the list, or none for now. A zero will do for the o it looks
// like. again: whether they have seen this once already.
async function askApps(io, again) {
  io.say(again ? '' : TELEGRAM_FIRST);
  const isLater = a => /^(s|skip|later)$/i.test(a);
  const refusal = (a, hint) => (/whats\s*app/i.test(a) ? WHATSAPP : /i\s*message|\b(sms|texts?)\b|mail/i.test(a) ? TEXTS : hint);
  const answer = await askText(io, QUESTION, {
    check: a => (/^(y|yes|[o0])?$/i.test(a) || isLater(a) || appsNamed(a) ? null : refusal(a, 'Please press Enter, or type o or s.')),
  });
  if (isLater(answer)) return [];
  if (!/^[o0]$/i.test(answer)) return appsNamed(answer) ?? ['telegram'];
  io.say(`\n${LIST}`);
  const picked = a => (numbersIn(a)?.every(n => n >= 1 && n <= NAMES.length) ? numbersIn(a).map(n => NAMES[n - 1]) : appsNamed(a));
  const picks = await askText(io, 'Which apps should alerts go to? (numbers, separated by commas)', {
    check: a => (picked(a) || isLater(a) ? null
      : refusal(a, `Please type numbers from 1 to ${NAMES.length}, separated by commas, such as 1 or 2,3.\nOr type s to do this later.`)),
  });
  return picked(picks) ?? [];
}

// Asks about the alert apps and answers with the .env keys to change: those of each app that passed its test and, emptied,
// those of an app that was on and is not among the ones chosen now. An app that is left out halfway changes nothing. env:
// the settings that are in .env already. installed: as noApp takes it.
export async function channelSteps({ ask, say, env = {}, installed = true, platform = process.platform, api = {} }) {
  const io = { ask, say };
  const services = { env, host: hostFor(platform), api: { sendTest, telegramBotName, telegramChatIds, newNtfyTopic, discordInviteUrl, ...api } };
  const before = appsOn(env);
  if (before.length) {
    say(`\nYour alerts go to ${labels(before)}.`);
    if (await askYesNo(io, 'Keep your alert apps as they are?', { defaultValue: 'yes' })) return {};
    say('\nThe apps you choose now take the place of these. To have more than one, type o.');
  }
  for (const again of [false, true]) {
    if (again) say('\nYou have left out every app you chose. You can choose once more.');
    const chosen = await askApps(io, again);
    if (!chosen.length) break;
    const updates = {};
    for (const name of chosen) Object.assign(updates, await setUp(io, name, services));
    if (!Object.keys(updates).length) continue;
    for (const name of before.filter(n => !chosen.includes(n))) {
      say(`\n${CHANNEL_LABELS[name]} will be switched off, because you did not choose it this time.`);
      for (const key of CHANNEL_ENV_KEYS.filter(k => k.startsWith(`${name.toUpperCase()}_`))) updates[key] = '';
    }
    const config = channelConfig({ ...env, ...updates });
    if (!NAMES.some(name => config[name]?.token)) say(NO_BUTTONS);
    return updates;
  }
  say(before.length ? `\nYour alert apps stay as they were: ${labels(before)}.` : noApp(installed));
  return {};
}
