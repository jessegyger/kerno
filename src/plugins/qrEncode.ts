/**
 * Zero-dependency ISO/IEC 18004 QR Code encoder & manifold-safe 2D island tracer
 * (`src/plugins/qrEncode.ts`).
 *
 * Licensed under Kerno's Apache-2.0 license. Supports UTF-8 Byte mode across
 * Versions 1–40 and all four Error Correction levels (L, M, Q, H), with full
 * Reed-Solomon GF(256) error correction, standard 8-mask penalty evaluation,
 * and connected-cell orthogonal polygon merging for fast CAD extrusion.
 */

export type QrEcLevel = 'L' | 'M' | 'Q' | 'H';

export interface QrMatrixResult {
  version: number;
  size: number;
  ecLevel: QrEcLevel;
  modules: boolean[][];
}

export interface QrIslandLoop {
  outer: [number, number][];
  holes: [number, number][][];
}

// EC codewords per block for [L, M, Q, H] indexed by version (1..40).
const ECC_CODEWORDS_PER_BLOCK: readonly (readonly number[])[] = [
  [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30], // L
  [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28], // M
  [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30], // Q
  [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30], // H
];

// Number of error correction blocks for [L, M, Q, H] indexed by version (1..40).
const NUM_ERROR_CORRECTION_BLOCKS: readonly (readonly number[])[] = [
  [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25], // L
  [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49], // M
  [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68], // Q
  [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81], // H
];

// Format bits for [L, M, Q, H] (ISO 18004 Table 12: L=01, M=00, Q=11, H=10).
const EC_FORMAT_BITS: Record<QrEcLevel, { idx: number; bits: number }> = {
  L: { idx: 0, bits: 1 },
  M: { idx: 1, bits: 0 },
  Q: { idx: 2, bits: 3 },
  H: { idx: 3, bits: 2 },
};

function totalRawDataModules(ver: number): number {
  let result = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const numAlign = Math.floor(ver / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (ver >= 7) result -= 36;
  }
  return result;
}

function numDataCodewords(ver: number, ecIdx: number): number {
  return (
    Math.floor(totalRawDataModules(ver) / 8) -
    ECC_CODEWORDS_PER_BLOCK[ecIdx]![ver]! * NUM_ERROR_CORRECTION_BLOCKS[ecIdx]![ver]!
  );
}

function alignmentPatternPositions(ver: number): number[] {
  if (ver === 1) return [];
  const numAlign = Math.floor(ver / 7) + 2;
  const step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2;
  const result = [6];
  for (let pos = ver * 4 + 10; result.length < numAlign; pos -= step) {
    result.splice(1, 0, pos);
  }
  return result;
}

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function rsComputeDivisor(degree: number): Uint8Array {
  const result = new Uint8Array(degree);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < result.length; j += 1) {
      result[j] = gfMul(result[j]!, root);
      if (j + 1 < result.length) result[j] = result[j]! ^ result[j + 1]!;
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

function rsComputeRemainder(data: Uint8Array, divisor: Uint8Array): Uint8Array {
  const result = new Uint8Array(divisor.length);
  for (const b of data) {
    const factor = b ^ result[0]!;
    result.copyWithin(0, 1);
    result[result.length - 1] = 0;
    for (let i = 0; i < result.length; i += 1) {
      result[i] = result[i]! ^ gfMul(divisor[i]!, factor);
    }
  }
  return result;
}

function appendBits(val: number, len: number, bb: number[]): void {
  for (let i = len - 1; i >= 0; i -= 1) {
    bb.push((val >>> i) & 1);
  }
}

function utf8Bytes(text: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text);
  }
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  return new Uint8Array(out);
}

function addEccAndInterleave(data: Uint8Array, ver: number, ecIdx: number): Uint8Array {
  const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[ecIdx]![ver]!;
  const blockEccLen = ECC_CODEWORDS_PER_BLOCK[ecIdx]![ver]!;
  const rawCodewords = Math.floor(totalRawDataModules(ver) / 8);
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
  const shortBlockLen = Math.floor(rawCodewords / numBlocks);

  const blocks: Uint8Array[] = [];
  const rsDiv = rsComputeDivisor(blockEccLen);
  let k = 0;
  for (let i = 0; i < numBlocks; i += 1) {
    const dataLen = shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1);
    const dat = data.subarray(k, k + dataLen);
    k += dataLen;
    const ecc = rsComputeRemainder(dat, rsDiv);
    const block = new Uint8Array(shortBlockLen + 1);
    block.set(dat, 0);
    if (i < numShortBlocks) {
      // Pad placeholder at dataLen so interleaving lines up cleanly
      block.set(ecc, dataLen + 1);
    } else {
      block.set(ecc, dataLen);
    }
    blocks.push(block);
  }

  const result: number[] = [];
  for (let i = 0; i < shortBlockLen + 1; i += 1) {
    for (let j = 0; j < numBlocks; j += 1) {
      if (i === shortBlockLen - blockEccLen && j < numShortBlocks) continue;
      result.push(blocks[j]![i]!);
    }
  }
  return new Uint8Array(result);
}

function drawFunctionPatterns(
  modules: boolean[][],
  isFunction: boolean[][],
  ver: number,
  ecBits: number,
): void {
  const size = modules.length;
  const setFn = (x: number, y: number, dark: boolean) => {
    modules[y]![x] = dark;
    isFunction[y]![x] = true;
  };

  // Timing patterns
  for (let i = 0; i < size; i += 1) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Finder patterns (3 corners)
  const drawFinder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const xx = cx + dx;
        const yy = cy + dy;
        if (xx < 0 || xx >= size || yy < 0 || yy >= size) continue;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        setFn(xx, yy, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  // Alignment patterns
  const alignPos = alignmentPatternPositions(ver);
  const nAlign = alignPos.length;
  for (let i = 0; i < nAlign; i += 1) {
    for (let j = 0; j < nAlign; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === nAlign - 1) || (i === nAlign - 1 && j === 0)) {
        continue;
      }
      const cx = alignPos[i]!;
      const cy = alignPos[j]!;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          setFn(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  // Format bits placeholder (mask 0 initially, overwritten after mask selection)
  drawFormatBits(modules, isFunction, ecBits, 0);

  // Version info (versions 7..40)
  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (ver << 12) | rem;
    for (let i = 0; i < 18; i += 1) {
      const bit = ((bits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }
}

function drawFormatBits(
  modules: boolean[][],
  isFunction: boolean[][],
  ecBits: number,
  mask: number,
): void {
  const size = modules.length;
  const setFn = (x: number, y: number, dark: boolean) => {
    modules[y]![x] = dark;
    isFunction[y]![x] = true;
  };
  const data = (ecBits << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;

  for (let i = 0; i <= 5; i += 1) setFn(8, i, ((bits >>> i) & 1) !== 0);
  setFn(8, 7, ((bits >>> 6) & 1) !== 0);
  setFn(8, 8, ((bits >>> 7) & 1) !== 0);
  setFn(7, 8, ((bits >>> 8) & 1) !== 0);
  for (let i = 9; i < 15; i += 1) setFn(14 - i, 8, ((bits >>> i) & 1) !== 0);

  for (let i = 0; i < 8; i += 1) setFn(size - 1 - i, 8, ((bits >>> i) & 1) !== 0);
  for (let i = 8; i < 15; i += 1) setFn(8, size - 15 + i, ((bits >>> i) & 1) !== 0);
  setFn(8, size - 8, true); // Fixed dark module
}

function drawCodewords(modules: boolean[][], isFunction: boolean[][], data: Uint8Array): void {
  const size = modules.length;
  let bitIdx = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunction[y]![x] && bitIdx < data.length * 8) {
          modules[y]![x] = ((data[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1) !== 0;
          bitIdx += 1;
        }
      }
    }
  }
}

function applyMask(modules: boolean[][], isFunction: boolean[][], mask: number): void {
  const size = modules.length;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (isFunction[y]![x]) continue;
      let invert = false;
      switch (mask) {
        case 0: invert = (x + y) % 2 === 0; break;
        case 1: invert = y % 2 === 0; break;
        case 2: invert = x % 3 === 0; break;
        case 3: invert = (x + y) % 3 === 0; break;
        case 4: invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
        case 5: invert = ((x * y) % 2) + ((x * y) % 3) === 0; break;
        case 6: invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
        case 7: invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0; break;
      }
      if (invert) modules[y]![x] = !modules[y]![x];
    }
  }
}

function penaltyScore(modules: boolean[][]): number {
  const size = modules.length;
  let result = 0;

  const countFinderPatterns = (hist: number[]): number => {
    const n = hist[1]!;
    const core =
      n > 0 && hist[2] === n && hist[3] === n * 3 && hist[4] === n && hist[5] === n;
    return (core && hist[0]! >= n * 4 && hist[6]! >= n ? 1 : 0) +
      (core && hist[6]! >= n * 4 && hist[0]! >= n ? 1 : 0);
  };
  const pushRun = (len: number, hist: number[]) => {
    hist.pop();
    hist.unshift(len);
  };

  // Rule 1 & 3 (rows)
  for (let y = 0; y < size; y += 1) {
    let runColor = false;
    let runX = 0;
    const hist = [0, 0, 0, 0, 0, 0, 0];
    for (let x = 0; x < size; x += 1) {
      if (modules[y]![x] === runColor) {
        runX += 1;
        if (runX === 5) result += 3;
        else if (runX > 5) result += 1;
      } else {
        pushRun(runX, hist);
        if (!runColor) result += countFinderPatterns(hist) * 40;
        runColor = modules[y]![x]!;
        runX = 1;
      }
    }
    if (runColor) {
      pushRun(runX, hist);
      pushRun(0, hist);
    } else {
      pushRun(runX + size, hist);
    }
    result += countFinderPatterns(hist) * 40;
  }

  // Rule 1 & 3 (cols)
  for (let x = 0; x < size; x += 1) {
    let runColor = false;
    let runY = 0;
    const hist = [0, 0, 0, 0, 0, 0, 0];
    for (let y = 0; y < size; y += 1) {
      if (modules[y]![x] === runColor) {
        runY += 1;
        if (runY === 5) result += 3;
        else if (runY > 5) result += 1;
      } else {
        pushRun(runY, hist);
        if (!runColor) result += countFinderPatterns(hist) * 40;
        runColor = modules[y]![x]!;
        runY = 1;
      }
    }
    if (runColor) {
      pushRun(runY, hist);
      pushRun(0, hist);
    } else {
      pushRun(runY + size, hist);
    }
    result += countFinderPatterns(hist) * 40;
  }

  // Rule 2: 2x2 blocks
  for (let y = 0; y < size - 1; y += 1) {
    for (let x = 0; x < size - 1; x += 1) {
      const c = modules[y]![x]!;
      if (c === modules[y]![x + 1] && c === modules[y + 1]![x] && c === modules[y + 1]![x + 1]) {
        result += 3;
      }
    }
  }

  // Rule 4: dark/light balance
  let dark = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (modules[y]![x]) dark += 1;
    }
  }
  const total = size * size;
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  result += Math.max(0, k) * 10;

  return result;
}

/**
 * Encode `text` (UTF-8) into a standard ISO/IEC 18004 QR Code boolean matrix.
 * `modules[row][col] === true` means a dark module; `row = 0` is the top row.
 */
export function encodeQrMatrix(
  text: string,
  options?: { ecLevel?: QrEcLevel },
): QrMatrixResult {
  const ecLevel: QrEcLevel =
    options?.ecLevel === 'L' || options?.ecLevel === 'Q' || options?.ecLevel === 'H'
      ? options.ecLevel
      : 'M';
  const ec = EC_FORMAT_BITS[ecLevel];
  const bytes = utf8Bytes(text || 'https://mycad.space');

  // Choose smallest QR version (1..40) whose data capacity holds Byte-mode payload
  let version = 1;
  let dataCapBits = 0;
  for (version = 1; version <= 40; version += 1) {
    const countBits = version <= 9 ? 8 : 16;
    const neededBits = 4 + countBits + bytes.length * 8;
    dataCapBits = numDataCodewords(version, ec.idx) * 8;
    if (neededBits <= dataCapBits) break;
  }
  if (version > 40) {
    throw new Error('QR payload is too long to fit in a Version 40 QR Code.');
  }

  const bb: number[] = [];
  // Byte mode indicator (0100)
  appendBits(0b0100, 4, bb);
  appendBits(bytes.length, version <= 9 ? 8 : 16, bb);
  for (const b of bytes) appendBits(b, 8, bb);

  // Terminator (up to 4 zero bits)
  appendBits(0, Math.min(4, dataCapBits - bb.length), bb);
  // Pad to byte boundary
  appendBits(0, (8 - (bb.length % 8)) % 8, bb);
  // Pad codewords 0xEC, 0x11
  for (let padByte = 0xec; bb.length < dataCapBits; padByte ^= 0xec ^ 0x11) {
    appendBits(padByte, 8, bb);
  }

  const dataCodewords = new Uint8Array(bb.length / 8);
  for (let i = 0; i < bb.length; i += 1) {
    dataCodewords[i >>> 3] = dataCodewords[i >>> 3]! | (bb[i]! << (7 - (i & 7)));
  }

  const allCodewords = addEccAndInterleave(dataCodewords, version, ec.idx);
  const size = version * 4 + 17;
  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  drawFunctionPatterns(modules, isFunction, version, ec.bits);
  drawCodewords(modules, isFunction, allCodewords);

  // Pick optimal mask (0..7)
  let bestMask = 0;
  let bestPenalty = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    applyMask(modules, isFunction, mask);
    drawFormatBits(modules, isFunction, ec.bits, mask);
    const p = penaltyScore(modules);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMask = mask;
    }
    applyMask(modules, isFunction, mask); // undo
  }
  applyMask(modules, isFunction, bestMask);
  drawFormatBits(modules, isFunction, ec.bits, bestMask);

  return { version, size, ecLevel, modules };
}

function signedArea2D(ring: readonly [number, number][]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const p = ring[i]!;
    const q = ring[(i + 1) % ring.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

function pointInRing2D(pt: [number, number], ring: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    if ((yi > pt[1]) !== (yj > pt[1])) {
      const xInt = ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi;
      if (pt[0] < xInt) inside = !inside;
    }
  }
  return inside;
}

/**
 * Trace connected dark cells of a QR boolean matrix into clean, manifold-safe
 * orthogonal 2D islands (`{ outer, holes }`) centered at `[0, 0]` (or `originOffset`).
 *
 * Checkerboard saddle corners (where two dark cells meet diagonally at a single vertex)
 * are resolved with a tiny inset (`cornerGapMm`) so every resulting polygon is strictly
 * simple and never produces a non-manifold pinch edge in SMLib or manifold-3d.
 */
export function traceQrIslands(
  modules: readonly (readonly boolean[])[],
  moduleSizeMm: number,
  options?: {
    originOffset?: [number, number];
    cornerGapMm?: number;
  },
): QrIslandLoop[] {
  const n = modules.length;
  if (n === 0 || !(moduleSizeMm > 1e-5)) return [];
  const ox = options?.originOffset?.[0] ?? -(n * moduleSizeMm) * 0.5;
  const oy = options?.originOffset?.[1] ?? -(n * moduleSizeMm) * 0.5;
  const eps = Math.min(moduleSizeMm * 0.04, Math.max(0, options?.cornerGapMm ?? 0.004));

  const isDark = (r: number, c: number): boolean =>
    r >= 0 && r < n && c >= 0 && c < n && Boolean(modules[r]?.[c]);

  // Grid coordinates: gx in [0..n] left->right, gy in [0..n] bottom->top.
  // QR row 0 is at the TOP (gy = n - 1 .. n) so the QR reads right-side-up in +Y!
  const darkAtGrid = (gx: number, gy: number): boolean => isDark(n - 1 - gy, gx);

  // Collect directed boundary unit edges with dark interior on the LEFT (CCW for outer, CW for holes)
  type DirEdge = { x0: number; y0: number; x1: number; y1: number; used: boolean };
  const edges: DirEdge[] = [];
  const outMap = new Map<string, DirEdge[]>();
  const key = (x: number, y: number) => `${x},${y}`;
  const addEdge = (x0: number, y0: number, x1: number, y1: number) => {
    const e: DirEdge = { x0, y0, x1, y1, used: false };
    edges.push(e);
    const k = key(x0, y0);
    const list = outMap.get(k);
    if (list) list.push(e);
    else outMap.set(k, [e]);
  };

  for (let gy = 0; gy < n; gy += 1) {
    for (let gx = 0; gx < n; gx += 1) {
      if (!darkAtGrid(gx, gy)) continue;
      // Bottom edge: (gx, gy) -> (gx+1, gy)
      if (!darkAtGrid(gx, gy - 1)) addEdge(gx, gy, gx + 1, gy);
      // Right edge: (gx+1, gy) -> (gx+1, gy+1)
      if (!darkAtGrid(gx + 1, gy)) addEdge(gx + 1, gy, gx + 1, gy + 1);
      // Top edge: (gx+1, gy+1) -> (gx, gy+1)
      if (!darkAtGrid(gx, gy + 1)) addEdge(gx + 1, gy + 1, gx, gy + 1);
      // Left edge: (gx, gy+1) -> (gx, gy)
      if (!darkAtGrid(gx - 1, gy)) addEdge(gx, gy + 1, gx, gy);
    }
  }

  // Trace loops, always turning RIGHT at 4-way saddle vertices so diagonally touching
  // dark cells never cross each other (producing strictly disjoint/nested simple loops).
  const rawLoops: [number, number][][] = [];
  for (const startEdge of edges) {
    if (startEdge.used) continue;
    const pts: [number, number][] = [];
    let cur: DirEdge | undefined = startEdge;
    let guard = 0;
    while (cur && !cur.used && guard < edges.length + 4) {
      guard += 1;
      cur.used = true;
      pts.push([cur.x0, cur.y0]);
      const candidates: DirEdge[] = (outMap.get(key(cur.x1, cur.y1)) ?? []).filter((e) => !e.used);
      if (candidates.length === 0) break;
      if (candidates.length === 1) {
        cur = candidates[0];
      } else {
        // Saddle vertex (2 outgoing edges): turn LEFT (cross > 0) to stay around the same
        // dark cell so diagonally touching dark cells separate cleanly into disjoint loops!
        const dx = cur.x1 - cur.x0;
        const dy = cur.y1 - cur.y0;
        let chosen: DirEdge = candidates[0]!;
        for (const cand of candidates) {
          const cdx = cand.x1 - cand.x0;
          const cdy = cand.y1 - cand.y0;
          const cross = dx * cdy - dy * cdx;
          if (cross > 0) {
            chosen = cand;
            break;
          }
        }
        cur = chosen;
      }
    }
    if (pts.length >= 4) rawLoops.push(pts);
  }

  // Simplify collinear vertices & slightly pull back saddle corners by `eps` into the dark side
  const toWorldRing = (gridPts: [number, number][]): [number, number][] => {
    const simplified: [number, number][] = [];
    const m = gridPts.length;
    for (let i = 0; i < m; i += 1) {
      const prev = gridPts[(i - 1 + m) % m]!;
      const curr = gridPts[i]!;
      const next = gridPts[(i + 1) % m]!;
      const dx1 = curr[0] - prev[0];
      const dy1 = curr[1] - prev[1];
      const dx2 = next[0] - curr[0];
      const dy2 = next[1] - curr[1];
      if (dx1 * dy2 - dy1 * dx2 === 0) continue; // collinear
      let wx = ox + curr[0] * moduleSizeMm;
      let wy = oy + curr[1] * moduleSizeMm;
      // Check if this grid vertex is a 2x2 checkerboard saddle
      if (eps > 0) {
        const dBL = darkAtGrid(curr[0] - 1, curr[1] - 1);
        const dBR = darkAtGrid(curr[0], curr[1] - 1);
        const dTL = darkAtGrid(curr[0] - 1, curr[1]);
        const dTR = darkAtGrid(curr[0], curr[1]);
        const isSaddle = (dBL && dTR && !dBR && !dTL) || (dBR && dTL && !dBL && !dTR);
        if (isSaddle) {
          // Pull corner slightly inward along the bisector of the incoming/outgoing left-normals
          const l1 = Math.hypot(dx1, dy1) || 1;
          const l2 = Math.hypot(dx2, dy2) || 1;
          const nx = -dy1 / l1 + -dy2 / l2;
          const ny = dx1 / l1 + dx2 / l2;
          const nl = Math.hypot(nx, ny) || 1;
          wx += (nx / nl) * eps;
          wy += (ny / nl) * eps;
        }
      }
      simplified.push([wx, wy]);
    }
    return simplified;
  };

  const outers: { ring: [number, number][]; area: number; holes: [number, number][][] }[] = [];
  const holes: { ring: [number, number][]; area: number }[] = [];

  for (const raw of rawLoops) {
    const ring = toWorldRing(raw);
    if (ring.length < 3) continue;
    const area = signedArea2D(ring);
    if (area > 1e-8) {
      outers.push({ ring, area, holes: [] });
    } else if (area < -1e-8) {
      holes.push({ ring, area: Math.abs(area) });
    }
  }

  // Assign each hole to the smallest outer loop that contains it
  for (const h of holes) {
    const sample = h.ring[0]!;
    let bestOuter: (typeof outers)[number] | null = null;
    for (const o of outers) {
      if (o.area <= h.area) continue;
      if (pointInRing2D(sample, o.ring)) {
        if (!bestOuter || o.area < bestOuter.area) bestOuter = o;
      }
    }
    if (bestOuter) {
      bestOuter.holes.push(h.ring);
    }
  }

  return outers.map((o) => ({ outer: o.ring, holes: o.holes }));
}
