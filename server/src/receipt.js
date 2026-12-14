// Reads the text out of a bank receipt PDF (e.g. "Share" → Telegram from the Wing, ABA or ACLEDA app),
// so it can go through the same alert reader as a forwarded message.

export const MAX_PDF_BYTES = 5 * 1024 * 1024;

/** Plain text of every page, one line per text line. Empty for scanned (image-only) PDFs. */
export async function pdfText(bytes) {
  // Loaded on first use: pdf.js is large and most requests never need it.
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const { text } = await extractText(pdf, { mergePages: true });
    return String(text || '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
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
