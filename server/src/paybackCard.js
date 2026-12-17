// Draws the "payback request" card the Telegram bot sends: who owes what, your QR, and the loan dates.
// The QR itself carries only payment data, so the amount, name and dates are drawn around it.
// Everything is loaded on demand, so a card never slows the rest of the app down.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const niceDate = (ymd) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
};
// ASCII only: the card font has no riel sign, so riel is written out.
const money = (n, cur) => (cur === 'KHR' ? `${Math.round(n).toLocaleString('en-US')} riel` : `$${Number(n).toFixed(2)}`);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// The card font covers Latin letters. Other scripts (Khmer names) are left to the photo caption.
const latin = (s, fallback) => (String(s || '').replace(/[^\u0020-\u007e\u00a0-\u024f]/g, '').replace(/\s+/g, ' ').trim() || fallback);
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const unpack = async (b64) => {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
};

let ready;
async function engine() {
  ready ||= (async () => {
    const [{ initWasm, Resvg }, assets] = await Promise.all([import('@resvg/resvg-wasm'), import('./cardAssets.js')]);
    await initWasm(await unpack(assets.RESVG_WASM));
    return { Resvg, fonts: [await unpack(assets.FONT_REGULAR), await unpack(assets.FONT_BOLD)] };
  })().catch((e) => { ready = undefined; throw e; });
  return ready;
}

/** The QR as one SVG path (a square per dark module), `size` pixels wide. */
async function qrPath(text, size) {
  const { default: QRCode } = await import('qrcode');
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size, cell = size / n;
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.modules.get(y, x)) d += `M${(x * cell).toFixed(2)} ${(y * cell).toFixed(2)}h${(cell + 0.35).toFixed(2)}v${(cell + 0.35).toFixed(2)}h-${(cell + 0.35).toFixed(2)}z`;
  return d;
}

/**
 * Returns a PNG (Uint8Array).
 * loan: { person, cur, amount, left, date, dueDate, payments: [{ date, amount }] }
 */
export async function renderPaybackCard({ loan, qrText, payTo, today }) {
  const { Resvg, fonts } = await engine();
  const W = 900, PAD = 56, cur = loan.cur;
  const name = clip(latin(loan.person, 'borrower'), 18);
  const partial = loan.left < loan.amount - 0.005;
  const due = loan.dueDate ? niceDate(loan.dueDate) : 'Not set';
  const late = !!loan.dueDate && !!today && loan.dueDate < today;
  const paid = [...(loan.payments || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const shownPaid = paid.slice(-3);
  const totalPaid = paid.reduce((s, p) => s + p.amount, 0);

  const QR = 520, qrX = (W - QR) / 2;
  let y = 14;
  const parts = [];
  const text = (x, yy, s, { size = 30, weight = 400, fill = '#0f1d33', anchor = 'start' } = {}) =>
    parts.push(`<text x="${x}" y="${yy}" font-family="Inter" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`);

  // header
  y += 70;
  parts.push(`<rect x="${PAD}" y="${y - 38}" width="316" height="52" rx="26" fill="#e9f0ff"/>`);
  text(PAD + 158, y - 3, 'PAYBACK REQUEST', { size: 22, weight: 700, fill: '#1d57ca', anchor: 'middle' });
  text(W - PAD, y - 2, `for ${name}`, { size: 38, weight: 700, anchor: 'end' });
  // amount
  y += 80;
  text(W / 2, y, 'STILL OWES YOU', { size: 24, weight: 700, fill: '#586980', anchor: 'middle' });
  y += 112;
  text(W / 2, y, money(loan.left, cur), { size: 120, weight: 700, fill: '#1d57ca', anchor: 'middle' });
  if (partial) { y += 48; text(W / 2, y, `of ${money(loan.amount, cur)}`, { size: 30, fill: '#586980', anchor: 'middle' }); }
  // QR
  y += 40;
  parts.push(`<rect x="${qrX - 24}" y="${y}" width="${QR + 48}" height="${QR + 48}" rx="34" fill="#fff" stroke="#e3e9f2" stroke-width="4"/>`);
  parts.push(`<g transform="translate(${qrX} ${y + 24})"><path d="${await qrPath(qrText, QR)}" fill="#0f1d33"/></g>`);
  y += QR + 48 + 56;
  text(W / 2, y, `Pay to ${clip(latin(payTo, 'me'), 26)}`, { size: 32, weight: 700, anchor: 'middle' });
  y += 44;
  text(W / 2, y, 'Scan with any Bakong banking app', { size: 28, fill: '#586980', anchor: 'middle' });
  y += 50;
  text(W / 2, y, 'then type the amount you pay', { size: 32, weight: 700, fill: '#1d57ca', anchor: 'middle' });
  // dates
  y += 44;
  const boxW = (W - PAD * 2 - 24) / 2;
  const box = (x, label, value, fill = '#0f1d33') => {
    parts.push(`<rect x="${x}" y="${y}" width="${boxW}" height="116" rx="22" fill="#f0f4fa"/>`);
    text(x + 26, y + 42, label, { size: 22, weight: 700, fill: '#586980' });
    text(x + 26, y + 92, value, { size: 38, weight: 700, fill });
  };
  box(PAD, 'LENT ON', niceDate(loan.date) || '-');
  box(PAD + boxW + 24, 'PAY BACK BY', due + (late ? '  late' : ''), late ? '#c2365f' : '#0f1d33');
  y += 116 + 24;
  // paid back so far (always shown)
  const rows = shownPaid.length ? shownPaid.length : 1;
  const ph = 84 + rows * 46;
  parts.push(`<rect x="${PAD}" y="${y}" width="${W - PAD * 2}" height="${ph}" rx="22" fill="${paid.length ? '#e1f6ed' : '#f0f4fa'}"/>`);
  text(PAD + 26, y + 46, 'PAID BACK SO FAR', { size: 22, weight: 700, fill: paid.length ? '#0a7a5a' : '#586980' });
  if (paid.length > 1) text(W - PAD - 26, y + 46, `${money(totalPaid, cur)} total`, { size: 30, weight: 700, fill: '#0a7a5a', anchor: 'end' });
  if (!paid.length) text(PAD + 26, y + 98, 'Nothing yet', { size: 34, weight: 700, fill: '#586980' });
  shownPaid.forEach((p, i) => text(PAD + 26, y + 98 + i * 46, `${money(p.amount, cur)}  on  ${niceDate(p.date)}`, { size: 34, weight: 700, fill: '#0a7a5a' }));
  y += ph + 56;

  const H = y;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#1d57ca"/><stop offset="1" stop-color="#3a78f2"/></linearGradient></defs>
<rect width="${W}" height="${H}" fill="#ffffff"/><rect width="${W}" height="14" fill="url(#g)"/>${parts.join('')}</svg>`;
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: W }, font: { fontBuffers: fonts, defaultFontFamily: 'Inter', loadSystemFonts: false } }).render().asPng();
  return png;
}
