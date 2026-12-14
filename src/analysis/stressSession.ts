import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore, type TessellatedSolid } from '../kernel/client';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { defaultStressMaterialForAppearance, type StressMaterialId } from './stressMaterials';
import type { StressLoadType, StressSolveInput, StressSolveResult } from './stressSolver';
import type { StressWorkerRequest, StressWorkerResponse } from './stress.worker';

export type StressPickMode = 'fixed' | 'load' | 'buildPlate';
export type PrintOrientationPreset = 'z' | 'x' | 'y' | 'custom';
export type StressLoadDirMode = 'normal' | 'x' | 'y' | 'z';

export interface PickedStressFace {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  centroid: [number, number, number];
  normal: [number, number, number];
}

function faceKey(f: Pick<PickedStressFace, 'bodyId' | 'faceName' | 'pickToken'>): string {
  return `${f.bodyId}::${f.pickToken ?? f.faceName}`;
}

function findSolidFace(solid: TessellatedSolid, picked: PickedStressFace) {
  return solid.faces.find((f) => {
    const tf = f as { pickToken?: string; faceName?: string };
    return picked.pickToken && tf.pickToken
      ? tf.pickToken === picked.pickToken
      : tf.faceName === picked.faceName;
  });
}

function mergeSolidMesh(solid: TessellatedSolid): { positions: Float32Array; indices: Uint32Array } {
  let totalVerts = 0;
  let totalIdx = 0;
  for (const face of solid.faces) {
    totalVerts += face.positions.length / 3;
    totalIdx += face.indices.length;
  }
  const positions = new Float32Array(totalVerts * 3);
  const indices = new Uint32Array(totalIdx);
  let vOff = 0;
  let iOff = 0;
  for (const face of solid.faces) {
    positions.set(face.positions, vOff * 3);
    for (let i = 0; i < face.indices.length; i += 1) {
      indices[iOff + i] = face.indices[i]! + vOff;
    }
    vOff += face.positions.length / 3;
    iOff += face.indices.length;
  }
  return { positions, indices };
}

function extractFacesTriangles(solid: TessellatedSolid, faces: PickedStressFace[]): Float32Array {
  let totalTris = 0;
  const resolved: Array<{ positions: Float32Array | number[]; indices: Uint32Array | number[] }> = [];
  for (const picked of faces) {
    const f = findSolidFace(solid, picked);
    if (!f) continue;
    totalTris += Math.floor(f.indices.length / 3);
    resolved.push(f);
  }
  const out = new Float32Array(totalTris * 9);
  let cursor = 0;
  for (const f of resolved) {
    const pos = f.positions;
    const idx = f.indices;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const i0 = idx[i]! * 3;
      const i1 = idx[i + 1]! * 3;
      const i2 = idx[i + 2]! * 3;
      out[cursor++] = pos[i0]!;
      out[cursor++] = pos[i0 + 1]!;
      out[cursor++] = pos[i0 + 2]!;
      out[cursor++] = pos[i1]!;
      out[cursor++] = pos[i1 + 1]!;
      out[cursor++] = pos[i1 + 2]!;
      out[cursor++] = pos[i2]!;
      out[cursor++] = pos[i2 + 1]!;
      out[cursor++] = pos[i2 + 2]!;
    }
  }
  return out;
}

export function resolveStressLoadDir(
  loadFaces: PickedStressFace[],
  loadDirMode: StressLoadDirMode,
  loadFlipped: boolean,
): [number, number, number] {
  const sign = loadFlipped ? -1 : 1;
  if (loadDirMode === 'x') return [sign, 0, 0];
  if (loadDirMode === 'y') return [0, sign, 0];
  if (loadDirMode === 'z') return [0, 0, sign];
  // Default 'normal': push INTO the picked face (opposite outward face normal)
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (const f of loadFaces) {
    nx -= f.normal[0];
    ny -= f.normal[1];
    nz -= f.normal[2];
  }
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) return [0, 0, -sign];
  return [(nx / len) * sign, (ny / len) * sign, (nz / len) * sign];
}

let workerInstance: Worker | null = null;
let solveSeq = 0;

function getStressWorker(): Worker {
  if (!workerInstance) {
    workerInstance = new Worker(new URL('./stress.worker.ts', import.meta.url), { type: 'module' });
  }
  return workerInstance;
}

function disposeStressWorker(): void {
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
}

interface StressAnalysisState {
  active: boolean;
  mode: StressPickMode;
  bodyId: string | null;
  fixedFaces: PickedStressFace[];
  loadFaces: PickedStressFace[];
  hoveredFace: PickedStressFace | null;
  materialId: StressMaterialId;
  orientationPreset: PrintOrientationPreset;
  buildUp: [number, number, number];
  loadType: StressLoadType;
  deflectionMm: number;
  forceN: number;
  loadDirMode: StressLoadDirMode;
  loadFlipped: boolean;
  animating: boolean;
  deformScale: number;
  solving: boolean;
  progress: number;
  result: StressSolveResult | null;
  resultBodyId: string | null;
  resultPositions: Float32Array | null;
  resultIndices: Uint32Array | null;
  error: string | null;

  open: () => void;
  close: () => void;
  setMode: (mode: StressPickMode) => void;
  setHoveredFace: (face: PickedStressFace | null) => void;
  toggleFixedFace: (face: PickedStressFace) => void;
  clearFixedFaces: () => void;
  toggleLoadFace: (face: PickedStressFace) => void;
  clearLoadFaces: () => void;
  setMaterialId: (materialId: StressMaterialId) => void;
  setOrientationPreset: (preset: 'z' | 'x' | 'y') => void;
  setBuildPlateFromFace: (outwardNormal: [number, number, number]) => void;
  setLoadType: (loadType: StressLoadType) => void;
  setDeflectionMm: (mm: number) => void;
  setForceN: (n: number) => void;
  setLoadDirMode: (dirMode: StressLoadDirMode) => void;
  toggleLoadFlipped: () => void;
  setAnimating: (animating: boolean) => void;
  setDeformScale: (scale: number) => void;
  clearResult: () => void;
  runSolve: () => void;
}

export const useStressAnalysisStore = create<StressAnalysisState>((set, get) => ({
  active: false,
  mode: 'fixed',
  bodyId: null,
  fixedFaces: [],
  loadFaces: [],
  hoveredFace: null,
  materialId: 'pla',
  orientationPreset: 'z',
  buildUp: [0, 0, 1],
  loadType: 'deflection',
  deflectionMm: 1.5,
  forceN: 15,
  loadDirMode: 'normal',
  loadFlipped: false,
  animating: true,
  deformScale: 1,
  solving: false,
  progress: 0,
  result: null,
  resultBodyId: null,
  resultPositions: null,
  resultIndices: null,
  error: null,

  open: () => {
    activateTool('stressAnalysis', 'Construction');
    const solids = useKernelStore.getState().solids;
    const doc = useDocumentStore.getState().document;
    const firstVisible = solids.find((s) => doc.bodies[s.bodyId]?.visible !== false);
    const defaultMat = defaultStressMaterialForAppearance(
      firstVisible ? doc.bodies[firstVisible.bodyId]?.appearance?.material : undefined,
    );
    set({
      active: true,
      mode: 'fixed',
      bodyId: firstVisible?.bodyId ?? null,
      fixedFaces: [],
      loadFaces: [],
      hoveredFace: null,
      materialId: defaultMat,
      orientationPreset: 'z',
      buildUp: [0, 0, 1],
      loadType: 'deflection',
      deflectionMm: 1.5,
      forceN: 15,
      loadDirMode: 'normal',
      loadFlipped: false,
      animating: true,
      deformScale: 1,
      solving: false,
      progress: 0,
      result: null,
      resultBodyId: null,
      resultPositions: null,
      resultIndices: null,
      error: null,
    });
  },

  close: () => {
    if (!get().active) return;
    solveSeq += 1;
    disposeStressWorker();
    set({
      active: false,
      hoveredFace: null,
      solving: false,
      progress: 0,
      result: null,
      resultBodyId: null,
      resultPositions: null,
      resultIndices: null,
      error: null,
    });
    deactivateTool('stressAnalysis');
  },

  setMode: (mode) => set({ mode, hoveredFace: null }),

  setHoveredFace: (hoveredFace) => set({ hoveredFace }),

  toggleFixedFace: (face) => {
    const state = get();
    const switchingBody = state.bodyId !== null && state.bodyId !== face.bodyId;
    const baseFixed = switchingBody ? [] : state.fixedFaces;
    const baseLoad = switchingBody ? [] : state.loadFaces.filter((f) => faceKey(f) !== faceKey(face));
    const key = faceKey(face);
    const exists = baseFixed.some((f) => faceKey(f) === key);
    const nextFixed = exists ? baseFixed.filter((f) => faceKey(f) !== key) : [...baseFixed, face];

    const doc = useDocumentStore.getState().document;
    const nextMat = switchingBody
      ? defaultStressMaterialForAppearance(doc.bodies[face.bodyId]?.appearance?.material)
      : state.materialId;

    set({
      bodyId: face.bodyId,
      fixedFaces: nextFixed,
      loadFaces: baseLoad,
      materialId: nextMat,
      // Smooth UX: after picking the first anchor face, switch to picking the snap/push face
      mode: !exists && baseLoad.length === 0 ? 'load' : state.mode,
      result: null,
      resultBodyId: null,
      error: null,
    });
  },

  clearFixedFaces: () => set({ fixedFaces: [], result: null, resultBodyId: null, error: null }),

  toggleLoadFace: (face) => {
    const state = get();
    const switchingBody = state.bodyId !== null && state.bodyId !== face.bodyId;
    const baseLoad = switchingBody ? [] : state.loadFaces;
    const baseFixed = switchingBody ? [] : state.fixedFaces.filter((f) => faceKey(f) !== faceKey(face));
    const key = faceKey(face);
    const exists = baseLoad.some((f) => faceKey(f) === key);
    const nextLoad = exists ? baseLoad.filter((f) => faceKey(f) !== key) : [...baseLoad, face];

    const doc = useDocumentStore.getState().document;
    const nextMat = switchingBody
      ? defaultStressMaterialForAppearance(doc.bodies[face.bodyId]?.appearance?.material)
      : state.materialId;

    set({
      bodyId: face.bodyId,
      fixedFaces: baseFixed,
      loadFaces: nextLoad,
      materialId: nextMat,
      result: null,
      resultBodyId: null,
      error: null,
    });
  },

  clearLoadFaces: () => set({ loadFaces: [], result: null, resultBodyId: null, error: null }),

  setMaterialId: (materialId) => {
    const hadResult = get().result !== null;
    set({ materialId, error: null });
    if (hadResult) get().runSolve();
  },

  setOrientationPreset: (preset) => {
    const buildUp: [number, number, number] =
      preset === 'x' ? [1, 0, 0] : preset === 'y' ? [0, 1, 0] : [0, 0, 1];
    const hadResult = get().result !== null;
    set({ orientationPreset: preset, buildUp, error: null });
    if (hadResult) get().runSolve();
  },

  setBuildPlateFromFace: (outwardNormal) => {
    // Outward normal of the bottom face points DOWN toward the print bed; layer stacking points UP (-normal)
    const len = Math.hypot(outwardNormal[0], outwardNormal[1], outwardNormal[2]) || 1;
    const buildUp: [number, number, number] = [
      -outwardNormal[0] / len,
      -outwardNormal[1] / len,
      -outwardNormal[2] / len,
    ];
    const hadResult = get().result !== null;
    set((state) => ({
      orientationPreset: 'custom',
      buildUp,
      mode: state.fixedFaces.length === 0 ? 'fixed' : 'load',
      error: null,
    }));
    if (hadResult) get().runSolve();
  },

  setLoadType: (loadType) => {
    const hadResult = get().result !== null;
    set({
      loadType,
      deformScale: loadType === 'deflection' ? 1 : 5,
      error: null,
    });
    if (hadResult) get().runSolve();
  },

  setDeflectionMm: (deflectionMm) => set({ deflectionMm: Math.max(0.05, Math.min(50, deflectionMm)), error: null }),
  setForceN: (forceN) => set({ forceN: Math.max(0.1, Math.min(5000, forceN)), error: null }),
  setLoadDirMode: (loadDirMode) => {
    const hadResult = get().result !== null;
    set({ loadDirMode, error: null });
    if (hadResult) get().runSolve();
  },
  toggleLoadFlipped: () => {
    const hadResult = get().result !== null;
    set((s) => ({ loadFlipped: !s.loadFlipped, error: null }));
    if (hadResult) get().runSolve();
  },
  setAnimating: (animating) => set({ animating }),
  setDeformScale: (deformScale) => set({ deformScale }),

  clearResult: () => {
    solveSeq += 1;
    set({ solving: false, progress: 0, result: null, resultBodyId: null, resultPositions: null, resultIndices: null, error: null });
  },

  runSolve: () => {
    const state = get();
    if (!state.bodyId || state.fixedFaces.length === 0 || state.loadFaces.length === 0) {
      set({ error: 'Pick at least one Fixed face and one Snap / Push face on the same body.' });
      return;
    }
    const solid = useKernelStore.getState().solids.find((s) => s.bodyId === state.bodyId);
    if (!solid) {
      set({ error: 'Selected body is no longer present in the viewport.' });
      return;
    }

    const { positions, indices } = mergeSolidMesh(solid);
    const fixedTriangles = extractFacesTriangles(solid, state.fixedFaces);
    const loadTriangles = extractFacesTriangles(solid, state.loadFaces);
    if (fixedTriangles.length === 0 || loadTriangles.length === 0) {
      set({ error: 'Picked faces could not be resolved on the body mesh.' });
      return;
    }

    const loadDir = resolveStressLoadDir(state.loadFaces, state.loadDirMode, state.loadFlipped);
    const seq = ++solveSeq;
    set({
      solving: true,
      progress: 0.04,
      error: null,
      resultPositions: positions,
      resultIndices: indices,
    });

    const input: StressSolveInput = {
      positions: new Float32Array(positions),
      indices: new Uint32Array(indices),
      fixedTriangles,
      loadTriangles,
      materialId: state.materialId,
      buildUp: state.buildUp,
      loadType: state.loadType,
      deflectionMm: state.deflectionMm,
      forceN: state.forceN,
      loadDir,
    };

    try {
      const worker = getStressWorker();
      const onMessage = (event: MessageEvent<StressWorkerResponse>) => {
        const msg = event.data;
        if (!msg || msg.id !== seq) return;
        if (msg.type === 'progress') {
          set({ progress: msg.fraction });
          return;
        }
        worker.removeEventListener('message', onMessage);
        if (msg.type === 'error') {
          set({ solving: false, progress: 0, error: msg.message });
          return;
        }
        set({
          solving: false,
          progress: 1,
          result: msg.result,
          resultBodyId: state.bodyId,
          animating: true,
          error: null,
        });
      };
      worker.addEventListener('message', onMessage);
      const req: StressWorkerRequest = { id: seq, input };
      worker.postMessage(req, [
        input.positions.buffer,
        input.indices.buffer,
        input.fixedTriangles.buffer,
        input.loadTriangles.buffer,
      ]);
    } catch (err) {
      set({
        solving: false,
        progress: 0,
        error: err instanceof Error ? err.message : 'Stress solver failed to start.',
      });
    }
  },
}));

registerToolSession({
  id: 'stressAnalysis',
  section: 'Construction',
  isActive: () => useStressAnalysisStore.getState().active,
  close: () => useStressAnalysisStore.getState().close(),
});
