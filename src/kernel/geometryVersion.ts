/**
 * The geometry stamp written into B-Rep checkpoints, and the list of geometry changes it is
 * compared against.
 *
 * A checkpoint is reused by recipe hash alone, so it does not notice that the kernel or
 * Kerno's own evaluation changed. The stamp records both. When a design opens from a
 * checkpoint with an older stamp, the changes listed below since that stamp are checked
 * against the feature types the design uses. Only a change that touches one of them asks
 * for a rebuild; the model still opens instantly from the checkpoint either way.
 */
import smlibPackage from '@classcad/smlibwasm/package.json';
import type { CheckpointGeometryStamp, StoredCheckpointStamp } from '../core/io/brepCheckpoint';
import type { DocumentModel } from '../core/document/types';

/**
 * Bump when a change in Kerno (an evaluator in `src/solid/`, `src/sketch/`, or
 * `src/kernel/`) changes the geometry an existing design rebuilds to, without a Kernos
 * version bump, and add a `GEOMETRY_CHANGES` entry with the new epoch.
 */
export const GEOMETRY_EPOCH = 22;

/** One release that changes the geometry some designs rebuild to. */
export interface GeometryChange {
  /** Kernos version that introduced the change (a tarball bump). */
  kernos?: string;
  /** Kerno geometry epoch that introduced the change (a Kerno-side evaluator fix). */
  epoch?: number;
  /**
   * Feature types whose result can differ (`solid.chamfer`, `sketch`, ...). `all` for a
   * change to something every design goes through (Booleans, extrude, tessellation of
   * B-Reps). An empty list records a release with no geometry change.
   */
  features: readonly string[] | 'all';
  /** Shown in the rebuild button's tooltip. Plain words, e.g. "Chamfer corners". */
  note: string;
}

/**
 * Every geometry-affecting release, newest last. Each Kernos version Kerno ships needs an
 * entry (`geometryVersion.test.ts` fails otherwise), even with `features: []`, so a bump
 * always says what it changes. Older entries are not needed: checkpoints from before stamps
 * existed are always flagged once.
 */
export const GEOMETRY_CHANGES: readonly GeometryChange[] = [
  { kernos: '0.6.79', features: ['solid.chamfer'], note: 'Chamfer corners and walls' },
  { epoch: 2, features: ['solid.thread'], note: '3D-print threads, mating pairs, and shank clearance' },
  { epoch: 3, features: ['solid.thread'], note: 'Straight-flank thread cutter and clean end overlaps' },
  { epoch: 4, features: ['solid.extrude'], note: 'Clean curved-wall sector cuts without slivers' },
  { kernos: '0.6.80', features: [], note: 'Concave fillets through tangent-pinched flush side walls' },
  { epoch: 5, features: ['solid.fillet', 'solid.chamfer'], note: 'Curved-edge and curved-face vertex fillets and chamfers' },
  { epoch: 6, features: ['solid.extrude'], note: 'Push/Pull past vanishing protrusions, curved-wall cuts, and large sketch arcs' },
  { epoch: 7, features: ['solid.extrude', 'solid.removeFaces', 'solid.mirror', 'solid.fillet', 'solid.chamfer'], note: 'Feature mirror, concave-filleted shelf pulls, curved-lip removal, coaxial merging, and analytic cylinder-plane fillets/chamfers' },
  { kernos: '0.6.81', features: ['solid.fillet', 'solid.chamfer'], note: 'Concave fillets and chamfers continue smoothly across cutout walls and ceilings' },
  { kernos: '0.6.95', features: ['solid.fillet'], note: 'Two-distance asymmetric fillets across all profile modes, smooth unimodal Custom Weight & Skew curves, and overhang-safe convex circular fillets' },
  { epoch: 8, features: ['solid.extrude'], note: 'Keep unselected interior voids hollow on point-touching profiles and preserve smooth arcs where circles intersect' },
  { kernos: '0.6.96', features: [], note: 'Faster Forge multi-edge fillets and chamfers' },
  { epoch: 9, features: ['solid.revolve', 'solid.loft'], note: 'Join touching bodies cleanly in Revolve and Loft' },
  { epoch: 10, features: ['solid.extrude', 'solid.combine'], note: 'Avoid 1 µm phantom skins when shifting flush cut tools' },
  { kernos: '0.6.97', features: [], note: 'Faster live-drag Forge preview volume checks' },
  { kernos: '0.6.98', features: ['solid.fillet'], note: 'Stop convex circular hole fillets clear of perpendicular concave walls' },
  { epoch: 11, features: ['solid.revolve', 'solid.fillet'], note: 'Fix tangent 360° cut revolves and add lofted rolling-ball fillet fallback for curved planar-face edges' },
  { epoch: 12, features: ['solid.extrude', 'solid.fillet', 'solid.chamfer'], note: 'Fix filleted boss and flange Push/Pull (convex-hull cap, hole preservation, flush concave trim) and warn-skip missing fillet/chamfer edges' },
  { epoch: 13, features: ['solid.fillet', 'solid.offsetFaces'], note: 'Add angled/cylindrical/concave-cap concave fillets, convex corner rollover caps, concave-cylinder arc fillets, and concave-fillet Push/Pull extensions' },
  { epoch: 14, features: ['solid.extrude'], note: 'Preserve neighboring bosses and fillets on downward Push/Pull cuts and keep downstream fillet previews fast' },
  { epoch: 15, features: ['solid.box', 'solid.cylinder', 'solid.sphere', 'solid.torus', 'solid.pipe', 'solid.coil', 'plugin.feature'], note: 'Avoid flush-face slivers on primitive and plugin Cut operations' },
  { epoch: 16, features: ['solid.box', 'solid.cylinder', 'solid.sphere', 'solid.torus', 'solid.pipe', 'solid.coil', 'plugin.feature'], note: 'Merge split coplanar and coaxial faces cleanly on primitive and plugin Join operations' },
  { epoch: 17, features: ['solid.box', 'solid.cylinder', 'solid.sphere', 'solid.torus', 'solid.pipe', 'solid.coil', 'plugin.feature'], note: 'Merge Float32-snapped coplanar faces and keep face-placed primitives anchored to the clicked face' },
  { epoch: 18, features: ['solid.box', 'solid.cylinder', 'solid.sphere', 'solid.torus', 'solid.pipe', 'solid.coil', 'plugin.feature'], note: 'Heal sub-micron Float32 coplanar split faces cleanly via trim-and-lift' },
  { epoch: 19, features: ['solid.sweep', 'plugin.feature'], note: 'Align closed single-spline sweep paths to profile plane and simplify dense tessellated spline edges' },
  { epoch: 20, features: ['solid.loft', 'plugin.feature'], note: 'Align loft sections by full-perimeter arc-length direction to eliminate initial twist' },
  { epoch: 21, features: ['solid.extrude', 'solid.fillet'], note: 'Join extrusions cleanly into the body they touch and fix large circular hole fillets rolling into outer rounds' },
  { epoch: 22, features: ['solid.loft'], note: 'Connect matching-edge-count loft profiles (e.g. rectangle to rectangle) cleanly corner-to-corner without diagonal slivers' },
];

/** Installed Kernos (`@classcad/smlibwasm`) version, e.g. `0.6.79`. */
export const KERNOS_PACKAGE_VERSION: string =
  typeof (smlibPackage as { version?: unknown }).version === 'string'
    ? (smlibPackage as { version: string }).version
    : 'unknown';

export function currentGeometryStamp(): CheckpointGeometryStamp {
  return { kernosVersion: KERNOS_PACKAGE_VERSION, geometryEpoch: GEOMETRY_EPOCH };
}

/** Compares dotted versions numerically (`0.6.10` > `0.6.9`). Suffixes after `-` are ignored. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => v.split('-')[0].split('.').map((p) => Number.parseInt(p, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export interface GeometryStaleness {
  stale: boolean;
  /** Why, for the tooltip. Empty when not stale. */
  reasons: string[];
}

/**
 * Whether a checkpoint built under `stored` can differ from what the running kernel builds
 * for `featureTypes`. A checkpoint without a stamp (made before stamps existed) or from a
 * newer kernel than the running one is always stale.
 */
export function geometryStaleness(
  stored: StoredCheckpointStamp,
  featureTypes: ReadonlySet<string>,
  current: CheckpointGeometryStamp = currentGeometryStamp(),
  changes: readonly GeometryChange[] = GEOMETRY_CHANGES,
): GeometryStaleness {
  if (stored.kernosVersion === null || stored.geometryEpoch === null) {
    return { stale: true, reasons: ['Built before geometry versions were tracked'] };
  }
  if (
    compareVersions(stored.kernosVersion, current.kernosVersion) > 0 ||
    stored.geometryEpoch > current.geometryEpoch
  ) {
    return { stale: true, reasons: [`Built with a newer Kerno (Kernos ${stored.kernosVersion})`] };
  }
  const reasons: string[] = [];
  for (const change of changes) {
    const newerKernos =
      change.kernos !== undefined &&
      compareVersions(change.kernos, stored.kernosVersion) > 0 &&
      compareVersions(change.kernos, current.kernosVersion) <= 0;
    const newerEpoch =
      change.epoch !== undefined &&
      change.epoch > stored.geometryEpoch &&
      change.epoch <= current.geometryEpoch;
    if (!newerKernos && !newerEpoch) continue;
    const touches =
      change.features === 'all' || change.features.some((type) => featureTypes.has(type));
    if (touches && !reasons.includes(change.note)) reasons.push(change.note);
  }
  return { stale: reasons.length > 0, reasons };
}

/** Feature types a design evaluates (suppressed features left out). */
export function documentFeatureTypes(doc: DocumentModel): Set<string> {
  const types = new Set<string>();
  for (const feature of doc.features) {
    if (feature && !feature.suppressed) types.add(feature.type);
  }
  return types;
}
