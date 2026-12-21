/**
 * Session store for the searchable `Print Orientation` tool.
 * Lets the user click any planar face on a body to designate it as the 3D-print bottom
 * (build-plate contact face), or reset the body back to World Bottom (-Z).
 */
import { create } from 'zustand';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { toast } from '../ui/Toast';
import type { PlaneId } from '../sketch/placement';

export interface PrintOrientationHoveredFace {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  origin: [number, number, number] | null;
  normal: [number, number, number];
}

const ORIGIN_BOTTOM_NORMALS: Record<PlaneId, [number, number, number]> = {
  xy: [0, 0, -1],
  xz: [0, -1, 0],
  yz: [-1, 0, 0],
};

interface PrintOrientationSession {
  active: boolean;
  /** Optional active/most-recently-oriented body so the HUD can show status & Reset. */
  targetBodyId: string | null;
  hoveredFace: PrintOrientationHoveredFace | null;
  /** Body whose Print Orientation button is currently hovered in the Browser tree. */
  browserHoveredBodyId: string | null;
  /** Show world Origin planes (XY/XZ/YZ) so the user can orient parts without flat bottom faces. */
  showOrigin: boolean;
  hoveredOriginPlane: PlaneId | null;

  open: (bodyId?: string | null) => void;
  close: () => void;
  setShowOrigin: (on: boolean) => void;
  setHoveredFace: (face: PrintOrientationHoveredFace | null) => void;
  setHoveredOriginPlane: (plane: PlaneId | null) => void;
  setBrowserHoveredBodyId: (bodyId: string | null) => void;
  pickFace: (
    bodyId: string,
    origin: [number, number, number] | null,
    normal: [number, number, number],
    faceName?: string,
  ) => void;
  pickOriginPlane: (plane: PlaneId) => void;
  resetBody: (bodyId: string) => void;
}

export const usePrintOrientationStore = create<PrintOrientationSession>((set, get) => ({
  active: false,
  targetBodyId: null,
  hoveredFace: null,
  browserHoveredBodyId: null,
  showOrigin: false,
  hoveredOriginPlane: null,

  open: (bodyId) => {
    if (!get().active) {
      activateTool('printOrientation', 'Modify');
    }
    set({
      active: true,
      targetBodyId: bodyId ?? get().targetBodyId ?? null,
      hoveredFace: null,
      showOrigin: false,
      hoveredOriginPlane: null,
    });
  },

  close: () => {
    if (!get().active) return;
    deactivateTool('printOrientation');
    set({
      active: false,
      targetBodyId: null,
      hoveredFace: null,
      showOrigin: false,
      hoveredOriginPlane: null,
    });
  },

  setShowOrigin: (showOrigin) => set({ showOrigin, hoveredOriginPlane: null }),
  setHoveredFace: (hoveredFace) => set({ hoveredFace }),
  setHoveredOriginPlane: (hoveredOriginPlane) => set({ hoveredOriginPlane }),
  setBrowserHoveredBodyId: (browserHoveredBodyId) => set({ browserHoveredBodyId }),

  pickFace: (bodyId, origin, normal, faceName) => {
    const len = Math.hypot(normal[0], normal[1], normal[2]);
    const unit: [number, number, number] =
      len > 1e-6 ? [normal[0] / len, normal[1] / len, normal[2] / len] : [0, 0, -1];
    const bodyName = useDocumentStore.getState().document.bodies[bodyId]?.name ?? bodyId;
    useDocumentStore.getState().dispatch({
      type: 'body.setPrintOrientation',
      version: 1,
      params: {
        bodyId,
        orientation: {
          bottomNormal: unit,
          ...(origin ? { bottomPoint: origin } : {}),
          ...(faceName ? { faceName } : {}),
        },
      },
      meta: { source: 'ui', label: `Set Print Bottom on ${bodyName}` },
    });
    set({ targetBodyId: bodyId, hoveredFace: null, hoveredOriginPlane: null });
    toast(`Print bottom set on ${bodyName}.`, { kind: 'info' });
  },

  pickOriginPlane: (plane) => {
    const state = get();
    const solids = useKernelStore.getState().solids;
    const bodyId = state.targetBodyId ?? (solids.length === 1 ? solids[0]?.bodyId ?? null : null);
    if (!bodyId) {
      toast('Select a body first (or click a face on a body) to set its print orientation.', { kind: 'info' });
      return;
    }
    const bottomNormal = ORIGIN_BOTTOM_NORMALS[plane];
    state.pickFace(bodyId, null, bottomNormal, `${plane.toUpperCase()} Origin Plane`);
  },

  resetBody: (bodyId) => {
    const bodyName = useDocumentStore.getState().document.bodies[bodyId]?.name ?? bodyId;
    useDocumentStore.getState().dispatch({
      type: 'body.setPrintOrientation',
      version: 1,
      params: { bodyId, orientation: null },
      meta: { source: 'ui', label: `Reset Print Orientation on ${bodyName}` },
    });
    toast(`Reset ${bodyName} to World Bottom (-Z).`, { kind: 'info' });
  },
}));

registerToolSession({
  id: 'printOrientation',
  section: 'Modify',
  isActive: () => usePrintOrientationStore.getState().active,
  close: () => usePrintOrientationStore.getState().close(),
});
