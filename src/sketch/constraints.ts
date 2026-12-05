import type { Expression, GeomSignature, SplitPolicy } from '../core/document/types';

export type SketchEntityKind = 'point' | 'line' | 'circle' | 'arc' | 'spline' | 'ellipse';

export interface SketchPointEntity {
  id: string;
  kind: 'point';
  x: number;
  y: number;
  fixed?: boolean;
  construction?: boolean;
  /** True for virtual intersection corners preserved for constraints/dimensions after fillet or chamfer. */
  virtual?: boolean;
  /** Optional owner curve id if this point is an endpoint/center of a curve. */
  ownerId?: string;
}

export interface SketchLineEntity {
  id: string;
  kind: 'line';
  p1: string;
  p2: string;
  construction?: boolean;
}

export interface SketchCircleEntity {
  id: string;
  kind: 'circle';
  center: string;
  radius: number;
  construction?: boolean;
}

export interface SketchArcEntity {
  id: string;
  kind: 'arc';
  p1: string;
  p2: string;
  center: string;
  radius: number;
  startAngle: number;
  endAngle: number;
  /** True when the arc sweeps counter-clockwise from p1 to p2. */
  ccw: boolean;
  construction?: boolean;
}

export interface SketchSplineEntity {
  id: string;
  kind: 'spline';
  ptIds: string[];
  closed?: boolean;
  construction?: boolean;
}

/** The major axis is a pair of points, so the axis ends take the usual point constraints. */
export interface SketchEllipseEntity {
  id: string;
  kind: 'ellipse';
  p1: string;
  p2: string;
  /** Half the width across the axis. */
  minor: number;
  construction?: boolean;
}

export type SketchEntity =
  | SketchPointEntity
  | SketchLineEntity
  | SketchCircleEntity
  | SketchArcEntity
  | SketchSplineEntity
  | SketchEllipseEntity;

export const CONSTRAINT_KINDS = [
  'coincident',
  'midpoint',
  'pointOnCurve',
  'horizontal',
  'vertical',
  'parallel',
  'perpendicular',
  'tangent',
  'concentric',
  'collinear',
  'equal',
  'fix',
  'symmetric',
] as const;

export type ConstraintKind = (typeof CONSTRAINT_KINDS)[number];

export const DIMENSION_KINDS = [
  'distance',
  'horizontalDistance',
  'verticalDistance',
  'angle',
  'radius',
  'diameter',
] as const;

export type DimensionKind = (typeof DIMENSION_KINDS)[number];

/**
 * Orientation-sensitive branch data stored on a constraint or dimension
 * so re-solving never flips tangency, angles, or signed offsets.
 */
export interface ConstraintSense {
  /** Tangent sense: 1 for aligned/external, -1 for opposite/internal. */
  tangentSense?: 1 | -1;
  tangentInside?: boolean;
  /** Signed side of a line (+1 or -1) for point-line distance or offset. */
  side?: 1 | -1;
  sideSign?: 1 | -1;
  /** Signed direction (+1 or -1) for horizontal/vertical difference or angle. */
  angleSense?: 1 | -1;
  angleSupplement?: boolean;
  arcCcw?: boolean;
  /** Line direction reversal flags for deterministic angle measurement. */
  rev1?: boolean;
  rev2?: boolean;
  /** Snapshot of fixed coordinates/radii when a 'fix' constraint is applied. */
  fixedCoords?: Record<string, [number, number] | number>;
  /** For line-line symmetry, true when l1.p1 corresponds to l2.p2. */
  swapEnds?: boolean;
  /** Live upstream link so projected/snapped geometry tracks upstream sketch and solid edits. */
  externalRef?: ExternalSketchRef;
}

export interface ExternalSketchTopoRef {
  kind: 'topo';
  body: string;
  name: string;
  signature?:
    | GeomSignature
    | {
        entity: 'face' | 'edge' | 'vertex';
        geomType: string;
        frame: number[];
        centroid: [number, number, number];
        size: number;
        bbox: [number, number, number, number, number, number];
        neighborNames: string[];
      };
  policy?: SplitPolicy;
}

export type ExternalSketchRef =
  | {
      kind: 'topoEdge';
      topo: ExternalSketchTopoRef;
      part: 'center' | 'start' | 'end' | 'mid' | 'whole';
    }
  | {
      kind: 'sketchEntity';
      sketchId: string;
      entityId: string;
      part?: 'center' | 'p1' | 'p2' | 'mid';
    };

export interface SketchConstraint {
  id: string;
  kind: ConstraintKind;
  /** Entity IDs (or datum 'pt_origin', 'axis_u', 'axis_v'). */
  refs: string[];
  sense?: ConstraintSense;
  /** True when created automatically from a drawing snap. */
  inferred?: boolean;
  /** True for internal structural constraints (e.g. polygon sides) that should not clutter the viewport. */
  hidden?: boolean;
}

export interface SketchDimension {
  id: string;
  kind: DimensionKind;
  refs: string[];
  expr: Expression;
  driving: boolean;
  sense?: ConstraintSense;
  /** Placed label position in sketch UV coordinates. */
  textPos?: [number, number];
  /**
   * The dimension belongs to an offset relation. It is shown and edited like any other
   * driving dimension, but the solver ignores it: the relation rebuilds the geometry
   * from this value, so the solver has nothing to constrain.
   */
  offset?: boolean;
  /**
   * A length on one line that already has a fillet or chamfer.
   * The value is the visible segment between those cuts. The sharp corner
   * underneath is longer by the setbacks, and the solver adds them back.
   */
  trimmedLine?: boolean;
}

export const ORIGIN_POINT_ID = 'pt_origin';
export const AXIS_U_ID = 'axis_u';
export const AXIS_V_ID = 'axis_v';

/** Short human-readable label for each constraint kind. */
export const CONSTRAINT_LABELS: Record<ConstraintKind, string> = {
  coincident: 'Coincident',
  midpoint: 'Midpoint',
  pointOnCurve: 'Point on Line / Curve',
  horizontal: 'Horizontal',
  vertical: 'Vertical',
  parallel: 'Parallel',
  perpendicular: 'Perpendicular',
  tangent: 'Tangent',
  concentric: 'Concentric',
  collinear: 'Collinear',
  equal: 'Equal',
  fix: 'Fix / Lock',
  symmetric: 'Symmetric',
};

export const DIMENSION_LABELS: Record<DimensionKind, string> = {
  distance: 'Distance',
  horizontalDistance: 'Horizontal Distance',
  verticalDistance: 'Vertical Distance',
  angle: 'Angle',
  radius: 'Radius',
  diameter: 'Diameter',
};

/** Curve entity ids among a constraint's refs (lines, circles, arcs, splines, ellipses). */
export function curveIdsInConstraintRefs(
  refs: readonly string[],
  entities: Record<string, SketchEntity>,
): string[] {
  const out: string[] = [];
  for (const id of refs) {
    const ent = entities[id];
    if (!ent) continue;
    if (
      ent.kind === 'line' ||
      ent.kind === 'circle' ||
      ent.kind === 'arc' ||
      ent.kind === 'spline' ||
      ent.kind === 'ellipse'
    ) {
      out.push(id);
    }
  }
  return out;
}
