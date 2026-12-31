/**
 * Built-in Loft `.js` plugin (`Loft`).
 *
 * Full-parity parametric Loft tool:
 *   - Ordered multi-profile selection (`sections`: sketch regions and/or planar 3D faces,
 *     with per-profile reorder ‹/›, twist° input + 3D twist ring gizmo, and remove ×)
 *   - Start / End conditions (`Free | Direction | Tangent`, auto-constrained to valid choices)
 *   - `Closed` (3+ profiles) & `Ruled` options
 *   - `Operation`: `Join | Cut | Intersect | New`
 */
export const BUILTIN_LOFT_PLUGIN_ID = 'loft';

export const BUILTIN_LOFT_PLUGIN_SOURCE = `export default {
  id: 'loft',
  name: 'Loft',
  version: '1.0.0',
  category: 'Solid',
  description: 'Blends smoothly (or ruled) across two or more ordered sketch profiles or planar faces.',
  inputs: [
    {
      id: 'sections',
      label: 'Profiles',
      type: 'profile',
      multiple: true,
      description: 'Pick two or more closed sketch profiles or planar faces in loft order',
    },
    {
      id: 'start',
      label: 'Start',
      type: 'select',
      section: 'Start',
      default: 'free',
      options: [
        { value: 'free', label: 'Free' },
        { value: 'direction', label: 'Direction' },
        { value: 'tangent', label: 'Tangent' },
      ],
    },
    {
      id: 'end',
      label: 'End',
      type: 'select',
      section: 'End',
      default: 'free',
      options: [
        { value: 'free', label: 'Free' },
        { value: 'direction', label: 'Direction' },
        { value: 'tangent', label: 'Tangent' },
      ],
    },
    {
      id: 'closed',
      label: 'Closed',
      type: 'boolean',
      section: 'Options',
      row: 'loftOpts',
      default: false,
      description: 'Connect the last profile back to the first (needs 3 or more profiles)',
    },
    {
      id: 'ruled',
      label: 'Ruled',
      type: 'boolean',
      section: 'Options',
      row: 'loftOpts',
      default: false,
      description: 'Straight transitions between adjacent profiles',
    },
    {
      id: 'operation',
      label: 'Operation',
      type: 'select',
      section: 'Operation',
      default: 'new',
      options: [
        { value: 'join', label: 'Join' },
        { value: 'cut', label: 'Cut' },
        { value: 'intersect', label: 'Intersect' },
        { value: 'new', label: 'New' },
      ],
    },
  ],
  build(inputs, api) {
    const sections = Array.isArray(inputs.sections) ? inputs.sections : [];
    if (sections.length < 2) {
      throw new Error('Loft needs at least two profiles.');
    }
    const closed = Boolean(inputs.closed) && sections.length >= 3;
    const ruled = Boolean(inputs.ruled);
    const fixEnd = (val, sec) => {
      if (closed || ruled) return 'free';
      if (val === 'tangent' && sec && sec.kind !== 'face') return 'free';
      return val === 'direction' || val === 'tangent' ? val : 'free';
    };
    const start = fixEnd(inputs.start, sections[0]);
    const end = fixEnd(inputs.end, sections[sections.length - 1]);
    const op =
      inputs.operation === 'join' ||
      inputs.operation === 'cut' ||
      inputs.operation === 'intersect'
        ? inputs.operation
        : 'new';
    const firstFace = sections.find((s) => s && s.kind === 'face' && s.bodyId);
    return api.loft(sections, {
      start,
      end,
      closed,
      transition: ruled ? 'ruled' : 'smooth',
      operation: op,
      targetBodyId: firstFace ? firstFace.bodyId : undefined,
    });
  },
};
`;
