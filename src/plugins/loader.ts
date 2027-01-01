/**
 * Safe, zero-dependency JavaScript plugin loader & validator (`src/plugins/loader.ts`).
 *
 * Works identically on the main thread, inside the Geometry Web Worker, and in Node/Vitest.
 * Accepts standard single-file JS plugins using:
 *   - `export default { ... }`
 *   - `module.exports = { ... }`
 *   - `definePlugin({ ... })`
 */
import type { KernoPluginDef, PluginInputDef } from './types';

const VALID_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const VALID_INPUT_TYPES = new Set([
  'length',
  'angle',
  'number',
  'text',
  'color',
  'boolean',
  'select',
  'face',
  'faces',
  'edges',
  'body',
  'bodies',
  'features',
  'plane',
  'point',
  'pointPair',
  'axis',
  'path',
  'profile',
  'alignPick',
]);

/**
 * Rewrite top-level `export default` into a local returnable assignment so plain ES-module
 * `.js` plugin files can be evaluated inside a restricted function scope without network/Blob
 * imports (which also keeps Node/Vitest and Web Worker execution 100% identical).
 */
function transformPluginSource(raw: string): string {
  const trimmed = raw.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    throw new Error('Plugin source is empty.');
  }
  if (/\bimport\s+[\s\S]*?\bfrom\b|\bimport\s*\(/.test(trimmed)) {
    throw new Error(
      'External `import` statements are not supported in single-file plugins yet. Use the built-in `api` helpers passed to `build(inputs, api)`.',
    );
  }
  if (/\beval\s*\(/.test(trimmed)) {
    throw new Error('`eval()` is not allowed inside Kerno plugins.');
  }
  // Support `export default ...`
  const transformed = trimmed.replace(/\bexport\s+default\b/, 'module.exports =');
  return `
    "use strict";
    let __defined = undefined;
    const module = { exports: undefined };
    const exports = module.exports;
    const definePlugin = (def) => { __defined = def; return def; };
    ${transformed}
    return __defined !== undefined ? __defined : module.exports;
  `;
}

function validateInputDef(raw: unknown, idx: number): PluginInputDef {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`inputs[${idx}] must be an object.`);
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(obj.id)) {
    throw new Error(`inputs[${idx}].id must be a valid identifier (e.g. "length").`);
  }
  if (typeof obj.label !== 'string' || !obj.label.trim()) {
    throw new Error(`inputs[${idx}].label must be a non-empty string.`);
  }
  if (typeof obj.type !== 'string' || !VALID_INPUT_TYPES.has(obj.type)) {
    throw new Error(
      `inputs[${idx}].type "${String(obj.type)}" is invalid. Expected one of: length, angle, number, text, boolean, select, face.`,
    );
  }
  if (obj.type === 'select') {
    if (!Array.isArray(obj.options) || obj.options.length === 0) {
      throw new Error(`inputs[${idx}] ("${obj.id}") of type "select" must define non-empty options.`);
    }
    for (let j = 0; j < obj.options.length; j += 1) {
      const opt = obj.options[j] as Record<string, unknown> | null;
      if (!opt || typeof opt.value !== 'string' || typeof opt.label !== 'string') {
        throw new Error(`inputs[${idx}].options[${j}] must have string value and label.`);
      }
    }
  }
  return obj as unknown as PluginInputDef;
}

export function validatePluginDef(raw: unknown): KernoPluginDef {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Plugin must export an object (e.g. `export default { id, name, inputs, build }`).');
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !VALID_ID_RE.test(obj.id.trim())) {
    throw new Error(
      'Plugin `id` must be 2–64 lowercase letters, digits, ".", "_", or "-" (e.g. "sample-box").',
    );
  }
  if (typeof obj.name !== 'string' || !obj.name.trim()) {
    throw new Error('Plugin `name` must be a non-empty string.');
  }
  if (!Array.isArray(obj.inputs)) {
    throw new Error('Plugin `inputs` must be an array.');
  }
  const seenIds = new Set<string>();
  const inputs: PluginInputDef[] = obj.inputs.map((inp, idx) => {
    const validated = validateInputDef(inp, idx);
    if (seenIds.has(validated.id)) {
      throw new Error(`Duplicate input id "${validated.id}".`);
    }
    seenIds.add(validated.id);
    return validated;
  });
  const kind: 'solid' | 'sketch' = obj.kind === 'sketch' ? 'sketch' : 'solid';
  if (kind === 'sketch') {
    if (typeof obj.buildSketch !== 'function' && typeof obj.build !== 'function') {
      throw new Error('Sketch plugin must define a `buildSketch(inputs, api)` (or `build`) function.');
    }
  } else if (typeof obj.build !== 'function') {
    throw new Error('Plugin must define a `build(inputs, api)` function.');
  }

  return {
    id: obj.id.trim(),
    name: obj.name.trim(),
    ...(kind === 'sketch' ? { kind: 'sketch' as const } : {}),
    version: typeof obj.version === 'string' && obj.version.trim() ? obj.version.trim() : '1.0.0',
    category: typeof obj.category === 'string' && obj.category.trim() ? obj.category.trim() : kind === 'sketch' ? 'Sketch' : 'Plugins',
    description: typeof obj.description === 'string' ? obj.description.trim() : '',
    iconSvg: typeof obj.iconSvg === 'string' ? obj.iconSvg : undefined,
    color:
      typeof obj.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(obj.color.trim())
        ? obj.color.trim()
        : undefined,
    livePreview: typeof obj.livePreview === 'boolean' ? obj.livePreview : undefined,
    meshMode:
      obj.meshMode === 'optional' || obj.meshMode === 'default' ? obj.meshMode : undefined,
    inputs,
    ...(typeof obj.build === 'function' ? { build: obj.build as KernoPluginDef['build'] } : {}),
    ...(typeof obj.buildSketch === 'function'
      ? { buildSketch: obj.buildSketch as KernoPluginDef['buildSketch'] }
      : {}),
  };
}

/**
 * Compile and validate a single-file `.js` plugin inside a shadowed scope that hides
 * browser/network/storage globals.
 */
export function compilePluginSource(source: string): KernoPluginDef {
  const body = transformPluginSource(source);
  const shadowedGlobals = [
    'window',
    'document',
    'globalThis',
    'self',
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'localStorage',
    'sessionStorage',
    'indexedDB',
    'importScripts',
    'Function',
    'process',
    'require',
  ];
  let evaluated: unknown;
  try {
    const factory = new Function(...shadowedGlobals, body);
    evaluated = factory(...shadowedGlobals.map(() => undefined));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Plugin syntax/load error: ${msg}`);
  }
  return validatePluginDef(evaluated);
}

export function defaultPluginInputValues(def: KernoPluginDef): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const inp of def.inputs) {
    switch (inp.type) {
      case 'length':
        out[inp.id] = typeof inp.default === 'number' ? String(inp.default) : String(inp.default ?? '20');
        break;
      case 'angle':
        out[inp.id] = typeof inp.default === 'number' ? String(inp.default) : String(inp.default ?? '0');
        break;
      case 'number':
        out[inp.id] = Number.isFinite(inp.default) ? inp.default : 1;
        break;
      case 'text':
        out[inp.id] = String(inp.default ?? '');
        break;
      case 'color':
        out[inp.id] = typeof inp.default === 'string' && /^#[0-9a-fA-F]{6}$/.test(inp.default) ? inp.default : '#18181b';
        break;
      case 'boolean':
        out[inp.id] = Boolean(inp.default);
        break;
      case 'select': {
        const firstOpt = inp.options[0]?.value ?? '';
        out[inp.id] = String(inp.default ?? firstOpt);
        break;
      }
      case 'face':
      case 'body':
      case 'plane':
      case 'point':
      case 'pointPair':
      case 'path':
      case 'alignPick':
        out[inp.id] = null;
        break;
      case 'profile':
        out[inp.id] = inp.multiple ? [] : null;
        break;
      case 'axis': {
        const d = inp.defaultDatum;
        if (d === 'x' || d === 'y' || d === 'z') {
          const dir: [number, number, number] = d === 'x' ? [1, 0, 0] : d === 'y' ? [0, 1, 0] : [0, 0, 1];
          out[inp.id] = { kind: 'datum', datum: d, label: d.toUpperCase(), origin: [0, 0, 0], direction: dir };
        } else {
          out[inp.id] = null;
        }
        break;
      }
      case 'faces':
      case 'edges':
      case 'bodies':
      case 'features':
        out[inp.id] = [];
        break;
    }
  }
  return out;
}
