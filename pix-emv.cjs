'use strict';
// Bacen EMV BR Code Pix generator with exact CRC16-CCITT (0x1021 / init 0xFFFF)

function tlv(id, value) {
  const s = String(value);
  return id + String(s.length).padStart(2, '0') + s;
}

function crc16Ccitt(payload) {
  let crc = 0xffff;
  const buf = Buffer.from(payload, 'utf8');
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i] << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) ? (((crc << 1) ^ 0x1021) & 0xffff) : ((crc << 1) & 0xffff);
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function sanitizeAscii(text, maxLen) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 \-./]/g, '')
    .trim()
    .toUpperCase()
    .slice(0, maxLen) || 'NEXUS';
}

function buildPixBrCode({ key, merchantName, merchantCity = 'BRASIL', amountCents = 0, txid = 'ULTRABARBER' }) {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) throw new Error('PIX_KEY_REQUIRED');
  const gui = tlv('00', 'br.gov.bcb.pix');
  const keyField = tlv('01', cleanKey);
  const mai = tlv('26', gui + keyField);
  const cleanTx = String(txid || 'ULTRABARBER').replace(/[^A-Za-z0-9]/g, '').slice(0, 25) || 'ULTRABARBER';
  let body =
    tlv('00', '01') +
    mai +
    tlv('52', '0000') +
    tlv('53', '986');
  if (Number.isInteger(amountCents) && amountCents > 0) {
    body += tlv('54', (amountCents / 100).toFixed(2));
  }
  body +=
    tlv('58', 'BR') +
    tlv('59', sanitizeAscii(merchantName, 25)) +
    tlv('60', sanitizeAscii(merchantCity, 15)) +
    tlv('62', tlv('05', cleanTx)) +
    '6304';
  return body + crc16Ccitt(body);
}

module.exports = { buildPixBrCode, crc16Ccitt };
