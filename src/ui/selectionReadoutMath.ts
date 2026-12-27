import type { DocumentModel } from '../core/document/types';
import { formatLengthNumber } from '../core/expressions/units';
import type { TessellatedSolid } from '../kernel/adapter';
import {
  resolveSketchCurveToMeasure,
  resolveSolidEdgeToMeasure,
} from '../measure/measureEntities';
import {
  formatDeg,
  formatMm,
  measurePair,
  type MeasureEntity,
} from '../measure/measureMath';
import type { SelectionItem } from '../session/selection';

export interface EdgeReadoutSegment {
  label: string;
  value: string;
  accent?: boolean;
}

export interface EdgeReadoutSummary {
  segments: EdgeReadoutSegment[];
  copyValue: string;
  title: string;
}

function resolveCurveSelectionItem(
  item: SelectionItem,
  doc: DocumentModel,
  solids: TessellatedSolid[],
): MeasureEntity | null {
  if (item.kind === 'sketchEntity') {
    return resolveSketchCurveToMeasure(doc, item.sketch, item.entity);
  }
  if (item.kind === 'topo' && item.ref.signature.entity === 'edge') {
    return resolveSolidEdgeToMeasure(doc, solids, item.ref.body, item.ref.name);
  }
  return null;
}

function curveLengthMm(e: MeasureEntity): number | null {
  if (e.kind === 'line') return e.length;
  if (e.kind === 'circle') return e.arcLength;
  if (e.kind === 'curve') return e.length;
  return null;
}

export function formatSingleCurveReadout(entity: MeasureEntity): EdgeReadoutSummary | null {
  if (entity.kind === 'line') {
    if (!(entity.length > 1e-6)) return null;
    return {
      segments: [{ label: '', value: formatMm(entity.length), accent: true }],
      copyValue: formatLengthNumber(entity.length),
      title: `Length: ${formatMm(entity.length)}`,
    };
  }

  if (entity.kind === 'circle') {
    if (!(entity.radius > 1e-6)) return null;
    const diam = entity.radius * 2;
    if (entity.isArc) {
      return {
        segments: [{ label: 'R', value: formatMm(entity.radius), accent: true }],
        copyValue: formatLengthNumber(entity.radius),
        title: `Radius ${formatMm(entity.radius)} · Ø ${formatMm(diam)} · Arc ${formatMm(entity.arcLength)}${entity.sweepDeg != null && Number.isFinite(entity.sweepDeg) ? ` (${formatDeg(entity.sweepDeg)})` : ''}`,
      };
    }
    return {
      segments: [{ label: 'Ø', value: formatMm(diam), accent: true }],
      copyValue: formatLengthNumber(diam),
      title: `Diameter Ø ${formatMm(diam)} · Radius R ${formatMm(entity.radius)} · Circumference ${formatMm(entity.arcLength)}`,
    };
  }

  if (entity.kind === 'curve') {
    if (!(entity.length > 1e-6)) return null;
    return {
      segments: [{ label: '', value: formatMm(entity.length), accent: true }],
      copyValue: formatLengthNumber(entity.length),
      title: `Length: ${formatMm(entity.length)}`,
    };
  }

  return null;
}

/**
 * Computes an ultra-compact single-value readout ONLY when edges, sketch lines, circles, arcs,
 * or splines are selected. Faces and bodies return `null`.
 */
export function computeEdgeSelectionReadout(
  items: readonly SelectionItem[],
  doc: DocumentModel,
  solids: TessellatedSolid[],
): EdgeReadoutSummary | null {
  if (items.length === 0) return null;

  const entities: MeasureEntity[] = [];
  for (const item of items) {
    const resolved = resolveCurveSelectionItem(item, doc, solids);
    if (!resolved) return null; // Only show when the selection is strictly edges/curves
    entities.push(resolved);
    if (entities.length >= 64) break;
  }
  if (entities.length === 0) return null;

  if (entities.length === 1) {
    return formatSingleCurveReadout(entities[0]);
  }

  if (entities.length === 2) {
    const pair = measurePair(entities[0], entities[1]);
    return {
      segments: [{ label: '', value: pair.primaryValue, accent: true }],
      copyValue: pair.primaryCopyValue,
      title: `${pair.summaryTitle}: ${pair.primaryValue}`,
    };
  }

  let totalLength = 0;
  for (const e of entities) {
    const l = curveLengthMm(e);
    if (l == null) return null;
    totalLength += l;
  }
  if (!(totalLength > 1e-6)) return null;
  return {
    segments: [{ label: 'Σ', value: formatMm(totalLength), accent: true }],
    copyValue: formatLengthNumber(totalLength),
    title: `Total length (${entities.length} edges): ${formatMm(totalLength)}`,
  };
}
