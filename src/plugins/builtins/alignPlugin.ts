/**
 * Built-in Align `.js` plugin (`Align`).
 *
 * Full-parity Fusion 360-style rigid body Align tool:
 *   - `From` / `To` picking of 3D vertices, straight/circular edges, planar faces (with
 *     center/corner/midpoint snap grid), and cylindrical faces (coaxial alignment)
 *   - Instant 60fps GPU rigid transform preview + 4-quadrant reticle glyphs
 *   - Angle (°) with ±15° steppers + connected `Flip` and `+90°` buttons
 *   - `Capture Position` checkbox (folds into preceding Move/Align on the same body when unchecked)
 */
export const BUILTIN_ALIGN_PLUGIN_ID = 'align';

export const BUILTIN_ALIGN_PLUGIN_SOURCE = `export default {
  id: 'align',
  name: 'Align',
  version: '1.0.0',
  category: 'Solid',
  description: 'Aligns a solid body onto a target face, cylinder axis, edge, or corner vertex.',
  inputs: [
    {
      id: 'from',
      label: 'From',
      type: 'alignPick',
      description: 'Pick a face, cylinder, edge, or corner vertex on the body to move',
    },
    {
      id: 'to',
      label: 'To',
      type: 'alignPick',
      description: 'Pick a target face, cylinder, edge, or corner vertex on another body',
    },
    {
      id: 'angle',
      label: 'Angle',
      type: 'angle',
      default: '0',
      step: 15,
      description: 'Rotation around the alignment axis (degrees)',
    },
    {
      id: 'flip',
      label: 'Flip',
      type: 'boolean',
      default: false,
      description: 'Flip the alignment orientation 180°',
    },
    {
      id: 'capturePosition',
      label: 'Capture Position',
      type: 'boolean',
      default: true,
      description: 'Record as a separate timeline feature (when unchecked, folds into the previous Move/Align on the same body)',
    },
  ],
  build(inputs, api) {
    if (!inputs.from || !inputs.to) {
      throw new Error(!inputs.from ? 'Select a From face, edge, or corner first.' : 'Select a To target.');
    }
    return api.align(inputs.from, inputs.to, {
      flip: Boolean(inputs.flip),
      angleDeg: Number(inputs.angle) || 0,
    });
  },
};
`;
