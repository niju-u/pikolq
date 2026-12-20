/**
 * qr.js: makes QR codes for links, on the device (no library, nothing sent anywhere).
 *   Qr.svg(text, label) returns the SVG markup, or '' if the text is too long (over 106 bytes).
 * Covers QR versions 1 to 5 in byte mode, which is plenty for a share link.
 */

const Qr = (() => {
  // Versions 1-5, each with one block: how many data and error-correction bytes fit, and the
  // error-correction level bits (0 = M, recovers about 15% damage; 1 = L, about 7%)
  const VERSIONS = [
    { data: 16, ec: 10, level: 0 },
    { data: 28, ec: 16, level: 0 },
    { data: 44, ec: 26, level: 0 },
    { data: 80, ec: 20, level: 1 },
    { data: 108, ec: 26, level: 1 },
  ];
  const QUIET = 4; // blank border scanners need, in modules

  // ---------- error correction (Reed-Solomon over GF(256)) ----------

  function gfMultiply(a, b) {
    let out = 0;
    for (let i = 7; i >= 0; i--) {
      out = (out << 1) ^ ((out >> 7) * 0x11D);
      if ((b >> i) & 1) out ^= a;
    }
    return out;
  }

  function errorCorrection(data, count) {
    // Generator polynomial: (x - 1)(x - 2)(x - 4)... with the leading 1 left out
    const generator = new Array(count).fill(0);
    generator[count - 1] = 1;
    let root = 1;
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < count; j++) {
        generator[j] = gfMultiply(generator[j], root);
        if (j + 1 < count) generator[j] ^= generator[j + 1];
      }
      root = gfMultiply(root, 2);
    }
    const rest = new Array(count).fill(0);
    data.forEach(byte => {
      const factor = byte ^ rest.shift();
      rest.push(0);
      generator.forEach((g, i) => { rest[i] ^= gfMultiply(g, factor); });
    });
    return rest;
  }

  // ---------- data ----------

  /** The text as data bytes plus error-correction bytes. */
  function codewords(bytes, version) {
    const bits = [];
    const push = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push((value >> i) & 1); };
    push(4, 4); // byte mode
    push(bytes.length, 8);
    bytes.forEach(b => push(b, 8));
    push(0, Math.min(4, version.data * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    for (let pad = 0xEC; data.length < version.data; pad ^= 0xEC ^ 0x11) data.push(pad);
    return data.concat(errorCorrection(data, version.ec));
  }

  // ---------- drawing the grid ----------

  const MASKS = [
    (x, y) => (x + y) % 2 === 0,
    (x, y) => y % 2 === 0,
    x => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];

  function drawFixedParts(size) {
    const dark = Array.from({ length: size }, () => new Array(size).fill(false));
    const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
    const set = (x, y, on) => {
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      dark[y][x] = on;
      fixed[y][x] = true;
    };
    for (let i = 0; i < size; i++) { // timing lines
      set(6, i, i % 2 === 0);
      set(i, 6, i % 2 === 0);
    }
    const square = (cx, cy, reach, isLight) => {
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) set(cx + dx, cy + dy, !isLight(Math.max(Math.abs(dx), Math.abs(dy))));
      }
    };
    [[3, 3], [size - 4, 3], [3, size - 4]].forEach(([x, y]) => square(x, y, 4, d => d === 2 || d === 4)); // corners
    if (size > 21) square(size - 7, size - 7, 2, d => d === 1); // small square near the fourth corner
    return { dark, fixed, set };
  }

  /** The 15 bits that tell the scanner the error-correction level and the mask (drawn twice). */
  function drawFormat(set, size, level, mask) {
    const value = (level << 3) | mask;
    let rest = value;
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >> 9) * 0x537);
    const bits = ((value << 10) | rest) ^ 0x5412;
    const bit = i => ((bits >> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  }

  /** Data runs up and down in pairs of columns, from the bottom right. */
  function drawData({ dark, fixed }, size, words, mask) {
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5; // skip the timing line
      const upward = ((right + 1) & 2) === 0;
      for (let step = 0; step < size; step++) {
        const y = upward ? size - 1 - step : step;
        for (const x of [right, right - 1]) {
          if (fixed[y][x]) continue;
          const on = i < words.length * 8 && ((words[i >> 3] >> (7 - (i & 7))) & 1) === 1;
          dark[y][x] = on !== MASKS[mask](x, y);
          i += 1;
        }
      }
    }
  }

  /** How hard a grid is to scan (lower is better), by the rules in the QR standard. */
  function penalty(dark) {
    const size = dark.length;
    let score = 0;
    const lines = dark.concat(dark.map((_, x) => dark.map(row => row[x])));
    lines.forEach(line => {
      const text = line.map(on => (on ? '1' : '0')).join('');
      (text.match(/0{5,}|1{5,}/g) || []).forEach(run => { score += run.length - 2; });
      for (let i = 0; i + 11 <= size; i++) {
        const part = text.slice(i, i + 11);
        if (part === '10111010000' || part === '00001011101') score += 40;
      }
    });
    for (let y = 0; y + 1 < size; y++) {
      for (let x = 0; x + 1 < size; x++) {
        if (dark[y][x] === dark[y][x + 1] && dark[y][x] === dark[y + 1][x] && dark[y][x] === dark[y + 1][x + 1]) score += 3;
      }
    }
    const share = dark.flat().filter(Boolean).length / (size * size);
    return score + Math.floor(Math.abs(share * 100 - 50) / 5) * 10;
  }

  /** The QR grid for a text: rows of true (dark) / false, or null if it's too long. */
  function grid(text) {
    const bytes = Array.from(new TextEncoder().encode(text));
    const index = VERSIONS.findIndex(v => bytes.length <= v.data - 2);
    if (index === -1) return null;
    const version = VERSIONS[index];
    const size = 21 + index * 4;
    const words = codewords(bytes, version);
    let best = null;
    MASKS.forEach((_, mask) => {
      const parts = drawFixedParts(size);
      drawFormat(parts.set, size, version.level, mask);
      drawData(parts, size, words, mask);
      const score = penalty(parts.dark);
      if (!best || score < best.score) best = { score, dark: parts.dark };
    });
    return best.dark;
  }

  /** Always dark on white with a blank border, in dark mode too, so every phone can scan it. */
  function svg(text, label) {
    const dark = grid(text);
    if (!dark) return '';
    const full = dark.length + QUIET * 2;
    const path = dark.map((row, y) => row.map((on, x) => (on ? `M${x + QUIET} ${y + QUIET}h1v1h-1z` : '')).join('')).join('');
    const name = String(label).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    return `<svg class="qr" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges" role="img" aria-label="${name}"><rect width="${full}" height="${full}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
  }

  return { grid, svg };
})();
