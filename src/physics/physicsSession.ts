import { create } from 'zustand';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';

export type PhysicsInteractMode = 'grab' | 'pin' | 'floor' | 'weld';

export interface PhysicsFloorSpec {
  pointMm: [number, number, number];
  /** Upward normal of the floor (opposite gravity). */
  normal: [number, number, number];
  label: string;
}

export interface PhysicsRuntimeBridge {
  startGrab: (bodyId: string, hitWorldMm: [number, number, number]) => boolean;
  updateGrabTarget: (targetWorldMm: [number, number, number]) => void;
  releaseGrab: () => void;
  unlockAudio: () => void;
  getBaseOffsetMm: () => [number, number, number];
}

let activeBridge: PhysicsRuntimeBridge | null = null;

export function setPhysicsRuntimeBridge(bridge: PhysicsRuntimeBridge | null): void {
  activeBridge = bridge;
}

export function getPhysicsRuntimeBridge(): PhysicsRuntimeBridge | null {
  return activeBridge;
}

interface PhysicsState {
  active: boolean;
  /** True while the live simulation loop is stepping. */
  running: boolean;
  /** Active pointer mode: grab/wiggle bodies, pin/unpin bases, or pick bottom/floor face. */
  mode: PhysicsInteractMode;
  /** Body IDs pinned (fixed/grounded) so they do not move. */
  pinnedBodyIds: string[];
  /** Groups of 2+ body IDs rigidly welded together in the simulation. */
  weldGroups: string[][];
  /** Bodies currently picked while building a new weld group. */
  weldDraftIds: string[];
  /** Unit vector pointing in the direction gravity pulls. */
  gravityDir: [number, number, number];
  gravityEnabled: boolean;
  floorEnabled: boolean;
  /** User-picked bottom face floor plane (null = auto floor below lowest body). */
  floorPlane: PhysicsFloorSpec | null;
  soundEnabled: boolean;
  stressEnabled: boolean;
  /** Live telemetry for the HUD readout. */
  maxStress: number;
  isBinding: boolean;
  contactCount: number;
  hoveredBodyId: string | null;
  grabbedBodyId: string | null;
  /** Monotonic counters to trigger imperative sim actions cleanly. */
  resetNonce: number;
  shakeNonce: number;
  error: string | null;

  open: () => void;
  close: () => void;
  setRunning: (running: boolean) => void;
  toggleRunning: () => void;
  setMode: (mode: PhysicsInteractMode) => void;
  togglePinnedBody: (bodyId: string) => void;
  clearPinnedBodies: () => void;
  startWeld: () => void;
  toggleWeldDraftBody: (bodyId: string) => void;
  commitWeld: () => void;
  cancelWeld: () => void;
  removeWeldGroup: (index: number) => void;
  setBottomFace: (pointMm: [number, number, number], outwardNormal: [number, number, number]) => void;
  clearBottomFace: () => void;
  setGravityEnabled: (enabled: boolean) => void;
  setFloorEnabled: (enabled: boolean) => void;
  setSoundEnabled: (enabled: boolean) => void;
  setStressEnabled: (enabled: boolean) => void;
  setHoveredBodyId: (bodyId: string | null) => void;
  setGrabbedBodyId: (bodyId: string | null) => void;
  setTelemetry: (maxStress: number, isBinding: boolean, contactCount: number) => void;
  setError: (error: string | null) => void;
  requestReset: () => void;
  requestShake: () => void;
}

export const usePhysicsStore = create<PhysicsState>((set, get) => ({
  active: false,
  running: false,
  mode: 'pin',
  pinnedBodyIds: [],
  weldGroups: [],
  weldDraftIds: [],
  gravityDir: [0, 0, -1],
  gravityEnabled: true,
  floorEnabled: true,
  floorPlane: null,
  soundEnabled: true,
  stressEnabled: true,
  maxStress: 0,
  isBinding: false,
  contactCount: 0,
  hoveredBodyId: null,
  grabbedBodyId: null,
  resetNonce: 0,
  shakeNonce: 0,
  error: null,

  open: () => {
    activateTool('physics', 'Construction');
    set({
      active: true,
      running: false,
      mode: 'pin',
      pinnedBodyIds: [],
      weldGroups: [],
      weldDraftIds: [],
      floorPlane: null,
      gravityDir: [0, 0, -1],
      hoveredBodyId: null,
      grabbedBodyId: null,
      maxStress: 0,
      isBinding: false,
      contactCount: 0,
      error: null,
    });
  },

  close: () => {
    if (!get().active) return;
    activeBridge?.releaseGrab();
    set({
      active: false,
      running: false,
      hoveredBodyId: null,
      grabbedBodyId: null,
      maxStress: 0,
      isBinding: false,
      contactCount: 0,
      error: null,
    });
    deactivateTool('physics');
  },

  setRunning: (running) => {
    activeBridge?.unlockAudio();
    set((state) => {
      // If the user picked 2+ parts in Weld mode and hits Simulate, auto-commit the weld!
      let weldGroups = state.weldGroups;
      let weldDraftIds = state.weldDraftIds;
      if (running && state.mode === 'weld') {
        if (state.weldDraftIds.length >= 2) {
          const pickedSet = new Set(state.weldDraftIds);
          const merged = new Set<string>(state.weldDraftIds);
          const remaining: string[][] = [];
          for (const grp of state.weldGroups) {
            if (grp.some((id) => pickedSet.has(id))) {
              for (const id of grp) merged.add(id);
            } else {
              remaining.push(grp);
            }
          }
          remaining.push(Array.from(merged));
          weldGroups = remaining;
        }
        weldDraftIds = [];
      }
      return {
        running,
        weldGroups,
        weldDraftIds,
        mode: running ? 'grab' : state.mode === 'grab' ? 'pin' : state.mode,
        grabbedBodyId: running ? state.grabbedBodyId : null,
      };
    });
  },

  toggleRunning: () => {
    const next = !get().running;
    get().setRunning(next);
  },

  setMode: (mode) => {
    activeBridge?.unlockAudio();
    set({ mode, hoveredBodyId: null });
  },

  togglePinnedBody: (bodyId) => {
    activeBridge?.unlockAudio();
    set((state) => {
      const has = state.pinnedBodyIds.includes(bodyId);
      const pinnedBodyIds = has
        ? state.pinnedBodyIds.filter((id) => id !== bodyId)
        : [...state.pinnedBodyIds, bodyId];
      return { pinnedBodyIds };
    });
  },

  clearPinnedBodies: () => set({ pinnedBodyIds: [] }),

  startWeld: () => {
    activeBridge?.unlockAudio();
    set({ mode: 'weld', weldDraftIds: [], hoveredBodyId: null });
  },

  toggleWeldDraftBody: (bodyId) => {
    set((state) => {
      const has = state.weldDraftIds.includes(bodyId);
      const weldDraftIds = has
        ? state.weldDraftIds.filter((id) => id !== bodyId)
        : [...state.weldDraftIds, bodyId];
      return { weldDraftIds };
    });
  },

  commitWeld: () => {
    set((state) => {
      if (state.weldDraftIds.length < 2) return state;
      const pickedSet = new Set(state.weldDraftIds);
      const merged = new Set<string>(state.weldDraftIds);
      const remaining: string[][] = [];
      for (const grp of state.weldGroups) {
        if (grp.some((id) => pickedSet.has(id))) {
          for (const id of grp) merged.add(id);
        } else {
          remaining.push(grp);
        }
      }
      remaining.push(Array.from(merged));
      return {
        weldGroups: remaining,
        weldDraftIds: [],
        mode: state.running ? 'grab' : 'pin',
      };
    });
  },

  cancelWeld: () =>
    set((state) => ({
      weldDraftIds: [],
      mode: state.running ? 'grab' : 'pin',
    })),

  removeWeldGroup: (index) =>
    set((state) => ({
      weldGroups: state.weldGroups.filter((_, i) => i !== index),
    })),

  setBottomFace: (pointMm, outwardNormal) => {
    activeBridge?.unlockAudio();
    const len = Math.hypot(outwardNormal[0], outwardNormal[1], outwardNormal[2]) || 1;
    const gx = outwardNormal[0] / len;
    const gy = outwardNormal[1] / len;
    const gz = outwardNormal[2] / len;
    // Outward normal of the bottom face points DOWN (direction of gravity).
    // Floor normal points UP (opposite gravity).
    set((state) => ({
      gravityDir: [gx, gy, gz],
      floorEnabled: true,
      floorPlane: {
        pointMm,
        normal: [-gx, -gy, -gz],
        label: 'Picked bottom face',
      },
      mode: state.running ? 'grab' : 'pin',
    }));
  },

  clearBottomFace: () =>
    set({
      gravityDir: [0, 0, -1],
      floorPlane: null,
    }),

  setGravityEnabled: (gravityEnabled) => set({ gravityEnabled }),
  setFloorEnabled: (floorEnabled) => set({ floorEnabled }),
  setSoundEnabled: (soundEnabled) => {
    if (soundEnabled) activeBridge?.unlockAudio();
    set({ soundEnabled });
  },
  setStressEnabled: (stressEnabled) => set({ stressEnabled }),
  setHoveredBodyId: (hoveredBodyId) => set({ hoveredBodyId }),
  setGrabbedBodyId: (grabbedBodyId) => set({ grabbedBodyId }),
  setTelemetry: (maxStress, isBinding, contactCount) => {
    const prev = get();
    if (
      Math.abs(prev.maxStress - maxStress) < 0.02 &&
      prev.isBinding === isBinding &&
      prev.contactCount === contactCount
    ) {
      return;
    }
    set({ maxStress, isBinding, contactCount });
  },
  setError: (error) => set({ error }),
  requestReset: () => set((state) => ({ resetNonce: state.resetNonce + 1, grabbedBodyId: null })),
  requestShake: () => {
    activeBridge?.unlockAudio();
    set((state) => ({
      running: true,
      mode: 'grab',
      shakeNonce: state.shakeNonce + 1,
    }));
  },
}));

registerToolSession({
  id: 'physics',
  section: 'Construction',
  isActive: () => usePhysicsStore.getState().active,
  close: () => usePhysicsStore.getState().close(),
});
