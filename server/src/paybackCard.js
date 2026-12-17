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
  const W = 900, PAD = 48, cur = loan.cur;
  const name = clip(latin(loan.person, 'Borrower'), 20);
  const initials = name.split(' ').filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
  const late = !!loan.dueDate && !!today && loan.dueDate < today && loan.left > 0;
  const dueToday = !!loan.dueDate && loan.dueDate === today;
  const paid = [...(loan.payments || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const totalPaid = paid.reduce((s, p) => s + p.amount, 0);
  const pct = loan.amount > 0 ? Math.max(0, Math.min(1, totalPaid / loan.amount)) : 0;
  const shownPaid = paid.slice(-3);

  const INK = '#0f1d33', MUTED = '#5b6b82', BLUE = '#1d57ca', LINE = '#e3e9f2', SOFT = '#f3f6fb', GREEN = '#0a8a63', RED = '#d23b62';
  const parts = [];
  const text = (x, y, s, { size = 30, weight = 400, fill = INK, anchor = 'start', spacing = 0, opacity = 1 } = {}) =>
    parts.push(`<text x="${x}" y="${y}" font-family="Inter" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" letter-spacing="${spacing}" opacity="${opacity}">${esc(s)}</text>`);

  // ---- header: who owes what, and how far along the payback is
  const HEAD = 400;
  parts.push(`<rect width="${W}" height="${HEAD}" fill="url(#head)"/>`);
  parts.push(`<circle cx="${W - 70}" cy="40" r="170" fill="#ffffff" opacity="0.06"/><circle cx="${W - 10}" cy="250" r="110" fill="#ffffff" opacity="0.05"/>`);
  parts.push(`<circle cx="${PAD + 36}" cy="92" r="36" fill="#ffffff" opacity="0.18"/>`);
  text(PAD + 36, 104, initials, { size: 30, weight: 700, fill: '#fff', anchor: 'middle' });
  text(PAD + 92, 82, 'PAYBACK REQUEST', { size: 20, weight: 700, fill: '#fff', spacing: 2.5, opacity: 0.75 });
  text(PAD + 92, 120, `${name} owes you`, { size: 34, weight: 700, fill: '#fff' });
  text(PAD, 250, money(loan.left, cur), { size: 112, weight: 700, fill: '#fff', spacing: -2 });
  text(PAD, 296, totalPaid > 0 ? `left of ${money(loan.amount, cur)}` : 'nothing paid back yet', { size: 28, fill: '#fff', opacity: 0.8 });
  const barW = W - PAD * 2;
  parts.push(`<rect x="${PAD}" y="328" width="${barW}" height="14" rx="7" fill="#ffffff" opacity="0.22"/>`);
  if (pct > 0) parts.push(`<rect x="${PAD}" y="328" width="${Math.max(14, barW * pct)}" height="14" rx="7" fill="#7ff0c4"/>`);
  text(PAD, 376, `${money(totalPaid, cur)} paid back`, { size: 24, weight: 700, fill: '#fff', opacity: 0.9 });
  text(W - PAD, 376, `${Math.round(pct * 100)}%`, { size: 24, weight: 700, fill: '#fff', opacity: 0.9, anchor: 'end' });

  // ---- the QR on a raised panel
  const QR = 500, panelW = QR + 72, panelX = (W - panelW) / 2;
  let y = HEAD + 44;
  parts.push(`<rect x="${panelX}" y="${y}" width="${panelW}" height="${panelW + 96}" rx="36" fill="#fff" filter="url(#shadow)"/>`);
  parts.push(`<g transform="translate(${panelX + 36} ${y + 36})"><path d="${await qrPath(qrText, QR)}" fill="${INK}"/></g>`);
  text(W / 2, y + QR + 72 + 34, `Pay to ${clip(latin(payTo, 'me'), 26)}`, { size: 28, weight: 700, anchor: 'middle' });
  y += panelW + 96 + 56;
  text(W / 2, y, 'Scan with any Bakong banking app,', { size: 28, fill: MUTED, anchor: 'middle' });
  y += 42;
  text(W / 2, y, 'then type the amount you pay', { size: 30, weight: 700, fill: BLUE, anchor: 'middle' });

  // ---- three dates
  y += 44;
  const gap = 16, tileW = (W - PAD * 2 - gap * 2) / 3;
  const lastPaid = paid.at(-1);
  const tiles = [
    ['LENT ON', niceDate(loan.date) || '-', INK, SOFT],
    ['PAY BACK BY', loan.dueDate ? niceDate(loan.dueDate) : 'Not set', late ? RED : INK, late ? '#fdeef2' : SOFT, late ? 'LATE' : dueToday ? 'TODAY' : ''],
    ['LAST PAID', lastPaid ? niceDate(lastPaid.date) : 'Not yet', lastPaid ? GREEN : MUTED, lastPaid ? '#e6f7f0' : SOFT],
  ];
  tiles.forEach(([label, value, fill, bg, badge], i) => {
    const x = PAD + i * (tileW + gap);
    parts.push(`<rect x="${x}" y="${y}" width="${tileW}" height="112" rx="22" fill="${bg}"/>`);
    text(x + 22, y + 40, label, { size: 17, weight: 700, fill: MUTED, spacing: 1.2 });
    text(x + 22, y + 84, value, { size: 30, weight: 700, fill });
    if (badge) {
      parts.push(`<rect x="${x + tileW - 76}" y="${y + 20}" width="62" height="26" rx="13" fill="${fill}"/>`);
      text(x + tileW - 45, y + 38.5, badge, { size: 13, weight: 700, fill: '#fff', anchor: 'middle', spacing: 0.8 });
    }
  });
  y += 112 + 22;

  // ---- payback history
  const rows = Math.max(1, shownPaid.length);
  const histH = 74 + rows * 50 + (paid.length > shownPaid.length ? 34 : 0);
  parts.push(`<rect x="${PAD}" y="${y}" width="${W - PAD * 2}" height="${histH}" rx="22" fill="#fff" stroke="${LINE}" stroke-width="3"/>`);
  text(PAD + 26, y + 46, 'PAID BACK SO FAR', { size: 18, weight: 700, fill: MUTED, spacing: 1.5 });
  if (paid.length) text(W - PAD - 26, y + 46, `${paid.length} ${paid.length === 1 ? 'payment' : 'payments'}`, { size: 20, weight: 700, fill: MUTED, anchor: 'end' });
  if (!paid.length) text(PAD + 26, y + 98, 'Nothing yet', { size: 30, weight: 700, fill: MUTED });
  shownPaid.forEach((p, i) => {
    const ry = y + 98 + i * 50;
    parts.push(`<circle cx="${PAD + 36}" cy="${ry - 10}" r="9" fill="${GREEN}"/>`);
    if (i < shownPaid.length - 1) parts.push(`<rect x="${PAD + 34}" y="${ry}" width="4" height="40" fill="#bfe8d8"/>`);
    text(PAD + 62, ry, niceDate(p.date), { size: 28, fill: INK });
    text(W - PAD - 26, ry, `+${money(p.amount, cur)}`, { size: 28, weight: 700, fill: GREEN, anchor: 'end' });
  });
  if (paid.length > shownPaid.length) text(PAD + 62, y + 98 + rows * 50 - 6, `and ${paid.length - shownPaid.length} earlier`, { size: 22, fill: MUTED });
  y += histH + 40;
  text(W / 2, y, today ? `Updated ${niceDate(today)}` : '', { size: 20, fill: '#9aa7ba', anchor: 'middle' });
  y += 36;

  const H = y;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs><linearGradient id="head" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1a4fbf"/><stop offset="1" stop-color="#3b7cf4"/></linearGradient>
<filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="14" stdDeviation="20" flood-color="#1d3f8a" flood-opacity="0.18"/></filter></defs>
<rect width="${W}" height="${H}" fill="#f7f9fd"/>${parts.join('')}</svg>`;
  return new Resvg(svg, { fitTo: { mode: 'width', value: W }, font: { fontBuffers: fonts, defaultFontFamily: 'Inter', loadSystemFonts: false } }).render().asPng();
}
