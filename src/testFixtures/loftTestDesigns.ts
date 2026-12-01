/**
 * Loft designs for the "Run test in viewport" menu and for the regression suite.
 *
 * Each design is built here, in code, from the same commands the UI and the AI send:
 * offset planes, sketches on them, then one `solid.loft`. Reading a builder is the
 * quickest way to see how a loft is driven. The suite regenerates every design and
 * checks it, so a later change that breaks a loft breaks a test.
 */
import '../core/commands/coreCommands';
import '../sketch/commands';
import '../construction/planes';
import '../solid/extrude';
import '../solid/loft';
import { globalCommandRegistry } from '../core/commands/registry';
import { serializeGcad } from '../core/document/format';
import { createNewDocument, type DocumentModel } from '../core/document/types';
import { documentLoops, interiorPoint, type SketchLoop } from '../sketch/loops';
import { placementOnFace, type SketchPlacement } from '../sketch/placement';
import type { LoftInput, LoftSectionInput } from '../solid/loft';

export interface LoftTestMeta {
  id: string;
  label: string;
  description: string;
  /** Faces the finished loft body should have, for the suite. */
  expectFaces?: number;
}

export const LOFT_TESTS: LoftTestMeta[] = [
  {
    id: 'loft-square-circle',
    label: 'Loft: Square → Circle',
    description: 'Two profiles on XY and an offset plane, smooth, free ends',
    expectFaces: 6,
  },
  {
    id: 'loft-vase',
    label: 'Loft: 3-Profile Vase',
    description: 'Circles r20 / r10 / r18 lofted smoothly through all three',
    expectFaces: 3,
  },
  {
    id: 'loft-ruled',
    label: 'Loft: Ruled Transition',
    description: 'Square / circle / small square with straight spans between them',
  },
  {
    id: 'loft-direction',
    label: 'Loft: Direction Ends',
    description: 'Leaves and arrives square to each profile (Start + End = Direction)',
    expectFaces: 6,
  },
  {
    id: 'loft-closed-ring',
    label: 'Loft: Closed Ring',
    description: 'Four circles around Z, Closed on: runs back to the first profile',
    expectFaces: 1,
  },
  {
    id: 'loft-tangent-can',
    label: 'Loft: Tangent From Body Face',
    description: 'Neck from a cylinder top face, Tangent (G1) to the wall, joined',
  },
  {
    id: 'loft-hollow',
    label: 'Loft: Hollow (Profiles With Holes)',
    description: 'Square with hole → circle with hole makes a hollow solid',
  },
  {
    id: 'loft-cut',
    label: 'Loft: Cut Through a Block',
    description: 'Circle → small square loft cut through an extruded block',
  },
];

type Vec3 = [number, number, number];

function run(doc: DocumentModel, type: string, params: Record<string, unknown>): DocumentModel {
  return globalCommandRegistry.execute(doc, { type, version: 1, params, meta: { source: 'test' } });
}

/** A construction plane parallel to XY, the way the Offset Plane tool makes one. */
function offsetPlane(doc: DocumentModel, id: string, z: number): DocumentModel {
  return run(doc, 'construction.offsetPlane.create', {
    id,
    base: { kind: 'datum', id: 'dat_plane_xy' },
    distance: `${z} mm`,
  });
}

/** An empty sketch on XY, on an offset plane, or on any frame. */
function sketch(
  doc: DocumentModel,
  id: string,
  where: { planeId?: string; z?: number; placement?: SketchPlacement },
): DocumentModel {
  if (where.placement) return run(doc, 'sketch.create', { id, plane: 'xy', placement: where.placement });
  if (!where.planeId) return run(doc, 'sketch.create', { id, plane: 'xy' });
  const { placement } = placementOnFace([0, 0, where.z ?? 0], [0, 0, 1]);
  return run(doc, 'sketch.create', { id, plane: 'xy', planeDatumId: where.planeId, placement });
}

function rect(doc: DocumentModel, id: string, w: number, h: number, where: Parameters<typeof sketch>[2]): DocumentModel {
  const outline = [[[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]];
  if (where.placement) return run(doc, 'sketch.create', { id, plane: 'xy', placement: where.placement, outline });
  if (!where.planeId) return run(doc, 'sketch.create', { id, plane: 'xy', outline });
  const { placement } = placementOnFace([0, 0, where.z ?? 0], [0, 0, 1]);
  return run(doc, 'sketch.create', { id, plane: 'xy', planeDatumId: where.planeId, placement, outline });
}

function circle(doc: DocumentModel, sketchId: string, r: number, center: [number, number] = [0, 0]): DocumentModel {
  return run(doc, 'sketch.addCircle', { sketch: sketchId, plane: 'xy', center, radius: `${r}` });
}

/** The loft section for one region of a sketch: what clicking that region in the viewport picks. */
function profile(doc: DocumentModel, sketchId: string, choose?: (loop: SketchLoop) => boolean): LoftSectionInput {
  const loops = documentLoops(doc).filter((loop) => loop.sketchId === sketchId);
  const loop = (choose ? loops.find(choose) : undefined) ?? loops[0];
  if (!loop) throw new Error(`Test design: ${sketchId} has no closed region.`);
  return {
    kind: 'profile',
    sketch: loop.sketchId,
    lines: loop.lineIds,
    plane: loop.plane,
    ...(loop.placement ? { placement: loop.placement } : {}),
    at: interiorPoint(loop),
  };
}

/** The same region as an extrude profile (extrude has no section kind). */
function extrudeProfile(section: LoftSectionInput): Record<string, unknown> {
  const { kind: _kind, ...rest } = section as Record<string, unknown>;
  return rest;
}

function loft(doc: DocumentModel, id: string, input: LoftInput): DocumentModel {
  return run(doc, 'solid.loft', { id, ...input });
}

const BUILDERS: Record<string, () => DocumentModel> = {
  'loft-square-circle': () => {
    let doc = createNewDocument('Loft: Square → Circle');
    doc = rect(doc, 'sk_square', 40, 40, {});
    doc = offsetPlane(doc, 'pln_top', 50);
    doc = sketch(doc, 'sk_circle', { planeId: 'pln_top', z: 50 });
    doc = circle(doc, 'sk_circle', 12);
    return loft(doc, 'feat_loft', {
      sections: [profile(doc, 'sk_square'), profile(doc, 'sk_circle')],
    });
  },

  'loft-vase': () => {
    let doc = createNewDocument('Loft: 3-Profile Vase');
    doc = sketch(doc, 'sk_base', {});
    doc = circle(doc, 'sk_base', 20);
    doc = offsetPlane(doc, 'pln_waist', 40);
    doc = sketch(doc, 'sk_waist', { planeId: 'pln_waist', z: 40 });
    doc = circle(doc, 'sk_waist', 10);
    doc = offsetPlane(doc, 'pln_lip', 80);
    doc = sketch(doc, 'sk_lip', { planeId: 'pln_lip', z: 80 });
    doc = circle(doc, 'sk_lip', 18);
    return loft(doc, 'feat_loft', {
      sections: [profile(doc, 'sk_base'), profile(doc, 'sk_waist'), profile(doc, 'sk_lip')],
    });
  },

  'loft-ruled': () => {
    let doc = createNewDocument('Loft: Ruled Transition');
    doc = rect(doc, 'sk_a', 40, 40, {});
    doc = offsetPlane(doc, 'pln_b', 30);
    doc = sketch(doc, 'sk_b', { planeId: 'pln_b', z: 30 });
    doc = circle(doc, 'sk_b', 15);
    doc = offsetPlane(doc, 'pln_c', 60);
    doc = rect(doc, 'sk_c', 16, 16, { planeId: 'pln_c', z: 60 });
    return loft(doc, 'feat_loft', {
      sections: [profile(doc, 'sk_a'), profile(doc, 'sk_b'), profile(doc, 'sk_c')],
      transition: 'ruled',
    });
  },

  'loft-direction': () => {
    let doc = createNewDocument('Loft: Direction Ends');
    doc = rect(doc, 'sk_a', 30, 30, {});
    doc = offsetPlane(doc, 'pln_b', 40);
    doc = sketch(doc, 'sk_b', { planeId: 'pln_b', z: 40 });
    doc = circle(doc, 'sk_b', 10);
    return loft(doc, 'feat_loft', {
      sections: [profile(doc, 'sk_a'), profile(doc, 'sk_b')],
      start: 'direction',
      end: 'direction',
    });
  },

  'loft-closed-ring': () => {
    let doc = createNewDocument('Loft: Closed Ring');
    const ids: string[] = [];
    [0, 90, 180, 270].forEach((deg, index) => {
      const a = (deg * Math.PI) / 180;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const placement: SketchPlacement = {
        origin: [30 * c, 30 * s, 0],
        x: [c, s, 0],
        y: [0, 0, 1],
        normal: [s, -c, 0],
      };
      const id = `sk_ring_${index + 1}`;
      doc = sketch(doc, id, { placement });
      doc = circle(doc, id, index % 2 === 0 ? 5 : 8);
      ids.push(id);
    });
    return loft(doc, 'feat_loft', {
      sections: ids.map((id) => profile(doc, id)),
      closed: true,
    });
  },

  'loft-tangent-can': () => {
    let doc = createNewDocument('Loft: Tangent From Body Face');
    doc = sketch(doc, 'sk_can', {});
    doc = circle(doc, 'sk_can', 15);
    doc = run(doc, 'solid.extrude', {
      id: 'feat_can',
      profiles: [extrudeProfile(profile(doc, 'sk_can'))],
      distance: '30',
      span: 'one',
      operation: 'new',
      body: 'body_can',
    });
    doc = offsetPlane(doc, 'pln_neck', 60);
    doc = sketch(doc, 'sk_neck', { planeId: 'pln_neck', z: 60 });
    doc = circle(doc, 'sk_neck', 6);
    const top: Vec3 = [0, 0, 30];
    return loft(doc, 'feat_loft', {
      sections: [
        { kind: 'face', body: 'body_can', face: 'feat_can/xy.cap.end', origin: top, normal: [0, 0, 1] },
        profile(doc, 'sk_neck'),
      ],
      start: 'tangent',
      operation: 'join',
    });
  },

  'loft-hollow': () => {
    let doc = createNewDocument('Loft: Hollow');
    doc = rect(doc, 'sk_a', 40, 40, {});
    doc = circle(doc, 'sk_a', 8);
    doc = offsetPlane(doc, 'pln_b', 50);
    doc = sketch(doc, 'sk_b', { planeId: 'pln_b', z: 50 });
    doc = circle(doc, 'sk_b', 20);
    doc = circle(doc, 'sk_b', 6);
    const ring = (loop: SketchLoop) => loop.holes.length === 1;
    return loft(doc, 'feat_loft', {
      sections: [profile(doc, 'sk_a', ring), profile(doc, 'sk_b', ring)],
    });
  },

  'loft-cut': () => {
    let doc = createNewDocument('Loft: Cut Through a Block');
    doc = rect(doc, 'sk_block', 60, 60, {});
    doc = run(doc, 'solid.extrude', {
      id: 'feat_block',
      profiles: [extrudeProfile(profile(doc, 'sk_block'))],
      distance: '40',
      span: 'one',
      operation: 'new',
      body: 'body_block',
    });
    doc = sketch(doc, 'sk_hole_bottom', { placement: placementOnFace([0, 0, -5], [0, 0, 1]).placement });
    doc = circle(doc, 'sk_hole_bottom', 18);
    doc = offsetPlane(doc, 'pln_hole_top', 45);
    doc = rect(doc, 'sk_hole_top', 10, 10, { planeId: 'pln_hole_top', z: 45 });
    return loft(doc, 'feat_loft', {
      sections: [profile(doc, 'sk_hole_bottom'), profile(doc, 'sk_hole_top')],
      operation: 'cut',
      body: 'body_block',
    });
  },
};

export function buildLoftTestDocument(id: string): DocumentModel {
  const build = BUILDERS[id];
  if (!build) throw new Error(`Unknown loft test: ${id}`);
  return build();
}

/**
 * The design as .gcad text. Step mode stops the marker just before the loft, so the
 * sketches are on screen and one step forward on the timeline builds the loft.
 */
export async function loadLoftTestJson(id: string, stepByStep = false): Promise<string> {
  const doc = buildLoftTestDocument(id);
  if (stepByStep) {
    const at = doc.features.findIndex((feature) => feature.type === 'solid.loft');
    doc.rollbackIndex = at >= 0 ? at : null;
  }
  return serializeGcad(doc);
}
