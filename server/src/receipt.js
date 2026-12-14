// Reads the text out of a bank receipt PDF (e.g. "Share" → Telegram from the Wing, ABA or ACLEDA app),
// so it can go through the same alert reader as a forwarded message.

import { readWingStatement } from './wingStatement.js';

export const MAX_PDF_BYTES = 5 * 1024 * 1024;

export async function readBankPdf(bytes) {
  // Loaded on first use: pdf.js is large and most requests never need it.
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const firstPage = await pdf.getPage(1);
    const { items } = await firstPage.getTextContent();
    const statement = await readWingStatement(pdf, firstPage, items);
    if (statement) return { statement };
    const { text } = await extractText(pdf, { mergePages: true });
    return { text: String(text || '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n') };
  } finally {
    await pdf.destroy?.();
  }
}

/** Bank apps put the transaction id in the file name ("Transaction Detail-000234726348FKX5.pdf"). */
export function withFileRef(text, fileName) {
  const id = String(fileName || '').match(/(?:^|[-_ ])([A-Z0-9]{10,})\.pdf$/i)?.[1];
  if (!id || text.includes(id) || /transaction id|trx\.? id|reference/i.test(text)) return text;
  return `${text}\nTransaction ID: ${id}`;
}
