import { create } from 'zustand';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';

export type PhysicsInteractMode = 'grab' | 'pin' | 'floor' | 'weld' | 'motor';

export type MotorAxisMode = 'auto' | 'x' | 'y' | 'z';

export interface PhysicsMotorSpec {
  bodyId: string;
  /** Auto-detected unit axis from the clicked face (cylinder axis or planar face normal). */
  autoAxis: [number, number, number];
  /** Active axis preset ('auto' uses autoAxis). */
  axisMode: MotorAxisMode;
  /** Resolved unit spin axis in initial CAD frame. */
  axis: [number, number, number];
  /** Target speed in RPM (0..240). */
  rpm: number;
  /** Reverse direction (CW vs CCW). */
  reversed: boolean;
  /** Torque multiplier [0.2..3.0]. */
  torqueScale: number;
  /** Dynamite mode: unlocks 1–10,000 RPM with high-impulse instant spin-up. */
  turbo?: boolean;
}

export interface PhysicsFloorSpec {
  pointMm: [number, number, number];
  /** Upward normal of the floor (opposite gravity). */
  normal: [number, number, number];
  label: string;
}

export interface HoveredPhysicsFace {
  bodyId: string;
  faceName: string;
  pickToken?: string;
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
  /** Live RPM motors attached to dynamic bodies. */
  motors: PhysicsMotorSpec[];
  /** Unit vector pointing in the direction gravity pulls. */
  gravityDir: [number, number, number];
  gravityEnabled: boolean;
  floorEnabled: boolean;
  /** User-picked bottom face floor plane (null = auto floor below lowest body). */
  floorPlane: PhysicsFloorSpec | null;
  soundEnabled: boolean;
  stressEnabled: boolean;
  /** Optional global part-on-part friction override [0..1] (null = per-material default). */
  frictionOverride: number | null;
  /** Live telemetry for the HUD readout. */
  maxStress: number;
  isBinding: boolean;
  contactCount: number;
  hoveredBodyId: string | null;
  hoveredFloorFace: HoveredPhysicsFace | null;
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
  addOrSelectMotor: (bodyId: string, autoAxis: [number, number, number]) => void;
  updateMotor: (bodyId: string, patch: Partial<Pick<PhysicsMotorSpec, 'rpm' | 'reversed' | 'torqueScale' | 'axisMode' | 'turbo'>>) => void;
  removeMotor: (bodyId: string) => void;
  setBottomFace: (pointMm: [number, number, number], outwardNormal: [number, number, number]) => void;
  clearBottomFace: () => void;
  setGravityEnabled: (enabled: boolean) => void;
  setFloorEnabled: (enabled: boolean) => void;
  setSoundEnabled: (enabled: boolean) => void;
  setStressEnabled: (enabled: boolean) => void;
  setFrictionOverride: (friction: number | null) => void;
  setHoveredBodyId: (bodyId: string | null) => void;
  setHoveredFloorFace: (face: HoveredPhysicsFace | null) => void;
  setGrabbedBodyId: (bodyId: string | null) => void;
  setTelemetry: (maxStress: number, isBinding: boolean, contactCount: number) => void;
  setError: (error: string | null) => void;
  requestReset: () => void;
  requestShake: () => void;
}

function mergeWeldDraft(weldGroups: string[][], weldDraftIds: string[]): string[][] {
  if (weldDraftIds.length < 2) return weldGroups;
  const pickedSet = new Set(weldDraftIds);
  const merged = new Set<string>(weldDraftIds);
  const remaining: string[][] = [];
  for (const grp of weldGroups) {
    if (grp.some((id) => pickedSet.has(id))) {
      for (const id of grp) merged.add(id);
    } else {
      remaining.push(grp);
    }
  }
  remaining.push(Array.from(merged));
  return remaining;
}

export const usePhysicsStore = create<PhysicsState>((set, get) => ({
  active: false,
  running: false,
  mode: 'pin',
  pinnedBodyIds: [],
  weldGroups: [],
  weldDraftIds: [],
  motors: [],
  gravityDir: [0, 0, -1],
  gravityEnabled: true,
  floorEnabled: true,
  floorPlane: null,
  soundEnabled: true,
  stressEnabled: true,
  frictionOverride: null,
  maxStress: 0,
  isBinding: false,
  contactCount: 0,
  hoveredBodyId: null,
  hoveredFloorFace: null,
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
      motors: [],
      floorPlane: null,
      gravityDir: [0, 0, -1],
      hoveredBodyId: null,
      hoveredFloorFace: null,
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
      hoveredFloorFace: null,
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
      // Auto-commit any pending 2+ body weld draft whenever the user hits Play.
      const shouldCommit = running && state.weldDraftIds.length >= 2;
      const weldGroups = shouldCommit
        ? mergeWeldDraft(state.weldGroups, state.weldDraftIds)
        : state.weldGroups;
      const weldDraftIds = running ? [] : state.weldDraftIds;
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
    set((state) => {
      const leavingWeld = state.mode === 'weld' && mode !== 'weld';
      const weldGroups =
        leavingWeld && state.weldDraftIds.length >= 2
          ? mergeWeldDraft(state.weldGroups, state.weldDraftIds)
          : state.weldGroups;
      return {
        mode,
        weldGroups,
        weldDraftIds: leavingWeld ? [] : state.weldDraftIds,
        hoveredBodyId: null,
        hoveredFloorFace: null,
      };
    });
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
    set((state) => ({
      mode: 'weld',
      weldGroups:
        state.weldDraftIds.length >= 2
          ? mergeWeldDraft(state.weldGroups, state.weldDraftIds)
          : state.weldGroups,
      weldDraftIds: [],
      hoveredBodyId: null,
    }));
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
      return {
        weldGroups: mergeWeldDraft(state.weldGroups, state.weldDraftIds),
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

  addOrSelectMotor: (bodyId, autoAxis) => {
    activeBridge?.unlockAudio();
    const len = Math.hypot(autoAxis[0], autoAxis[1], autoAxis[2]) || 1;
    const norm: [number, number, number] = [autoAxis[0] / len, autoAxis[1] / len, autoAxis[2] / len];
    set((state) => {
      // Unpin body automatically if user attaches a motor to it
      const pinnedBodyIds = state.pinnedBodyIds.filter((id) => id !== bodyId);
      const existing = state.motors.find((m) => m.bodyId === bodyId);
      const motors = existing
        ? state.motors.map((m) =>
            m.bodyId === bodyId
              ? { ...m, autoAxis: norm, axis: m.axisMode === 'auto' ? norm : m.axis }
              : m,
          )
        : [
            ...state.motors,
            {
              bodyId,
              autoAxis: norm,
              axisMode: 'auto' as MotorAxisMode,
              axis: norm,
              rpm: 45,
              reversed: false,
              torqueScale: 1.0,
            },
          ];
      return {
        pinnedBodyIds,
        motors,
        mode: state.running ? 'grab' : 'pin',
      };
    });
  },

  updateMotor: (bodyId, patch) => {
    activeBridge?.unlockAudio();
    set((state) => ({
      motors: state.motors.map((m) => {
        if (m.bodyId !== bodyId) return m;
        const axisMode = patch.axisMode ?? m.axisMode;
        const axis: [number, number, number] =
          axisMode === 'x'
            ? [1, 0, 0]
            : axisMode === 'y'
              ? [0, 1, 0]
              : axisMode === 'z'
                ? [0, 0, 1]
                : m.autoAxis;
        return {
          ...m,
          ...patch,
          axisMode,
          axis,
        };
      }),
    }));
  },

  removeMotor: (bodyId) =>
    set((state) => ({
      motors: state.motors.filter((m) => m.bodyId !== bodyId),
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
      hoveredFloorFace: null,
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
  setFrictionOverride: (frictionOverride) =>
    set({
      frictionOverride:
        frictionOverride === null
          ? null
          : Math.max(0, Math.min(1, Number.isFinite(frictionOverride) ? frictionOverride : 0)),
    }),
  setHoveredBodyId: (hoveredBodyId) => set({ hoveredBodyId }),
  setHoveredFloorFace: (hoveredFloorFace) => set({ hoveredFloorFace }),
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
