// Shared geometry for Kerno's logo SVGs: closed profiles with chamfered and
// filleted corners, through holes, a 2.5D extrusion with shaded side faces,
// and CAD angle dimensions. Coordinates are SVG units, y down.
const f = (n) => +n.toFixed(2);
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const mul = (a, s) => [a[0] * s, a[1] * s];
const len = (a) => Math.hypot(a[0], a[1]);
const unit = (a) => mul(a, 1 / len(a));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const pt = (p) => `${f(p[0])} ${f(p[1])}`;

/**
 * A closed loop from corners `{ p, fillet?, chamfer? }`.
 * Outer boundaries go clockwise on screen, holes counter-clockwise, so that
 * every edge's normal (e.y, -e.x) points away from the material.
 * Returns `{ d, edges }`: the SVG path, and the boundary as short segments.
 */
function loop(corners) {
  const n = corners.length;
  const pieces = corners.map((c, i) => {
    const A = corners[(i + n - 1) % n].p, B = corners[(i + 1) % n].p;
    const u1 = unit(sub(A, c.p)), u2 = unit(sub(B, c.p));
    if (c.chamfer) return { t1: add(c.p, mul(u1, c.chamfer)), t2: add(c.p, mul(u2, c.chamfer)) };
    if (c.fillet) {
      const half = Math.acos(Math.max(-1, Math.min(1, dot(u1, u2)))) / 2;
      const t = c.fillet / Math.tan(half);
      const turn = (c.p[0] - A[0]) * (B[1] - c.p[1]) - (c.p[1] - A[1]) * (B[0] - c.p[0]);
      return {
        t1: add(c.p, mul(u1, t)), t2: add(c.p, mul(u2, t)),
        arc: { r: c.fillet, sweep: turn > 0 ? 1 : 0, c: add(c.p, mul(unit(add(u1, u2)), c.fillet / Math.sin(half))) },
      };
    }
    return { t1: c.p, t2: c.p };
  });
  const segs = [];
  pieces.forEach((pc, i) => {
    if (pc.t1 !== pc.t2) segs.push({ a: pc.t1, b: pc.t2, arc: pc.arc });
    segs.push({ a: pc.t2, b: pieces[(i + 1) % n].t1 });
  });
  const d = 'M' + pt(segs[0].a) + segs.map((s) =>
    s.arc ? `A${f(s.arc.r)} ${f(s.arc.r)} 0 0 ${s.arc.sweep} ${pt(s.b)}` : `L${pt(s.b)}`).join('') + 'Z';
  return { d, edges: segs.flatMap(flatten) };
}

function flatten(s, n = 12) {
  if (!s.arc) return [[s.a, s.b]];
  const { c, r, sweep } = s.arc;
  let a0 = Math.atan2(s.a[1] - c[1], s.a[0] - c[0]), a1 = Math.atan2(s.b[1] - c[1], s.b[0] - c[0]);
  if (sweep && a1 < a0) a1 += 2 * Math.PI;
  if (!sweep && a1 > a0) a1 -= 2 * Math.PI;
  const p = (t) => [c[0] + r * Math.cos(a0 + (a1 - a0) * t), c[1] + r * Math.sin(a0 + (a1 - a0) * t)];
  return Array.from({ length: n }, (_, k) => [p(k / n), p((k + 1) / n)]);
}

/** A round through hole: counter-clockwise on screen. */
function hole(c, r, n = 72) {
  const p = (k) => [c[0] + r * Math.cos(-2 * Math.PI * k / n), c[1] + r * Math.sin(-2 * Math.PI * k / n)];
  const d = `M${pt([c[0] + r, c[1]])}A${f(r)} ${f(r)} 0 1 0 ${pt([c[0] - r, c[1]])}A${f(r)} ${f(r)} 0 1 0 ${pt([c[0] + r, c[1]])}Z`;
  return { d, edges: Array.from({ length: n }, (_, k) => [p(k), p(k + 1)]) };
}

const normal = ([a, b]) => { const e = unit(sub(b, a)); return [e[1], -e[0]]; };
const hex = (c0, c1, t) => '#' + c0.map((v, i) => Math.round(v + (c1[i] - v) * t).toString(16).padStart(2, '0')).join('');
const DARK = [0x1c, 0x32, 0x52], LIGHT = [0x9c, 0xbb, 0xdf];
const SIDE_LIGHT = unit([0.8, -0.6]);

/**
 * One extruded body: back face, the side faces that face the viewer (each
 * shaded by its normal, hole walls included), the front face with its key
 * and rim light, and its model edges. `fills` are paint URLs for the front.
 */
function body(loops, { depth, fills }) {
  const d = loops.map((l) => l.d).join('');
  const sides = loops.flatMap((l) => l.edges)
    .filter((e) => dot(normal(e), depth) > 1e-6)
    .map((e) => {
      const col = hex(DARK, LIGHT, Math.max(0, Math.min(1, 0.5 + 0.5 * dot(normal(e), SIDE_LIGHT))));
      const [a, b] = e;
      return `<path fill="${col}" stroke="${col}" stroke-width="0.15" stroke-linejoin="round" d="M${pt(a)}L${pt(b)}L${pt(add(b, depth))}L${pt(add(a, depth))}Z"/>`;
    });
  return [
    `<path transform="translate(${depth.join(' ')})" fill="#18283f" fill-rule="evenodd" d="${d}"/>`,
    ...sides,
    ...fills.map((u) => `<path fill="${u}" fill-rule="evenodd" d="${d}"/>`),
    `<path stroke="#1a2433" stroke-opacity="0.7" stroke-width="0.45" stroke-linejoin="miter" stroke-miterlimit="10" d="${d}"/>`,
  ].join('\n  ');
}

/**
 * An angle dimension about vertex V between the rays V + t*dir1 and V + t*dir2:
 * an arc of radius R with filled arrowheads whose tips sit on the two rays.
 */
function angleDimension(V, dir1, dir2, { R, arrow, half, color = '#f3dca2', width = 0.9 }) {
  const P = (deg) => [V[0] + R * Math.cos(deg * Math.PI / 180), V[1] + R * Math.sin(deg * Math.PI / 180)];
  const at = (dir) => Math.atan2(dir[1], dir[0]) * 180 / Math.PI;
  const a0 = at(dir1), a1 = at(dir2), mid = (a0 + a1) / 2;
  const head = (tip) => {
    const base = tip + Math.sign(mid - tip) * (arrow / R) * 180 / Math.PI;
    const t = P(tip), b = P(base), u = unit(sub(t, b)), n = [-u[1] * half, u[0] * half];
    return { d: `M${pt(t)}L${pt(add(b, n))}L${pt(sub(b, n))}Z`, base };
  };
  const h0 = head(a0), h1 = head(a1);
  return [
    `<path stroke="${color}" stroke-width="${width}" stroke-linecap="round" d="M${pt(P(h0.base))}A${f(R)} ${f(R)} 0 0 ${a1 > a0 ? 1 : 0} ${pt(P(h1.base))}"/>`,
    `<path fill="${color}" d="${h0.d}${h1.d}"/>`,
  ].join('\n  ');
}

module.exports = { f, pt, add, sub, mul, loop, hole, body, angleDimension };
