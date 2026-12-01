/**
 * Pure-TypeScript SVG parser and non-destructive simplifier for CAD sketching.
 * Runs identically in Node tests, Web Workers, and the browser without DOMParser.
 */

export type Vec2 = [number, number];

export interface SvgPolyline {
  points: Vec2[];
  closed: boolean;
}

export interface SvgSimplifyOptions {
  /**
   * 0 = ultra-coarse (max line reduction), 100 = high fidelity (near-original).
   * Ignored when `toleranceMm` is explicitly provided.
   */
  detail?: number;
  /** Explicit simplification tolerance in mm (overrides `detail`). */
  toleranceMm?: number;
  /** Merge consecutive segments whose direction turns less than this angle (deg). */
  collinearDeg?: number;
  /** Drop tiny paths whose bounding box max dimension is smaller than this (mm). */
  minSizeMm?: number;
  /** Snap endpoints closer than this distance (mm) to close tiny gaps for extrusion. */
  closeGapMm?: number;
}

export interface SvgSimplifyResult {
  widthMm: number;
  heightMm: number;
  aspectRatio: number;
  originalPaths: SvgPolyline[];
  paths: SvgPolyline[];
  originalSegmentCount: number;
  simplifiedSegmentCount: number;
  originalPointCount: number;
  simplifiedPointCount: number;
  closedLoopCount: number;
  openPathCount: number;
  simplifiedSvg: string;
}

type Mat2D = [number, number, number, number, number, number]; // [a, b, c, d, e, f]

const IDENTITY: Mat2D = [1, 0, 0, 1, 0, 0];

function mulMat(m1: Mat2D, m2: Mat2D): Mat2D {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMat(m: Mat2D, p: Vec2): Vec2 {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
}

function parseTransform(raw: string | undefined): Mat2D {
  if (!raw || !raw.trim()) return IDENTITY;
  let cur: Mat2D = IDENTITY;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const fn = m[1].toLowerCase();
    const nums = (m[2].match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
    let next: Mat2D | null = null;
    if (fn === 'matrix' && nums.length >= 6) {
      next = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    } else if (fn === 'translate' && nums.length >= 1) {
      next = [1, 0, 0, 1, nums[0], nums[1] ?? 0];
    } else if (fn === 'scale' && nums.length >= 1) {
      const sx = nums[0];
      const sy = nums[1] ?? sx;
      next = [sx, 0, 0, sy, 0, 0];
    } else if (fn === 'rotate' && nums.length >= 1) {
      const rad = (nums[0] * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      if (nums.length >= 3) {
        const cx = nums[1];
        const cy = nums[2];
        next = mulMat(
          mulMat([1, 0, 0, 1, cx, cy], [cos, sin, -sin, cos, 0, 0]),
          [1, 0, 0, 1, -cx, -cy],
        );
      } else {
        next = [cos, sin, -sin, cos, 0, 0];
      }
    } else if (fn === 'skewx' && nums.length >= 1) {
      next = [1, 0, Math.tan((nums[0] * Math.PI) / 180), 1, 0, 0];
    } else if (fn === 'skewy' && nums.length >= 1) {
      next = [1, Math.tan((nums[0] * Math.PI) / 180), 0, 1, 0, 0];
    }
    if (next) cur = mulMat(cur, next);
  }
  return cur;
}

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseXmlNodes(svgText: string): XmlNode | null {
  const cleaned = svgText
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '');

  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  const tagRe = /<\s*(\/?)\s*([a-zA-Z_:][\w:.-]*)([^>]*?)(\/?)\s*>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(cleaned)) !== null) {
    const isClose = m[1] === '/';
    const tag = m[2].toLowerCase().replace(/^.*:/, '');
    const attrStr = m[3] ?? '';
    const isSelfClose = m[4] === '/';

    if (isClose) {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const node: XmlNode = {
      tag,
      attrs: parseAttributes(attrStr),
      children: [],
    };
    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
    } else if (tag === 'svg') {
      root = node;
    }
    if (!isSelfClose) {
      stack.push(node);
    }
  }
  return root;
}

function parseLengthToMm(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = raw.trim().match(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*(mm|cm|m|in|pt|pc|px)?$/i);
  if (!m) return null;
  const val = Number(m[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = (m[2] ?? 'px').toLowerCase();
  const PX_TO_MM = 25.4 / 96;
  switch (unit) {
    case 'mm':
      return val;
    case 'cm':
      return val * 10;
    case 'm':
      return val * 1000;
    case 'in':
      return val * 25.4;
    case 'pt':
      return (val * 25.4) / 72;
    case 'pc':
      return (val * 25.4) / 6;
    case 'px':
    default:
      return val * PX_TO_MM;
  }
}

function parseViewBox(raw: string | undefined): { x: number; y: number; w: number; h: number } | null {
  if (!raw) return null;
  const nums = (raw.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
  if (nums.length < 4 || !(nums[2] > 0) || !(nums[3] > 0)) return null;
  return { x: nums[0], y: nums[1], w: nums[2], h: nums[3] };
}

function parsePointsAttr(raw: string | undefined): Vec2[] {
  if (!raw) return [];
  const nums = (raw.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
  const pts: Vec2[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    pts.push([nums[i], nums[i + 1]]);
  }
  return pts;
}

function sampleCubic(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, steps: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const u = 1 - t;
    out.push([
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return out;
}

function sampleQuad(p0: Vec2, p1: Vec2, p2: Vec2, steps: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const u = 1 - t;
    out.push([
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ]);
  }
  return out;
}

function sampleSvgArc(
  p0: Vec2,
  rxIn: number,
  ryIn: number,
  xAxisRotDeg: number,
  largeArc: boolean,
  sweep: boolean,
  p1: Vec2,
  maxSegAngleRad = (10 * Math.PI) / 180,
): Vec2[] {
  if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < 1e-9) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9) return [p1];

  const phi = (xAxisRotDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx2 = (p0[0] - p1[0]) / 2;
  const dy2 = (p0[1] - p1[1]) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const rxSq = rx * rx;
  const rySq = ry * ry;
  const x1pSq = x1p * x1p;
  const y1pSq = y1p * y1p;
  const lambda = x1pSq / rxSq + y1pSq / rySq;
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1pSq - ry2 * x1pSq);
  const den = rx2 * y1pSq + ry2 * x1pSq;
  const factor = den > 1e-12 ? Math.sqrt(num / den) * (largeArc === sweep ? -1 : 1) : 0;
  const cxp = (factor * rx * y1p) / ry;
  const cyp = (factor * -ry * x1p) / rx;

  const cx = cosPhi * cxp - sinPhi * cyp + (p0[0] + p1[0]) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (p0[1] + p1[1]) / 2;

  const vecAngle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const cos = len > 1e-12 ? Math.max(-1, Math.min(1, dot / len)) : 1;
    const sign = ux * vy - uy * vx < 0 ? -1 : 1;
    return sign * Math.acos(cos);
  };

  const theta1 = vecAngle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = vecAngle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweep && dTheta < 0) dTheta += 2 * Math.PI;

  const steps = Math.max(4, Math.ceil(Math.abs(dTheta) / maxSegAngleRad));
  const pts: Vec2[] = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = theta1 + (dTheta * i) / steps;
    const xr = rx * Math.cos(t);
    const yr = ry * Math.sin(t);
    pts.push([cosPhi * xr - sinPhi * yr + cx, sinPhi * xr + cosPhi * yr + cy]);
  }
  return pts;
}

type PathToken = string | number;

function tokenizePathD(d: string): PathToken[] {
  const tokens: PathToken[] = [];
  let i = 0;
  const n = d.length;
  const isSpaceOrComma = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',';

  let lastCmd = '';
  let argIndexInCmd = 0;

  while (i < n) {
    const ch = d[i];
    if (isSpaceOrComma(ch)) {
      i += 1;
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      tokens.push(ch);
      lastCmd = ch;
      argIndexInCmd = 0;
      i += 1;
      continue;
    }
    // Arc flags (args 3 and 4 of A/a) can be concatenated as '01' with no separator
    const upper = lastCmd.toUpperCase();
    if (upper === 'A' && (argIndexInCmd % 7 === 3 || argIndexInCmd % 7 === 4) && (ch === '0' || ch === '1')) {
      tokens.push(Number(ch));
      argIndexInCmd += 1;
      i += 1;
      continue;
    }
    const numMatch = d.slice(i).match(/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/);
    if (numMatch) {
      tokens.push(Number(numMatch[0]));
      argIndexInCmd += 1;
      i += numMatch[0].length;
    } else {
      i += 1;
    }
  }
  return tokens;
}

function parsePathD(d: string, curveSteps = 16): SvgPolyline[] {
  const tokens = tokenizePathD(d);
  const out: SvgPolyline[] = [];
  let cur: Vec2[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCmd = '';
  let lastC2: Vec2 | null = null;
  let lastQ1: Vec2 | null = null;

  let idx = 0;
  const nextNum = (): number | null => {
    if (idx >= tokens.length || typeof tokens[idx] !== 'number') return null;
    return tokens[idx++] as number;
  };
  const flush = (closed: boolean) => {
    if (cur.length >= 2) {
      out.push({ points: cur, closed });
    }
    cur = [];
  };

  while (idx < tokens.length) {
    const tok = tokens[idx];
    let cmd: string;
    if (typeof tok === 'string') {
      cmd = tok;
      idx += 1;
    } else {
      cmd = lastCmd === 'M' ? 'L' : lastCmd === 'm' ? 'l' : lastCmd;
    }
    if (!cmd) break;

    const upper = cmd.toUpperCase();
    const rel = cmd !== upper;

    if (upper === 'Z') {
      flush(true);
      cx = sx;
      cy = sy;
      lastC2 = null;
      lastQ1 = null;
      lastCmd = cmd;
      continue;
    }

    if (upper === 'M') {
      const x = nextNum();
      const y = nextNum();
      if (x === null || y === null) break;
      flush(false);
      cx = rel ? cx + x : x;
      cy = rel ? cy + y : y;
      sx = cx;
      sy = cy;
      cur = [[cx, cy]];
      lastC2 = null;
      lastQ1 = null;
      lastCmd = cmd;
      continue;
    }

    if (upper === 'L') {
      const x = nextNum();
      const y = nextNum();
      if (x === null || y === null) break;
      cx = rel ? cx + x : x;
      cy = rel ? cy + y : y;
      if (cur.length === 0) cur.push([cx, cy]);
      else cur.push([cx, cy]);
      lastC2 = null;
      lastQ1 = null;
      lastCmd = cmd;
      continue;
    }

    if (upper === 'H') {
      const x = nextNum();
      if (x === null) break;
      cx = rel ? cx + x : x;
      cur.push([cx, cy]);
      lastC2 = null;
      lastQ1 = null;
      lastCmd = cmd;
      continue;
    }

    if (upper === 'V') {
      const y = nextNum();
      if (y === null) break;
      cy = rel ? cy + y : y;
      cur.push([cx, cy]);
      lastC2 = null;
      lastQ1 = null;
      lastCmd = cmd;
      continue;
    }

    if (upper === 'C') {
      const x1 = nextNum();
      const y1 = nextNum();
      const x2 = nextNum();
      const y2 = nextNum();
      const x = nextNum();
      const y = nextNum();
      if (x1 === null || y1 === null || x2 === null || y2 === null || x === null || y === null) break;
      const p1: Vec2 = [rel ? cx + x1 : x1, rel ? cy + y1 : y1];
      const p2: Vec2 = [rel ? cx + x2 : x2, rel ? cy + y2 : y2];
      const p3: Vec2 = [rel ? cx + x : x, rel ? cy + y : y];
      cur.push(...sampleCubic([cx, cy], p1, p2, p3, curveSteps));
      cx = p3[0];
      cy = p3[1];
      lastC2 = p2;
      lastQ1 = null;
      lastCmd = cmd;
      continue;
    }

    if (upper === 'S') {
      const x2 = nextNum();
      const y2 = nextNum();
      const x = nextNum();
      const y = nextNum();
      if (x2 === null || y2 === null || x === null || y === null) break;
      const p1: Vec2 =
        lastCmd.toUpperCase() === 'C' || lastCmd.toUpperCase() === 'S'
          ? lastC2
            ? [2 * cx - lastC2[0], 2 * cy - lastC2[1]]
            : [cx, cy]
          : [cx, cy];
      const p2: Vec2 = [rel ? cx + x2 : x2, rel ? cy + y2 : y2];
      const p3: Vec2 = [rel ? cx + x : x, rel ? cy + y : y];
      cur.push(...sampleCubic([cx, cy], p1, p2, p3, curveSteps));
      cx = p3[0];
      cy = p3[1];
      lastC2 = p2;
      lastQ1 = null;
      lastCmd = cmd;
      continue;
    }

    if (upper === 'Q') {
      const x1 = nextNum();
      const y1 = nextNum();
      const x = nextNum();
      const y = nextNum();
      if (x1 === null || y1 === null || x === null || y === null) break;
      const p1: Vec2 = [rel ? cx + x1 : x1, rel ? cy + y1 : y1];
      const p2: Vec2 = [rel ? cx + x : x, rel ? cy + y : y];
      cur.push(...sampleQuad([cx, cy], p1, p2, curveSteps));
      cx = p2[0];
      cy = p2[1];
      lastQ1 = p1;
      lastC2 = null;
      lastCmd = cmd;
      continue;
    }

    if (upper === 'T') {
      const x = nextNum();
      const y = nextNum();
      if (x === null || y === null) break;
      const p1: Vec2 =
        lastCmd.toUpperCase() === 'Q' || lastCmd.toUpperCase() === 'T'
          ? lastQ1
            ? [2 * cx - lastQ1[0], 2 * cy - lastQ1[1]]
            : [cx, cy]
          : [cx, cy];
      const p2: Vec2 = [rel ? cx + x : x, rel ? cy + y : y];
      cur.push(...sampleQuad([cx, cy], p1, p2, curveSteps));
      cx = p2[0];
      cy = p2[1];
      lastQ1 = p1;
      lastC2 = null;
      lastCmd = cmd;
      continue;
    }

    if (upper === 'A') {
      const rx = nextNum();
      const ry = nextNum();
      const rot = nextNum();
      const large = nextNum();
      const sweep = nextNum();
      const x = nextNum();
      const y = nextNum();
      if (rx === null || ry === null || rot === null || large === null || sweep === null || x === null || y === null) {
        break;
      }
      const p3: Vec2 = [rel ? cx + x : x, rel ? cy + y : y];
      cur.push(...sampleSvgArc([cx, cy], rx, ry, rot, large !== 0, sweep !== 0, p3));
      cx = p3[0];
      cy = p3[1];
      lastC2 = null;
      lastQ1 = null;
      lastCmd = cmd;
      continue;
    }

    break;
  }

  flush(false);
  return out;
}

function buildIdMap(node: XmlNode, out: Map<string, XmlNode>): void {
  if (node.attrs.id) out.set(node.attrs.id, node);
  for (const child of node.children) buildIdMap(child, out);
}

function rectToPolyline(attrs: Record<string, string>): SvgPolyline | null {
  const x = Number(attrs.x ?? 0);
  const y = Number(attrs.y ?? 0);
  const w = Number(attrs.width ?? 0);
  const h = Number(attrs.height ?? 0);
  if (!(w > 0) || !(h > 0)) return null;
  let rx = Number(attrs.rx ?? attrs.ry ?? 0);
  let ry = Number(attrs.ry ?? attrs.rx ?? 0);
  rx = Math.max(0, Math.min(rx, w / 2));
  ry = Math.max(0, Math.min(ry, h / 2));
  if (rx <= 1e-5 || ry <= 1e-5) {
    return {
      points: [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
      ],
      closed: true,
    };
  }
  const pts: Vec2[] = [];
  const corner = (cx: number, cy: number, a0: number, a1: number) => {
    for (let i = 0; i <= 6; i += 1) {
      const a = a0 + ((a1 - a0) * i) / 6;
      pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
  };
  corner(x + w - rx, y + ry, -Math.PI / 2, 0);
  corner(x + w - rx, y + h - ry, 0, Math.PI / 2);
  corner(x + rx, y + h - ry, Math.PI / 2, Math.PI);
  corner(x + rx, y + ry, Math.PI, (3 * Math.PI) / 2);
  return { points: pts, closed: true };
}

function ellipseToPolyline(cx: number, cy: number, rx: number, ry: number, steps = 48): SvgPolyline | null {
  if (!(rx > 0) || !(ry > 0)) return null;
  const points: Vec2[] = [];
  for (let i = 0; i < steps; i += 1) {
    const a = (2 * Math.PI * i) / steps;
    points.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return { points, closed: true };
}

function collectNodePaths(
  node: XmlNode,
  parentMat: Mat2D,
  idMap: Map<string, XmlNode>,
  out: SvgPolyline[],
  depth = 0,
): void {
  if (depth > 32) return;
  if (node.tag === 'defs' || node.tag === 'clippath' || node.tag === 'mask' || node.tag === 'style') return;
  if (node.attrs.display === 'none' || node.attrs.visibility === 'hidden') return;

  const mat = mulMat(parentMat, parseTransform(node.attrs.transform));
  const addPoly = (poly: SvgPolyline | null) => {
    if (!poly || poly.points.length < 2) return;
    out.push({
      points: poly.points.map((p) => applyMat(mat, p)),
      closed: poly.closed,
    });
  };

  if (node.tag === 'path' && node.attrs.d) {
    for (const p of parsePathD(node.attrs.d)) addPoly(p);
  } else if (node.tag === 'rect') {
    addPoly(rectToPolyline(node.attrs));
  } else if (node.tag === 'circle') {
    addPoly(
      ellipseToPolyline(
        Number(node.attrs.cx ?? 0),
        Number(node.attrs.cy ?? 0),
        Number(node.attrs.r ?? 0),
        Number(node.attrs.r ?? 0),
      ),
    );
  } else if (node.tag === 'ellipse') {
    addPoly(
      ellipseToPolyline(
        Number(node.attrs.cx ?? 0),
        Number(node.attrs.cy ?? 0),
        Number(node.attrs.rx ?? 0),
        Number(node.attrs.ry ?? 0),
      ),
    );
  } else if (node.tag === 'line') {
    const x1 = Number(node.attrs.x1 ?? 0);
    const y1 = Number(node.attrs.y1 ?? 0);
    const x2 = Number(node.attrs.x2 ?? 0);
    const y2 = Number(node.attrs.y2 ?? 0);
    addPoly({ points: [[x1, y1], [x2, y2]], closed: false });
  } else if (node.tag === 'polyline') {
    const pts = parsePointsAttr(node.attrs.points);
    if (pts.length >= 2) addPoly({ points: pts, closed: false });
  } else if (node.tag === 'polygon') {
    const pts = parsePointsAttr(node.attrs.points);
    if (pts.length >= 2) addPoly({ points: pts, closed: true });
  } else if (node.tag === 'use') {
    const href = (node.attrs.href ?? node.attrs['xlink:href'] ?? '').replace(/^#/, '');
    const target = href ? idMap.get(href) : undefined;
    if (target) {
      const tx = Number(node.attrs.x ?? 0);
      const ty = Number(node.attrs.y ?? 0);
      const useMat = tx || ty ? mulMat(mat, [1, 0, 0, 1, tx, ty]) : mat;
      collectNodePaths(target, useMat, idMap, out, depth + 1);
    }
  }

  for (const child of node.children) {
    collectNodePaths(child, mat, idMap, out, depth + 1);
  }
}

function dedupePolyline(pts: Vec2[], closed: boolean, eps = 1e-4): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > eps) {
      out.push(p);
    }
  }
  if (closed && out.length >= 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= eps) {
      out.pop();
    }
  }
  return out;
}

function pointToSegDist(p: Vec2, a: Vec2, b: Vec2): number {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / lenSq));
  return Math.hypot(p[0] - (a[0] + t * vx), p[1] - (a[1] + t * vy));
}

function rdpOpen(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length <= 2 || tol <= 0) return pts;
  let maxDist = 0;
  let index = 0;
  const first = pts[0];
  const last = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i += 1) {
    const d = pointToSegDist(pts[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > tol) {
    const left = rdpOpen(pts.slice(0, index + 1), tol);
    const right = rdpOpen(pts.slice(index), tol);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function rdpClosed(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length <= 3 || tol <= 0) return pts;
  // Find furthest pair / furthest from vertex 0 so closed seam doesn't distort
  let splitIdx = 1;
  let maxD = -1;
  for (let i = 1; i < pts.length; i += 1) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > maxD) {
      maxD = d;
      splitIdx = i;
    }
  }
  const half1 = rdpOpen(pts.slice(0, splitIdx + 1), tol);
  const half2 = rdpOpen([...pts.slice(splitIdx), pts[0]], tol);
  const combined = [...half1.slice(0, -1), ...half2.slice(0, -1)];
  return combined.length >= 3 ? combined : pts;
}

function mergeCollinear(pts: Vec2[], closed: boolean, angleDeg: number): Vec2[] {
  if (angleDeg <= 0 || pts.length < (closed ? 4 : 3)) return pts;
  const cosThresh = Math.cos((angleDeg * Math.PI) / 180);
  let cur = pts.slice();
  let changed = true;
  while (changed && cur.length >= (closed ? 4 : 3)) {
    changed = false;
    const next: Vec2[] = [];
    const n = cur.length;
    for (let i = 0; i < n; i += 1) {
      if (!closed && (i === 0 || i === n - 1)) {
        next.push(cur[i]);
        continue;
      }
      const prev = cur[(i - 1 + n) % n];
      const pt = cur[i];
      const nxt = cur[(i + 1) % n];
      const v1x = pt[0] - prev[0];
      const v1y = pt[1] - prev[1];
      const v2x = nxt[0] - pt[0];
      const v2y = nxt[1] - pt[1];
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 1e-6 || l2 < 1e-6) {
        changed = true;
        continue;
      }
      const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
      if (dot >= cosThresh) {
        changed = true;
        continue;
      }
      next.push(pt);
    }
    cur = next;
  }
  return cur;
}

export function countPolylineSegments(paths: readonly SvgPolyline[]): { segments: number; points: number; closed: number; open: number } {
  let segments = 0;
  let points = 0;
  let closed = 0;
  let open = 0;
  for (const p of paths) {
    points += p.points.length;
    if (p.closed && p.points.length >= 3) {
      segments += p.points.length;
      closed += 1;
    } else if (p.points.length >= 2) {
      segments += p.points.length - 1;
      open += 1;
    }
  }
  return { segments, points, closed, open };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function formatSimplifiedSvg(paths: readonly SvgPolyline[], widthMm: number, heightMm: number): string {
  const w = round3(Math.max(widthMm, 1));
  const h = round3(Math.max(heightMm, 1));
  const dParts: string[] = [];
  for (const path of paths) {
    if (path.points.length < 2) continue;
    const cmds = path.points.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${round3(x)},${round3(h - y)}`);
    if (path.closed) cmds.push('Z');
    dParts.push(`<path d="${cmds.join(' ')}" fill="none" stroke="currentColor" stroke-width="0.5"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">\n  ${dParts.join('\n  ')}\n</svg>\n`;
}

/** Map 0..100 detail slider to an intuitive simplification tolerance relative to size. */
export function detailToToleranceMm(detail: number, maxDimMm: number): number {
  const clamped = Math.max(0, Math.min(100, detail));
  if (clamped >= 99) return 0;
  // Exponential curve: 100 -> 0, 75 -> subtle, 50 -> medium, 0 -> aggressive ~3.5% of max dim
  const t = (100 - clamped) / 100;
  return maxDimMm * 0.035 * Math.pow(t, 2.1);
}

/** Parse and non-destructively simplify an SVG string into CAD-ready UV polylines (Y-up, mm). */
export function simplifySvgDocument(rawSvg: string, options: SvgSimplifyOptions = {}): SvgSimplifyResult {
  const root = parseXmlNodes(rawSvg);
  if (!root) {
    throw new Error('Could not find an <svg> element in that file.');
  }
  const idMap = new Map<string, XmlNode>();
  buildIdMap(root, idMap);

  const rawPaths: SvgPolyline[] = [];
  collectNodePaths(root, IDENTITY, idMap, rawPaths, 0);
  if (rawPaths.length === 0) {
    throw new Error('This SVG contains no vector paths or shapes.');
  }

  // Compute physical scale from <svg> width/height + viewBox
  const vb = parseViewBox(root.attrs.viewbox);
  const wMmAttr = parseLengthToMm(root.attrs.width);
  const hMmAttr = parseLengthToMm(root.attrs.height);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of rawPaths) {
    for (const [x, y] of p.points) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  const geomW = Math.max(maxX - minX, 1e-6);
  const geomH = Math.max(maxY - minY, 1e-6);

  let scaleX = 25.4 / 96;
  let scaleY = 25.4 / 96;
  if (vb && wMmAttr && hMmAttr) {
    scaleX = wMmAttr / vb.w;
    scaleY = hMmAttr / vb.h;
  } else if (vb && wMmAttr) {
    scaleX = wMmAttr / vb.w;
    scaleY = scaleX;
  } else if (vb && hMmAttr) {
    scaleY = hMmAttr / vb.h;
    scaleX = scaleY;
  } else if (wMmAttr && hMmAttr) {
    scaleX = wMmAttr / geomW;
    scaleY = hMmAttr / geomH;
  } else if (wMmAttr) {
    scaleX = wMmAttr / geomW;
    scaleY = scaleX;
  } else if (hMmAttr) {
    scaleY = hMmAttr / geomH;
    scaleX = scaleY;
  }

  // Normalize to [0, 0]..[widthMm, heightMm] with Y-up (SVG Y goes down)
  const normalizedOriginal: SvgPolyline[] = [];
  for (const p of rawPaths) {
    const mapped = p.points.map(([x, y]): Vec2 => [
      (x - minX) * scaleX,
      (maxY - y) * scaleY,
    ]);
    const cleaned = dedupePolyline(mapped, p.closed, 1e-4);
    if (cleaned.length >= (p.closed ? 3 : 2)) {
      normalizedOriginal.push({ points: cleaned, closed: p.closed });
    }
  }

  const widthMm = Math.max(geomW * scaleX, 0.1);
  const heightMm = Math.max(geomH * scaleY, 0.1);
  const maxDim = Math.max(widthMm, heightMm);

  const tol =
    options.toleranceMm !== undefined
      ? Math.max(0, options.toleranceMm)
      : detailToToleranceMm(options.detail ?? 80, maxDim);
  const collinearDeg = options.collinearDeg ?? (tol > 0 ? 4 : 0);
  const minSizeMm = options.minSizeMm ?? 0;
  const closeGapMm = options.closeGapMm ?? 0.05;

  const simplified: SvgPolyline[] = [];
  for (const orig of normalizedOriginal) {
    let closed = orig.closed;
    let pts = orig.points;
    if (!closed && closeGapMm > 0 && pts.length >= 3) {
      const gap = Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]);
      if (gap <= closeGapMm) {
        closed = true;
        pts = pts.slice(0, -1);
      }
    }

    if (tol > 0) {
      pts = closed ? rdpClosed(pts, tol) : rdpOpen(pts, tol);
    }
    if (collinearDeg > 0) {
      pts = mergeCollinear(pts, closed, collinearDeg);
    }
    pts = dedupePolyline(pts, closed, 1e-4);

    if (pts.length < (closed ? 3 : 2)) continue;
    if (minSizeMm > 0) {
      let lx0 = Infinity;
      let ly0 = Infinity;
      let lx1 = -Infinity;
      let ly1 = -Infinity;
      for (const [px, py] of pts) {
        if (px < lx0) lx0 = px;
        if (py < ly0) ly0 = py;
        if (px > lx1) lx1 = px;
        if (py > ly1) ly1 = py;
      }
      if (Math.max(lx1 - lx0, ly1 - ly0) < minSizeMm) continue;
    }

    simplified.push({ points: pts, closed });
  }

  const origStats = countPolylineSegments(normalizedOriginal);
  const simpStats = countPolylineSegments(simplified);
  const simplifiedSvg = formatSimplifiedSvg(simplified, widthMm, heightMm);

  return {
    widthMm,
    heightMm,
    aspectRatio: widthMm / heightMm,
    originalPaths: normalizedOriginal,
    paths: simplified,
    originalSegmentCount: origStats.segments,
    simplifiedSegmentCount: simpStats.segments,
    originalPointCount: origStats.points,
    simplifiedPointCount: simpStats.points,
    closedLoopCount: simpStats.closed,
    openPathCount: simpStats.open,
    simplifiedSvg,
  };
}

function cleanPolyline(poly: SvgPolyline): SvgPolyline | null {
  const pts: Vec2[] = [];
  for (const [x, y] of poly.points) {
    const prev = pts[pts.length - 1];
    if (!prev || Math.hypot(x - prev[0], y - prev[1]) > 1e-4) {
      pts.push([x, y]);
    }
  }
  if (poly.closed && pts.length >= 2) {
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-4) {
      pts.pop();
    }
  }
  if (poly.closed) {
    if (pts.length < 3) {
      if (pts.length === 2 && Math.hypot(pts[1]![0] - pts[0]![0], pts[1]![1] - pts[0]![1]) > 1e-3) {
        return { points: pts, closed: false };
      }
      return null;
    }
  } else if (pts.length < 2) {
    return null;
  }
  // Ensure total polyline length is non-degenerate
  let totalLen = 0;
  const segCount = poly.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < segCount; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    totalLen += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return totalLen > 1e-3 ? { points: pts, closed: poly.closed } : null;
}

/** Delete one segment `(segIndex -> segIndex+1)` from `paths`, splitting closed/open chains cleanly. */
export function deletePolylineSegment(
  paths: readonly SvgPolyline[],
  pathIndex: number,
  segIndex: number,
): SvgPolyline[] {
  const out: SvgPolyline[] = [];
  for (let idx = 0; idx < paths.length; idx += 1) {
    const poly = paths[idx]!;
    if (idx !== pathIndex) {
      const cleaned = cleanPolyline(poly);
      if (cleaned) out.push(cleaned);
      continue;
    }
    const pts = poly.points;
    const n = pts.length;
    if (poly.closed && n >= 3) {
      if (segIndex < 0 || segIndex >= n) {
        const cleaned = cleanPolyline(poly);
        if (cleaned) out.push(cleaned);
        continue;
      }
      // Rotate points so vertex (segIndex + 1) becomes start and segIndex becomes end -> 1 open path
      const rotated: Vec2[] = [];
      for (let k = 1; k <= n; k += 1) {
        const p = pts[(segIndex + k) % n]!;
        rotated.push([p[0], p[1]]);
      }
      const cleaned = cleanPolyline({ points: rotated, closed: false });
      if (cleaned) out.push(cleaned);
    } else if (n >= 2) {
      if (segIndex < 0 || segIndex >= n - 1) {
        const cleaned = cleanPolyline(poly);
        if (cleaned) out.push(cleaned);
        continue;
      }
      const left = cleanPolyline({ points: pts.slice(0, segIndex + 1), closed: false });
      const right = cleanPolyline({ points: pts.slice(segIndex + 1), closed: false });
      if (left) out.push(left);
      if (right) out.push(right);
    }
  }
  return out;
}

/** Delete multiple `(pathIndex, segIndex)` segments atomically across paths. */
export function deletePolylineSegmentsBatch(
  paths: readonly SvgPolyline[],
  segs: readonly { pathIndex: number; segIndex: number }[],
): SvgPolyline[] {
  if (segs.length === 0) return [...paths];
  const byPath = new Map<number, Set<number>>();
  for (const s of segs) {
    let set = byPath.get(s.pathIndex);
    if (!set) {
      set = new Set<number>();
      byPath.set(s.pathIndex, set);
    }
    set.add(s.segIndex);
  }
  const out: SvgPolyline[] = [];
  for (let pi = 0; pi < paths.length; pi += 1) {
    const poly = paths[pi]!;
    const dropSet = byPath.get(pi);
    if (!dropSet || dropSet.size === 0) {
      const cleaned = cleanPolyline(poly);
      if (cleaned) out.push(cleaned);
      continue;
    }
    const pts = poly.points;
    const n = pts.length;
    const segCount = poly.closed ? n : n - 1;
    let curChain: Vec2[] = [];
    for (let si = 0; si < segCount; si += 1) {
      if (dropSet.has(si)) {
        if (curChain.length >= 2) {
          const cleaned = cleanPolyline({ points: curChain, closed: false });
          if (cleaned) out.push(cleaned);
        }
        curChain = [];
      } else {
        const a = pts[si]!;
        const b = pts[(si + 1) % n]!;
        if (curChain.length === 0) curChain.push([a[0], a[1]]);
        curChain.push([b[0], b[1]]);
      }
    }
    if (curChain.length >= 2) {
      const cleaned = cleanPolyline({ points: curChain, closed: false });
      if (cleaned) out.push(cleaned);
    }
  }
  return out;
}

/** Join touching open polylines and close any loop whose endpoints coincide within `tolMm`. */
export function weldOpenPolylines(paths: readonly SvgPolyline[], tolMm = 0.02): SvgPolyline[] {
  const closedList: SvgPolyline[] = [];
  const openList: Vec2[][] = [];

  for (const raw of paths) {
    const p = cleanPolyline(raw);
    if (!p) continue;
    if (p.closed && p.points.length >= 3) {
      closedList.push({ points: p.points.map(([x, y]) => [x, y] as Vec2), closed: true });
    } else if (p.points.length >= 2) {
      const pts = p.points.map(([x, y]) => [x, y] as Vec2);
      const first = pts[0]!;
      const last = pts[pts.length - 1]!;
      if (pts.length >= 3 && Math.hypot(first[0] - last[0], first[1] - last[1]) <= tolMm) {
        const closed = cleanPolyline({ points: pts.slice(0, -1), closed: true });
        if (closed) closedList.push(closed);
      } else {
        openList.push(pts);
      }
    }
  }

  // Greedily stitch matching open chains
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < openList.length; i += 1) {
      const a = openList[i]!;
      const aStart = a[0]!;
      const aEnd = a[a.length - 1]!;
      for (let j = i + 1; j < openList.length; j += 1) {
        const b = openList[j]!;
        const bStart = b[0]!;
        const bEnd = b[b.length - 1]!;
        let combined: Vec2[] | null = null;
        if (Math.hypot(aEnd[0] - bStart[0], aEnd[1] - bStart[1]) <= tolMm) {
          combined = [...a, ...b.slice(1)];
        } else if (Math.hypot(aEnd[0] - bEnd[0], aEnd[1] - bEnd[1]) <= tolMm) {
          combined = [...a, ...b.slice(0, -1).reverse()];
        } else if (Math.hypot(aStart[0] - bEnd[0], aStart[1] - bEnd[1]) <= tolMm) {
          combined = [...b, ...a.slice(1)];
        } else if (Math.hypot(aStart[0] - bStart[0], aStart[1] - bStart[1]) <= tolMm) {
          combined = [...b.slice(1).reverse(), ...a];
        }
        if (combined) {
          openList.splice(j, 1);
          openList[i] = combined;
          merged = true;
          break outer;
        }
      }
    }
  }

  const out: SvgPolyline[] = [...closedList];
  for (const pts of openList) {
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (pts.length >= 3 && Math.hypot(first[0] - last[0], first[1] - last[1]) <= tolMm) {
      const cleaned = cleanPolyline({ points: pts.slice(0, -1), closed: true });
      if (cleaned) out.push(cleaned);
    } else if (pts.length >= 2) {
      const cleaned = cleanPolyline({ points: pts, closed: false });
      if (cleaned) out.push(cleaned);
    }
  }
  return out;
}

/** Sample a smooth Catmull-Rom curve through `controlPoints` into a clean polyline. */
export function sampleCatmullRomCurve(
  controlPoints: readonly Vec2[],
  segmentsPerSpan = 10,
  closed = false,
): Vec2[] {
  const n = controlPoints.length;
  if (n < 2) return controlPoints.map(([x, y]) => [x, y] as Vec2);
  if (n === 2) return [
    [controlPoints[0]![0], controlPoints[0]![1]],
    [controlPoints[1]![0], controlPoints[1]![1]],
  ];

  const pt = (i: number): Vec2 => {
    if (closed) return controlPoints[((i % n) + n) % n]!;
    const clamped = Math.max(0, Math.min(n - 1, i));
    return controlPoints[clamped]!;
  };

  const out: Vec2[] = [];
  const spanCount = closed ? n : n - 1;
  for (let i = 0; i < spanCount; i += 1) {
    const p0 = pt(i - 1);
    const p1 = pt(i);
    const p2 = pt(i + 1);
    const p3 = pt(i + 2);
    if (i === 0) out.push([p1[0], p1[1]]);
    for (let step = 1; step <= segmentsPerSpan; step += 1) {
      const t = step / segmentsPerSpan;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const y =
        0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      out.push([x, y]);
    }
  }
  return out;
}

/** Recompute segment counts, closed/open loops, and serialized SVG from edited polylines. */
export function analyzeSvgPolylines(
  paths: readonly SvgPolyline[],
  widthMm: number,
  heightMm: number,
): {
  paths: SvgPolyline[];
  simplifiedSvg: string;
  simplifiedSegmentCount: number;
  simplifiedPointCount: number;
  closedLoopCount: number;
  openPathCount: number;
} {
  const clean = paths.filter((p) => p.points.length >= (p.closed ? 3 : 2));
  const stats = countPolylineSegments(clean);
  return {
    paths: clean,
    simplifiedSvg: formatSimplifiedSvg(clean, widthMm, heightMm),
    simplifiedSegmentCount: stats.segments,
    simplifiedPointCount: stats.points,
    closedLoopCount: stats.closed,
    openPathCount: stats.open,
  };
}

