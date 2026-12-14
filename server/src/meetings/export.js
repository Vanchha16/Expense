// Transcript exports: txt, srt and docx. Khmer line first, then English. All files are UTF-8.
import zlib from 'node:zlib';

const pad = (n, w = 2) => String(n).padStart(w, '0');
const clock = (ms) => { const s = Math.floor(ms / 1000); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; };
const srtTime = (ms) => `${clock(ms)},${pad(Math.round(ms % 1000), 3)}`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function toTxt(meeting, segs) {
  const body = segs.map((s) => `[${clock(s.startMs)}] ${s.speaker}\n${s.textKm}\n${s.textEn}\n`).join('\n');
  return `${meeting.title}\n\n${body}`;
}

export function toSrt(segs) {
  return segs.map((s, i) => {
    const end = Math.max(s.endMs, s.startMs + 500);
    return `${i + 1}\n${srtTime(s.startMs)} --> ${srtTime(end)}\n${s.textKm}\n${s.textEn}\n`;
  }).join('\n');
}

/* ---- docx: a minimal Word file, built by hand so no extra package is needed ---- */
const CRC_TABLE = (() => { // zlib.crc32 only exists in newer Node versions, so keep our own
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

function zip(files) { // files: [[name, string]]; deflate-compressed entries
  const parts = []; const central = []; let offset = 0;
  for (const [name, text] of files) {
    const nameBuf = Buffer.from(name); const raw = Buffer.from(text, 'utf8'); const data = zlib.deflateRawSync(raw);
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

const run = (text, { bold = false, color = '', khmer = false } = {}) => `<w:r><w:rPr>${
  khmer ? '<w:rFonts w:ascii="Noto Sans Khmer" w:hAnsi="Noto Sans Khmer" w:cs="Noto Sans Khmer"/>' : ''
}${bold ? '<w:b/><w:bCs/>' : ''}${color ? `<w:color w:val="${color}"/>` : ''}</w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
const para = (inner) => `<w:p>${inner}</w:p>`;

export function toDocx(meeting, segs) {
  const body = [
    para(run(meeting.title, { bold: true })),
    ...segs.flatMap((s) => [
      para(run(`[${clock(s.startMs)}] ${s.speaker}`, { color: '666666' })),
      para(run(s.textKm, { khmer: true })),
      para(run(s.textEn)),
    ]),
  ].join('');
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/document.xml', doc],
  ]);
}

export const EXPORTS = {
  txt: { type: 'text/plain; charset=utf-8', build: (m, s) => '﻿' + toTxt(m, s) },
  srt: { type: 'application/x-subrip; charset=utf-8', build: (m, s) => '﻿' + toSrt(s) },
  docx: { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', build: toDocx },
};
