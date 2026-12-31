/**
 * Built-in Rectangular Pattern `.js` plugin (`Rectangular Pattern`).
 *
 * Full-parity parametric Rectangular Pattern tool:
 *   - Bodies | Faces tabs (lifted into mobile top bar automatically)
 *   - Single Step 1 (`Select bodies` / `Select faces`)
 *   - Mode: `Distance | Between Points | First Point`
 *   - Axis 1 section:
 *     - Axis selector (`X | Y | Z | Pick` edge/face/sketch line) in Distance & First Point modes
 *     - Step 2 `Pick Axis 1` (2-click start→end pointPair in Between Points / First Point)
 *     - Compact inline `[Qty stepper] [Distance mm]` row
 *   - Axis 2 section:
 *     - Axis selector (`X | Y | Z | Pick` edge/face/sketch line) in Distance & First Point modes
 *     - Step 3 `Pick Axis 2` (2-click start→end pointPair)
 *     - Compact inline `[Qty stepper (shown once active)] [Distance mm]` row
 *   - Step: `Total | Spacing` (Distance mode)
 *   - Operation: `New Body | Join`
 *   - Live 3D distance drag arrows, GPU ghost-copy preview, and floating copy badges
 */
export const BUILTIN_PATTERN_RECT_PLUGIN_ID = 'pattern-rect';

export const BUILTIN_PATTERN_RECT_PLUGIN_SOURCE = `export default {
  id: 'pattern-rect',
  name: 'Rectangular Pattern',
  version: '1.0.0',
  category: 'Solid',
  description: 'Repeats selected solid bodies or faces along 1 or 2 rectangular axes by Distance, Between Points, or First Point.',
  inputs: [
    {
      id: 'type',
      label: 'Objects',
      type: 'select',
      presentation: 'tabs',
      default: 'bodies',
      options: [
        { value: 'bodies', label: 'Bodies' },
        { value: 'faces', label: 'Faces' },
      ],
    },
    {
      id: 'mode',
      label: 'Mode',
      type: 'select',
      section: 'Mode',
      default: 'distance',
      options: [
        { value: 'distance', label: 'Distance' },
        { value: 'points', label: 'Between Points' },
        { value: 'first', label: 'First Point' },
      ],
    },
    {
      id: 'bodies',
      label: 'Bodies',
      type: 'bodies',
      visibleWhen: { inputId: 'type', equals: 'bodies' },
    },
    {
      id: 'faces',
      label: 'Faces',
      type: 'faces',
      visibleWhen: { inputId: 'type', equals: 'faces' },
    },
    {
      id: 'axis1Dir',
      label: 'Pick Axis 1',
      type: 'axis',
      section: 'Axis 1',
      stepNumber: 2,
      showOriginToggle: true,
      optional: true,
      visibleWhen: { inputId: 'mode', equals: 'distance' },
      description: 'Pick any linear edge, face, sketch line, or Origin axis (defaults to X)',
    },
    {
      id: 'axis1',
      label: 'Pick Axis 1',
      type: 'pointPair',
      section: 'Axis 1',
      stepNumber: 2,
      startLabel: 'Pick start',
      endLabel: 'Pick end',
      doneLabel: 'Axis 1 set',
      optional: true,
      visibleWhen: { inputId: 'mode', notEquals: 'distance' },
    },
    {
      id: 'count1',
      label: 'Axis 1 Qty',
      type: 'number',
      presentation: 'stepper',
      section: 'Axis 1',
      row: 'axis1',
      hideLabel: true,
      default: 3,
      min: 1,
      max: 100,
      step: 1,
      integer: true,
    },
    {
      id: 'distance1',
      label: 'Axis 1 Dist',
      type: 'length',
      section: 'Axis 1',
      row: 'axis1',
      hideLabel: true,
      default: '30',
      visibleWhen: { inputId: 'mode', notEquals: 'points' },
    },
    {
      id: 'axis2Dir',
      label: 'Axis 2 (90°)',
      type: 'axis',
      section: 'Axis 2',
      stepNumber: 3,
      optional: true,
      visibleWhen: { inputId: 'mode', equals: 'distance' },
      description: 'Optional custom direction for Axis 2 (defaults to 90° from Axis 1)',
    },
    {
      id: 'axis2',
      label: 'Pick Axis 2',
      type: 'pointPair',
      section: 'Axis 2',
      stepNumber: 3,
      startLabel: 'Pick start',
      endLabel: 'Pick end',
      doneLabel: 'Axis 2 set',
      optional: true,
      visibleWhen: { inputId: 'mode', notEquals: 'distance' },
    },
    {
      id: 'count2',
      label: 'Axis 2 Qty',
      type: 'number',
      presentation: 'stepper',
      section: 'Axis 2',
      row: 'axis2',
      hideLabel: true,
      default: 1,
      min: 1,
      max: 100,
      step: 1,
      integer: true,
      visibleWhen: {
        any: [
          {
            all: [
              { inputId: 'mode', notEquals: 'points' },
              { any: [{ inputId: 'distance2', nonZero: true }, { inputId: 'axis2', filled: true }, { inputId: 'count2', gt: 1 }] },
            ],
          },
          {
            all: [
              { inputId: 'mode', equals: 'points' },
              { any: [{ inputId: 'axis2', filled: true }, { inputId: 'count2', gt: 1 }] },
            ],
          },
        ],
      },
    },
    {
      id: 'distance2',
      label: 'Axis 2 Dist',
      type: 'length',
      section: 'Axis 2',
      row: 'axis2',
      hideLabel: true,
      default: '0',
      visibleWhen: { inputId: 'mode', notEquals: 'points' },
    },
    {
      id: 'showAxis3',
      label: '+ Axis 3',
      type: 'boolean',
      default: false,
      visibleWhen: { inputId: 'mode', equals: '__hidden__' },
    },
    {
      id: 'axis3Dir',
      label: 'Axis 3 (90°)',
      type: 'axis',
      section: 'Axis 3',
      stepNumber: 4,
      optional: true,
      visibleWhen: {
        all: [
          { inputId: 'showAxis3', equals: true },
          { inputId: 'mode', equals: 'distance' },
        ],
      },
      description: 'Optional custom direction for Axis 3 (defaults to 90° from Axis 1 × Axis 2)',
    },
    {
      id: 'axis3',
      label: 'Pick Axis 3',
      type: 'pointPair',
      section: 'Axis 3',
      stepNumber: 4,
      startLabel: 'Pick start',
      endLabel: 'Pick end',
      doneLabel: 'Axis 3 set',
      optional: true,
      visibleWhen: {
        all: [
          { inputId: 'showAxis3', equals: true },
          { inputId: 'mode', notEquals: 'distance' },
        ],
      },
    },
    {
      id: 'count3',
      label: 'Axis 3 Qty',
      type: 'number',
      presentation: 'stepper',
      section: 'Axis 3',
      row: 'axis3',
      hideLabel: true,
      default: 1,
      min: 1,
      max: 100,
      step: 1,
      integer: true,
      visibleWhen: { all: [{ inputId: 'showAxis3', equals: true }] },
    },
    {
      id: 'distance3',
      label: 'Axis 3 Dist',
      type: 'length',
      section: 'Axis 3',
      row: 'axis3',
      hideLabel: true,
      default: '0',
      visibleWhen: {
        all: [
          { inputId: 'showAxis3', equals: true },
          { inputId: 'mode', notEquals: 'points' },
        ],
      },
    },
    {
      id: 'stepType',
      label: 'Step',
      type: 'select',
      section: 'Step',
      default: 'total',
      options: [
        { value: 'total', label: 'Total' },
        { value: 'spacing', label: 'Spacing' },
      ],
      visibleWhen: { inputId: 'mode', equals: 'distance' },
    },
    {
      id: 'operation',
      label: 'Operation',
      type: 'select',
      section: 'Operation',
      default: 'newBody',
      options: [
        { value: 'newBody', label: 'New Body' },
        { value: 'join', label: 'Join' },
      ],
    },
  ],
  build(inputs, api) {
    const mode = inputs.mode === 'points' ? 'points' : inputs.mode === 'first' ? 'first' : 'distance';
    const spacingType = mode === 'points' ? 'extent' : mode === 'first' ? 'spacing' : inputs.stepType === 'spacing' ? 'spacing' : 'extent';

    let axis1 = (inputs.axis1Dir && Array.isArray(inputs.axis1Dir.direction))
      ? inputs.axis1Dir.direction
      : [1, 0, 0];
    let dist1 = Number(inputs.distance1) || 0;
    if (mode !== 'distance' && inputs.axis1 && inputs.axis1.start && inputs.axis1.end) {
      const a = inputs.axis1.start;
      const b = inputs.axis1.end;
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-6) {
        axis1 = [dx / len, dy / len, dz / len];
        if (!(Math.abs(dist1) > 1e-6)) dist1 = len;
      }
    }

    let axis2 = (inputs.axis2Dir && Array.isArray(inputs.axis2Dir.direction))
      ? inputs.axis2Dir.direction
      : undefined;
    let dist2 = Number(inputs.distance2) || 0;
    if (mode !== 'distance' && inputs.axis2 && inputs.axis2.start && inputs.axis2.end) {
      const a = inputs.axis2.start;
      const b = inputs.axis2.end;
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-6) {
        axis2 = [dx / len, dy / len, dz / len];
        if (!(Math.abs(dist2) > 1e-6)) dist2 = len;
      }
    }

    let axis3 = (inputs.axis3Dir && Array.isArray(inputs.axis3Dir.direction))
      ? inputs.axis3Dir.direction
      : undefined;
    let dist3 = inputs.showAxis3 ? (Number(inputs.distance3) || 0) : 0;
    if (inputs.showAxis3 && mode !== 'distance' && inputs.axis3 && inputs.axis3.start && inputs.axis3.end) {
      const a = inputs.axis3.start;
      const b = inputs.axis3.end;
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-6) {
        axis3 = [dx / len, dy / len, dz / len];
        if (!(Math.abs(dist3) > 1e-6)) dist3 = len;
      }
    }

    const count1 = Math.max(1, Math.min(100, Math.round(Number(inputs.count1) || 1)));
    const count2 = Math.max(1, Math.min(100, Math.round(Number(inputs.count2) || 1)));
    const count3 = inputs.showAxis3 ? Math.max(1, Math.min(100, Math.round(Number(inputs.count3) || 1))) : 1;

    return api.patternRect(
      {
        type: inputs.type === 'faces' ? 'faces' : 'bodies',
        bodies: inputs.bodies || [],
        faces: inputs.faces || [],
      },
      {
        axis1,
        count1,
        distance1: dist1,
        spacingType1: spacingType,
        directionType1: 'oneSide',
        axis2,
        count2,
        distance2: dist2,
        spacingType2: spacingType,
        directionType2: 'oneSide',
        axis3,
        count3,
        distance3: dist3,
        spacingType3: spacingType,
        directionType3: 'oneSide',
        operation: inputs.operation === 'join' ? 'join' : 'newBody',
      },
    );
  },
};
`;
