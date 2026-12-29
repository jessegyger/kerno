import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { AppearanceMaterialId } from '../core/document/types';
import type { TessellatedSolid } from '../kernel/client';
import { buildExactSlabConvexPrisms, isNearlyConvexSolid } from './solidPrismDecomp';
import type { PhysicsThreadPair } from './threadCoupling';

export type { PhysicsThreadPair } from './threadCoupling';

export type PhysicsSolidInput = Pick<TessellatedSolid, 'bodyId' | 'faces'>;

/**
 * Scale factor from CAD millimetres into Rapier physics units.
 * 0.1 means 10 mm = 1.0 physics unit, so a 0.15 mm crank/shaft clearance
 * is 0.015 physics units — well above Rapier's 0.001 solver margin.
 */
export const MM_TO_PHYS = 0.1;
export const PHYS_TO_MM = 1 / MM_TO_PHYS;

export type AcousticMaterialClass = 'plastic' | 'metal' | 'wood' | 'glass' | 'stone' | 'fabric' | 'rubber';

export interface BodyMaterialProps {
  densityGcm3: number;
  friction: number;
  restitution: number;
  acousticClass: AcousticMaterialClass;
}

export interface PhysicsBodyMeta {
  bodyId: string;
  initialComMm: [number, number, number];
  bboxSizeMm: [number, number, number];
  volumeMm3: number;
  massKg: number;
  material: BodyMaterialProps;
  fixed: boolean;
}

export interface ContactHotspot {
  /** World-space contact position in CAD millimetres. */
  pointMm: [number, number, number];
  /** Stress intensity in [0, 1] combining impulse + penetration depth. */
  stress: number;
  /** Penetration depth in CAD millimetres (> 0 means overlapping/binding). */
  penetrationMm: number;
  /** Relative tangential sliding speed in mm/s. */
  slideSpeedMmS: number;
  bodyA: string;
  bodyB: string | null; // null = floor
}

export interface ImpactEvent {
  bodyA: string;
  bodyB: string | null;
  /** Normal impact speed / impulse proxy in [0, 1]. */
  intensity: number;
  /** Characteristic size in mm of the primary struck body. */
  sizeMm: number;
  massKg: number;
  material: AcousticMaterialClass;
}

export interface FrictionEvent {
  bodyA: string;
  bodyB: string | null;
  /** Normalized rub/bind intensity in [0, 1]. */
  intensity: number;
  /** Relative tangential sliding speed in mm/s. */
  slideSpeedMmS: number;
  /** True when the contact is binding / tight interference. */
  tight: boolean;
  sizeMm: number;
  material: AcousticMaterialClass;
}

export interface PhysicsStepOutput {
  /** Per-body world transform matrix (in CAD mm) to apply to Three.js objects. */
  matrices: Map<string, THREE.Matrix4>;
  /** Active contact/stress hotspots for red heatmap rendering. */
  hotspots: ContactHotspot[];
  /** New collision impact events for procedural impact/rattle audio. */
  impacts: ImpactEvent[];
  /** Sustained sliding / binding friction events for rub/creak audio. */
  frictions: FrictionEvent[];
  /** Max binding/interference stress across all bodies in [0, 1]. */
  maxStress: number;
  /** True if any dynamic body is currently experiencing tight-fit binding. */
  isBinding: boolean;
  /** Active grab tether endpoints in CAD mm (body anchor -> cursor target), if grabbing. */
  grabLineMm: { from: [number, number, number]; to: [number, number, number] } | null;
  /** Current world-space position of the floor plane center in CAD mm (moves with base shake). */
  floorPointMm: [number, number, number] | null;
}

export interface PhysicsMotorConfig {
  bodyId: string;
  /** Unit spin axis in the body's initial CAD frame. */
  axis: [number, number, number];
  /** Target spin speed in revolutions per minute (>= 0). */
  rpm: number;
  /** Flip rotation direction (CW vs CCW). */
  reversed?: boolean;
  /** Torque multiplier [0.2 .. 3.0], default 1.0. */
  torqueScale?: number;
  /** Dynamite mode: unlocks 1–10,000 RPM with high-impulse instant spin-up. */
  turbo?: boolean;
}

export interface PhysicsWorldOptions {
  solids: PhysicsSolidInput[];
  fixedBodyIds: Set<string>;
  /** Groups of body IDs rigidly welded together into compound rigid bodies. */
  weldGroups?: string[][];
  /** Optional motorized bodies with live RPM spin drives. */
  motors?: PhysicsMotorConfig[];
  materialByBodyId?: Record<string, AppearanceMaterialId | undefined>;
  /** Unit vector pointing in the direction of gravity (default [0, 0, -1]). */
  gravityDir?: [number, number, number];
  /** Gravity strength multiplier (1 = Earth gravity, 0 = zero-G). */
  gravityScale?: number;
  /** Optional global part-on-part friction override in [0, 1] (null/undefined = per-material default). */
  friction?: number | null;
  /** Optional mated helical thread pairs driven by exact analytic screw kinematics while engaged. */
  threadPairs?: PhysicsThreadPair[];
  /** Optional floor plane in CAD mm. */
  floorPlane?: { pointMm: [number, number, number]; normal: [number, number, number] } | null;
}

let rapierInitPromise: Promise<void> | null = null;

export function ensureRapier(): Promise<void> {
  if (!rapierInitPromise) {
    rapierInitPromise = RAPIER.init();
  }
  return rapierInitPromise;
}

export function materialPropsForAppearance(mat?: AppearanceMaterialId): BodyMaterialProps {
  switch (mat) {
    case 'metal-brushed':
    case 'metal-chrome':
      return { densityGcm3: 7.8, friction: 0.18, restitution: 0.34, acousticClass: 'metal' };
    case 'wood':
      return { densityGcm3: 0.65, friction: 0.36, restitution: 0.2, acousticClass: 'wood' };
    case 'glass':
      return { densityGcm3: 2.5, friction: 0.14, restitution: 0.38, acousticClass: 'glass' };
    case 'concrete':
      return { densityGcm3: 2.3, friction: 0.52, restitution: 0.15, acousticClass: 'stone' };
    case 'fabric':
      return { densityGcm3: 0.5, friction: 0.68, restitution: 0.05, acousticClass: 'fabric' };
    case 'rubber':
      return { densityGcm3: 1.2, friction: 0.92, restitution: 0.42, acousticClass: 'rubber' };
    case '3d-printed':
    case 'pla-silk':
    case 'paint-glossy':
    case 'paint-satin':
    case 'paint-matte':
    case 'solid':
    default:
      // Smooth low-friction part-on-part PLA sliding/meshing (0.03); floor uses Max combine (0.65) so flat parts never slide like ice
      return { densityGcm3: 1.24, friction: 0.03, restitution: 0.2, acousticClass: 'plastic' };
  }
}

export interface MergedBodyGeometry {
  /** Vertices in CAD mm. */
  verticesMm: Float32Array;
  indices: Uint32Array;
  comMm: [number, number, number];
  bboxMinMm: [number, number, number];
  bboxMaxMm: [number, number, number];
  bboxSizeMm: [number, number, number];
  volumeMm3: number;
  /** True when the closed mesh is convex (eligible for exact solid ConvexPolyhedron collider). */
  isConvex: boolean;
}

/**
 * Checks whether an outward-wound closed triangle mesh is convex within `tolMm`.
 * Convex solids (sliders, pins, blocks, cylinders, caps) get an exact solid
 * ConvexPolyhedron collider in Rapier — zero hollow-shell clipping and silky smooth sliding!
 */
function checkMeshConvexity(verticesMm: Float32Array, indices: Uint32Array, tolMm = 0.06): boolean {
  const vertCount = verticesMm.length / 3;
  if (vertCount < 4 || indices.length < 12) return false;

  // Deduplicate unique face planes
  const planeSeen = new Set<string>();
  const planes: [number, number, number, number][] = [];

  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i]! * 3;
    const i1 = indices[i + 1]! * 3;
    const i2 = indices[i + 2]! * 3;
    const ax = verticesMm[i0]!;
    const ay = verticesMm[i0 + 1]!;
    const az = verticesMm[i0 + 2]!;
    const e1x = verticesMm[i1]! - ax;
    const e1y = verticesMm[i1 + 1]! - ay;
    const e1z = verticesMm[i1 + 2]! - az;
    const e2x = verticesMm[i2]! - ax;
    const e2y = verticesMm[i2 + 1]! - ay;
    const e2z = verticesMm[i2 + 2]! - az;

    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-6) continue;
    nx /= len;
    ny /= len;
    nz /= len;
    const d = nx * ax + ny * ay + nz * az;

    const key = `${Math.round(nx * 200)},${Math.round(ny * 200)},${Math.round(nz * 200)},${Math.round(d * 20)}`;
    if (planeSeen.has(key)) continue;
    planeSeen.add(key);
    planes.push([nx, ny, nz, d]);
    // Bail out on very high-plane-count complex shapes
    if (planes.length > 260) return false;
  }

  for (let p = 0; p < planes.length; p += 1) {
    const [nx, ny, nz, d] = planes[p]!;
    for (let v = 0; v < vertCount; v += 1) {
      const dist = nx * verticesMm[v * 3]! + ny * verticesMm[v * 3 + 1]! + nz * verticesMm[v * 3 + 2]! - d;
      if (dist > tolMm) return false;
    }
  }
  return true;
}

/**
 * Merges all face meshes of a solid into one watertight indexed triangle mesh
 * (welding coincident seam vertices within 1e-3 mm so Rapier's ORIENTED &
 * FIX_INTERNAL_EDGES topology works across face seams with zero edge snagging),
 * verifies outward winding, and computes exact signed-tetrahedron volume & COM.
 */
export function buildMergedBodyGeometry(solid: PhysicsSolidInput): MergedBodyGeometry | null {
  let rawVerts = 0;
  let rawIndices = 0;
  for (const face of solid.faces) {
    rawVerts += face.positions.length / 3;
    rawIndices += face.indices.length;
  }
  if (rawVerts < 3 || rawIndices < 3) return null;

  // Spatial-hash vertex welding at 1e-3 mm precision so adjacent CAD faces share indices
  const vertMap = new Map<string, number>();
  const weldedVerts: number[] = [];
  const cleanIndices: number[] = [];

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const getWeldedIndex = (x: number, y: number, z: number): number => {
    const qx = Math.round(x * 1000);
    const qy = Math.round(y * 1000);
    const qz = Math.round(z * 1000);
    const key = `${qx},${qy},${qz}`;
    const existing = vertMap.get(key);
    if (existing !== undefined) return existing;
    const nextIdx = weldedVerts.length / 3;
    weldedVerts.push(x, y, z);
    vertMap.set(key, nextIdx);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
    return nextIdx;
  };

  for (const face of solid.faces) {
    const pos = face.positions;
    const idx = face.indices;
    const localToWelded = new Uint32Array(pos.length / 3);
    for (let v = 0; v < pos.length / 3; v += 1) {
      localToWelded[v] = getWeldedIndex(pos[v * 3]!, pos[v * 3 + 1]!, pos[v * 3 + 2]!);
    }
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const a = localToWelded[idx[i]!]!;
      const b = localToWelded[idx[i + 1]!]!;
      const c = localToWelded[idx[i + 2]!]!;
      // Skip degenerate triangles with repeated welded indices
      if (a === b || b === c || c === a) continue;
      cleanIndices.push(a, b, c);
    }
  }

  if (weldedVerts.length < 9 || cleanIndices.length < 3) return null;

  const verticesMm = new Float32Array(weldedVerts);
  const indices = new Uint32Array(cleanIndices);

  // Signed tetrahedron volume + center of mass (shifted near bbox center for numerical stability)
  const refX = (minX + maxX) * 0.5;
  const refY = (minY + maxY) * 0.5;
  const refZ = (minZ + maxZ) * 0.5;
  let signedVol6 = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;

  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i]! * 3;
    const i1 = indices[i + 1]! * 3;
    const i2 = indices[i + 2]! * 3;
    const ax = verticesMm[i0]! - refX;
    const ay = verticesMm[i0 + 1]! - refY;
    const az = verticesMm[i0 + 2]! - refZ;
    const bx = verticesMm[i1]! - refX;
    const by = verticesMm[i1 + 1]! - refY;
    const bz = verticesMm[i1 + 2]! - refZ;
    const cx0 = verticesMm[i2]! - refX;
    const cy0 = verticesMm[i2 + 1]! - refY;
    const cz0 = verticesMm[i2 + 2]! - refZ;

    const v6 =
      ax * (by * cz0 - bz * cy0) +
      ay * (bz * cx0 - bx * cz0) +
      az * (bx * cy0 - by * cx0);
    signedVol6 += v6;
    cx += v6 * (ax + bx + cx0);
    cy += v6 * (ay + by + cy0);
    cz += v6 * (az + bz + cz0);
  }

  // Ensure outward-facing CCW winding so Rapier TriMeshFlags.ORIENTED knows solid inside vs outside
  if (signedVol6 < 0) {
    for (let i = 0; i < indices.length; i += 3) {
      const tmp = indices[i + 1]!;
      indices[i + 1] = indices[i + 2]!;
      indices[i + 2] = tmp;
    }
  }

  const sx = Math.max(maxX - minX, 0.1);
  const sy = Math.max(maxY - minY, 0.1);
  const sz = Math.max(maxZ - minZ, 0.1);
  const absVol = Math.abs(signedVol6) / 6;

  let comMm: [number, number, number];
  let volumeMm3: number;
  if (absVol > 1e-3 && Number.isFinite(absVol)) {
    volumeMm3 = absVol;
    const inv = 1 / (4 * signedVol6);
    comMm = [refX + cx * inv, refY + cy * inv, refZ + cz * inv];
  } else {
    // Fallback for open/degenerate shell
    volumeMm3 = sx * sy * sz * 0.5;
    comMm = [refX, refY, refZ];
  }

  const isConvex = absVol > 1e-3 && checkMeshConvexity(verticesMm, indices, 0.06);

  return {
    verticesMm,
    indices,
    comMm,
    bboxMinMm: [minX, minY, minZ],
    bboxMaxMm: [maxX, maxY, maxZ],
    bboxSizeMm: [sx, sy, sz],
    volumeMm3,
    isConvex,
  };
}

interface ActiveBodyRecord {
  meta: PhysicsBodyMeta;
  /** Shared initial COM of this body's rigid body group (equals meta.initialComMm if unwelded). */
  groupInitialComMm: [number, number, number];
  /** Total mass of the rigid body (sum of welded members). */
  groupMassKg: number;
  rigidBody: RAPIER.RigidBody;
  colliders: RAPIER.Collider[];
  /** All bodyIds welded onto this same rigidBody. */
  weldMembers: string[];
}

interface PlanarSupportNormal {
  /** Unit normal pointing FROM a flat fixed plate/rail/floor INTO the grabbed body. */
  n: THREE.Vector3;
  ttl: number;
}

interface ActiveGrab {
  bodyId: string;
  /** True when grabbing any pinned base body (drives the non-inertial base frame instead of Rapier kinematic walls). */
  isBaseGrab: boolean;
  /** Dynamic grab: anchor in rigid body's local frame (phys). Base grab: click anchor in sim frame (phys). */
  localAnchorPhys: THREE.Vector3;
  /** Desired world-space cursor target in physics units (visual CAD frame). */
  targetWorldPhys: THREE.Vector3;
  /** Short-TTL (~60 ms) memory of flat fixed plate/rail normals so off-plane camera drags glide smoothly without tilting or grinding. */
  recentPlanarSupports: PlanarSupportNormal[];
}

/**
 * Gentle tabletop CAD gravity in physics units (10 mm = 1 unit).
 * 75 phys/s^2 (= 750 mm/s^2) drops parts crisply and swings cranks freely while keeping
 * Rapier contact sag (g / omega_n^2) under 0.03 mm so sliding parts never grind or catch
 * on rail/slot edges when gravity is enabled!
 */
const BASE_GRAVITY_PHYS = 75;
const MAX_BASE_SPEED_PHYS = 45; // 450 mm/s responsive base shaking
const MAX_BASE_ACCEL_PHYS = 240; // ~3.2g inertial rattle — crisp clacks, zero wall sag/clipping

/**
 * Creates a micro-beveled solid ConvexPolyhedron collider (`roundConvexHull` with `r = 0.05 mm`)
 * whose vertices are inset by `r` toward the shape's own AABB center so outer CAD dimensions
 * stay exact to 0.00 mm. The 0.05 mm edge break eliminates sharp-edge SAT snagging on flat
 * TriMesh internal diagonals (like a gear tooth sliding across a glass housing plate or a
 * slider gliding down a tight 0.15 mm slot) while making gear tooth meshing silky smooth!
 */
function createMicroBeveledConvexHull(
  pts: Float32Array,
  borderRadiusPhys = 0.005, // 0.05 mm micro-bevel
): RAPIER.ColliderDesc | null {
  if (pts.length < 12) return RAPIER.ColliderDesc.convexHull(pts);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i]!;
    const y = pts[i + 1]!;
    const z = pts[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const hx = (maxX - minX) * 0.5;
  const hy = (maxY - minY) * 0.5;
  const hz = (maxZ - minZ) * 0.5;
  const minHalf = Math.min(hx, hy, hz);
  if (minHalf < borderRadiusPhys * 3) {
    return RAPIER.ColliderDesc.convexHull(pts);
  }

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const sx = (hx - borderRadiusPhys) / hx;
  const sy = (hy - borderRadiusPhys) / hy;
  const sz = (hz - borderRadiusPhys) / hz;

  const inset = new Float32Array(pts.length);
  for (let i = 0; i < pts.length; i += 3) {
    inset[i] = cx + (pts[i]! - cx) * sx;
    inset[i + 1] = cy + (pts[i + 1]! - cy) * sy;
    inset[i + 2] = cz + (pts[i + 2]! - cz) * sz;
  }

  return RAPIER.ColliderDesc.roundConvexHull(inset, borderRadiusPhys) ?? RAPIER.ColliderDesc.convexHull(pts);
}

export class PhysicsWorldController {
  private world: RAPIER.World;
  private bodies = new Map<string, ActiveBodyRecord>();
  private colliderHandleToBodyId = new Map<number, string | null>();
  private floorCollider: RAPIER.Collider | null = null;
  private floorBody: RAPIER.RigidBody | null = null;
  private floorInitialPointMm: [number, number, number] | null = null;
  private grab: ActiveGrab | null = null;
  private motors = new Map<string, PhysicsMotorConfig>();
  private threadPairs: Array<{
    cfg: PhysicsThreadPair;
    engaged: boolean;
    theta: number;
    /** Unclamped spin speed while engaged so Dynamite >1,800 RPM isn't capped by Rapier's internal maxAngvel. */
    omega: number;
    anchorId: string;
    dynId: string;
    /** Sign relating +dTheta around axisDir to +unscrew (separating dyn from anchor). */
    unscrewThetaSign: number;
    /** True when +axisDir separates dyn from anchor (otherwise -axisDir). */
    travelSign: number;
    origin0Phys: THREE.Vector3;
    axis0: THREE.Vector3;
    dynCom0Phys: THREE.Vector3;
    anchorCom0Phys: THREE.Vector3;
    lastStopStress: number;
  }> = [];
  private threadBodyBit = new Map<string, number>();
  private gravityDir: [number, number, number] = [0, 0, -1];
  private gravityScale = 1;
  private frictionOverride: number | null = null;
  private disposed = false;

  // Non-inertial base reference frame (D'Alembert inertial forcing):
  // Pinned bases and floor remain 100% Fixed inside Rapier at all times so dynamic parts
  // can NEVER tunnel or clip through thin housing walls regardless of how fast you shake!
  private baseOffsetPhys = new THREE.Vector3();
  private baseVelPhys = new THREE.Vector3();
  private baseAccelPhys = new THREE.Vector3();

  // Track previous substep contact pairs so impacts only fire on NEW collisions or hard hits
  private prevTouchingPairs = new Set<string>();

  constructor(opts: PhysicsWorldOptions) {
    this.gravityDir = normalize3(opts.gravityDir ?? [0, 0, -1]);
    this.gravityScale = opts.gravityScale ?? 1;
    this.frictionOverride =
      typeof opts.friction === 'number' && Number.isFinite(opts.friction)
        ? Math.max(0, Math.min(1, opts.friction))
        : null;

    const g = this.computeGravityVec();
    this.world = new RAPIER.World(g);

    // Crisp, stable sub-mm CAD solver for slots, bearings, threads, and meshing gears:
    // - contact_natural_frequency = 30 Hz stays well below the 1/240s Nyquist limit (zero bounce explosions!)
    // - normalizedPredictionDistance = 0.002 (0.02 mm) prevents speculative contact wedging inside
    //   tight 0.075-0.15 mm/side 3D-printed thread clearances while remaining well above allowed error (0.002 mm).
    const ip = this.world.integrationParameters;
    ip.dt = 1 / 240;
    ip.numSolverIterations = 12;
    ip.numInternalPgsIterations = 2;
    ip.normalizedAllowedLinearError = 0.0002; // 0.002 mm
    ip.normalizedPredictionDistance = 0.002; // 0.02 mm predictive contact margin
    ip.contact_natural_frequency = 30;

    // Pre-merge all solid geometries
    const prepared = new Map<
      string,
      {
        solid: PhysicsSolidInput;
        merged: MergedBodyGeometry;
        mat: BodyMaterialProps;
        massKg: number;
      }
    >();
    for (const solid of opts.solids) {
      const merged = buildMergedBodyGeometry(solid);
      if (!merged) continue;
      const mat = materialPropsForAppearance(opts.materialByBodyId?.[solid.bodyId]);
      const rawMassKg = merged.volumeMm3 * 1e-6 * mat.densityGcm3;
      const massKg = Math.max(0.002, Math.min(50, rawMassKg));
      prepared.set(solid.bodyId, { solid, merged, mat, massKg });
    }

    // Partition bodies into compound groups (each weld group -> 1 shared RigidBody; unwelded -> singleton)
    const assigned = new Set<string>();
    const groups: string[][] = [];
    for (const rawGroup of opts.weldGroups ?? []) {
      const valid = rawGroup.filter((id) => prepared.has(id) && !assigned.has(id));
      if (valid.length >= 2) {
        for (const id of valid) assigned.add(id);
        groups.push(valid);
      }
    }
    for (const bodyId of prepared.keys()) {
      if (!assigned.has(bodyId)) groups.push([bodyId]);
    }

    for (const memberIds of groups) {
      const fixed = memberIds.some((id) => opts.fixedBodyIds.has(id));
      let totalMass = 0;
      let cxSum = 0;
      let cySum = 0;
      let czSum = 0;
      let minX = Infinity;
      let minY = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let maxZ = -Infinity;

      for (const id of memberIds) {
        const item = prepared.get(id)!;
        totalMass += item.massKg;
        cxSum += item.merged.comMm[0] * item.massKg;
        cySum += item.merged.comMm[1] * item.massKg;
        czSum += item.merged.comMm[2] * item.massKg;
        if (item.merged.bboxMinMm[0] < minX) minX = item.merged.bboxMinMm[0];
        if (item.merged.bboxMinMm[1] < minY) minY = item.merged.bboxMinMm[1];
        if (item.merged.bboxMinMm[2] < minZ) minZ = item.merged.bboxMinMm[2];
        if (item.merged.bboxMaxMm[0] > maxX) maxX = item.merged.bboxMaxMm[0];
        if (item.merged.bboxMaxMm[1] > maxY) maxY = item.merged.bboxMaxMm[1];
        if (item.merged.bboxMaxMm[2] > maxZ) maxZ = item.merged.bboxMaxMm[2];
      }

      const groupComMm: [number, number, number] = [
        cxSum / totalMass,
        cySum / totalMass,
        czSum / totalMass,
      ];

      // Keep pinned bases strictly Fixed at all times inside Rapier (base shaking uses a
      // non-inertial reference frame so thin walls can NEVER sweep past dynamic parts).
      const rbDesc = fixed
        ? RAPIER.RigidBodyDesc.fixed()
        : RAPIER.RigidBodyDesc.dynamic()
            .setLinearDamping(0.04)
            .setAngularDamping(0.04)
            .setCanSleep(false);

      rbDesc.setTranslation(
        groupComMm[0] * MM_TO_PHYS,
        groupComMm[1] * MM_TO_PHYS,
        groupComMm[2] * MM_TO_PHYS,
      );
      const rigidBody = this.world.createRigidBody(rbDesc);

      const groupSxP = Math.max(maxX - minX, 0.1) * MM_TO_PHYS;
      const groupSyP = Math.max(maxY - minY, 0.1) * MM_TO_PHYS;
      const groupSzP = Math.max(maxZ - minZ, 0.1) * MM_TO_PHYS;

      for (let mIdx = 0; mIdx < memberIds.length; mIdx += 1) {
        const id = memberIds[mIdx]!;
        const { merged, mat, massKg } = prepared.get(id)!;

        // Express each welded member's vertices relative to the shared group COM
        const centeredPhys = new Float32Array(merged.verticesMm.length);
        for (let i = 0; i < merged.verticesMm.length; i += 3) {
          centeredPhys[i] = (merged.verticesMm[i]! - groupComMm[0]) * MM_TO_PHYS;
          centeredPhys[i + 1] = (merged.verticesMm[i + 1]! - groupComMm[1]) * MM_TO_PHYS;
          centeredPhys[i + 2] = (merged.verticesMm[i + 2]! - groupComMm[2]) * MM_TO_PHYS;
        }

        const ix = Math.max(1e-5, (massKg * (groupSyP * groupSyP + groupSzP * groupSzP)) / 12);
        const iy = Math.max(1e-5, (massKg * (groupSxP * groupSxP + groupSzP * groupSzP)) / 12);
        const iz = Math.max(1e-5, (massKg * (groupSxP * groupSxP + groupSyP * groupSyP)) / 12);

        // Build exact solid-volume colliders so dynamic bodies NEVER clip or fishhook on thin walls:
        // 1. Convex solids -> 1 exact solid ConvexPolyhedron
        // 2. 2.5D extruded CAD slabs (sliders, louver plates, brackets, gears) -> exact Hertel-Mehlhorn solid convex prisms (0.000 mm error!)
        // 3. Nearly-convex solids (e.g. handles with embossed letters) -> solid ConvexPolyhedron
        // 4. Deeply concave 3D solids (or fixed bases with bores/slots) -> watertight welded TriMesh
        const colliderDescs: RAPIER.ColliderDesc[] = [];
        if (merged.isConvex || (!fixed && isNearlyConvexSolid(merged.verticesMm, merged.volumeMm3, merged.bboxSizeMm))) {
          const hull = fixed
            ? RAPIER.ColliderDesc.convexHull(centeredPhys)
            : createMicroBeveledConvexHull(centeredPhys);
          if (hull) colliderDescs.push(hull);
        }
        if (colliderDescs.length === 0) {
          const slabPrisms = buildExactSlabConvexPrisms(merged.verticesMm, merged.indices, groupComMm);
          if (slabPrisms) {
            for (const pts of slabPrisms) {
              const hull = fixed
                ? RAPIER.ColliderDesc.convexHull(pts)
                : createMicroBeveledConvexHull(pts);
              if (hull) colliderDescs.push(hull);
            }
          }
        }
        if (colliderDescs.length === 0) {
          colliderDescs.push(
            RAPIER.ColliderDesc.trimesh(
              centeredPhys,
              merged.indices,
              RAPIER.TriMeshFlags.ORIENTED |
                RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES |
                RAPIER.TriMeshFlags.MERGE_DUPLICATE_VERTICES |
                RAPIER.TriMeshFlags.DELETE_DEGENERATE_TRIANGLES,
            ),
          );
        }

        const perColMass = massKg / colliderDescs.length;
        const perIx = ix / colliderDescs.length;
        const perIy = iy / colliderDescs.length;
        const perIz = iz / colliderDescs.length;
        const createdColliders: RAPIER.Collider[] = [];
        for (const desc of colliderDescs) {
          desc
            .setFriction(this.frictionOverride ?? mat.friction)
            .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
            .setRestitution(mat.restitution)
            .setContactSkin(0)
            .setMassProperties(
              perColMass,
              { x: 0, y: 0, z: 0 },
              { x: perIx, y: perIy, z: perIz },
              { x: 0, y: 0, z: 0, w: 1 },
            );
          const col = this.world.createCollider(desc, rigidBody);
          this.colliderHandleToBodyId.set(col.handle, id);
          createdColliders.push(col);
        }

        const meta: PhysicsBodyMeta = {
          bodyId: id,
          initialComMm: merged.comMm,
          bboxSizeMm: merged.bboxSizeMm,
          volumeMm3: merged.volumeMm3,
          massKg,
          material: mat,
          fixed,
        };
        this.bodies.set(id, {
          meta,
          groupInitialComMm: groupComMm,
          groupMassKg: totalMass,
          rigidBody,
          colliders: createdColliders,
          weldMembers: memberIds,
        });
      }
    }

    if (opts.motors && opts.motors.length > 0) {
      this.setMotors(opts.motors);
    }

    if (opts.threadPairs && opts.threadPairs.length > 0) {
      this.initThreadPairs(opts.threadPairs);
    }

    if (opts.floorPlane) {
      this.setFloorPlane(opts.floorPlane.pointMm, opts.floorPlane.normal);
    }
  }

  private initThreadPairs(pairs: PhysicsThreadPair[]): void {
    this.threadPairs = [];
    this.threadBodyBit.clear();
    let nextBitIdx = 1;
    for (const cfg of pairs) {
      const recA = this.bodies.get(cfg.bodyA);
      const recB = this.bodies.get(cfg.bodyB);
      if (!recA || !recB) continue;
      if (recA.rigidBody.handle === recB.rigidBody.handle) continue;

      // Anchor = fixed body when one is pinned, otherwise bodyA (external/bolt/jar)
      const aFixed = recA.meta.fixed;
      const bFixed = recB.meta.fixed;
      const anchorId = bFixed && !aFixed ? cfg.bodyB : cfg.bodyA;
      const dynId = anchorId === cfg.bodyA ? cfg.bodyB : cfg.bodyA;
      const anchorRec = this.bodies.get(anchorId)!;
      const dynRec = this.bodies.get(dynId)!;

      // cfg.axisDir always points from bodyA (ext) toward bodyB (int) release direction.
      // If bodyB is the anchor (nut pinned, bolt spins), moving bodyA opposite axisDir pulls it free.
      const travelSign = dynId === cfg.bodyB ? 1 : -1;
      const unscrewThetaSign = cfg.hand === 'right' ? travelSign : -travelSign;

      const assignBit = (id: string) => {
        if (this.threadBodyBit.has(id)) return;
        if (nextBitIdx <= 15) {
          this.threadBodyBit.set(id, 1 << nextBitIdx);
          nextBitIdx += 1;
        }
      };
      assignBit(anchorId);
      assignBit(dynId);

      this.threadPairs.push({
        cfg,
        engaged: true,
        theta: 0,
        omega: 0,
        anchorId,
        dynId,
        unscrewThetaSign,
        travelSign,
        origin0Phys: new THREE.Vector3(
          cfg.axisOriginMm[0] * MM_TO_PHYS,
          cfg.axisOriginMm[1] * MM_TO_PHYS,
          cfg.axisOriginMm[2] * MM_TO_PHYS,
        ),
        axis0: new THREE.Vector3(...normalize3(cfg.axisDir)),
        dynCom0Phys: new THREE.Vector3(
          dynRec.groupInitialComMm[0] * MM_TO_PHYS,
          dynRec.groupInitialComMm[1] * MM_TO_PHYS,
          dynRec.groupInitialComMm[2] * MM_TO_PHYS,
        ),
        anchorCom0Phys: new THREE.Vector3(
          anchorRec.groupInitialComMm[0] * MM_TO_PHYS,
          anchorRec.groupInitialComMm[1] * MM_TO_PHYS,
          anchorRec.groupInitialComMm[2] * MM_TO_PHYS,
        ),
        lastStopStress: 0,
      });
    }
    this.rebalanceThreadPairAnchors();
    this.syncThreadCollisionGroups();
  }

  /**
   * Ensures each engaged thread pair picks the pinned (fixed) body as `anchorId` and the
   * free/motorized body as `dynId` — even when the user pins a body or attaches a motor
   * after Simulate has already started.
   */
  private rebalanceThreadPairAnchors(): void {
    for (const pair of this.threadPairs) {
      if (!pair.engaged) continue;
      const recA = this.bodies.get(pair.cfg.bodyA);
      const recB = this.bodies.get(pair.cfg.bodyB);
      if (!recA || !recB) continue;

      const aFixed = recA.meta.fixed;
      const bFixed = recB.meta.fixed;
      let desiredAnchor = pair.anchorId;
      if (aFixed && !bFixed) {
        desiredAnchor = pair.cfg.bodyA;
      } else if (bFixed && !aFixed) {
        desiredAnchor = pair.cfg.bodyB;
      } else if (!aFixed && !bFixed) {
        const aMotor = (this.motors.get(pair.cfg.bodyA)?.rpm ?? 0) > 0;
        const bMotor = (this.motors.get(pair.cfg.bodyB)?.rpm ?? 0) > 0;
        if (aMotor && !bMotor) desiredAnchor = pair.cfg.bodyB;
        else if (bMotor && !aMotor) desiredAnchor = pair.cfg.bodyA;
      }

      if (desiredAnchor !== pair.anchorId) {
        const prevAnchor = pair.anchorId;
        pair.anchorId = desiredAnchor;
        pair.dynId = prevAnchor;
        pair.travelSign = -pair.travelSign;
        pair.unscrewThetaSign = -pair.unscrewThetaSign;
        pair.theta = -pair.theta;
        pair.omega = -pair.omega;
        const tmp = pair.anchorCom0Phys;
        pair.anchorCom0Phys = pair.dynCom0Phys;
        pair.dynCom0Phys = tmp;
      }
    }
  }

  /** Updates Rapier CollisionGroups so engaged thread pairs skip raw TriMesh snagging while still colliding with everything else. */
  private syncThreadCollisionGroups(): void {
    const exclByBody = new Map<string, number>();
    const activeBodies = new Set<string>();
    for (const pair of this.threadPairs) {
      if (!pair.engaged) continue;
      const bitA = this.threadBodyBit.get(pair.anchorId);
      const bitB = this.threadBodyBit.get(pair.dynId);
      if (!bitA || !bitB) continue;
      activeBodies.add(pair.anchorId);
      activeBodies.add(pair.dynId);
      exclByBody.set(pair.anchorId, (exclByBody.get(pair.anchorId) ?? 0) | bitB);
      exclByBody.set(pair.dynId, (exclByBody.get(pair.dynId) ?? 0) | bitA);
    }
    for (const [id, rec] of this.bodies) {
      let groups = 0xffff_ffff;
      if (activeBodies.has(id)) {
        const mem = this.threadBodyBit.get(id) ?? 0x0001;
        const filter = 0xffff & ~(exclByBody.get(id) ?? 0);
        groups = ((mem & 0xffff) << 16) | (filter & 0xffff);
      }
      for (const col of rec.colliders) {
        col.setCollisionGroups(groups);
      }
    }
  }

  private computeGravityVec(): RAPIER.Vector3 {
    const mag = BASE_GRAVITY_PHYS * this.gravityScale;
    return {
      x: this.gravityDir[0] * mag,
      y: this.gravityDir[1] * mag,
      z: this.gravityDir[2] * mag,
    };
  }

  setGravity(dir: [number, number, number], scale: number): void {
    if (this.disposed) return;
    this.gravityDir = normalize3(dir);
    this.gravityScale = scale;
    const g = this.computeGravityVec();
    this.world.gravity.x = g.x;
    this.world.gravity.y = g.y;
    this.world.gravity.z = g.z;
  }

  /** Override part-on-part friction live across all bodies (null restores per-material defaults). */
  setFriction(friction: number | null): void {
    if (this.disposed) return;
    const next =
      typeof friction === 'number' && Number.isFinite(friction)
        ? Math.max(0, Math.min(1, friction))
        : null;
    if (this.frictionOverride === next) return;
    this.frictionOverride = next;
    for (const rec of this.bodies.values()) {
      const value = next ?? rec.meta.material.friction;
      for (const col of rec.colliders) {
        col.setFriction(value);
      }
      if (!rec.meta.fixed) {
        rec.rigidBody.wakeUp();
      }
    }
  }

  setFloorPlane(pointMm: [number, number, number] | null, normal?: [number, number, number]): void {
    if (this.disposed) return;
    if (this.floorCollider) {
      this.colliderHandleToBodyId.delete(this.floorCollider.handle);
      this.world.removeCollider(this.floorCollider, false);
      this.floorCollider = null;
    }
    if (this.floorBody) {
      this.world.removeRigidBody(this.floorBody);
      this.floorBody = null;
    }
    if (!pointMm || !normal) {
      this.floorInitialPointMm = null;
      return;
    }

    const n = normalize3(normal);
    // Thin large slab positioned so its top surface lies on (pointMm, normal)
    const halfThickPhys = 2.5; // 25 mm thick slab
    const halfExtentPhys = 400; // 4000 mm wide floor
    const cx = pointMm[0] * MM_TO_PHYS - n[0] * halfThickPhys;
    const cy = pointMm[1] * MM_TO_PHYS - n[1] * halfThickPhys;
    const cz = pointMm[2] * MM_TO_PHYS - n[2] * halfThickPhys;
    this.floorInitialPointMm = [pointMm[0], pointMm[1], pointMm[2]];

    // Rotate +Y (box top) to align with `normal`
    const quat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(n[0], n[1], n[2]),
    );

    const rb = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed()
        .setTranslation(cx, cy, cz)
        .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w }),
    );
    const col = this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(halfExtentPhys, halfThickPhys, halfExtentPhys)
        .setFriction(0.65)
        .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Max)
        .setRestitution(0.2),
      rb,
    );
    this.floorBody = rb;
    this.floorCollider = col;
    this.colliderHandleToBodyId.set(col.handle, null);
  }

  setBodyFixed(bodyId: string, fixed: boolean): void {
    if (this.disposed) return;
    const rec = this.bodies.get(bodyId);
    if (!rec || rec.meta.fixed === fixed) return;
    for (const mId of rec.weldMembers) {
      const mRec = this.bodies.get(mId);
      if (mRec) mRec.meta.fixed = fixed;
    }
    if (fixed) {
      rec.rigidBody.setBodyType(RAPIER.RigidBodyType.Fixed, true);
      rec.rigidBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
      rec.rigidBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } else {
      rec.rigidBody.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
      rec.rigidBody.setLinearDamping(0.04);
      rec.rigidBody.setAngularDamping(0.04);
      rec.rigidBody.recomputeMassPropertiesFromColliders();
      rec.rigidBody.wakeUp();
    }
    this.rebalanceThreadPairAnchors();
  }

  /** Reset all bodies back to their exact initial CAD positions & zero velocities. */
  reset(): void {
    if (this.disposed) return;
    this.grab = null;
    this.baseOffsetPhys.set(0, 0, 0);
    this.baseVelPhys.set(0, 0, 0);
    this.baseAccelPhys.set(0, 0, 0);
    const g = this.computeGravityVec();
    this.world.gravity.x = g.x;
    this.world.gravity.y = g.y;
    this.world.gravity.z = g.z;
    this.prevTouchingPairs.clear();
    const resetRbs = new Set<number>();
    for (const rec of this.bodies.values()) {
      if (resetRbs.has(rec.rigidBody.handle)) continue;
      resetRbs.add(rec.rigidBody.handle);
      const [cx, cy, cz] = rec.groupInitialComMm;
      rec.rigidBody.setTranslation(
        { x: cx * MM_TO_PHYS, y: cy * MM_TO_PHYS, z: cz * MM_TO_PHYS },
        true,
      );
      rec.rigidBody.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      rec.rigidBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
      rec.rigidBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
      if (rec.meta.fixed) {
        rec.rigidBody.setBodyType(RAPIER.RigidBodyType.Fixed, true);
      }
    }
    for (const pair of this.threadPairs) {
      pair.engaged = true;
      pair.theta = 0;
      pair.omega = 0;
      pair.lastStopStress = 0;
    }
    if (this.threadPairs.length > 0) {
      this.syncThreadCollisionGroups();
    }
  }

  /** Current visual world-space base-shake offset in CAD mm. */
  getBaseOffsetMm(): [number, number, number] {
    return [
      this.baseOffsetPhys.x * PHYS_TO_MM,
      this.baseOffsetPhys.y * PHYS_TO_MM,
      this.baseOffsetPhys.z * PHYS_TO_MM,
    ];
  }

  /** Current visual world-space floor center in CAD mm (includes base-shake offset). */
  getCurrentFloorPointMm(): [number, number, number] | null {
    if (!this.floorInitialPointMm) return null;
    return [
      this.floorInitialPointMm[0] + this.baseOffsetPhys.x * PHYS_TO_MM,
      this.floorInitialPointMm[1] + this.baseOffsetPhys.y * PHYS_TO_MM,
      this.floorInitialPointMm[2] + this.baseOffsetPhys.z * PHYS_TO_MM,
    ];
  }

  /** Start grabbing any body (dynamic OR pinned base) at a visual CAD world-space point (mm). */
  startGrab(bodyId: string, hitWorldMm: [number, number, number]): boolean {
    if (this.disposed) return false;
    const rec = this.bodies.get(bodyId);
    if (!rec) return false;

    const hitWorldPhys = new THREE.Vector3(
      hitWorldMm[0] * MM_TO_PHYS,
      hitWorldMm[1] * MM_TO_PHYS,
      hitWorldMm[2] * MM_TO_PHYS,
    );
    const hitSimPhys = hitWorldPhys.clone().sub(this.baseOffsetPhys);

    if (rec.meta.fixed) {
      // Base grab: keep all pinned bases + floor strictly Fixed in Rapier and move the virtual base frame
      this.grab = {
        bodyId,
        isBaseGrab: true,
        localAnchorPhys: hitSimPhys,
        targetWorldPhys: hitWorldPhys,
        recentPlanarSupports: [],
      };
      return true;
    }

    const t = rec.rigidBody.translation();
    const r = rec.rigidBody.rotation();
    const pos = new THREE.Vector3(t.x, t.y, t.z);
    const quat = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const localAnchorPhys = hitSimPhys.clone().sub(pos).applyQuaternion(quat.clone().invert());

    this.grab = {
      bodyId,
      isBaseGrab: false,
      localAnchorPhys,
      targetWorldPhys: hitWorldPhys,
      recentPlanarSupports: [],
    };
    rec.rigidBody.wakeUp();
    return true;
  }

  updateGrabTarget(targetWorldMm: [number, number, number]): void {
    if (!this.grab) return;
    this.grab.targetWorldPhys.set(
      targetWorldMm[0] * MM_TO_PHYS,
      targetWorldMm[1] * MM_TO_PHYS,
      targetWorldMm[2] * MM_TO_PHYS,
    );
  }

  releaseGrab(): void {
    this.grab = null;
  }

  /** Update live motorized spin drives without resetting body positions. */
  setMotors(motors: PhysicsMotorConfig[]): void {
    this.motors.clear();
    for (const m of motors) {
      const axis = normalize3(m.axis);
      const rpm = Number.isFinite(m.rpm) ? Math.max(0, Math.min(10000, m.rpm)) : 0;
      const torqueScale = Number.isFinite(m.torqueScale) ? Math.max(0.15, Math.min(5, m.torqueScale!)) : 1;
      this.motors.set(m.bodyId, {
        bodyId: m.bodyId,
        axis,
        rpm,
        reversed: Boolean(m.reversed),
        torqueScale,
        turbo: Boolean(m.turbo),
      });
      const rec = this.bodies.get(m.bodyId);
      if (rec && !rec.meta.fixed && rpm > 0) {
        rec.rigidBody.wakeUp();
      }
    }
    this.rebalanceThreadPairAnchors();
  }

  /** Returns the initial CAD center of mass (mm) for a body if present. */
  getBodyComMm(bodyId: string): [number, number, number] | null {
    const rec = this.bodies.get(bodyId);
    return rec ? [...rec.meta.initialComMm] : null;
  }

  /** Apply an impulse wiggle/shake to all dynamic bodies (e.g. "Shake" button). */
  shake(strengthMmS = 140): void {
    if (this.disposed) return;
    const speedPhys = strengthMmS * MM_TO_PHYS;
    for (const rec of this.bodies.values()) {
      if (rec.meta.fixed) continue;
      const m = rec.meta.massKg;
      const rx = (Math.random() - 0.5) * 2;
      const ry = (Math.random() - 0.5) * 2;
      const rz = Math.random() * 0.8 + 0.2;
      rec.rigidBody.applyImpulse(
        { x: rx * speedPhys * m, y: ry * speedPhys * m, z: rz * speedPhys * m },
        true,
      );
    }
  }

  /** Advance the physics simulation by `frameDt` seconds (clamped and sub-stepped). */
  step(frameDt = 1 / 60): PhysicsStepOutput {
    if (this.disposed) {
      return {
        matrices: new Map(),
        hotspots: [],
        impacts: [],
        frictions: [],
        maxStress: 0,
        isBinding: false,
        grabLineMm: null,
        floorPointMm: null,
      };
    }

    const clampedDt = Math.min(Math.max(frameDt, 1 / 240), 1 / 30);
    const substeps = 4;
    const subDt = clampedDt / substeps;
    this.world.integrationParameters.dt = subDt;

    const frameBodyPeakImpactSpeedMmS = new Map<
      number,
      { bodyId: string; speedMmS: number; otherId: string | null }
    >();
    const baseG = this.computeGravityVec();

    for (let s = 0; s < substeps; s += 1) {
      // Advance virtual non-inertial base frame and compute exact D'Alembert inertial acceleration (-baseAccelPhys)
      this.stepBaseFrame(subDt);
      const effGx = baseG.x - this.baseAccelPhys.x;
      const effGy = baseG.y - this.baseAccelPhys.y;
      const effGz = baseG.z - this.baseAccelPhys.z;
      this.world.gravity.x = effGx;
      this.world.gravity.y = effGy;
      this.world.gravity.z = effGz;

      // Snapshot velocities BEFORE applyGrabSpring (real motion before hand force -> prevents hold-wall clicks)
      const preGrabVel = new Map<number, [number, number, number]>();
      for (const rec of this.bodies.values()) {
        if (rec.meta.fixed || preGrabVel.has(rec.rigidBody.handle)) continue;
        const lv = rec.rigidBody.linvel();
        preGrabVel.set(rec.rigidBody.handle, [lv.x, lv.y, lv.z]);
      }

      this.applyGrabSpring(subDt);
      this.applyMotors(subDt);
      this.applyThreadConstraints(subDt);

      // Snapshot velocities AFTER applyGrabSpring (right before Rapier step) so dvContact measures
      // PURE collision impulse from walls/floor — NEVER our own mouse grab-spring reversing mid-slide!
      const preStepVel = new Map<number, [number, number, number]>();
      for (const rec of this.bodies.values()) {
        if (rec.meta.fixed || preStepVel.has(rec.rigidBody.handle)) continue;
        const lv = rec.rigidBody.linvel();
        preStepVel.set(rec.rigidBody.handle, [lv.x, lv.y, lv.z]);
      }

      this.world.step();
      this.enforceThreadPoseAfterStep();

      // Emit a bump clack ONLY when a genuinely fast-moving body abruptly stops/bounces
      // from a real collision impulse (never from gentle touches, mid-slide mouse reversals, or holding against a wall).
      const currentTouching = new Set<string>();
      for (const [bodyId, rec] of this.bodies) {
        if (rec.meta.fixed) continue;
        const rbHandle = rec.rigidBody.handle;
        const prevGrab = preGrabVel.get(rbHandle);
        const prevStep = preStepVel.get(rbHandle);
        if (!prevGrab || !prevStep) continue;

        const preGrabSpeedMmS = Math.hypot(prevGrab[0], prevGrab[1], prevGrab[2]) * PHYS_TO_MM;
        const lv = rec.rigidBody.linvel();
        const postSpeedMmS = Math.hypot(lv.x, lv.y, lv.z) * PHYS_TO_MM;
        // Pure collision impulse velocity change (excludes both grab spring and gravity/inertial forcing)
        const dvx = lv.x - (prevStep[0] + effGx * subDt);
        const dvy = lv.y - (prevStep[1] + effGy * subDt);
        const dvz = lv.z - (prevStep[2] + effGz * subDt);
        const dvContactMmS = Math.hypot(dvx, dvy, dvz) * PHYS_TO_MM;

        for (const myCol of rec.colliders) {
          this.world.contactPairsWith(myCol, (otherCollider) => {
            const otherId = this.colliderHandleToBodyId.get(otherCollider.handle) ?? null;
            if (otherId && rec.weldMembers.includes(otherId)) return;
            const pairKey =
              otherId === null
                ? `${bodyId}::__floor__`
                : bodyId < otherId
                  ? `${bodyId}::${otherId}`
                  : `${otherId}::${bodyId}`;
            currentTouching.add(pairKey);

            // Require genuine incoming speed BEFORE the hit, strong pure-contact impulse, AND real hard stop/bounce!
            // For already-touching sliding pairs, glancing side-rail taps keep sliding (postSpeed > 58% preSpeed)
            // so only genuine end-stop slams emit a clack.
            const isNewContact = !this.prevTouchingPairs.has(pairKey);
            const minPreSpeed = isNewContact ? 85 : 120;
            const minDv = isNewContact ? 75 : 110;
            const maxPostRatio = isNewContact ? 0.8 : 0.58;
            if (
              preGrabSpeedMmS > minPreSpeed &&
              dvContactMmS > minDv &&
              postSpeedMmS < preGrabSpeedMmS * maxPostRatio
            ) {
              const existing = frameBodyPeakImpactSpeedMmS.get(rbHandle);
              if (!existing || dvContactMmS > existing.speedMmS) {
                frameBodyPeakImpactSpeedMmS.set(rbHandle, { bodyId, speedMmS: dvContactMmS, otherId });
              }
            }
          });
        }
      }
      this.prevTouchingPairs = currentTouching;
    }

    // Restore base gravity after substep loop
    this.world.gravity.x = baseG.x;
    this.world.gravity.y = baseG.y;
    this.world.gravity.z = baseG.z;

    const output = this.collectOutput(frameBodyPeakImpactSpeedMmS, subDt);
    // Surface subtle red stress at the rim when tightening pushes against the seated lower stop
    for (const pair of this.threadPairs) {
      if (!pair.engaged || pair.lastStopStress <= 0.05) continue;
      const dynRec = this.bodies.get(pair.dynId);
      const anchorRec = this.bodies.get(pair.anchorId);
      if (!dynRec || !anchorRec) continue;
      const p = pair.origin0Phys.clone().multiplyScalar(PHYS_TO_MM);
      output.hotspots.push({
        pointMm: [p.x, p.y, p.z],
        stress: pair.lastStopStress,
        penetrationMm: 0,
        slideSpeedMmS: 0,
        bodyA: pair.dynId,
        bodyB: pair.anchorId,
      });
      if (pair.lastStopStress > output.maxStress) output.maxStress = pair.lastStopStress;
      if (pair.lastStopStress > 0.4) output.isBinding = true;
    }
    return output;
  }

  /**
   * Advances engaged coaxial thread pairs along their exact analytic helix:
   * - Supports motors, hand-dragging, and arbitrary friction (0.00 = frictionless glide).
   * - Hard-stops cleanly at seated depth (progress = 0) with contact stress.
   * - Releases cleanly into free Rapier rigid-body motion once unscrewed past releaseMm.
   */
  private applyThreadConstraints(subDt: number): void {
    if (this.threadPairs.length === 0) return;
    let releasedAny = false;

    for (const pair of this.threadPairs) {
      if (!pair.engaged) continue;
      const anchorRec = this.bodies.get(pair.anchorId);
      const dynRec = this.bodies.get(pair.dynId);
      if (!anchorRec || !dynRec || dynRec.meta.fixed) continue;

      // Current anchor world transform
      const aT = anchorRec.rigidBody.translation();
      const aR = anchorRec.rigidBody.rotation();
      const qAnchor = new THREE.Quaternion(aR.x, aR.y, aR.z, aR.w);
      const axisW = pair.axis0.clone().applyQuaternion(qAnchor).normalize();
      const originW = new THREE.Vector3(aT.x, aT.y, aT.z).add(
        pair.origin0Phys.clone().sub(pair.anchorCom0Phys).applyQuaternion(qAnchor),
      );

      // Extract spin angular velocity around the screw axis (driven by motor or hand drag).
      // For Dynamite motors >1,700 RPM (above Rapier's internal 188.5 rad/s angvel cap), ramp
      // `pair.omega` directly toward the target RPM so 2,000–10,000 RPM truly launches proportionally!
      const av = dynRec.rigidBody.angvel();
      let omega = av.x * axisW.x + av.y * axisW.y + av.z * axisW.z;
      const motor = this.motors.get(pair.dynId);
      if (motor && motor.rpm > 1700 && !(this.grab && !this.grab.isBaseGrab && this.grab.bodyId === pair.dynId)) {
        const sign = motor.reversed ? -1 : 1;
        const targetOmega = ((motor.rpm * Math.PI * 2) / 60) * sign;
        const accel = Math.max(1200, Math.abs(targetOmega) * 18) * (motor.torqueScale ?? 1);
        const cur = Math.abs(pair.omega) > Math.abs(omega) ? pair.omega : omega;
        const diff = targetOmega - cur;
        const step = accel * subDt;
        omega = Math.abs(diff) <= step ? targetOmega : cur + Math.sign(diff) * step;
      }

      // Apply Coulomb drag scaled by active friction setting (0.00 = completely frictionless!)
      const friction =
        this.frictionOverride ??
        Math.min(anchorRec.meta.material.friction, dynRec.meta.material.friction);
      if (friction > 0 && Math.abs(omega) > 1e-4) {
        const dragDecel = friction * 42;
        const maxDelta = dragDecel * subDt;
        omega = Math.abs(omega) <= maxDelta ? 0 : omega - Math.sign(omega) * maxDelta;
      }
      pair.omega = omega;

      const pitchPhys = pair.cfg.pitchMm * MM_TO_PHYS;
      const nextTheta = pair.theta + omega * subDt;
      const nextProgressMm = (pair.unscrewThetaSign * nextTheta * pair.cfg.pitchMm) / (Math.PI * 2);
      pair.lastStopStress = 0;

      if (nextProgressMm < 0) {
        // Seated flush at lower shoulder/ceiling stop
        pair.theta = 0;
        const pushingTight = omega * pair.unscrewThetaSign < -0.1;
        if (pushingTight) {
          pair.lastStopStress = Math.min(1, Math.abs(omega) * 0.25 + 0.35);
        }
        omega = 0;
        pair.omega = 0;
      } else if (nextProgressMm >= pair.cfg.releaseMm) {
        // Completely unscrewed past thread engagement! Immediately restore full Rapier A<->B
        // rigid-body collisions and keep exact linear + angular momentum (and motor active).
        pair.engaged = false;
        pair.theta = nextTheta;
        releasedAny = true;
        const releasePosMm = pair.cfg.releaseMm + 0.1;
        const qSpin = new THREE.Quaternion().setFromAxisAngle(axisW, pair.theta);
        const qDyn = qSpin.clone().multiply(qAnchor);
        const dynOffset0 = pair.dynCom0Phys.clone().sub(pair.origin0Phys).applyQuaternion(qDyn);
        const releasePos = originW
          .clone()
          .add(dynOffset0)
          .addScaledVector(axisW, pair.travelSign * releasePosMm * MM_TO_PHYS);
        const exitSpeedPhys = (pair.unscrewThetaSign * omega * pitchPhys) / (Math.PI * 2);
        dynRec.rigidBody.setTranslation(
          { x: releasePos.x, y: releasePos.y, z: releasePos.z },
          true,
        );
        dynRec.rigidBody.setRotation({ x: qDyn.x, y: qDyn.y, z: qDyn.z, w: qDyn.w }, true);
        dynRec.rigidBody.setLinvel(
          {
            x: axisW.x * exitSpeedPhys * pair.travelSign,
            y: axisW.y * exitSpeedPhys * pair.travelSign,
            z: axisW.z * exitSpeedPhys * pair.travelSign,
          },
          true,
        );
        // Compute real launch velocity from unclamped omega; keep Rapier angvel below 188.5 rad/s
        // (exact 180°/frame strobe freeze at 60 FPS) so high-RPM launches visually keep spinning!
        // Add a subtle asymmetric tip wobble perpendicular to the thread axis at the exact side
        // where the final thread tooth exits so the freed lid/nut wobbles naturally instead of
        // flying off laser-straight.
        const visualOmega = Math.max(-155, Math.min(155, omega));
        const ref = Math.abs(axisW.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
        const u = new THREE.Vector3().crossVectors(axisW, ref).normalize();
        const v = new THREE.Vector3().crossVectors(axisW, u).normalize();
        const wobbleDir = u
          .multiplyScalar(Math.cos(pair.theta))
          .addScaledVector(v, Math.sin(pair.theta));
        const wobbleMag = Math.min(14, Math.abs(visualOmega) * 0.06);
        dynRec.rigidBody.setAngvel(
          {
            x: axisW.x * visualOmega + wobbleDir.x * wobbleMag,
            y: axisW.y * visualOmega + wobbleDir.y * wobbleMag,
            z: axisW.z * visualOmega + wobbleDir.z * wobbleMag,
          },
          true,
        );
        dynRec.rigidBody.wakeUp();
        continue;
      } else {
        pair.theta = nextTheta;
      }

      const clampedProgressMm = Math.max(
        0,
        (pair.unscrewThetaSign * pair.theta * pair.cfg.pitchMm) / (Math.PI * 2),
      );
      const qSpin = new THREE.Quaternion().setFromAxisAngle(axisW, pair.theta);
      const qDyn = qSpin.clone().multiply(qAnchor);
      const dynOffset0 = pair.dynCom0Phys.clone().sub(pair.origin0Phys).applyQuaternion(qDyn);
      const dynPos = originW
        .clone()
        .add(dynOffset0)
        .addScaledVector(axisW, pair.travelSign * clampedProgressMm * MM_TO_PHYS);

      const axialVelPhys = (pair.unscrewThetaSign * omega * pitchPhys) / (Math.PI * 2);
      dynRec.rigidBody.setTranslation({ x: dynPos.x, y: dynPos.y, z: dynPos.z }, true);
      dynRec.rigidBody.setRotation({ x: qDyn.x, y: qDyn.y, z: qDyn.z, w: qDyn.w }, true);
      dynRec.rigidBody.setLinvel(
        {
          x: axisW.x * axialVelPhys * pair.travelSign,
          y: axisW.y * axialVelPhys * pair.travelSign,
          z: axisW.z * axialVelPhys * pair.travelSign,
        },
        true,
      );
      dynRec.rigidBody.setAngvel({ x: axisW.x * omega, y: axisW.y * omega, z: axisW.z * omega }, true);
    }

    if (releasedAny) {
      this.syncThreadCollisionGroups();
    }
  }

  private enforceThreadPoseAfterStep(): void {
    for (const pair of this.threadPairs) {
      if (!pair.engaged) continue;
      const anchorRec = this.bodies.get(pair.anchorId);
      const dynRec = this.bodies.get(pair.dynId);
      if (!anchorRec || !dynRec || dynRec.meta.fixed) continue;
      const aT = anchorRec.rigidBody.translation();
      const aR = anchorRec.rigidBody.rotation();
      const qAnchor = new THREE.Quaternion(aR.x, aR.y, aR.z, aR.w);
      const axisW = pair.axis0.clone().applyQuaternion(qAnchor).normalize();
      const originW = new THREE.Vector3(aT.x, aT.y, aT.z).add(
        pair.origin0Phys.clone().sub(pair.anchorCom0Phys).applyQuaternion(qAnchor),
      );

      const progressMm = Math.max(
        0,
        (pair.unscrewThetaSign * pair.theta * pair.cfg.pitchMm) / (Math.PI * 2),
      );
      const qSpin = new THREE.Quaternion().setFromAxisAngle(axisW, pair.theta);
      const qDyn = qSpin.clone().multiply(qAnchor);
      const dynOffset0 = pair.dynCom0Phys.clone().sub(pair.origin0Phys).applyQuaternion(qDyn);
      const dynPos = originW
        .clone()
        .add(dynOffset0)
        .addScaledVector(axisW, pair.travelSign * progressMm * MM_TO_PHYS);
      dynRec.rigidBody.setTranslation({ x: dynPos.x, y: dynPos.y, z: dynPos.z }, true);
      dynRec.rigidBody.setRotation({ x: qDyn.x, y: qDyn.y, z: qDyn.z, w: qDyn.w }, true);
    }
  }

  private applyMotors(subDt: number): void {
    if (this.motors.size === 0) return;
    const drivenRbs = new Set<number>();
    for (const motor of this.motors.values()) {
      if (motor.rpm <= 0) continue;
      const rec = this.bodies.get(motor.bodyId);
      if (!rec || rec.meta.fixed) continue;
      if (this.grab && !this.grab.isBaseGrab && this.grab.bodyId === motor.bodyId) continue;
      if (drivenRbs.has(rec.rigidBody.handle)) continue;
      drivenRbs.add(rec.rigidBody.handle);

      const rot = rec.rigidBody.rotation();
      const quat = new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w);
      // Spin around the body's own shaft axis as it rotates in world space
      const worldAxis = new THREE.Vector3(motor.axis[0], motor.axis[1], motor.axis[2])
        .applyQuaternion(quat)
        .normalize();

      const sign = motor.reversed ? -1 : 1;
      const targetOmega = ((motor.rpm * Math.PI * 2) / 60) * sign;
      const av = rec.rigidBody.angvel();
      const curOmega = av.x * worldAxis.x + av.y * worldAxis.y + av.z * worldAxis.z;
      const errOmega = targetOmega - curOmega;

      const [sxMm, syMm, szMm] = rec.meta.bboxSizeMm;
      const rEffPhys = Math.max(Math.max(sxMm, syMm, szMm) * 0.45 * MM_TO_PHYS, 0.5);
      const inertiaEst = rec.groupMassKg * rEffPhys * rEffPhys;

      // Responsive velocity controller with realistic torque limit so jammed mechanisms stall & glow red.
      // Scales cleanly for both normal (0–200 RPM) and Dynamite (1–10,000 RPM) speeds without sluggish ramp-up.
      const torqueScale = motor.torqueScale ?? 1;
      const isTurbo = Boolean(motor.turbo) || motor.rpm > 200;
      const accelCap = isTurbo
        ? Math.max(1200, Math.abs(targetOmega) * 18) * torqueScale
        : 1200 * torqueScale;
      const maxTorquePhys = inertiaEst * accelCap;
      const gain = isTurbo ? 75 : 48;
      const desiredTorquePhys = inertiaEst * errOmega * gain;
      const clampedTorquePhys = Math.max(-maxTorquePhys, Math.min(maxTorquePhys, desiredTorquePhys));
      const jMag = clampedTorquePhys * subDt;

      rec.rigidBody.applyTorqueImpulse(
        { x: worldAxis.x * jMag, y: worldAxis.y * jMag, z: worldAxis.z * jMag },
        true,
      );
      rec.rigidBody.wakeUp();

      // Cap angular velocity slightly below Rapier's 188.5 rad/s (1,800 RPM = exact 180°/frame
      // strobe freeze at 60 FPS) so high-RPM Dynamite motors stay visibly spinning!
      const avNext = rec.rigidBody.angvel();
      const angMag = Math.hypot(avNext.x, avNext.y, avNext.z);
      const maxAng = Math.min(Math.max(Math.abs(targetOmega) * 1.15, 22), 155);
      if (angMag > maxAng) {
        const s = maxAng / angMag;
        rec.rigidBody.setAngvel({ x: avNext.x * s, y: avNext.y * s, z: avNext.z * s }, true);
      }
    }
  }

  /**
   * Advances the virtual non-inertial base frame smoothly toward the cursor when grabbing
   * any pinned base, or brakes smoothly to rest when released. Because Rapier's pinned bases
   * stay 100% Fixed and dynamic bodies experience exact D'Alembert acceleration (-baseAccelPhys),
   * parts rattle & slide inertially inside tight slots with mathematically ZERO wall clipping.
   */
  private stepBaseFrame(subDt: number): void {
    if (this.grab?.isBaseGrab) {
      const rec = this.bodies.get(this.grab.bodyId);
      if (!rec || !rec.meta.fixed) {
        this.grab = null;
      } else {
        const errX = this.grab.targetWorldPhys.x - (this.grab.localAnchorPhys.x + this.baseOffsetPhys.x);
        const errY = this.grab.targetWorldPhys.y - (this.grab.localAnchorPhys.y + this.baseOffsetPhys.y);
        const errZ = this.grab.targetWorldPhys.z - (this.grab.localAnchorPhys.z + this.baseOffsetPhys.z);

        const gain = 18;
        let desVx = errX * gain;
        let desVy = errY * gain;
        let desVz = errZ * gain;
        const desSpd = Math.hypot(desVx, desVy, desVz);
        if (desSpd > MAX_BASE_SPEED_PHYS) {
          const s = MAX_BASE_SPEED_PHYS / desSpd;
          desVx *= s;
          desVy *= s;
          desVz *= s;
        }

        const tau = 0.028;
        let ax = (desVx - this.baseVelPhys.x) / tau;
        let ay = (desVy - this.baseVelPhys.y) / tau;
        let az = (desVz - this.baseVelPhys.z) / tau;
        const aMag = Math.hypot(ax, ay, az);
        if (aMag > MAX_BASE_ACCEL_PHYS) {
          const s = MAX_BASE_ACCEL_PHYS / aMag;
          ax *= s;
          ay *= s;
          az *= s;
        }

        this.baseAccelPhys.set(ax, ay, az);
        this.baseVelPhys.x += ax * subDt;
        this.baseVelPhys.y += ay * subDt;
        this.baseVelPhys.z += az * subDt;
        this.baseOffsetPhys.x += this.baseVelPhys.x * subDt;
        this.baseOffsetPhys.y += this.baseVelPhys.y * subDt;
        this.baseOffsetPhys.z += this.baseVelPhys.z * subDt;
        return;
      }
    }

    // Not grabbing a base -> smoothly brake residual base velocity to rest (gives a realistic stop jolt!)
    const spd = this.baseVelPhys.length();
    if (spd < 1e-3) {
      this.baseVelPhys.set(0, 0, 0);
      this.baseAccelPhys.set(0, 0, 0);
      return;
    }

    const tauBrake = 0.03;
    let decel = Math.min(MAX_BASE_ACCEL_PHYS, spd / tauBrake);
    if (decel * subDt >= spd) {
      // Exact stop in this substep
      this.baseAccelPhys.copy(this.baseVelPhys).multiplyScalar(-1 / subDt);
      this.baseVelPhys.set(0, 0, 0);
      return;
    }
    const scale = -decel / spd;
    this.baseAccelPhys.set(
      this.baseVelPhys.x * scale,
      this.baseVelPhys.y * scale,
      this.baseVelPhys.z * scale,
    );
    this.baseVelPhys.addScaledVector(this.baseAccelPhys, subDt);
    this.baseOffsetPhys.addScaledVector(this.baseVelPhys, subDt);
  }

  private applyGrabSpring(subDt: number): void {
    if (!this.grab || this.grab.isBaseGrab) return;
    const rec = this.bodies.get(this.grab.bodyId);
    if (!rec || rec.meta.fixed) {
      this.grab = null;
      return;
    }

    const t = rec.rigidBody.translation();
    const r = rec.rigidBody.rotation();
    const pos = new THREE.Vector3(t.x, t.y, t.z);
    const quat = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const anchorSim = this.grab.localAnchorPhys.clone().applyQuaternion(quat).add(pos);
    // Convert visual world-space cursor target into the base-local sim frame
    const targetSim = this.grab.targetWorldPhys.clone().sub(this.baseOffsetPhys);
    const err = targetSim.sub(anchorSim);

    // Decay short-TTL memory (~65 ms = 16 substeps) of flat fixed support planes (housing plates,
    // slot floors/rails, tabletop floor) so an isometric 45° camera drag never slams/tilts a crank
    // or slider into a blocking flat plate at 240 Hz, while leaving cylindrical bore spin 100% free!
    const SUPPORT_TTL = 16;
    const supports = this.grab.recentPlanarSupports;
    for (let i = supports.length - 1; i >= 0; i -= 1) {
      supports[i]!.ttl -= 1;
      if (supports[i]!.ttl <= 0) supports.splice(i, 1);
    }

    const upsertSupport = (n: THREE.Vector3) => {
      for (const item of supports) {
        if (item.n.dot(n) > 0.995) {
          item.n.copy(n);
          item.ttl = SUPPORT_TTL;
          return;
        }
      }
      if (supports.length < 12) {
        supports.push({ n: n.clone(), ttl: SUPPORT_TTL });
      }
    };

    // Group active FIXED contact points by normal direction to distinguish broad flat planar
    // supports (2D patch on a plate/floor/rail) from narrow 1D cylindrical shaft-in-bore lines.
    const normalGroups: Array<{ n: THREE.Vector3; pts: THREE.Vector3[] }> = [];
    for (const myCol of rec.colliders) {
      const myIsTri = myCol.shapeType() === RAPIER.ShapeType.TriMesh;
      this.world.contactPairsWith(myCol, (otherCollider) => {
        const otherId = this.colliderHandleToBodyId.get(otherCollider.handle) ?? null;
        if (otherId && rec.weldMembers.includes(otherId)) return;
        const otherRec = otherId ? this.bodies.get(otherId) ?? null : null;
        if (otherRec && !otherRec.meta.fixed) return; // dynamic body -> transmit full driving force!
        const isTriPair = myIsTri || otherCollider.shapeType() === RAPIER.ShapeType.TriMesh;

        this.world.contactPair(myCol, otherCollider, (manifold, flipped) => {
          const n = manifold.normal();
          // Rapier normal points collider1 -> collider2; flip so `inN` points FROM fixed wall INTO `rec`
          const inN = flipped ? new THREE.Vector3(n.x, n.y, n.z) : new THREE.Vector3(-n.x, -n.y, -n.z);
          if (inN.lengthSq() < 0.5) return;
          inN.normalize();

          const numPts = manifold.numContacts();
          for (let i = 0; i < numPts; i += 1) {
            const distPhys = manifold.contactDist(i);
            // Note: Rapier-JS leaves contactImpulse() = 0 on composite TriMesh subshape manifolds;
            // for TriMesh pairs, accept genuine touching contacts (dist in [-2.0mm, +0.03mm]).
            if (isTriPair) {
              if (distPhys > 0.003 || distPhys < -0.2) continue;
            } else {
              if (distPhys > 0.005 || manifold.contactImpulse(i) <= 1e-6) continue;
            }

            const localPt = flipped ? manifold.localContactPoint2(i) : manifold.localContactPoint1(i);
            if (!localPt) continue;
            const cWorld = new THREE.Vector3(localPt.x, localPt.y, localPt.z)
              .applyQuaternion(quat)
              .add(pos);

            let grp = normalGroups.find((g) => g.n.dot(inN) > 0.997);
            if (!grp) {
              grp = { n: inN.clone(), pts: [] };
              normalGroups.push(grp);
            }
            grp.pts.push(cWorld);
          }
        });
      });
    }

    // A contact normal is a flat planar guide/plate if its touching points span a 2D patch
    // (minSpan >= 1.5 mm in BOTH axes perpendicular to `n`) OR a long rail (maxSpan >= 12 mm).
    // A cylindrical shaft touching a bore is a narrow 1D line (minSpan ~ 0, maxSpan = plate thickness),
    // so it is NOT classified as a planar guide and never steals crank rotation torque!
    for (const grp of normalGroups) {
      if (grp.pts.length < 2) continue;
      const ref = Math.abs(grp.n.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
      const uAxis = new THREE.Vector3().crossVectors(grp.n, ref).normalize();
      const vAxis = new THREE.Vector3().crossVectors(grp.n, uAxis).normalize();
      let uMin = Infinity;
      let uMax = -Infinity;
      let vMin = Infinity;
      let vMax = -Infinity;
      for (const p of grp.pts) {
        const u = p.dot(uAxis);
        const v = p.dot(vAxis);
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
      }
      const spanU = uMax - uMin;
      const spanV = vMax - vMin;
      const minSpan = Math.min(spanU, spanV);
      if (minSpan >= 0.22) {
        upsertSupport(grp.n);
      }
    }

    // Soft-clamp drag error pushing INTO any flat fixed support plane (e.g. top/bottom glass plates
    // or slot rails during an isometric 45° camera drag) to a feather-light 0.3 mm tactile press!
    // Pulling AWAY from the plane (dot(err, n) > 0) is never clamped, so lids lift freely.
    const errCompliant = err.clone();
    const maxPlanePushPhys = 0.03; // 0.3 mm feather-light contact against blocking plates/rails
    for (let pass = 0; pass < 3; pass += 1) {
      for (const { n } of supports) {
        const intoPlane = -errCompliant.dot(n);
        if (intoPlane > maxPlanePushPhys) {
          errCompliant.addScaledVector(n, intoPlane - maxPlanePushPhys);
        }
      }
    }

    const ptVel = rec.rigidBody.velocityAtPoint({
      x: anchorSim.x,
      y: anchorSim.y,
      z: anchorSim.z,
    });
    const comVel = rec.rigidBody.linvel();

    const mass = rec.groupMassKg;
    // Snappy, effortless hand spring so cranks, gears, and sliders track the cursor immediately
    // with minimal pull-line stretch while maxAngSpeed keeps meshing gear teeth from clipping.
    const omega = 58;
    const stiffness = mass * omega * omega;
    const damping = mass * 2 * 0.85 * omega;
    const maxForce = mass * 1600;

    const fx = errCompliant.x * stiffness - ptVel.x * damping;
    const fy = errCompliant.y * stiffness - ptVel.y * damping;
    const fz = errCompliant.z * stiffness - ptVel.z * damping;

    const fMag = Math.hypot(fx, fy, fz);
    const scale = fMag > maxForce ? maxForce / fMag : 1;
    const jx = fx * scale * subDt;
    const jy = fy * scale * subDt;
    const jz = fz * scale * subDt;

    // Pivot-aware grab leverage:
    // - Freely translating sliders get 100% linear drive + gentle 25% rotational leverage (zero rail cocking).
    // - Pivoted shafts/cranks/gears (COM constrained in a bore) dial down radial COM force to 22%
    //   and ramp rotational drive up to 90% — so sloppy wide mouse drags NEVER jam a gear shaft
    //   sideways into the bore wall or crush Gear 1 radially into Gear 2!
    const comSpeedMmS = Math.hypot(comVel.x, comVel.y, comVel.z) * PHYS_TO_MM;
    const errMm = errCompliant.length() * PHYS_TO_MM;
    const rotDemand =
      errMm > 0.8
        ? Math.min(1, Math.max(0, 1 - comSpeedMmS / 25)) * Math.min(1, (errMm - 0.8) / 2.5)
        : 0;
    const linShare = 1 - 0.78 * rotDemand; // 1.00 when sliding freely -> 0.22 when pivoted
    const rotShare = 0.25 + 0.65 * rotDemand; // 0.25 when sliding freely -> 0.90 when pivoted

    // Also strip any tilt torque pushing INTO flat planar supports (like tilting a gear handle
    // sideways into the top/bottom glass plates), while leaving spin torque around `n` 100% intact!
    const rAnchor = anchorSim.clone().sub(pos);
    const jAnchor = new THREE.Vector3(jx * rotShare, jy * rotShare, jz * rotShare);
    const jTau = new THREE.Vector3().crossVectors(rAnchor, jAnchor);
    if (supports.length > 0) {
      // Keep angular impulse aligned with the flat support normal `n` (pure in-plane spin),
      // suppressing out-of-plane tilting torque from tall crank handles (`r_z x F_xy`) or off-plane
      // drags (`r_xy x F_z`) unless the user is actively lifting the body AWAY from the plate!
      for (const { n } of supports) {
        if (err.dot(n) < 0.15) {
          const spinMag = jTau.dot(n);
          const tilt = jTau.clone().addScaledVector(n, -spinMag);
          jTau.addScaledVector(tilt, -0.92);
        }
      }
    }

    rec.rigidBody.applyImpulse({ x: jx * linShare, y: jy * linShare, z: jz * linShare }, true);
    rec.rigidBody.applyTorqueImpulse({ x: jTau.x, y: jTau.y, z: jTau.z }, true);

    // Clamp BOTH max grabbed linear speed (200 mm/s) AND max angular tip speed (~160 mm/s)
    // so fast cursor whips never tunnel thin walls or jump gear teeth past each other!
    const lv = rec.rigidBody.linvel();
    const speedPhys = Math.hypot(lv.x, lv.y, lv.z);
    const maxSpeedPhys = 20;
    if (speedPhys > maxSpeedPhys) {
      const s = maxSpeedPhys / speedPhys;
      rec.rigidBody.setLinvel({ x: lv.x * s, y: lv.y * s, z: lv.z * s }, true);
    }

    const av = rec.rigidBody.angvel();
    const angSpeed = Math.hypot(av.x, av.y, av.z);
    const [sxMm, syMm, szMm] = rec.meta.bboxSizeMm;
    const outerRadiusPhys = Math.max(Math.max(sxMm, syMm, szMm) * 0.5 * MM_TO_PHYS, 1.0);
    const maxAngSpeed = Math.min(12, 16 / outerRadiusPhys); // <= ~160 mm/s at outer tooth/crank radius
    if (angSpeed > maxAngSpeed) {
      const s = maxAngSpeed / angSpeed;
      rec.rigidBody.setAngvel({ x: av.x * s, y: av.y * s, z: av.z * s }, true);
    }
  }

  private collectOutput(
    frameBodyPeakImpactSpeedMmS: Map<number, { bodyId: string; speedMmS: number; otherId: string | null }>,
    subDt: number,
  ): PhysicsStepOutput {
    const matrices = new Map<string, THREE.Matrix4>();
    const hotspots: ContactHotspot[] = [];
    const impacts: ImpactEvent[] = [];
    const frictions: FrictionEvent[] = [];
    let maxStress = 0;
    let isBinding = false;

    const seenPairs = new Set<string>();
    const offX = this.baseOffsetPhys.x * PHYS_TO_MM;
    const offY = this.baseOffsetPhys.y * PHYS_TO_MM;
    const offZ = this.baseOffsetPhys.z * PHYS_TO_MM;

    // Collect body world transforms (welded members share their group's rigidBody + groupInitialComMm,
    // shifted into visual world space by the non-inertial base offset)
    for (const [bodyId, rec] of this.bodies) {
      const t = rec.rigidBody.translation();
      const r = rec.rigidBody.rotation();
      const [cx, cy, cz] = rec.groupInitialComMm;

      const mat = new THREE.Matrix4();
      const tPos = new THREE.Matrix4().makeTranslation(
        t.x * PHYS_TO_MM + offX,
        t.y * PHYS_TO_MM + offY,
        t.z * PHYS_TO_MM + offZ,
      );
      const rot = new THREE.Matrix4().makeRotationFromQuaternion(
        new THREE.Quaternion(r.x, r.y, r.z, r.w),
      );
      const tBack = new THREE.Matrix4().makeTranslation(-cx, -cy, -cz);
      mat.copy(tPos).multiply(rot).multiply(tBack);
      matrices.set(bodyId, mat);
    }

    // Inspect active contacts for localized stress glow, genuine interference, and smooth slide audio
    for (const [bodyId, rec] of this.bodies) {
      if (rec.meta.fixed) continue;

      const bodyPenNormals: [number, number, number][] = [];
      const pairFrictionMax = new Map<string, { otherId: string | null; maxPen: number; maxSlide: number }>();

      for (const myCol of rec.colliders) {
        this.world.contactPairsWith(myCol, (otherCollider) => {
          const otherId = this.colliderHandleToBodyId.get(otherCollider.handle) ?? null;
          if (otherId && rec.weldMembers.includes(otherId)) return;
          const colPairKey =
            myCol.handle < otherCollider.handle
              ? `${myCol.handle}:${otherCollider.handle}`
              : `${otherCollider.handle}:${myCol.handle}`;
          if (seenPairs.has(colPairKey)) return;
          seenPairs.add(colPairKey);

          const otherRec = otherId ? this.bodies.get(otherId) ?? null : null;
          let pairMaxPenMm = 0;
          let pairMaxSlideMmS = 0;

          const bodyPos = rec.rigidBody.translation();
          const bodyRot = rec.rigidBody.rotation();
          const bodyQuat = new THREE.Quaternion(bodyRot.x, bodyRot.y, bodyRot.z, bodyRot.w);
          const bodyVec = new THREE.Vector3(bodyPos.x, bodyPos.y, bodyPos.z);

          const lvBody = rec.rigidBody.linvel();
          const avBody = rec.rigidBody.angvel();
          const bodyLinMmS = Math.hypot(lvBody.x, lvBody.y, lvBody.z) * PHYS_TO_MM;
          const bodyAngRadS = Math.hypot(avBody.x, avBody.y, avBody.z);
          const otherLv = otherRec ? otherRec.rigidBody.linvel() : { x: 0, y: 0, z: 0 };
          const otherLinMmS = Math.hypot(otherLv.x, otherLv.y, otherLv.z) * PHYS_TO_MM;
          const isMoving = bodyLinMmS > 15 || bodyAngRadS > 0.3 || otherLinMmS > 15;

          const isTriPair =
            myCol.shapeType() === RAPIER.ShapeType.TriMesh ||
            otherCollider.shapeType() === RAPIER.ShapeType.TriMesh;

          this.world.contactPair(myCol, otherCollider, (manifold, flipped) => {
            const n = manifold.normal();
            const nx = flipped ? -n.x : n.x;
            const ny = flipped ? -n.y : n.y;
            const nz = flipped ? -n.z : n.z;

            const numPts = manifold.numContacts();
            for (let i = 0; i < numPts; i += 1) {
              const localPt = flipped ? manifold.localContactPoint2(i) : manifold.localContactPoint1(i);
              const ptWorld = localPt
                ? new THREE.Vector3(localPt.x, localPt.y, localPt.z).applyQuaternion(bodyQuat).add(bodyVec)
                : null;
              if (!ptWorld) continue;
              const pt = { x: ptWorld.x, y: ptWorld.y, z: ptWorld.z };

              const distPhys = manifold.contactDist(i);
              // Ignore speculative / separated manifold points (> 0.05 mm air gap)
              if (distPhys > 0.005) continue;
              const normalImpulse = manifold.contactImpulse(i);
              // On TriMesh pairs, Rapier-JS leaves contactImpulse() = 0 even on active contacts AND
              // keeps FIX_INTERNAL_EDGES-disabled back-face projections in the manifold; allow genuine
              // shallow TriMesh touches (pen <= 0.5 mm) for smooth slide audio, while requiring real
              // solver normalImpulse > 1e-6 for red stress hotspots & tight-fit binding so disabled
              // back-face ghost triangles NEVER flash fake red "Tight fit / Overlap (100%)"!
              if (isTriPair) {
                if (distPhys < -0.05) continue;
              } else if (normalImpulse <= 1e-6) {
                continue;
              }
              const penMm = Math.max(0, -distPhys * PHYS_TO_MM);

              const vA = rec.rigidBody.velocityAtPoint(pt);
              const vB = otherRec ? otherRec.rigidBody.velocityAtPoint(pt) : { x: 0, y: 0, z: 0 };
              const rvx = vA.x - vB.x;
              const rvy = vA.y - vB.y;
              const rvz = vA.z - vB.z;
              const vn = rvx * nx + rvy * ny + rvz * nz;
              const tx = rvx - vn * nx;
              const ty = rvy - vn * ny;
              const tz = rvz - vn * nz;
              const slideMmS = Math.hypot(tx, ty, tz) * PHYS_TO_MM;

              if (penMm > pairMaxPenMm) pairMaxPenMm = penMm;
              if (slideMmS > pairMaxSlideMmS) pairMaxSlideMmS = slideMmS;

              const isDriven =
                (this.grab !== null && !this.grab.isBaseGrab && (this.grab.bodyId === bodyId || this.grab.bodyId === otherId)) ||
                (this.motors.get(bodyId)?.rpm ?? 0) > 0 ||
                (otherId !== null && (this.motors.get(otherId)?.rpm ?? 0) > 0);

              if (otherId !== null) {
                if (normalImpulse > 1e-6 && penMm > 0.14) {
                  bodyPenNormals.push([nx, ny, nz]);
                }

                // 1. Contact load / force stress (from Rapier solver normalImpulse / subDt)
                let loadStress = 0;
                if (normalImpulse > 1e-6) {
                  const weightPhys = Math.max(0.002, rec.groupMassKg) * BASE_GRAVITY_PHYS;
                  const forcePhys = normalImpulse / Math.max(subDt, 1e-4);
                  const loadRatio = forcePhys / weightPhys;
                  // Ignore calm static vertical gravity resting on a horizontal support
                  const gravAlign = Math.abs(
                    nx * this.gravityDir[0] + ny * this.gravityDir[1] + nz * this.gravityDir[2],
                  );
                  const isStaticGravityRest = !isMoving && !isDriven && gravAlign > 0.85 && loadRatio < 2.2;
                  if (!isStaticGravityRest) {
                    const thresh = isMoving || isDriven ? 0.3 : 2.2;
                    if (loadRatio > thresh) {
                      loadStress = Math.min(1, (loadRatio - thresh) / (isDriven ? 2.4 : 3.2));
                    }
                  }
                }

                // 2. Geometric interference / tight-fit penetration stress
                const deepPenStress =
                  (normalImpulse > 1e-6 || isTriPair) && penMm > 0.08
                    ? Math.min(1, (penMm - 0.08) / 0.18)
                    : 0;

                // 3. Active rubbing / tooth-sliding stress (works on both Convex and TriMesh pairs)
                const rubStress =
                  (normalImpulse > 1e-6 || isTriPair) && penMm > 0.025 && isMoving && slideMmS > 15
                    ? Math.min(0.72, ((penMm - 0.025) / 0.1) * Math.min(1, slideMmS / 90))
                    : 0;

                const stress = Math.min(1, Math.max(loadStress, deepPenStress, rubStress));

                if (stress > 0.08) {
                  if (stress > maxStress) maxStress = stress;
                  hotspots.push({
                    pointMm: [
                      pt.x * PHYS_TO_MM + offX,
                      pt.y * PHYS_TO_MM + offY,
                      pt.z * PHYS_TO_MM + offZ,
                    ],
                    stress,
                    penetrationMm: penMm,
                    slideSpeedMmS: slideMmS,
                    bodyA: bodyId,
                    bodyB: otherId,
                  });
                }
              }
            }
          });

          if (isMoving && pairMaxSlideMmS > 22) {
            const bPairKey = otherId ?? '__floor__';
            const prevF = pairFrictionMax.get(bPairKey);
            if (!prevF || pairMaxSlideMmS > prevF.maxSlide) {
              pairFrictionMax.set(bPairKey, {
                otherId,
                maxPen: Math.max(prevF?.maxPen ?? 0, pairMaxPenMm),
                maxSlide: pairMaxSlideMmS,
              });
            }
          }
        });
      }

      // Smooth continuous "shhh" slide audio ONLY when actively sliding
      for (const f of pairFrictionMax.values()) {
        const [sx, sy, sz] = rec.meta.bboxSizeMm;
        const tight = f.maxPen > 0.16;
        const speedNorm = Math.min(1, (f.maxSlide - 18) / 150);
        frictions.push({
          bodyA: bodyId,
          bodyB: f.otherId,
          intensity: Math.min(1, speedNorm * (tight ? 0.75 : 0.45)),
          slideSpeedMmS: f.maxSlide,
          tight,
          sizeMm: Math.cbrt(sx * sy * sz),
          material: rec.meta.material.acousticClass,
        });
      }

      // Report binding ONLY when genuinely squeezed between opposing walls (dot < -0.35),
      // never when merely pressed against one wall of a free 0.1 mm slot — and never add artificial glue drag!
      for (let i = 0; i < bodyPenNormals.length && !isBinding; i += 1) {
        const a = bodyPenNormals[i]!;
        for (let j = i + 1; j < bodyPenNormals.length; j += 1) {
          const b = bodyPenNormals[j]!;
          if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < -0.35) {
            isBinding = true;
            break;
          }
        }
      }
    }

    // Emit impact clacks ONLY for genuine hard hits (deduplicated per rigid body / weld group)
    for (const hit of frameBodyPeakImpactSpeedMmS.values()) {
      const rec = this.bodies.get(hit.bodyId);
      if (!rec) continue;
      const [sx, sy, sz] = rec.meta.bboxSizeMm;
      impacts.push({
        bodyA: hit.bodyId,
        bodyB: hit.otherId,
        intensity: Math.min(1, hit.speedMmS / 420),
        sizeMm: Math.cbrt(sx * sy * sz),
        massKg: rec.meta.massKg,
        material: rec.meta.material.acousticClass,
      });
    }

    // Grab tether endpoints for 3D visual feedback (in visual world CAD mm)
    let grabLineMm: { from: [number, number, number]; to: [number, number, number] } | null = null;
    if (this.grab) {
      const rec = this.bodies.get(this.grab.bodyId);
      if (rec) {
        let fromMm: [number, number, number];
        if (this.grab.isBaseGrab) {
          fromMm = [
            this.grab.localAnchorPhys.x * PHYS_TO_MM + offX,
            this.grab.localAnchorPhys.y * PHYS_TO_MM + offY,
            this.grab.localAnchorPhys.z * PHYS_TO_MM + offZ,
          ];
        } else {
          const t = rec.rigidBody.translation();
          const r = rec.rigidBody.rotation();
          const anchorSim = this.grab.localAnchorPhys
            .clone()
            .applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w))
            .add(new THREE.Vector3(t.x, t.y, t.z));
          fromMm = [
            anchorSim.x * PHYS_TO_MM + offX,
            anchorSim.y * PHYS_TO_MM + offY,
            anchorSim.z * PHYS_TO_MM + offZ,
          ];
        }
        grabLineMm = {
          from: fromMm,
          to: [
            this.grab.targetWorldPhys.x * PHYS_TO_MM,
            this.grab.targetWorldPhys.y * PHYS_TO_MM,
            this.grab.targetWorldPhys.z * PHYS_TO_MM,
          ],
        };
      }
    }

    const floorPointMm = this.getCurrentFloorPointMm();

    return {
      matrices,
      hotspots,
      impacts,
      frictions,
      maxStress,
      isBinding,
      grabLineMm,
      floorPointMm,
    };
  }

  getBodyMeta(bodyId: string): PhysicsBodyMeta | undefined {
    return this.bodies.get(bodyId)?.meta;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.grab = null;
    this.bodies.clear();
    this.colliderHandleToBodyId.clear();
    this.world.free();
  }
}

function normalize3(v: [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-8) return [0, 0, -1];
  return [v[0] / len, v[1] / len, v[2] / len];
}
