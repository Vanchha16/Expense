// Minimal Telegram Bot API client: receives alerts (forwarded bank notifications) and sends summaries.
// Only chats listed in TELEGRAM_CHAT_ID are served; everyone else is ignored.

import { ingestAlert } from './alerts.js';
import { buildDailySummary } from './summary.js';
import { localNow } from './time.js';
import { fmt, signed, sums } from './format.js';
import { listLoans, loanLines } from './loans.js';

const HELP = [
  'Forward your ABA or ACLEDA payment alerts here and I will log them.',
  'Anything I cannot read waits in Review in the app.',
  '',
  'Tap a button below, or type a command:',
  '/today – money in and out today',
  '/month – this month so far',
  '/review – alerts waiting for review',
  '/loans – who owes who',
].join('\n');

// Buttons shown under the message box in the owner's chat, so commands are one tap away.
export const BUTTONS = { today: '📅 Today', month: '📆 Month', review: '⏳ Review', loans: '🤝 Loans', help: '❓ Help' };
export const KEYBOARD = {
  keyboard: [[{ text: BUTTONS.today }, { text: BUTTONS.month }], [{ text: BUTTONS.review }, { text: BUTTONS.loans }, { text: BUTTONS.help }]],
  resize_keyboard: true,
  is_persistent: true,
};
// The "/" menu next to the message box.
const MENU = [
  { command: 'today', description: 'Money in and out today' },
  { command: 'month', description: 'This month so far' },
  { command: 'review', description: 'Alerts waiting for review' },
  { command: 'loans', description: 'Who owes who' },
  { command: 'help', description: 'What I can do' },
];

/** The command a message asks for: "/today", "/today@mybot", or a tap on a button ("📅 Today"). */
export function commandOf(text) {
  const slash = text.match(/^\/(\w+)/)?.[1]?.toLowerCase();
  if (slash) return slash;
  return Object.keys(BUTTONS).find((k) => BUTTONS[k] === text) || null;
}

export class TelegramBot {
  constructor({ token, chatIds, tz, repo, fetchImpl = fetch, log = console }) {
    this.token = token;
    this.chatIds = chatIds;
    this.tz = tz;
    this.repo = repo;
    this.fetch = fetchImpl;
    this.log = log;
    this.offset = 0;
    this.running = false;
    this.lastError = null;
  }

  get enabled() { return !!this.token; }
  get connected() { return this.enabled && this.chatIds.length > 0; }

  async api(method, body) {
    const res = await this.fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: this.abort?.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!data.ok) {
      const err = new Error(`Telegram ${method} failed: ${data.description || res.status}`);
      err.status = data.error_code || res.status;
      throw err;
    }
    return data.result;
  }

  async send(text, chatId = this.chatIds[0]) {
    if (!this.enabled || !chatId) throw new Error('Telegram is not set up (TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID)');
    const body = { chat_id: chatId, text, disable_web_page_preview: true };
    // Keep the buttons on every message in an allowed chat.
    if (this.chatIds.includes(String(chatId))) body.reply_markup = KEYBOARD;
    return this.api('sendMessage', body);
  }

  async handleUpdate(update) {
    const msg = update.message || update.channel_post;
    if (!msg || !msg.chat) return;
    const chatId = String(msg.chat.id);
    const text = (msg.text || msg.caption || '').trim();

    if (!this.chatIds.includes(chatId)) {
      // Help first-time setup without exposing anything: only reply when no chat is configured yet.
      if (this.chatIds.length === 0 && /^\/start\b/.test(text)) {
        await this.send(`This chat's id is ${chatId}. Put TELEGRAM_CHAT_ID=${chatId} in the server's environment and restart it to connect.`, chatId);
      }
      return;
    }
    if (!text) return;

    const cmd = commandOf(text);
    const today = localNow(this.tz).date;
    if (cmd === 'start') {
      // Fill the "/" menu once; a failure here must not stop the help message.
      await this.api('setMyCommands', { commands: MENU }).catch((e) => this.log.error('Telegram menu:', e.message));
      return this.send(HELP, chatId);
    }
    if (cmd === 'help') return this.send(HELP, chatId);
    if (cmd === 'today') return this.send(await buildDailySummary(this.repo, today), chatId);
    if (cmd === 'month') return this.send(await monthText(this.repo, today), chatId);
    if (cmd === 'review') {
      const n = await this.repo.countPendingAlerts();
      return this.send(n ? `${n} ${n === 1 ? 'alert is' : 'alerts are'} waiting for review in the app.` : 'Nothing waiting for review.', chatId);
    }
    if (cmd === 'loans') {
      const lines = loanLines(await listLoans(this.repo, today), today, { all: true });
      return this.send(lines.length ? lines.join('\n') : 'No open loans. Nobody owes anybody.', chatId);
    }
    if (cmd) return this.send(HELP, chatId);

    // Forwarded messages keep their original send time; use it when the alert has no date of its own.
    const origSec = msg.forward_origin?.date || msg.forward_date || msg.date;
    const result = await ingestAlert(this.repo, { text, channel: 'telegram', receivedAt: new Date(origSec * 1000), tz: this.tz });
    return this.send(replyFor(result), chatId);
  }

  async startPolling() {
    if (!this.enabled || this.running) return;
    this.running = true;
    this.abort = new AbortController();
    let wait = 2000;
    while (this.running) {
      try {
        const updates = await this.api('getUpdates', { offset: this.offset, timeout: 25, allowed_updates: ['message', 'channel_post'] });
        wait = 2000;
        this.lastError = null;
        for (const u of updates) {
          this.offset = u.update_id + 1;
          try { await this.handleUpdate(u); } catch (e) { this.log.error('Telegram update failed:', e.message); }
        }
      } catch (e) {
        if (!this.running) break;
        this.lastError = e.status === 409
          ? 'A webhook is set for this bot, so polling cannot run. Remove it or set TELEGRAM_MODE=webhook.'
          : e.message;
        this.log.error('Telegram polling:', this.lastError);
        await new Promise((r) => setTimeout(r, e.status === 409 ? 60000 : wait));
        wait = Math.min(wait * 2, 60000);
      }
    }
  }

  stop() { this.running = false; this.abort?.abort(); }
}

export function replyFor(result) {
  if (result.status === 'logged') {
    const e = result.entry;
    const who = [e.counterparty, e.bank].filter(Boolean).join(' · ');
    return `Logged money ${e.type}: ${e.type === 'in' ? '+' : '−'}${fmt(e.amount, e.cur)} · ${e.cat}\n${who ? who + ' · ' : ''}${e.date}${e.time ? ' ' + e.time : ''}`;
  }
  if (result.status === 'duplicate') return 'Already logged this one.';
  if (result.status === 'pending') return `Saved for review: ${result.alert.reasons.join('; ')}. Open the app to finish it.`;
  return 'Nothing to log.';
}

async function monthText(repo, today) {
  const list = await repo.listEntries({ from: today.slice(0, 7) + '-01', to: today });
  if (!list.length) return 'Nothing recorded this month yet.';
  const s = sums(list);
  return ['This month so far', ...['USD', 'KHR'].filter((c) => s[c].in || s[c].out)
    .map((c) => `${c}: in ${fmt(s[c].in, c)}, out ${fmt(s[c].out, c)}, net ${signed(s[c].in - s[c].out, c)}`)].join('\n');
}
