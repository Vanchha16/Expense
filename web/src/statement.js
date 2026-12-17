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
    const lines = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      lines.push(...itemsToLines((await page.getTextContent()).items));
    }
    const result = parseStatement(lines.join('\n'));
    if (!result) throw new Error("Couldn't find a balance. Only text-based Wing statements are supported for now.");
    return result;
  } finally { await pdf.destroy(); }
}
