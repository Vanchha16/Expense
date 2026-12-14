import crypto from 'node:crypto';
import { isYmd } from './time.js';

const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const datePattern = /^(\d{1,2})-([a-z]{3})-(\d{4})$/i;
const timePattern = /^(\d{1,2}):(\d{2}):(\d{2})\s+(AM|PM)$/i;

function amountInCents(text) {
  const value = text.replace(/^−/, '-');
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(value)) return null;
  const cents = Math.round(Number(value.replaceAll(',', '')) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

function pdfCells(page, items) {
  const scale = 595 / page.getViewport({ scale: 1 }).width;
  return items.flatMap(({ str, transform }) => str?.trim()
    ? [{ value: str.trim(), x: transform[4] * scale, y: transform[5] * scale }]
    : []);
}

function headerValue(cells, label, left, right) {
  const key = cells.find((cell) => cell.x >= left && cell.x <= right && label.test(cell.value));
  return key && cells.find((cell) => cell.x > key.x + 45 && cell.x < key.x + 170 && Math.abs(cell.y - key.y) < 2)?.value;
}

function dateFrom(label) {
  const match = label.match(datePattern);
  if (!match) return null;
  const [, day, month, year] = match;
  const index = months.indexOf(month.toLowerCase());
  const date = `${year}-${String(index + 1).padStart(2, '0')}-${day.padStart(2, '0')}`;
  return isYmd(date) ? date : null;
}

function timeFrom(cells) {
  const match = cells.map(({ value }) => value.match(timePattern)).find(Boolean);
  if (!match) return null;
  const [, hour, minute, second, period] = match;
  if (+hour < 1 || +hour > 12 || +minute > 59 || +second > 59) return null;
  const localHour = (+hour % 12) + (period.toUpperCase() === 'PM' ? 12 : 0);
  return `${String(localHour).padStart(2, '0')}:${minute}:${second}`;
}

function amountsIn(cells, left, right) {
  return cells.filter(({ x }) => x >= left && x < right)
    .map(({ value }) => amountInCents(value)).filter((value) => value !== null);
}

function rowsOnPage(cells, account, cur) {
  const anchors = cells.filter(({ x, value }) => x >= 15 && x < 90 && datePattern.test(value))
    .sort((a, b) => b.y - a.y);
  return anchors.map((anchor, i) => {
    const upper = i ? (anchors[i - 1].y + anchor.y) / 2 : anchor.y + 24;
    const lower = i + 1 < anchors.length ? (anchors[i + 1].y + anchor.y) / 2 : anchor.y - 33;
    const cellsInRow = cells.filter(({ y }) => y <= upper && y > lower);
    const date = dateFrom(anchor.value);
    const time = timeFrom(cellsInRow.filter(({ x }) => x < 90));
    const debit = amountsIn(cellsInRow, 370, 430).filter(Boolean);
    const credit = amountsIn(cellsInRow, 438, 505).filter(Boolean);
    const balance = amountsIn(cellsInRow, 515, 580);
    if (!date || !time || debit.length + credit.length !== 1 || balance.length !== 1 || credit[0] < 0) return null;

    const type = debit.length ? 'out' : 'in';
    const cents = Math.abs(debit[0] ?? credit[0]);
    const note = cellsInRow.filter(({ x }) => x >= 141 && x < 365)
      .sort((a, b) => b.y - a.y || a.x - b.x).map(({ value }) => value).join(' ').slice(0, 240);
    const hash = crypto.createHash('sha256')
      .update(JSON.stringify([account, cur, date, time, type, cents, balance[0], note])).digest('hex');
    return { type, cents, cur, date, time: time.slice(0, 5), note, dedupeKey: `statement:wing:${hash}` };
  });
}

// Reconcile the two movement columns with the bank's totals before exposing any rows for review.
export async function readWingStatement(pdf, firstPage, firstItems) {
  const header = pdfCells(firstPage, firstItems);
  const cur = headerValue(header, /^account currency:?$/i, 15, 100)?.toUpperCase();
  const opening = headerValue(header, /^opening balance:?$/i, 300, 375);
  if (!cur || !opening || !header.some(({ value }) => /\bwing\b/i.test(value))) return null;

  const account = headerValue(header, /^account (?:no\.?|number):?$/i, 15, 100);
  const debitTotal = amountInCents(headerValue(header, /^(?:total )?debit:?$/i, 300, 375) || '');
  const creditTotal = amountInCents(headerValue(header, /^(?:total )?credit:?$/i, 300, 375) || '');
  if (!account || !['USD', 'KHR'].includes(cur) || debitTotal === null || creditTotal === null) return { rows: null };

  const rows = rowsOnPage(header, account, cur);
  for (let number = 2; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const { items } = await page.getTextContent();
    rows.push(...rowsOnPage(pdfCells(page, items), account, cur));
  }
  if (rows.includes(null)) return { rows: null };
  const totals = { in: 0, out: 0 };
  for (const row of rows) totals[row.type] += row.cents;
  return totals.out === Math.abs(debitTotal) && totals.in === creditTotal ? { rows } : { rows: null };
}
