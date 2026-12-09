import { create } from 'zustand';
import type { AppearanceMaterialId, AppearanceSpec } from '../core/document/types';
import { mintId } from '../core/document/edit';
import { deriveAppearanceAssignments } from '../core/appearance/assignments';
import { resolveFaceAppearance, type AppearanceFaceSelectMode } from '../core/appearance/faceSelect';
import { useDocumentStore } from '../core/commands/store';
import {
  MATERIAL_PRESET_BY_ID,
  loadSavedColors,
  normalizeHex,
  saveSavedColors,
} from '../core/appearance/presets';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { useCloudStore } from '../cloud/cloudStore';

export type AppearanceTargetMode = 'body' | 'face';
export type AppearanceBrushAction = 'paint' | 'clear';

export interface AppearanceFaceTarget {
  bodyId: string;
  faceKey: string;
}

interface AppearanceSessionState {
  active: boolean;
  /** Currently chosen body in the body-first Appearance workflow. */
  activeBodyId: string | null;
  /** True while choosing/switching the active body in the viewport (whole-body hover highlight). */
  pickingBody: boolean;
  targetMode: AppearanceTargetMode;
  faceSelectMode: AppearanceFaceSelectMode;
  /** Dihedral angle threshold (degrees) for 'angle' connected-face selector. */
  angleThresholdDeg: number;
  action: AppearanceBrushAction;
  material: AppearanceMaterialId;
  color: string;
  /** 0 (flat matte) .. 100 (mirror shiny) */
  shininess: number;
  /** 25..400 (%) pattern/texture scale multiplier, default 100. */
  textureScale: number;
  savedColors: string[];

  /** Active appearance assignment set ID being created or edited. */
  editingGroupId: string | null;
  /** Group ID currently hovered in the Appearance HUD list or Browser (highlights its targets in viewport). */
  hoveredGroupId: string | null;
  /** Group ID single-clicked in the Browser (highlights its targets in viewport until dismissed or edited). */
  browserSelectedGroupId: string | null;
  /** When true, all applied appearances are temporarily hidden in the viewport for easier designing. */
  hideAllAppearances: boolean;
  /** Individual appearance group IDs temporarily hidden in the viewport. */
  hiddenGroupIds: string[];
  /** Currently selected targets being edited in realtime. */
  selectedBodyIds: string[];
  selectedFaces: AppearanceFaceTarget[];
  /** Face key clicked when selecting a body in Body mode, so painting that body clears that clicked face's override. */
  bodyClickedFaceKeys: Record<string, string>;
  /** True only while dragging continuous Shine or Texture Scale sliders before pointer-up commits to undo stack. */
  hasPendingPreview: boolean;
  /** True if the user dialed a color/material/shine before picking a target. */
  brushPrimed: boolean;

  open: () => void;
  close: () => void;
  selectBody: (bodyId: string, clickedFaceKey?: string) => void;
  startPickBody: () => void;
  clearBodyAppearances: (bodyId?: string) => void;
  undo: () => void;
  redo: () => void;
  commit: () => void;
  commitPendingShine: () => void;
  startNewGroup: () => void;
  cancelDraftGroup: () => void;
  editGroup: (groupId: string) => void;
  deleteGroup: (groupId: string) => void;
  setHoveredGroupId: (groupId: string | null) => void;
  setBrowserSelectedGroupId: (groupId: string | null) => void;
  toggleHideAllAppearances: () => void;
  toggleGroupHidden: (groupId: string) => void;
  setTargetMode: (mode: AppearanceTargetMode) => void;
  setFaceSelectMode: (mode: AppearanceFaceSelectMode) => void;
  setAngleThresholdDeg: (deg: number) => void;
  setAction: (action: AppearanceBrushAction) => void;
  setMaterial: (material: AppearanceMaterialId) => void;
  setColor: (color: string, materialOverride?: AppearanceMaterialId) => void;
  setShininess: (shininess: number) => void;
  setTextureScale: (scalePct: number) => void;
  saveCurrentColor: () => void;
  removeSavedColor: (color: string) => void;
  setSavedColorsFromCloud: (colors: string[]) => void;
  currentSpec: () => AppearanceSpec;
  /** Select a clicked body or expanded face(s) and immediately apply to the undo stack if painting/clearing. */
  selectHit: (bodyId: string, faceKeys?: string | string[], additive?: boolean) => void;
  /** Backwards-compatible immediate apply helper (used by tests). */
  applyToHit: (bodyId: string, faceKey?: string) => void;
  clearSelection: () => void;
  clearAll: () => void;
}

const defaultPreset = MATERIAL_PRESET_BY_ID['solid'];

function hasActiveTargets(
  s: Pick<AppearanceSessionState, 'targetMode' | 'selectedBodyIds' | 'selectedFaces'>,
): boolean {
  return s.targetMode === 'body' ? s.selectedBodyIds.length > 0 : s.selectedFaces.length > 0;
}

function dispatchToTargets(
  groupId: string,
  targetMode: AppearanceTargetMode,
  selectedBodyIds: string[],
  selectedFaces: AppearanceFaceTarget[],
  action: AppearanceBrushAction,
  spec: AppearanceSpec,
  bodyClickedFaceKeys?: Record<string, string>,
): void {
  if (action === 'paint') {
    const clearFaceKeysByBody: Record<string, string[]> = {};
    if (targetMode === 'body' && bodyClickedFaceKeys) {
      for (const bodyId of selectedBodyIds) {
        const clickedFace = bodyClickedFaceKeys[bodyId];
        if (clickedFace) clearFaceKeysByBody[bodyId] = [clickedFace];
      }
    }
    useDocumentStore.getState().dispatch({
      type: 'appearance.upsertGroup',
      version: 1,
      params: {
        id: groupId,
        targetMode,
        bodyIds: targetMode === 'body' ? selectedBodyIds : [],
        faces: targetMode === 'face' ? selectedFaces : [],
        appearance: spec,
        ...(Object.keys(clearFaceKeysByBody).length > 0 ? { clearFaceKeysByBody } : {}),
      },
      meta: {
        source: 'ui',
        label:
          targetMode === 'face'
            ? selectedFaces.length > 1
              ? `Paint ${selectedFaces.length} Faces`
              : 'Paint Face'
            : selectedBodyIds.length > 1
              ? `Paint ${selectedBodyIds.length} Bodies`
              : 'Paint Body',
      },
    });
    return;
  }

  // Clear action
  if (targetMode === 'face') {
    if (selectedFaces.length === 0) return;
    const byBody = new Map<string, string[]>();
    for (const f of selectedFaces) {
      const list = byBody.get(f.bodyId) ?? [];
      if (!list.includes(f.faceKey)) list.push(f.faceKey);
      byBody.set(f.bodyId, list);
    }
    for (const [bodyId, faceKeys] of byBody) {
      useDocumentStore.getState().dispatch({
        type: 'appearance.apply',
        version: 1,
        params: { bodyId, faceKeys, appearance: null },
        meta: { source: 'ui', label: 'Clear Face Appearance' },
      });
    }
    return;
  }

  for (const bodyId of selectedBodyIds) {
    const clickedFace = bodyClickedFaceKeys?.[bodyId];
    useDocumentStore.getState().dispatch({
      type: 'appearance.apply',
      version: 1,
      params: {
        bodyId,
        appearance: null,
        clearFaceOverrides: true,
        ...(clickedFace ? { clearFaceKeys: [clickedFace] } : {}),
      },
      meta: { source: 'ui', label: 'Reset Body Appearance' },
    });
  }
}

let appearanceOpenUndoMark = 0;

export const useAppearanceStore = create<AppearanceSessionState>((set, get) => ({
  active: false,
  activeBodyId: null,
  pickingBody: true,
  targetMode: 'body',
  faceSelectMode: 'single',
  angleThresholdDeg: 30,
  action: 'paint',
  material: 'solid',
  color: '#2563eb',
  shininess: Math.round((1 - defaultPreset.roughness) * 100),
  textureScale: 100,
  savedColors: loadSavedColors(),

  editingGroupId: null,
  hoveredGroupId: null,
  browserSelectedGroupId: null,
  hideAllAppearances: false,
  hiddenGroupIds: [],
  selectedBodyIds: [],
  selectedFaces: [],
  bodyClickedFaceKeys: {},
  hasPendingPreview: false,
  brushPrimed: false,

  setHoveredGroupId: (hoveredGroupId) => {
    if (get().hoveredGroupId === hoveredGroupId) return;
    set({ hoveredGroupId });
  },

  setBrowserSelectedGroupId: (browserSelectedGroupId) => {
    if (get().browserSelectedGroupId === browserSelectedGroupId) return;
    set({ browserSelectedGroupId });
  },

  toggleHideAllAppearances: () => {
    set((s) => ({ hideAllAppearances: !s.hideAllAppearances }));
  },

  toggleGroupHidden: (groupId) => {
    set((s) => {
      const exists = s.hiddenGroupIds.includes(groupId);
      return {
        hiddenGroupIds: exists
          ? s.hiddenGroupIds.filter((id) => id !== groupId)
          : [...s.hiddenGroupIds, groupId],
      };
    });
  },

  open: () => {
    if (get().active) return;
    activateTool('appearance', 'Solid');
    appearanceOpenUndoMark = useDocumentStore.getState().undoStack.length;
    set({
      active: true,
      activeBodyId: null,
      pickingBody: true,
      targetMode: 'body',
      action: 'paint',
      editingGroupId: mintId('app_'),
      hoveredGroupId: null,
      browserSelectedGroupId: null,
      selectedBodyIds: [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: false,
    });
  },

  selectBody: (bodyId, clickedFaceKey) => {
    const s = get();
    if (s.hasPendingPreview && hasActiveTargets(s)) {
      dispatchToTargets(
        s.editingGroupId ?? mintId('app_'),
        s.targetMode,
        s.selectedBodyIds,
        s.selectedFaces,
        s.action,
        s.currentSpec(),
        s.bodyClickedFaceKeys,
      );
    }
    const doc = useDocumentStore.getState().document;
    const existingBodyGroup = deriveAppearanceAssignments(doc).find(
      (a) => a.targetMode === 'body' && a.bodyIds.includes(bodyId),
    );
    const existingSpec = existingBodyGroup?.appearance ?? doc.bodies[bodyId]?.appearance;
    const preset = existingSpec
      ? (MATERIAL_PRESET_BY_ID[existingSpec.material] ?? defaultPreset)
      : null;
    set({
      activeBodyId: bodyId,
      pickingBody: false,
      targetMode: 'body',
      action: 'paint',
      editingGroupId:
        existingBodyGroup && existingBodyGroup.bodyIds.length === 1
          ? existingBodyGroup.id
          : mintId('app_'),
      hoveredGroupId: null,
      browserSelectedGroupId: null,
      selectedBodyIds: [bodyId],
      selectedFaces: [],
      bodyClickedFaceKeys: clickedFaceKey ? { [bodyId]: clickedFaceKey } : {},
      hasPendingPreview: false,
      brushPrimed: false,
      ...(existingSpec && preset
        ? {
            material: existingSpec.material,
            color: normalizeHex(existingSpec.color),
            shininess: Math.round((1 - (existingSpec.roughness ?? preset.roughness)) * 100),
            textureScale: Math.round((existingSpec.textureScale ?? 1) * 100),
          }
        : {}),
    });
  },

  startPickBody: () => {
    const s = get();
    if (s.hasPendingPreview && hasActiveTargets(s)) {
      dispatchToTargets(
        s.editingGroupId ?? mintId('app_'),
        s.targetMode,
        s.selectedBodyIds,
        s.selectedFaces,
        s.action,
        s.currentSpec(),
        s.bodyClickedFaceKeys,
      );
    }
    set({
      pickingBody: true,
      hoveredGroupId: null,
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: false,
    });
  },

  clearBodyAppearances: (rawBodyId) => {
    const s = get();
    const bodyId = rawBodyId ?? s.activeBodyId;
    if (!bodyId) return;
    useDocumentStore.getState().dispatch({
      type: 'appearance.apply',
      version: 1,
      params: { bodyId, appearance: null, clearFaceOverrides: true },
      meta: { source: 'ui', label: 'Reset Body Appearance' },
    });
    set({
      editingGroupId: mintId('app_'),
      selectedBodyIds: s.targetMode === 'body' && s.activeBodyId === bodyId ? [bodyId] : [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: false,
    });
  },

  close: () => {
    if (!get().active) return;
    deactivateTool('appearance');
    set({
      active: false,
      activeBodyId: null,
      pickingBody: true,
      editingGroupId: null,
      hoveredGroupId: null,
      selectedBodyIds: [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: false,
    });
  },

  startNewGroup: () => {
    const s = get();
    if (s.hasPendingPreview && hasActiveTargets(s)) {
      dispatchToTargets(
        s.editingGroupId ?? mintId('app_'),
        s.targetMode,
        s.selectedBodyIds,
        s.selectedFaces,
        s.action,
        s.currentSpec(),
        s.bodyClickedFaceKeys,
      );
    }
    set({
      editingGroupId: mintId('app_'),
      hoveredGroupId: null,
      browserSelectedGroupId: null,
      pickingBody: s.activeBodyId ? false : true,
      targetMode: s.activeBodyId ? 'face' : s.targetMode,
      action: 'paint',
      selectedBodyIds: [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: true,
    });
  },

  cancelDraftGroup: () => {
    set({
      editingGroupId: null,
      hoveredGroupId: null,
      selectedBodyIds: [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: false,
    });
  },

  editGroup: (groupId) => {
    const s = get();
    if (s.active && s.hasPendingPreview && hasActiveTargets(s)) {
      dispatchToTargets(
        s.editingGroupId ?? mintId('app_'),
        s.targetMode,
        s.selectedBodyIds,
        s.selectedFaces,
        s.action,
        s.currentSpec(),
        s.bodyClickedFaceKeys,
      );
    }
    const doc = useDocumentStore.getState().document;
    const group = deriveAppearanceAssignments(doc).find((a) => a.id === groupId);
    if (!group) return;
    if (!s.active) {
      activateTool('appearance', 'Solid');
      appearanceOpenUndoMark = useDocumentStore.getState().undoStack.length;
    }
    const preset = MATERIAL_PRESET_BY_ID[group.appearance.material] ?? defaultPreset;
    const ownerBodyId = group.targetMode === 'body' ? (group.bodyIds[0] ?? null) : (group.faces[0]?.bodyId ?? null);
    set({
      active: true,
      activeBodyId: ownerBodyId ?? s.activeBodyId,
      pickingBody: false,
      editingGroupId: group.id,
      hoveredGroupId: null,
      browserSelectedGroupId: null,
      targetMode: group.targetMode,
      action: 'paint',
      material: group.appearance.material,
      color: normalizeHex(group.appearance.color),
      shininess: Math.round((1 - (group.appearance.roughness ?? preset.roughness)) * 100),
      textureScale: Math.round((group.appearance.textureScale ?? 1) * 100),
      selectedBodyIds: [...group.bodyIds],
      selectedFaces: group.faces.map((f) => ({ bodyId: f.bodyId, faceKey: f.faceKey })),
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: true,
    });
  },

  deleteGroup: (groupId) => {
    useDocumentStore.getState().dispatch({
      type: 'appearance.deleteGroup',
      version: 1,
      params: { id: groupId },
      meta: { source: 'ui', label: 'Delete Appearance' },
    });
    const s = get();
    set({
      ...(s.hoveredGroupId === groupId ? { hoveredGroupId: null } : {}),
      ...(s.browserSelectedGroupId === groupId ? { browserSelectedGroupId: null } : {}),
      ...(s.editingGroupId === groupId
        ? {
            editingGroupId: mintId('app_'),
            selectedBodyIds: [],
            selectedFaces: [],
            bodyClickedFaceKeys: {},
            hasPendingPreview: false,
          }
        : {}),
    });
  },

  commitPendingShine: () => {
    const s = get();
    if (!s.hasPendingPreview || !hasActiveTargets(s)) {
      if (s.hasPendingPreview) set({ hasPendingPreview: false });
      return;
    }
    const groupId = s.editingGroupId ?? mintId('app_');
    dispatchToTargets(
      groupId,
      s.targetMode,
      s.selectedBodyIds,
      s.selectedFaces,
      s.action,
      s.currentSpec(),
      s.bodyClickedFaceKeys,
    );
    set({ editingGroupId: groupId, hasPendingPreview: false });
  },

  undo: () => {
    const s = get();
    if (!s.active) return;
    const docStore = useDocumentStore.getState();
    // If the user picked faces without committing a brush change yet, undo just pops the last picked face.
    if (
      !s.brushPrimed &&
      s.targetMode === 'face' &&
      s.selectedFaces.length > 0 &&
      docStore.undoStack.length <= appearanceOpenUndoMark
    ) {
      set({ selectedFaces: s.selectedFaces.slice(0, -1), hasPendingPreview: false });
      return;
    }
    // Never undo past the modeling state from before Appearance opened (prevents accidental B-Rep regens).
    if (docStore.undoStack.length <= appearanceOpenUndoMark) return;
    docStore.undo();
    const nextDoc = useDocumentStore.getState().document;
    const group = s.editingGroupId
      ? deriveAppearanceAssignments(nextDoc).find((a) => a.id === s.editingGroupId)
      : null;
    if (group) {
      set({
        selectedBodyIds: group.targetMode === 'body' ? [...group.bodyIds] : [],
        selectedFaces: group.targetMode === 'face' ? group.faces.map((f) => ({ ...f })) : [],
        hasPendingPreview: false,
      });
    } else {
      set({ selectedBodyIds: [], selectedFaces: [], hasPendingPreview: false });
    }
  },

  redo: () => {
    const s = get();
    if (!s.active) return;
    const docStore = useDocumentStore.getState();
    if (docStore.redoStack.length === 0) return;
    docStore.redo();
    const nextDoc = useDocumentStore.getState().document;
    const group = s.editingGroupId
      ? deriveAppearanceAssignments(nextDoc).find((a) => a.id === s.editingGroupId)
      : null;
    if (group) {
      set({
        selectedBodyIds: group.targetMode === 'body' ? [...group.bodyIds] : [],
        selectedFaces: group.targetMode === 'face' ? group.faces.map((f) => ({ ...f })) : [],
        hasPendingPreview: false,
      });
    }
  },

  commit: () => {
    const s = get();
    if (!s.active) return;
    if (s.hasPendingPreview && hasActiveTargets(s)) {
      dispatchToTargets(
        s.editingGroupId ?? mintId('app_'),
        s.targetMode,
        s.selectedBodyIds,
        s.selectedFaces,
        s.action,
        s.currentSpec(),
        s.bodyClickedFaceKeys,
      );
    }
    deactivateTool('appearance');
    set({
      active: false,
      activeBodyId: null,
      pickingBody: true,
      editingGroupId: null,
      selectedBodyIds: [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: false,
    });
  },

  setTargetMode: (targetMode) => {
    const s = get();
    if (s.targetMode === targetMode && !s.pickingBody) return;
    if (s.hasPendingPreview && hasActiveTargets(s)) {
      dispatchToTargets(
        s.editingGroupId ?? mintId('app_'),
        s.targetMode,
        s.selectedBodyIds,
        s.selectedFaces,
        s.action,
        s.currentSpec(),
        s.bodyClickedFaceKeys,
      );
    }
    if (targetMode === 'body' && s.activeBodyId) {
      const doc = useDocumentStore.getState().document;
      const existingBodyGroup = deriveAppearanceAssignments(doc).find(
        (a) => a.targetMode === 'body' && a.bodyIds.includes(s.activeBodyId!),
      );
      const existingSpec = existingBodyGroup?.appearance ?? doc.bodies[s.activeBodyId]?.appearance;
      const preset = existingSpec
        ? (MATERIAL_PRESET_BY_ID[existingSpec.material] ?? defaultPreset)
        : null;
      set({
        targetMode: 'body',
        pickingBody: false,
        editingGroupId:
          existingBodyGroup && existingBodyGroup.bodyIds.length === 1
            ? existingBodyGroup.id
            : mintId('app_'),
        selectedBodyIds: [s.activeBodyId],
        selectedFaces: [],
        bodyClickedFaceKeys: {},
        hasPendingPreview: false,
        brushPrimed: false,
        ...(existingSpec && preset
          ? {
              material: existingSpec.material,
              color: normalizeHex(existingSpec.color),
              shininess: Math.round((1 - (existingSpec.roughness ?? preset.roughness)) * 100),
              textureScale: Math.round((existingSpec.textureScale ?? 1) * 100),
            }
          : {}),
      });
      return;
    }
    set({
      targetMode,
      ...(s.activeBodyId ? { pickingBody: false } : {}),
      editingGroupId: mintId('app_'),
      selectedBodyIds: [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: false,
    });
  },

  setFaceSelectMode: (faceSelectMode) => set({ faceSelectMode }),

  setAngleThresholdDeg: (deg) =>
    set({ angleThresholdDeg: Math.round(Math.max(5, Math.min(90, deg))) }),

  setAction: (action) => {
    const s = get();
    set({
      action,
      hasPendingPreview: false,
      brushPrimed: !hasActiveTargets(s) ? true : s.brushPrimed,
    });
    if (hasActiveTargets(s) && action === 'clear') {
      dispatchToTargets(
        s.editingGroupId ?? mintId('app_'),
        s.targetMode,
        s.selectedBodyIds,
        s.selectedFaces,
        'clear',
        get().currentSpec(),
        s.bodyClickedFaceKeys,
      );
    }
  },

  setMaterial: (material) => {
    const preset = MATERIAL_PRESET_BY_ID[material];
    const shininess = Math.round((1 - preset.roughness) * 100);
    const adoptDefaultColor =
      material === 'wood' ||
      material === 'concrete' ||
      material === 'metal-brushed' ||
      material === 'metal-chrome' ||
      material === 'glass';
    const prev = get();
    const live = hasActiveTargets(prev);
    const groupId = prev.editingGroupId ?? mintId('app_');
    set({
      editingGroupId: groupId,
      material,
      shininess,
      action: 'paint',
      color: adoptDefaultColor ? preset.defaultColor : prev.color,
      hasPendingPreview: false,
      brushPrimed: true,
    });
    if (live) {
      const next = get();
      dispatchToTargets(
        groupId,
        next.targetMode,
        next.selectedBodyIds,
        next.selectedFaces,
        'paint',
        next.currentSpec(),
        next.bodyClickedFaceKeys,
      );
    }
  },

  setColor: (rawColor, materialOverride) => {
    const color = normalizeHex(rawColor);
    const prev = get();
    const live = hasActiveTargets(prev);
    const groupId = prev.editingGroupId ?? mintId('app_');
    if (materialOverride) {
      const preset = MATERIAL_PRESET_BY_ID[materialOverride];
      set({
        editingGroupId: groupId,
        color,
        material: materialOverride,
        shininess: Math.round((1 - preset.roughness) * 100),
        action: 'paint',
        hasPendingPreview: false,
        brushPrimed: true,
      });
    } else {
      set({
        editingGroupId: groupId,
        color,
        action: 'paint',
        hasPendingPreview: false,
        brushPrimed: true,
      });
    }
    if (live) {
      const next = get();
      dispatchToTargets(
        groupId,
        next.targetMode,
        next.selectedBodyIds,
        next.selectedFaces,
        'paint',
        next.currentSpec(),
        next.bodyClickedFaceKeys,
      );
    }
  },

  setShininess: (shininess) => {
    const clamped = Math.round(Math.max(0, Math.min(100, shininess)));
    set((s) => ({
      shininess: clamped,
      action: 'paint',
      hasPendingPreview: hasActiveTargets(s) ? true : s.hasPendingPreview,
      brushPrimed: true,
    }));
  },

  setTextureScale: (scalePct) => {
    const clamped = Math.round(Math.max(25, Math.min(400, scalePct)));
    set((s) => ({
      textureScale: clamped,
      action: 'paint',
      hasPendingPreview: hasActiveTargets(s) ? true : s.hasPendingPreview,
      brushPrimed: true,
    }));
  },

  saveCurrentColor: () => {
    const color = normalizeHex(get().color);
    const existing = get().savedColors;
    if (existing.includes(color)) return;
    const next = [color, ...existing].slice(0, 24);
    saveSavedColors(next);
    set({ savedColors: next });
    useCloudStore.getState().schedulePrefsSync();
  },

  removeSavedColor: (rawColor) => {
    const color = normalizeHex(rawColor);
    const next = get().savedColors.filter((c) => c !== color);
    saveSavedColors(next);
    set({ savedColors: next });
    useCloudStore.getState().schedulePrefsSync();
  },

  setSavedColorsFromCloud: (colors) => {
    const normalized = Array.from(
      new Set(
        colors
          .filter((c): c is string => typeof c === 'string' && /^#?[0-9a-f]{6}$/i.test(c.trim()))
          .map((c) => normalizeHex(c)),
      ),
    ).slice(0, 24);
    saveSavedColors(normalized);
    set({ savedColors: normalized });
  },

  currentSpec: () => {
    const s = get();
    const preset = MATERIAL_PRESET_BY_ID[s.material];
    const roughness = Math.max(0.03, Math.min(0.98, 1 - s.shininess / 100));
    const textureScale = Math.max(0.25, Math.min(4, s.textureScale / 100));
    return {
      color: normalizeHex(s.color),
      material: s.material,
      roughness,
      metalness: preset.metalness,
      opacity: preset.opacity,
      ...(Math.abs(textureScale - 1) > 1e-4 ? { textureScale } : {}),
    };
  },

  selectHit: (bodyId, rawFaceKeys, additive = false) => {
    const s = get();
    if (!s.active) return;

    // Step 1: when choosing a body, clicking any body locks it as the active body.
    if (s.pickingBody && !s.brushPrimed) {
      const firstFaceKey = Array.isArray(rawFaceKeys) ? rawFaceKeys[0] : rawFaceKeys;
      get().selectBody(bodyId, firstFaceKey);
      return;
    }

    // In Faces mode with an active body, only allow picking faces on that body.
    if (s.targetMode === 'face' && s.activeBodyId && bodyId !== s.activeBodyId) {
      return;
    }

    const groupId = s.editingGroupId ?? mintId('app_');

    // Commit any in-flight shine/scale slider drag before switching/adding targets
    if (s.hasPendingPreview && hasActiveTargets(s)) {
      dispatchToTargets(
        groupId,
        s.targetMode,
        s.selectedBodyIds,
        s.selectedFaces,
        s.action,
        s.currentSpec(),
        s.bodyClickedFaceKeys,
      );
    }

    const faceKeys = Array.isArray(rawFaceKeys)
      ? rawFaceKeys.filter(Boolean)
      : rawFaceKeys
        ? [rawFaceKeys]
        : [];

    if (s.targetMode === 'face' && faceKeys.length > 0) {
      // Toggle off when every clicked face is already in the active set; otherwise add them
      const allAlreadySelected = faceKeys.every((fk) =>
        s.selectedFaces.some((f) => f.bodyId === bodyId && f.faceKey === fk),
      );

      let nextFaces: AppearanceFaceTarget[];
      if (allAlreadySelected && s.action === 'paint') {
        const drop = new Set(faceKeys);
        nextFaces = s.selectedFaces.filter(
          (f) => !(f.bodyId === bodyId && drop.has(f.faceKey)),
        );
      } else {
        const merged = [...s.selectedFaces];
        for (const fk of faceKeys) {
          if (!merged.some((f) => f.bodyId === bodyId && f.faceKey === fk)) {
            merged.push({ bodyId, faceKey: fk });
          }
        }
        nextFaces = merged;
      }

      if (s.action === 'clear') {
        const newlyHitTargets = faceKeys.map((faceKey) => ({ bodyId, faceKey }));
        dispatchToTargets(groupId, 'face', [], newlyHitTargets, 'clear', s.currentSpec());
        set({ editingGroupId: groupId, selectedFaces: nextFaces, hasPendingPreview: false });
        return;
      }

      if (s.brushPrimed) {
        dispatchToTargets(groupId, 'face', [], nextFaces, 'paint', s.currentSpec());
        set({ editingGroupId: groupId, selectedFaces: nextFaces, hasPendingPreview: false });
        return;
      }

      // First pick before dialing brush: adopt existing face appearance into HUD controls
      if (s.selectedFaces.length === 0 && faceKeys.length > 0) {
        const doc = useDocumentStore.getState().document;
        const existing =
          resolveFaceAppearance(doc.faceAppearances?.[bodyId], faceKeys[0])?.spec ??
          doc.bodies[bodyId]?.appearance;
        if (existing) {
          const preset = MATERIAL_PRESET_BY_ID[existing.material] ?? defaultPreset;
          set({
            editingGroupId: groupId,
            selectedFaces: nextFaces,
            material: existing.material,
            color: normalizeHex(existing.color),
            shininess: Math.round((1 - (existing.roughness ?? preset.roughness)) * 100),
            textureScale: Math.round((existing.textureScale ?? 1) * 100),
            hasPendingPreview: false,
          });
          return;
        }
      }

      set({ editingGroupId: groupId, selectedFaces: nextFaces, hasPendingPreview: false });
      return;
    }

    // Body mode
    const clickedFaceKey = faceKeys[0];
    const doc = useDocumentStore.getState().document;
    const isEditingExistingGroup = deriveAppearanceAssignments(doc).some(
      (a) => a.id === groupId && a.targetMode === 'body',
    );
    const alreadySelected = s.selectedBodyIds.includes(bodyId);
    const toggleMode = additive || isEditingExistingGroup;
    const nextBodyIds = toggleMode
      ? alreadySelected
        ? s.selectedBodyIds.filter((id) => id !== bodyId)
        : [...s.selectedBodyIds, bodyId]
      : [bodyId];
    const nextClickedMap: Record<string, string> = toggleMode ? { ...s.bodyClickedFaceKeys } : {};
    if (clickedFaceKey && nextBodyIds.includes(bodyId)) {
      nextClickedMap[bodyId] = clickedFaceKey;
    } else if (!nextBodyIds.includes(bodyId)) {
      delete nextClickedMap[bodyId];
    }

    if (s.action === 'clear') {
      dispatchToTargets(groupId, 'body', [bodyId], [], 'clear', s.currentSpec(), nextClickedMap);
      set({
        editingGroupId: groupId,
        selectedBodyIds: nextBodyIds,
        bodyClickedFaceKeys: nextClickedMap,
        hasPendingPreview: false,
      });
      return;
    }

    if (s.brushPrimed) {
      dispatchToTargets(groupId, 'body', nextBodyIds, [], 'paint', s.currentSpec(), nextClickedMap);
      set({
        editingGroupId: groupId,
        selectedBodyIds: nextBodyIds,
        bodyClickedFaceKeys: nextClickedMap,
        hasPendingPreview: false,
      });
      return;
    }

    if (!additive) {
      const existing = doc.bodies[bodyId]?.appearance;
      if (existing) {
        const preset = MATERIAL_PRESET_BY_ID[existing.material] ?? defaultPreset;
        set({
          editingGroupId: groupId,
          selectedBodyIds: nextBodyIds,
          bodyClickedFaceKeys: nextClickedMap,
          material: existing.material,
          color: normalizeHex(existing.color),
          shininess: Math.round((1 - (existing.roughness ?? preset.roughness)) * 100),
          textureScale: Math.round((existing.textureScale ?? 1) * 100),
          hasPendingPreview: false,
        });
        return;
      }
    }

    set({
      selectedBodyIds: nextBodyIds,
      bodyClickedFaceKeys: nextClickedMap,
      hasPendingPreview: false,
    });
  },

  applyToHit: (bodyId, faceKey) => {
    const s = get();
    if (!s.active) return;
    const appearance = s.action === 'clear' ? null : s.currentSpec();
    if (s.targetMode === 'face' && faceKey) {
      useDocumentStore.getState().dispatch({
        type: 'appearance.apply',
        version: 1,
        params: {
          bodyId,
          faceKeys: [faceKey],
          appearance,
        },
        meta: { source: 'ui', label: appearance ? 'Paint Face' : 'Clear Face Appearance' },
      });
      return;
    }
    useDocumentStore.getState().dispatch({
      type: 'appearance.apply',
      version: 1,
      params: {
        bodyId,
        appearance,
        clearFaceOverrides: s.action === 'clear',
      },
      meta: { source: 'ui', label: appearance ? 'Paint Body' : 'Reset Body Appearance' },
    });
  },

  clearSelection: () =>
    set({
      selectedBodyIds: [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
    }),

  clearAll: () => {
    set({
      hasPendingPreview: false,
      brushPrimed: false,
    });
    useDocumentStore.getState().dispatch({
      type: 'appearance.clearAll',
      version: 1,
      params: {},
      meta: { source: 'ui', label: 'Clear All Appearances' },
    });
  },
}));

registerToolSession({
  id: 'appearance',
  section: 'Solid',
  isActive: () => useAppearanceStore.getState().active,
  close: () => useAppearanceStore.getState().close(),
});
