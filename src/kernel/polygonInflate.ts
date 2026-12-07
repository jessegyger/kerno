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
