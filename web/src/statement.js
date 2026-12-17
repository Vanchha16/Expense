// Reads the balance from a bank statement PDF, entirely in the browser.
// The file is never uploaded or saved: the result only lives in component state.

const NUM = '(-?\\(?[\\d,]+(?:\\.\\d{1,2})?\\)?)';
const toNum = (s) => {
  const neg = /^-|^\(/.test(s);
  const n = Number(s.replace(/[^\d.]/g, ''));
  return neg ? -n : n;
};

/** Groups pdf.js text items into visual lines (same y, left to right). */
export function itemsToLines(items) {
  const rows = [];
  for (const it of items) {
    const text = String(it.str ?? '').trim();
    if (!text) continue;
    const y = Math.round(it.transform?.[5] ?? 0), x = it.transform?.[4] ?? 0;
    const row = rows.find((r) => Math.abs(r.y - y) <= 3);
    if (row) row.parts.push({ x, text }); else rows.push({ y, parts: [{ x, text }] });
  }
  return rows.sort((a, b) => b.y - a.y).map((r) => r.parts.sort((a, b) => a.x - b.x).map((p) => p.text).join(' '));
}

const find = (text, label) => {
  const m = text.match(new RegExp(`${label}\\s*:?\\s*${NUM}`, 'i'));
  return m ? toNum(m[1]) : null;
};


const DATE_RE = /^\d{1,2}-[A-Za-z]{3}-\d{4}$/;
const AMOUNT_RE = /^-?[\d,]+\.\d{2}$/;
// Column edges as a fraction of the page width. The table header is an image, so there is no text to read them from.
const COLS = [['date', 0.19], ['branch', 0.26], ['ref', 0.40], ['description', 0.63], ['debit', 0.74], ['credit', 0.857], ['balance', 2]];

/** Turns a raw bank description into who you paid, and what kind of payment it was. */
export function describeTx(desc) {
  const d = desc.replace(/\s+/g, ' ').trim();
  let m;
  if ((m = d.match(/^KHQR to \d+\s*(.*)$/i))) return { kind: 'KHQR payment', who: m[1] || 'Unknown' };
  if ((m = d.match(/^KHQR from\s+\d+\s*(.*?)(?:\s+(?:ABA|ACLEDA|CIMB|Wing)\b.*)?(?:\s+[0-9a-f]{8})?$/i))) return { kind: 'KHQR received', who: m[1] || 'Unknown' };
  if ((m = d.match(/^(?:Bakong|Direct Bank) Transfer to\s+\d+\s*(.*?)\s+((?:ABA|ACLEDA|CIMB|Wing|Sathapana|Canadia)[\w ]*)$/i))) return { kind: 'Bank transfer', who: `${m[1]} (${m[2]})` };
  if ((m = d.match(/^(?:Bakong|Direct Bank) Transfer from\s+\d+\s*(.*?)\s+((?:ABA|ACLEDA|CIMB|Wing|Sathapana|Canadia)[\w ]*?)(?:\s+[0-9a-f]{8})?$/i))) return { kind: 'Bank transfer received', who: `${m[1]} (${m[2]})` };
  if (/Send Money Own Account/i.test(d)) return { kind: 'Own account transfer', who: 'Your own account' };
  return { kind: 'Other', who: d };
}

/** Reads the transaction table. `pages` is [{ items, width }]; columns are found by x position so wrapped description lines stay with their row. */
export function parseTransactions(pages) {
  const out = [];
  for (const { items, width = 595 } of pages) {
    const its = items.map((it) => ({ text: String(it.str ?? '').trim(), x: it.transform?.[4] ?? 0, y: it.transform?.[5] ?? 0, w: it.width ?? 0 })).filter((i) => i.text);
    const col = (i) => { const f = (i.x + i.w / 2) / width; return COLS.find(([, edge]) => f < edge)[0]; };
    const anchors = its.filter((i) => DATE_RE.test(i.text) && col(i) === 'date').sort((a, b) => b.y - a.y);
    anchors.forEach((a, n) => {
      const top = a.y + 14, bottom = n + 1 < anchors.length ? anchors[n + 1].y + 14 : a.y - 30;
      const row = its.filter((i) => i.y <= top && i.y > bottom && i !== a);
      const cell = (k) => row.filter((i) => col(i) === k).sort((p, q) => q.y - p.y || p.x - q.x).map((i) => i.text);
      const num = (k) => { const t = cell(k).find((x) => AMOUNT_RE.test(x)); return t ? toNum(t) : null; };
      const desc = cell('description').join(' ');
      const debit = num('debit'), credit = num('credit');
      if (debit == null && credit == null) return;
      out.push({
        date: a.text, time: cell('date').find((x) => /\d:\d\d/.test(x)) || '', ref: cell('ref').join(''),
        desc, ...describeTx(desc), debit: debit == null ? null : Math.abs(debit), credit, balance: num('balance'),
      });
    });
  }
  return out;
}

/** Pulls the money you have out of a statement's text. Returns null when it isn't a statement it understands. */
export function parseStatement(text) {
  const flat = text.replace(/\s+/g, ' ');
  const available = find(flat, 'Available Balance');
  const ending = find(flat, 'Ending Balance');
  const balance = available ?? ending;
  if (balance == null) return null;
  const bank = /wing bank/i.test(flat) ? 'Wing Bank' : /\bABA\b.*statement|statement.*\bABA\b/i.test(flat) ? 'ABA Bank' : /ACLEDA.*statement|statement.*ACLEDA/i.test(flat) ? 'ACLEDA Bank' : 'Bank statement';
  const cur = (flat.match(/Account Currency\s*:?\s*([A-Z]{3})/i)?.[1] || (/\bKHR\b/.test(flat) ? 'KHR' : 'USD')).toUpperCase();
  const period = flat.match(/For period\s+(\d{1,2}-[A-Za-z]{3}-\d{4})\s*-\s*(\d{1,2}-[A-Za-z]{3}-\d{4})/i);
  const holder = flat.match(/Account Number\s*:?\s*([\d ]{4,})/i)?.[1]?.trim();
  return {
    bank, cur, balance,
    opening: find(flat, 'Opening Balance'),
    credit: find(flat, 'Total Credit'),
    debit: find(flat, 'Total Debit'),
    blocked: find(flat, 'Blocked Balance'),
    asOf: period ? period[2] : null,
    account: holder ? `••••${holder.replace(/\s/g, '').slice(-4)}` : null,
  };
}

/** Reads a PDF File in memory and returns { bank, cur, balance, ... }. Throws Error with a readable message. */
export async function readStatementFile(file, askPassword) {
  if (!file || (file.type && file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name))) throw new Error('Please choose a PDF statement.');
  if (file.size > 15 * 1024 * 1024) throw new Error('That file is too large for a statement.');
  const pdfjs = await import('pdfjs-dist/build/pdf.mjs');
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data });
  task.onPassword = (update, reason) => {
    const pw = askPassword?.(reason === 2);
    if (pw) update(pw); else task.destroy();
  };
  let pdf;
  try { pdf = await task.promise; } catch (e) {
    if (e?.name === 'PasswordException') throw new Error('This PDF is password protected.');
    throw new Error('Could not open that PDF.');
  }
  try {
    const lines = [], pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const items = (await page.getTextContent()).items;
      pages.push({ items, width: page.view[2] - page.view[0] });
      lines.push(...itemsToLines(items));
    }
    const result = parseStatement(lines.join('\n'));
    if (!result) throw new Error("Couldn't find a balance. Only text-based Wing statements are supported for now.");
    return { ...result, transactions: parseTransactions(pages) };
  } finally { await pdf.destroy(); }
}
