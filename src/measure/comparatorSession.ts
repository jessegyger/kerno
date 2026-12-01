/**
 * Comparator session store & standalone design/CAD/STL loader.
 * Loads any GCAD design, STEP/IGES/BREP/SMB/USD file, or STL mesh into an
 * isolated floating 3D window equipped with Measure-only picking & readouts.
 */
import { create } from 'zustand';
import { apiGetCloudDesign } from '../cloud/client';
import { useDocumentStore } from '../core/commands/store';
import { parseGcad } from '../core/document/format';
import type { DocumentModel } from '../core/document/types';
import { readDesignDisplayMesh, readDesignJson, sortedDesigns } from '../core/io/designLibrary';
import { decodeDisplayMesh } from '../core/io/displayMesh';
import { createEmptyNameTable } from '../core/naming/names';
import type { TessellatedEdgeWire, TessellatedFaceMesh, TessellatedSolid } from '../kernel/adapter';
import { previewImportFile, tessellateDocumentSolids, useKernelStore } from '../kernel/client';
import { useDesignStore } from '../session/designStore';
import { computeDocumentRecipeHash } from '../session/meshCache';
import {
  measurePair,
  measureSingle,
  type MeasureEntity,
  type MeasureResult,
} from './measureMath';

const EMPTY_MEMORY: TessellatedSolid['memory'] = {
  used: 0,
  heap: 0,
  limit: 0,
  handles: 0,
  crashes: 0,
};

export const COMPARATOR_ACCEPT_ATTR =
  '.krno,.gcad,.json,.step,.stp,.igs,.iges,.brep,.smb,.smp,.usd,.usda,.stl';

function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(i + chunk, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function stlBytesToTessellatedSolid(bytes: Uint8Array, name: string): TessellatedSolid[] {
  const textHead = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 256)));
  const looksBinary =
    bytes.byteLength >= 84 &&
    (() => {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const count = view.getUint32(80, true);
      return 84 + count * 50 === bytes.byteLength;
    })();

  const positionsList: number[] = [];
  const normalsList: number[] = [];
  const indicesList: number[] = [];

  if (looksBinary) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const triCount = view.getUint32(80, true);
    for (let t = 0; t < triCount; t += 1) {
      const off = 84 + t * 50;
      const ax = view.getFloat32(off + 12, true);
      const ay = view.getFloat32(off + 16, true);
      const az = view.getFloat32(off + 20, true);
      const bx = view.getFloat32(off + 24, true);
      const by = view.getFloat32(off + 28, true);
      const bz = view.getFloat32(off + 32, true);
      const cx = view.getFloat32(off + 36, true);
      const cy = view.getFloat32(off + 40, true);
      const cz = view.getFloat32(off + 44, true);

      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = cx - ax;
      const vy = cy - ay;
      const vz = cz - az;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-12) {
        nx /= len;
        ny /= len;
        nz /= len;
      } else {
        nx = view.getFloat32(off, true);
        ny = view.getFloat32(off + 4, true);
        nz = view.getFloat32(off + 8, true);
      }

      const base = t * 3;
      positionsList.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      normalsList.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
      indicesList.push(base, base + 1, base + 2);
    }
  } else if (/^\s*solid/i.test(textHead)) {
    const text = new TextDecoder().decode(bytes);
    const matches = text.matchAll(
      /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g,
    );
    const verts: number[] = [];
    for (const m of matches) {
      const x = Number(m[1]);
      const y = Number(m[2]);
      const z = Number(m[3]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        verts.push(x, y, z);
      }
    }
    const triCount = Math.floor(verts.length / 9);
    for (let t = 0; t < triCount; t += 1) {
      const i = t * 9;
      const ax = verts[i]!;
      const ay = verts[i + 1]!;
      const az = verts[i + 2]!;
      const bx = verts[i + 3]!;
      const by = verts[i + 4]!;
      const bz = verts[i + 5]!;
      const cx = verts[i + 6]!;
      const cy = verts[i + 7]!;
      const cz = verts[i + 8]!;
      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = cx - ax;
      const vy = cy - ay;
      const vz = cz - az;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      const base = t * 3;
      positionsList.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      normalsList.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
      indicesList.push(base, base + 1, base + 2);
    }
  } else {
    throw new Error('Could not parse STL mesh.');
  }

  if (indicesList.length === 0) {
    throw new Error('STL file contains no triangles.');
  }

  const positions = new Float32Array(positionsList);
  const normals = new Float32Array(normalsList);
  const indices = new Uint32Array(indicesList);

  // Extract crease / boundary edges (dihedral angle > 28 deg or single-sided)
  const edgeMap = new Map<string, { ax: number; ay: number; az: number; bx: number; by: number; bz: number; n1: [number, number, number]; count: number; sharp: boolean }>();
  const keyPt = (x: number, y: number, z: number) =>
    `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
  const triCount = indices.length / 3;
  for (let t = 0; t < triCount; t += 1) {
    const i0 = t * 3;
    const n: [number, number, number] = [normals[i0 * 3]!, normals[i0 * 3 + 1]!, normals[i0 * 3 + 2]!];
    for (let e = 0; e < 3; e += 1) {
      const aIdx = (i0 + e) * 3;
      const bIdx = (i0 + ((e + 1) % 3)) * 3;
      const ax = positions[aIdx]!;
      const ay = positions[aIdx + 1]!;
      const az = positions[aIdx + 2]!;
      const bx = positions[bIdx]!;
      const by = positions[bIdx + 1]!;
      const bz = positions[bIdx + 2]!;
      const ka = keyPt(ax, ay, az);
      const kb = keyPt(bx, by, bz);
      const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const existing = edgeMap.get(k);
      if (!existing) {
        edgeMap.set(k, { ax, ay, az, bx, by, bz, n1: n, count: 1, sharp: false });
      } else {
        existing.count += 1;
        const dot = existing.n1[0] * n[0] + existing.n1[1] * n[1] + existing.n1[2] * n[2];
        if (dot < 0.88) existing.sharp = true;
      }
    }
  }

  const edges: TessellatedEdgeWire[] = [];
  let edgeIdx = 0;
  for (const item of edgeMap.values()) {
    if (item.count === 1 || item.sharp) {
      edges.push({
        edgeName: `stl_edge_${edgeIdx++}`,
        points: new Float32Array([item.ax, item.ay, item.az, item.bx, item.by, item.bz]),
      });
    }
  }

  const face: TessellatedFaceMesh = {
    faceName: name || 'stl_mesh',
    geomType: 'nurbs',
    positions,
    normals,
    indices,
  };

  return [
    {
      bodyId: 'stl_body_0',
      faces: [face],
      edges,
      volume: 0,
      memory: EMPTY_MEMORY,
      nameTable: createEmptyNameTable(),
    },
  ];
}

function visibleSolidsForDoc(doc: DocumentModel, solids: readonly TessellatedSolid[]): TessellatedSolid[] {
  return solids.filter((s) => doc.bodies[s.bodyId]?.visible !== false);
}

function computeComparatorResult(selections: MeasureEntity[]): MeasureResult | null {
  if (selections.length === 0) return null;
  if (selections.length === 1) return measureSingle(selections[0]!);
  return measurePair(selections[0]!, selections[1]!);
}

let loadSeq = 0;

export interface ComparatorState {
  open: boolean;
  minimized: boolean;
  enabled: boolean;
  loading: boolean;
  error: string | null;
  title: string;
  sourceInfo: string;
  solids: TessellatedSolid[];
  selections: MeasureEntity[];
  hovered: MeasureEntity | null;
  result: MeasureResult | null;
  copiedHint: string | null;
  fitSeq: number;

  openWindow: () => void;
  minimizeWindow: () => void;
  restoreWindow: () => void;
  closeWindow: () => void;
  setEnabled: (enabled: boolean) => void;
  triggerFit: () => void;
  openSavedDesign: (designId: string, fallbackName?: string) => Promise<void>;
  openFile: (file: File) => Promise<void>;
  selectEntity: (entity: MeasureEntity) => void;
  setHovered: (entity: MeasureEntity | null) => void;
  removeSelection: (index: number) => void;
  clearSelections: () => void;
  copyValue: (value: string, label?: string) => void;
}

export const useComparatorStore = create<ComparatorState>((set, get) => ({
  open: false,
  minimized: false,
  enabled: false,
  loading: false,
  error: null,
  title: 'Comparator',
  sourceInfo: '',
  solids: [],
  selections: [],
  hovered: null,
  result: null,
  copiedHint: null,
  fitSeq: 0,

  openWindow: () => set({ open: true, minimized: false, enabled: true }),

  minimizeWindow: () => set({ minimized: true, enabled: false }),

  restoreWindow: () => set({ open: true, minimized: false, enabled: true }),

  closeWindow: () => {
    loadSeq += 1;
    set({
      open: false,
      minimized: false,
      enabled: false,
      loading: false,
      error: null,
      title: 'Comparator',
      sourceInfo: '',
      solids: [],
      selections: [],
      hovered: null,
      result: null,
      copiedHint: null,
    });
  },

  setEnabled: (enabled) => {
    if (get().enabled === enabled) return;
    set({ enabled });
  },

  triggerFit: () => set((s) => ({ fitSeq: s.fitSeq + 1 })),

  openSavedDesign: async (designId, fallbackName) => {
    const seq = ++loadSeq;
    const summary = sortedDesigns(useDesignStore.getState().index).find((d) => d.id === designId);
    const title = summary?.name || fallbackName || 'Design';

    set({
      open: true,
      minimized: false,
      enabled: true,
      loading: true,
      error: null,
      title,
      sourceInfo: 'Kerno Design',
      selections: [],
      result: null,
    });

    try {
      // Fast path: currently active design in editor
      if (designId === useDesignStore.getState().activeId) {
        const doc = useDocumentStore.getState().document;
        const activeSolids = useKernelStore.getState().solids;
        if (activeSolids.length > 0 && !useKernelStore.getState().hydratedFromCache) {
          if (seq !== loadSeq) return;
          set((s) => ({
            loading: false,
            solids: visibleSolidsForDoc(doc, activeSolids),
            title: doc.name || title,
            fitSeq: s.fitSeq + 1,
          }));
          return;
        }
      }

      let rawJson = await readDesignJson(designId);
      if (!rawJson) {
        const remote = await apiGetCloudDesign(designId);
        rawJson = remote.documentJson;
      }
      if (!rawJson) throw new Error('Design file could not be read.');
      const doc = parseGcad(rawJson);
      if (seq !== loadSeq) return;

      // Instant display-mesh preview if cached while full B-rep compiles
      const expectedHash = computeDocumentRecipeHash(doc);
      const cachedBytes = await readDesignDisplayMesh(designId).catch(() => null);
      if (cachedBytes && seq === loadSeq) {
        const decoded = decodeDisplayMesh(cachedBytes, expectedHash);
        if (decoded && decoded.length > 0) {
          set((s) => ({
            solids: visibleSolidsForDoc(doc, decoded),
            title: doc.name || title,
            fitSeq: s.fitSeq + 1,
          }));
        }
      }

      const rebuilt = await tessellateDocumentSolids(doc);
      if (seq !== loadSeq) return;
      const hadSolidsBefore = get().solids.length > 0;
      set((s) => ({
        loading: false,
        solids: visibleSolidsForDoc(doc, rebuilt),
        title: doc.name || title,
        fitSeq: hadSolidsBefore ? s.fitSeq : s.fitSeq + 1,
      }));
    } catch (err) {
      if (seq !== loadSeq) return;
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  openFile: async (file) => {
    const seq = ++loadSeq;
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const cleanTitle = file.name.replace(/\.[^.]+$/, '') || file.name;

    set({
      open: true,
      minimized: false,
      enabled: true,
      loading: true,
      error: null,
      title: cleanTitle,
      sourceInfo: ext ? `${ext.toUpperCase()} File` : 'File',
      selections: [],
      result: null,
      solids: [],
    });

    try {
      if (ext === 'krno' || ext === 'gcad' || ext === 'json') {
        const doc = parseGcad(await file.text());
        const rebuilt = await tessellateDocumentSolids(doc);
        if (seq !== loadSeq) return;
        set((s) => ({
          loading: false,
          solids: visibleSolidsForDoc(doc, rebuilt),
          title: doc.name || cleanTitle,
          sourceInfo: 'Kerno Design',
          fitSeq: s.fitSeq + 1,
        }));
        return;
      }

      const bytes = new Uint8Array(await file.arrayBuffer());
      if (ext === 'stl') {
        const stlSolids = stlBytesToTessellatedSolid(bytes, cleanTitle);
        if (seq !== loadSeq) return;
        set((s) => ({
          loading: false,
          solids: stlSolids,
          sourceInfo: 'STL Mesh',
          fitSeq: s.fitSeq + 1,
        }));
        return;
      }

      const b64 = bytesToBase64(bytes);
      const imported = await previewImportFile(file.name, b64);
      if (seq !== loadSeq) return;
      set((s) => ({
        loading: false,
        solids: imported,
        sourceInfo: `${ext.toUpperCase()} B-rep`,
        fitSeq: s.fitSeq + 1,
      }));
    } catch (err) {
      if (seq !== loadSeq) return;
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  selectEntity: (entity) =>
    set((s) => {
      const prev = s.selections;
      let next: MeasureEntity[];
      if (prev.length === 0) {
        next = [entity];
      } else if (prev.length === 1) {
        next = prev[0]!.id === entity.id ? [] : [prev[0]!, entity];
      } else if (prev[0]!.id === entity.id) {
        next = [prev[1]!];
      } else if (prev[1]!.id === entity.id) {
        next = [prev[0]!];
      } else {
        next = [entity];
      }
      return { selections: next, result: computeComparatorResult(next) };
    }),

  setHovered: (hovered) => {
    if (get().hovered?.id === hovered?.id) return;
    set({ hovered });
  },

  removeSelection: (index) =>
    set((s) => {
      const next = s.selections.filter((_, i) => i !== index);
      return { selections: next, result: computeComparatorResult(next) };
    }),

  clearSelections: () => set({ selections: [], hovered: null, result: null }),

  copyValue: (value, label) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(value).catch(() => undefined);
    }
    const hint = label ? `Copied ${label}: ${value}` : `Copied ${value}`;
    set({ copiedHint: hint });
    window.setTimeout(() => {
      if (useComparatorStore.getState().copiedHint === hint) {
        useComparatorStore.setState({ copiedHint: null });
      }
    }, 1500);
  },
}));
