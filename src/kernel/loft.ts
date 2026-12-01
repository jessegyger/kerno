/**
 * Loft in the kernel: a solid through an ordered list of closed sections.
 *
 * The adapter builds one SMLib sketch per section and hands them here. This module
 * turns every section the same way along the loft, sets the end conditions, calls
 * SMLib's `loft`, and names the faces it made (TOPOLOGICAL_NAMING.md §6.3):
 *   F/cap.start, F/cap.end, and F/side(S) where S is the profile-0 sketch curve the side starts on.
 *
 * What the kernel cannot do is refused with a sentence, never approximated:
 * a loft to a point, curvature (G2) ends, takeoff weights, rails on closed sections.
 */
import type { Edge, Face, Part, Sketch, Wire } from '@classcad/smlibwasm';
import { makeFaceName } from '../core/naming/names';

export type LoftEndCondition = 'free' | 'direction' | 'tangent';

type Vec3 = [number, number, number];

export interface LoftKernelSection {
  sketch: Sketch;
  /** Display name for messages ("Sketch2", "Face"). */
  label: string;
  /**
   * Faces of the host body along this section's outer edge. Only a face section has them.
   * Tangent (G1) continues these faces.
   */
  tangentFaces?: Face[];
  /** Points on this section's outer boundary, each tagged with the sketch curve it lies on. */
  samples?: { at: Vec3; label: string }[];
  /** Twist angle in degrees around the section normal. */
  twistDeg?: number;
}

export interface LoftKernelOptions {
  start: LoftEndCondition;
  end: LoftEndCondition;
  closed: boolean;
  ruled: boolean;
  featureId?: string;
}

interface Oriented {
  sketch: Sketch;
  center: Vec3;
  normal: Vec3;
  holes: number;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
};
const vec = (v: { x: number; y: number; z: number }): Vec3 => [v.x, v.y, v.z];

function regionFace(sketch: Sketch, label: string): Face {
  const faces = [...sketch.faces()];
  if (faces.length !== 1) {
    throw new Error(`${label} must be one closed region; it has ${faces.length}.`);
  }
  return faces[0];
}

function describe(sketch: Sketch, label: string): Oriented {
  const face = regionFace(sketch, label);
  return {
    sketch,
    center: vec(face.center()),
    normal: unit(vec(face.normalAt())),
    holes: Math.max(0, face.wires().length - 1),
  };
}

/** The way the loft runs through section i: from the section before it to the one after. */
export function travelDirection(centers: Vec3[], index: number, closed: boolean): Vec3 | null {
  const n = centers.length;
  if (n < 2) return null;
  let from: Vec3;
  let to: Vec3;
  if (closed) {
    from = centers[(index - 1 + n) % n];
    to = centers[(index + 1) % n];
  } else if (index === 0) {
    from = centers[0];
    to = centers[1];
  } else if (index === n - 1) {
    from = centers[n - 2];
    to = centers[n - 1];
  } else {
    from = centers[index - 1];
    to = centers[index + 1];
  }
  const d = sub(to, from);
  return len(d) > 1e-9 ? unit(d) : null;
}

/** Plain-language checks the kernel would otherwise answer with a modelling error. */
export function loftOptionProblem(
  count: number,
  options: Pick<LoftKernelOptions, 'start' | 'end' | 'closed' | 'ruled'>,
): string | null {
  if (count < 2) return 'Loft needs at least two profiles.';
  if (options.closed && count < 3) return 'A closed loft needs three or more profiles.';
  if (options.closed && (options.start !== 'free' || options.end !== 'free')) {
    return 'A closed loft has no ends, so Start and End must be Free.';
  }
  if (options.ruled && !options.closed && (options.start !== 'free' || options.end !== 'free')) {
    return 'A ruled loft runs straight between profiles, so Start and End must be Free.';
  }
  return null;
}

function tangentTarget(section: LoftKernelSection, which: 'Start' | 'End'): Face {
  const faces = section.tangentFaces ?? [];
  if (faces.length === 0) {
    throw new Error(`${which}: Tangent needs a profile picked from a body face, so there is a face to continue.`);
  }
  if (faces.length > 1) {
    throw new Error(
      `${which}: Tangent can follow one adjacent face. ${section.label} borders ${faces.length} faces; the kernel cannot continue several. Use Direction or Free.`,
    );
  }
  return faces[0];
}

export function loftParts(
  smlib: typeof import('@classcad/smlibwasm'),
  sections: LoftKernelSection[],
  options: LoftKernelOptions,
): Part {
  const problem = loftOptionProblem(sections.length, options);
  if (problem) throw new Error(problem);

  const described = sections.map((section) => describe(section.sketch, section.label));
  const holes = described[0].holes;
  const odd = described.findIndex((item) => item.holes !== holes);
  if (odd >= 0) {
    throw new Error(
      `Every profile needs the same number of holes. ${sections[0].label} has ${holes}, ${sections[odd].label} has ${described[odd].holes}.`,
    );
  }

  // SMLib needs every section facing the same way along the loft. A face picked off a
  // body, or a sketch on a flipped plane, faces back toward the loft; turn it over.
  const centers = described.map((item) => item.center);
  const oriented = described.map((item, index) => {
    const travel = travelDirection(centers, index, options.closed);
    const twistDeg = sections[index].twistDeg ?? 0;
    if (!travel || dot(item.normal, travel) >= 0) return { ...item, twistDeg };
    const flipped = item.sketch.flipped();
    return {
      ...item,
      sketch: flipped,
      normal: [-item.normal[0], -item.normal[1], -item.normal[2]] as Vec3,
      twistDeg,
    };
  });

  const first = oriented[0];
  const last = oriented[oriented.length - 1];
  const startTangent =
    options.start === 'direction'
      ? first.normal
      : options.start === 'tangent'
        ? tangentTarget(sections[0], 'Start')
        : null;
  const endTangent =
    options.end === 'direction'
      ? last.normal
      : options.end === 'tangent'
        ? tangentTarget(sections[sections.length - 1], 'End')
        : null;

  const loftOptions = {
    ruled: options.ruled,
    smooth: true,
    closed: options.closed,
    ...(startTangent ? { startTangent } : {}),
    ...(endTangent ? { endTangent } : {}),
  };
  let part;
  try {
    part = smlib.loft(alignedSections(smlib, oriented, 'arc'), loftOptions);
  } catch (err) {
    // With three or more profiles SMLib cannot skin exact arcs together with straight lines.
    // The same cut circle as fine splines (within ~1e-6 of the circle) lofts cleanly.
    const splined = alignedSections(smlib, oriented, 'spline');
    if (!splined.some((item, i) => item !== oriented[i].sketch)) throw err;
    part = smlib.loft(splined, loftOptions);
  }
  // Closed loops always give a solid; a Shell here means the sections were not closed.
  if (!('volume' in part)) throw new Error('Loft made a surface, not a solid. Every profile must be a closed loop.');

  if (!options.featureId) return part;
  return nameLoftFaces(part, options.featureId, oriented, sections[0].samples ?? [], options.closed);
}

/**
 * Line the profiles up so the loft does not twist.
 *
 * SMLib joins the sections curve by curve, starting where each outer loop starts. A circle
 * is one curve whose seam sits at its +X point, so a square → circle loft splits the circle
 * at 0°, 90°, 180°, 270° and joins each square corner (at 45°, 135°, …) to a point 45° round:
 * the twist. Fusion instead maps each corner straight across to the nearest point on the
 * other profile. This does the same:
 *
 *  - The profile with the most curves is the reference. Its corner directions, seen from its
 *    centre, are carried across to every other profile.
 *  - A one-curve profile (circle, ellipse, closed spline) is cut at those directions into as
 *    many pieces as the reference has curves, starting at the reference's first corner.
 *  - A profile with the same number of curves starts at the corner that lines up best.
 *  - Any other profile only has its start turned to line up; the kernel matches the rest.
 *
 * Profiles with holes keep the kernel's own matching (the loop and its holes go in as one sketch).
 */
export function alignedSections(
  smlib: typeof import('@classcad/smlibwasm'),
  sections: { sketch: Sketch; center: Vec3; normal: Vec3; holes: number; twistDeg?: number }[],
  circles: 'arc' | 'spline' = 'arc',
): (Sketch | Wire)[] {
  if (sections.some((section) => section.holes > 0)) return sections.map((section) => section.sketch);
  const loops = sections.map((section) => regionFace(section.sketch, 'Profile').wires()[0]);
  const edgesOf = loops.map((wire) => [...wire.edges()]);
  let refIndex = 0;
  edgesOf.forEach((edges, index) => {
    if (edges.length > edgesOf[refIndex].length) refIndex = index;
  });
  const ref = sections[refIndex];
  const refEdges = edgesOf[refIndex];
  // Directions of the reference corners from its centre. All circles: split each in two.
  let refDirs: Vec3[] = refEdges.map((edge) => sub(vec(edge.start), ref.center));
  if (refEdges.length === 1) refDirs = [refDirs[0], [-refDirs[0][0], -refDirs[0][1], -refDirs[0][2]]];

  return sections.map((section, index) => {
    const edges = edgesOf[index];
    const twistDeg = section.twistDeg ?? 0;
    if (index === refIndex && refEdges.length > 1 && Math.abs(twistDeg) < 1e-6) return loops[index];
    const dirs = refDirs.map((d) => flatten(d, section.normal));
    if (dirs.some((d) => !d)) return section.sketch;
    const twistRad = (twistDeg * Math.PI) / 180;
    const want =
      Math.abs(twistRad) > 1e-9
        ? (dirs as Vec3[]).map((d) => rotateAboutNormal(d, section.normal, twistRad))
        : (dirs as Vec3[]);
    try {
      if (edges.length === 1) return splitClosedCurve(smlib, edges[0], section.center, section.normal, want, circles) ?? section.sketch;
      const shift = bestStart(edges, section.center, section.normal, want, edges.length === want.length);
      if (shift === 0) return loops[index];
      return new smlib.Wire([...edges.slice(shift), ...edges.slice(0, shift)]);
    } catch {
      return section.sketch;
    }
  });
}

/** Rotate a vector already perpendicular to `normal` by `rad` around `normal`. */
function rotateAboutNormal(v: Vec3, normal: Vec3, rad: number): Vec3 {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const k = cross(normal, v);
  return [v[0] * c + k[0] * s, v[1] * c + k[1] * s, v[2] * c + k[2] * s];
}

/** The part of `d` in the plane square to `normal`, as a unit vector (null when it vanishes). */
function flatten(d: Vec3, normal: Vec3): Vec3 | null {
  const along = dot(d, normal);
  const flat: Vec3 = [d[0] - along * normal[0], d[1] - along * normal[1], d[2] - along * normal[2]];
  return len(flat) > 1e-9 ? unit(flat) : null;
}

function angleBetween(a: Vec3, b: Vec3): number {
  return Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b)))));
}

/** Which corner the loop should start at. Same count: every corner lines up; else just the first. */
function bestStart(edges: Edge[], center: Vec3, normal: Vec3, want: Vec3[], all: boolean): number {
  const corners = edges.map((edge) => flatten(sub(vec(edge.start), center), normal) ?? ([1, 0, 0] as Vec3));
  let best = 0;
  let bestScore = Infinity;
  for (let shift = 0; shift < corners.length; shift += 1) {
    let score = 0;
    const count = all ? want.length : 1;
    for (let k = 0; k < count; k += 1) score += angleBetween(corners[(shift + k) % corners.length], want[k]);
    if (score < bestScore - 1e-9) {
      bestScore = score;
      best = shift;
    }
  }
  return best;
}

/**
 * Cut a one-curve closed loop at the given directions (in the loop's running order), so its
 * pieces start where the reference corners point. Null when the directions do not run round
 * the loop in order (the profiles are too different to map), so the kernel's matching is kept.
 */
function splitClosedCurve(
  smlib: typeof import('@classcad/smlibwasm'),
  edge: Edge,
  center: Vec3,
  normal: Vec3,
  want: Vec3[],
  circles: 'arc' | 'spline',
): Wire | null {
  const circle = edge.geomType === 'circle';
  if (circle) return splitCircle(smlib, edge, normal, want, circles);
  const c = center;
  const samples = Array.from({ length: 720 }, (_, i) => {
    const p = vec(edge.pointAt(i / 720));
    return { p, dir: flatten(sub(p, c), normal) };
  });
  const params = want.map((dir) => {
    let best = samples[0];
    let bestAngle = Infinity;
    for (const sample of samples) {
      if (!sample.dir) continue;
      const a = angleBetween(sample.dir, dir);
      if (a < bestAngle) {
        bestAngle = a;
        best = sample;
      }
    }
    return edge.paramAtPoint(best.p);
  });
  // The cuts must run round the loop in order from the first one, or the mapping is not one-to-one.
  const offsets = params.map((t) => (((t - params[0]) % 1) + 1) % 1);
  for (let k = 1; k < offsets.length; k += 1) {
    if (offsets[k] <= offsets[k - 1] + 1e-6) return null;
  }
  const eps = 1e-9;
  const pieces = params.map((a, k) => {
    const b = params[(k + 1) % params.length];
    if (a < b - eps) return edge.trim(a, b);
    // This piece runs over the seam: the end of the curve, then its beginning, as one edge.
    if (b < eps) return edge.trim(a, 1);
    if (a > 1 - eps) return edge.trim(0, b);
    return edge.trim(a, 1).add(edge.trim(0, b)).toEdge();
  });
  return new smlib.Wire(pieces);
}

/**
 * A circle cut into exact arcs at the given directions. A trimmed circle keeps the knots of
 * the full circle (at its quarter points), which the kernel would turn into extra corners,
 * so each piece is a fresh three-point arc instead.
 */
function splitCircle(
  smlib: typeof import('@classcad/smlibwasm'),
  edge: Edge,
  normal: Vec3,
  want: Vec3[],
  as: 'arc' | 'spline',
): Wire | null {
  const c = vec(edge.arcCenter);
  const r = edge.radius;
  // Measure angles the way the circle runs, so they increase along it.
  const runs = dot(cross(sub(vec(edge.start), c), vec(edge.tangentAt(0))), normal) >= 0 ? 1 : -1;
  const u = want[0];
  const nu = cross(normal, u);
  const v: Vec3 = [nu[0] * runs, nu[1] * runs, nu[2] * runs];
  const angles = want.map((d) => {
    const a = Math.atan2(dot(d, v), dot(d, u));
    return a < -1e-12 ? a + 2 * Math.PI : Math.max(0, a);
  });
  for (let k = 1; k < angles.length; k += 1) {
    if (angles[k] <= angles[k - 1] + 1e-6) return null;
  }
  const at = (a: number): Vec3 => [
    c[0] + r * (Math.cos(a) * u[0] + Math.sin(a) * v[0]),
    c[1] + r * (Math.cos(a) * u[1] + Math.sin(a) * v[1]),
    c[2] + r * (Math.cos(a) * u[2] + Math.sin(a) * v[2]),
  ];
  const arcs = angles.map((a, k) => {
    const b = k + 1 < angles.length ? angles[k + 1] : angles[0] + 2 * Math.PI;
    if (as === 'arc') return smlib.ThreePointArc(at(a), at((a + b) / 2), at(b));
    return smlib.Spline(...Array.from({ length: 25 }, (_, i) => at(a + ((b - a) * i) / 24)));
  });
  return new smlib.Wire(arcs);
}

/**
 * Caps are the planar faces lying in the first and last section. A side is named by the
 * profile-0 sketch curve it starts on. A side no curve lands on (a later span of a ruled
 * loft, a face section) is numbered by where it sits: along the loft, then around it.
 */
export function nameLoftFaces(
  part: Part,
  featureId: string,
  sections: { center: Vec3; normal: Vec3 }[],
  samples: { at: Vec3; label: string }[],
  closed: boolean,
): Part {
  const first = sections[0];
  const last = sections[sections.length - 1];
  const box = part.bbox();
  const size = Math.max(1, Math.hypot(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z));
  const onPlane = (face: Face, sec: { center: Vec3; normal: Vec3 }) => {
    if (!face.isPlanar) return false;
    const c = vec(face.center());
    const n = unit(vec(face.normalAt()));
    return Math.abs(dot(sub(c, sec.center), sec.normal)) < 1e-4 * size && Math.abs(dot(n, sec.normal)) > 0.999;
  };

  const axisRaw = sub(last.center, first.center);
  const axis = len(axisRaw) > 1e-6 && !closed ? unit(axisRaw) : first.normal;
  const ref0 = Math.abs(axis[0]) < 0.9 ? ([1, 0, 0] as Vec3) : ([0, 1, 0] as Vec3);
  const u = unit(cross(axis, ref0));
  const v = cross(axis, u);

  type Entry = { at: Vec3; role: string; source?: string; along: number; angle: number };
  const entries: Entry[] = [];
  const usedSources = new Set<string>();
  for (const face of part.faces()) {
    const at = vec(face.center());
    const rel = sub(at, first.center);
    const along = dot(rel, axis);
    const angle = Math.atan2(dot(rel, v), dot(rel, u));
    if (!closed && onPlane(face, first)) {
      entries.push({ at, role: 'cap.start', along, angle });
      continue;
    }
    if (!closed && onPlane(face, last)) {
      entries.push({ at, role: 'cap.end', along, angle });
      continue;
    }
    let source: string | undefined;
    for (const sample of samples) {
      if (usedSources.has(sample.label)) continue;
      let distance = Infinity;
      try {
        distance = face.distanceTo(sample.at);
      } catch {
        distance = Infinity;
      }
      if (distance < 1e-3 * size) {
        source = sample.label;
        break;
      }
    }
    if (source) usedSources.add(source);
    entries.push({ at, role: 'side', ...(source ? { source } : {}), along, angle });
  }

  const unnamed = entries
    .filter((entry) => entry.role === 'side' && !entry.source)
    .sort((a, b) => (Math.abs(a.along - b.along) > 1e-6 ? a.along - b.along : a.angle - b.angle));
  unnamed.forEach((entry, index) => {
    entry.source = `#${index}`;
  });

  let next = part;
  for (const entry of entries) {
    const live = [...next.faces()].find((face) => !face.name && samePoint(vec(face.center()), entry.at));
    if (!live) continue;
    next = next.named(makeFaceName(featureId, entry.role, entry.source), { faces: [live] });
  }
  return next;
}

function samePoint(a: Vec3, b: Vec3): boolean {
  return Math.abs(a[0] - b[0]) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4 && Math.abs(a[2] - b[2]) < 1e-4;
}
