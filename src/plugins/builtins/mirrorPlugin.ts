/**
 * Built-in Mirror `.js` plugin (`Mirror`).
 *
 * Mirrors Bodies, Faces, or Timeline Features across any datum plane, construction plane,
 * or planar solid face — including Split & Mirror Half mode.
 */
export const BUILTIN_MIRROR_PLUGIN_ID = 'mirror';

export const BUILTIN_MIRROR_PLUGIN_SOURCE = `export default {
  id: 'mirror',
  name: 'Mirror',
  version: '1.1.0',
  category: 'Solid',
  description: 'Mirrors solid bodies, faces, or timeline features across a datum, construction plane, or planar face.',
  inputs: [
    {
      id: 'type',
      label: 'Type',
      type: 'select',
      presentation: 'tabs',
      default: 'bodies',
      options: [
        { value: 'bodies', label: 'Bodies' },
        { value: 'faces', label: 'Faces' },
        { value: 'features', label: 'Features' },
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
      id: 'features',
      label: 'Features',
      type: 'features',
      visibleWhen: { inputId: 'type', equals: 'features' },
    },
    { id: 'plane', label: 'Plane', type: 'plane' },
    {
      id: 'halfMode',
      label: 'Mirror Half',
      type: 'boolean',
      presentation: 'button',
      default: false,
      visibleWhen: { inputId: 'type', equals: 'bodies' },
    },
    {
      id: 'halfSide',
      label: 'Keep',
      type: 'select',
      default: '1',
      visibleWhen: { inputId: 'halfMode', equals: true },
      options: [
        { value: '1', label: 'Side A' },
        { value: '-1', label: 'Side B' },
      ],
    },
    {
      id: 'operation',
      label: 'Operation',
      type: 'select',
      default: 'join',
      visibleWhen: { inputId: 'type', equals: 'bodies' },
      options: [
        { value: 'join', label: 'Join' },
        { value: 'newBody', label: 'New Body' },
      ],
    },
  ],
  build(inputs, api) {
    return api.mirrorSolid(
      {
        type: inputs.type,
        bodies: inputs.bodies,
        faces: inputs.faces,
        features: inputs.features,
      },
      inputs.plane,
      {
        operation: inputs.operation === 'newBody' ? 'newBody' : 'join',
        halfMode: Boolean(inputs.halfMode),
        halfSide: Number(inputs.halfSide) === -1 ? -1 : 1,
      },
    );
  },
};
`;
