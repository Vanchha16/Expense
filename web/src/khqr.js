// Builds a dynamic KHQR (Bakong) payment string. Pure and offline: nothing is sent anywhere.
// The string follows the EMV merchant-presented QR layout that Bakong banks scan.

const tlv = (tag, value) => `${tag}${String(value.length).padStart(2, '0')}${value}`;
const ascii = (s, max) => String(s ?? '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, max);

/** CRC-16/CCITT-FALSE, as the QR standard requires. */
export function crc16(str) {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Splits a TLV string into [tag, value] pairs. */
function readTlv(str) {
  const out = [];
  for (let i = 0; i < str.length;) {
    const tag = str.slice(i, i + 2), len = Number(str.slice(i + 2, i + 4));
    if (!/^\d\d$/.test(tag) || !Number.isInteger(len) || i + 4 + len > str.length) throw new Error("That isn't a valid KHQR code.");
    out.push([tag, str.slice(i + 4, i + 4 + len)]);
    i += 4 + len;
  }
  return out;
}

/**
 * Learns where you receive money from a real KHQR (scan your own bank QR and paste its text).
 * Banks differ (Wing uses wing_khqr@wing plus your account number), so the account block is copied as it is.
 */
export function parseKhqr(text) {
  const s = String(text || '').trim();
  if (s.length < 30 || s.slice(-8, -4) !== '6304' || crc16(s.slice(0, -4)) !== s.slice(-4).toUpperCase()) throw new Error("That isn't a valid KHQR code. Scan your own bank QR and paste all of its text.");
  const top = readTlv(s);
  const get = (t) => top.find(([k]) => k === t)?.[1];
  const tag = ['29', '30'].find((t) => get(t) !== undefined);
  if (!tag) throw new Error('This QR has no receiving account in it.');
  const block = get(tag);
  const id = readTlv(block).find(([k]) => k === '00')?.[1] || '';
  return {
    id, acct: tag + String(block.length).padStart(2, '0') + block, name: ascii(get('59'), 25), city: ascii(get('60'), 15) || 'Phnom Penh',
    cur: get('53') === '116' ? 'KHR' : 'USD', hasAmount: get('54') !== undefined, qr: s,
  };
}

export const isBakongId = (s) => /^[a-z0-9._-]{2,32}@[a-z]{2,12}$/i.test(String(s || '').trim());

/** Dynamic KHQR: a fixed amount, a bill number, and an expiry (default 10 minutes). */
export function buildKhqr({ accountId, acct, name, city = 'Phnom Penh', amount, cur = 'USD', bill = '', now = Date.now(), ttlMs = 10 * 60 * 1000 }) {
  if (!acct && !isBakongId(accountId)) throw new Error('Paste your own bank QR so I can learn your account.');
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) throw new Error('Amount must be above 0.');
  const khr = cur === 'KHR';
  const amt = khr ? String(Math.round(n)) : n.toFixed(2);
  const extra = bill ? tlv('62', tlv('01', ascii(bill, 25).replace(/[^A-Za-z0-9-]/g, ''))) : '';
  const body = [
    tlv('00', '01'),
    tlv('01', '12'),                                  // 12 = dynamic (one-time amount)
    acct || tlv('29', tlv('00', accountId.trim().toLowerCase())),
    tlv('52', '5999'),
    tlv('53', khr ? '116' : '840'),
    tlv('54', amt),
    tlv('58', 'KH'),
    tlv('59', ascii(name, 25) || 'Payback'),
    tlv('60', ascii(city, 15) || 'Phnom Penh'),
    extra,
    tlv('99', tlv('00', String(now)) + tlv('01', String(now + ttlMs))),
  ].join('');
  const withCrcTag = body + '6304';
  return withCrcTag + crc16(withCrcTag);
}

/** A static KHQR (no amount: the payer types it) built from a saved account block. Used when the original QR text was not kept. */
export function staticKhqr({ acct, name, city = 'Phnom Penh', cur = 'USD' }) {
  const body = [
    tlv('00', '01'), tlv('01', '11'), acct, tlv('52', '5999'), tlv('53', cur === 'KHR' ? '116' : '840'), tlv('58', 'KH'),
    tlv('59', ascii(name, 25) || 'Payback'), tlv('60', ascii(city, 15) || 'Phnom Penh'),
  ].join('') + '6304';
  return body + crc16(body);
}
