import { toExpression } from '../expressions/parameters';
import { materializeOutlineSketches } from '../../sketch/outlineProfile';
import { DocumentModel, Expression, UnitKind } from './types';

export const CURRENT_FORMAT_VERSION = 2;

const TRANSIENT_DOC_KEYS = new Set([
  'solids',
  'previewSolids',
  'selection',
  'camera',
  'kernelStatus',
  'tessellation',
  'previewMeshes',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function asExprObject(value: unknown, unit: UnitKind): Expression | unknown {
  if (typeof value === 'string') return toExpression(value, unit);
  if (isRecord(value) && typeof value.expr === 'string') {
    return {
      ...value,
      expr: value.expr,
      unit: typeof value.unit === 'string' ? (value.unit as UnitKind) : unit,
    };
  }
  return value;
}

function migrateSketchParamsV1ToV2(params: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...params };
  if (Array.isArray(params.lines)) {
    next.lines = params.lines.map((line) => {
      if (!isRecord(line)) return line;
      return {
        ...line,
        ...(line.length !== undefined ? { length: asExprObject(line.length, 'length') } : {}),
        ...(line.angle !== undefined ? { angle: asExprObject(line.angle, 'angle') } : {}),
      };
    });
  }
  if (Array.isArray(params.circles)) {
    next.circles = params.circles.map((circle) => {
      if (!isRecord(circle)) return circle;
      return {
        ...circle,
        ...(circle.radius !== undefined ? { radius: asExprObject(circle.radius, 'length') } : {}),
      };
    });
  }
  if (isRecord(params.dimensions)) {
    const dims: Record<string, unknown> = {};
    for (const [id, dim] of Object.entries(params.dimensions)) {
      if (!isRecord(dim)) {
        dims[id] = dim;
        continue;
      }
      const unit: UnitKind = dim.kind === 'angle' ? 'angle' : 'length';
      dims[id] = {
        ...dim,
        ...(dim.expr !== undefined ? { expr: asExprObject(dim.expr, unit) } : {}),
      };
    }
    next.dimensions = dims;
  }
  // Arcs stay raw numbers (start, end, mid) per spec.
  return next;
}

function migrateFeatureV1ToV2(feature: unknown): unknown {
  if (!isRecord(feature)) return feature;
  const params = isRecord(feature.params) ? feature.params : {};
  let nextParams = params;
  if (feature.type === 'sketch') {
    nextParams = migrateSketchParamsV1ToV2(params);
  } else if (feature.type === 'solid.extrude') {
    nextParams = {
      ...params,
      ...(params.distance !== undefined ? { distance: asExprObject(params.distance, 'length') } : {}),
      ...(params.distance2 !== undefined ? { distance2: asExprObject(params.distance2, 'length') } : {}),
    };
  } else if (feature.type === 'solid.revolve') {
    nextParams = {
      ...params,
      ...(params.angle !== undefined ? { angle: asExprObject(params.angle, 'angle') } : {}),
      ...(params.angle2 !== undefined ? { angle2: asExprObject(params.angle2, 'angle') } : {}),
    };
  } else if (feature.type === 'solid.fillet') {
    nextParams = {
      ...params,
      ...(params.radius !== undefined ? { radius: asExprObject(params.radius, 'length') } : {}),
    };
  } else if (feature.type === 'solid.chamfer') {
    nextParams = {
      ...params,
      ...(params.distance1 !== undefined ? { distance1: asExprObject(params.distance1, 'length') } : {}),
      ...(params.distance2 !== undefined ? { distance2: asExprObject(params.distance2, 'length') } : {}),
    };
  } else if (feature.type === 'solid.box') {
    nextParams = {
      ...params,
      ...(params.width !== undefined ? { width: asExprObject(params.width, 'length') } : {}),
      ...(params.depth !== undefined ? { depth: asExprObject(params.depth, 'length') } : {}),
      ...(params.height !== undefined ? { height: asExprObject(params.height, 'length') } : {}),
    };
  }
  if (nextParams === params) return feature;
  return { ...feature, params: nextParams };
}

/**
 * Pure v1 -> v2 migration.
 * Preserves unknown fields on the document, parameters, and features.
 */
export function migrateV1ToV2(raw: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...raw, formatVersion: 2 };

  if (isRecord(raw.parameters)) {
    const parameters: Record<string, unknown> = {};
    for (const [id, param] of Object.entries(raw.parameters)) {
      if (!isRecord(param)) {
        parameters[id] = param;
        continue;
      }
      const unitKind = (typeof param.unitKind === 'string' ? param.unitKind : 'length') as UnitKind;
      parameters[id] = {
        ...param,
        ...(param.expr !== undefined ? { expr: asExprObject(param.expr, unitKind) } : {}),
      };
    }
    next.parameters = parameters;
  }

  if (Array.isArray(raw.features)) {
    next.features = raw.features.map(migrateFeatureV1ToV2);
  }

  return next;
}

export function migrateDocument(raw: unknown): DocumentModel {
  if (!isRecord(raw)) {
    throw new Error('Invalid .krno/.gcad document: expected a JSON object.');
  }
  let current: Record<string, unknown> = raw;
  const version = typeof current.formatVersion === 'number' ? current.formatVersion : 1;
  if (version > CURRENT_FORMAT_VERSION) {
    throw new Error(`Unsupported .krno/.gcad formatVersion ${version} (max supported: ${CURRENT_FORMAT_VERSION}).`);
  }
  if (version < 2) {
    current = migrateV1ToV2(current);
  }
  return materializeOutlineSketches(current as unknown as DocumentModel);
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const prop = value[key];
      if (prop !== undefined) {
        out[key] = canonicalize(prop);
      }
    }
    return out;
  }
  return value;
}

/**
 * Serializes a DocumentModel to canonical .gcad JSON:
 * - Strips transient runtime caches if accidentally attached
 * - Preserves formatVersion, rollbackIndex, BodyMeta rows, and unknown fields
 * - Stable sorted key order, 2-space indent
 */
export function serializeGcad(doc: DocumentModel): string {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(doc as unknown as Record<string, unknown>)) {
    if (TRANSIENT_DOC_KEYS.has(key)) continue;
    clean[key] = value;
  }
  clean.formatVersion = doc.formatVersion ?? CURRENT_FORMAT_VERSION;
  return `${JSON.stringify(canonicalize(clean), null, 2)}\n`;
}

/**
 * Parses a .gcad JSON string and runs document migrations, preserving unknown fields.
 */
export function parseGcad(json: string): DocumentModel {
  const parsed: unknown = JSON.parse(json);
  if (!isRecord(parsed)) {
    throw new Error('Invalid .krno/.gcad file: root must be a JSON object.');
  }
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (TRANSIENT_DOC_KEYS.has(key)) continue;
    clean[key] = value;
  }
  return migrateDocument(clean);
}
