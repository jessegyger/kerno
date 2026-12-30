/**
 * Built-in Scale `.js` plugin (`Scale`).
 *
 * Full-parity parametric Scale tool:
 *   - Multi-body selection
 *   - Uniform or X / Y / Z non-uniform scaling
 *   - Center, custom 3D snapped Point, or World Origin anchor
 *   - Optional Reference Face + Delta Distance + Snap-to-Point scaling
 *   - Instant GPU affine mesh preview (zero WASM lag while dragging/typing)
 *   - Live 3D-Print Bed-Size Overflow Warning + 1-click Set Max
 */
export const BUILTIN_SCALE_PLUGIN_ID = 'scale';

export const BUILTIN_SCALE_PLUGIN_SOURCE = `export default {
  id: 'scale',
  name: 'Scale',
  version: '1.1.0',
  category: 'Solid',
  description: 'Scales one or more solid bodies uniformly or non-uniformly (X/Y/Z) about body center, a snapped 3D point, or world origin, with optional Reference Face distance/snap.',
  inputs: [
    { id: 'bodies', label: 'Bodies', type: 'bodies' },
    {
      id: 'mode',
      label: 'Type',
      type: 'select',
      default: 'uniform',
      options: [
        { value: 'uniform', label: 'Uniform' },
        { value: 'nonUniform', label: 'X / Y / Z' },
      ],
    },
    {
      id: 'anchor',
      label: 'Origin',
      type: 'select',
      default: 'center',
      options: [
        { value: 'center', label: 'Center' },
        { value: 'point', label: 'Point' },
        { value: 'origin', label: 'Origin' },
      ],
    },
    {
      id: 'point',
      label: 'Start Point',
      type: 'point',
      optional: true,
      visibleWhen: { inputId: 'anchor', equals: 'point' },
    },
    {
      id: 'refFace',
      label: 'Reference Face',
      type: 'face',
      optional: true,
    },
    {
      id: 'deltaDistance',
      label: 'Distance',
      type: 'length',
      default: '0',
      gizmo: 'scale-distance',
      visibleWhen: { inputId: 'refFace', truthy: true },
    },
    {
      id: 'factor',
      label: 'Factor',
      type: 'number',
      default: 1,
      min: 0.01,
      step: 0.1,
      gizmo: 'scale-factor',
      visibleWhen: { inputId: 'mode', equals: 'uniform' },
    },
    {
      id: 'sx',
      label: 'X',
      type: 'number',
      default: 1,
      min: 0.01,
      step: 0.1,
      gizmo: 'scale-sx',
      visibleWhen: { inputId: 'mode', equals: 'nonUniform' },
    },
    {
      id: 'sy',
      label: 'Y',
      type: 'number',
      default: 1,
      min: 0.01,
      step: 0.1,
      gizmo: 'scale-sy',
      visibleWhen: { inputId: 'mode', equals: 'nonUniform' },
    },
    {
      id: 'sz',
      label: 'Z',
      type: 'number',
      default: 1,
      min: 0.01,
      step: 0.1,
      gizmo: 'scale-sz',
      visibleWhen: { inputId: 'mode', equals: 'nonUniform' },
    },
  ],
  build(inputs, api) {
    const anchor =
      inputs.anchor === 'point' && inputs.point && Array.isArray(inputs.point.point)
        ? inputs.point.point
        : inputs.anchor === 'origin'
          ? 'origin'
          : 'center';
    const factor =
      inputs.mode === 'nonUniform'
        ? [
            Math.max(0.01, Number(inputs.sx) || 1),
            Math.max(0.01, Number(inputs.sy) || 1),
            Math.max(0.01, Number(inputs.sz) || 1),
          ]
        : Math.max(0.01, Number(inputs.factor) || 1);
    return api.scaleBodies(inputs.bodies, factor, { anchor });
  },
};
`;
