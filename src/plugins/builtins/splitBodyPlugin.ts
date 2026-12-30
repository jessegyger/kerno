/**
 * Built-in Split Body `.js` plugin (`Split Body`).
 *
 * Uses Kerno's unified declarative plugin engine:
 *   1. Pick Bodies (one or more solid bodies to split)
 *   2. Splitting Tool (datum plane, construction plane, planar face, or sketch curve)
 *   3. Extend Splitting Tool (toggle)
 */
export const BUILTIN_SPLIT_BODY_PLUGIN_ID = 'split-body';

export const BUILTIN_SPLIT_BODY_PLUGIN_SOURCE = `export default {
  id: 'split-body',
  name: 'Split Body',
  version: '1.3.1',
  category: 'Solid',
  livePreview: false,
  description: 'Splits one or more solid bodies across one or more planes, faces (flat or curved), or sketch curves.',
  inputs: [
    { id: 'bodies', label: 'Bodies', type: 'bodies' },
    { id: 'plane', label: 'Plane', type: 'plane', multiple: true, allowSketchCurve: true, allowCurvedFaces: true, overlay: 'cut' },
    { id: 'extendTool', label: 'Extend Splitting Tool', type: 'boolean', default: true },
  ],
  build(inputs, api) {
    return api.splitBody(inputs.bodies, inputs.plane, {
      extendTool: inputs.extendTool !== false,
    });
  },
};
`;
