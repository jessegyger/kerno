/**
 * Built-in Combine `.js` plugin (`Combine`).
 *
 * Full-parity parametric Combine tool:
 *   - Target body + multi-body Tool Bodies selection (with mutual-exclusion validation)
 *   - Join, Cut, and Intersect operations
 *   - Keep Tools toggle
 *   - Cut Clearance with 0.01 mm steppers, 3D-Print Profile Snug/Std/Loose presets,
 *     and All Faces / Pick Faces clearance scope
 *   - Live ghosted tool/target viewport overlay and B-Rep boolean preview
 */
export const BUILTIN_COMBINE_PLUGIN_ID = 'combine';

export const BUILTIN_COMBINE_PLUGIN_SOURCE = `export default {
  id: 'combine',
  name: 'Combine',
  version: '1.0.0',
  category: 'Solid',
  description: 'Joins, cuts (with optional 3D-print clearance), or intersects a target solid body with one or more tool bodies.',
  inputs: [
    { id: 'target', label: 'Target', type: 'body', description: 'Primary target solid body to modify' },
    { id: 'tools', label: 'Tool Bodies', type: 'bodies', description: 'One or more tool bodies to join, cut, or intersect' },
    {
      id: 'operation',
      label: 'Operation',
      type: 'select',
      default: 'join',
      options: [
        { value: 'join', label: 'Join' },
        { value: 'cut', label: 'Cut' },
        { value: 'intersect', label: 'Intersect' },
      ],
    },
    {
      id: 'keepTools',
      label: 'Keep Tools',
      type: 'boolean',
      default: false,
      description: 'Keep the tool bodies after combining instead of consuming them',
    },
    {
      id: 'clearanceEnabled',
      label: 'Cut Clearance',
      type: 'boolean',
      default: false,
      visibleWhen: { inputId: 'operation', equals: 'cut' },
      description: 'Expand tool bodies by a clearance offset before cutting for 3D-print fit',
    },
    {
      id: 'clearance',
      label: 'Offset',
      type: 'length',
      default: '0.2',
      min: 0,
      step: 0.01,
      stepper: true,
      presets: 'clearance',
      visibleWhen: { inputId: 'clearanceEnabled', equals: true },
    },
    {
      id: 'clearanceScope',
      label: 'Scope',
      type: 'select',
      default: 'all',
      options: [
        { value: 'all', label: 'All Faces' },
        { value: 'faces', label: 'Pick Faces' },
      ],
      visibleWhen: { inputId: 'clearanceEnabled', equals: true },
    },
    {
      id: 'clearanceFaces',
      label: 'Clearance Faces',
      type: 'faces',
      optional: true,
      visibleWhen: { inputId: 'clearanceScope', equals: 'faces' },
      description: 'Pick specific faces on the tool bodies to offset for clearance',
    },
  ],
  build(inputs, api) {
    const operation =
      inputs.operation === 'cut' || inputs.operation === 'intersect' ? inputs.operation : 'join';
    const clearanceEnabled = operation === 'cut' && Boolean(inputs.clearanceEnabled);
    return api.combineBodies(inputs.target, inputs.tools, {
      operation,
      keepTools: Boolean(inputs.keepTools),
      clearance: clearanceEnabled ? Math.max(0, Number(inputs.clearance) || 0) : 0,
      clearanceScope: clearanceEnabled && inputs.clearanceScope === 'faces' ? 'faces' : 'all',
      clearanceFaces: clearanceEnabled && inputs.clearanceScope === 'faces' ? inputs.clearanceFaces : [],
    });
  },
};
`;
