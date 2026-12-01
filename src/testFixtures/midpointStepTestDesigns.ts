/**
 * A stair for the "Run test in viewport" menu.
 *
 * The step riser is centered on the long base and constrained to that base's
 * midpoint, then the profile is extruded.
 *
 *   (0,80) ---------- (60,80)
 *   |                  |
 *   |                  | tall wall
 *   |                  |
 *   |                  (60,30) -------- (120,30)
 *   |                                    |
 *   (0,0) ------------------------------ (120,0)
 *                  long base
 *
 * The midpoint stays until it is deleted. Dragging the tall wall leaves that
 * wall centered on the base, and the rest of the stair stays put. Dragging the
 * base keeps the wall centered and the base still moves. Making the wall taller
 * keeps the midpoint. Pulling the wall face on the solid drops the midpoint and
 * moves only that face. The foot stays above the base: a midpoint here means
 * "stay centered", because putting the foot on the base would flatten the riser.
 */
import '../core/commands/coreCommands';
import '../sketch/commands';
import '../solid/extrude';
import { globalCommandRegistry } from '../core/commands/registry';
import { serializeGcad } from '../core/document/format';
import { createNewDocument, type DocumentModel } from '../core/document/types';
import { documentLoops, interiorPoint, type SketchLoop } from '../sketch/loops';
import { ensureSketchSolver } from '../sketch/solver';

export interface MidpointStepTestMeta {
  id: string;
  label: string;
  description: string;
}

export const MIDPOINT_STEP_TESTS: MidpointStepTestMeta[] = [
  {
    id: 'midpoint-step-wall',
    label: 'Midpoint step wall',
    description:
      'The midpoint stays until you delete it. Drag the tall wall and it stays centered. Drag the base and the wall stays centered on it. Pull the wall face on the solid to drop the midpoint and move that face.',
  },
];

const SKETCH_ID = 'sk_step';

function run(doc: DocumentModel, type: string, params: Record<string, unknown>): DocumentModel {
  return globalCommandRegistry.execute(doc, { type, version: 1, params, meta: { source: 'test' } });
}

function section(loop: SketchLoop): Record<string, unknown> {
  return {
    sketch: loop.sketchId,
    lines: loop.lineIds,
    plane: loop.plane,
    ...(loop.placement ? { placement: loop.placement } : {}),
    at: interiorPoint(loop),
  };
}

function line(
  doc: DocumentModel,
  id: string,
  start: [number, number],
  length: number,
  angleDeg: number,
  constraints: { id: string; kind: string; refs: string[] }[],
): DocumentModel {
  return run(doc, 'sketch.addLine', {
    id,
    sketch: SKETCH_ID,
    plane: 'xy',
    start,
    length: `${length} mm`,
    angle: `${angleDeg} deg`,
    constraints: constraints.map((constraint) => ({ ...constraint, inferred: true })),
  });
}

function buildMidpointStepWall(): DocumentModel {
  let doc = createNewDocument('Midpoint step wall');
  doc = run(doc, 'sketch.create', { id: SKETCH_ID, name: 'Step', plane: 'xy' });
  doc = line(doc, 'ln_base', [0, 0], 120, 0, [
    { id: 'con_base_h', kind: 'horizontal', refs: ['ln_base'] },
  ]);
  doc = line(doc, 'ln_right', [120, 0], 30, 90, [
    { id: 'con_right_v', kind: 'vertical', refs: ['ln_right'] },
    { id: 'con_base_right', kind: 'coincident', refs: ['ln_base_p2', 'ln_right_p1'] },
  ]);
  doc = line(doc, 'ln_tread', [120, 30], 60, 180, [
    { id: 'con_tread_h', kind: 'horizontal', refs: ['ln_tread'] },
    { id: 'con_right_tread', kind: 'coincident', refs: ['ln_right_p2', 'ln_tread_p1'] },
  ]);
  doc = line(doc, 'ln_wall', [60, 30], 50, 90, [
    { id: 'con_wall_v', kind: 'vertical', refs: ['ln_wall'] },
    { id: 'con_tread_wall', kind: 'coincident', refs: ['ln_tread_p2', 'ln_wall_p1'] },
  ]);
  doc = line(doc, 'ln_top', [60, 80], 60, 180, [
    { id: 'con_top_h', kind: 'horizontal', refs: ['ln_top'] },
    { id: 'con_wall_top', kind: 'coincident', refs: ['ln_wall_p2', 'ln_top_p1'] },
  ]);
  doc = line(doc, 'ln_left', [0, 80], 80, -90, [
    { id: 'con_left_v', kind: 'vertical', refs: ['ln_left'] },
    { id: 'con_top_left', kind: 'coincident', refs: ['ln_top_p2', 'ln_left_p1'] },
    { id: 'con_left_base', kind: 'coincident', refs: ['ln_left_p2', 'ln_base_p1'] },
  ]);
  doc = run(doc, 'sketch.addConstraint', {
    sketch: SKETCH_ID,
    id: 'con_wall_mid',
    kind: 'midpoint',
    refs: ['ln_wall_p1', 'ln_base'],
  });
  const loops = documentLoops(doc).filter((loop) => loop.sketchId === SKETCH_ID);
  const loop = loops[0];
  if (!loop) throw new Error('Test design: the step sketch has no closed region.');
  return run(doc, 'solid.extrude', {
    id: 'feat_step',
    name: 'Extrude',
    profiles: [section(loop)],
    distance: '30',
    span: 'one',
    operation: 'new',
    body: 'body_step',
  });
}

const BUILDERS: Record<string, () => DocumentModel> = {
  'midpoint-step-wall': buildMidpointStepWall,
};

export function buildMidpointStepDocument(id: string): DocumentModel {
  const build = BUILDERS[id];
  if (!build) throw new Error(`Unknown midpoint step test: ${id}`);
  return build();
}

/** The design as .gcad text. Step mode stops on the sketch, before the extrude. */
export async function loadMidpointStepJson(id: string, stepByStep = false): Promise<string> {
  await ensureSketchSolver();
  const doc = buildMidpointStepDocument(id);
  if (stepByStep) {
    const at = doc.features.findIndex((feature) => feature.type === 'solid.extrude');
    doc.rollbackIndex = at >= 0 ? at : null;
  }
  return serializeGcad(doc);
}
