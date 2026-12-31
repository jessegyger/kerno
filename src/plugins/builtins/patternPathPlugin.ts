/**
 * Built-in Pattern Along Path `.js` plugin (`Pattern Along Path`).
 *
 * Full-parity parametric Pattern Along Path tool:
 *   - Bodies | Faces tabs (lifted into mobile top bar automatically)
 *   - Step 1 (`Bodies` / `Faces`) + Step 2 (`Path` — sketch curve/chain/spline or 3D edge/chain,
 *     with multi-segment touching-path joining & toggling)
 *   - `Tangent Chain` checkbox
 *   - Distribution: `Count` stepper (2–100), `Distance` / `Spacing` length input (bound to live 3D
 *     path drag arrow) + `Reverse` flip toggle, `Extent | Spacing`, `One Side | Symmetric`,
 *     `Start` 0%–100% slider
 *   - Align: `Path | Keep | Fixed`
 *   - Operation: `New Body | Join`
 */
export const BUILTIN_PATTERN_PATH_PLUGIN_ID = 'pattern-path';

export const BUILTIN_PATTERN_PATH_PLUGIN_SOURCE = `export default {
  id: 'pattern-path',
  name: 'Pattern Along Path',
  version: '1.0.0',
  category: 'Solid',
  description: 'Repeats selected solid bodies or faces along a 2D sketch curve or 3D edge path.',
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
      id: 'path',
      label: 'Path',
      type: 'path',
      description: 'Pick a sketch curve, spline, or 3D solid edge chain',
    },
    {
      id: 'tangentChain',
      label: 'Tangent Chain',
      type: 'boolean',
      default: true,
      description: 'Automatically chain tangentially connected edges or sketch curves',
    },
    {
      id: 'count',
      label: 'Count',
      type: 'number',
      presentation: 'stepper',
      section: 'Distribution',
      default: 4,
      min: 2,
      max: 100,
      step: 1,
      integer: true,
    },
    {
      id: 'distance',
      label: 'Distance',
      type: 'length',
      section: 'Distribution',
      row: 'distanceRow',
      default: '0',
      min: 0,
    },
    {
      id: 'flip',
      label: 'Reverse',
      type: 'boolean',
      presentation: 'button',
      section: 'Distribution',
      row: 'distanceRow',
      default: false,
    },
    {
      id: 'spacingType',
      label: 'Spacing Mode',
      type: 'select',
      section: 'Distribution',
      default: 'extent',
      options: [
        { value: 'extent', label: 'Extent' },
        { value: 'spacing', label: 'Spacing' },
      ],
    },
    {
      id: 'directionType',
      label: 'Direction',
      type: 'select',
      section: 'Distribution',
      default: 'oneSide',
      options: [
        { value: 'oneSide', label: 'One Side' },
        { value: 'symmetric', label: 'Symmetric' },
      ],
    },
    {
      id: 'startPoint',
      label: 'Start',
      type: 'number',
      presentation: 'slider',
      section: 'Distribution',
      default: 0,
      min: 0,
      max: 1,
      step: 0.005,
    },
    {
      id: 'orientation',
      label: 'Align',
      type: 'select',
      section: 'Align',
      default: 'pathDirection',
      options: [
        { value: 'pathDirection', label: 'Path' },
        { value: 'keepOrientation', label: 'Keep' },
        { value: 'identical', label: 'Fixed' },
      ],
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
    const path = inputs.path;
    if (!path || !Array.isArray(path.points) || path.points.length < 2) {
      throw new Error('Pattern along path requires a valid path.');
    }
    const count = Math.max(2, Math.min(100, Math.round(Number(inputs.count) || 4)));
    const distance = Number(inputs.distance);
    const spacingType = inputs.spacingType === 'spacing' ? 'spacing' : 'extent';
    const directionType = inputs.directionType === 'symmetric' ? 'symmetric' : 'oneSide';
    const orientation =
      inputs.orientation === 'pathDirection'
        ? 'pathDirection'
        : inputs.orientation === 'keepOrientation'
          ? 'keepOrientation'
          : 'identical';
    const rawStart = Number(inputs.startPoint);
    const startPoint = Number.isFinite(rawStart) ? Math.max(0, Math.min(1, rawStart)) : 0;
    return api.patternPath(
      {
        type: inputs.type === 'faces' ? 'faces' : 'bodies',
        bodies: inputs.bodies || [],
        faces: inputs.faces || [],
      },
      {
        path,
        count,
        distance: Number.isFinite(distance) ? distance : 0,
        spacingType,
        directionType,
        orientation,
        startPoint,
        flip: Boolean(inputs.flip),
        operation: inputs.operation === 'join' ? 'join' : 'newBody',
      },
    );
  },
};
`;
