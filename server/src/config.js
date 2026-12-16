import 'dotenv/config';

// All secrets come from the environment. Nothing sensitive is hard-coded.
const env = process.env;

export const config = {
  port: Number(env.PORT) || 4000,
  production: env.NODE_ENV === 'production',
  tz: env.APP_TZ || 'Asia/Phnom_Penh',
  // Shared access code the web app sends as "Authorization: Bearer <code>".
  appToken: env.APP_TOKEN || '',
  // Separate token for SMS-forwarder apps and shortcuts that POST alerts in.
  ingestToken: env.INGEST_TOKEN || '',
  corsOrigin: env.CORS_ORIGIN || '',
  // SQLite file. Relative paths are from the server folder. Back up by copying this file.
  dbPath: env.DB_PATH || 'data/money.db',
  telegram: {
    token: env.TELEGRAM_BOT_TOKEN || '',
    // Comma-separated chat ids allowed to talk to the bot. The first one gets the daily summary.
    chatIds: (env.TELEGRAM_CHAT_ID || '').split(',').map((s) => s.trim()).filter(Boolean),
    // "polling" (default, no public URL needed), "webhook", or "off".
    mode: env.TELEGRAM_MODE || 'polling',
    webhookSecret: env.TELEGRAM_WEBHOOK_SECRET || '',
  },
};

export function checkConfig(cfg = config) {
  const problems = [];
  if (cfg.production && !cfg.appToken) problems.push('APP_TOKEN must be set in production.');
  if (cfg.appToken && cfg.appToken.length < 12) problems.push('APP_TOKEN should be at least 12 characters.');
  if (cfg.telegram.mode === 'webhook' && !cfg.telegram.webhookSecret) problems.push('TELEGRAM_WEBHOOK_SECRET is required in webhook mode.');
  return problems;
}
