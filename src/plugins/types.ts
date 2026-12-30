/**
 * Declarative Feature Plugin Contract (`src/plugins/types.ts`).
 *
 * A single-file `.js` plugin exports a `KernoPluginDef` describing its metadata,
 * typed parameter schema, and pure `build(inputs, api)` geometry builder.
 */
import type { TopoRef } from '../core/naming/topoRef';

export type PluginVec3 = [number, number, number];

export type PluginBooleanOp = 'new_body' | 'join' | 'cut' | 'intersect';

export interface PluginFaceValue {
  bodyId: string;
  faceName: string;
  origin: PluginVec3;
  normal: PluginVec3;
  x: PluginVec3;
  y: PluginVec3;
  faceRef?: TopoRef;
}

export interface PluginPlaneValue {
  kind: 'datum' | 'construction' | 'face';
  datum?: 'xy' | 'xz' | 'yz';
  constructionId?: string;
  body?: string;
  faceName?: string;
  origin: PluginVec3;
  x: PluginVec3;
  y: PluginVec3;
  normal: PluginVec3;
  faceRef?: TopoRef;
}

export interface PluginPointValue {
  point: PluginVec3;
  uv: [number, number];
}

export type PluginGizmoAxis = 'arrow' | 'x' | 'y' | 'normal' | 'radius' | 'tube';

export interface PluginLengthInputDef {
  id: string;
  label: string;
  type: 'length';
  default: string | number;
  min?: number;
  max?: number;
  step?: number;
  /** Bind this length parameter to a live 3D drag arrow along the active frame's axis. */
  gizmo?: PluginGizmoAxis;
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
  description?: string;
}

export interface PluginTextInputDef {
  id: string;
  label: string;
  type: 'text';
  default: string;
  placeholder?: string;
  description?: string;
}

export interface PluginBooleanInputDef {
  id: string;
  label: string;
  type: 'boolean';
  default: boolean;
  description?: string;
}

export interface PluginSelectInputDef {
  id: string;
  label: string;
  type: 'select';
  default: string;
  options: readonly { value: string; label: string }[];
  description?: string;
}

export interface PluginFaceInputDef {
  id: string;
  label: string;
  type: 'face';
  optional?: boolean;
  description?: string;
}

export interface PluginPlaneInputDef {
  id: string;
  label: string;
  type: 'plane';
  optional?: boolean;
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
  description?: string;
}

export type PluginInputDef =
  | PluginLengthInputDef
  | PluginAngleInputDef
  | PluginNumberInputDef
  | PluginTextInputDef
  | PluginBooleanInputDef
  | PluginSelectInputDef
  | PluginFaceInputDef
  | PluginPlaneInputDef
  | PluginPointInputDef;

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
  shape: PluginShapeHandle;
  operation?: PluginBooleanOp;
  targetBodyId?: string;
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
  /** Active design Print Profile info (or `null` if none assigned). */
  readonly printProfile: PluginPrintProfileInfo | null;
}

export interface KernoPluginDef {
  id: string;
  name: string;
  version?: string;
  category?: string;
  description?: string;
  /** Optional inline SVG markup for the tool icon. */
  iconSvg?: string;
  inputs: readonly PluginInputDef[];
  build: (
    inputs: Record<string, unknown>,
    api: PluginBuildApi,
  ) => PluginBuildOutput | PluginShapeHandle;
}

export interface StoredPluginRecord {
  id: string;
  name: string;
  version: string;
  category: string;
  description: string;
  enabled: boolean;
  builtIn?: boolean;
  fileName?: string;
  source: string;
  updatedAt: string;
}

export interface WorkerPluginPayload {
  id: string;
  source: string;
}
