import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, checkConfig } from './config.js';
import { connect } from './db.js';
import { createRepo } from './repo.js';
import { createApp } from './app.js';
import { TelegramBot, DEFAULT_LIMITS } from './telegram.js';
import { createScheduler } from './scheduler.js';

const problems = checkConfig();
if (problems.length) {
  console.error('Configuration problems:\n- ' + problems.join('\n- '));
  if (config.production) process.exit(1);
}
if (!config.appToken) console.warn('APP_TOKEN is not set: the API is open to anyone who can reach it. Fine for local testing only.');

const db = connect(config.dbPath);
const repo = createRepo(db);

const bot = config.telegram.token && config.telegram.mode !== 'off'
  ? new TelegramBot({ token: config.telegram.token, chatIds: config.telegram.chatIds, tz: config.tz, repo, limits: DEFAULT_LIMITS })
  : null;
const scheduler = createScheduler({ repo, bot, tz: config.tz });

const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
const app = createApp({ repo, config, bot, scheduler, webDist });
const server = app.listen(config.port, () => {
  console.log(`Money tracker API on http://localhost:${config.port} (time zone ${config.tz}, data in ${config.dbPath})`);
  scheduler.start();
  if (bot && config.telegram.mode === 'polling') bot.startPolling();
  if (!bot) console.log('Telegram is off (no TELEGRAM_BOT_TOKEN).');
  else if (!bot.connected) console.log('Telegram bot is on, but TELEGRAM_CHAT_ID is not set. Send /start to the bot to get your chat id.');
});

const shutdown = () => { scheduler.stop(); bot?.stop(); server.close(() => { db.close(); process.exit(0); }); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
