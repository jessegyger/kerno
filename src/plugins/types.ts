/**
 * Declarative Feature Plugin Contract (`src/plugins/types.ts`).
 *
 * A single-file `.js` plugin exports a `KernoPluginDef` describing its metadata,
 * typed parameter schema, and pure `build(inputs, api)` geometry builder.
 */
import type { TopoRef } from '../core/naming/topoRef';
import type { AlignPick } from '../solid/alignMath';
import type { PipePathSpec } from '../solid/pipe';
import type { SweepProfileSpec } from '../solid/sweep';

export type PluginAlignPickValue = AlignPick;

export type PluginVec3 = [number, number, number];
export type PluginPathValue = PipePathSpec;
export type PluginProfileValue = SweepProfileSpec & {
  /** Optional twist angle string in degrees (used by Loft sections). */
  twist?: string;
  /** Optional pickToken for face profiles so unnamed faces match uniquely. */
  pickToken?: string;
};

export interface PluginVisibleWhen {
  inputId?: string;
  equals?: string | boolean | number;
  /** Show when the referenced input does NOT equal this value. */
  notEquals?: string | boolean | number;
  /** Show when the referenced input has a non-empty / truthy value (e.g. an optional face was picked). */
  truthy?: boolean;
  /** Show when a numeric/length input evaluates to a non-zero number. */
  nonZero?: boolean;
  /** Show when a numeric input is strictly greater than this value. */
  gt?: number;
  /** Show when a pointPair input has both `start` and `end` picked. */
  filled?: boolean;
  /** Show when an axis input was picked as a planar face (requiring a Center point). */
  planarFace?: boolean;
  /** Logical OR over sub-conditions. */
  any?: PluginVisibleWhen[];
  /** Logical AND over sub-conditions. */
  all?: PluginVisibleWhen[];
  /** Invert the matched result. */
  not?: boolean;
}

export type PluginBooleanOp =
  | 'new_body'
  | 'join'
  | 'cut'
  | 'intersect'
  | 'replace'
  | 'replaceBodies'
  | 'addBodies';

export interface PluginFaceValue {
  bodyId: string;
  faceName: string;
  /** Unique per-tessellated-face token so split/shared faceNames never collide on highlight/toggle. */
  pickToken?: string;
  origin: PluginVec3;
  normal: PluginVec3;
  x: PluginVec3;
  y: PluginVec3;
  faceRef?: TopoRef;
}

export interface PluginEdgeValue {
  bodyId: string;
  edgeName: string;
  ref?: TopoRef;
}

export interface PluginPlaneValue {
  kind: 'datum' | 'construction' | 'face' | 'sketchCurve';
  datum?: 'xy' | 'xz' | 'yz';
  constructionId?: string;
  body?: string;
  faceName?: string;
  origin: PluginVec3;
  x: PluginVec3;
  y: PluginVec3;
  normal: PluginVec3;
  faceRef?: TopoRef;
  /** Present when `kind === 'sketchCurve'`. */
  sketchId?: string;
  lineIds?: string[];
  sketchPlane?: 'xy' | 'xz' | 'yz';
  sketchPlacement?: {
    origin: PluginVec3;
    x: PluginVec3;
    y: PluginVec3;
    normal: PluginVec3;
  } | null;
}

export interface PluginPointValue {
  point: PluginVec3;
  uv: [number, number];
}

export interface PluginPointPairValue {
  start: PluginVec3 | null;
  end: PluginVec3 | null;
}

export interface PluginAxisValue {
  kind: 'datum' | 'edge' | 'face' | 'sketchLine';
  datum?: 'x' | 'y' | 'z';
  /** True when `kind === 'face'` and the picked face is planar (not cylindrical), so it defines a rotation plane rather than a fixed axis origin. */
  isPlanarFace?: boolean;
  label?: string;
  origin: PluginVec3;
  direction: PluginVec3;
  body?: string;
  edgeName?: string;
  faceName?: string;
  sketchId?: string;
  lineId?: string;
}

export type PluginGizmoAxis =
  | 'arrow'
  | 'x'
  | 'y'
  | 'normal'
  | 'inward'
  | 'radius'
  | 'tube'
  | 'path-radius'
  | 'path-wall'
  | 'path-start'
  | 'path-end'
  | 'scale-factor'
  | 'scale-distance'
  | 'scale-sx'
  | 'scale-sy'
  | 'scale-sz';

export interface PluginLengthInputDef {
  id: string;
  label: string;
  type: 'length';
  default: string | number;
  min?: number;
  max?: number;
  step?: number;
  /** Render inline ▲/▼ numeric stepper buttons (e.g. Combine cut clearance). */
  stepper?: boolean;
  /** Render 3D-Print clearance preset buttons (`Snug | Std | Loose`) tied to the active Print Profile. */
  presets?: 'clearance';
  /** Bind this length parameter to a live 3D drag arrow along the active frame's axis. */
  gizmo?: PluginGizmoAxis;
  /** Optional named HUD section (renders inputs in declared section order). */
  section?: string;
  /** Optional inline row key inside a section (groups inputs side-by-side on one row). */
  row?: string;
  /** Hide the left-hand label when placed inside a compact section row. */
  hideLabel?: boolean;
  visibleWhen?: PluginVisibleWhen;
  disabledWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginAngleInputDef {
  id: string;
  label: string;
  type: 'angle';
  default: string | number;
  min?: number;
  max?: number;
  step?: number;
  /** Bind this angle parameter to a live 3D circular angle turner dial (`'angle2'` binds to the 2nd ball). */
  gizmo?: 'angle' | 'angle2';
  /** Optional named HUD section. */
  section?: string;
  /** Optional inline row key inside a section. */
  row?: string;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginNumberInputDef {
  id: string;
  label: string;
  type: 'number';
  default: number;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  /** Optional 3D drag gizmo binding (e.g. `'path-start'` / `'path-end'` for 0..1 path trim ratios). */
  gizmo?: PluginGizmoAxis;
  /** Optional compact HUD presentation (`'stepper'` renders Kerno's `- N +` `HudQtyStepper`; `'slider'` renders a 0..100% range slider). */
  presentation?: 'default' | 'stepper' | 'slider';
  /** Optional named HUD section (renders inputs in declared section order). */
  section?: string;
  /** Optional inline row key inside a section (groups inputs side-by-side on one row). */
  row?: string;
  /** Hide the left-hand label when placed inside a compact section row. */
  hideLabel?: boolean;
  visibleWhen?: PluginVisibleWhen;
  disabledWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginTextInputDef {
  id: string;
  label: string;
  type: 'text';
  default: string;
  placeholder?: string;
  section?: string;
  row?: string;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginColorInputDef {
  id: string;
  label: string;
  type: 'color';
  default: string;
  section?: string;
  row?: string;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginBooleanInputDef {
  id: string;
  label: string;
  type: 'boolean';
  default: boolean;
  /** Optional HUD presentation (`'checkbox'` default, or `'button'` for a full-width toggle button like Mirror Half). */
  presentation?: 'checkbox' | 'button';
  /** Optional named HUD section. */
  section?: string;
  /** Optional inline row key inside a section. */
  row?: string;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginSelectInputDef {
  id: string;
  label: string;
  type: 'select';
  default: string;
  options: readonly { value: string; label: string }[];
  /** Optional HUD presentation (`'tabs'` renders top-level folder tabs via `HudTabs`; default `'segmented'`). */
  presentation?: 'tabs' | 'segmented';
  /** Optional named HUD section (renders inputs in declared section order). */
  section?: string;
  /** Optional inline row key inside a section. */
  row?: string;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginFaceInputDef {
  id: string;
  label: string;
  type: 'face';
  optional?: boolean;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginFacesInputDef {
  id: string;
  label: string;
  type: 'faces';
  /** Restrict picked faces to a single solid body (e.g. Shell). */
  sameBody?: boolean;
  optional?: boolean;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginEdgesInputDef {
  id: string;
  label: string;
  type: 'edges';
  optional?: boolean;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginBodyValue {
  bodyId: string;
  origin: PluginVec3;
  normal: PluginVec3;
  x: PluginVec3;
  y: PluginVec3;
}

export interface PluginBodyInputDef {
  id: string;
  label: string;
  type: 'body';
  optional?: boolean;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginBodiesInputDef {
  id: string;
  label: string;
  type: 'bodies';
  optional?: boolean;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginFeaturesInputDef {
  id: string;
  label: string;
  type: 'features';
  optional?: boolean;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginPlaneInputDef {
  id: string;
  label: string;
  type: 'plane';
  optional?: boolean;
  /** Allow selecting multiple splitting planes/faces at once. */
  multiple?: boolean;
  /** Allow picking sketch curves in addition to datum/construction planes and planar faces. */
  allowSketchCurve?: boolean;
  /** Allow picking curved solid faces (cylinders, spheres, tori, fillets) as splitting/reference surfaces. */
  allowCurvedFaces?: boolean;
  /** Optional 3D viewport overlay style for picked planes/surfaces (`'cut'` draws extended red cutting planes/cylinders/tori and tints selected construction planes red). */
  overlay?: 'cut';
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginPointInputDef {
  id: string;
  label: string;
  type: 'point';
  /** ID of the `plane` input this point lies on. */
  on?: string;
  /** Optional 2D marquee footprint drag after picking this point (rectangle `{ x, y }` or circle `{ diameter }`). */
  footprint?: { x: string; y: string } | { diameter: string };
  optional?: boolean;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginPointPairInputDef {
  id: string;
  label: string;
  type: 'pointPair';
  /** Label shown while waiting for the first point (default: 'Pick start'). */
  startLabel?: string;
  /** Label shown while waiting for the second point (default: 'Pick end'). */
  endLabel?: string;
  /** Label shown once both points are set (default: '<label> set'). */
  doneLabel?: string;
  /** Optional explicit step badge number. */
  stepNumber?: number;
  /** Optional named HUD section (renders the single 2-click step pill inside that section). */
  section?: string;
  optional?: boolean;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginAxisInputDef {
  id: string;
  label: string;
  type: 'axis';
  /** Default datum axis (`'x'`, `'y'`, or `'z'`). */
  defaultDatum?: 'x' | 'y' | 'z';
  /** Optional explicit step badge number when rendered inside a section. */
  stepNumber?: number;
  /** Show the icon-only Origin X/Y/Z toggle button next to this axis step. */
  showOriginToggle?: boolean;
  /** Optional named HUD section. */
  section?: string;
  /** Optional inline row key inside a section. */
  row?: string;
  optional?: boolean;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginPathInputDef {
  id: string;
  label: string;
  type: 'path';
  optional?: boolean;
  description?: string;
}

export interface PluginProfileInputDef {
  id: string;
  label: string;
  type: 'profile';
  /** Allow selecting multiple coplanar sketch profiles (e.g. Revolve, Loft). */
  multiple?: boolean;
  optional?: boolean;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export interface PluginAlignPickInputDef {
  id: string;
  label: string;
  type: 'alignPick';
  optional?: boolean;
  section?: string;
  visibleWhen?: PluginVisibleWhen;
  description?: string;
}

export type PluginInputDef =
  | PluginLengthInputDef
  | PluginAngleInputDef
  | PluginNumberInputDef
  | PluginTextInputDef
  | PluginColorInputDef
  | PluginBooleanInputDef
  | PluginSelectInputDef
  | PluginFaceInputDef
  | PluginFacesInputDef
  | PluginEdgesInputDef
  | PluginBodyInputDef
  | PluginBodiesInputDef
  | PluginFeaturesInputDef
  | PluginPlaneInputDef
  | PluginPointInputDef
  | PluginPointPairInputDef
  | PluginAxisInputDef
  | PluginPathInputDef
  | PluginProfileInputDef
  | PluginAlignPickInputDef;

export interface PluginShapeHandle {
  readonly __pluginShape: true;
  readonly id: string;
}

export interface PluginBoxOptions {
  center?: PluginVec3;
  x?: PluginVec3;
  y?: PluginVec3;
  normal?: PluginVec3;
  operation?: PluginBooleanOp;
  targetBodyId?: string;
}

export interface PluginCylinderOptions {
  center?: PluginVec3;
  axis?: PluginVec3;
  operation?: PluginBooleanOp;
  targetBodyId?: string;
}

export interface PluginSphereOptions {
  center?: PluginVec3;
  operation?: PluginBooleanOp;
  targetBodyId?: string;
}

export interface PluginTorusOptions {
  center?: PluginVec3;
  axis?: PluginVec3;
  operation?: PluginBooleanOp;
  targetBodyId?: string;
}

export interface PluginCoilOptions {
  center?: PluginVec3;
  axis?: PluginVec3;
  x?: PluginVec3;
  y?: PluginVec3;
  section?: 'circular' | 'polygon' | 'square' | 'triangular';
  sides?: number;
  polygonMode?: 'inscribed' | 'circumscribed';
  flatEnds?: boolean;
  angle?: number;
  operation?: PluginBooleanOp;
  targetBodyId?: string;
}

export interface PluginPipeOptions {
  startDistance?: number;
  distance?: number;
  flip?: boolean;
  section?: 'circular' | 'polygon' | 'square' | 'triangular';
  sides?: number;
  polygonMode?: 'inscribed' | 'circumscribed';
  hollow?: boolean;
  wallThickness?: number;
  operation?: PluginBooleanOp;
  targetBodyId?: string;
}

export interface PluginExtrudeOptions {
  origin?: PluginVec3;
  x?: PluginVec3;
  y?: PluginVec3;
  normal?: PluginVec3;
  holes?: [number, number][][];
  operation?: PluginBooleanOp;
  targetBodyId?: string;
}

export interface PluginMirrorPlane {
  origin: PluginVec3;
  normal: PluginVec3;
}

export interface PluginPrintProfileInfo {
  printerName: string;
  nozzleMm: number;
  layerHeightMm: number;
  maxOverhangDeg: number;
  bedX: number;
  bedY: number;
  bedZ: number;
  clearanceSnugMm: number;
  clearanceStandardMm: number;
  clearanceLooseMm: number;
}

export interface PluginBuildOutput {
  shape?: PluginShapeHandle;
  operation?: PluginBooleanOp;
  targetBodyId?: string;
  /** Optional default hex color (e.g. '#18181b') applied to the created body's Appearance. */
  color?: string;
  /** Multi-body replacement/addition result (used by `operation: 'replaceBodies' | 'addBodies'`). */
  replacedTargetIds?: string[];
  outputBodies?: Array<{
    bodyId: string;
    shape: PluginShapeHandle;
    wasSplit?: boolean;
    name?: string;
    color?: string;
    operation?: 'new_body' | 'join';
    targetBodyId?: string;
  }>;
}

/**
 * Curated, kernel-safe CAD builder API passed into `plugin.build(inputs, api)`
 * inside the Geometry Worker. Never exposes raw `@classcad/smlibwasm` handles.
 */
export interface PluginBuildApi {
  /** Create a box with length (X), width (Y), height (Z) in mm. */
  box(
    length: number,
    width: number,
    height: number,
    options?: PluginBoxOptions,
  ): PluginBuildOutput;
  /** Create a cylinder with diameter & height in mm. */
  cylinder(
    diameter: number,
    height: number,
    options?: PluginCylinderOptions,
  ): PluginBuildOutput;
  /** Create a sphere with diameter in mm. */
  sphere(diameter: number, options?: PluginSphereOptions): PluginBuildOutput;
  /** Create a torus with major diameter & tube thickness in mm. */
  torus(
    diameter: number,
    thickness: number,
    options?: PluginTorusOptions,
  ): PluginBuildOutput;
  /** Create a helical coil with ring diameter, signed height, revolutions, and section size in mm. */
  coil(
    diameter: number,
    height: number,
    revolutions: number,
    sectionSize: number,
    options?: PluginCoilOptions,
  ): PluginBuildOutput;
  /** Sweep a circular, square, or triangular (solid or hollow) pipe along a 3D path. */
  pipe(
    path: PluginPathValue,
    sectionSize: number,
    options?: PluginPipeOptions,
  ): PluginBuildOutput;
  /** Boolean union of two plugin shapes. */
  fuse(a: PluginBuildOutput | PluginShapeHandle, b: PluginBuildOutput | PluginShapeHandle): PluginShapeHandle;
  /** Boolean subtraction (a - b) of two plugin shapes. */
  cut(a: PluginBuildOutput | PluginShapeHandle, b: PluginBuildOutput | PluginShapeHandle): PluginShapeHandle;
  /** Boolean intersection of two plugin shapes. */
  intersect(a: PluginBuildOutput | PluginShapeHandle, b: PluginBuildOutput | PluginShapeHandle): PluginShapeHandle;
  /** Translate a plugin shape by `[dx, dy, dz]` mm. */
  translate(
    shape: PluginBuildOutput | PluginShapeHandle,
    delta: PluginVec3,
  ): PluginShapeHandle;
  /** Scale a plugin shape uniformly (or non-uniformly) around an origin. */
  scale(
    shape: PluginBuildOutput | PluginShapeHandle,
    factor: number | PluginVec3,
    center?: PluginVec3,
  ): PluginShapeHandle;
  /** Extrude a closed 2D polygon (with optional holes) along `normal` by `height` mm. */
  extrude(
    points2D: [number, number][],
    height: number,
    options?: PluginExtrudeOptions,
  ): PluginBuildOutput;
  /** Extrude multiple disjoint 2D regions (`{ outer, holes? }[]`) in a single fast call (works in both B-Rep and Mesh modes without disjoint fuse errors). */
  extrudeRegions(
    regions: readonly { outer: [number, number][]; holes?: [number, number][][] }[],
    height: number,
    options?: Omit<PluginExtrudeOptions, 'holes'>,
  ): PluginBuildOutput;
  /** Rotate a plugin shape by `[rxDeg, ryDeg, rzDeg]` around an optional pivot point. */
  rotate(
    shape: PluginBuildOutput | PluginShapeHandle,
    anglesDeg: PluginVec3,
    pivot?: PluginVec3,
  ): PluginShapeHandle;
  /** Mirror a plugin shape across a plane `{ origin, normal }`. */
  mirror(
    shape: PluginBuildOutput | PluginShapeHandle,
    plane: PluginMirrorPlane,
  ): PluginShapeHandle;
  /** Fillet all edges of a plugin shape by `radius` mm. */
  fillet(
    shape: PluginBuildOutput | PluginShapeHandle,
    radius: number,
  ): PluginShapeHandle;
  /** Chamfer all edges of a plugin shape by `distance` mm. */
  chamfer(
    shape: PluginBuildOutput | PluginShapeHandle,
    distance: number,
  ): PluginShapeHandle;
  /** Hollow a solid body by wall `thickness` mm, leaving `faces` open (or closed when passed a body). */
  shell(
    target: readonly PluginFaceValue[] | PluginBodyValue | null | undefined,
    thickness: number,
    options?: { bodyId?: string; straight?: boolean; angle?: number },
  ): PluginBuildOutput;
  /** Split one or more solid bodies across one or more planes, faces (flat or curved), or sketch curves. */
  splitBody(
    targets: readonly PluginBodyValue[] | PluginBodyValue | null | undefined,
    tool: PluginPlaneValue | readonly PluginPlaneValue[] | null | undefined,
    options?: { extendTool?: boolean },
  ): PluginBuildOutput;
  /** Mirror bodies, faces, or timeline features across a datum, construction plane, or planar face. */
  mirrorSolid(
    targets: {
      type: 'bodies' | 'faces' | 'features';
      bodies?: readonly PluginBodyValue[] | null;
      faces?: readonly PluginFaceValue[] | null;
      features?: readonly string[] | null;
    },
    plane: PluginPlaneValue | null | undefined,
    options?: { operation?: 'join' | 'newBody'; halfMode?: boolean; halfSide?: 1 | -1 },
  ): PluginBuildOutput;
  /** Scale one or more existing solid bodies uniformly or non-uniformly about center, origin, or a custom 3D point. */
  scaleBodies(
    targets: readonly PluginBodyValue[] | PluginBodyValue | null | undefined,
    factor: number | PluginVec3,
    options?: { anchor?: 'center' | 'origin' | PluginVec3 },
  ): PluginBuildOutput;
  /** Apply a Fixed Plane or Parting Line draft angle to one or more faces on a solid body. */
  draftSolid(
    pullPlane: PluginPlaneValue | null | undefined,
    faces: readonly PluginFaceValue[] | null | undefined,
    angleDeg: number,
    options?: {
      draftType?: 'fixedPlane' | 'partingLine';
      partingTool?: PluginPlaneValue | null;
      fixedEdges?: readonly PluginEdgeValue[] | null;
      flipPullDirection?: boolean;
      angleMode?: 'relative' | 'absolute';
      direction?: 'oneSide' | 'twoSides' | 'symmetric';
      angle2Deg?: number;
      tangentChain?: boolean;
      partingLineType?: 'move' | 'fixed';
    },
  ): PluginBuildOutput;
  /** Combine a target body with one or more tool bodies (Join, Cut with optional 3D-print clearance, or Intersect). */
  combineBodies(
    target: PluginBodyValue | null | undefined,
    tools: readonly PluginBodyValue[] | null | undefined,
    options?: {
      operation?: 'join' | 'cut' | 'intersect';
      keepTools?: boolean;
      clearance?: number;
      clearanceScope?: 'all' | 'faces';
      clearanceFaces?: readonly PluginFaceValue[] | null;
    },
  ): PluginBuildOutput;
  /** Pattern existing solid bodies or faces in a 1D or 2D rectangular grid. */
  patternRect(
    targets: {
      type: 'bodies' | 'faces';
      bodies?: readonly PluginBodyValue[] | null;
      faces?: readonly PluginFaceValue[] | null;
    },
    options?: {
      axis1?: PluginVec3;
      axis2?: PluginVec3;
      count1?: number;
      distance1?: number;
      spacingType1?: 'spacing' | 'extent';
      directionType1?: 'oneSide' | 'symmetric';
      count2?: number;
      distance2?: number;
      spacingType2?: 'spacing' | 'extent';
      directionType2?: 'oneSide' | 'symmetric';
      axis3?: PluginVec3;
      count3?: number;
      distance3?: number;
      spacingType3?: 'spacing' | 'extent';
      directionType3?: 'oneSide' | 'symmetric';
      betweenPoints1?: { start: PluginVec3; end: PluginVec3 };
      betweenPoints2?: { start: PluginVec3; end: PluginVec3 };
      operation?: 'newBody' | 'join';
    },
  ): PluginBuildOutput;
  /** Pattern existing solid bodies or faces radially around a 3D axis. */
  patternCirc(
    targets: {
      type: 'bodies' | 'faces';
      bodies?: readonly PluginBodyValue[] | null;
      faces?: readonly PluginFaceValue[] | null;
    },
    options?: {
      axisOrigin?: PluginVec3;
      axisDirection?: PluginVec3;
      count?: number;
      patternType?: 'full' | 'partial' | 'symmetric';
      angle?: number;
      flip?: boolean;
      operation?: 'newBody' | 'join';
    },
  ): PluginBuildOutput;
  /** Pattern existing solid bodies or faces along a 2D/3D path polyline. */
  patternPath(
    targets: {
      type: 'bodies' | 'faces';
      bodies?: readonly PluginBodyValue[] | null;
      faces?: readonly PluginFaceValue[] | null;
    },
    options?: {
      path?: { points: PluginVec3[]; closed?: boolean } | null;
      count?: number;
      distance?: number;
      spacingType?: 'extent' | 'spacing';
      directionType?: 'oneSide' | 'symmetric';
      orientation?: 'pathDirection' | 'keepOrientation' | 'identical';
      startPoint?: number;
      flip?: boolean;
      operation?: 'newBody' | 'join';
    },
  ): PluginBuildOutput;
  /** Sweep a closed sketch profile or planar face along a 3D path. */
  sweep(
    profile: PluginProfileValue,
    path: PluginPathValue,
    options?: {
      distance?: number;
      twist?: number;
      taperAngle?: number;
      operation?: PluginBooleanOp;
      targetBodyId?: string;
    },
  ): PluginBuildOutput;
  /** Revolve one or more closed sketch profiles or a planar face around a 3D axis. */
  revolve(
    profiles: PluginProfileValue | readonly PluginProfileValue[] | null | undefined,
    axis: PluginAxisValue | null | undefined,
    options?: {
      span?: 'one' | 'two';
      angle?: number;
      angle2?: number;
      operation?: 'join' | 'cut' | 'intersect' | 'new';
      targetBodyId?: string;
    },
  ): PluginBuildOutput;
  /** Blend smoothly (or ruled) across two or more ordered sketch profiles or planar faces. */
  loft(
    sections: readonly PluginProfileValue[] | null | undefined,
    options?: {
      start?: 'free' | 'direction' | 'tangent';
      end?: 'free' | 'direction' | 'tangent';
      closed?: boolean;
      transition?: 'smooth' | 'ruled';
      operation?: 'join' | 'cut' | 'intersect' | 'new';
      targetBodyId?: string;
    },
  ): PluginBuildOutput;
  /** Align a solid body rigidly from a picked face/cylinder/edge/vertex onto a target pick. */
  align(
    from: PluginAlignPickValue | null | undefined,
    to: PluginAlignPickValue | null | undefined,
    options?: {
      flip?: boolean;
      angleDeg?: number;
    },
  ): PluginBuildOutput;
  /** Encode a UTF-8 string into an ISO/IEC 18004 QR Code boolean matrix (`modules[row][col] === true` for dark). */
  qrMatrix(
    text: string,
    options?: { ecLevel?: 'L' | 'M' | 'Q' | 'H' },
  ): { version: number; size: number; ecLevel: 'L' | 'M' | 'Q' | 'H'; modules: boolean[][] };
  /** Merge adjacent dark QR cells into manifold-safe 2D orthogonal `{ outer, holes }` island polygons for fast extrusion. */
  qrIslands(
    modules: readonly (readonly boolean[])[],
    moduleSizeMm: number,
    options?: { originOffset?: [number, number]; cornerGapMm?: number },
  ): Array<{ outer: [number, number][]; holes: [number, number][][] }>;
  /** Emit multiple distinct (optionally pre-colored) solid/mesh bodies from a single plugin feature (ideal for 2-color 3D printing & signs). */
  multiBody(
    parts: readonly {
      id: string;
      name?: string;
      shape: PluginBuildOutput | PluginShapeHandle;
      color?: string;
      operation?: 'new_body' | 'join';
      targetBodyId?: string;
    }[],
  ): PluginBuildOutput;
  /** Active design Print Profile info (or `null` if none assigned). */
  readonly printProfile: PluginPrintProfileInfo | null;
}

export interface SketchPluginLine {
  start: [number, number];
  end: [number, number];
  construction?: boolean;
}

export interface SketchPluginCircle {
  center: [number, number];
  radius: number;
  construction?: boolean;
}

export interface SketchPluginArc {
  start: [number, number];
  mid: [number, number];
  end: [number, number];
  construction?: boolean;
}

export interface SketchPluginSpline {
  points: [number, number][];
  closed?: boolean;
  construction?: boolean;
}

export interface SketchPluginCurves {
  lines: SketchPluginLine[];
  circles: SketchPluginCircle[];
  arcs: SketchPluginArc[];
  splines: SketchPluginSpline[];
}

/**
 * Curated 2D sketch geometry builder passed into `buildSketch(inputs, api)`
 * for `kind: 'sketch'` plugins. All coordinates are in mm on the active sketch plane.
 */
export interface SketchBuildApi {
  line(a: [number, number], b: [number, number], options?: { construction?: boolean }): void;
  circle(center: [number, number], diameter: number, options?: { construction?: boolean }): void;
  arc(
    center: [number, number],
    radius: number,
    startDeg: number,
    endDeg: number,
    options?: { construction?: boolean },
  ): void;
  arc3(
    start: [number, number],
    mid: [number, number],
    end: [number, number],
    options?: { construction?: boolean },
  ): void;
  rect(
    center: [number, number],
    width: number,
    height: number,
    options?: { cornerRadius?: number; angleDeg?: number; construction?: boolean },
  ): void;
  polygon(
    center: [number, number],
    radius: number,
    sides: number,
    options?: { inscribed?: boolean; angleDeg?: number; construction?: boolean },
  ): void;
  polyline(
    points: readonly [number, number][],
    options?: { closed?: boolean; construction?: boolean },
  ): void;
  spline(
    points: readonly [number, number][],
    options?: { closed?: boolean; construction?: boolean },
  ): void;
  qrMatrix(
    text: string,
    options?: { ecLevel?: 'L' | 'M' | 'Q' | 'H' },
  ): { version: number; size: number; ecLevel: 'L' | 'M' | 'Q' | 'H'; modules: boolean[][] };
  qrIslands(
    modules: readonly (readonly boolean[])[],
    moduleSizeMm: number,
    options?: { originOffset?: [number, number]; cornerGapMm?: number },
  ): Array<{ outer: [number, number][]; holes: [number, number][][] }>;
}

export interface KernoPluginDef {
  id: string;
  name: string;
  /** `'solid'` (default) emits 3D B-Rep/mesh geometry; `'sketch'` emits editable 2D sketch curves into a sketch. */
  kind?: 'solid' | 'sketch';
  version?: string;
  category?: string;
  description?: string;
  /** Optional inline SVG markup for the tool icon. */
  iconSvg?: string;
  /** Optional custom hex accent color (e.g. `'#14b8a6'`). */
  color?: string;
  /** Set to `false` to skip live WASM B-Rep preview while picking inputs (e.g. Split Body, where overlays show cutting tools on the unsplit body). Defaults to `true`. */
  livePreview?: boolean;
  /** Optional Mesh Mode (`'optional'` shows a B-Rep/Mesh toggle defaulting to B-Rep; `'default'` defaults to zero-lag Mesh mode until switched to B-Rep or exported). */
  meshMode?: 'optional' | 'default';
  inputs: readonly PluginInputDef[];
  build?: (
    inputs: Record<string, unknown>,
    api: PluginBuildApi,
  ) => PluginBuildOutput | PluginShapeHandle;
  buildSketch?: (
    inputs: Record<string, unknown>,
    api: SketchBuildApi,
  ) => void;
}

export interface StoredPluginRecord {
  id: string;
  name: string;
  version: string;
  category: string;
  color?: string;
  iconSvg?: string;
  description: string;
  enabled: boolean;
  builtIn?: boolean;
  /** True when the user explicitly saved edits over a built-in plugin (prevents silent overwrite on updates). */
  userModified?: boolean;
  /** Shipped built-in version that this user-modified record was originally based on. */
  baseVersion?: string;
  fileName?: string;
  source: string;
  updatedAt: string;
}

export interface WorkerPluginPayload {
  id: string;
  source: string;
}
