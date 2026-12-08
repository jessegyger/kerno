/**
 * Regression test generated from Fusion design "EV Mic Clip" (steps 0..12).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertBrepGolden } from '../brepSignature';
import { FusionWalkerSession } from '../walkerEngine';

describe('Fusion regression: ev-mic-clip-full', () => {
  it('walks all steps without errors', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/ev-mic-clip-full.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.solids.length).toBeGreaterThanOrEqual(1);

    // Ensure Step 11 (Fillet2) stays strictly flush with Step 10 (Fillet1)'s R=24.5 mm
    // cylindrical slope, reaches full R=3 mm width on the side edges, AND stays flush
    // with the inner C-clip spline floor (Y <= 15.20 at Z=3.75).
    const solid = session.getSolids()[0]!;
    let minCylDist = Infinity;
    let maxZOnSideFillet = -Infinity;
    let maxTopYOnFillet = -Infinity;
    let hasCornerWrap = false;
    for (const f of solid.faces) {
      let fMinX = Infinity, fMaxY = -Infinity, fMinZ = Infinity, fMaxZ = -Infinity;
      for (let i = 0; i < f.positions.length; i += 3) {
        const x = f.positions[i]!;
        const y = f.positions[i + 1]!;
        const z = f.positions[i + 2]!;
        if (x < fMinX) fMinX = x;
        if (y > fMaxY) fMaxY = y;
        if (z < fMinZ) fMinZ = z;
        if (z > fMaxZ) fMaxZ = z;
        if (x < 12.74 && y > 0.5 && y < 12.7 && z > 7.55) {
          const d = Math.hypot(y - 0.504755, z - 32.0);
          if (d < minCylDist) minCylDist = d;
          if (z > maxZOnSideFillet) maxZOnSideFillet = z;
        }
        if (x < 12.74 && y > 13.0 && z > 7.6) {
          hasCornerWrap = true;
        }
        if (x < 12.74 && y > maxTopYOnFillet) {
          maxTopYOnFillet = y;
        }
      }
    }
    expect(minCylDist).toBeGreaterThanOrEqual(24.4);
    expect(maxZOnSideFillet).toBeGreaterThanOrEqual(10.0);
    expect(maxTopYOnFillet).toBeGreaterThan(14.5);
    expect(maxTopYOnFillet).toBeLessThanOrEqual(15.25);
    expect(hasCornerWrap).toBe(true);
    assertBrepGolden(
      session.getSolids(),
      new URL('../__fixtures__/ev-mic-clip-full.golden.json', import.meta.url),
    );
  }, 120_000);
});
