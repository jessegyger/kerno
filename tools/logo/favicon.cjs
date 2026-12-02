// Builds Kerno's favicon.svg: the K profile with its chamfers and fillets,
// its extrusion, Fusion-style shading, and a full-circle angle dimension
// about the K's junction.
// Usage: node tools/logo/favicon.cjs [out.svg]  (default: public/favicon.svg)
const fs = require('fs');
const path = require('path');
const out = process.argv[2] || path.resolve(__dirname, '../../public/favicon.svg');

const f = (n) => +n.toFixed(2);
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const mul = (a, s) => [a[0] * s, a[1] * s];
const len = (a) => Math.hypot(a[0], a[1]);
const unit = (a) => mul(a, 1 / len(a));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const pt = (p) => `${f(p[0])} ${f(p[1])}`;

// ---------------------------------------------------------------- profile
// Jesse's K, traced from his sketch (sketch pixels, y down), then scaled into
// the 64 grid. Upper arm edges at slope 1.5 (56.3°), leg edges at slope 0.946
// (43.4°), so the notch at V opens about 100°. Listed clockwise on screen.
const SKETCH = { x0: 181, y0: 138, height: 439 };   // the K's top-left and height in the sketch
const KH_ = 44, EXT = 2;                             // K height, and its extrusion depth
const S = KH_ / SKETCH.height;                       // K 44 tall
const Z = KH_ / 38;                                  // scale of sizes set for the old 38-tall K
const X0 = 32 - ((641 - 181) * S + EXT) / 2;         // K with its extrusion centred (sketch K spans x 181..641)
const Y0 = 32 - (KH_ + EXT) / 2;
const tx = ([x, y]) => [X0 + (x - SKETCH.x0) * S, Y0 + (y - SKETCH.y0) * S];
const ARM = 1.5, LEG = 195 / 206;                    // slopes of the upper arm and the leg
const stemX = 328;
const armOuterTop = 441, armInnerTop = 596, legInnerBot = 641, legOuterBot = 441;
const Vs = [ // notch vertex: the arm's inner edge meets the leg's inner edge
  (138 + armInnerTop * ARM - 577 + legInnerBot * LEG) / (ARM + LEG), 0];
Vs[1] = 138 + (armInnerTop - Vs[0]) * ARM;
const V = tx(Vs);
const corners = [
  { p: [181, 138] },                                                   // stem, top left
  { p: [stemX, 138], chamfer: 32 * S },                                // stem, top right
  { p: [stemX, 138 + (armOuterTop - stemX) * ARM], fillet: 18 * S },   // crotch, stem / upper arm
  { p: [armOuterTop, 138] },                                           // upper arm, top left
  { p: [armInnerTop, 138] },                                           // upper arm, top right
  { p: Vs },                                                           // the notch, sharp
  { p: [legInnerBot, 577] },                                           // leg, bottom right
  { p: [legOuterBot, 577] },                                           // leg, bottom left
  { p: [stemX, 577 - (legOuterBot - stemX) * LEG] },                   // crotch, leg / stem, sharp
  { p: [stemX, 577], fillet: 22 * S },                                 // stem, bottom right
  { p: [181, 577] },                                                   // stem, bottom left
].map((c) => ({ ...c, p: tx(c.p) }));

// Each corner becomes: a point, a chamfer line, or a tangent arc.
// segs: { a, b, arc?: { r, sweep, c } } in order round the profile.
const pieces = corners.map((c, i) => {
  const A = corners[(i + corners.length - 1) % corners.length].p;
  const B = corners[(i + 1) % corners.length].p;
  const u1 = unit(sub(A, c.p)), u2 = unit(sub(B, c.p));
  if (c.chamfer) return { t1: add(c.p, mul(u1, c.chamfer)), t2: add(c.p, mul(u2, c.chamfer)) };
  if (c.fillet) {
    const half = Math.acos(dot(u1, u2)) / 2;
    const t = c.fillet / Math.tan(half);
    const convex = (c.p[0] - A[0]) * (B[1] - c.p[1]) - (c.p[1] - A[1]) * (B[0] - c.p[0]) > 0;
    const bis = unit(add(u1, u2));
    return {
      t1: add(c.p, mul(u1, t)), t2: add(c.p, mul(u2, t)),
      arc: { r: c.fillet, sweep: convex ? 1 : 0, c: add(c.p, mul(bis, c.fillet / Math.sin(half))) },
    };
  }
  return { t1: c.p, t2: c.p };
});
const segs = [];
pieces.forEach((pc, i) => {
  if (pc.t1 !== pc.t2) segs.push({ a: pc.t1, b: pc.t2, arc: pc.arc });
  const next = pieces[(i + 1) % pieces.length];
  segs.push({ a: pc.t2, b: next.t1 });
});
const K = 'M' + pt(segs[0].a) + segs.map((s) =>
  s.arc ? `A${s.arc.r} ${s.arc.r} 0 0 ${s.arc.sweep} ${pt(s.b)}` : `L${pt(s.b)}`).join('') + 'Z';

// A through hole in the middle of the K, where the stem meets the arms.
const HOLE = { c: tx([329, 361]), r: 74 * S };   // as sketched: on the stem's inner edge line
const circle = (c, r) => `M${pt([c[0] + r, c[1]])}A${r} ${r} 0 1 0 ${pt([c[0] - r, c[1]])}A${r} ${r} 0 1 0 ${pt([c[0] + r, c[1]])}Z`;
const KH = K + circle(HOLE.c, HOLE.r);

// Flatten arcs for the side faces.
function flat(s, n = 10) {
  if (!s.arc) return [[s.a, s.b]];
  const { c } = s.arc;
  let a0 = Math.atan2(s.a[1] - c[1], s.a[0] - c[0]), a1 = Math.atan2(s.b[1] - c[1], s.b[0] - c[0]);
  if (s.arc.sweep && a1 < a0) a1 += 2 * Math.PI;
  if (!s.arc.sweep && a1 > a0) a1 -= 2 * Math.PI;
  const r = s.arc.r, out = [];
  for (let k = 0; k < n; k++) {
    const p = (t) => [c[0] + r * Math.cos(a0 + (a1 - a0) * t), c[1] + r * Math.sin(a0 + (a1 - a0) * t)];
    out.push([p(k / n), p((k + 1) / n)]);
  }
  return out;
}
const edges = segs.flatMap((s) => flat(s));
const normal = ([a, b]) => { const e = unit(sub(b, a)); return [e[1], -e[0]]; };

// ---------------------------------------------------------------- extrusion
const DEPTH = [EXT, EXT];
const lerp = (c0, c1, t) => '#' + c0.map((v, i) => Math.round(v + (c1[i] - v) * t).toString(16).padStart(2, '0')).join('');
const DARK = [0x1c, 0x32, 0x52], LIGHT = [0x9c, 0xbb, 0xdf];
const sideLight = unit([0.8, -0.6]);
const sides = edges
  .filter((e) => dot(normal(e), DEPTH) > 1e-6)
  .map((e) => {
    const s = Math.max(0, Math.min(1, 0.5 + 0.5 * dot(normal(e), sideLight)));
    const col = lerp(DARK, LIGHT, s);
    const [a, b] = e;
    return `<path fill="${col}" stroke="${col}" stroke-width="0.15" stroke-linejoin="round" d="M${pt(a)}L${pt(b)}L${pt(add(b, DEPTH))}L${pt(add(a, DEPTH))}Z"/>`;
  }).join('\n  ');



// ---------------------------------------------------------------- dimension
// The angle dimension of the notch: an arc about the notch vertex.
const C = V, R = f(11 * Z);
const P = (deg) => [C[0] + R * Math.cos(deg * Math.PI / 180), C[1] + R * Math.sin(deg * Math.PI / 180)];
const ang = (p) => Math.atan2(p[1] - C[1], p[0] - C[0]) * 180 / Math.PI;
function hit(a, d, pick) {
  const [ax, ay] = sub(a, C);
  const A = dot(d, d), B = 2 * (ax * d[0] + ay * d[1]), Cc = ax * ax + ay * ay - R * R;
  const s = Math.sqrt(B * B - 4 * A * Cc);
  return [(-B - s) / (2 * A), (-B + s) / (2 * A)].map((t) => add(a, mul(d, t))).find(pick);
}
const openings = [
  [ang(hit(V, [1, -ARM], (p) => p[0] > V[0])), ang(hit(V, [1, LEG], (p) => p[0] > V[0]))],
];
const ARROW = 3.6 * Z, HALF = 0.8 * Z;
function arrow(tipDeg, towardDeg) {
  const baseDeg = tipDeg + Math.sign(towardDeg - tipDeg) * (ARROW / R) * 180 / Math.PI;
  const t = P(tipDeg), b = P(baseDeg);
  const u = unit(sub(t, b)), n = [-u[1] * HALF, u[0] * HALF];
  return { d: `M${pt(t)}L${pt(add(b, n))}L${pt(sub(b, n))}Z`, baseDeg };
}
const arc = (a0, a1) => `M${pt(P(a0))}A${R} ${R} 0 0 ${a1 > a0 ? 1 : 0} ${pt(P(a1))}`;
let dimArcs = '', dimHeads = '';
for (const [a0, a1] of openings) {
  const mid = (a0 + a1) / 2;
  const h0 = arrow(a0, mid), h1 = arrow(a1, mid);
  dimArcs += arc(h0.baseDeg, h1.baseDeg);
  dimHeads += h0.d + h1.d;
}

// ---------------------------------------------------------------- svg
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none" role="img" aria-label="Kerno">
  <!--
    Kerno mark. Generated by tools/logo/favicon.cjs; edit that, not this.
    The K is Jesse's sketch: a stem with a chamfer at its top right and a fillet
    at its bottom right, an upper arm at 56° with a filleted crotch, a leg at
    43° with a sharp crotch, and a through hole where they meet. Extruded 2
    toward the lower right, shaded like a satin body under a white key light
    (top left) and a blue rim light (bottom right). The amber arc about the
    notch vertex dimensions the notch's angle.
  -->
  <defs>

    <linearGradient id="kerno-face" x1="13" y1="12" x2="48" y2="54" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#f4f8fc"/>
      <stop offset="0.45" stop-color="#c9d6e4"/>
      <stop offset="1" stop-color="#8ea3bb"/>
    </linearGradient>
    <radialGradient id="kerno-key" cx="18" cy="14" r="34" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.75"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="kerno-rim" cx="52" cy="54" r="30" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#3d9bff" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#3d9bff" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="kerno-hole"><path d="${circle(HOLE.c, HOLE.r)}"/></clipPath>
    <linearGradient id="kerno-bore" x1="${f(HOLE.c[0] - HOLE.r)}" y1="${f(HOLE.c[1] + HOLE.r)}" x2="${f(HOLE.c[0] + HOLE.r)}" y2="${f(HOLE.c[1] - HOLE.r)}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#1c3252"/>
      <stop offset="0.5" stop-color="#7f9cc0"/>
      <stop offset="1" stop-color="#1c3252"/>
    </linearGradient>
  </defs>

  <!-- Tile: black -->
  <rect width="64" height="64" rx="14" fill="#000000"/>
  <rect x="0.5" y="0.5" width="63" height="63" rx="13.5" stroke="#ffffff" stroke-opacity="0.08"/>

  <!-- Extrusion: back face, then each side face that faces the viewer, shaded by its normal -->
  <path transform="translate(${DEPTH.join(' ')})" fill="#18283f" fill-rule="evenodd" d="${KH}"/>
  ${sides}

  <!-- Front face: satin base, key light, blue rim light, model edges -->
  <path fill="url(#kerno-face)" fill-rule="evenodd" d="${KH}"/>
  <path fill="url(#kerno-key)" fill-rule="evenodd" d="${KH}"/>
  <path fill="url(#kerno-rim)" fill-rule="evenodd" d="${KH}"/>
  <!-- The hole's bore: the part of its wall seen through the front opening, lit by the rim light -->
  <path clip-path="url(#kerno-hole)" fill="url(#kerno-bore)" fill-rule="evenodd" d="${circle(HOLE.c, HOLE.r)}${circle(add(HOLE.c, DEPTH), HOLE.r)}"/>
  <path stroke="#1a2433" stroke-opacity="0.7" stroke-width="0.45" stroke-linejoin="miter" stroke-miterlimit="10" d="${KH}"/>

  <!-- Angle dimensions: arcs and arrowheads in the three openings -->
  <path stroke="#f3dca2" stroke-width="0.9" stroke-linecap="round" d="${dimArcs}"/>
  <path fill="#f3dca2" d="${dimHeads}"/>
</svg>
`;
fs.writeFileSync(out, svg);
