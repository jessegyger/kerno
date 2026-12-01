/**
 * What the model reads after a command. A bare "Done" hides whether the tool
 * was consumed, which way an extrude went, and whether a delete broke something.
 */
import type { DocumentModel, FeatureNode } from '../../core/document/types';
import { asExprString } from '../../core/expressions/parameters';

function record(params: unknown): Record<string, unknown> {
  return params && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
}

function referencesId(feature: FeatureNode, id: string): boolean {
  if (!id) return false;
  return JSON.stringify({ params: feature.params, refs: feature.refs }).includes(`"${id}"`);
}

export function describeDelete(before: DocumentModel, after: DocumentModel, id: string): string {
  const removed = before.features.find((feature) => feature.id === id);
  if (!removed) return `No feature '${id}' was removed.`;
  const dependents = after.features.filter((feature) => referencesId(feature, removed.id));
  const later = dependents.length === 0
    ? 'No later feature referenced it.'
    : `Dependents that still reference it and will break: ${dependents
        .map((feature) => `${feature.name} (${feature.type}, ${feature.id})`)
        .join(', ')}.`;
  return `Removed ${removed.name} (${removed.type}, ${removed.id}). ${later}`;
}

export function describeCombine(params: unknown): string {
  const value = record(params);
  const operation = value.operation === 'cut' || value.operation === 'intersect' ? value.operation : 'join';
  const targets = Array.isArray(value.targetBodies) ? value.targetBodies.join(', ') : 'the target';
  const tools = Array.isArray(value.toolBodies) ? value.toolBodies.join(', ') : 'the tool';
  const consumed = value.keepTools === true
    ? 'keepTools is on, so the tool bodies stay in the model.'
    : 'keepTools is off, so the tool was consumed and removed.';
  const faces = operation === 'join'
    ? 'The join adds the tool faces onto the target.'
    : operation === 'cut'
      ? 'The cut removes the tool volume from the target.'
      : 'The intersect keeps only the shared volume.';
  return `Combine ${operation}: target ${targets}, tool ${tools}. ${consumed} ${faces}`;
}

function planeWay(plane: unknown): string {
  if (plane === 'xy') return 'the XY normal: +Z when distance is positive, -Z when it is negative';
  if (plane === 'xz') return 'the XZ normal: -Y when distance is positive, +Y when it is negative';
  if (plane === 'yz') return 'the YZ normal: +X when distance is positive, -X when it is negative';
  return 'the sketch normal. Positive distance follows that normal, negative goes the opposite way';
}

export function describeExtrude(after: DocumentModel, params: unknown): string {
  const value = record(params);
  const span = value.span === 'symmetric' || value.span === 'two' ? value.span : 'one';
  const profiles = Array.isArray(value.profiles) ? value.profiles : [];
  const first = profiles[0] && typeof profiles[0] === 'object' ? (profiles[0] as { sketch?: unknown }).sketch : undefined;
  const sketch = after.features.find(
    (feature) => feature.type === 'sketch' && (feature.id === first || feature.name === first),
  );
  const rawDistance = value.distance;
  const distance =
    typeof rawDistance === 'string' || typeof rawDistance === 'number'
      ? String(rawDistance)
      : rawDistance && typeof rawDistance === 'object' && 'expr' in rawDistance
        ? String((rawDistance as { expr: unknown }).expr)
        : 'the given distance';
  const way = span === 'one'
    ? `Span one goes only one way, along ${planeWay(sketch?.params.plane)}.`
    : span === 'symmetric'
      ? 'Span symmetric goes both ways from the sketch plane.'
      : 'Span two uses distance one way and distance2 the other way.';
  return `Extruded by ${distance}. That distance is the driving dimension on the extrude. ${way} Side faces are side.posX (+X), side.negX, side.posY, side.negY, side.posZ, and side.negZ.`;
}

function describeParamSet(before: DocumentModel, after: DocumentModel, params: unknown): string {
  const value = record(params);
  const id = typeof value.id === 'string' ? value.id : '';
  const name = typeof value.name === 'string' ? value.name.trim().toLowerCase() : '';
  const param =
    (id ? after.parameters[id] : undefined) ??
    Object.values(after.parameters).find((entry) => entry.name.toLowerCase() === name);
  if (!param) return 'Done. This change is one undo step.';
  const action = before.parameters[param.id] ? 'Updated' : 'Created';
  return `${action} variable ${param.name} (${param.id}) = ${asExprString(param.expr)} (${param.unitKind}). This change is one undo step.`;
}

function addedIds(beforeItems: unknown, afterItems: unknown): string[] {
  const beforeArr = Array.isArray(beforeItems) ? beforeItems : [];
  const afterArr = Array.isArray(afterItems) ? afterItems : [];
  const seen = new Set(
    beforeArr
      .map((item) => (item && typeof item === 'object' && 'id' in item ? String((item as { id: unknown }).id) : ''))
      .filter((id) => id.length > 0),
  );
  return afterArr
    .map((item) => (item && typeof item === 'object' && 'id' in item ? String((item as { id: unknown }).id) : ''))
    .filter((id) => id.length > 0 && !seen.has(id));
}

function describeSketchOffset(before: DocumentModel, after: DocumentModel, params: unknown): string {
  const sketchKey = String(record(params).sketch ?? '');
  const beforeSketch = before.features.find(
    (feature) => feature.type === 'sketch' && (feature.id === sketchKey || feature.name === sketchKey),
  );
  const afterSketch = after.features.find(
    (feature) => feature.type === 'sketch' && (feature.id === sketchKey || feature.name === sketchKey),
  );
  const parts: string[] = ['Done.'];
  if (beforeSketch && afterSketch) {
    const newLines = addedIds(beforeSketch.params.lines, afterSketch.params.lines);
    if (newLines.length > 0) parts.push(`New lines: ${newLines.join(', ')}.`);
    const beforeDims =
      beforeSketch.params.dimensions && typeof beforeSketch.params.dimensions === 'object'
        ? Object.keys(beforeSketch.params.dimensions as Record<string, unknown>)
        : [];
    const afterDims =
      afterSketch.params.dimensions && typeof afterSketch.params.dimensions === 'object'
        ? Object.keys(afterSketch.params.dimensions as Record<string, unknown>)
        : [];
    const seenDims = new Set(beforeDims);
    const newDims = afterDims.filter((id) => !seenDims.has(id));
    if (newDims.length > 0) parts.push(`Offset dimensions: ${newDims.join(', ')}.`);
  }
  parts.push('The sketch geometry is still the profile. This change is one undo step.');
  return parts.join(' ');
}

export function describeCommand(name: string, params: unknown, before: DocumentModel, after: DocumentModel): string {
  if (name === 'feature.delete') return describeDelete(before, after, String(record(params).id ?? ''));
  if (name === 'solid.combine') return describeCombine(params);
  if (name === 'solid.extrude') return describeExtrude(after, params);
  if (name === 'param.set') return describeParamSet(before, after, params);
  if (name === 'param.rename') {
    const param = after.parameters[String(record(params).id ?? '')];
    if (param) return `Renamed variable to ${param.name} (${param.id}). This change is one undo step.`;
  }
  if (name === 'param.delete') {
    const removed = before.parameters[String(record(params).id ?? '')];
    if (removed) return `Deleted variable ${removed.name} (${removed.id}). This change is one undo step.`;
  }
  if (name === 'sketch.create') {
    const beforeIds = new Set(before.features.map((feature) => feature.id));
    const created = after.features.find((feature) => feature.type === 'sketch' && !beforeIds.has(feature.id));
    const id = created?.id ?? '';
    const label = created ? `${created.name} (${id})` : 'the new sketch';
    const lines = Array.isArray(created?.params.lines) ? created.params.lines : [];
    const lineIds = lines
      .map((line) => (line && typeof line === 'object' && 'id' in line ? String(line.id) : ''))
      .filter((lineId) => lineId.length > 0);
    if (lineIds.length > 0) {
      return `Created sketch ${label}. Use this id for later sketch commands. Do not invent an id. Lines: ${lineIds.join(', ')}. A rectangle has two driving dimensions, width and height, not one on each line. Change a dimension to resize the solid. This change is one undo step.`;
    }
    return `Created sketch ${label}. Use this id for later sketch commands. Do not invent an id. The outline loop is still the profile and can be edited by loop and segment index. This change is one undo step.`;
  }
  if (name === 'sketch.offset') return describeSketchOffset(before, after, params);
  if (name === 'sketch.fillet' || name === 'sketch.chamfer' || name === 'sketch.mirror') {
    return 'Done. The sketch geometry is still the profile. This change is one undo step.';
  }
  return 'Done. This change is one undo step.';
}
