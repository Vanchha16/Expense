// Minimal Telegram Bot API client: receives alerts (forwarded bank notifications) and sends summaries.
// Only chats listed in TELEGRAM_CHAT_ID are served; everyone else is ignored.

import { ingestAlert, acceptAlert, approvalFields } from './alerts.js';
import { parseBankAlert } from './bankAlert.js';
import { renderView, parseView, alertByRef } from './telegramMenu.js';
import { readBankPdf, withFileRef, MAX_PDF_BYTES } from './receipt.js';
import { parseQuickAdd, quickCategory } from './quickAdd.js';
import { parseLoanText, parseAmountOnly, parseNameAmount } from './loanChat.js';
import { renderLoanScreen, AMOUNTS, DIR } from './telegramLoans.js';
import { createLoan, addPayment, deleteLoan, deletePayment, listLoans, withStatus, recordPayback } from './loans.js';
import { buildKhqr, parseKhqr, staticKhqr } from './khqr.js';
import { ValidationError } from './model.js';
import { localNow } from './time.js';
import { fmt, signed, catLabel } from './format.js';

const HELP = [
  'Type a payment to add it: "2.5 coffee", "15000 lunch" (riel), "+300 salary" (money in).',
  'Loans: tap 🤝 Loans, then ➕ I lent, ➕ I borrowed, or a name to record a pay-back. Typing works too: "lent Sok 20", "borrowed Dara 50", "Sok returned 10", "repaid Dara 20".',
  'Payback QR: scan your own bank QR with any QR scanner and send "/bakong <its text>" once. Then open 🤝 Loans and tap the name of someone who owes you: I show your QR, they scan it and pay any amount, and I record it when your bank alert arrives. For an exact amount send /qr (or "/qr Sok 5").',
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
  { command: 'qr', description: 'Payback QR for someone who owes you' },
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

// Flood protection for the real bot: at most 20 messages a minute to one chat, and a full stop while Telegram says 429.
export const DEFAULT_LIMITS = { max: 20, perMs: 60 * 1000 };

export class TelegramBot {
  constructor({ token, chatIds, tz, repo, fetchImpl = fetch, log = console, limits = /** @type {{ max: number, perMs: number } | null} */ (null) }) {
    this.limits = limits;
    this.token = token;
    this.baseChatIds = chatIds; // from TELEGRAM_CHAT_ID
    this.extraChatIds = []; // added in the app's Settings
    this.tz = tz;
    this.repo = repo;
    this.fetch = fetchImpl;
    this.log = log;
    this.offset = 0;
    this.running = false;
    this.lastError = null;
  }

  get enabled() { return !!this.token; }
  get chatIds() { return [...new Set([...this.baseChatIds, ...this.extraChatIds])]; }

  // Chats allowed in Settings can change at any time, so look them up when an update arrives.
  async loadChats() {
    try { this.extraChatIds = (await this.repo.getSettings()).telegramChats || []; } catch { /* keep the last list */ }
  }

  get connected() { return this.enabled && this.chatIds.length > 0; }

  /** Stops a loop from flooding Telegram: refuses to send while paused, and past the per-chat limit. */
  async guard(method, body) {
    if (method !== 'sendMessage' && method !== 'editMessageText') return;
    const until = await this.repo.getTelegramBlock();
    if (until > Date.now()) throw Object.assign(new Error(`Telegram ${method} paused: Telegram asked us to slow down`), { status: 429 });
    if (this.limits && method === 'sendMessage' && !(await this.repo.takeTelegramSendSlot(String(body?.chat_id), this.limits))) {
      this.log.error(`Telegram ${method} skipped: more than ${this.limits.max} messages a minute to one chat`);
      throw Object.assign(new Error(`Telegram ${method} skipped: too many messages to one chat`), { status: 429 });
    }
  }

  /** False when this webhook update was already handled, so a redelivery cannot repeat its actions. */
  async claimUpdate(update) {
    return Number.isSafeInteger(update?.update_id) ? this.repo.claimTelegramMessage(`telegram:update:${update.update_id}`) : true;
  }

  async api(method, body) {
    await this.guard(method, body);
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
      if (err.status === 429) {
        // Obey Telegram's "retry after": stop sending for that long, whatever the cause.
        const wait = Number(data.parameters?.retry_after) || 30;
        await this.repo.setTelegramBlock(Date.now() + (wait + 1) * 1000).catch(() => {});
        this.log.error(`Telegram asked us to slow down: paused sending for ${wait}s`);
      }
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

  /** A button tap: answer it, send the new screen and delete the tapped message. */
  async handleButton(q) {
    const chatId = String(q.message?.chat?.id ?? '');
    await this.loadChats();
    await this.api('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
    if (!this.chatIds.includes(chatId) || !q.message) return;
    if (String(q.data).startsWith('l:')) return this.loanButton(q, chatId);
    if (String(q.data).startsWith('q:')) return this.qrSend(chatId, String(q.data).slice(2));
    if (!String(q.data).startsWith('u')) await this.repo.setTelegramAsk(chatId, null);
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
    // Every tap sends the new screen as a fresh message and removes the one that was tapped,
    // so the chat only ever shows the newest screen.
    const sent = await this.openMenu(chatId, parseView(data));
    if (sent.message_id !== q.message.message_id) await this.api('deleteMessage', { chat_id: chatId, message_id: q.message.message_id }).catch(() => {});
  }

  async handleUpdate(update) {
    if (update.callback_query) return this.handleButton(update.callback_query);
    const msg = update.message || update.channel_post;
    if (!msg || !msg.chat) return;
    const chatId = String(msg.chat.id);
    const text = (msg.text || msg.caption || '').trim();
    await this.loadChats();

    if (!this.chatIds.includes(chatId)) {
      // Help first-time setup without exposing anything: only reply when no chat is configured yet.
      if (this.chatIds.length === 0 && /^\/start\b/.test(text)) {
        await this.send(`This chat's id is ${chatId}. Put TELEGRAM_CHAT_ID=${chatId} in the server's environment and restart it to connect.`, chatId);
      }
      else if (this.chatIds.length > 0 && msg.chat.type === 'private') {
        // Stay silent to strangers, but let the owner see the request in Settings and allow it.
        await this.repo.noteTelegramRequest({ id: chatId, name: [msg.chat.first_name, msg.chat.last_name].filter(Boolean).join(' ') || msg.chat.username }).catch(() => {});
      }
      return;
    }
    const doc = msg.document;
    if (doc && (doc.mime_type === 'application/pdf' || /\.pdf$/i.test(doc.file_name || ''))) return this.handlePdf(msg, chatId);
    if (msg.photo || doc?.mime_type?.startsWith('image/')) return this.handleImage(msg, chatId);
    if (!text) return;

    const cmd = commandOf(text);
    if (cmd === 'start') {
      // Fill the "/" menu once; a failure here must not stop the menu.
      await this.api('setMyCommands', { commands: MENU }).catch((e) => this.log.error('Telegram menu:', e.message));
    }
    // A tap on the old keyboard's Help also takes that keyboard away.
    if (cmd === 'qr' || cmd === 'bakong') {
      await this.repo.setTelegramAsk(chatId, null);
      return this.qrCommand(cmd, text, chatId, msg.message_id);
    }
    if (cmd === 'help') return this.send(HELP, chatId, text.startsWith('/') ? {} : { reply_markup: { remove_keyboard: true } });
    if (cmd) {
      await this.repo.setTelegramAsk(chatId, null);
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

    // A reply to a loan screen ("Sok 20", "12.5") answers its question.
    const loanRef = String(msg.reply_to_message?.text || '').match(/\bref ((?:new:[LB](?::(?:[\w-]{36}|-))?)|(?:pay:[\w-]{36}))\s*$/);
    if (loanRef && await this.loanReply(loanRef[1], text, chatId, msg, { promptId: msg.reply_to_message.message_id, ask: await this.repo.getTelegramAsk(chatId) })) return;
    // No swipe-reply needed: a plain message answers the question the loan screen just asked.
    const asked = !loanRef && !msg.forward_origin && !msg.forward_date && await this.repo.getTelegramAsk(chatId);
    if (asked) {
      if (await this.loanReply(asked.ref, text, chatId, msg, { promptId: asked.messageId, ask: asked })) return;
      await this.repo.setTelegramAsk(chatId, null); // the first reply closes the question, even if it was not an answer
    }

    // "lent Sok 20", "Sok returned 10", "borrowed Dara 50", "repaid Dara 20": loans typed by hand.
    let loan = !msg.forward_origin && !msg.forward_date && parseLoanText(text);
    if (loan?.weak) {
      // "paid Grab 3" is only a pay-back when that person really has an open loan; otherwise it is a normal message.
      const dir = loan.kind === 'theyPaid' ? 'lent' : 'borrowed';
      const key = loan.person.toLowerCase();
      const open = (await listLoans(this.repo, localNow(this.tz).date)).some((l) => !l.settled && l.dir === dir && l.person.toLowerCase() === key);
      if (!open) loan = null;
    }
    if (loan) return this.loanChat(loan, chatId, msg.message_id);

    // "2.5 coffee", "15000 lunch", "+300 salary": a payment typed by hand.
    const quick = !msg.forward_origin && !msg.forward_date && parseQuickAdd(text);
    if (quick) return this.quickAdd(quick, chatId, msg.message_id);

    // Plain typed text that is not a bank alert (a note, a question, "hello") is ignored instead of filling Review.
    // Forwarded messages still go through, so an alert in an unknown format is kept for review.
    if (!msg.forward_origin && !msg.forward_date
      && parseBankAlert(text, { today: localNow(this.tz).date }).reasons.includes('Does not look like a bank alert')) return;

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

  /** Answer in the tapped message when there is one (buttons), else as a new message (typed). */
  out(chatId, text, extra, editId) {
    if (!editId) return this.send(text, chatId, extra);
    return this.api('editMessageText', { chat_id: chatId, message_id: editId, text, disable_web_page_preview: true, ...extra })
      .catch(() => this.send(text, chatId, extra));
  }

  async loanChat({ kind, person, amount, cur }, chatId, messageId, { loanId = null, editId = null, claim = `telegram:loan:${chatId}:${messageId}`, again = false } = {}) {
    if (!claim || !(await this.repo.claimTelegramMessage(claim))) return;
    const send = (text, extra) => this.out(chatId, text, extra, editId);
    const loansRow = [{ text: '🤝 Loans', callback_data: 'v:loans' }];
    const { date } = localNow(this.tz);
    const undo = (data) => ({ reply_markup: { inline_keyboard: [[{ text: '↩️ Undo', callback_data: data }], ...(editId ? [loansRow] : [])] } });
    try {
      if (kind === 'lend' || kind === 'borrow') {
        const l = await createLoan(this.repo, { person, dir: kind === 'lend' ? 'lent' : 'borrowed', cur, amount, date, logMoney: true }, date);
        const line = kind === 'lend' ? `🤝 You lent ${l.person} ${fmt(l.amount, l.cur)}` : `🤝 You borrowed ${fmt(l.amount, l.cur)} from ${l.person}`;
        return send(`${line}\n${kind === 'lend' ? '🔴 Logged as money out' : '🟢 Logged as money in'}`, undo(`ul:${l.id}`));
      }
      // A pay-back: lent loans are paid back to me, borrowed ones by me.
      const dir = kind === 'theyPaid' ? 'lent' : 'borrowed';
      const key = person.toLowerCase();
      const open = (await listLoans(this.repo, date)).filter((l) => !l.settled && l.dir === dir);
      let who = loanId ? open.filter((l) => l.id === loanId) : open.filter((l) => l.person.toLowerCase() === key);
      if (!who.length && !loanId) who = open.filter((l) => l.person.toLowerCase().includes(key));
      const names = [...new Set(who.map((l) => l.person))];
      if (names.length > 1) return send(`More than one name matches "${person}": ${names.join(', ')}. Type the full name.`);
      if (!who.length) {
        return send(dir === 'lent' ? `${person} doesn't owe you anything right now.` : `You don't owe ${person} anything right now.`);
      }
      const target = (amount && who.find((l) => l.cur === cur)) || (amount ? null : who[0]);
      if (!target) return send(`${who[0].person} has ${who.map((l) => fmt(l.left, l.cur)).join(' and ')} left. Type the amount in that currency, like ${who[0].cur === 'USD' ? '$5' : '5000៛'}.`);
      const paid = amount || target.left;
      // The bank alert may already have recorded this exact payback: ask before counting it a second time.
      if (!again) {
        const recent = [];
        for (const p of target.payments) {
          if (Math.abs(p.amount - paid) > 0.005 || Math.abs(Date.parse(p.date) - Date.parse(date)) > 864e5 || !p.entryId) continue;
          if ((await this.repo.getEntry(p.entryId))?.source === 'bank') recent.push(p);
        }
        if (recent.length) {
          return send(`${fmt(paid, target.cur)} from ${target.person} is already recorded from your bank alert (${recent[0].date}).\nIs this a second payment?`,
            { reply_markup: { inline_keyboard: [[{ text: `Yes, another ${fmt(paid, target.cur)}`, callback_data: `l:again:${target.id}:${paid}` }], [{ text: 'No, it is the same one', callback_data: 'v:loans' }]] } });
        }
      }
      const before = new Set(target.payments.map((p) => p.id));
      const after = await addPayment(this.repo, target.id, { amount: paid, date, logMoney: true }, date);
      const payment = after.payments.find((p) => !before.has(p.id));
      const head = dir === 'lent' ? `✅ ${after.person} paid you back ${fmt(paid, after.cur)}` : `✅ You paid back ${after.person} ${fmt(paid, after.cur)}`;
      const left = after.settled ? '🎉 All paid back.' : `Left: ${fmt(after.left, after.cur)}`;
      return send(`${head}\n${dir === 'lent' ? '🟢 Logged as money in' : '🔴 Logged as money out'}\n${left}`, undo(`up:${after.id}:${payment.id}`));
    } catch (e) {
      if (e instanceof ValidationError) return send(`I couldn't save that: ${e.message}`);
      throw e;
    }
  }


  /** Sends a photo (a PNG buffer) with a caption. Telegram needs a multipart upload for this. */
  async sendPhoto(chatId, png, caption, extra = {}) {
    const form = new FormData();
    form.set('chat_id', String(chatId));
    form.set('caption', caption);
    if (extra.reply_markup) form.set('reply_markup', JSON.stringify(extra.reply_markup));
    form.set('photo', new Blob([png], { type: 'image/png' }), 'payback-qr.png');
    const res = await this.fetch(`https://api.telegram.org/bot${this.token}/sendPhoto`, { method: 'POST', body: form, signal: this.abort?.signal });
    const data = await res.json().catch(() => ({}));
    if (!data.ok) throw new Error(`Telegram sendPhoto failed: ${data.description || res.status}`);
    return data.result;
  }

  /** /bakong sets where paybacks arrive; /qr sends a payback QR for a loan you lent. */
  async qrCommand(cmd, text, chatId, msgId) {
    const args = text.replace(/^\/\w+(@\w+)?/, '').trim();
    if (cmd === 'bakong') {
      const NEED = 'Scan your own bank QR (Wing, ABA, ACLEDA) with any QR scanner app and send me: /bakong <the text it shows>.\nDo this once for USD and once for riel if you use both.';
      if (/^0002\d\d/.test(args)) {
        let q;
        try { q = parseKhqr(args); } catch (e) { return this.send(`${e.message}\n\n${NEED}`, chatId); }
        await this.repo.updateSettings({ bakongQr: args });
        // The pasted text holds account details, so it does not stay in the chat.
        await this.api('deleteMessage', { chat_id: chatId, message_id: msgId }).catch(() => {});
        return this.send(`✅ Saved your ${q.cur === 'KHR' ? 'riel' : 'USD'} account: ${q.name || q.id} (${q.id}).\nNow send /qr.`, chatId);
      }
      const s = await this.repo.getSettings();
      const have = Object.entries(s.bakongAccts).map(([c, a]) => `${c}: ${a.name || a.id}`).join(', ');
      return this.send(`${have ? `Paybacks go to → ${have}.\n\n` : ''}${NEED}`, chatId);
    }

    const s = await this.repo.getSettings();
    if (!Object.keys(s.bakongAccts).length) return this.send('First tell me where to receive money. Scan your own bank QR with any QR scanner and send me: /bakong <the text it shows>', chatId);
    const today = localNow(this.tz).date;
    let open = (await listLoans(this.repo, today)).filter((l) => !l.settled && l.dir === 'lent');
    if (!open.length) return this.send('Nobody owes you money right now.', chatId);

    // "/qr Sok 5": the last number is an optional amount, the rest is the name.
    const am = args.match(/^(.*?)\s*(\d+(?:[.,]\d+)?)$/);
    const amount = am ? Number(am[2].replace(',', '.')) : null;
    const name = (am ? am[1] : args).trim().toLowerCase();
    if (name) open = open.filter((l) => l.person.toLowerCase().includes(name));
    if (!open.length) return this.send(`I can't find an open loan for "${name}". Send /loans to see them.`, chatId);
    if (open.length > 1) {
      return this.send('Who should pay you back?', chatId, {
        reply_markup: { inline_keyboard: open.slice(0, 10).map((l) => [{ text: `${l.person} · ${fmt(l.left, l.cur)}`, callback_data: `q:${l.id}` }]) },
      });
    }
    return this.qrSend(chatId, open[0].id, amount);
  }

  async qrSend(chatId, loanId, amount = null) {
    const s = await this.repo.getSettings();
    const loan = withStatus(await this.repo.getLoan(loanId), localNow(this.tz).date);
    if (!loan || loan.settled || loan.dir !== 'lent') return this.send('That loan is already paid back.', chatId);
    const mine = s.bakongAccts[loan.cur] || Object.values(s.bakongAccts)[0]; // one bank QR receives both currencies
    if (!mine) return this.send('I don\'t have your QR yet. Send me a picture of your own bank QR, or /bakong <the text it shows>', chatId);
    const ask = amount ?? loan.left;
    if (!(ask > 0) || ask > loan.left + 0.005) return this.send(`Only ${fmt(loan.left, loan.cur)} is left to pay back.`, chatId);
    const bill = `LN${loan.id.replace(/-/g, '').slice(0, 8)}${loan.payments.length}`;
    const khqr = buildKhqr({ acct: mine.acct, name: mine.name, city: mine.city, amount: ask, cur: loan.cur, bill });
    const { default: QRCode } = await import('qrcode'); // loaded only when a QR is asked for
    const png = await QRCode.toBuffer(khqr, { margin: 2, width: 512, errorCorrectionLevel: 'M' });
    const sent = await this.sendPhoto(chatId, png, `📲 ${loan.person} pays ${fmt(ask, loan.cur)}\nScan with any Bakong banking app. Valid for 10 minutes.`);
    await this.rememberPaybackQr(loan.id, chatId, sent?.message_id);
  }

  /** Payback QR pictures still in the chat, per loan: { loanId: [{ chat, msg }] }. */
  async paybackQrs() {
    try { return JSON.parse((await this.repo.getNote('paybackQrs')) || '{}') || {}; } catch { return {}; }
  }

  async rememberPaybackQr(loanId, chatId, messageId) {
    if (!messageId || !this.repo.setNote) return;
    const all = await this.paybackQrs();
    all[loanId] = [...(all[loanId] || []), { chat: String(chatId), msg: messageId }].slice(-5);
    await this.repo.setNote('paybackQrs', JSON.stringify(all));
  }

  /** After a payment on a loan: delete the QR pictures shown for it. They show an old amount, and a paid loan needs none. */
  async clearPaybackQr(loanId) {
    if (!this.repo.getNote) return;
    const all = await this.paybackQrs();
    const shown = all[loanId];
    if (!shown?.length) return;
    delete all[loanId];
    await this.repo.setNote('paybackQrs', JSON.stringify(all));
    for (const m of shown) await this.api('deleteMessage', { chat_id: m.chat, message_id: m.msg }).catch(() => {});
  }



  /** A picture: if it shows your bank QR, learn your receiving account from it and keep the picture to show borrowers. */
  async handleImage(msg, chatId) {
    const cant = () => this.send('I can\'t read pictures yet. Send your own bank QR picture to set up paybacks. For a receipt, tap Share in your bank app and send it as a PDF, or forward the alert message.', chatId);
    const fileId = msg.photo ? msg.photo.at(-1)?.file_id : msg.document?.file_id;
    if (!fileId) return cant();
    let qrText = null;
    try {
      const file = await this.api('getFile', { file_id: fileId });
      const res = await this.fetch(`https://api.telegram.org/file/bot${this.token}/${file.file_path}`, { signal: this.abort?.signal });
      if (!res.ok) throw new Error(`download failed (${res.status})`);
      const { decodeQrFromImage } = await import('./qrImage.js'); // loaded only when a picture arrives
      qrText = await decodeQrFromImage(await res.arrayBuffer());
    } catch (e) {
      this.log.error('Telegram picture:', e.message);
      return cant();
    }
    if (!qrText) return cant();
    let q;
    try { q = parseKhqr(qrText); } catch { return this.send('I found a QR, but it is not a bank KHQR code. Send a clear picture of your own Wing, ABA or ACLEDA receive QR.', chatId); }
    // Only a compressed photo can be shown again later; a file sent as a document is read but not kept.
    await this.repo.updateSettings({ bakongQr: qrText, bakongPhoto: msg.photo ? fileId : '' });
    const money = q.cur === 'KHR' ? 'riel' : 'USD';
    return this.send(`✅ Saved your ${money} QR: ${q.name || q.id}.\nOpen 🤝 Loans and tap the name of someone who owes you to show it.${q.hasAmount ? '\n⚠️ This QR has a fixed amount in it, so I will rebuild one without an amount.' : ''}`, chatId);
  }

  /** Your own static QR (no amount) for someone who owes you: they scan it and type what they pay. */
  async paybackQr(chatId, loan, mine, tappedId, today) {
    const caption = `📲 ${loan.person} owes you ${fmt(loan.left, loan.cur)}\nScan, then type the amount you pay. When your bank alert arrives I record it and show what is left.`;
    const reply_markup = { inline_keyboard: [[{ text: '💵 Record it by hand', callback_data: `l:rec:${loan.id}` }], [{ text: '‹ Loans', callback_data: 'v:loans' }]] };
    // A QR cannot carry text, so draw a card: amount, name, dates and your QR (a fixed-amount QR is rebuilt without its amount).
    let text = mine.qr;
    try { if (!text || parseKhqr(text).hasAmount) text = staticKhqr({ acct: mine.acct, name: mine.name, city: mine.city, cur: loan.cur }); } catch { text = staticKhqr({ acct: mine.acct, name: mine.name, city: mine.city, cur: loan.cur }); }
    let shown = null;
    try {
      const { renderPaybackCard } = await import('./paybackCard.js'); // loaded only when a card is asked for
      const png = await renderPaybackCard({ loan, qrText: text, payTo: mine.name, today });
      shown = await this.sendPhoto(chatId, png, caption, { reply_markup });
    } catch (e) { console.error('payback card failed', e?.message || e); }
    if (!shown && mine.photo) {
      // Fall back to your own picture of the QR, exactly as your bank made it.
      shown = await this.api('sendPhoto', { chat_id: chatId, photo: mine.photo, caption, reply_markup }).catch(() => null);
    }
    if (!shown) {
      const { default: QRCode } = await import('qrcode');
      const png = await QRCode.toBuffer(text, { margin: 2, width: 512, errorCorrectionLevel: 'M' });
      shown = await this.sendPhoto(chatId, png, caption, { reply_markup });
    }
    await this.rememberPaybackQr(loan.id, chatId, shown?.message_id);
    await this.repo.setTelegramAsk(chatId, null);
    if (tappedId) await this.api('deleteMessage', { chat_id: chatId, message_id: tappedId }).catch(() => {});
  }

  /** The tap on "Is this a payback from X?" under a logged money-in alert. */
  async confirmPayback(q, chatId, entryId, loanId) {
    const msgId = q.message.message_id;
    if (!(await this.repo.claimTelegramMessage(`telegram:cb:${q.id}`))) return;
    const today = localNow(this.tz).date;
    const keep = (text) => this.out(chatId, text, { reply_markup: { inline_keyboard: [] } }, msgId);
    if (loanId === '-') return keep(`${q.message.text || ''}\n\nOK, left as normal money in.`.trim());
    const entry = await this.repo.getEntry(entryId);
    const loan = withStatus(await this.repo.getLoan(loanId), today);
    if (!entry || entry.type !== 'in' || !loan || loan.settled || loan.dir !== 'lent') return keep('That payback can no longer be recorded.');
    if (await this.repo.loanForEntry(entry.id)) return keep('This money is already recorded as a payback.');
    const { rate } = await this.repo.getSettings();
    if (loan.cur !== entry.cur && !(rate > 0)) return keep(`${loan.person}'s loan is in ${loan.cur}. Set your riel rate in the app first, then I can count ${entry.cur} against it.`);
    const done = await recordPayback(this.repo, loan, entry, today, 'Confirmed in Telegram', rate);
    return keep(paidBackText(done));
  }

  /** Taps on the loan screens: pick a name, an amount, or how much was paid back. */
  async loanButton(q, chatId) {
    const msgId = q.message.message_id;
    const today = localNow(this.tz).date;
    const [, kind, a, b, c] = String(q.data).split(':');
    const claim = `telegram:cb:${q.id}`;
    const ask = await this.repo.getTelegramAsk(chatId);
    if (kind === 'amt') {
      const [amount, cur] = AMOUNTS[Number(c)] || [];
      const person = b === '-' ? ask?.name : (await this.repo.getLoan(b))?.person;
      if (!DIR[a] || !amount) return;
      if (!person) { // the question expired: ask again instead of a dead button
        const again = await renderLoanScreen(this.repo, `l:new:${a}`, today, null);
        await this.repo.setTelegramAsk(chatId, { ref: `new:${a}`, messageId: msgId });
        return this.out(chatId, again.text, { reply_markup: again.reply_markup }, msgId);
      }
      await this.repo.setTelegramAsk(chatId, null);
      return this.loanChat({ kind: a === 'L' ? 'lend' : 'borrow', person, amount, cur }, chatId, msgId, { editId: msgId, claim });
    }
    if (kind === 'again') {
      const loan = withStatus(await this.repo.getLoan(a), today);
      const amount = Number(b);
      if (!loan || loan.settled || !(amount > 0)) return this.out(chatId, '✅ That loan is already paid back.', { reply_markup: { inline_keyboard: [[{ text: '‹ Loans', callback_data: 'v:loans' }]] } }, msgId);
      return this.loanChat({ kind: loan.dir === 'lent' ? 'theyPaid' : 'iPaid', person: loan.person, amount, cur: loan.cur }, chatId, msgId, { loanId: loan.id, editId: msgId, claim, again: true });
    }
    if (kind === 'full' || kind === 'half') {
      const loan = (await listLoans(this.repo, today)).find((l) => l.id === a);
      if (!loan || loan.settled) return this.out(chatId, '✅ That loan is already paid back.', { reply_markup: { inline_keyboard: [[{ text: '‹ Loans', callback_data: 'v:loans' }]] } }, msgId);
      const amount = kind === 'full' ? loan.left : Math.max(loan.cur === 'KHR' ? 1 : 0.01, Math.round((loan.left / 2) * (loan.cur === 'KHR' ? 1 : 100)) / (loan.cur === 'KHR' ? 1 : 100));
      return this.loanChat({ kind: loan.dir === 'lent' ? 'theyPaid' : 'iPaid', person: loan.person, amount, cur: loan.cur }, chatId, msgId, { loanId: loan.id, editId: msgId, claim });
    }
    if (kind === 'cm') return this.confirmPayback(q, chatId, a, b);
    let data = q.data;
    if (kind === 'rec') data = `l:pay:${a}`; // the usual pay-back screen, without the QR
    if (kind === 'pay') {
      // Tapping the name of someone who owes you shows your QR, so they can scan it and pay any amount.
      const loan = withStatus(await this.repo.getLoan(a), today);
      if (loan && !loan.settled && loan.dir === 'lent') {
        // Your bank QR receives both currencies, so any saved QR works for any loan.
        const accts = (await this.repo.getSettings()).bakongAccts;
        const mineCur = accts[loan.cur] ? loan.cur : Object.keys(accts)[0];
        if (mineCur) return this.paybackQr(chatId, loan, accts[mineCur], msgId, today);
        await this.send("I don't have your QR yet, so there is no QR to show.\nScan your own bank QR with any QR scanner and send me: /bakong <the text it shows>", chatId);
      }
    }
    const screen = await renderLoanScreen(this.repo, data, today, ask);
    if (!screen) return;
    // Remember what the screen asked for, so a plain typed message (not only a swipe-reply) answers it.
    const ref = screen.text.match(/\bref (\S+)$/)?.[1];
    // A new message replaces the tapped one, so the question is remembered under the new message's id.
    const sent = await this.send(screen.text, chatId, { reply_markup: screen.reply_markup });
    await this.repo.setTelegramAsk(chatId, ref ? { ref, messageId: sent.message_id, name: ref.endsWith(':-') ? ask?.name : undefined } : null);
    const { telegramMenus } = await this.repo.getSettings();
    if (telegramMenus[chatId] === msgId) await this.repo.updateSettings({ telegramMenus: { [chatId]: sent.message_id } });
    await this.api('deleteMessage', { chat_id: chatId, message_id: msgId }).catch(() => {});
  }

  /** A typed reply to a loan screen: a name and amount, an amount, or a pay-back amount. */
  async loanReply(ref, text, chatId, msg, { promptId, ask = null } = {}) {
    const [kind, a, b] = ref.split(':');
    const opts = { editId: promptId };
    const tidy = () => this.api('deleteMessage', { chat_id: chatId, message_id: msg.message_id }).catch(() => {});
    let done;
    if (kind === 'pay') {
      const money = parseAmountOnly(text);
      const loan = money?.amount && (await listLoans(this.repo, localNow(this.tz).date)).find((l) => l.id === a && !l.settled);
      if (!loan) return false;
      done = await this.loanChat({ kind: loan.dir === 'lent' ? 'theyPaid' : 'iPaid', person: loan.person, ...money }, chatId, msg.message_id, { loanId: loan.id, ...opts });
    } else if (kind === 'new' && DIR[a]) {
      let who;
      if (b) {
        const person = b === '-' ? ask?.name : (await this.repo.getLoan(b))?.person;
        const money = person && parseAmountOnly(text);
        who = money?.amount && { person, ...money };
      } else {
        who = parseNameAmount(text);
        // Just a name: move on to the amount buttons for that name.
        const name = !who && /^[^\d$៛+\-\n]{1,40}$/.test(text.trim()) ? text.trim().replace(/\s+/g, ' ') : null;
        if (name) {
          const next = { ref: `new:${a}:-`, messageId: promptId, name };
          await this.repo.setTelegramAsk(chatId, next);
          const screen = await renderLoanScreen(this.repo, `l:who:${a}:-`, localNow(this.tz).date, next);
          await this.out(chatId, screen.text, { reply_markup: screen.reply_markup }, promptId);
          await tidy();
          return true;
        }
      }
      if (!who) return false;
      done = await this.loanChat({ kind: a === 'L' ? 'lend' : 'borrow', ...who }, chatId, msg.message_id, opts);
    } else return false;
    await this.repo.setTelegramAsk(chatId, null);
    await tidy(); // the answer replaces the prompt; the typed message is no longer needed
    return done !== false;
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
  if (result.status === 'logged' && result.loanOptions?.length) {
    const id = result.entry.id;
    return { reply_markup: { inline_keyboard: [
      ...result.loanOptions.map((l) => [{ text: `🤝 ${l.person} paid back${l.cur && l.cur !== result.entry.cur ? ` (${l.cur} loan)` : ''}`.slice(0, 40), callback_data: `l:cm:${id}:${l.id}` }]),
      [{ text: 'No, not a payback', callback_data: `l:cm:${id}:-` }],
    ] } };
  }
  return result.status === 'pending' ? { reply_markup: { inline_keyboard: [[{ text: '⏳ Review', callback_data: 'v:review' }]] } } : {};
}

/** "🤝 AH Hong paid back $5.00 · $10.00 left" for a loan that just got a payback (paidNow). */
export function paidBackText(loan) {
  return `🤝 ${loan.person} paid back ${fmt(loan.paidNow ?? loan.paid, loan.cur)} · ${loan.settled ? 'all paid back ✅' : `${fmt(loan.left, loan.cur)} left`}`;
}

export function replyFor(result) {
  if (result.status === 'logged' && result.ownTransfer) {
    const t = result.ownTransfer;
    return `↔️ Moved ${fmt(t.amount, t.cur)} between your own accounts: ${t.from} → ${t.to}\nNot counted as spending or income.`;
  }
  if (result.status === 'logged') {
    const e = result.entry;
    const lines = [`${e.type === 'in' ? '🟢' : '🔴'} Logged money ${e.type}: ${e.type === 'in' ? '+' : '−'}${fmt(e.amount, e.cur)}`, catLabel(e.cat)];
    if (e.counterparty) lines.push(`👤 ${e.counterparty}`);
    if (e.bank) lines.push(`🏦 ${e.bank}`);
    lines.push(`🕒 ${e.date}${e.time ? ' ' + e.time : ''}`);
    if (result.handTwin) {
      const { loan, kind } = result.handTwin;
      lines.push('', kind === 'loan'
        ? `🤝 This is the money you lent ${loan.person}, already in Loans. Counted once.`
        : `🤝 This is ${loan.person}'s payback you already recorded. Counted once · ${loan.settled ? 'all paid back ✅' : `${fmt(loan.left, loan.cur)} left`}`);
    } else if (result.loan) lines.push('', paidBackText(result.loan));
    else if (result.loanOptions?.length) lines.push('', 'Is this a payback from someone you lent to?');
    return lines.join('\n');
  }
  if (result.status === 'duplicate') return '♻️ Already logged this one.';
  if (result.status === 'pending') {
    const a = result.alert;
    const bank = a.parsed?.bank || a.bank;
    const title = a.reasons.some((r) => /amount/i.test(r)) ? 'Amount not found' : 'Needs a check';
    const raw = String(a.rawText || '').trim().slice(0, 200);
    return `⚠️ Needs a check: ${title}${bank ? ` · ${bank}` : ''}\n${a.reasons.join('; ')}.${raw ? `\n📝 "${raw}"` : ''}\nTap Review to finish it.`;
  }
  return '🤷 Nothing to log.';
}
