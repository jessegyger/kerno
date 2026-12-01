/**
 * Fastener holes for M2–M5.
 * Clearance diameters are ISO 273 medium fit.
 * Counterbore and countersink head sizes are an ISO 4762 socket head plus seating clearance,
 * and the counterbore depth is the head height plus 0.5 mm.
 * Countersink included angle is 90° (metric). The kernel default of 82° is imperial.
 * Heat-set sizes are short brass insert pilot holes. There is no heat-set primitive;
 * that preset is a Hole of the pilot diameter.
 */
import { extendThroughCut, extentAlong } from './throughCut';

export const HOLE_SIZES = ['M2', 'M3', 'M4', 'M5'] as const;
export type HoleSize = (typeof HOLE_SIZES)[number];

export const HOLE_KINDS = ['clearance', 'counterbore', 'countersink', 'heatset'] as const;
export type HoleKind = (typeof HOLE_KINDS)[number];

/** None, a straight tap drill, or a bottoming tap drill. */
export const TAP_TYPES = ['none', 'straight', 'bottoming'] as const;
export type TapType = (typeof TAP_TYPES)[number];

/** None, metric coarse, or metric fine. A thread picks the tap-drill diameter. */
export const THREADS = ['none', 'coarse', 'fine'] as const;
export type ThreadChoice = (typeof THREADS)[number];

/** The hole starts on the face, or a distance in from that face. */
export const OFFSET_MODES = ['none', 'offset'] as const;
export type OffsetMode = (typeof OFFSET_MODES)[number];

/** Flat is the kernel hole. 118° and 135° add a drill point on a blind hole. */
export const DRILL_POINTS = ['flat', '118', '135'] as const;
export type DrillPoint = (typeof DRILL_POINTS)[number];

/** How far a through hole runs past the far face. Same overshoot as other cuts. */
export const HOLE_THROUGH_PAST_MM = 0.5;

/** Opening diameter until the user picks an M2–M5 preset. */
export const HOLE_DEFAULT_DIAMETER_MM = 20;

const CLEARANCE_DIAMETER: Record<HoleSize, number> = { M2: 2.4, M3: 3.4, M4: 4.5, M5: 5.5 };

/** Socket-head diameter and depth, including seating clearance. */
const HEAD: Record<HoleSize, { diameter: number; depth: number }> = {
  M2: { diameter: 4.4, depth: 2.5 },
  M3: { diameter: 6.5, depth: 3.5 },
  M4: { diameter: 8, depth: 4.5 },
  M5: { diameter: 10, depth: 5.5 },
};

const HEATSET: Record<HoleSize, { diameter: number; depth: number }> = {
  M2: { diameter: 3.2, depth: 4 },
  M3: { diameter: 4, depth: 5.7 },
  M4: { diameter: 5.6, depth: 8.1 },
  M5: { diameter: 6.4, depth: 9.5 },
};

const BLIND_DEPTH: Record<HoleSize, number> = { M2: 6, M3: 10, M4: 12, M5: 16 };

/** ISO metric tap drills. Coarse is M2×0.4, M3×0.5, M4×0.7, M5×0.8. Fine is the next smaller pitch. */
const TAP_DRILL: Record<'coarse' | 'fine', Record<HoleSize, number>> = {
  coarse: { M2: 1.6, M3: 2.5, M4: 3.3, M5: 4.2 },
  fine: { M2: 1.75, M3: 2.65, M4: 3.5, M5: 4.5 },
};

export const COUNTERSINK_ANGLE = 90;

export interface HolePreset {
  size: HoleSize;
  kind: HoleKind;
  /** Drill diameter, millimetres. */
  diameter: number;
  /** Blind depth used when the user has not typed one. Heat-set is the insert depth. */
  defaultDepth: number;
  headDiameter?: number;
  headDepth?: number;
  /** Included countersink angle, degrees. */
  angle?: number;
}

export interface HoleToolSpec {
  primitive: 'hole' | 'counterbore' | 'countersink';
  radius: number;
  depth: number;
  counterBoreRadius?: number;
  counterBoreDepth?: number;
  counterSinkRadius?: number;
  angle?: number;
  /** Included angle of a drill point added past the flat end of a blind hole. */
  drillPointAngle?: number;
}

/**
 * Heat-set inserts carry their own depth. Clearance, counterbore, and countersink do not:
 * their blind numbers are only a fallback when a saved hole has no depth at all.
 */
export function explicitPresetDepth(size: HoleSize, kind: HoleKind): number | null {
  if (kind !== 'heatset') return null;
  return HEATSET[size].depth;
}

/**
 * Counterbore and countersink mouths stay wider than the hole that is actually drilled.
 * A preset head is used when it already clears that hole. A larger pilot keeps the same
 * shoulder, so a 20 mm hole still gets a head that cuts instead of the M3 head.
 */
export function headDiameterForHole(preset: HolePreset, holeDiameter: number): number {
  const designed = preset.headDiameter ?? 0;
  const shoulder = Math.max(designed - preset.diameter, 0);
  const extra = shoulder > 0 ? shoulder : Math.max(holeDiameter * 0.2, 0.4);
  const head = Math.max(designed, holeDiameter + extra);
  return head > holeDiameter ? head : holeDiameter + extra;
}

export function holePreset(size: HoleSize, kind: HoleKind): HolePreset {
  if (kind === 'heatset') {
    const insert = HEATSET[size];
    return { size, kind, diameter: insert.diameter, defaultDepth: insert.depth };
  }
  const head = HEAD[size];
  if (kind === 'counterbore') {
    return {
      size,
      kind,
      diameter: CLEARANCE_DIAMETER[size],
      defaultDepth: Math.max(BLIND_DEPTH[size], head.depth),
      headDiameter: head.diameter,
      headDepth: head.depth,
    };
  }
  if (kind === 'countersink') {
    return {
      size,
      kind,
      diameter: CLEARANCE_DIAMETER[size],
      defaultDepth: BLIND_DEPTH[size],
      headDiameter: head.diameter,
      angle: COUNTERSINK_ANGLE,
    };
  }
  return { size, kind, diameter: CLEARANCE_DIAMETER[size], defaultDepth: BLIND_DEPTH[size] };
}

/** Pilot diameter. A tap or a thread uses the tap drill. Otherwise the preset diameter. */
export function pilotDiameter(size: HoleSize, kind: HoleKind, tap: TapType, thread: ThreadChoice): number {
  if (tap === 'none' && thread === 'none') return holePreset(size, kind).diameter;
  return TAP_DRILL[thread === 'fine' ? 'fine' : 'coarse'][size];
}

export function drillPointAngleOf(point: DrillPoint | unknown): number | undefined {
  if (point === '118') return 118;
  if (point === '135') return 135;
  return undefined;
}

/** Cone height of a drill point, from the full diameter to the tip. */
export function drillPointHeight(diameter: number, includedAngleDeg: number): number {
  const half = (includedAngleDeg * Math.PI) / 360;
  const tan = Math.tan(half);
  if (!(tan > 0) || !(diameter > 0)) return 0;
  return (diameter / 2) / tan;
}

/** Cone height of a countersink. For 90° this is (headDiameter − holeDiameter) / 2. */
export function countersinkHeight(headDiameter: number, holeDiameter: number, includedAngleDeg: number): number {
  const half = (includedAngleDeg * Math.PI) / 360;
  const tan = Math.tan(half);
  if (!(tan > 0)) return 0;
  return (headDiameter - holeDiameter) / 2 / tan;
}

/**
 * Which kernel primitive cuts this hole, and the numbers to pass it.
 * Clearance and heat-set are Hole. Counterbore and countersink use their primitives.
 * The drill is at least as deep as the head so the head is not left proud of the hole.
 */
export function holeToolSpec(
  preset: HolePreset,
  depthMm: number,
  diameterMm?: number,
  drillPointAngle?: number,
): HoleToolSpec {
  const diameter = diameterMm != null && diameterMm > 0 ? diameterMm : preset.diameter;
  const radius = diameter / 2;
  const point = drillPointAngle && drillPointAngle > 0 && drillPointAngle < 180 ? { drillPointAngle } : {};
  if (preset.kind === 'counterbore') {
    const counterBoreRadius = headDiameterForHole(preset, diameter) / 2;
    const counterBoreDepth = preset.headDepth ?? depthMm;
    return {
      primitive: 'counterbore',
      radius,
      depth: Math.max(depthMm, counterBoreDepth),
      counterBoreRadius,
      counterBoreDepth,
      ...point,
    };
  }
  if (preset.kind === 'countersink') {
    const counterSinkRadius = headDiameterForHole(preset, diameter) / 2;
    const angle = preset.angle ?? COUNTERSINK_ANGLE;
    const cone = countersinkHeight(counterSinkRadius * 2, radius * 2, angle);
    return {
      primitive: 'countersink',
      radius,
      depth: Math.max(depthMm, cone),
      counterSinkRadius,
      angle,
      ...point,
    };
  }
  return { primitive: 'hole', radius, depth: depthMm, ...point };
}

/**
 * Drill length that exits the far side of `box`.
 * Uses the same 0.5 mm past-the-face rule as other cuts.
 */
export function throughHoleDepth(
  origin: [number, number, number],
  inward: [number, number, number],
  box: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
): number {
  const extent = extentAlong(box, origin, inward);
  if (!Number.isFinite(extent.max)) return 0;
  return extendThroughCut(Math.max(extent.max, 0), extent);
}

export function holeKindLabel(kind: HoleKind): string {
  if (kind === 'counterbore') return 'Counterbore';
  if (kind === 'countersink') return 'Countersink';
  if (kind === 'heatset') return 'Heat-set';
  return 'Clearance';
}
