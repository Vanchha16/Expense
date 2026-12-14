import { parseBankAlert } from './bankAlert.js';
import { pickCategory } from './categorize.js';
import { localNow } from './time.js';

/**
 * Takes one alert message from Telegram, an SMS forwarder or the paste box.
 * Returns { status: 'logged' | 'pending' | 'duplicate', entry?, alert?, parsed }.
 */
export async function ingestAlert(repo, { text, channel, receivedAt = new Date(), tz }) {
  const raw = String(text ?? '').trim();
  if (!raw) return { status: 'ignored', parsed: null };
  const now = localNow(tz);
  const msg = localNow(tz, receivedAt);
  const parsed = parseBankAlert(raw, { today: now.date, messageDate: msg.date, messageTime: msg.time });

  if (await repo.entryExistsWithKey(parsed.dedupeKey) || await repo.pendingAlertWithKey(parsed.dedupeKey)) {
    return { status: 'duplicate', parsed };
  }

  const settings = await repo.getSettings();
  const cat = parsed.type
    ? await pickCategory({ type: parsed.type, counterparty: parsed.counterparty, text: raw }, (c, t) => repo.lastCategoryFor(c, t))
    : 'Other';
  const suggestion = { ...parsed, cat };

  if (parsed.ok && settings.autoLogAlerts) {
    const entry = await repo.createEntry(
      { type: parsed.type, amount: parsed.amount, cur: parsed.cur, date: parsed.date, time: parsed.time, cat, note: parsed.counterparty || '' },
      { source: 'bank', bank: parsed.bank, counterparty: parsed.counterparty, ref: parsed.ref, dedupeKey: parsed.dedupeKey },
    );
    if (!entry) return { status: 'duplicate', parsed };
    const alert = await repo.createAlert({ rawText: raw, channel, status: 'logged', parsed: suggestion, entryId: entry.id, dedupeKey: parsed.dedupeKey });
    return { status: 'logged', entry, alert, parsed };
  }

  const reasons = parsed.ok ? ['Auto-logging is turned off, so every alert waits here'] : parsed.reasons;
  const alert = await repo.createAlert({ rawText: raw, channel, status: 'pending', reasons, parsed: suggestion, dedupeKey: parsed.dedupeKey });
  return { status: 'pending', alert, parsed };
}

// Turns a reviewed alert into an entry, using the fields the person checked or corrected.
export async function acceptAlert(repo, id, fields) {
  const alert = await repo.getAlert(id);
  if (!alert) return null;
  if (alert.status !== 'pending') return { alert, entry: null };
  const p = alert.parsed || {};
  const counterparty = fields.counterparty ?? p.counterparty ?? null;
  const entry = await repo.createEntry(fields, { source: 'bank', bank: p.bank, counterparty, ref: p.ref, dedupeKey: alert.dedupeKey ?? p.dedupeKey });
  const updated = await repo.setAlertStatus(id, entry ? 'logged' : 'duplicate', entry?.id);
  return { alert: updated, entry };
}
