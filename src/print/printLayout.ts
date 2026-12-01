/**
 * Per-design print layout. The plate, quality, format and every part's place and
 * turn are kept in localStorage under the design's id, so closing the dialog by
 * accident does not throw the setup away. The design file itself is untouched.
 */
import { PRINT_QUALITIES, type MirrorPlane, type PrintFormat, type PrintQuality } from './printMesh';
import type { PlateSize, PrintPlate } from './printMath';
import type { PrintPaintColor } from './printPaint';

export interface PrintLayoutBody {
  selected: boolean;
  quaternion: [number, number, number, number];
  /** Footprint centre on the plate, mm. */
  position: [number, number];
  /** Model-space mirror planes, applied in order to the base mesh. */
  mirrors: MirrorPlane[];
  /** Plate id the part belongs to (defaults to first plate when omitted). */
  plateId?: string;
  /** Design body id for duplicated/pasted copies on the plate. */
  sourceBodyId?: string;
  /** Display name for duplicated/pasted copies on the plate. */
  name?: string;
  /** Run-length encoded per-triangle paint slot assignments `[slot, count][]`. */
  paintRuns?: [number, number][];
}

export interface PrintLayout {
  version: 1;
  plate: PlateSize;
  plates?: PrintPlate[];
  activePlateId?: string;
  quality: PrintQuality;
  format: PrintFormat;
  formatChosen: boolean;
  selectedIds: string[];
  paintColors?: PrintPaintColor[];
  bodies: Record<string, PrintLayoutBody>;
}

export const PRINT_LAYOUT_VERSION = 1;

export function printLayoutKey(documentId: string): string {
  return `gcad.print.${documentId}`;
}

export function serializePrintLayout(layout: PrintLayout): string {
  return JSON.stringify(layout);
}

function finiteTuple(value: unknown, length: 2 | 4): number[] | null {
  if (!Array.isArray(value) || value.length !== length) return null;
  return value.every((entry) => typeof entry === 'number' && Number.isFinite(entry)) ? value : null;
}

function parsePlateSize(raw: unknown): PlateSize | null {
  if (!raw || typeof raw !== 'object') return null;
  const plate = raw as Record<string, unknown>;
  const width = plate.width;
  const depth = plate.depth;
  const height = plate.height;
  if (
    typeof width !== 'number' ||
    typeof depth !== 'number' ||
    typeof height !== 'number' ||
    !(width >= 20 && width <= 1000 && depth >= 20 && depth <= 1000 && height >= 20 && height <= 1000)
  ) {
    return null;
  }
  return { width, depth, height };
}

/** Parse defensively: a corrupt or old entry falls back to no saved layout. */
export function parsePrintLayout(text: string | null): PrintLayout | null {
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value.version !== PRINT_LAYOUT_VERSION) return null;
  const parsedPlate = parsePlateSize(value.plate);
  if (!parsedPlate) return null;
  const { width, depth, height } = parsedPlate;

  let plates: PrintPlate[] | undefined;
  if (Array.isArray(value.plates)) {
    const valid: PrintPlate[] = [];
    for (const entry of value.plates) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      const size = parsePlateSize(item.size);
      if (typeof item.id === 'string' && item.id.length > 0 && typeof item.name === 'string' && size) {
        valid.push({ id: item.id, name: item.name, size });
      }
    }
    if (valid.length > 0) plates = valid;
  }
  const activePlateId =
    typeof value.activePlateId === 'string' && value.activePlateId.length > 0
      ? value.activePlateId
      : undefined;
  const quality = typeof value.quality === 'string' && value.quality in PRINT_QUALITIES
    ? (value.quality as PrintQuality)
    : 'standard';
  const format: PrintFormat = value.format === '3mf' ? '3mf' : 'stl';
  // Version 1 used a single selectedId; keep those layouts working.
  const selectedIds = Array.isArray(value.selectedIds)
    ? value.selectedIds.filter((id): id is string => typeof id === 'string')
    : typeof value.selectedId === 'string'
      ? [value.selectedId]
      : [];
  const bodies: Record<string, PrintLayoutBody> = {};
  const rawBodies = value.bodies;
  if (rawBodies && typeof rawBodies === 'object') {
    for (const [bodyId, entry] of Object.entries(rawBodies as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      const quaternion = finiteTuple(item.quaternion, 4);
      const position = finiteTuple(item.position, 2);
      if (!quaternion || !position) continue;
      const mirrors: MirrorPlane[] = [];
      if (Array.isArray(item.mirrors)) {
        for (const plane of item.mirrors) {
          const tuple = finiteTuple(plane, 4);
          if (tuple) mirrors.push(tuple as MirrorPlane);
        }
      }
      const plateId =
        typeof item.plateId === 'string' && item.plateId.length > 0 ? item.plateId : undefined;
      const sourceBodyId =
        typeof item.sourceBodyId === 'string' && item.sourceBodyId.length > 0
          ? item.sourceBodyId
          : undefined;
      const name =
        typeof item.name === 'string' && item.name.length > 0 ? item.name : undefined;
      let paintRuns: [number, number][] | undefined;
      if (Array.isArray(item.paintRuns)) {
        const parsedRuns: [number, number][] = [];
        for (const run of item.paintRuns) {
          if (
            Array.isArray(run) &&
            run.length === 2 &&
            typeof run[0] === 'number' &&
            Number.isInteger(run[0]) &&
            run[0] >= 0 &&
            typeof run[1] === 'number' &&
            Number.isInteger(run[1]) &&
            run[1] > 0
          ) {
            parsedRuns.push([run[0], run[1]]);
          }
        }
        if (parsedRuns.length > 0) paintRuns = parsedRuns;
      }
      bodies[bodyId] = {
        selected: item.selected === true,
        quaternion: quaternion as [number, number, number, number],
        position: position as [number, number],
        mirrors,
        ...(plateId ? { plateId } : {}),
        ...(sourceBodyId ? { sourceBodyId } : {}),
        ...(name ? { name } : {}),
        ...(paintRuns ? { paintRuns } : {}),
      };
    }
  }
  let paintColors: PrintPaintColor[] | undefined;
  if (Array.isArray(value.paintColors)) {
    const parsedColors: PrintPaintColor[] = [];
    for (const entry of value.paintColors) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      if (
        typeof item.id === 'string' &&
        item.id.length > 0 &&
        typeof item.name === 'string' &&
        typeof item.color === 'string' &&
        /^#[0-9a-fA-F]{6}$/.test(item.color)
      ) {
        parsedColors.push({ id: item.id, name: item.name, color: item.color.toLowerCase() });
      }
    }
    if (parsedColors.length > 0) paintColors = parsedColors;
  }
  return {
    version: PRINT_LAYOUT_VERSION,
    plate: { width, depth, height },
    ...(plates ? { plates } : {}),
    ...(activePlateId ? { activePlateId } : {}),
    quality,
    format,
    formatChosen: value.formatChosen === true,
    selectedIds,
    ...(paintColors ? { paintColors } : {}),
    bodies,
  };
}

type LayoutStorage = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): LayoutStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function readPrintLayout(
  documentId: string,
  storage: LayoutStorage | null = defaultStorage(),
): PrintLayout | null {
  if (!storage) return null;
  try {
    return parsePrintLayout(storage.getItem(printLayoutKey(documentId)));
  } catch {
    return null;
  }
}

export function writePrintLayout(
  documentId: string,
  layout: PrintLayout,
  storage: LayoutStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(printLayoutKey(documentId), serializePrintLayout(layout));
  } catch {
    // A full or private storage leaves the dialog working, just not remembered.
  }
}
