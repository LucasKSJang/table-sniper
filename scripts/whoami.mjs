// Prints the chat ids that have messaged the bot, so TELEGRAM_CHAT_ID can be filled in .env.
import { loadSettings } from '../src/env.mjs';
import { telegramChatIds } from '../src/channels/telegram.mjs';
import { oneLine } from '../src/setup-channels.mjs';

const env = loadSettings();
if (!env.TELEGRAM_BOT_TOKEN) {
  console.error('TELEGRAM_BOT_TOKEN is missing in .env');
  process.exit(1);
}
let chats;
try {
  chats = await telegramChatIds(env.TELEGRAM_BOT_TOKEN);
} catch (err) {
  console.error('Telegram said:', err.message);
  process.exit(1);
}
if (!chats.length) console.log('No messages yet. Send /start to your bot in Telegram, then run this again.');
for (const { id, name } of chats) console.log(`TELEGRAM_CHAT_ID=${id}   (${oneLine(name)})`);
