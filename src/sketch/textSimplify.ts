import * as ClipperModule from 'clipper-lib';
import type ClipperLibType from 'clipper-lib';

type Uv = [number, number];

const CLIPPER_SCALE = 100_000;

function getClipperLib(): typeof ClipperLibType | null {
  const mod = ClipperModule as unknown as {
    Clipper?: unknown;
    default?: { Clipper?: unknown; default?: { Clipper?: unknown } };
  };
  if (mod?.Clipper) return mod as unknown as typeof ClipperLibType;
  if (mod?.default?.Clipper) return mod.default as unknown as typeof ClipperLibType;
  if (mod?.default?.default?.Clipper) return mod.default.default as unknown as typeof ClipperLibType;
  const g = globalThis as unknown as {
    ClipperLib?: typeof ClipperLibType;
    self?: { ClipperLib?: typeof ClipperLibType };
  };
  if (g.ClipperLib?.Clipper) return g.ClipperLib;
  if (g.self?.ClipperLib?.Clipper) return g.self.ClipperLib;
  return null;
}

/**
 * Resolve self-intersecting and overlapping glyph contours (such as variable-font
 * glyphs in Inter or connected cursive letters) under the OpenType NonZero
 * winding rule into simple, non-self-intersecting outer and hole rings.
 */
export function simplifyTextContours(contours: readonly (readonly Uv[])[]): Uv[][] {
  if (contours.length === 0) return [];
  const ClipperLib = getClipperLib();
  if (!ClipperLib) {
    // Contours were already simplified on the main thread when generated; pass through safely
    // if the CJS clipper-lib shim is unavailable in a worker runtime.
    return contours.map((r) => r.map(([x, y]) => [x, y] as Uv));
  }
  const cpr = new ClipperLib.Clipper();
  cpr.StrictlySimple = true;

  let added = 0;
  for (const ring of contours) {
    if (ring.length < 3) continue;
    const path = ring.map(([x, y]) => ({
      X: Math.round(x * CLIPPER_SCALE),
      Y: Math.round(y * CLIPPER_SCALE),
    }));
    cpr.AddPath(path, ClipperLib.PolyType.ptSubject, true);
    added += 1;
  }
  if (added === 0) return [];

  const solution: ClipperLibType.Paths = [];
  const ok = cpr.Execute(
    ClipperLib.ClipType.ctUnion,
    solution,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero,
  );
  if (!ok) {
    return contours.map((r) => r.map(([x, y]) => [x, y] as Uv));
  }

  const minAreaScaled = 1e-5 * CLIPPER_SCALE * CLIPPER_SCALE;
  const out: Uv[][] = [];
  for (const path of solution) {
    if (path.length < 3) continue;
    if (Math.abs(ClipperLib.Clipper.Area(path)) < minAreaScaled) continue;
    out.push(path.map((pt) => [pt.X / CLIPPER_SCALE, pt.Y / CLIPPER_SCALE] as Uv));
  }
  return out;
}
