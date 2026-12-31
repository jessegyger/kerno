/**
 * Built-in QR Code `.js` plugin (`QR Code`).
 *
 * 3D-printing-native parametric QR Code generator:
 *   - Runs in zero-lag Mesh Mode by default (`meshMode: 'default'`) with 1-click Convert to B-Rep
 *   - Independent Base Height, QR Height, and Border Height (for single-extruder layer swaps OR AMS/MMU)
 *   - Raised, Flush Inlay (smooth face-down AMS print), or Engraved styles, plus Base-off stamping
 *   - Quiet Zone, Corner Radius, Border Width & Height, and customizable QR / Base / Border colors
 *     automatically applied to Kerno Appearances for instant Multi-Color 3MF export
 */
export const BUILTIN_QR_CODE_PLUGIN_ID = 'qr-code';

export const BUILTIN_QR_CODE_PLUGIN_SOURCE = `export default {
  id: 'qr-code',
  name: 'QR Code',
  version: '1.0.3',
  category: 'Plugins',
  color: '#06b6d4',
  meshMode: 'default',
  description: 'Generates a scannable 3D-printable QR code plaque or face stamp with independent base/QR/border heights, corner radius, and multi-color 3MF Appearances.',
  iconSvg: '<svg width="18" height="18" viewBox="0 0 18 18" fill="none"><rect x="2.2" y="2.2" width="5" height="5" rx="0.6" stroke="currentColor" stroke-width="1.35"/><rect x="3.9" y="3.9" width="1.6" height="1.6" fill="currentColor"/><rect x="10.8" y="2.2" width="5" height="5" rx="0.6" stroke="currentColor" stroke-width="1.35"/><rect x="12.5" y="3.9" width="1.6" height="1.6" fill="currentColor"/><rect x="2.2" y="10.8" width="5" height="5" rx="0.6" stroke="currentColor" stroke-width="1.35"/><rect x="3.9" y="12.5" width="1.6" height="1.6" fill="currentColor"/><rect x="10.8" y="10.8" width="1.8" height="1.8" fill="currentColor"/><rect x="14" y="10.8" width="1.8" height="1.8" fill="currentColor"/><rect x="12.4" y="12.4" width="1.8" height="1.8" fill="currentColor"/><rect x="10.8" y="14" width="1.8" height="1.8" fill="currentColor"/><rect x="14" y="14" width="1.8" height="1.8" fill="currentColor"/></svg>',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane' },
    { id: 'center', label: 'Center', type: 'point', on: 'plane' },
    { id: 'text', label: 'Text / URL', type: 'text', default: 'https://mycad.space', placeholder: 'URL, Wi-Fi, or text…', section: 'Content' },
    {
      id: 'ecLevel',
      label: 'Error Corr',
      type: 'select',
      default: 'M',
      section: 'Content',
      options: [
        { value: 'L', label: 'L (7%)' },
        { value: 'M', label: 'M (15%)' },
        { value: 'Q', label: 'Q (25%)' },
        { value: 'H', label: 'H (30%)' },
      ],
    },
    { id: 'size', label: 'QR Size', type: 'length', default: '40', min: 10, step: 2, stepper: true, gizmo: 'x', section: 'Content' },
    { id: 'includeBase', label: 'Include Base', type: 'boolean', default: true, section: 'Layers' },
    {
      id: 'style',
      label: 'Style',
      type: 'select',
      default: 'raised',
      section: 'Layers',
      visibleWhen: { inputId: 'includeBase', equals: true },
      options: [
        { value: 'raised', label: 'Raised' },
        { value: 'flush', label: 'Flush Inlay' },
        { value: 'engraved', label: 'Engraved' },
      ],
    },
    { id: 'baseHeight', label: 'Base Height', type: 'length', default: '1.2', min: 0.2, step: 0.2, stepper: true, section: 'Layers', visibleWhen: { inputId: 'includeBase', equals: true } },
    { id: 'qrHeight', label: 'QR Height', type: 'length', default: '0.6', min: 0.2, step: 0.2, stepper: true, gizmo: 'normal', section: 'Layers' },
    { id: 'quietZone', label: 'Quiet Zone', type: 'length', default: '2.4', min: 0, step: 0.4, stepper: true, section: 'Border', visibleWhen: { inputId: 'includeBase', equals: true } },
    { id: 'cornerRadius', label: 'Corner Rad', type: 'length', default: '2', min: 0, step: 0.5, stepper: true, section: 'Border', visibleWhen: { inputId: 'includeBase', equals: true } },
    { id: 'border', label: 'Border Rim', type: 'boolean', default: true, section: 'Border', visibleWhen: { inputId: 'includeBase', equals: true } },
    {
      id: 'borderWidth',
      label: 'Border Width',
      type: 'length',
      default: '1.6',
      min: 0.4,
      step: 0.2,
      stepper: true,
      section: 'Border',
      visibleWhen: { all: [{ inputId: 'includeBase', equals: true }, { inputId: 'border', equals: true }] },
    },
    {
      id: 'borderHeight',
      label: 'Border Height',
      type: 'length',
      default: '0.6',
      min: 0.2,
      step: 0.2,
      stepper: true,
      section: 'Border',
      visibleWhen: { all: [{ inputId: 'includeBase', equals: true }, { inputId: 'border', equals: true }] },
    },
    { id: 'qrColor', label: 'QR Color', type: 'color', default: '#18181b', section: 'Colors' },
    { id: 'baseColor', label: 'Base Color', type: 'color', default: '#f5f5f5', section: 'Colors', visibleWhen: { inputId: 'includeBase', equals: true } },
    {
      id: 'borderColor',
      label: 'Border Color',
      type: 'color',
      default: '#18181b',
      section: 'Colors',
      visibleWhen: { all: [{ inputId: 'includeBase', equals: true }, { inputId: 'border', equals: true }] },
    },
    {
      id: 'operation',
      label: 'Operation',
      type: 'select',
      default: 'new_body',
      options: [
        { value: 'new_body', label: 'New Body' },
        { value: 'join', label: 'Join' },
        { value: 'cut', label: 'Cut' },
      ],
    },
  ],
  build(inputs, api) {
    const p = inputs.plane;
    const c = inputs.center.point;
    const n = p.normal;
    const qrSize = Math.max(8, Number(inputs.size) || 40);
    const qrH = Math.max(0.2, Number(inputs.qrHeight) || 0.6);
    const qr = api.qrMatrix(String(inputs.text || 'https://mycad.space'), { ecLevel: inputs.ecLevel || 'M' });
    const modMm = qrSize / qr.size;
    const islands = api.qrIslands(qr.modules, modMm);
    const op = inputs.operation === 'cut' || inputs.operation === 'join' ? inputs.operation : 'new_body';

    const shiftOrigin = (zOffset) => [
      c[0] + n[0] * zOffset,
      c[1] + n[1] * zOffset,
      c[2] + n[2] * zOffset,
    ];

    const roundedRect2D = (w, h, rad) => {
      const hw = w * 0.5;
      const hh = h * 0.5;
      const r = Math.max(0, Math.min(rad, hw - 0.05, hh - 0.05));
      if (r < 0.05) {
        return [
          [-hw, -hh],
          [hw, -hh],
          [hw, hh],
          [-hw, hh],
        ];
      }
      const pts = [];
      const segs = 8;
      const corners = [
        [hw - r, -hh + r, -Math.PI / 2, 0],
        [hw - r, hh - r, 0, Math.PI / 2],
        [-hw + r, hh - r, Math.PI / 2, Math.PI],
        [-hw + r, -hh + r, Math.PI, Math.PI * 1.5],
      ];
      for (const [cx, cy, a0, a1] of corners) {
        for (let i = 0; i <= segs; i += 1) {
          const a = a0 + ((a1 - a0) * i) / segs;
          pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
        }
      }
      return pts;
    };

    const buildQrRegions = (zStart, height, extraRegions = []) =>
      api.extrudeRegions([...islands, ...extraRegions], height, {
        origin: shiftOrigin(zStart),
        x: p.x,
        y: p.y,
        normal: n,
      });

    // Mode 1: Stamp directly onto an existing face (no backing plate)
    if (!inputs.includeBase) {
      const zStart = op === 'cut' ? -qrH : 0;
      const solid = buildQrRegions(zStart, op === 'cut' ? qrH + 0.05 : qrH);
      return {
        shape: solid.shape,
        operation: op,
        targetBodyId: p.body,
        color: inputs.qrColor || '#18181b',
      };
    }

    // Mode 2: Standalone plaque (or Join/Cut plaque onto a host body)
    const baseH = Math.max(0.2, Number(inputs.baseHeight) || 1.2);
    const quiet = Math.max(0, Number(inputs.quietZone) || 0);
    const hasBorder = Boolean(inputs.border);
    const borderW = hasBorder ? Math.max(0.4, Number(inputs.borderWidth) || 1.6) : 0;
    const borderH = hasBorder ? Math.max(0.2, Number(inputs.borderHeight) || qrH) : 0;
    const totalW = qrSize + quiet * 2 + borderW * 2;
    const outerRad = Math.max(0, Number(inputs.cornerRadius) || 0);
    const outerRing = roundedRect2D(totalW, totalW, outerRad);
    const innerW = Math.max(2, totalW - borderW * 2);
    const innerRad = Math.max(0, outerRad - borderW);
    const borderRegion = hasBorder ? { outer: outerRing, holes: [roundedRect2D(innerW, innerW, innerRad)] } : null;
    const style = inputs.style === 'flush' ? 'flush' : inputs.style === 'engraved' ? 'engraved' : 'raised';

    if (op === 'cut') {
      const cutBase = api.extrude(outerRing, baseH + 0.05, {
        origin: shiftOrigin(-baseH),
        x: p.x,
        y: p.y,
        normal: n,
      });
      return {
        shape: cutBase.shape,
        operation: 'cut',
        targetBodyId: p.body,
      };
    }

    let baseShape = api.extrude(outerRing, baseH, {
      origin: c,
      x: p.x,
      y: p.y,
      normal: n,
    });

    const buildBorderSolid = (zStart, height) =>
      api.extrude(outerRing, height, {
        origin: shiftOrigin(zStart),
        x: p.x,
        y: p.y,
        normal: n,
        holes: [borderRegion.holes[0]],
      });

    if (style === 'engraved') {
      const cutDepth = Math.min(qrH, Math.max(0.2, baseH - 0.2));
      const qrCut = buildQrRegions(baseH - cutDepth, cutDepth + 0.05);
      let carved = api.cut(baseShape, qrCut);
      if (hasBorder) {
        const bCutDepth = Math.min(borderH, Math.max(0.2, baseH - 0.2));
        const borderCut = buildBorderSolid(baseH - bCutDepth, bCutDepth + 0.05);
        carved = api.cut(carved, borderCut);
      }
      return {
        shape: carved,
        operation: op,
        targetBodyId: p.body,
        color: inputs.baseColor || '#f5f5f5',
      };
    }

    const qrCol = inputs.qrColor || '#18181b';
    const baseCol = inputs.baseColor || '#f5f5f5';
    const borderCol = inputs.borderColor || qrCol;
    const sameBorderColor = hasBorder && borderCol.toLowerCase() === qrCol.toLowerCase();
    const basePart =
      op === 'join' && p.body
        ? { id: 'base', name: 'QR Base', shape: baseShape, color: baseCol, operation: 'join', targetBodyId: p.body }
        : { id: 'base', name: 'QR Base', shape: baseShape, color: baseCol };

    if (style === 'flush') {
      const inlayDepth = Math.min(qrH, Math.max(0.2, baseH - 0.2));
      const bDepth = hasBorder ? Math.min(borderH, Math.max(0.2, baseH - 0.2)) : 0;
      const canMergeBorder = sameBorderColor && Math.abs(bDepth - inlayDepth) < 1e-4;
      const qrShape = buildQrRegions(baseH - inlayDepth, inlayDepth, canMergeBorder ? [borderRegion] : []);
      const qrCutter = buildQrRegions(baseH - inlayDepth, inlayDepth + 0.05, canMergeBorder ? [borderRegion] : []);
      baseShape = api.cut(baseShape, qrCutter);

      const flushBase =
        op === 'join' && p.body
          ? { id: 'base', name: 'QR Base', shape: baseShape, color: baseCol, operation: 'join', targetBodyId: p.body }
          : { id: 'base', name: 'QR Base', shape: baseShape, color: baseCol };
      const parts = [
        flushBase,
        { id: 'qr', name: 'QR Pattern', shape: qrShape, color: qrCol },
      ];
      if (hasBorder && !canMergeBorder) {
        const borderShape = buildBorderSolid(baseH - bDepth, bDepth);
        const borderCutter = buildBorderSolid(baseH - bDepth, bDepth + 0.05);
        baseShape = api.cut(baseShape, borderCutter);
        parts[0] =
          op === 'join' && p.body
            ? { id: 'base', name: 'QR Base', shape: baseShape, color: baseCol, operation: 'join', targetBodyId: p.body }
            : { id: 'base', name: 'QR Base', shape: baseShape, color: baseCol };
        parts.push({ id: 'border', name: 'QR Border', shape: borderShape, color: borderCol });
      }
      return api.multiBody(parts);
    }

    // Default: 'raised' — ideal for both single-extruder filament swap at Z = baseHeight AND AMS/MMU
    const canMergeBorder = sameBorderColor && Math.abs(borderH - qrH) < 1e-4;
    const qrShape = buildQrRegions(baseH, qrH, canMergeBorder ? [borderRegion] : []);
    const parts = [
      basePart,
      { id: 'qr', name: 'QR Pattern', shape: qrShape, color: qrCol },
    ];
    if (hasBorder && !canMergeBorder) {
      parts.push({ id: 'border', name: 'QR Border', shape: buildBorderSolid(baseH, borderH), color: borderCol });
    }
    return api.multiBody(parts);
  },
};
`;
