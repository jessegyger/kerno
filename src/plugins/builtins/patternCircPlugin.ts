/**
 * Built-in Circular Pattern `.js` plugin (`Circular Pattern`).
 *
 * Full-parity parametric Circular Pattern tool:
 *   - Bodies | Faces tabs (lifted into mobile top bar automatically)
 *   - Step 1 (`Bodies` / `Faces`) + Step 2 (`Axis` — edge, cylindrical face, sketch line,
 *     Origin X/Y/Z axis, or planar face) + Origin toggle icon
 *   - Conditional Step 3 (`Center`) — automatically appears when a planar face is picked as Axis
 *     so you pick the exact center of rotation on that plane (with live cursor-following preview!)
 *   - Extent: `Full | Angle | Symmetric`, `Qty` stepper (2–100), `Angle` input + `CCW / CW` flip
 *     and live 3D spinning angle gizmo
 *   - Operation: `New Body | Join`
 */
export const BUILTIN_PATTERN_CIRC_PLUGIN_ID = 'pattern-circ';

export const BUILTIN_PATTERN_CIRC_PLUGIN_SOURCE = `export default {
  id: 'pattern-circ',
  name: 'Circular Pattern',
  version: '1.0.0',
  category: 'Solid',
  description: 'Repeats selected solid bodies or faces radially around an edge, cylindrical face, sketch line, Origin axis, or planar face + center point.',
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
      id: 'axis',
      label: 'Axis',
      type: 'axis',
      showOriginToggle: true,
      description: 'Pick a linear/circular edge, cylindrical face, sketch line, Origin axis, or planar face',
    },
    {
      id: 'center',
      label: 'Center',
      type: 'point',
      visibleWhen: { inputId: 'axis', planarFace: true },
      description: 'Pick the center of rotation on the selected planar face',
    },
    {
      id: 'diameter',
      label: 'Diameter',
      type: 'length',
      section: 'Extent',
      default: '0',
      min: 0.1,
      visibleWhen: {
        all: [
          { inputId: 'axis', planarFace: true },
          { inputId: 'center', truthy: true },
        ],
      },
      description: 'Bolt-circle diameter (shifts Center radially while keeping the original body on the circle)',
    },
    {
      id: 'patternType',
      label: 'Extent',
      type: 'select',
      section: 'Extent',
      default: 'full',
      options: [
        { value: 'full', label: 'Full' },
        { value: 'partial', label: 'Angle' },
        { value: 'symmetric', label: 'Symmetric' },
      ],
    },
    {
      id: 'count',
      label: 'Qty',
      type: 'number',
      presentation: 'stepper',
      section: 'Extent',
      default: 4,
      min: 2,
      max: 100,
      step: 1,
      integer: true,
    },
    {
      id: 'angle',
      label: 'Angle',
      type: 'angle',
      section: 'Extent',
      row: 'angleRow',
      default: '180',
      min: 0,
      max: 360,
      step: 15,
      visibleWhen: { inputId: 'patternType', notEquals: 'full' },
    },
    {
      id: 'flip',
      label: 'CW',
      type: 'boolean',
      presentation: 'button',
      section: 'Extent',
      row: 'angleRow',
      default: false,
      visibleWhen: { inputId: 'patternType', equals: 'partial' },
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
    const ax = inputs.axis;
    if (!ax || !Array.isArray(ax.direction)) {
      throw new Error('Circular pattern needs an axis.');
    }
    const origin = ax.isPlanarFace && inputs.center && Array.isArray(inputs.center.point)
      ? inputs.center.point
      : (Array.isArray(ax.origin) ? ax.origin : [0, 0, 0]);
    const count = Math.max(2, Math.min(100, Math.round(Number(inputs.count) || 4)));
    const patternType =
      inputs.patternType === 'partial'
        ? 'partial'
        : inputs.patternType === 'symmetric'
          ? 'symmetric'
          : 'full';
    const angle = Number(inputs.angle);
    return api.patternCirc(
      {
        type: inputs.type === 'faces' ? 'faces' : 'bodies',
        bodies: inputs.bodies || [],
        faces: inputs.faces || [],
      },
      {
        axisOrigin: origin,
        axisDirection: ax.direction,
        count,
        patternType,
        angle: Number.isFinite(angle) ? angle : 180,
        flip: Boolean(inputs.flip),
        operation: inputs.operation === 'join' ? 'join' : 'newBody',
      },
    );
  },
};
`;
