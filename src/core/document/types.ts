/**
 * GCAD Document Data Model & Types
 * Normative spec: ARCHITECTURE.md §4 and docs/TOPOLOGICAL_NAMING.md
 */
import { mintId } from './edit';
import { getActiveLengthUnit } from '../expressions/units';
import type { DocumentPrintProfile } from '../../print/printProfiles';

export type FeatureId = string;
export type ParamId = string;
export type DatumId = string;
export type BodyId = string;
export type EntityId = string;
export type ConstraintId = string;

export type UnitLength = 'mm' | 'cm' | 'm' | 'in' | 'ft';
export type UnitAngle = 'deg' | 'rad';
export type UnitKind = 'length' | 'angle' | 'count' | 'scalar' | 'area' | 'volume' | 'boolean';

export interface ToleranceSettings {
  linear: number;           // mm, default 1e-6
  angular: number;          // rad, default 1e-10
  sketchSolve: number;      // residual, default 1e-10
  sketchCoincidence: number;// mm, default 1e-6
  signatureQuantum: number; // mm / rad for topological signature quantization, default 1e-4
  tessChordal: number;      // mm, default 0.05
  tessAngular: number;      // rad, default 0.5 deg
}

export const DEFAULT_TOLERANCES: ToleranceSettings = {
  linear: 1e-6,
  angular: 1e-10,
  sketchSolve: 1e-10,
  sketchCoincidence: 1e-6,
  signatureQuantum: 1e-4,
  tessChordal: 0.05,
  tessAngular: (0.5 * Math.PI) / 180,
};

export interface Expression {
  expr: string;
  unit: UnitKind;
}

export type SplitPolicy = 'all' | 'best' | 'ask';

export interface GeomSignature {
  entity: 'face' | 'edge' | 'vertex';
  geomType:
    | 'plane'
    | 'cylinder'
    | 'cone'
    | 'sphere'
    | 'torus'
    | 'nurbs'
    | 'line'
    | 'circle'
    | 'ellipse'
    | 'bspline'
    | 'point';
  frame: number[];
  centroid: [number, number, number];
  size: number;
  bbox: [number, number, number, number, number, number];
  neighborNames: string[];
}

export type Ref =
  | { kind: 'datum'; id: DatumId }
  | { kind: 'feature'; id: FeatureId }
  | { kind: 'body'; id: BodyId }
  | { kind: 'sketchEntity'; sketch: FeatureId; entity: EntityId }
  | { kind: 'sketchRegion'; sketch: FeatureId; region: string; boundary: EntityId[] }
  | { kind: 'topo'; body: BodyId; name: string; signature: GeomSignature; policy: SplitPolicy }
  | { kind: 'query'; selector: string };

export type FeatureStatus = 'ok' | 'warning' | 'error' | 'suppressed';

export interface FeatureNode<P = Record<string, unknown>> {
  id: FeatureId;
  type: string;
  typeVersion: number;
  name: string;
  suppressed: boolean;
  /** Hidden in the view. Omitted means shown. This is not a modeling step. */
  visible?: boolean;
  params: P;
  refs: Record<string, Ref | Ref[]>;
  outputs?: { bodies: BodyId[] };
  status?: FeatureStatus;
  statusMessage?: string;
}

export interface Parameter {
  id: ParamId;
  name: string;
  expr: Expression;
  unitKind: UnitKind;
  comment?: string;
  favorite?: boolean;
  group?: string;
}

export interface DatumFeature {
  id: DatumId;
  name: string;
  kind: 'plane' | 'axis' | 'point';
  origin: [number, number, number];
  direction: [number, number, number]; // normal for plane, direction for axis
  up?: [number, number, number];       // for planes
  builtIn: boolean;
  visible?: boolean;
}

export type AppearanceMaterialId =
  | 'solid'
  | 'paint-matte'
  | 'paint-satin'
  | 'paint-glossy'
  | 'metal-brushed'
  | 'metal-chrome'
  | 'glass'
  | 'wood'
  | 'concrete'
  | 'fabric'
  | 'rubber'
  | '3d-printed'
  | 'pla-silk';

export interface AppearanceSpec {
  color: string;
  material: AppearanceMaterialId;
  /** Optional roughness override (0 = mirror shiny, 1 = flat matte). */
  roughness?: number;
  /** Optional metalness override (0 = dielectric, 1 = pure metal). */
  metalness?: number;
  /** Optional opacity override (0.1..1). */
  opacity?: number;
  /** Optional texture pattern scale multiplier (0.25..4, default 1). */
  textureScale?: number;
}

export interface AppearanceAssignmentFace {
  bodyId: BodyId;
  faceKey: string;
}

export interface AppearanceAssignment {
  id: string;
  targetMode: 'body' | 'face';
  bodyIds: BodyId[];
  faces: AppearanceAssignmentFace[];
  appearance: AppearanceSpec;
}

export interface BodyPrintOrientation {
  /** Outward unit normal of the face sitting on the build plate (print-up is `-bottomNormal`). */
  bottomNormal: [number, number, number];
  /** Point on the chosen bottom face (used for ghost bed plane preview). */
  bottomPoint?: [number, number, number];
  /** Optional face label / key for display. */
  faceName?: string;
}

export interface BodyMeta {
  id: BodyId;
  name: string;
  color: string;
  visible: boolean;
  opacity: number;
  appearance?: AppearanceSpec;
  /** Optional override referencing `DocumentModel.printProfiles[].id`. */
  printProfileId?: string;
  /** Optional custom 3D-print bottom face orientation (defaults to World -Z when omitted). */
  printOrientation?: BodyPrintOrientation;
}

export interface SectionAnalysis {
  id: string;
  name: string;
  origin: [number, number, number];
  normal: [number, number, number];
  offset: number;
  flipped: boolean;
  visible: boolean;
}

export interface DocumentModel {
  formatVersion: number;
  id: string;
  name: string;
  units: {
    length: UnitLength;
    angle: UnitAngle;
  };
  tolerances: ToleranceSettings;
  parameters: Record<ParamId, Parameter>;
  datums: Record<DatumId, DatumFeature>;
  features: FeatureNode[];
  rollbackIndex: number | null;
  bodies: Record<BodyId, BodyMeta>;
  /** Display-only Browser body order (does not affect timeline or kernel evaluation). */
  bodyOrder?: BodyId[];
  /** Display-only Browser sketch order (does not affect timeline or kernel evaluation). */
  sketchOrder?: FeatureId[];
  /** Per-face appearance overrides: bodyId -> faceKey (faceName or signature) -> AppearanceSpec. */
  faceAppearances?: Record<BodyId, Record<string, AppearanceSpec>>;
  /** Cached 3D centroids for colored faceKeys (bodyId -> faceKey -> [x, y, z]) so colors persist across B-Rep <-> Mesh switches. */
  faceAppearanceAnchors?: Record<BodyId, Record<string, [number, number, number]>>;
  /** Grouped appearance selection sets (synced with bodies[*].appearance & faceAppearances). */
  appearanceAssignments?: AppearanceAssignment[];
  /** Printer + filament profiles attached to this design's Design Settings (with self-contained snapshots). */
  printProfiles?: DocumentPrintProfile[];
  analyses?: SectionAnalysis[];
  metadata: {
    createdWith: string;
    created: string;
    modified: string;
  };
}

/**
 * Standard Built-in Origin Datums (Z-Up Coordinate System)
 */
export const BUILTIN_DATUMS: Record<DatumId, DatumFeature> = {
  dat_origin: {
    id: 'dat_origin',
    name: 'Origin',
    kind: 'point',
    origin: [0, 0, 0],
    direction: [0, 0, 1],
    builtIn: true,
  },
  dat_axis_x: {
    id: 'dat_axis_x',
    name: 'X Axis',
    kind: 'axis',
    origin: [0, 0, 0],
    direction: [1, 0, 0],
    builtIn: true,
  },
  dat_axis_y: {
    id: 'dat_axis_y',
    name: 'Y Axis',
    kind: 'axis',
    origin: [0, 0, 0],
    direction: [0, 1, 0],
    builtIn: true,
  },
  dat_axis_z: {
    id: 'dat_axis_z',
    name: 'Z Axis',
    kind: 'axis',
    origin: [0, 0, 0],
    direction: [0, 0, 1],
    builtIn: true,
  },
  dat_plane_xy: {
    id: 'dat_plane_xy',
    name: 'XY Plane (Top)',
    kind: 'plane',
    origin: [0, 0, 0],
    direction: [0, 0, 1], // Z normal
    up: [0, 1, 0],        // Y is up in XY
    builtIn: true,
  },
  dat_plane_xz: {
    id: 'dat_plane_xz',
    name: 'XZ Plane (Front)',
    kind: 'plane',
    origin: [0, 0, 0],
    direction: [0, 1, 0], // Y normal
    up: [0, 0, 1],        // Z is up
    builtIn: true,
  },
  dat_plane_yz: {
    id: 'dat_plane_yz',
    name: 'YZ Plane (Right)',
    kind: 'plane',
    origin: [0, 0, 0],
    direction: [1, 0, 0], // X normal
    up: [0, 0, 1],        // Z is up
    builtIn: true,
  },
};

/**
 * Create a fresh, pristine GCAD document
 */
export function createNewDocument(name = 'Untitled Document'): DocumentModel {
  const now = new Date().toISOString();
  return {
    formatVersion: 2,
    id: mintId('doc_'),
    name,
    units: {
      length: getActiveLengthUnit(),
      angle: 'deg',
    },
    tolerances: { ...DEFAULT_TOLERANCES },
    parameters: {},
    datums: { ...BUILTIN_DATUMS },
    features: [],
    rollbackIndex: null,
    bodies: {},
    metadata: {
      createdWith: 'Kerno 0.1.0',
      created: now,
      modified: now,
    },
  };
}
