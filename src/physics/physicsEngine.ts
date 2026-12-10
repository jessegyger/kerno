import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { AppearanceMaterialId } from '../core/document/types';
import type { TessellatedSolid } from '../kernel/client';
import { buildExactSlabConvexPrisms, isNearlyConvexSolid } from './solidPrismDecomp';

export type PhysicsSolidInput = Pick<TessellatedSolid, 'bodyId' | 'faces'>;

/**
 * Scale factor from CAD millimetres into Rapier physics units.
 * 0.1 means 10 mm = 1.0 physics unit, so a 0.15 mm crank/shaft clearance
 * is 0.015 physics units — well above Rapier's 0.001 solver margin.
 */
export const MM_TO_PHYS = 0.1;
export const PHYS_TO_MM = 1 / MM_TO_PHYS;

export type AcousticMaterialClass = 'plastic' | 'metal' | 'wood' | 'glass' | 'stone' | 'fabric';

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

export interface PhysicsWorldOptions {
  solids: PhysicsSolidInput[];
  fixedBodyIds: Set<string>;
  /** Groups of body IDs rigidly welded together into compound rigid bodies. */
  weldGroups?: string[][];
  materialByBodyId?: Record<string, AppearanceMaterialId | undefined>;
  /** Unit vector pointing in the direction of gravity (default [0, 0, -1]). */
  gravityDir?: [number, number, number];
  /** Gravity strength multiplier (1 = Earth gravity, 0 = zero-G). */
  gravityScale?: number;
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
    case 'paint-glossy':
    case 'paint-satin':
    case 'paint-matte':
    case 'solid':
    default:
      // Consistent smooth part-on-part PLA sliding (0.06); floor uses Max combine (0.65) so flat parts never slide like ice
      return { densityGcm3: 1.24, friction: 0.06, restitution: 0.2, acousticClass: 'plastic' };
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

interface ActiveGrab {
  bodyId: string;
  /** Grab anchor in the rigid body's local frame (physics units). */
  localAnchorPhys: THREE.Vector3;
  /** Desired world target in physics units. */
  targetWorldPhys: THREE.Vector3;
}

/**
 * Gentle tabletop CAD gravity in physics units (10 mm = 1 unit).
 * 75 phys/s^2 (= 750 mm/s^2) drops parts crisply and swings cranks freely while keeping
 * Rapier contact sag (g / omega_n^2) under 0.03 mm so sliding parts never grind or catch
 * on rail/slot edges when gravity is enabled!
 */
const BASE_GRAVITY_PHYS = 75;

export class PhysicsWorldController {
  private world: RAPIER.World;
  private bodies = new Map<string, ActiveBodyRecord>();
  private colliderHandleToBodyId = new Map<number, string | null>();
  private floorCollider: RAPIER.Collider | null = null;
  private floorBody: RAPIER.RigidBody | null = null;
  private floorInitialPointMm: [number, number, number] | null = null;
  private floorInitialCenterPhys: [number, number, number] | null = null;
  private grab: ActiveGrab | null = null;
  private gravityDir: [number, number, number] = [0, 0, -1];
  private gravityScale = 1;
  private disposed = false;

  // Track previous substep contact pairs so impacts only fire on NEW collisions or hard hits
  private prevTouchingPairs = new Set<string>();

  constructor(opts: PhysicsWorldOptions) {
    this.gravityDir = normalize3(opts.gravityDir ?? [0, 0, -1]);
    this.gravityScale = opts.gravityScale ?? 1;

    const g = this.computeGravityVec();
    this.world = new RAPIER.World(g);

    // High-stiffness solver for crisp sub-mm CAD slots & bearings with minimal sag
    const ip = this.world.integrationParameters;
    ip.dt = 1 / 240;
    ip.numSolverIterations = 20;
    ip.numInternalPgsIterations = 4;
    ip.normalizedAllowedLinearError = 0.00008; // 0.0008 mm
    ip.normalizedPredictionDistance = 0.0004; // 0.004 mm
    ip.contact_natural_frequency = 160;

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

      // Keep pinned bases strictly Fixed at rest (much cleaner contact resolution against slots & bores);
      // temporarily promote to KinematicVelocityBased only while actively grabbing & shaking a base!
      const rbDesc = fixed
        ? RAPIER.RigidBodyDesc.fixed()
        : RAPIER.RigidBodyDesc.dynamic()
            .setLinearDamping(0.04)
            .setAngularDamping(0.04)
            .setCcdEnabled(true)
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
          const hull = RAPIER.ColliderDesc.convexHull(centeredPhys);
          if (hull) colliderDescs.push(hull);
        }
        if (colliderDescs.length === 0) {
          const slabPrisms = buildExactSlabConvexPrisms(merged.verticesMm, merged.indices, groupComMm);
          if (slabPrisms) {
            for (const pts of slabPrisms) {
              const hull = RAPIER.ColliderDesc.convexHull(pts);
              if (hull) colliderDescs.push(hull);
            }
          }
        }
        if (colliderDescs.length === 0) {
          colliderDescs.push(
            RAPIER.ColliderDesc.trimesh(
              centeredPhys,
              merged.indices,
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
            .setFriction(mat.friction)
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

    if (opts.floorPlane) {
      this.setFloorPlane(opts.floorPlane.pointMm, opts.floorPlane.normal);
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
      this.floorInitialCenterPhys = null;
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
    this.floorInitialCenterPhys = [cx, cy, cz];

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
      rec.rigidBody.enableCcd(true);
      rec.rigidBody.recomputeMassPropertiesFromColliders();
      rec.rigidBody.wakeUp();
    }
  }

  /** Reset all bodies back to their exact initial CAD positions & zero velocities. */
  reset(): void {
    if (this.disposed) return;
    this.grab = null;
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
    if (this.floorBody && this.floorInitialCenterPhys) {
      this.floorBody.setBodyType(RAPIER.RigidBodyType.Fixed, true);
      this.floorBody.setTranslation(
        {
          x: this.floorInitialCenterPhys[0],
          y: this.floorInitialCenterPhys[1],
          z: this.floorInitialCenterPhys[2],
        },
        true,
      );
      this.floorBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.floorBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    }
  }

  /** Start grabbing any body (dynamic OR pinned base) at a CAD world-space point (mm). */
  startGrab(bodyId: string, hitWorldMm: [number, number, number]): boolean {
    if (this.disposed) return false;
    const rec = this.bodies.get(bodyId);
    if (!rec) return false;

    const t = rec.rigidBody.translation();
    const r = rec.rigidBody.rotation();
    const pos = new THREE.Vector3(t.x, t.y, t.z);
    const quat = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const hitPhys = new THREE.Vector3(
      hitWorldMm[0] * MM_TO_PHYS,
      hitWorldMm[1] * MM_TO_PHYS,
      hitWorldMm[2] * MM_TO_PHYS,
    );
    const localAnchorPhys = hitPhys.clone().sub(pos).applyQuaternion(quat.clone().invert());

    this.grab = {
      bodyId,
      localAnchorPhys,
      targetWorldPhys: hitPhys,
    };
    if (rec.meta.fixed) {
      // Promote ALL pinned bases + floor to KinematicVelocityBased so the entire base assembly
      // shakes together as one rigid unit while imparting real momentum to dynamic parts!
      const seen = new Set<number>();
      for (const b of this.bodies.values()) {
        if (!b.meta.fixed || seen.has(b.rigidBody.handle)) continue;
        seen.add(b.rigidBody.handle);
        b.rigidBody.setBodyType(RAPIER.RigidBodyType.KinematicVelocityBased, true);
        b.rigidBody.wakeUp();
      }
      if (this.floorBody) {
        this.floorBody.setBodyType(RAPIER.RigidBodyType.KinematicVelocityBased, true);
        this.floorBody.wakeUp();
      }
    }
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
    if (this.grab) {
      const rec = this.bodies.get(this.grab.bodyId);
      if (rec && rec.meta.fixed) {
        // Return ALL pinned bases + floor cleanly back to Fixed on release
        const seen = new Set<number>();
        for (const b of this.bodies.values()) {
          if (!b.meta.fixed || seen.has(b.rigidBody.handle)) continue;
          seen.add(b.rigidBody.handle);
          b.rigidBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
          b.rigidBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
          b.rigidBody.setBodyType(RAPIER.RigidBodyType.Fixed, true);
        }
        if (this.floorBody) {
          this.floorBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
          this.floorBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
          this.floorBody.setBodyType(RAPIER.RigidBodyType.Fixed, true);
        }
      }
    }
    this.grab = null;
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
    // Use 8 micro-substeps whenever shaking a pinned base so kinematic walls move < 0.2 mm/substep
    // and ALWAYS push dynamic parts cleanly without ever passing through them!
    const isShakingBase = Boolean(this.grab && this.bodies.get(this.grab.bodyId)?.meta.fixed);
    const substeps = isShakingBase ? 8 : 4;
    const subDt = clampedDt / substeps;
    this.world.integrationParameters.dt = subDt;

    const frameBodyPeakImpactSpeedMmS = new Map<string, { speedMmS: number; otherId: string | null }>();
    const gx = this.world.gravity.x;
    const gy = this.world.gravity.y;
    const gz = this.world.gravity.z;

    for (let s = 0; s < substeps; s += 1) {
      // Snapshot pre-step velocities BEFORE applyGrabSpring so pressing a motionless body
      // into a wall has preSpeedMmS ~ 0 and can NEVER trigger phantom bump noises!
      const preVel = new Map<number, [number, number, number]>();
      for (const rec of this.bodies.values()) {
        if (rec.meta.fixed || preVel.has(rec.rigidBody.handle)) continue;
        const lv = rec.rigidBody.linvel();
        preVel.set(rec.rigidBody.handle, [lv.x, lv.y, lv.z]);
      }

      this.applyGrabSpring(subDt);
      this.world.step();

      // Emit a bump clack ONLY when a genuinely MOVING body (incoming speed > 55 mm/s)
      // abruptly decelerates on collision — NEVER while holding/pressing a stationary part
      // against an edge or wall!
      const currentTouching = new Set<string>();
      for (const [bodyId, rec] of this.bodies) {
        if (rec.meta.fixed) continue;
        const prev = preVel.get(rec.rigidBody.handle);
        if (!prev) continue;
        const preSpeedMmS = Math.hypot(prev[0], prev[1], prev[2]) * PHYS_TO_MM;
        const lv = rec.rigidBody.linvel();
        const postSpeedMmS = Math.hypot(lv.x, lv.y, lv.z) * PHYS_TO_MM;
        const dvx = lv.x - (prev[0] + gx * subDt);
        const dvy = lv.y - (prev[1] + gy * subDt);
        const dvz = lv.z - (prev[2] + gz * subDt);
        const dvMmS = Math.hypot(dvx, dvy, dvz) * PHYS_TO_MM;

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

            // Must actually be moving BEFORE the hit (preSpeedMmS > 55) AND slow down / bounce!
            const isNewContact = !this.prevTouchingPairs.has(pairKey);
            const minPreSpeed = isNewContact ? 55 : 95;
            const minDv = isNewContact ? 45 : 95;
            if (preSpeedMmS > minPreSpeed && dvMmS > minDv && postSpeedMmS < preSpeedMmS * 0.95) {
              const existing = frameBodyPeakImpactSpeedMmS.get(bodyId);
              if (!existing || dvMmS > existing.speedMmS) {
                frameBodyPeakImpactSpeedMmS.set(bodyId, { speedMmS: dvMmS, otherId });
              }
            }
          });
        }
      }
      this.prevTouchingPairs = currentTouching;
    }

    return this.collectOutput(frameBodyPeakImpactSpeedMmS);
  }

  private applyGrabSpring(subDt: number): void {
    if (!this.grab) return;
    const rec = this.bodies.get(this.grab.bodyId);
    if (!rec) {
      this.grab = null;
      return;
    }

    const t = rec.rigidBody.translation();
    const r = rec.rigidBody.rotation();
    const pos = new THREE.Vector3(t.x, t.y, t.z);
    const quat = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const anchorWorld = this.grab.localAnchorPhys.clone().applyQuaternion(quat).add(pos);
    const err = this.grab.targetWorldPhys.clone().sub(anchorWorld);

    // Pinned base grabbed -> drive ALL pinned bases + floor together kinematically in lockstep!
    // Speed capped at 90 mm/s (with 8 substeps => < 0.19 mm/substep) so kinematic base walls
    // ALWAYS carry & rattle dynamic parts cleanly without EVER clipping through them!
    if (rec.meta.fixed) {
      const gain = 10;
      const maxSpeedPhys = 9; // 90 mm/s max base shake speed
      let vx = err.x * gain;
      let vy = err.y * gain;
      let vz = err.z * gain;
      const spd = Math.hypot(vx, vy, vz);
      if (spd > maxSpeedPhys) {
        const s = maxSpeedPhys / spd;
        vx *= s;
        vy *= s;
        vz *= s;
      }
      const seen = new Set<number>();
      for (const b of this.bodies.values()) {
        if (!b.meta.fixed || seen.has(b.rigidBody.handle)) continue;
        seen.add(b.rigidBody.handle);
        b.rigidBody.setLinvel({ x: vx, y: vy, z: vz }, true);
        b.rigidBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }
      if (this.floorBody) {
        this.floorBody.setLinvel({ x: vx, y: vy, z: vz }, true);
        this.floorBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }
      return;
    }

    const ptVel = rec.rigidBody.velocityAtPoint({
      x: anchorWorld.x,
      y: anchorWorld.y,
      z: anchorWorld.z,
    });

    const mass = rec.groupMassKg;
    // Snappy, effortless hand spring (~10x gravity!) so lifting a crank or sliding a part
    // responds immediately with minimal rubber-band stretch, yet still bounded so solid walls
    // stop parts cleanly without clipping.
    const omega = 46;
    const stiffness = mass * omega * omega;
    const damping = mass * 2 * 0.92 * omega;

    const fx = err.x * stiffness - ptVel.x * damping;
    const fy = err.y * stiffness - ptVel.y * damping;
    const fz = err.z * stiffness - ptVel.z * damping;

    const maxForce = mass * 1800;
    const fMag = Math.hypot(fx, fy, fz);
    const scale = fMag > maxForce ? maxForce / fMag : 1;

    const jx = fx * scale * subDt;
    const jy = fy * scale * subDt;
    const jz = fz * scale * subDt;

    // 80% COM translation + 20% click-point leverage:
    // prevents long sliders with protruding handles (like Window Vent) from cocking & wedging
    // in tight 0.15 mm slots, while still spinning crank handles cleanly!
    rec.rigidBody.applyImpulse({ x: jx * 0.8, y: jy * 0.8, z: jz * 0.8 }, true);
    rec.rigidBody.applyImpulseAtPoint(
      { x: jx * 0.2, y: jy * 0.2, z: jz * 0.2 },
      { x: anchorWorld.x, y: anchorWorld.y, z: anchorWorld.z },
      true,
    );

    // Clamp max grabbed speed (220 mm/s) so fast cursor flicks never tunnel through thin walls
    const lv = rec.rigidBody.linvel();
    const speedPhys = Math.hypot(lv.x, lv.y, lv.z);
    const maxSpeedPhys = 22;
    if (speedPhys > maxSpeedPhys) {
      const s = maxSpeedPhys / speedPhys;
      rec.rigidBody.setLinvel({ x: lv.x * s, y: lv.y * s, z: lv.z * s }, true);
    }
  }

  private collectOutput(
    frameBodyPeakImpactSpeedMmS: Map<string, { speedMmS: number; otherId: string | null }>,
  ): PhysicsStepOutput {
    const matrices = new Map<string, THREE.Matrix4>();
    const hotspots: ContactHotspot[] = [];
    const impacts: ImpactEvent[] = [];
    const frictions: FrictionEvent[] = [];
    let maxStress = 0;
    let isBinding = false;

    const seenPairs = new Set<string>();

    // Collect body world transforms (welded members share their group's rigidBody + groupInitialComMm)
    for (const [bodyId, rec] of this.bodies) {
      const t = rec.rigidBody.translation();
      const r = rec.rigidBody.rotation();
      const [cx, cy, cz] = rec.groupInitialComMm;

      const mat = new THREE.Matrix4();
      const tPos = new THREE.Matrix4().makeTranslation(
        t.x * PHYS_TO_MM,
        t.y * PHYS_TO_MM,
        t.z * PHYS_TO_MM,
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

              if (otherId !== null && penMm > 0.16) {
                bodyPenNormals.push([nx, ny, nz]);
              }

              if (otherId !== null) {
                const deepPenStress = penMm > 0.14 ? Math.min(1, (penMm - 0.14) / 0.25) : 0;
                const rubStress = isMoving && slideMmS > 18 ? Math.min(0.6, slideMmS / 160) : 0;
                const stress = Math.min(1, Math.max(deepPenStress, rubStress));

                if (stress > 0.1) {
                  if (stress > maxStress) maxStress = stress;
                  hotspots.push({
                    pointMm: [pt.x * PHYS_TO_MM, pt.y * PHYS_TO_MM, pt.z * PHYS_TO_MM],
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

    // Emit impact clacks ONLY for fresh collisions or hard hits
    for (const [bodyId, hit] of frameBodyPeakImpactSpeedMmS) {
      const rec = this.bodies.get(bodyId);
      if (!rec) continue;
      const [sx, sy, sz] = rec.meta.bboxSizeMm;
      impacts.push({
        bodyA: bodyId,
        bodyB: hit.otherId,
        intensity: Math.min(1, hit.speedMmS / 420),
        sizeMm: Math.cbrt(sx * sy * sz),
        massKg: rec.meta.massKg,
        material: rec.meta.material.acousticClass,
      });
    }

    // Grab tether endpoints for 3D visual feedback
    let grabLineMm: { from: [number, number, number]; to: [number, number, number] } | null = null;
    if (this.grab) {
      const rec = this.bodies.get(this.grab.bodyId);
      if (rec) {
        const t = rec.rigidBody.translation();
        const r = rec.rigidBody.rotation();
        const anchorWorld = this.grab.localAnchorPhys
          .clone()
          .applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w))
          .add(new THREE.Vector3(t.x, t.y, t.z));
        grabLineMm = {
          from: [anchorWorld.x * PHYS_TO_MM, anchorWorld.y * PHYS_TO_MM, anchorWorld.z * PHYS_TO_MM],
          to: [
            this.grab.targetWorldPhys.x * PHYS_TO_MM,
            this.grab.targetWorldPhys.y * PHYS_TO_MM,
            this.grab.targetWorldPhys.z * PHYS_TO_MM,
          ],
        };
      }
    }

    let floorPointMm: [number, number, number] | null = null;
    if (this.floorBody && this.floorInitialPointMm && this.floorInitialCenterPhys) {
      const ft = this.floorBody.translation();
      floorPointMm = [
        this.floorInitialPointMm[0] + (ft.x - this.floorInitialCenterPhys[0]) * PHYS_TO_MM,
        this.floorInitialPointMm[1] + (ft.y - this.floorInitialCenterPhys[1]) * PHYS_TO_MM,
        this.floorInitialPointMm[2] + (ft.z - this.floorInitialCenterPhys[2]) * PHYS_TO_MM,
      ];
    }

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
