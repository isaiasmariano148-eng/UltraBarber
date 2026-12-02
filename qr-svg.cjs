'use strict';
// Zero-dependency ISO/IEC 18004 QR Code SVG generator (Byte mode, ECC Level L, Versions 1-10)
// Pure JS for offline-first CSP-strict rendering (Barber Portal QR, 3-min Payout QR, Pix EMV QR)

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecCount) {
  let poly = [1];
  for (let i = 0; i < ecCount; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Array(ecCount).fill(0);
  for (const byte of data) {
    const factor = byte ^ res.shift();
    res.push(0);
    for (let i = 0; i < ecCount; i++) {
      res[i] ^= gfMul(gen[i + 1], factor);
    }
  }
  return res;
}

// [version, size, dataCodewords, ecPerBlock, blocksGroup1, dataPerBlock1, blocksGroup2, dataPerBlock2, alignCenters]
const VERSION_TABLE = [
  null,
  [1, 21, 19, 7, 1, 19, 0, 0, []],
  [2, 25, 34, 10, 1, 34, 0, 0, [6, 18]],
  [3, 29, 55, 15, 1, 55, 0, 0, [6, 22]],
  [4, 33, 80, 20, 1, 80, 0, 0, [6, 26]],
  [5, 37, 108, 26, 1, 108, 0, 0, [6, 30]],
  [6, 41, 136, 18, 2, 68, 0, 0, [6, 34]],
  [7, 45, 156, 20, 2, 78, 0, 0, [6, 22, 38]],
  [8, 49, 194, 24, 2, 97, 0, 0, [6, 24, 42]],
  [9, 53, 232, 30, 2, 116, 0, 0, [6, 26, 46]],
  [10, 57, 274, 18, 2, 68, 2, 69, [6, 28, 50]]
];

function chooseVersion(byteLen) {
  for (let v = 1; v < VERSION_TABLE.length; v++) {
    const cap = VERSION_TABLE[v][2];
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    const maxBytes = Math.floor((cap * 8 - headerBits) / 8);
    if (byteLen <= maxBytes) return v;
  }
  throw new Error('QR_PAYLOAD_TOO_LONG');
}

function encodeData(bytes, ver) {
  const [, , totalData, ecPerBlock, b1, d1, b2, d2] = VERSION_TABLE[ver];
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, ver <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  const capBits = totalData * 8;
  for (let i = 0; i < 4 && bits.length < capBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const pads = [0xec, 0x11];
  let pi = 0;
  while (bits.length < capBits) {
    pushBits(pads[pi++ % 2], 8);
  }
  const dataCW = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    dataCW.push(byte);
  }

  const blocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < b1; i++) {
    const blk = dataCW.slice(offset, offset + d1);
    offset += d1;
    blocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }
  for (let i = 0; i < b2; i++) {
    const blk = dataCW.slice(offset, offset + d2);
    offset += d2;
    blocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }

  const out = [];
  const maxD = Math.max(d1, d2);
  for (let i = 0; i < maxD; i++) {
    for (const blk of blocks) if (i < blk.length) out.push(blk[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecBlocks) out.push(ec[i]);
  }
  return out;
}

function buildMatrix(text) {
  const bytes = Array.from(Buffer.from(String(text || ''), 'utf8'));
  const ver = chooseVersion(bytes.length);
  const [, size, , , , , , , align] = VERSION_TABLE[ver];
  const m = Array.from({ length: size }, () => new Int8Array(size)); // 0 empty, 1 dark, -1 light
  const fn = Array.from({ length: size }, () => new Uint8Array(size));

  const setFn = (r, c, dark) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      m[r][c] = dark ? 1 : -1;
      fn[r][c] = 1;
    }
  };

  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inside &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFn(r, c, dark);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const r of align) {
    for (const c of align) {
      if (fn[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFn(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      if (!fn[8][i]) fn[8][i] = 1;
      if (!fn[i][8]) fn[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    fn[8][size - 1 - i] = 1;
    fn[size - 1 - i][8] = 1;
  }
  setFn(size - 8, 8, true);

  // Version info for ver >= 7
  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const vbits = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = ((vbits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  // Place data bits with mask 0 ((r + c) % 2 === 0)
  const codewords = encodeData(bytes, ver);
  const allBits = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) allBits.push((cw >>> i) & 1);
  }
  let bi = 0;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const r = upward ? size - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (fn[r][c]) continue;
        let bit = bi < allBits.length ? allBits[bi++] : 0;
        if ((r + c) % 2 === 0) bit ^= 1; // Mask 0
        m[r][c] = bit ? 1 : -1;
      }
    }
    upward = !upward;
  }

  // Format bits for ECC Level L (01) + Mask 0 (000) -> 01000 = 8 -> BCH + XOR 0x5412 = 0x77C4
  const fmt = 0x77c4;
  const fbit = (i) => ((fmt >>> i) & 1) === 1;
  const coords1 = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
  ];
  for (let i = 0; i < 15; i++) {
    const dark = fbit(14 - i);
    m[coords1[i][0]][coords1[i][1]] = dark ? 1 : -1;
  }
  for (let i = 0; i < 8; i++) m[8][size - 1 - i] = fbit(i) ? 1 : -1;
  for (let i = 0; i < 7; i++) m[size - 7 + i][8] = fbit(14 - i) ? 1 : -1;

  return m;
}

function generateQrSvg(text, pxSize = 220) {
  const m = buildMatrix(text);
  const n = m.length;
  const quiet = 3;
  const total = n + quiet * 2;
  const rects = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (m[r][c] === 1) {
        rects.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pxSize}" height="${pxSize}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${rects.join('')}" fill="#111111"/></svg>`;
}

module.exports = { generateQrSvg };
