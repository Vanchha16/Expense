// Minimal Telegram Bot API client: receives alerts (forwarded bank notifications) and sends summaries.
// Only chats listed in TELEGRAM_CHAT_ID are served; everyone else is ignored.

import { ingestAlert, acceptAlert, approvalFields } from './alerts.js';
import { renderView, parseView, alertByRef } from './telegramMenu.js';
import { readBankPdf, withFileRef, MAX_PDF_BYTES } from './receipt.js';
import { parseQuickAdd, quickCategory } from './quickAdd.js';
import { parseLoanText } from './loanChat.js';
import { createLoan, addPayment, deleteLoan, deletePayment, listLoans } from './loans.js';
import { ValidationError } from './model.js';
import { localNow } from './time.js';
import { fmt, signed } from './format.js';

const HELP = [
  'Type a payment to add it: "2.5 coffee", "15000 lunch" (riel), "+300 salary" (money in).',
  'Loans: "lent Sok 20", "borrowed Dara 50", "Sok returned 10", "repaid Dara 20".',
  'Forward your bank alerts, or share a receipt PDF from your bank app, and I will log them.',
  'Anything I cannot read waits in Review in the app.',
  '',
  'Use the buttons on the menu message. Send /start or /menu to bring it back.',
].join('\n');

// Labels of the old reply keyboard; still recognised so taps from a stale keyboard open the menu.
export const BUTTONS = { today: '📅 Today', month: '📆 Month', review: '⏳ Review', loans: '🤝 Loans', help: '❓ Help' };
// The "/" menu next to the message box.
const MENU = [
  { command: 'menu', description: 'Summary with buttons' },
  { command: 'today', description: 'Money in and out today' },
  { command: 'month', description: 'This month so far' },
  { command: 'review', description: 'Alerts waiting for review' },
  { command: 'loans', description: 'Who owes who' },
  { command: 'help', description: 'What I can do' },
];
// Which menu view each typed command opens.
const COMMAND_VIEWS = { start: 'home', menu: 'home', today: 'today', week: 'week', month: 'month:0', review: 'review', loans: 'loans' };

/** The command a message asks for: "/today", "/today@mybot", or a tap on an old keyboard button ("📅 Today"). */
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

  async send(text, chatId = this.chatIds[0], extra = {}) {
    if (!this.enabled || !chatId) throw new Error('Telegram is not set up (TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID)');
    return this.api('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra });
  }

  /** Send a fresh menu message and delete the previous one, so only one menu is ever in the chat. */
  async openMenu(chatId, view, { dropKeyboard = false } = {}) {
    const ignore = () => {};
    if (dropKeyboard) {
      // Clear the old reply keyboard under the message box: it is only removed by a message, which we then delete.
      const m = await this.api('sendMessage', { chat_id: chatId, text: 'Updating buttons…', reply_markup: { remove_keyboard: true } }).catch(ignore);
      if (m) await this.api('deleteMessage', { chat_id: chatId, message_id: m.message_id }).catch(ignore);
    }
    const { telegramMenus } = await this.repo.getSettings();
    const oldId = telegramMenus[chatId];
    const { text, reply_markup } = await renderView(this.repo, view, localNow(this.tz));
    const sent = await this.send(text, chatId, { reply_markup });
    await this.repo.updateSettings({ telegramMenus: { [chatId]: sent.message_id } });
    if (oldId && oldId !== sent.message_id) {
      // Telegram refuses to delete messages older than 48 hours; that old menu then simply stays.
      await this.api('deleteMessage', { chat_id: chatId, message_id: oldId }).catch(ignore);
    }
    return sent;
  }

  /** A button tap: answer it and rewrite the menu message in place. */
  async handleButton(q) {
    const chatId = String(q.message?.chat?.id ?? '');
    await this.api('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
    if (!this.chatIds.includes(chatId) || !q.message) return;
    if (/^u[lp]:/.test(String(q.data))) return this.undoLoan(chatId, q.message.message_id, String(q.data));
    if (String(q.data).startsWith('u:')) return this.undoQuickAdd(chatId, q.message.message_id, String(q.data).slice(2));
    let data = q.data;
    const act = String(data).match(/^a:(ok|no):([\w-]{1,40})$/);
    if (act) {
      const alert = await this.repo.getAlert(act[2]);
      if (alert?.status === 'pending') {
        if (act[1] === 'no') await this.repo.setAlertStatus(alert.id, 'dismissed');
        else {
          const fields = approvalFields(alert);
          if (fields) await acceptAlert(this.repo, alert.id, fields);
        }
      }
      data = 'v:review';
    }
    const { text, reply_markup } = await renderView(this.repo, parseView(data), localNow(this.tz));
    try {
      await this.api('editMessageText', { chat_id: chatId, message_id: q.message.message_id, text, reply_markup, disable_web_page_preview: true });
    } catch (e) {
      if (/not modified/i.test(e.message)) return; // same numbers as before
      return this.openMenu(chatId, parseView(data)); // message can't be edited any more: send a new one
    }
  }

  async handleUpdate(update) {
    if (update.callback_query) return this.handleButton(update.callback_query);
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
    const doc = msg.document;
    if (doc && (doc.mime_type === 'application/pdf' || /\.pdf$/i.test(doc.file_name || ''))) return this.handlePdf(msg, chatId);
    if (msg.photo || doc?.mime_type?.startsWith('image/')) {
      return this.send('I can\'t read pictures yet. In your bank app tap Share and send the receipt as a PDF, or forward the alert message.', chatId);
    }
    if (!text) return;

    const cmd = commandOf(text);
    if (cmd === 'start') {
      // Fill the "/" menu once; a failure here must not stop the menu.
      await this.api('setMyCommands', { commands: MENU }).catch((e) => this.log.error('Telegram menu:', e.message));
    }
    // A tap on the old keyboard's Help also takes that keyboard away.
    if (cmd === 'help') return this.send(HELP, chatId, text.startsWith('/') ? {} : { reply_markup: { remove_keyboard: true } });
    if (cmd) {
      // Typed commands are removed so the chat only keeps the one menu message.
      await this.api('deleteMessage', { chat_id: chatId, message_id: msg.message_id }).catch(() => {});
      const legacyTap = !text.startsWith('/');
      return this.openMenu(chatId, COMMAND_VIEWS[cmd] || 'home', { dropKeyboard: cmd === 'start' || legacyTap });
    }

    // A reply to a Review message ("2.5 coffee") finishes that alert.
    const ref = String(msg.reply_to_message?.text || '').match(/\bref ([0-9a-f]{8})\s*$/);
    const answer = ref && parseQuickAdd(text);
    if (answer) {
      const alert = await alertByRef(this.repo, ref[1]);
      if (alert) return this.finishAlert(alert, answer, chatId, msg);
    }

    // "lent Sok 20", "Sok returned 10", "borrowed Dara 50", "repaid Dara 20": loans typed by hand.
    const loan = !msg.forward_origin && !msg.forward_date && parseLoanText(text);
    if (loan) return this.loanChat(loan, chatId, msg.message_id);

    // "2.5 coffee", "15000 lunch", "+300 salary": a payment typed by hand.
    const quick = !msg.forward_origin && !msg.forward_date && parseQuickAdd(text);
    if (quick) return this.quickAdd(quick, chatId, msg.message_id);

    // Forwarded messages keep their original send time; use it when the alert has no date of its own.
    const origSec = msg.forward_origin?.date || msg.forward_date || msg.date;
    const result = await ingestAlert(this.repo, { text, channel: 'telegram', receivedAt: new Date(origSec * 1000), tz: this.tz });
    return this.send(replyFor(result), chatId, replyExtra(result));
  }

  async finishAlert(alert, { type, amount, cur, note }, chatId, msg) {
    const now = localNow(this.tz);
    const p = alert.parsed || {};
    const cat = await quickCategory({ type, note });
    try {
      await acceptAlert(this.repo, alert.id, { type, amount, cur, cat, note, date: p.date || now.date, time: p.time || now.time });
    } catch (e) {
      return this.send(`I couldn't add that: ${e.message}`, chatId);
    }
    await this.api('deleteMessage', { chat_id: chatId, message_id: msg.message_id }).catch(() => {});
    const { text, reply_markup } = await renderView(this.repo, 'review', now);
    const target = msg.reply_to_message.message_id;
    await this.api('editMessageText', { chat_id: chatId, message_id: target, text: `✅ Logged ${signed(type === 'in' ? amount : -amount, cur)} · ${cat}\n\n${text}`, reply_markup, disable_web_page_preview: true })
      .catch(() => this.send(`✅ Logged ${signed(type === 'in' ? amount : -amount, cur)} · ${cat}`, chatId));
  }

  async quickAdd({ type, amount, cur, note }, chatId, messageId) {
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return;
    const messageKey = `telegram:quick-add:${chatId}:${messageId}`;
    const cat = await quickCategory({ type, note });
    const now = localNow(this.tz);
    let result;
    try {
      result = await this.repo.createTelegramQuickAdd({ type, amount, cur, cat, note, date: now.date, time: now.time }, messageKey);
    } catch (e) {
      return this.send(`I couldn't add that: ${e.message}`, chatId);
    }
    const { entry, duplicate } = result;
    if (duplicate) return;
    if (!entry) return this.send('That amount is too small to add.', chatId);
    const money = signed(type === 'in' ? entry.amount : -entry.amount, cur);
    return this.send(`✅ Added ${money} · ${cat}${note ? `\n📝 ${note}` : ''}\n🕒 Today ${now.time}`, chatId, {
      reply_markup: { inline_keyboard: [[{ text: '↩️ Undo', callback_data: `u:${entry.id}` }]] },
    });
  }

  async loanChat({ kind, person, amount, cur }, chatId, messageId) {
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return;
    if (!(await this.repo.claimTelegramMessage(`telegram:loan:${chatId}:${messageId}`))) return;
    const { date } = localNow(this.tz);
    const undo = (data) => ({ reply_markup: { inline_keyboard: [[{ text: '↩️ Undo', callback_data: data }]] } });
    try {
      if (kind === 'lend' || kind === 'borrow') {
        const l = await createLoan(this.repo, { person, dir: kind === 'lend' ? 'lent' : 'borrowed', cur, amount, date, logMoney: true }, date);
        const line = kind === 'lend' ? `🤝 You lent ${l.person} ${fmt(l.amount, l.cur)}` : `🤝 You borrowed ${fmt(l.amount, l.cur)} from ${l.person}`;
        return this.send(`${line}\n${kind === 'lend' ? '🔴 Logged as money out' : '🟢 Logged as money in'}`, chatId, undo(`ul:${l.id}`));
      }
      // A pay-back: lent loans are paid back to me, borrowed ones by me.
      const dir = kind === 'theyPaid' ? 'lent' : 'borrowed';
      const key = person.toLowerCase();
      const open = (await listLoans(this.repo, date)).filter((l) => !l.settled && l.dir === dir);
      let who = open.filter((l) => l.person.toLowerCase() === key);
      if (!who.length) who = open.filter((l) => l.person.toLowerCase().includes(key));
      const names = [...new Set(who.map((l) => l.person))];
      if (names.length > 1) return this.send(`More than one name matches "${person}": ${names.join(', ')}. Type the full name.`, chatId);
      if (!who.length) {
        return this.send(dir === 'lent' ? `${person} doesn't owe you anything right now.` : `You don't owe ${person} anything right now.`, chatId);
      }
      const target = (amount && who.find((l) => l.cur === cur)) || (amount ? null : who[0]);
      if (!target) return this.send(`${who[0].person} has ${who.map((l) => fmt(l.left, l.cur)).join(' and ')} left. Type the amount in that currency, like ${who[0].cur === 'USD' ? '$5' : '5000៛'}.`, chatId);
      const before = new Set(target.payments.map((p) => p.id));
      const paid = amount || target.left;
      const after = await addPayment(this.repo, target.id, { amount: paid, date, logMoney: true }, date);
      const payment = after.payments.find((p) => !before.has(p.id));
      const head = dir === 'lent' ? `✅ ${after.person} paid you back ${fmt(paid, after.cur)}` : `✅ You paid back ${after.person} ${fmt(paid, after.cur)}`;
      const left = after.settled ? '🎉 All paid back.' : `Left: ${fmt(after.left, after.cur)}`;
      return this.send(`${head}\n${dir === 'lent' ? '🟢 Logged as money in' : '🔴 Logged as money out'}\n${left}`, chatId, undo(`up:${after.id}:${payment.id}`));
    } catch (e) {
      if (e instanceof ValidationError) return this.send(`I couldn't save that: ${e.message}`, chatId);
      throw e;
    }
  }

  async undoLoan(chatId, messageId, data) {
    const [kind, loanId, paymentId] = data.split(':');
    let text = '↩️ Already removed.';
    if (kind === 'ul') {
      const loan = await this.repo.getLoan(loanId);
      if (loan && await deleteLoan(this.repo, loanId)) text = `↩️ Removed the ${loan.dir === 'lent' ? 'loan to' : 'loan from'} ${loan.person} (${fmt(loan.amount, loan.cur)})`;
    } else if (kind === 'up') {
      const loan = await this.repo.getLoan(loanId);
      const p = loan?.payments.find((x) => x.id === paymentId);
      if (p && await deletePayment(this.repo, loanId, paymentId, localNow(this.tz).date)) text = `↩️ Removed the pay-back of ${fmt(p.amount, loan.cur)} (${loan.person})`;
    }
    await this.api('editMessageText', { chat_id: chatId, message_id: messageId, text }).catch(() => {});
  }

  async undoQuickAdd(chatId, messageId, id) {
    const entry = await this.repo.getEntry(id);
    if (entry && entry.source === 'manual') await this.repo.deleteEntry(id);
    const text = entry
      ? `↩️ Removed ${signed(entry.type === 'in' ? entry.amount : -entry.amount, entry.cur)} · ${entry.cat}`
      : '↩️ Already removed.';
    await this.api('editMessageText', { chat_id: chatId, message_id: messageId, text }).catch(() => {});
  }

  /** A receipt PDF shared from a bank app: read its text and log it like a forwarded alert. */
  async handlePdf(msg, chatId) {
    const doc = msg.document;
    if (doc.file_size > MAX_PDF_BYTES) return this.send('That PDF is too big for a receipt (over 5 MB).', chatId);
    let document;
    try {
      const file = await this.api('getFile', { file_id: doc.file_id });
      const res = await this.fetch(`https://api.telegram.org/file/bot${this.token}/${file.file_path}`, { signal: this.abort?.signal });
      if (!res.ok) throw new Error(`download failed (${res.status})`);
      document = await readBankPdf(await res.arrayBuffer());
    } catch (e) {
      this.log.error('Telegram PDF:', e.message);
      return this.send('I couldn\'t open that PDF. Try sharing the receipt again.', chatId);
    }
    const { statement, text } = document;
    if (statement) {
      if (!statement.rows) return this.send('I found a Wing statement, but its transactions did not match the statement totals. No entries were added.', chatId);
      if (!statement.rows.length) return this.send('This Wing statement has no transactions to review.', chatId);
      const directions = await this.repo.queueWingStatement(statement.rows);
      const queued = directions.in + directions.out;
      const repeated = statement.rows.length - queued;
      if (!queued) return this.send('These Wing statement transactions were already processed.', chatId);
      const message = [
        `Found ${queued} new Wing statement transaction${queued === 1 ? '' : 's'}.`,
        `Money in (${directions.in}) · Money out (${directions.out})`,
        'Open Automations → Alerts in Expense to check and log them.',
      ];
      if (repeated) message.push(`Skipped ${repeated} already processed.`);
      return this.send(message.join('\n'), chatId);
    }
    if (!text) return this.send('That PDF has no readable text (it looks like a scanned picture), so I can\'t log it.', chatId);
    const full = [msg.caption, withFileRef(text, doc.file_name)].filter(Boolean).join('\n');
    const sentAt = msg.forward_origin?.date || msg.forward_date || msg.date;
    const result = await ingestAlert(this.repo, { text: full, channel: 'telegram', receivedAt: new Date(sentAt * 1000), tz: this.tz });
    return this.send(replyFor(result), chatId, replyExtra(result));
  }

  async startPolling() {
    if (!this.enabled || this.running) return;
    this.running = true;
    this.abort = new AbortController();
    let wait = 2000;
    while (this.running) {
      try {
        const updates = await this.api('getUpdates', { offset: this.offset, timeout: 25, allowed_updates: ['message', 'channel_post', 'callback_query'] });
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

/** A pending alert gets a Review button that opens the review list in the same message. */
export function replyExtra(result) {
  return result.status === 'pending' ? { reply_markup: { inline_keyboard: [[{ text: '⏳ Review', callback_data: 'v:review' }]] } } : {};
}

export function replyFor(result) {
  if (result.status === 'logged') {
    const e = result.entry;
    const who = [e.counterparty, e.bank].filter(Boolean).join(' · ');
    return `Logged money ${e.type}: ${e.type === 'in' ? '+' : '−'}${fmt(e.amount, e.cur)} · ${e.cat}\n${who ? who + ' · ' : ''}${e.date}${e.time ? ' ' + e.time : ''}`;
  }
  if (result.status === 'duplicate') return 'Already logged this one.';
  if (result.status === 'pending') {
    const a = result.alert;
    const bank = a.parsed?.bank || a.bank;
    const title = a.reasons.some((r) => /amount/i.test(r)) ? 'Amount not found' : 'Needs a check';
    const raw = String(a.rawText || '').trim().slice(0, 200);
    return `⚠️ Needs a check: ${title}${bank ? ` · ${bank}` : ''}\n${a.reasons.join('; ')}.${raw ? `\n📝 "${raw}"` : ''}\nTap Review to finish it.`;
  }
  return 'Nothing to log.';
}
