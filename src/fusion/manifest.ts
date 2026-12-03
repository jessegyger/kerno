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

export type FusionCurve = CurveLine | CurveCircle | CurveArc;

export interface FusionSketchStep {
  kind: 'sketch';
  id: string;
  name: string;
  /** The sketch's own frame. Null means the XY origin plane. */
  frame: FusionSketchFrame | null;
  curves: FusionCurve[];
  /** Some curves could not be read. The step still builds, and says what is missing. */
  partial?: string;
}

/** One curve of a profile boundary, by index into the sketch's `curves`. */
export interface FusionProfile {
  curves: number[];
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
  /** Signed millimetres. Negative goes opposite the sketch normal. */
  distance: string;
  distance2?: string;
  span: 'one' | 'symmetric' | 'two';
  operation: 'new' | 'join' | 'cut';
  /** The bodies a join or cut lands in, so gcad does not have to guess. */
  targets?: FusionMoveTarget[];
  note?: string;
}

/** A model-space point on the edge Fusion rounded. gcad matches by geometry. */
export interface FusionEdgeTarget {
  midpoint: Vec3;
  label?: string;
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
  type: 'move';
  id: string;
  name: string;
  targets: FusionMoveTarget[];
  /** Millimetres. */
  translation: Vec3;
  /** Degrees, about X then Y then Z, around the world origin. */
  rotation: Vec3;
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

/** Split bodies with a planar face. */
export interface FusionSplitStep {
  kind: 'feature';
  type: 'splitBody';
  id: string;
  name: string;
  targets: FusionMoveTarget[];
  tool: { kind: 'face'; at: Vec3; normal: Vec3; body?: FusionMoveTarget };
  extendTool: boolean;
}

/** Mirror bodies across a planar face or construction/origin plane. */
export interface FusionMirrorStep {
  kind: 'feature';
  type: 'mirror';
  id: string;
  name: string;
  targets: FusionMoveTarget[];
  plane: { kind: 'face' | 'plane'; at: Vec3; normal: Vec3; name?: string; body?: FusionMoveTarget };
}

/** A timeline step gcad cannot perform yet. It is reported, never faked. */
export interface FusionUnsupportedStep {
  kind: 'feature';
  type: string;
  id: string;
  name: string;
  reason: string;
}

export type FusionSupportableStep =
  | FusionSketchStep
  | FusionExtrudeStep
  | FusionFilletStep
  | FusionChamferStep
  | FusionMoveStep
  | FusionBodiesStep
  | FusionFacesStep
  | FusionCombineStep
  | FusionSplitStep
  | FusionMirrorStep;

export type FusionStep = FusionSupportableStep | FusionUnsupportedStep;

export interface FusionParameter {
  name: string;
  expression: string;
  /** Fusion's unit string, such as "mm", "deg", or "" for unitless. */
  unit?: string;
  comment?: string;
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
  return fail(`${where}.kind`, 'must be "line", "circle", or "arc"');
}

function readEdgeTargets(value: unknown, where: string): FusionEdgeTarget[] {
  if (!Array.isArray(value) || value.length === 0) fail(where, 'must be at least one edge');
  return value.map((item, index) => {
    if (!isObject(item)) fail(`${where}[${index}]`, 'must be an object');
    return {
      midpoint: readVec3(item.midpoint, `${where}[${index}].midpoint`),
      ...(item.label ? { label: String(item.label) } : {}),
    };
  });
}

function readProfiles(value: unknown, where: string): FusionProfile[] {
  if (!Array.isArray(value) || value.length === 0) fail(where, 'must be at least one profile');
  return value.map((item, index) => {
    if (!isObject(item)) fail(`${where}[${index}]`, 'must be an object');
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
    if (reason && curves.length === 0) {
      return { kind: 'feature', type: 'sketch', id, name, reason };
    }
    return {
      kind: 'sketch',
      id,
      name,
      frame: readFrame(value.frame, `${where}.frame`),
      curves,
      ...(reason ? { partial: reason } : {}),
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
    return {
      kind: 'feature',
      type: 'extrude',
      id,
      name,
      sketchStepId: readText(value.sketchStepId, `${where}.sketchStepId`),
      sketchName: readOptionalText(value.sketchName, `${where}.sketchName`) ?? 'the sketch',
      profiles: readProfiles(value.profiles, `${where}.profiles`),
      distance: readExpression(value.distance, `${where}.distance`),
      ...(value.distance2 !== undefined ? { distance2: readExpression(value.distance2, `${where}.distance2`) } : {}),
      span,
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

  if (type === 'move') {
    return {
      kind: 'feature',
      type: 'move',
      id,
      name,
      targets: readBodyTargets(value.targets, `${where}.targets`),
      translation: readVec3(value.translation, `${where}.translation`),
      rotation: readVec3(value.rotation, `${where}.rotation`),
      ...(value.note ? { note: String(value.note) } : {}),
    };
  }

  if (type === 'splitBody') {
    if (!isObject(value.tool) || !Array.isArray(value.tool.at)) fail(`${where}.tool`, 'must name the face it splits with');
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
    return {
      kind: 'feature',
      type: 'mirror',
      id,
      name,
      targets: readBodyTargets(value.targets, `${where}.targets`),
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
      edges: readEdgeTargets(value.edges, `${where}.edges`),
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

export function isUnsupportedStep(step: FusionStep): step is FusionUnsupportedStep {
  if (step.kind !== 'feature') return false;
  // A reason is the marker. A step the add-in could not read keeps its own type, so
  // checking the type alone let a skipped extrude look like a real one.
  if (typeof (step as { reason?: unknown }).reason === 'string') return true;
  return (
    step.type !== 'extrude' &&
    step.type !== 'fillet' &&
    step.type !== 'chamfer' &&
    step.type !== 'move' &&
    step.type !== 'copypastebody' &&
    step.type !== 'remove' &&
    step.type !== 'offsetfaces' &&
    step.type !== 'deleteface' &&
    step.type !== 'combine' &&
    step.type !== 'splitBody' &&
    step.type !== 'mirror'
  );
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
    const timeline = Array.isArray(raw.timeline) ? raw.timeline : [];
    for (const entry of timeline) {
      if (!isObject(entry)) continue;
      const stepName = typeof entry.name === 'string' ? entry.name : '';
      const resultBodies = Array.isArray(entry.resultBodies) ? entry.resultBodies : [];
      if (!stepName || resultBodies.length === 0) continue;
      const targets: FusionMoveTarget[] = [];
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
        if (!name || !centroid) continue;
        targets.push({ name, centroid, ...(bbox ? { bbox } : {}) });
      }
      if (targets.length > 0) {
        bodyHints[stepName] = targets;
      }
    }
    if (Object.keys(bodyHints).length > 0) {
      manifest.bodyHints = bodyHints;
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
