/**
 * What the Fusion 360 add-in sends across the bridge.
 *
 * Every length is millimetres and every angle is degrees, converted once in the
 * add-in (the Fusion API works in centimetres). Sketch curves are in the sketch
 * plane's own 2D coordinates. Model-space targets (fillet edges) are world mm.
 *
 * The reader validates by hand so a bad bridge reply names the field that is wrong
 * in one sentence, the same way a bad command does.
 */

export const FUSION_MANIFEST_VERSION = 1;

export type Vec3 = [number, number, number];
export type Vec2 = [number, number];

export interface FusionSketchFrame {
  origin: Vec3;
  xAxis: Vec3;
  yAxis: Vec3;
  normal: Vec3;
}

export interface CurveLine {
  kind: 'line';
  start: Vec2;
  end: Vec2;
  construction?: boolean;
}

export interface CurveCircle {
  kind: 'circle';
  center: Vec2;
  radius: number;
  construction?: boolean;
}

export interface CurveArc {
  kind: 'arc';
  start: Vec2;
  mid: Vec2;
  end: Vec2;
  construction?: boolean;
}

export interface CurveSpline {
  kind: 'spline';
  points: Vec2[];
  closed?: boolean;
  construction?: boolean;
}

export type FusionCurve = CurveLine | CurveCircle | CurveArc | CurveSpline;

export interface FusionSketchText {
  index?: number;
  content: string;
  fontFamily?: string;
  sizeMm: number;
  origin: Vec2;
  contours: Vec2[][];
  bbox: { min: Vec2; max: Vec2 };
}

export interface FusionSketchPointOwner {
  curveIndex: number;
  role: 'p1' | 'p2' | 'c';
}

export interface FusionSketchRef {
  curveIndex?: number;
  kind?: 'point';
  isOrigin?: boolean;
  coords?: Vec2;
  owners?: FusionSketchPointOwner[];
}

export interface FusionSketchConstraint {
  kind: string;
  refs: Record<string, FusionSketchRef>;
  parentCurves?: number[];
  childCurves?: number[];
  expression?: string;
  valueMm?: number;
}

export interface FusionSketchDimension {
  kind: string;
  orientation?: 'aligned' | 'horizontal' | 'vertical';
  isDriving: boolean;
  expression: string;
  valueMm: number;
  textPosition?: Vec2;
  refs: Record<string, FusionSketchRef>;
}

export interface FusionSketchStep {
  kind: 'sketch';
  id: string;
  name: string;
  /** The sketch's own frame. Null means the XY origin plane. */
  frame: FusionSketchFrame | null;
  curves: FusionCurve[];
  /** SketchText entities exported as exact 2D UV glyph contours. */
  texts?: FusionSketchText[];
  /** Geometric constraints exported from Fusion (plus shared-vertex coincidences & fixed entities). */
  constraints?: FusionSketchConstraint[];
  /** Sketch dimensions exported from Fusion with their live parameter expressions. */
  dimensions?: FusionSketchDimension[];
  /** Some curves could not be read. The step still builds, and says what is missing. */
  partial?: string;
}

/** One curve of a profile boundary, by index into the sketch's `curves`. */
export interface FusionProfile {
  curves: number[];
  /** When the profile is a Fusion SketchText, its index in the sketch's `texts`. */
  textIndex?: number;
  /** Area in mm², as Fusion measures the region. Used when curve ids cannot settle it. */
  area?: number;
}

export interface FusionExtrudeStep {
  kind: 'feature';
  type: 'extrude';
  id: string;
  name: string;
  sketchStepId: string;
  sketchName: string;
  profiles: FusionProfile[];
  /** Optional BRepFace profiles selected directly on an existing body (pure or mixed with sketch profiles). */
  faceProfiles?: FusionFaceTarget[];
  /** Signed millimetres. Negative goes opposite the sketch normal. */
  distance: string;
  distance2?: string;
  /** Optional taper angle in degrees (negative narrows inward, positive flares outward). */
  taper?: string;
  taper2?: string;
  /** Optional start-plane offset along the sketch normal (mm) for Offset / From Object starts. */
  startOffset?: number;
  span: 'one' | 'symmetric' | 'two';
  /** For symmetric extrudes: true = Fusion Whole Length (halved in Kerno), false = Fusion Half Length (per-side). */
  symmetricFullLength?: boolean;
  operation: 'new' | 'join' | 'cut';
  /** The bodies a join or cut lands in, so gcad does not have to guess. */
  targets?: FusionMoveTarget[];
  note?: string;
}

export type FusionLoftSection =
  | {
      kind: 'profile';
      sketchStepId: string;
      sketchName: string;
      profiles: FusionProfile[];
    }
  | {
      kind: 'face';
      face: FusionFaceTarget;
    };

export interface FusionLoftStep {
  kind: 'feature';
  type: 'loft';
  id: string;
  name: string;
  sections: FusionLoftSection[];
  start?: 'free' | 'direction' | 'tangent';
  end?: 'free' | 'direction' | 'tangent';
  closed?: boolean;
  operation: 'new' | 'join' | 'cut' | 'intersect';
  targets?: FusionMoveTarget[];
  note?: string;
}

/** A face beside a chamfer edge, with Fusion's own ordering (face one, then face two). */
export interface FusionFaceTarget {
  at: Vec3;
  normal?: Vec3;
}

/** A model-space point on the edge Fusion rounded. gcad matches by geometry. */
export interface FusionEdgeTarget {
  midpoint: Vec3;
  label?: string;
  /** Chamfer edges only: the two adjacent faces, in Fusion's order. */
  faces?: FusionFaceTarget[];
}

export interface FusionFilletStep {
  kind: 'feature';
  type: 'fillet';
  id: string;
  name: string;
  radius: string;
  edges: FusionEdgeTarget[];
}

export interface FusionChamferStep {
  kind: 'feature';
  type: 'chamfer';
  id: string;
  name: string;
  mode: 'equal' | 'twoDistance';
  distance1: string;
  distance2?: string;
  /** Fusion's two-distance chamfer "flipped": distance one is measured on the other face. */
  swapped?: boolean[];
  edges: FusionEdgeTarget[];
}

/** A body a Fusion move grabs, found again in gcad by its place and size. */
export interface FusionMoveTarget {
  centroid: Vec3;
  name?: string;
  bbox?: [number, number, number, number, number, number];
}

export interface FusionMoveStep {
  kind: 'feature';
  type: 'move' | 'moveface';
  id: string;
  name: string;
  targets: FusionMoveTarget[];
  faces?: FusionFaceTarget[];
  /** Millimetres. */
  translation: Vec3;
  /** Degrees, about X then Y then Z, around the pivot (default world origin). */
  rotation: Vec3;
  pivot?: Vec3;
  note?: string;
}

/** Bodies a step acts on, named by where they are. */
export interface FusionBodiesStep {
  kind: 'feature';
  type: 'copypastebody' | 'remove';
  id: string;
  name: string;
  targets: FusionMoveTarget[];
}

/** A face a step acts on, named by where it is. gcad finds a face from its centroid. */
export interface FusionFaceTarget {
  at: Vec3;
  normal?: Vec3;
  body?: FusionMoveTarget;
  bodyName?: string;
}

/** Offset a face along its normal, or delete it and heal the gap. */
export interface FusionFacesStep {
  kind: 'feature';
  type: 'offsetfaces' | 'deleteface';
  id: string;
  name: string;
  faces: FusionFaceTarget[];
  /** Millimetres, for an offset faces step. */
  distance?: string;
}

/** Join, cut, or intersect a target body with tool bodies. */
export interface FusionCombineStep {
  kind: 'feature';
  type: 'combine';
  id: string;
  name: string;
  operation: 'join' | 'cut' | 'intersect';
  target: FusionMoveTarget;
  tools: FusionMoveTarget[];
  keepTools: boolean;
}

/** Split bodies with a planar face or construction plane. */
export interface FusionSplitStep {
  kind: 'feature';
  type: 'splitBody';
  id: string;
  name: string;
  targets: FusionMoveTarget[];
  targetNames?: string[];
  tool:
    | { kind: 'face'; at: Vec3; normal: Vec3; body?: FusionMoveTarget }
    | { kind: 'plane'; name?: string; origin: Vec3; normal: Vec3 };
  extendTool: boolean;
}

/** Mirror bodies or faces across a planar face or construction/origin plane. */
export interface FusionMirrorStep {
  kind: 'feature';
  type: 'mirror';
  id: string;
  name: string;
  targets: FusionMoveTarget[];
  faces?: FusionFaceTarget[];
  operation?: 'join' | 'newBody';
  plane: { kind: 'face' | 'plane'; at: Vec3; normal: Vec3; name?: string; body?: FusionMoveTarget };
}

export type FusionSweepPathSegment =
  | { kind: 'line'; a: Vec3; b: Vec3 }
  | { kind: 'arc'; a: Vec3; mid: Vec3; b: Vec3 }
  | { kind: 'circle'; center: Vec3; normal: Vec3; radius: number }
  | { kind: 'polyline'; points: Vec3[] };

/** Sweep a sketch profile along a 3D path. */
export interface FusionSweepStep {
  kind: 'feature';
  type: 'sweep';
  id: string;
  name: string;
  sketchStepId: string;
  sketchName?: string;
  profiles: FusionProfile[];
  segments: FusionSweepPathSegment[];
  operation: 'new' | 'join' | 'cut' | 'intersect';
  targets?: FusionMoveTarget[];
}

/** Pattern bodies in 1 or 2 linear directions. */
export interface FusionPatternRectStep {
  kind: 'feature';
  type: 'patternRect';
  id: string;
  name: string;
  targets: FusionMoveTarget[];
  dir1: Vec3;
  count1: string;
  distance1: string;
  spacingType: 'extent' | 'spacing';
  symmetric1: boolean;
  dir2?: Vec3;
  count2?: string;
  distance2?: string;
  symmetric2?: boolean;
}

/** A Fusion construction plane (offset, midplane, angle, tangent, etc.) walked into a Kerno construction plane. */
export interface FusionConstructionPlaneStep {
  kind: 'feature';
  type: 'constructionPlane';
  id: string;
  name: string;
  origin: Vec3;
  normal: Vec3;
  xAxis?: Vec3;
  yAxis?: Vec3;
  definitionType?: string;
  offsetMm?: number;
  offsetExpr?: string;
  basePlaneName?: string;
  visible?: boolean;
}

/** A timeline step gcad cannot perform yet. It is reported, never faked. */
export interface FusionUnsupportedStep {
  kind: 'feature';
  type: string;
  id: string;
  name: string;
  reason: string;
}

export interface FusionRevolveAxis {
  origin: Vec3;
  end: Vec3;
  direction: Vec3;
  datum?: 'x' | 'y' | 'z';
  sketchName?: string;
  sketchStepId?: string;
  curveIndex?: number;
}

export interface FusionRevolveStep {
  kind: 'feature';
  type: 'revolve';
  id: string;
  name: string;
  sketchStepId: string;
  sketchName: string;
  profiles: FusionProfile[];
  axis: FusionRevolveAxis;
  angle: string;
  angle2?: string;
  span: 'one' | 'two';
  operation: 'new' | 'join' | 'cut' | 'intersect';
  targets?: FusionMoveTarget[];
}

export interface FusionScaleStep {
  kind: 'feature';
  type: 'scale';
  id: string;
  name: string;
  targets: FusionMoveTarget[];
  mode: 'uniform' | 'nonUniform';
  factor?: string;
  sx?: string;
  sy?: string;
  sz?: string;
  anchor: 'center' | 'origin' | 'point';
  point?: Vec3;
}

export type FusionSupportableStep =
  | FusionSketchStep
  | FusionExtrudeStep
  | FusionRevolveStep
  | FusionLoftStep
  | FusionScaleStep
  | FusionFilletStep
  | FusionChamferStep
  | FusionMoveStep
  | FusionBodiesStep
  | FusionFacesStep
  | FusionCombineStep
  | FusionSplitStep
  | FusionMirrorStep
  | FusionSweepStep
  | FusionPatternRectStep
  | FusionConstructionPlaneStep;

export type FusionStep = FusionSupportableStep | FusionUnsupportedStep;

export interface FusionParameter {
  name: string;
  expression: string;
  /** Fusion's unit string, such as "mm", "deg", or "" for unitless. */
  unit?: string;
  comment?: string;
}

export interface FusionBodyExpectation {
  name?: string;
  volumeMm3?: number;
  areaMm2?: number;
  bbox?: [number, number, number, number, number, number];
  faceCount?: number;
  edgeCount?: number;
}

export interface FusionManifest {
  version: number;
  source: {
    app: 'fusion';
    designId: string;
    designName: string;
    exportedAt: string;
    units: 'mm';
  };
  parameters: FusionParameter[];
  steps: FusionStep[];
  warnings: string[];
  /** Optional per-step resulting body names & bounds extracted from dump.json v2 timeline. */
  bodyHints?: Record<string, FusionMoveTarget[]>;
  /** Optional per-step resulting body volume/area/bbox/faceCount expectations from dump.json v2. */
  stepExpectations?: Record<string, FusionBodyExpectation[]>;
}

/** Words a person can act on, not a stack trace. */
function fail(where: string, expected: string): never {
  throw new Error(`The Fusion manifest is not valid. ${where} ${expected}.`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readVec(value: unknown, where: string, length: 2 | 3): number[] {
  if (!Array.isArray(value) || value.length !== length) fail(where, `must be ${length} numbers`);
  const out: number[] = [];
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isFinite(item)) fail(where, 'must be finite numbers');
    out.push(item);
  }
  return out;
}

function readVec3(value: unknown, where: string): Vec3 {
  const [x, y, z] = readVec(value, where, 3);
  return [x, y, z];
}

function readBbox(value: unknown, where: string): [number, number, number, number, number, number] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length !== 6) fail(where, 'must be 6 numbers');
  const out: number[] = [];
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isFinite(item)) fail(where, 'must be 6 numbers');
    out.push(item);
  }
  return out as [number, number, number, number, number, number];
}

function readVec2(value: unknown, where: string): Vec2 {
  const [x, y] = readVec(value, where, 2);
  return [x, y];
}

function readText(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) fail(where, 'must be a non-empty string');
  return value;
}

function readOptionalText(value: unknown, where: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return readText(value, where);
}

function readExpression(value: unknown, where: string): string {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  fail(where, 'must be a length expression such as "20 mm" or "width * 2"');
}

function readFrame(value: unknown, where: string): FusionSketchFrame | null {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) fail(where, 'must be an object or null');
  return {
    origin: readVec3(value.origin, `${where}.origin`),
    xAxis: readVec3(value.xAxis, `${where}.xAxis`),
    yAxis: readVec3(value.yAxis, `${where}.yAxis`),
    normal: readVec3(value.normal, `${where}.normal`),
  };
}

function readCurve(value: unknown, where: string): FusionCurve {
  if (!isObject(value)) fail(where, 'must be an object');
  const construction = value.construction === true ? { construction: true } : {};
  if (value.kind === 'line') {
    return { kind: 'line', start: readVec2(value.start, `${where}.start`), end: readVec2(value.end, `${where}.end`), ...construction };
  }
  if (value.kind === 'circle') {
    if (typeof value.radius !== 'number' || !(value.radius > 0)) fail(`${where}.radius`, 'must be a positive number');
    return { kind: 'circle', center: readVec2(value.center, `${where}.center`), radius: value.radius, ...construction };
  }
  if (value.kind === 'arc') {
    return {
      kind: 'arc',
      start: readVec2(value.start, `${where}.start`),
      mid: readVec2(value.mid, `${where}.mid`),
      end: readVec2(value.end, `${where}.end`),
      ...construction,
    };
  }
  if (value.kind === 'spline') {
    if (!Array.isArray(value.points) || value.points.length < 2) {
      fail(`${where}.points`, 'must be an array of at least 2 points');
    }
    return {
      kind: 'spline',
      points: value.points.map((pt, at) => readVec2(pt, `${where}.points[${at}]`)),
      ...(value.closed === true ? { closed: true } : {}),
      ...construction,
    };
  }
  return fail(`${where}.kind`, 'must be "line", "circle", "arc", or "spline"');
}

function readEdgeTargets(value: unknown, where: string): FusionEdgeTarget[] {
  if (!Array.isArray(value) || value.length === 0) fail(where, 'must be at least one edge');
  return value.map((item, index) => {
    if (!isObject(item)) fail(`${where}[${index}]`, 'must be an object');
    return {
      midpoint: readVec3(item.midpoint, `${where}[${index}].midpoint`),
      ...(item.label ? { label: String(item.label) } : {}),
      ...(Array.isArray(item.faces)
        ? {
            faces: item.faces.map((face, faceIndex) => {
              if (!isObject(face)) fail(`${where}[${index}].faces[${faceIndex}]`, 'must be an object');
              return {
                at: readVec3(face.at, `${where}[${index}].faces[${faceIndex}].at`),
                ...(face.normal !== undefined
                  ? { normal: readVec3(face.normal, `${where}[${index}].faces[${faceIndex}].normal`) }
                  : {}),
              };
            }),
          }
        : {}),
    };
  });
}

function readProfiles(value: unknown, where: string): FusionProfile[] {
  if (!Array.isArray(value) || value.length === 0) fail(where, 'must be at least one profile');
  return value.map((item, index) => {
    if (!isObject(item)) fail(`${where}[${index}]`, 'must be an object');
    const textIndex =
      typeof item.textIndex === 'number' && Number.isInteger(item.textIndex) && item.textIndex >= 0
        ? item.textIndex
        : undefined;
    if (textIndex !== undefined) {
      return { curves: [], textIndex };
    }
    if (!Array.isArray(item.curves) || item.curves.length === 0) fail(`${where}[${index}].curves`, 'must list at least one curve');
    const curves = item.curves.map((curve, at) => {
      if (typeof curve !== 'number' || !Number.isInteger(curve) || curve < 0) fail(`${where}[${index}].curves[${at}]`, 'must be a curve index');
      return curve;
    });
    return {
      curves,
      ...(typeof item.area === 'number' && Number.isFinite(item.area) && item.area > 0 ? { area: item.area } : {}),
    };
  });
}

function readBodyTargets(value: unknown, where: string): FusionMoveTarget[] {
  if (!Array.isArray(value) || value.length === 0) fail(where, 'must name at least one body');
  return value.map((item, at): FusionMoveTarget => {
    if (!isObject(item)) fail(`${where}[${at}]`, 'must be an object');
    const bbox = readBbox(item.bbox, `${where}[${at}].bbox`);
    return {
      centroid: readVec3(item.centroid, `${where}[${at}].centroid`),
      ...(typeof item.name === 'string' && item.name ? { name: item.name } : {}),
      ...(bbox ? { bbox } : {}),
    };
  });
}

function readStep(value: unknown, index: number): FusionStep {
  const where = `steps[${index}]`;
  if (!isObject(value)) fail(where, 'must be an object');
  const id = readText(value.id, `${where}.id`);
  const name = readText(value.name, `${where}.name`);

  // A reason means the add-in could not read the whole step. A sketch that lost only
  // some curves is still worth drawing, so it comes across carrying the reason.
  const reason = typeof value.reason === 'string' && value.reason.trim() ? value.reason.trim() : '';

  if (value.kind === 'sketch') {
    if (!Array.isArray(value.curves)) fail(`${where}.curves`, 'must be an array');
    const curves = value.curves.map((curve, at) => readCurve(curve, `${where}.curves[${at}]`));
    const texts: FusionSketchText[] = Array.isArray(value.texts)
      ? value.texts
          .filter((t): t is Record<string, unknown> => isObject(t) && Array.isArray(t.contours) && t.contours.length > 0)
          .map((t, ti) => {
            const contours: Vec2[][] = (t.contours as unknown[])
              .filter((r): r is unknown[] => Array.isArray(r) && r.length >= 3)
              .map((r, ri) => r.map((pt, pi) => readVec2(pt, `${where}.texts[${ti}].contours[${ri}][${pi}]`)));
            const bboxObj = isObject(t.bbox) ? t.bbox : {};
            const min = Array.isArray(bboxObj.min)
              ? readVec2(bboxObj.min, `${where}.texts[${ti}].bbox.min`)
              : (contours[0]?.[0] ?? ([0, 0] as Vec2));
            const max = Array.isArray(bboxObj.max)
              ? readVec2(bboxObj.max, `${where}.texts[${ti}].bbox.max`)
              : min;
            const origin = Array.isArray(t.origin) ? readVec2(t.origin, `${where}.texts[${ti}].origin`) : min;
            return {
              ...(typeof t.index === 'number' ? { index: t.index } : {}),
              content: typeof t.content === 'string' && t.content ? t.content : 'Text',
              ...(typeof t.fontFamily === 'string' && t.fontFamily ? { fontFamily: t.fontFamily } : {}),
              sizeMm: typeof t.sizeMm === 'number' && Number.isFinite(t.sizeMm) && t.sizeMm > 0 ? t.sizeMm : 5,
              origin,
              contours,
              bbox: { min, max },
            };
          })
          .filter((t) => t.contours.length > 0)
      : [];
    const readSketchRef = (raw: unknown): FusionSketchRef | null => {
      if (!isObject(raw)) return null;
      const out: FusionSketchRef = {};
      if (typeof raw.curveIndex === 'number' && Number.isInteger(raw.curveIndex) && raw.curveIndex >= 0) {
        out.curveIndex = raw.curveIndex;
      }
      if (raw.kind === 'point') out.kind = 'point';
      if (raw.isOrigin === true) out.isOrigin = true;
      if (Array.isArray(raw.coords) && raw.coords.length === 2 && typeof raw.coords[0] === 'number' && typeof raw.coords[1] === 'number') {
        out.coords = [raw.coords[0], raw.coords[1]];
      }
      if (Array.isArray(raw.owners)) {
        const owners: FusionSketchPointOwner[] = [];
        for (const ow of raw.owners) {
          if (isObject(ow) && typeof ow.curveIndex === 'number' && (ow.role === 'p1' || ow.role === 'p2' || ow.role === 'c')) {
            owners.push({ curveIndex: ow.curveIndex, role: ow.role });
          }
        }
        if (owners.length > 0) out.owners = owners;
      }
      return out.curveIndex !== undefined || out.kind === 'point' ? out : null;
    };
    const readSketchRefs = (raw: unknown): Record<string, FusionSketchRef> => {
      const refs: Record<string, FusionSketchRef> = {};
      if (!isObject(raw)) return refs;
      for (const [k, v] of Object.entries(raw)) {
        const parsed = readSketchRef(v);
        if (parsed) refs[k] = parsed;
      }
      return refs;
    };
    const constraints: FusionSketchConstraint[] = Array.isArray(value.constraints)
      ? value.constraints
          .filter((c): c is Record<string, unknown> => isObject(c) && typeof c.kind === 'string')
          .map((c) => {
            const out: FusionSketchConstraint = {
              kind: c.kind as string,
              refs: isObject(c.refs) ? readSketchRefs(c.refs) : {},
            };
            if (Array.isArray(c.parentCurves)) {
              out.parentCurves = c.parentCurves.filter((n): n is number => typeof n === 'number' && Number.isInteger(n));
            }
            if (Array.isArray(c.childCurves)) {
              out.childCurves = c.childCurves.filter((n): n is number => typeof n === 'number' && Number.isInteger(n));
            }
            if (typeof c.expression === 'string' && c.expression) out.expression = c.expression;
            if (typeof c.valueMm === 'number' && Number.isFinite(c.valueMm)) out.valueMm = c.valueMm;
            return out;
          })
          .filter((c) => Object.keys(c.refs).length > 0 || (c.parentCurves && c.parentCurves.length > 0))
      : [];
    const dimensions: FusionSketchDimension[] = Array.isArray(value.dimensions)
      ? value.dimensions
          .filter(
            (d): d is Record<string, unknown> =>
              isObject(d) && typeof d.kind === 'string' && typeof d.expression === 'string' && isObject(d.refs),
          )
          .map((d) => {
            const orientation =
              d.orientation === 'horizontal' || d.orientation === 'vertical' || d.orientation === 'aligned'
                ? (d.orientation as 'horizontal' | 'vertical' | 'aligned')
                : undefined;
            const textPosition =
              Array.isArray(d.textPosition) &&
              d.textPosition.length === 2 &&
              typeof d.textPosition[0] === 'number' &&
              typeof d.textPosition[1] === 'number'
                ? ([d.textPosition[0], d.textPosition[1]] as Vec2)
                : undefined;
            return {
              kind: d.kind as string,
              ...(orientation ? { orientation } : {}),
              isDriving: d.isDriving !== false,
              expression: d.expression as string,
              valueMm: typeof d.valueMm === 'number' && Number.isFinite(d.valueMm) ? d.valueMm : 0,
              ...(textPosition ? { textPosition } : {}),
              refs: readSketchRefs(d.refs),
            };
          })
          .filter((d) => Object.keys(d.refs).length > 0)
      : [];
    const foundObj =
      value.found && typeof value.found === 'object' && !Array.isArray(value.found)
        ? (value.found as Record<string, unknown>)
        : null;
    // A Fusion sketch with `found: {}` and a valid frame is genuinely blank (0 entities of
    // any kind), not an unreadable sketch with dropped splines — create an empty Kerno sketch.
    const isTrulyEmptySketch =
      foundObj !== null &&
      Object.keys(foundObj).length === 0 &&
      curves.length === 0 &&
      texts.length === 0 &&
      value.frame !== undefined;
    if (reason && curves.length === 0 && texts.length === 0 && !isTrulyEmptySketch) {
      return { kind: 'feature', type: 'sketch', id, name, reason };
    }
    return {
      kind: 'sketch',
      id,
      name,
      frame: readFrame(value.frame, `${where}.frame`),
      curves,
      ...(texts.length > 0 ? { texts } : {}),
      ...(constraints.length > 0 ? { constraints } : {}),
      ...(dimensions.length > 0 ? { dimensions } : {}),
      ...(reason && !isTrulyEmptySketch ? { partial: reason } : {}),
    };
  }

  if (reason) {
    return {
      kind: 'feature',
      type: typeof value.type === 'string' && value.type ? value.type : 'feature',
      id,
      name,
      reason,
    };
  }

  const type = typeof value.type === 'string' ? value.type : '';
  if (type === 'extrude') {
    const span = value.span;
    if (span !== 'one' && span !== 'symmetric' && span !== 'two') fail(`${where}.span`, 'must be "one", "symmetric", or "two"');
    const operation = value.operation;
    if (operation !== 'new' && operation !== 'join' && operation !== 'cut') fail(`${where}.operation`, 'must be "new", "join", or "cut"');
    const faceProfiles: FusionFaceTarget[] | undefined =
      Array.isArray(value.faceProfiles) && value.faceProfiles.length > 0
        ? value.faceProfiles.map((item, at): FusionFaceTarget => {
            if (!isObject(item)) fail(`${where}.faceProfiles[${at}]`, 'must be an object.');
            const out: FusionFaceTarget = { at: readVec3(item.at, `${where}.faceProfiles[${at}].at`) };
            if (item.normal !== undefined) out.normal = readVec3(item.normal, `${where}.faceProfiles[${at}].normal`);
            if (typeof item.bodyName === 'string' && item.bodyName) out.bodyName = item.bodyName;
            return out;
          })
        : undefined;
    const profiles = Array.isArray(value.profiles)
      ? readProfiles(value.profiles, `${where}.profiles`)
      : [];
    return {
      kind: 'feature',
      type: 'extrude',
      id,
      name,
      sketchStepId:
        typeof value.sketchStepId === 'string'
          ? value.sketchStepId
          : faceProfiles && faceProfiles.length > 0
            ? ''
            : readText(value.sketchStepId, `${where}.sketchStepId`),
      sketchName: readOptionalText(value.sketchName, `${where}.sketchName`) ?? 'the sketch',
      profiles,
      ...(faceProfiles && faceProfiles.length > 0 ? { faceProfiles } : {}),
      distance: readExpression(value.distance, `${where}.distance`),
      ...(value.distance2 !== undefined ? { distance2: readExpression(value.distance2, `${where}.distance2`) } : {}),
      ...(value.taper !== undefined ? { taper: readExpression(value.taper, `${where}.taper`) } : {}),
      ...(value.taper2 !== undefined ? { taper2: readExpression(value.taper2, `${where}.taper2`) } : {}),
      ...(typeof value.startOffset === 'number' && Number.isFinite(value.startOffset) ? { startOffset: value.startOffset } : {}),
      span,
      ...(typeof value.symmetricFullLength === 'boolean' ? { symmetricFullLength: value.symmetricFullLength } : {}),
      operation,
      ...(Array.isArray(value.targets) ? { targets: readBodyTargets(value.targets, `${where}.targets`) } : {}),
      ...(value.note ? { note: String(value.note) } : {}),
    };
  }

  if (type === 'loft') {
    if (!Array.isArray(value.sections) || value.sections.length < 2) {
      fail(`${where}.sections`, 'must be a list of at least 2 loft sections');
    }
    const operation = value.operation;
    if (operation !== 'new' && operation !== 'join' && operation !== 'cut' && operation !== 'intersect') {
      fail(`${where}.operation`, 'must be "new", "join", "cut", or "intersect"');
    }
    const readEnd = (rawEnd: unknown): 'free' | 'direction' | 'tangent' =>
      rawEnd === 'direction' || rawEnd === 'tangent' ? rawEnd : 'free';
    const sections: FusionLoftSection[] = value.sections.map((item, at): FusionLoftSection => {
      if (!isObject(item)) fail(`${where}.sections[${at}]`, 'must be an object');
      if (item.kind === 'face') {
        if (!isObject(item.face)) fail(`${where}.sections[${at}].face`, 'must be an object');
        const ft: FusionFaceTarget = { at: readVec3(item.face.at, `${where}.sections[${at}].face.at`) };
        if (Array.isArray(item.face.normal)) {
          ft.normal = readVec3(item.face.normal, `${where}.sections[${at}].face.normal`);
        }
        return { kind: 'face', face: ft };
      }
      const sketchStepId = readText(item.sketchStepId, `${where}.sections[${at}].sketchStepId`);
      const sketchName = readOptionalText(item.sketchName, `${where}.sections[${at}].sketchName`) ?? 'the sketch';
      const profiles = readProfiles(item.profiles, `${where}.sections[${at}].profiles`);
      return { kind: 'profile', sketchStepId, sketchName, profiles };
    });
    return {
      kind: 'feature',
      type: 'loft',
      id,
      name,
      sections,
      start: readEnd(value.start),
      end: readEnd(value.end),
      closed: value.closed === true,
      operation,
      ...(Array.isArray(value.targets) ? { targets: readBodyTargets(value.targets, `${where}.targets`) } : {}),
      ...(value.note ? { note: String(value.note) } : {}),
    };
  }

  if (type === 'fillet') {
    return {
      kind: 'feature',
      type: 'fillet',
      id,
      name,
      radius: readExpression(value.radius, `${where}.radius`),
      edges: readEdgeTargets(value.edges, `${where}.edges`),
    };
  }

  if (type === 'move' || type === 'moveface') {
    const faces: FusionFaceTarget[] | undefined =
      Array.isArray(value.faces) && value.faces.length > 0
        ? value.faces.map((item, at): FusionFaceTarget => {
            if (!isObject(item)) fail(`${where}.faces[${at}]`, 'must be an object');
            const out: FusionFaceTarget = { at: readVec3(item.at, `${where}.faces[${at}].at`) };
            if (Array.isArray(item.normal)) out.normal = readVec3(item.normal, `${where}.faces[${at}].normal`);
            if (isObject(item.body)) out.body = readBodyTargets([item.body], `${where}.faces[${at}].body`)[0];
            if (typeof item.bodyName === 'string' && item.bodyName.trim()) out.bodyName = item.bodyName.trim();
            return out;
          })
        : undefined;
    const targets =
      Array.isArray(value.targets) && value.targets.length > 0
        ? readBodyTargets(value.targets, `${where}.targets`)
        : faces
          ? []
          : readBodyTargets(value.targets, `${where}.targets`);
    return {
      kind: 'feature',
      type,
      id,
      name,
      targets,
      ...(faces ? { faces } : {}),
      translation: readVec3(value.translation, `${where}.translation`),
      rotation: readVec3(value.rotation, `${where}.rotation`),
      ...(Array.isArray(value.pivot) ? { pivot: readVec3(value.pivot, `${where}.pivot`) } : {}),
      ...(value.note ? { note: String(value.note) } : {}),
    };
  }

  if (type === 'splitBody') {
    if (!isObject(value.tool)) fail(`${where}.tool`, 'must name the face or plane it splits with');
    if (value.tool.kind === 'plane' || Array.isArray(value.tool.origin)) {
      return {
        kind: 'feature',
        type: 'splitBody',
        id,
        name,
        targets: Array.isArray(value.targets) ? readBodyTargets(value.targets, `${where}.targets`) : [],
        ...(Array.isArray(value.targetNames)
          ? { targetNames: value.targetNames.filter((n): n is string => typeof n === 'string' && n.length > 0) }
          : {}),
        tool: {
          kind: 'plane',
          ...(typeof value.tool.name === 'string' && value.tool.name ? { name: value.tool.name } : {}),
          origin: readVec3(value.tool.origin, `${where}.tool.origin`),
          normal: readVec3(value.tool.normal, `${where}.tool.normal`),
        },
        extendTool: value.extendTool !== false,
      };
    }
    if (!Array.isArray(value.tool.at)) fail(`${where}.tool`, 'must name the face it splits with');
    return {
      kind: 'feature',
      type: 'splitBody',
      id,
      name,
      targets: readBodyTargets(value.targets, `${where}.targets`),
      tool: {
        kind: 'face',
        at: readVec3(value.tool.at, `${where}.tool.at`),
        normal: readVec3(value.tool.normal, `${where}.tool.normal`),
        ...(isObject(value.tool.body) ? { body: readBodyTargets([value.tool.body], `${where}.tool.body`)[0] } : {}),
      },
      extendTool: value.extendTool !== false,
    };
  }

  if (type === 'mirror') {
    if (!isObject(value.plane) || !Array.isArray(value.plane.at)) fail(`${where}.plane`, 'must name the plane it mirrors across');
    const faces: FusionFaceTarget[] | undefined =
      Array.isArray(value.faces) && value.faces.length > 0
        ? value.faces.map((item, at): FusionFaceTarget => {
            if (!isObject(item)) fail(`${where}.faces[${at}]`, 'must be an object');
            const out: FusionFaceTarget = { at: readVec3(item.at, `${where}.faces[${at}].at`) };
            if (Array.isArray(item.normal)) out.normal = readVec3(item.normal, `${where}.faces[${at}].normal`);
            if (isObject(item.body)) out.body = readBodyTargets([item.body], `${where}.faces[${at}].body`)[0];
            if (typeof item.bodyName === 'string' && item.bodyName.trim()) out.bodyName = item.bodyName.trim();
            return out;
          })
        : undefined;
    const targets =
      Array.isArray(value.targets) && value.targets.length > 0
        ? readBodyTargets(value.targets, `${where}.targets`)
        : faces
          ? []
          : readBodyTargets(value.targets, `${where}.targets`);
    const operation: 'join' | 'newBody' | undefined =
      value.operation === 'newBody' || value.isCombine === false
        ? 'newBody'
        : value.operation === 'join' || value.isCombine === true
          ? 'join'
          : undefined;
    return {
      kind: 'feature',
      type: 'mirror',
      id,
      name,
      targets,
      ...(faces ? { faces } : {}),
      ...(operation ? { operation } : {}),
      plane: {
        kind: value.plane.kind === 'plane' ? 'plane' : 'face',
        at: readVec3(value.plane.at, `${where}.plane.at`),
        normal: readVec3(value.plane.normal, `${where}.plane.normal`),
        ...(typeof value.plane.name === 'string' && value.plane.name ? { name: value.plane.name } : {}),
        ...(isObject(value.plane.body) ? { body: readBodyTargets([value.plane.body], `${where}.plane.body`)[0] } : {}),
      },
    };
  }

  if (type === 'combine') {
    const operation = value.operation;
    if (operation !== 'join' && operation !== 'cut' && operation !== 'intersect') {
      fail(`${where}.operation`, 'must be "join", "cut", or "intersect"');
    }
    if (!isObject(value.target)) fail(`${where}.target`, 'must name the target body');
    return {
      kind: 'feature',
      type: 'combine',
      id,
      name,
      operation,
      target: readBodyTargets([value.target], `${where}.target`)[0],
      tools: readBodyTargets(value.tools, `${where}.tools`),
      keepTools: value.keepTools === true,
    };
  }

  if (type === 'copypastebody' || type === 'remove') {
    return {
      kind: 'feature',
      type,
      id,
      name,
      targets: readBodyTargets(value.targets, `${where}.targets`),
    };
  }

  if (type === 'offsetfaces' || type === 'deleteface') {
    if (!Array.isArray(value.faces) || value.faces.length === 0) fail(`${where}.faces`, 'must name at least one face');
    const faces = value.faces.map((item, at): FusionFaceTarget => {
      if (!isObject(item)) fail(`${where}.faces[${at}]`, 'must be an object');
      const body = isObject(item.body)
        ? {
            centroid: readVec3(item.body.centroid, `${where}.faces[${at}].body.centroid`),
            ...(typeof item.body.name === 'string' && item.body.name ? { name: item.body.name } : {}),
            ...(readBbox(item.body.bbox, `${where}.faces[${at}].body.bbox`)
              ? { bbox: readBbox(item.body.bbox, `${where}.faces[${at}].body.bbox`)! }
              : {}),
          }
        : undefined;
      return {
        at: readVec3(item.at, `${where}.faces[${at}].at`),
        ...(Array.isArray(item.normal) ? { normal: readVec3(item.normal, `${where}.faces[${at}].normal`) } : {}),
        ...(body ? { body } : {}),
        ...(typeof item.bodyName === 'string' && item.bodyName ? { bodyName: item.bodyName } : {}),
      };
    });
    return {
      kind: 'feature',
      type,
      id,
      name,
      faces,
      ...(type === 'offsetfaces' ? { distance: readExpression(value.distance, `${where}.distance`) } : {}),
    };
  }

  if (type === 'chamfer') {
    const mode = value.mode === 'twoDistance' ? 'twoDistance' : 'equal';
    return {
      kind: 'feature',
      type: 'chamfer',
      id,
      name,
      mode,
      distance1: readExpression(value.distance1, `${where}.distance1`),
      ...(value.distance2 !== undefined ? { distance2: readExpression(value.distance2, `${where}.distance2`) } : {}),
      ...(Array.isArray(value.swapped) ? { swapped: value.swapped.map(Boolean) } : {}),
      edges: readEdgeTargets(value.edges, `${where}.edges`),
    };
  }

  if (type === 'sweep' && Array.isArray(value.profiles) && Array.isArray(value.segments)) {
    const rawOp = typeof value.operation === 'string' ? value.operation : 'new';
    const operation: FusionSweepStep['operation'] =
      rawOp === 'join' || rawOp === 'cut' || rawOp === 'intersect' ? rawOp : 'new';
    const profiles: FusionProfile[] = value.profiles.map((p, at) => {
      if (!isObject(p)) fail(`${where}.profiles[${at}]`, 'must be an object');
      const rawCurves = Array.isArray(p.curves) ? p.curves : [];
      return {
        curves: rawCurves.map((c, ci) => {
          if (typeof c !== 'number') fail(`${where}.profiles[${at}].curves[${ci}]`, 'must be a number');
          return c;
        }),
        ...(typeof p.area === 'number' ? { area: p.area } : {}),
      };
    });
    const segments: FusionSweepPathSegment[] = [];
    for (let at = 0; at < value.segments.length; at += 1) {
      const seg = value.segments[at];
      if (!isObject(seg)) continue;
      if (seg.kind === 'line') {
        segments.push({ kind: 'line', a: readVec3(seg.a, `${where}.segments[${at}].a`), b: readVec3(seg.b, `${where}.segments[${at}].b`) });
      } else if (seg.kind === 'arc') {
        segments.push({
          kind: 'arc',
          a: readVec3(seg.a, `${where}.segments[${at}].a`),
          mid: readVec3(seg.mid, `${where}.segments[${at}].mid`),
          b: readVec3(seg.b, `${where}.segments[${at}].b`),
        });
      } else if (seg.kind === 'circle' && typeof seg.radius === 'number') {
        segments.push({
          kind: 'circle',
          center: readVec3(seg.center, `${where}.segments[${at}].center`),
          normal: readVec3(seg.normal, `${where}.segments[${at}].normal`),
          radius: seg.radius,
        });
      } else if (seg.kind === 'polyline' && Array.isArray(seg.points)) {
        segments.push({
          kind: 'polyline',
          points: seg.points.map((pt, pi) => readVec3(pt, `${where}.segments[${at}].points[${pi}]`)),
        });
      }
    }
    const targets: FusionMoveTarget[] | undefined = Array.isArray(value.targets)
      ? value.targets.map((item, at) => {
          if (!isObject(item)) fail(`${where}.targets[${at}]`, 'must be an object');
          const bbox = readBbox(item.bbox, `${where}.targets[${at}].bbox`);
          return {
            centroid: readVec3(item.centroid, `${where}.targets[${at}].centroid`),
            ...(typeof item.name === 'string' && item.name ? { name: item.name } : {}),
            ...(bbox ? { bbox } : {}),
          };
        })
      : undefined;
    return {
      kind: 'feature',
      type: 'sweep',
      id,
      name,
      sketchStepId: readText(value.sketchStepId, `${where}.sketchStepId`),
      ...(typeof value.sketchName === 'string' ? { sketchName: value.sketchName } : {}),
      profiles,
      segments,
      operation,
      ...(targets && targets.length > 0 ? { targets } : {}),
    };
  }

  if (type === 'patternRect' && Array.isArray(value.targets) && Array.isArray(value.dir1)) {
    const targets: FusionMoveTarget[] = value.targets.map((item, at) => {
      if (!isObject(item)) fail(`${where}.targets[${at}]`, 'must be an object');
      const bbox = readBbox(item.bbox, `${where}.targets[${at}].bbox`);
      return {
        centroid: readVec3(item.centroid, `${where}.targets[${at}].centroid`),
        ...(typeof item.name === 'string' && item.name ? { name: item.name } : {}),
        ...(bbox ? { bbox } : {}),
      };
    });
    return {
      kind: 'feature',
      type: 'patternRect',
      id,
      name,
      targets,
      dir1: readVec3(value.dir1, `${where}.dir1`),
      count1: readExpression(value.count1 ?? '1', `${where}.count1`),
      distance1: readExpression(value.distance1 ?? '0 mm', `${where}.distance1`),
      spacingType: value.spacingType === 'spacing' ? 'spacing' : 'extent',
      symmetric1: Boolean(value.symmetric1),
      ...(Array.isArray(value.dir2) ? { dir2: readVec3(value.dir2, `${where}.dir2`) } : {}),
      ...(value.count2 !== undefined ? { count2: readExpression(value.count2, `${where}.count2`) } : {}),
      ...(value.distance2 !== undefined ? { distance2: readExpression(value.distance2, `${where}.distance2`) } : {}),
      ...(value.symmetric2 !== undefined ? { symmetric2: Boolean(value.symmetric2) } : {}),
    };
  }

  if (type === 'revolve' && typeof value.sketchStepId === 'string' && Array.isArray(value.profiles) && isObject(value.axis)) {
    const profiles = readProfiles(value.profiles, `${where}.profiles`);
    const axObj = value.axis;
    const origin = readVec3(axObj.origin, `${where}.axis.origin`);
    const end = readVec3(axObj.end, `${where}.axis.end`);
    const direction = readVec3(axObj.direction, `${where}.axis.direction`);
    const datum =
      axObj.datum === 'x' || axObj.datum === 'y' || axObj.datum === 'z' ? axObj.datum : undefined;
    const axis: FusionRevolveAxis = {
      origin,
      end,
      direction,
      ...(datum ? { datum } : {}),
      ...(typeof axObj.sketchName === 'string' && axObj.sketchName ? { sketchName: axObj.sketchName } : {}),
      ...(typeof axObj.sketchStepId === 'string' && axObj.sketchStepId ? { sketchStepId: axObj.sketchStepId } : {}),
      ...(typeof axObj.curveIndex === 'number' && Number.isInteger(axObj.curveIndex) ? { curveIndex: axObj.curveIndex } : {}),
    };
    const span = value.span === 'two' ? 'two' : 'one';
    const opRaw = value.operation;
    const operation =
      opRaw === 'join' || opRaw === 'cut' || opRaw === 'intersect' ? opRaw : 'new';
    const targets = Array.isArray(value.targets)
      ? value.targets.map((item, at) => {
          if (!isObject(item)) fail(`${where}.targets[${at}]`, 'must be an object');
          const bbox = readBbox(item.bbox, `${where}.targets[${at}].bbox`);
          return {
            centroid: readVec3(item.centroid, `${where}.targets[${at}].centroid`),
            ...(typeof item.name === 'string' && item.name ? { name: item.name } : {}),
            ...(bbox ? { bbox } : {}),
          };
        })
      : undefined;
    return {
      kind: 'feature',
      type: 'revolve',
      id,
      name,
      sketchStepId: value.sketchStepId,
      sketchName: typeof value.sketchName === 'string' ? value.sketchName : value.sketchStepId,
      profiles,
      axis,
      angle: readExpression(value.angle ?? '360 deg', `${where}.angle`),
      ...(value.angle2 !== undefined ? { angle2: readExpression(value.angle2, `${where}.angle2`) } : {}),
      span,
      ...(typeof value.symmetricFullLength === 'boolean' ? { symmetricFullLength: value.symmetricFullLength } : {}),
      operation,
      ...(targets && targets.length > 0 ? { targets } : {}),
    };
  }

  if (type === 'scale' && Array.isArray(value.targets)) {
    const targets: FusionMoveTarget[] = value.targets.map((item, at) => {
      if (!isObject(item)) fail(`${where}.targets[${at}]`, 'must be an object');
      const bbox = readBbox(item.bbox, `${where}.targets[${at}].bbox`);
      return {
        centroid: readVec3(item.centroid, `${where}.targets[${at}].centroid`),
        ...(typeof item.name === 'string' && item.name ? { name: item.name } : {}),
        ...(bbox ? { bbox } : {}),
      };
    });
    const mode = value.mode === 'nonUniform' ? 'nonUniform' : 'uniform';
    const anchor =
      value.anchor === 'point' || value.anchor === 'origin' ? value.anchor : 'center';
    return {
      kind: 'feature',
      type: 'scale',
      id,
      name,
      targets,
      mode,
      ...(value.factor !== undefined ? { factor: readExpression(value.factor, `${where}.factor`) } : {}),
      ...(value.sx !== undefined ? { sx: readExpression(value.sx, `${where}.sx`) } : {}),
      ...(value.sy !== undefined ? { sy: readExpression(value.sy, `${where}.sy`) } : {}),
      ...(value.sz !== undefined ? { sz: readExpression(value.sz, `${where}.sz`) } : {}),
      anchor,
      ...(anchor === 'point' && Array.isArray(value.point) ? { point: readVec3(value.point, `${where}.point`) } : {}),
    };
  }

  if (type === 'constructionPlane' && Array.isArray(value.origin) && Array.isArray(value.normal)) {
    return {
      kind: 'feature',
      type: 'constructionPlane',
      id,
      name,
      origin: readVec3(value.origin, `${where}.origin`),
      normal: readVec3(value.normal, `${where}.normal`),
      ...(Array.isArray(value.xAxis) ? { xAxis: readVec3(value.xAxis, `${where}.xAxis`) } : {}),
      ...(Array.isArray(value.yAxis) ? { yAxis: readVec3(value.yAxis, `${where}.yAxis`) } : {}),
      ...(typeof value.definitionType === 'string' && value.definitionType ? { definitionType: value.definitionType } : {}),
      ...(typeof value.offsetMm === 'number' && Number.isFinite(value.offsetMm) ? { offsetMm: value.offsetMm } : {}),
      ...(typeof value.offsetExpr === 'string' && value.offsetExpr.trim() ? { offsetExpr: value.offsetExpr.trim() } : {}),
      ...(typeof value.basePlaneName === 'string' && value.basePlaneName ? { basePlaneName: value.basePlaneName } : {}),
      ...(typeof value.visible === 'boolean' ? { visible: value.visible } : {}),
    };
  }

  return {
    kind: 'feature',
    type: type || 'unknown',
    id,
    name,
    reason: typeof value.reason === 'string' && value.reason.trim() ? value.reason.trim() : `${type || 'This feature'} has no gcad equivalent yet.`,
  };
}

/**
 * Single source of truth for Fusion feature types Kerno can translate.
 * Used both by `isUnsupportedStep` and by `newlySupportedStepsNeedingReexport`
 * so any future feature added here automatically prompts re-export on older dumps.
 */
export const SUPPORTED_FUSION_FEATURE_TYPES = new Set<string>([
  'extrude',
  'revolve',
  'loft',
  'scale',
  'fillet',
  'chamfer',
  'move',
  'moveface',
  'copypastebody',
  'remove',
  'offsetfaces',
  'deleteface',
  'combine',
  'splitBody',
  'mirror',
  'sweep',
  'patternRect',
  'constructionPlane',
]);

export function isUnsupportedStep(step: FusionStep): step is FusionUnsupportedStep {
  if (step.kind !== 'feature') return false;
  // A reason is the marker. A step the add-in could not read keeps its own type, so
  // checking the type alone let a skipped extrude look like a real one.
  if (typeof (step as { reason?: unknown }).reason === 'string') return true;
  return !SUPPORTED_FUSION_FEATURE_TYPES.has(step.type);
}

/**
 * Returns unique feature types (e.g. `['loft']`) in `manifest` that were exported as
 * "has no Kerno equivalent yet" by an older Bridge build, but are NOW supported by Kerno.
 */
export function newlySupportedStepsNeedingReexport(manifest: FusionManifest): string[] {
  const found = new Set<string>();
  for (const step of manifest.steps) {
    if (!isUnsupportedStep(step)) continue;
    if (
      SUPPORTED_FUSION_FEATURE_TYPES.has(step.type) &&
      /has no (?:Kerno|gcad) equivalent yet/i.test(step.reason)
    ) {
      found.add(step.type);
    }
  }
  return [...found];
}

/** Throws one sentence naming the field that is wrong. */
export function readManifest(value: unknown): FusionManifest {
  if (!isObject(value)) fail('The reply', 'must be a JSON object');
  const version = value.version;
  if (typeof version !== 'number' || !Number.isInteger(version)) fail('version', 'must be a whole number');
  if (version !== FUSION_MANIFEST_VERSION) {
    throw new Error(
      `This design was exported by Fusion import version ${version}. This build reads version ${FUSION_MANIFEST_VERSION}. Update the gcad page or the Fusion add-in so both match.`,
    );
  }
  if (!isObject(value.source)) fail('source', 'must be an object');
  if (!Array.isArray(value.steps)) fail('steps', 'must be an array');
  const parameters = Array.isArray(value.parameters) ? value.parameters : [];
  const warnings = Array.isArray(value.warnings) ? value.warnings.map(String) : [];
  return {
    version,
    source: {
      app: 'fusion',
      designId: readText(value.source.designId, 'source.designId'),
      designName: readText(value.source.designName, 'source.designName'),
      exportedAt: typeof value.source.exportedAt === 'string' ? value.source.exportedAt : '',
      units: 'mm',
    },
    parameters: parameters.map((item, index): FusionParameter => {
      if (!isObject(item)) fail(`parameters[${index}]`, 'must be an object');
      return {
        name: readText(item.name, `parameters[${index}].name`),
        expression: readText(item.expression, `parameters[${index}].expression`),
        ...(item.unit ? { unit: String(item.unit) } : {}),
        ...(item.comment ? { comment: String(item.comment) } : {}),
      };
    }),
    steps: value.steps.map(readStep),
    warnings,
    ...(isObject(value.bodyHints) ? { bodyHints: value.bodyHints as Record<string, FusionMoveTarget[]> } : {}),
  };
}

/** Accepts either a v1 manifest.json or a v2 dump.json (extracting replayManifest + body name hints). */
export function readExportManifest(raw: unknown): FusionManifest {
  if (isObject(raw) && raw.kind === 'kerno-fusion-dump') {
    if (!raw.replayManifest) {
      throw new Error('dump.json does not contain a replayManifest yet.');
    }
    const manifest = readManifest(raw.replayManifest);
    const bodyHints: Record<string, FusionMoveTarget[]> = { ...(manifest.bodyHints ?? {}) };
    const stepExpectations: Record<string, FusionBodyExpectation[]> = { ...(manifest.stepExpectations ?? {}) };
    const timeline = Array.isArray(raw.timeline) ? raw.timeline : [];
    const mirrorFacesByName = new Map<string, FusionFaceTarget[]>();
    const mirrorCombineByName = new Map<string, boolean>();
    for (const entry of timeline) {
      if (!isObject(entry)) continue;
      const stepName = typeof entry.name === 'string' ? entry.name : '';
      if (stepName && entry.shortType === 'mirror' && isObject(entry.detail)) {
        if (typeof entry.detail.isCombine === 'boolean') {
          mirrorCombineByName.set(stepName, entry.detail.isCombine);
        }
        if (Array.isArray(entry.detail.inputEntities)) {
        const ents = entry.detail.inputEntities.filter(isObject);
        if (ents.length > 0 && ents.every((e) => e.kind === 'face')) {
          const parsedFaces: FusionFaceTarget[] = [];
          for (const e of ents) {
            if (Array.isArray(e.at) && e.at.length === 3) {
              const f: FusionFaceTarget = { at: e.at as Vec3 };
              if (Array.isArray(e.normal) && e.normal.length === 3) f.normal = e.normal as Vec3;
              if (typeof e.bodyName === 'string' && e.bodyName.trim()) f.bodyName = e.bodyName.trim();
              if (isObject(e.body) && Array.isArray(e.body.centroid) && e.body.centroid.length === 3) {
                f.body = {
                  name: typeof e.body.name === 'string' ? e.body.name : undefined,
                  centroid: e.body.centroid as Vec3,
                  ...(Array.isArray(e.body.bbox) && e.body.bbox.length === 6
                    ? { bbox: e.body.bbox as [number, number, number, number, number, number] }
                    : {}),
                };
              }
              parsedFaces.push(f);
            }
          }
          if (parsedFaces.length === ents.length) {
            mirrorFacesByName.set(stepName, parsedFaces);
          }
        }
        }
      }
      const resultBodies = Array.isArray(entry.resultBodies) ? entry.resultBodies : [];
      if (!stepName || resultBodies.length === 0) continue;
      const targets: FusionMoveTarget[] = [];
      const expectations: FusionBodyExpectation[] = [];
      for (const b of resultBodies) {
        if (!isObject(b)) continue;
        const name = typeof b.name === 'string' ? b.name.trim() : '';
        const centroid =
          Array.isArray(b.centroid) && b.centroid.length === 3
            ? (b.centroid as [number, number, number])
            : null;
        const bbox =
          Array.isArray(b.bbox) && b.bbox.length === 6
            ? (b.bbox as [number, number, number, number, number, number])
            : undefined;
        if (typeof b.volumeMm3 === 'number' && Number.isFinite(b.volumeMm3) && b.volumeMm3 > 0) {
          expectations.push({
            ...(name ? { name } : {}),
            volumeMm3: b.volumeMm3,
            ...(typeof b.areaMm2 === 'number' ? { areaMm2: b.areaMm2 } : {}),
            ...(bbox ? { bbox } : {}),
            ...(typeof b.faceCount === 'number' ? { faceCount: b.faceCount } : {}),
            ...(typeof b.edgeCount === 'number' ? { edgeCount: b.edgeCount } : {}),
          });
        }
        if (!name || !centroid) continue;
        targets.push({ name, centroid, ...(bbox ? { bbox } : {}) });
      }
      if (targets.length > 0) {
        bodyHints[stepName] = targets;
      }
      if (expectations.length > 0) {
        stepExpectations[stepName] = expectations;
      }
    }
    if (Object.keys(bodyHints).length > 0) {
      manifest.bodyHints = bodyHints;
    }
    if (Object.keys(stepExpectations).length > 0) {
      manifest.stepExpectations = stepExpectations;
    }
    if (mirrorFacesByName.size > 0 || mirrorCombineByName.size > 0) {
      for (const step of manifest.steps) {
        if (step.kind === 'feature' && step.type === 'mirror' && 'plane' in step) {
          const faces = mirrorFacesByName.get(step.name);
          if (faces && !step.faces) step.faces = faces;
          const isCombine = mirrorCombineByName.get(step.name);
          if (isCombine !== undefined && !step.operation) {
            step.operation = isCombine ? 'join' : 'newBody';
          }
        }
      }
    }

    // Upgrade unsupported `splitBody` steps whose dump.json timeline entry records a
    // `splittingTool` construction plane (origin + normal).
    const splitTimelineByName = new Map<string, Record<string, unknown>>();
    for (const entry of timeline) {
      if (isObject(entry) && typeof entry.name === 'string' && entry.shortType === 'splitBody') {
        splitTimelineByName.set(entry.name, entry);
      }
    }
    for (let si = 0; si < manifest.steps.length; si++) {
      const step = manifest.steps[si];
      if (step.kind !== 'feature' || !isUnsupportedStep(step) || step.type !== 'splitBody') continue;
      const entry = splitTimelineByName.get(step.name);
      if (!entry || !isObject(entry.detail) || !isObject(entry.detail.splittingTool)) continue;
      const st = entry.detail.splittingTool;
      if (
        !Array.isArray(st.origin) ||
        st.origin.length !== 3 ||
        !Array.isArray(st.normal) ||
        st.normal.length !== 3
      ) {
        continue;
      }
      const resultBodies = Array.isArray(entry.resultBodies) ? entry.resultBodies : [];
      const baseNames = new Set<string>();
      for (const rb of resultBodies) {
        if (!isObject(rb) || typeof rb.name !== 'string') continue;
        const base = rb.name.replace(/\s*\(\d+\)$/, '').trim();
        if (base) baseNames.add(base);
      }
      manifest.steps[si] = {
        kind: 'feature',
        type: 'splitBody',
        id: step.id,
        name: step.name,
        targets: [],
        ...(baseNames.size > 0 ? { targetNames: [...baseNames] } : {}),
        tool: {
          kind: 'plane',
          ...(typeof st.name === 'string' && st.name ? { name: st.name } : {}),
          origin: [Number(st.origin[0]), Number(st.origin[1]), Number(st.origin[2])],
          normal: [Number(st.normal[0]), Number(st.normal[1]), Number(st.normal[2])],
        },
        extendTool: entry.detail.isSplittingToolExtended !== false,
      };
    }

    // Upgrade unsupported `constructionPlane` timeline steps AND insert any non-suppressed
    // `construction.planes` from `dump.json` that Fusion's replayManifest omitted, placing each
    // at its exact Fusion `timelineIndex`.
    const constructionPlanesRaw =
      isObject(raw.construction) && Array.isArray(raw.construction.planes)
        ? (raw.construction.planes as Record<string, unknown>[])
        : [];
    const planeByName = new Map<string, Record<string, unknown>>();
    for (const pl of constructionPlanesRaw) {
      if (isObject(pl) && typeof pl.name === 'string' && pl.name) {
        planeByName.set(pl.name, pl);
      }
    }
    const buildPlaneStep = (
      id: string,
      name: string,
      pl: Record<string, unknown>,
    ): FusionConstructionPlaneStep | null => {
      if (
        !Array.isArray(pl.origin) ||
        pl.origin.length !== 3 ||
        !Array.isArray(pl.normal) ||
        pl.normal.length !== 3
      ) {
        return null;
      }
      const defn = isObject(pl.definition) ? pl.definition : null;
      const offsetParam = defn && isObject(defn.offset) ? defn.offset : null;
      const offsetMm =
        offsetParam && typeof offsetParam.valueMm === 'number' && Number.isFinite(offsetParam.valueMm)
          ? offsetParam.valueMm
          : undefined;
      const offsetExpr =
        offsetParam && typeof offsetParam.expression === 'string' && offsetParam.expression.trim()
          ? offsetParam.expression.trim()
          : undefined;
      const planarEntity = defn && isObject(defn.planarEntity) ? defn.planarEntity : null;
      const rawBaseName =
        planarEntity &&
        (planarEntity.kind === 'origin' || planarEntity.kind === 'constructionPlane') &&
        typeof planarEntity.name === 'string'
          ? planarEntity.name.trim().toUpperCase()
          : undefined;
      const basePlaneName =
        rawBaseName === 'XY' || rawBaseName === 'XZ' || rawBaseName === 'YZ' ? rawBaseName : undefined;
      return {
        kind: 'feature',
        type: 'constructionPlane',
        id,
        name,
        origin: [Number(pl.origin[0]), Number(pl.origin[1]), Number(pl.origin[2])],
        normal: [Number(pl.normal[0]), Number(pl.normal[1]), Number(pl.normal[2])],
        ...(Array.isArray(pl.xAxis) && pl.xAxis.length === 3
          ? { xAxis: [Number(pl.xAxis[0]), Number(pl.xAxis[1]), Number(pl.xAxis[2])] as Vec3 }
          : {}),
        ...(Array.isArray(pl.yAxis) && pl.yAxis.length === 3
          ? { yAxis: [Number(pl.yAxis[0]), Number(pl.yAxis[1]), Number(pl.yAxis[2])] as Vec3 }
          : {}),
        ...(typeof pl.definitionType === 'string' && pl.definitionType
          ? { definitionType: pl.definitionType }
          : {}),
        ...(offsetMm !== undefined ? { offsetMm } : {}),
        ...(offsetExpr ? { offsetExpr } : {}),
        ...(basePlaneName ? { basePlaneName } : {}),
        ...(typeof pl.isVisible === 'boolean' ? { visible: pl.isVisible } : {}),
      };
    };
    const includedPlaneNames = new Set<string>();
    if (planeByName.size > 0) {
      for (let si = 0; si < manifest.steps.length; si++) {
        const step = manifest.steps[si];
        if (step.kind !== 'feature') continue;
        if (step.type === 'constructionPlane') {
          includedPlaneNames.add(step.name);
          continue;
        }
        if (!isUnsupportedStep(step)) continue;
        const lowerType = step.type.toLowerCase();
        if (lowerType !== 'constructionplane' && lowerType !== 'plane' && !planeByName.has(step.name)) {
          continue;
        }
        const pl = planeByName.get(step.name);
        if (!pl) continue;
        const built = buildPlaneStep(step.id, step.name, pl);
        if (built) {
          manifest.steps[si] = built;
          includedPlaneNames.add(step.name);
        }
      }

      // Insert any construction planes that weren't listed in replayManifest.steps using timelineIndex.
      const timelineIndexByName = new Map<string, number>();
      for (let ti = 0; ti < timeline.length; ti++) {
        const entry = timeline[ti];
        if (!isObject(entry) || typeof entry.name !== 'string' || !entry.name) continue;
        const idx = typeof entry.index === 'number' && Number.isFinite(entry.index) ? entry.index : ti;
        if (!timelineIndexByName.has(entry.name)) timelineIndexByName.set(entry.name, idx);
      }
      const toInsert: { timelineIndex: number; step: FusionConstructionPlaneStep }[] = [];
      for (let pi = 0; pi < constructionPlanesRaw.length; pi++) {
        const pl = constructionPlanesRaw[pi];
        if (!isObject(pl) || typeof pl.name !== 'string' || !pl.name) continue;
        if (pl.isSuppressed === true || includedPlaneNames.has(pl.name)) continue;
        const built = buildPlaneStep(`cplane_${pi}_${pl.name.replace(/\W+/g, '_')}`, pl.name, pl);
        if (!built) continue;
        const rawTimelineIdx =
          typeof pl.timelineIndex === 'number' && Number.isFinite(pl.timelineIndex) && pl.timelineIndex >= 0
            ? pl.timelineIndex
            : timelineIndexByName.get(pl.name);
        // Origin-based construction planes whose timelineIndex was lost inside a Fusion timeline group
        // have no solid dependencies and must precede any sketches hosted on them.
        const tIdx =
          rawTimelineIdx !== undefined
            ? rawTimelineIdx
            : built.basePlaneName
              ? -1000 + pi
              : Number.MAX_SAFE_INTEGER;
        toInsert.push({ timelineIndex: tIdx, step: built });
      }
      toInsert.sort((a, b) => a.timelineIndex - b.timelineIndex);
      let leadingOriginPlanes = 0;
      for (const item of toInsert) {
        let insertAt = manifest.steps.length;
        if (item.timelineIndex < 0) {
          insertAt = leadingOriginPlanes;
          leadingOriginPlanes += 1;
        } else {
          for (let si = 0; si < manifest.steps.length; si++) {
            const st = manifest.steps[si];
            const stIdx = timelineIndexByName.get(st.name);
            if (stIdx !== undefined && stIdx > item.timelineIndex) {
              insertAt = si;
              break;
            }
          }
        }
        manifest.steps.splice(insertAt, 0, item.step);
      }
    }

    // Clean up Fusion's auto-projected face-boundary reference curves (`isReference: true`):
    // 1. Mark any `isReference` curve not used by any extrude profile as construction so
    //    sketches don't clutter the viewport with the entire host body outline.
    // 2. When a sketch's non-reference curves alone form a clean closed polygon whose area
    //    matches the sum of an extrude's split sub-profiles (e.g. Sketch24's rectangle split
    //    by a projected face edge), collapse those split profiles into the clean user loop and
    //    demote the projected reference curves to construction.
    const dumpSketches = Array.isArray(raw.sketches) ? raw.sketches : [];
    const dumpSketchByName = new Map<string, Record<string, unknown>>();
    for (const sk of dumpSketches) {
      if (isObject(sk) && typeof sk.name === 'string') {
        dumpSketchByName.set(sk.name, sk);
      }
    }
    const usedCurveIndicesBySketch = new Map<string, Set<number>>();
    for (const step of manifest.steps) {
      if (step.kind === 'feature' && step.type === 'loft' && 'sections' in step && Array.isArray(step.sections)) {
        for (const sec of step.sections) {
          if (sec.kind !== 'profile') continue;
          let set = usedCurveIndicesBySketch.get(sec.sketchStepId);
          if (!set) {
            set = new Set<number>();
            usedCurveIndicesBySketch.set(sec.sketchStepId, set);
          }
          for (const p of sec.profiles) {
            for (const ci of p.curves) set.add(ci);
          }
        }
        continue;
      }
      if (step.kind === 'feature' && (step.type === 'extrude' || step.type === 'revolve') && 'sketchStepId' in step) {
        let set = usedCurveIndicesBySketch.get(step.sketchStepId);
        if (!set) {
          set = new Set<number>();
          usedCurveIndicesBySketch.set(step.sketchStepId, set);
        }
        for (const p of step.profiles) {
          for (const ci of p.curves) set.add(ci);
        }
        if (step.type === 'revolve' && step.axis.sketchStepId && step.axis.curveIndex !== undefined) {
          let axSet = usedCurveIndicesBySketch.get(step.axis.sketchStepId);
          if (!axSet) {
            axSet = new Set<number>();
            usedCurveIndicesBySketch.set(step.axis.sketchStepId, axSet);
          }
          axSet.add(step.axis.curveIndex);
        }
      }
    }
    for (const step of manifest.steps) {
      if (step.kind !== 'sketch') continue;
      const dsk = dumpSketchByName.get(step.name);
      const dcurves = dsk && Array.isArray(dsk.curves) ? dsk.curves : null;
      if (!dcurves || dcurves.length !== step.curves.length) continue;

      const refIndices = new Set<number>();
      // Note: dump.sketches[].curves and replayManifest.steps[].curves can be in different orders
      // (replayManifest emits lines before arcs). Match `isReference: true` curves by geometry.
      const ptKey = (p: unknown): string | null => {
        if (!Array.isArray(p) || p.length < 2) return null;
        return `${Math.round(Number(p[0]) * 10)},${Math.round(Number(p[1]) * 10)}`;
      };
      const curveGeomKey = (kind: string, start: unknown, end: unknown): string | null => {
        const a = ptKey(start);
        const b = ptKey(end);
        if (!a || !b) return null;
        return a <= b ? `${kind}:${a}|${b}` : `${kind}:${b}|${a}`;
      };
      const refGeomCounts = new Map<string, number>();
      for (const dc of dcurves) {
        if (!isObject(dc) || dc.isReference !== true) continue;
        const k = curveGeomKey(String(dc.kind ?? ''), dc.start, dc.end);
        if (k) refGeomCounts.set(k, (refGeomCounts.get(k) ?? 0) + 1);
      }
      for (let i = 0; i < step.curves.length; i++) {
        const sc = step.curves[i];
        if (sc.kind !== 'line' && sc.kind !== 'arc') continue;
        const k = curveGeomKey(sc.kind, sc.start, sc.end);
        if (k && (refGeomCounts.get(k) ?? 0) > 0) {
          refIndices.add(i);
          refGeomCounts.set(k, (refGeomCounts.get(k) ?? 1) - 1);
        }
      }
      if (refIndices.size === 0) continue;

      // Check if non-reference, non-construction lines form a single closed polygon loop
      // that matches the total area of a multi-profile extrude on this sketch.
      const nonRefLines: Array<{ idx: number; start: [number, number]; end: [number, number] }> = [];
      let hasNonRefNonLine = false;
      for (let i = 0; i < step.curves.length; i++) {
        if (refIndices.has(i)) continue;
        const c = step.curves[i];
        if (c.construction) continue;
        if (c.kind === 'line') {
          nonRefLines.push({ idx: i, start: c.start, end: c.end });
        } else {
          hasNonRefNonLine = true;
        }
      }
      let cleanLoopIndices: number[] | null = null;
      let cleanLoopArea = 0;
      if (!hasNonRefNonLine && nonRefLines.length >= 3) {
        // Iteratively prune open-ended dangling segments (like an unmarked centerline) to find the closed cycle.
        const keyOf = (pt: [number, number]) => `${Math.round(pt[0] * 100)},${Math.round(pt[1] * 100)}`;
        let active = nonRefLines.slice();
        let changed = true;
        while (changed && active.length >= 3) {
          changed = false;
          const deg = new Map<string, number>();
          for (const seg of active) {
            const ks = keyOf(seg.start);
            const ke = keyOf(seg.end);
            deg.set(ks, (deg.get(ks) ?? 0) + 1);
            deg.set(ke, (deg.get(ke) ?? 0) + 1);
          }
          const next = active.filter((seg) => (deg.get(keyOf(seg.start)) ?? 0) >= 2 && (deg.get(keyOf(seg.end)) ?? 0) >= 2);
          if (next.length !== active.length) {
            active = next;
            changed = true;
          }
        }
        if (active.length >= 3) {
          // Walk the closed polygon to compute its area.
          const remaining = new Set(active);
          const first = active[0];
          remaining.delete(first);
          const pts: [number, number][] = [first.start, first.end];
          let cur = first.end;
          let closed = false;
          while (remaining.size > 0) {
            const curKey = keyOf(cur);
            let foundSeg: (typeof active)[number] | null = null;
            let nextPt: [number, number] | null = null;
            for (const seg of remaining) {
              if (keyOf(seg.start) === curKey) {
                foundSeg = seg;
                nextPt = seg.end;
                break;
              }
              if (keyOf(seg.end) === curKey) {
                foundSeg = seg;
                nextPt = seg.start;
                break;
              }
            }
            if (!foundSeg || !nextPt) break;
            remaining.delete(foundSeg);
            if (keyOf(nextPt) === keyOf(first.start)) {
              closed = remaining.size === 0;
              break;
            }
            pts.push(nextPt);
            cur = nextPt;
          }
          if (closed && pts.length >= 3) {
            let area2 = 0;
            for (let i = 0; i < pts.length; i++) {
              const a = pts[i];
              const b = pts[(i + 1) % pts.length];
              area2 += a[0] * b[1] - b[0] * a[1];
            }
            cleanLoopArea = Math.abs(area2) * 0.5;
            cleanLoopIndices = active.map((s) => s.idx);
          }
        }
      }

      let collapsedAllRefs = false;
      if (cleanLoopIndices && cleanLoopArea > 1e-3) {
        const cleanSet = new Set(cleanLoopIndices);
        const allExtraAreRefs = step.curves.every(
          (c, idx) => c.construction || cleanSet.has(idx) || refIndices.has(idx),
        );
        const extrudesOnSketch = allExtraAreRefs
          ? manifest.steps.filter(
              (s): s is FusionExtrudeStep =>
                s.kind === 'feature' && s.type === 'extrude' && 'sketchStepId' in s && s.sketchStepId === step.id,
            )
          : [];
        if (extrudesOnSketch.length === 1 && extrudesOnSketch[0].profiles.length >= 2) {
          const ex = extrudesOnSketch[0];
          const sumArea = ex.profiles.reduce((acc, p) => acc + (p.area ?? 0), 0);
          if (sumArea > 0 && Math.abs(cleanLoopArea - sumArea) / sumArea <= 0.03) {
            ex.profiles = [{ curves: cleanLoopIndices, area: cleanLoopArea }];
            collapsedAllRefs = true;
          }
        }
      }

      const usedByExtrude = usedCurveIndicesBySketch.get(step.id) ?? new Set<number>();
      const dropIndices = new Set<number>();
      for (const idx of refIndices) {
        if (collapsedAllRefs || !usedByExtrude.has(idx)) {
          dropIndices.add(idx);
        }
      }
      if (dropIndices.size > 0) {
        const indexMap = new Map<number, number>();
        const keptCurves: FusionCurve[] = [];
        for (let i = 0; i < step.curves.length; i++) {
          if (dropIndices.has(i)) continue;
          indexMap.set(i, keptCurves.length);
          keptCurves.push(step.curves[i]);
        }
        step.curves = keptCurves;
        for (const s of manifest.steps) {
          if (s.kind === 'feature' && s.type === 'loft' && 'sections' in s && Array.isArray(s.sections)) {
            for (const sec of s.sections) {
              if (sec.kind !== 'profile' || sec.sketchStepId !== step.id) continue;
              for (const p of sec.profiles) {
                p.curves = p.curves
                  .map((ci) => indexMap.get(ci))
                  .filter((ci): ci is number => ci !== undefined);
              }
            }
          } else if (s.kind === 'feature' && (s.type === 'extrude' || s.type === 'revolve') && 'sketchStepId' in s && s.sketchStepId === step.id) {
            for (const p of s.profiles) {
              p.curves = p.curves
                .map((ci) => indexMap.get(ci))
                .filter((ci): ci is number => ci !== undefined);
            }
          }
          if (s.kind === 'feature' && s.type === 'revolve' && 'axis' in s && s.axis.sketchStepId === step.id && s.axis.curveIndex !== undefined) {
            const remapped = indexMap.get(s.axis.curveIndex);
            if (remapped !== undefined) s.axis.curveIndex = remapped;
            else delete s.axis.curveIndex;
          }
        }
      }
    }
    return manifest;
  }
  return readManifest(raw);
}

/** Unit kind for a Fusion unit string, for `param.set`. */
export function parameterUnitKind(unit: string | undefined): 'length' | 'angle' | 'scalar' {
  const text = (unit ?? '').trim().toLowerCase();
  if (text === 'deg' || text === 'rad' || text === '°') return 'angle';
  if (text === '') return 'scalar';
  return 'length';
}
