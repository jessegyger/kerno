/**
 * Built-in Sweep `.js` plugin (`Sweep`).
 *
 * Full-parity parametric Sweep tool:
 *   - Step 1 (`Profile` — closed sketch loop or planar 3D face) + Step 2 (`Path` — sketch curve/chain or 3D edge/chain)
 *   - Options: `Distance` (0.01–1.0 path ratio, bound to live 3D path drag arrow), `Twist` (°), `Taper` (°)
 *   - Operation: `New | Join | Cut | Intersect`
 */
export const BUILTIN_SWEEP_PLUGIN_ID = 'sweep';

export const BUILTIN_SWEEP_PLUGIN_SOURCE = `export default {
  id: 'sweep',
  name: 'Sweep',
  version: '1.0.0',
  category: 'Solid',
  description: 'Sweeps a closed sketch profile or planar face along a 2D sketch curve or 3D solid edge path.',
  inputs: [
    {
      id: 'profile',
      label: 'Profile',
      type: 'profile',
      description: 'Pick a closed sketch region or planar 3D face',
    },
    {
      id: 'path',
      label: 'Path',
      type: 'path',
      description: 'Pick a sketch curve, chain, or 3D solid edge',
    },
    {
      id: 'distance',
      label: 'Distance',
      type: 'number',
      section: 'Options',
      default: 1,
      min: 0.01,
      max: 1,
      step: 0.05,
      visibleWhen: {
        all: [
          { inputId: 'profile', truthy: true },
          { inputId: 'path', truthy: true },
        ],
      },
    },
    {
      id: 'twist',
      label: 'Twist',
      type: 'angle',
      section: 'Options',
      default: '0',
      step: 5,
      visibleWhen: {
        all: [
          { inputId: 'profile', truthy: true },
          { inputId: 'path', truthy: true },
        ],
      },
    },
    {
      id: 'taperAngle',
      label: 'Taper',
      type: 'angle',
      section: 'Options',
      default: '0',
      min: -60,
      max: 60,
      step: 1,
      visibleWhen: {
        all: [
          { inputId: 'profile', truthy: true },
          { inputId: 'path', truthy: true },
        ],
      },
    },
    {
      id: 'operation',
      label: 'Operation',
      type: 'select',
      section: 'Operation',
      default: 'new_body',
      options: [
        { value: 'new_body', label: 'New' },
        { value: 'join', label: 'Join' },
        { value: 'cut', label: 'Cut' },
        { value: 'intersect', label: 'Intersect' },
      ],
      visibleWhen: {
        all: [
          { inputId: 'profile', truthy: true },
          { inputId: 'path', truthy: true },
        ],
      },
    },
  ],
  build(inputs, api) {
    if (!inputs.profile || !Array.isArray(inputs.profile.uv) || inputs.profile.uv.length < 3) {
      throw new Error('Sweep requires a closed profile.');
    }
    if (!inputs.path || !Array.isArray(inputs.path.segments) || inputs.path.segments.length === 0) {
      throw new Error('Sweep requires a path.');
    }
    const rawDist = Number(inputs.distance);
    const distance = Number.isFinite(rawDist) ? Math.max(0.01, Math.min(1, rawDist)) : 1;
    const rawTwist = Number(inputs.twist);
    const twist = Number.isFinite(rawTwist) ? rawTwist : 0;
    const rawTaper = Number(inputs.taperAngle);
    const taperAngle = Number.isFinite(rawTaper) ? Math.max(-60, Math.min(60, rawTaper)) : 0;
    return api.sweep(inputs.profile, inputs.path, {
      distance,
      twist,
      taperAngle,
      operation: inputs.operation || 'new_body',
      targetBodyId: inputs.profile.bodyId || inputs.path.bodyId,
    });
  },
};
`;
