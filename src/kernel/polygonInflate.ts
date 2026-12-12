/**
 * Grow or shrink a closed profile by a small distance, so a cutting tool can cross a
 * face it would otherwise sit exactly on.
 *
 * SMLib refuses a boolean where a tool's face lies on a face of the part, or touches a
 * round face tangentially. Fusion accepts both, and imported designs are full of them
 * because Fusion snaps geometry flush. Moving the tool a few hundredths of a millimetre
 * outward turns a flush contact into a crossing one, and 0.05 mm is below anything a
 * person can see or print.
 */
import * as ClipperModule from 'clipper-lib';
import type ClipperLibType from 'clipper-lib';

type Uv = [number, number];

const SCALE = 100_000;

function getClipperLib(): typeof ClipperLibType | null {
  const mod = ClipperModule as unknown as {
    Clipper?: unknown;
    default?: { Clipper?: unknown; default?: { Clipper?: unknown } };
  };
  if (mod?.Clipper) return mod as unknown as typeof ClipperLibType;
  if (mod?.default?.Clipper) return mod.default as unknown as typeof ClipperLibType;
  if (mod?.default?.default?.Clipper) return mod.default.default as unknown as typeof ClipperLibType;
  const g = (globalThis as unknown as { ClipperLib?: typeof ClipperLibType }).ClipperLib;
  if (g?.Clipper) return g;
  return null;
}

/**
 * Positive grows the outline outward, negative shrinks it. Returns the original outline
 * when the offset would collapse it, so a caller never gets an empty profile.
 */
export function inflatePolygon(uv: readonly Uv[], delta: number): Uv[] {
  if (Math.abs(delta) < 1e-9 || uv.length < 3) return uv.map(([x, y]) => [x, y] as Uv);
  const ClipperLib = getClipperLib();
  if (!ClipperLib) return uv.map(([x, y]) => [x, y] as Uv);
  const path = uv.map(([x, y]) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) }));
  const offset = new ClipperLib.ClipperOffset(2, 0.25 * SCALE);
  offset.AddPath(path, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const solution: ClipperLibType.Paths = [];
  offset.Execute(solution, delta * SCALE);
  const best = solution
    .filter((ring) => ring.length >= 3)
    .sort((a, b) => Math.abs(ClipperLib.Clipper.Area(b)) - Math.abs(ClipperLib.Clipper.Area(a)))[0];
  if (!best) return uv.map(([x, y]) => [x, y] as Uv);
  return best.map((point) => [point.X / SCALE, point.Y / SCALE] as Uv);
}

/**
 * Boolean-union multiple coplanar 2D profile loops (with optional holes) into clean,
 * non-overlapping `{ uv, holes }` regions with all shared internal edges dissolved.
 * Used as a fallback when SMLib's 2D `Sketch.fuse` fails or produces a non-manifold solid
 * across many edge-sharing/tangent sketch regions.
 */
export function unionProfiles2D(
  loops: readonly { uv: readonly Uv[]; holes?: readonly (readonly Uv[])[] }[],
): { uv: Uv[]; holes?: Uv[][] }[] | null {
  if (loops.length < 2) return null;
  const ClipperLib = getClipperLib();
  if (!ClipperLib) return null;

  const toPath = (ring: readonly Uv[], wantPositiveArea: boolean): ClipperLibType.Path => {
    const path = ring.map(([x, y]) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) }));
    const area = ClipperLib.Clipper.Area(path);
    if ((wantPositiveArea && area < 0) || (!wantPositiveArea && area > 0)) {
      path.reverse();
    }
    return path;
  };

  const clipper = new ClipperLib.Clipper();
  for (const loop of loops) {
    if (loop.uv.length < 3) continue;
    clipper.AddPath(toPath(loop.uv, true), ClipperLib.PolyType.ptSubject, true);
    if (loop.holes) {
      for (const hole of loop.holes) {
        if (hole.length < 3) continue;
        clipper.AddPath(toPath(hole, false), ClipperLib.PolyType.ptSubject, true);
      }
    }
  }

  const tree = new ClipperLib.PolyTree();
  const ok = clipper.Execute(
    ClipperLib.ClipType.ctUnion,
    tree,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero,
  );
  if (!ok) return null;

  const toUv = (contour: ClipperLibType.Path): Uv[] =>
    contour.map((pt) => [pt.X / SCALE, pt.Y / SCALE] as Uv);

  const out: { uv: Uv[]; holes?: Uv[][] }[] = [];
  const collectOuter = (node: ClipperLibType.PolyNode) => {
    const outer = toUv(node.Contour());
    if (outer.length < 3) return;
    const holes: Uv[][] = [];
    for (const child of node.Childs()) {
      const holeUv = toUv(child.Contour());
      if (holeUv.length >= 3) holes.push(holeUv);
      for (const island of child.Childs()) {
        collectOuter(island);
      }
    }
    out.push(holes.length > 0 ? { uv: outer, holes } : { uv: outer });
  };

  for (const rootChild of tree.Childs()) {
    collectOuter(rootChild);
  }
  return out.length > 0 ? out : null;
}
