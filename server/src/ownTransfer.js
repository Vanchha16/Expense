// Money moved between your own accounts shows up as two bank alerts: out of one bank, into another.
// When the second one arrives and matches the first, both are filed under "Own transfer" so they
// are not counted as spending or income. A match needs the same amount and currency, opposite
// directions, different banks, within 10 minutes, and the same person's name on both alerts
// (banks write it in either order: "LOUM VANCHHA" and "VANCHHA LOUM").
import { OWN_TRANSFER } from './categorize.js';
import { addDays } from './time.js';

const WINDOW_MS = 10 * 60 * 1000;
const words = (name) => String(name || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(' ');
const at = (e) => (e.date && e.time ? Date.parse(`${e.date}T${e.time}:00Z`) : NaN);

/** The earlier entry this one is the other half of, or null. */
export function findOwnTransferMate(entry, candidates) {
  const who = words(entry.counterparty);
  if (!who || !entry.bank || !Number.isFinite(at(entry))) return null;
  return candidates.find((c) => c.id !== entry.id && c.source === 'bank' && c.cat !== OWN_TRANSFER
    && c.type !== entry.type && c.cur === entry.cur && c.amount === entry.amount
    && c.bank && c.bank !== entry.bank && words(c.counterparty) === who
    && Math.abs(at(c) - at(entry)) <= WINDOW_MS) || null;
}

/** File both halves under "Own transfer". Returns { from, to } (banks) or null when there is no match. */
export async function markOwnTransfer(repo, entry) {
  if (!entry || entry.source !== 'bank') return null;
  const day = (d) => repo.listEntries({ from: d, to: d });
  const nearby = [...await day(addDays(entry.date, -1)), ...await day(entry.date), ...await day(addDays(entry.date, 1))];
  const mate = findOwnTransferMate(entry, nearby);
  if (!mate) return null;
  await repo.updateEntry(mate.id, { cat: OWN_TRANSFER });
  await repo.updateEntry(entry.id, { cat: OWN_TRANSFER });
  const [out, inn] = entry.type === 'out' ? [entry, mate] : [mate, entry];
  return { from: out.bank, to: inn.bank, amount: entry.amount, cur: entry.cur };
}
