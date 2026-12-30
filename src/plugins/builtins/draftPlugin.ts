/**
 * Built-in Draft `.js` plugin (`Draft`).
 *
 * Full-parity parametric Draft tool:
 *   - Fixed Plane & Parting Line tabs
 *   - Pull Direction plane/face, optional Parting Tool plane/face, Faces (same-body), optional Fixed Edges
 *   - Relative/Absolute angle mode, Move/Fixed parting line type, One Side / Two Sides / Symmetric
 *   - Live circular 3D angle gizmo (single & dual-ball for Two Sides), Flip Pull Direction, Tangent Chain
 *   - Instant main-thread GPU mesh preview via `buildDraftPreviewMesh`
 */
export const BUILTIN_DRAFT_PLUGIN_ID = 'draft';

export const BUILTIN_DRAFT_PLUGIN_SOURCE = `export default {
  id: 'draft',
  name: 'Draft',
  version: '1.0.0',
  category: 'Solid',
  description: 'Tilts selected solid faces by a draft angle relative to a Pull Direction plane or Parting Line.',
  inputs: [
    {
      id: 'draftType',
      label: 'Type',
      type: 'select',
      presentation: 'tabs',
      default: 'fixedPlane',
      options: [
        { value: 'fixedPlane', label: 'Fixed Plane' },
        { value: 'partingLine', label: 'Parting Line' },
      ],
    },
    { id: 'pullPlane', label: 'Base Plane', type: 'plane', description: 'Fixed plane or face the draft pivots around (pull direction)' },
    {
      id: 'partingTool',
      label: 'Parting Plane',
      type: 'plane',
      optional: true,
      visibleWhen: { inputId: 'draftType', equals: 'partingLine' },
      description: 'Plane or face where the parting seam hinges',
    },
    { id: 'faces', label: 'Draft Faces', type: 'faces', sameBody: true, description: 'Solid faces to tilt by the draft angle' },
    {
      id: 'fixedEdges',
      label: 'Fixed Edges',
      type: 'edges',
      optional: true,
      visibleWhen: { inputId: 'draftType', equals: 'partingLine' },
      description: 'Optional edges that stay fixed along the parting line',
    },
    {
      id: 'angleMode',
      label: 'Mode',
      type: 'select',
      default: 'relative',
      options: [
        { value: 'relative', label: 'Relative' },
        { value: 'absolute', label: 'Absolute' },
      ],
      visibleWhen: { inputId: 'draftType', equals: 'fixedPlane' },
    },
    {
      id: 'partingLineType',
      label: 'Parting',
      type: 'select',
      default: 'move',
      options: [
        { value: 'move', label: 'Move' },
        { value: 'fixed', label: 'Fixed' },
      ],
      visibleWhen: { inputId: 'draftType', equals: 'partingLine' },
    },
    {
      id: 'direction',
      label: 'Sides',
      type: 'select',
      default: 'oneSide',
      options: [
        { value: 'oneSide', label: 'One Side' },
        { value: 'twoSides', label: 'Two Sides' },
        { value: 'symmetric', label: 'Symmetric' },
      ],
    },
    {
      id: 'angle',
      label: 'Angle',
      type: 'angle',
      default: '5',
      min: -89,
      max: 89,
      step: 1,
      gizmo: 'angle',
    },
    {
      id: 'angle2',
      label: 'Angle 2',
      type: 'angle',
      default: '5',
      min: -89,
      max: 89,
      step: 1,
      gizmo: 'angle2',
      visibleWhen: { inputId: 'direction', equals: 'twoSides' },
    },
    {
      id: 'flipPullDirection',
      label: 'Flip',
      type: 'boolean',
      default: false,
      presentation: 'button',
    },
    {
      id: 'tangentChain',
      label: 'Tangent Chain',
      type: 'boolean',
      default: true,
    },
  ],
  build(inputs, api) {
    return api.draftSolid(inputs.pullPlane, inputs.faces, Number(inputs.angle) || 0, {
      draftType: inputs.draftType === 'partingLine' ? 'partingLine' : 'fixedPlane',
      partingTool: inputs.partingTool ?? null,
      fixedEdges: inputs.fixedEdges ?? [],
      flipPullDirection: Boolean(inputs.flipPullDirection),
      angleMode: inputs.angleMode === 'absolute' ? 'absolute' : 'relative',
      direction:
        inputs.direction === 'twoSides'
          ? 'twoSides'
          : inputs.direction === 'symmetric'
            ? 'symmetric'
            : 'oneSide',
      angle2Deg: Number(inputs.angle2 ?? inputs.angle) || 0,
      tangentChain: inputs.tangentChain !== false,
      partingLineType: inputs.partingLineType === 'fixed' ? 'fixed' : 'move',
    });
  },
};
`;
