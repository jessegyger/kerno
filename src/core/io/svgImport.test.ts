import { describe, expect, it } from 'vitest';
import {
  analyzeSvgPolylines,
  deletePolylineSegment,
  deletePolylineSegmentsBatch,
  sampleCatmullRomCurve,
  simplifySvgDocument,
  weldOpenPolylines,
} from './svgImport';

describe('svgImport & simplification', () => {
  it('parses physical mm dimensions, transforms, rects, circles, and cubic paths with Y-up conversion', () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="20mm" viewBox="0 0 40 20">
        <g transform="translate(5, 2)">
          <rect x="0" y="0" width="10" height="8" />
        </g>
        <circle cx="30" cy="10" r="5" />
      </svg>
    `;
    const res = simplifySvgDocument(svg, { detail: 95 });
    expect(res.closedLoopCount).toBe(2);
    expect(res.openPathCount).toBe(0);
    expect(res.paths[0].points).toHaveLength(4);
    expect(res.widthMm).toBeGreaterThan(25);
    expect(res.heightMm).toBeGreaterThan(9);

    // Lower detail significantly reduces circle segment count while preserving closure
    const coarse = simplifySvgDocument(svg, { detail: 20 });
    expect(coarse.closedLoopCount).toBe(2);
    expect(coarse.simplifiedSegmentCount).toBeLessThan(res.originalSegmentCount);
    expect(coarse.simplifiedSvg).toContain('<svg');
    expect(coarse.simplifiedSvg).toContain('<path');
  });

  it('parses SVG arcs with concatenated flags and keeps simplified SVG valid', () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="50mm" height="50mm" viewBox="0 0 50 50">
        <path d="M10,25 A15,15 0 0140,25 A15,15 0 0110,25 Z" />
      </svg>
    `;
    const fine = simplifySvgDocument(svg, { detail: 100 });
    const coarse = simplifySvgDocument(svg, { detail: 15 });
    expect(fine.closedLoopCount).toBe(1);
    expect(coarse.closedLoopCount).toBe(1);
    expect(coarse.simplifiedSegmentCount).toBeLessThan(fine.originalSegmentCount);
    // Re-parsing the generated simplified SVG should work cleanly
    const roundTrip = simplifySvgDocument(coarse.simplifiedSvg, { detail: 100 });
    expect(roundTrip.closedLoopCount).toBe(1);
  });

  it('closes nearly closed paths when closeGapMm is set and filters specks with minSizeMm', () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="100mm" viewBox="0 0 100 100">
        <path d="M 10 10 L 50 10 L 50 50 L 10 50 L 10 10.02" />
        <rect x="80" y="80" width="0.4" height="0.4" />
      </svg>
    `;
    const res = simplifySvgDocument(svg, { detail: 90, closeGapMm: 0.05, minSizeMm: 1 });
    expect(res.closedLoopCount).toBe(1);
    expect(res.openPathCount).toBe(0);
    expect(res.paths).toHaveLength(1);
  });

  it('supports deleting a segment, welding added lines/curves back into a closed loop, and analyzing stats', () => {
    const square = [
      {
        closed: true,
        points: [
          [0, 0] as [number, number],
          [20, 0] as [number, number],
          [20, 20] as [number, number],
          [0, 20] as [number, number],
        ],
      },
    ];
    // Delete segment 1 (right edge [20,0]->[20,20]) -> opens loop cleanly
    const opened = deletePolylineSegment(square, 0, 1);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.closed).toBe(false);
    expect(analyzeSvgPolylines(opened, 20, 20).openPathCount).toBe(1);

    // Bridge gap with a Catmull-Rom curve from [20,20] to [20,0] and weld -> closed loop again!
    const curvePts = sampleCatmullRomCurve(
      [
        [20, 20],
        [25, 10],
        [20, 0],
      ],
      6,
      false,
    );
    const welded = weldOpenPolylines([...opened, { closed: false, points: curvePts }], 0.01);
    const stats = analyzeSvgPolylines(welded, 25, 20);
    expect(stats.closedLoopCount).toBe(1);
    expect(stats.openPathCount).toBe(0);
  });

  it('prunes duplicate vertices and leaves zero stray nodes when deleting lines', () => {
    const dupTri = [
      {
        closed: true,
        points: [
          [0, 0] as [number, number],
          [10, 0] as [number, number],
          [0, 0] as [number, number],
        ],
      },
    ];
    // Deleting [0,0]->[10,0] leaves only the valid [10,0]->[0,0] edge, not a [0,0]->[0,0] point
    const afterOne = deletePolylineSegment(dupTri, 0, 0);
    expect(afterOne).toHaveLength(1);
    expect(afterOne[0]!.points).toHaveLength(2);
    // Deleting the last remaining segment leaves zero polylines and zero nodes
    const afterTwo = deletePolylineSegment(afterOne, 0, 0);
    expect(afterTwo).toHaveLength(0);
  });

  it('batch-deletes multiple selected segments cleanly via marquee', () => {
    const square = [
      {
        closed: true,
        points: [
          [0, 0] as [number, number],
          [20, 0] as [number, number],
          [20, 20] as [number, number],
          [0, 20] as [number, number],
        ],
      },
    ];
    // Delete top [20,20]->[0,20] (seg 2) and bottom [0,0]->[20,0] (seg 0) -> leaves 2 separate vertical edges
    const remaining = deletePolylineSegmentsBatch(square, [
      { pathIndex: 0, segIndex: 0 },
      { pathIndex: 0, segIndex: 2 },
    ]);
    expect(remaining).toHaveLength(2);
    expect(remaining[0]!.points).toHaveLength(2);
    expect(remaining[1]!.points).toHaveLength(2);
  });
});
