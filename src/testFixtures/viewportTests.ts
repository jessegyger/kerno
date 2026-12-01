/**
 * Every design the "Run test in viewport" menu can open, grouped by tool.
 * Face-pull designs are stored .gcad files. Loft designs and the midpoint step are built from commands.
 */
import { FACE_PULL_TESTS, loadFacePullTestJson } from './facePullTestDesigns';
import { LOFT_TESTS, loadLoftTestJson } from './loftTestDesigns';
import { MIDPOINT_STEP_TESTS, loadMidpointStepJson } from './midpointStepTestDesigns';

export interface ViewportTest {
  id: string;
  label: string;
  description: string;
  group: string;
  /** Tooltip on the step button: where the timeline marker starts. */
  stepHint: string;
  load: (stepByStep: boolean) => Promise<string>;
}

export const VIEWPORT_TESTS: ViewportTest[] = [
  ...FACE_PULL_TESTS.map((test) => ({
    id: test.id,
    label: test.label,
    description: test.description,
    group: 'Face pull',
    stepHint: 'Open rolled back to Step 1 so you can step forward along the timeline',
    load: (step: boolean) => loadFacePullTestJson(test.id, step),
  })),
  ...LOFT_TESTS.map((test) => ({
    id: test.id,
    label: test.label,
    description: test.description,
    group: 'Loft',
    stepHint: 'Open with the marker just before the loft: profiles on screen, step forward to build it',
    load: (step: boolean) => loadLoftTestJson(test.id, step),
  })),
  ...MIDPOINT_STEP_TESTS.map((test) => ({
    id: test.id,
    label: test.label,
    description: test.description,
    group: 'Sketch',
    stepHint: 'Open the step sketch before the extrude, so the tall wall and the long base are on screen',
    load: (step: boolean) => loadMidpointStepJson(test.id, step),
  })),
];
