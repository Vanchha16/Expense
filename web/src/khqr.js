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

export const isBakongId = (s) => /^[a-z0-9._-]{2,32}@[a-z]{2,12}$/i.test(String(s || '').trim());

/** Dynamic KHQR: a fixed amount, a bill number, and an expiry (default 10 minutes). */
export function buildKhqr({ accountId, name, city = 'Phnom Penh', amount, cur = 'USD', bill = '', now = Date.now(), ttlMs = 10 * 60 * 1000 }) {
  if (!isBakongId(accountId)) throw new Error('Type your Bakong account ID, like name@wing.');
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) throw new Error('Amount must be above 0.');
  const khr = cur === 'KHR';
  const amt = khr ? String(Math.round(n)) : n.toFixed(2);
  const extra = bill ? tlv('62', tlv('01', ascii(bill, 25).replace(/[^A-Za-z0-9-]/g, ''))) : '';
  const body = [
    tlv('00', '01'),
    tlv('01', '12'),                                  // 12 = dynamic (one-time amount)
    tlv('29', tlv('00', accountId.trim().toLowerCase())),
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
