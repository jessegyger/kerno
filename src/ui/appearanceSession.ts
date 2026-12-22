import { create } from 'zustand';
import type { AppearanceMaterialId, AppearanceSpec } from '../core/document/types';
import { mintId } from '../core/document/edit';
import { deriveAppearanceAssignments } from '../core/appearance/assignments';
import {
  expandFaceSelection,
  resolveFaceAppearance,
  type AppearanceFaceSelectMode,
} from '../core/appearance/faceSelect';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import {
  COMMON_FILAMENT_COLORS,
  MATERIAL_PRESET_BY_ID,
  loadSavedColors,
  normalizeHex,
  saveSavedColors,
} from '../core/appearance/presets';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { bodyIdsOf, pickedFacesOf, useSelectionStore } from '../session/selection';
import { useCloudStore } from '../cloud/cloudStore';

export type AppearanceTargetMode = 'body' | 'face';
export type AppearanceBrushAction = 'paint' | 'clear';

export interface AppearanceFaceTarget {
  bodyId: string;
  faceKey: string;
}

function dispatchPatchToGroups(
  groupIds: string[],
  patch: Partial<AppearanceSpec>,
  label: string,
): void {
  const doc = useDocumentStore.getState().document;
  const allGroups = deriveAppearanceAssignments(doc);
  const commands = [];
  for (const id of groupIds) {
    const group = allGroups.find((g) => g.id === id);
    if (!group) continue;
    const nextAppearance: AppearanceSpec = {
      ...group.appearance,
      ...patch,
    };
    commands.push({
      type: 'appearance.upsertGroup' as const,
      version: 1,
      params: {
        id: group.id,
        targetMode: group.targetMode,
        appearance: nextAppearance,
        bodyIds: group.bodyIds,
        faces: group.faces,
      },
      meta: { source: 'ui' as const, label },
    });
  }
  if (commands.length === 0) return;
  if (commands.length === 1) {
    useDocumentStore.getState().dispatch(commands[0]);
  } else {
    useDocumentStore.getState().dispatchTransaction({ label, commands });
  }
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
  /** Max adjacent face hops (1..6) for 'angle' connected-face selector. */
  angleMaxHops: number;
  /** Seed face(s) clicked while in Angle mode so adjusting Depth / Angle sliders live-updates colored faces. */
  angleSeedFaces: AppearanceFaceTarget[];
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
  /** Additional group IDs multi-selected via Shift or Cmd/Ctrl click for batch material/texture/color edits. */
  selectedGroupIds: string[];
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
  toggleBodyInSelection: (bodyId: string, clickedFaceKey?: string) => void;
  selectBody: (bodyId: string, clickedFaceKey?: string, additive?: boolean) => void;
  selectBodies: (bodyIds: string[], keepPicking?: boolean) => void;
  selectAllBodies: (bodyIds: string[]) => void;
  startPickBody: () => void;
  clearBodyAppearances: (bodyId?: string) => void;
  undo: () => void;
  redo: () => void;
  commit: () => void;
  commitPendingShine: () => void;
  startNewGroup: () => void;
  cancelDraftGroup: () => void;
  editGroup: (groupId: string) => void;
  toggleGroupSelection: (groupId: string, rangeIds?: string[]) => void;
  deleteGroup: (groupId: string) => void;
  deleteGroupFromBody: (groupId: string, bodyId: string) => void;
  setHoveredGroupId: (groupId: string | null) => void;
  setBrowserSelectedGroupId: (groupId: string | null) => void;
  toggleHideAllAppearances: () => void;
  toggleGroupHidden: (groupId: string) => void;
  setTargetMode: (mode: AppearanceTargetMode) => void;
  setFaceSelectMode: (mode: AppearanceFaceSelectMode) => void;
  setAngleThresholdDeg: (deg: number) => void;
  setAngleMaxHops: (hops: number) => void;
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
  /** Clear all body and face appearances on the currently active body only. */
  clearActiveBody: () => void;
  clearAll: () => void;
}

const defaultPreset = MATERIAL_PRESET_BY_ID['solid'];
const APPEARANCE_VISIBILITY_KEY_PREFIX = 'kerno.appearanceVisibility.v1:';

function readAppearanceVisibility(docId: string | undefined): {
  hideAllAppearances: boolean;
  hiddenGroupIds: string[];
} {
  if (!docId || typeof localStorage === 'undefined') {
    return { hideAllAppearances: false, hiddenGroupIds: [] };
  }
  try {
    const raw = localStorage.getItem(APPEARANCE_VISIBILITY_KEY_PREFIX + docId);
    if (!raw) return { hideAllAppearances: false, hiddenGroupIds: [] };
    const parsed = JSON.parse(raw) as { hideAllAppearances?: unknown; hiddenGroupIds?: unknown };
    return {
      hideAllAppearances: parsed.hideAllAppearances === true,
      hiddenGroupIds: Array.isArray(parsed.hiddenGroupIds)
        ? parsed.hiddenGroupIds.filter((id): id is string => typeof id === 'string')
        : [],
    };
  } catch {
    return { hideAllAppearances: false, hiddenGroupIds: [] };
  }
}

function writeAppearanceVisibility(
  docId: string | undefined,
  hideAllAppearances: boolean,
  hiddenGroupIds: string[],
): void {
  if (!docId || typeof localStorage === 'undefined') return;
  try {
    if (!hideAllAppearances && hiddenGroupIds.length === 0) {
      localStorage.removeItem(APPEARANCE_VISIBILITY_KEY_PREFIX + docId);
    } else {
      localStorage.setItem(
        APPEARANCE_VISIBILITY_KEY_PREFIX + docId,
        JSON.stringify({ hideAllAppearances, hiddenGroupIds }),
      );
    }
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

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
  angleThresholdDeg: 90,
  angleMaxHops: 1,
  angleSeedFaces: [],
  action: 'paint',
  material: 'solid',
  color: COMMON_FILAMENT_COLORS[0]?.color ?? '#18181b',
  shininess: Math.round((1 - defaultPreset.roughness) * 100),
  textureScale: 100,
  savedColors: loadSavedColors(),

  editingGroupId: null,
  selectedGroupIds: [],
  hoveredGroupId: null,
  browserSelectedGroupId: null,
  hideAllAppearances: readAppearanceVisibility(useDocumentStore.getState().document.id).hideAllAppearances,
  hiddenGroupIds: readAppearanceVisibility(useDocumentStore.getState().document.id).hiddenGroupIds,
  selectedBodyIds: [],
  selectedFaces: [],
  bodyClickedFaceKeys: {},
  hasPendingPreview: false,
  brushPrimed: true,

  setHoveredGroupId: (hoveredGroupId) => {
    if (get().hoveredGroupId === hoveredGroupId) return;
    set({ hoveredGroupId });
  },

  setBrowserSelectedGroupId: (browserSelectedGroupId) => {
    if (get().browserSelectedGroupId === browserSelectedGroupId) return;
    set({ browserSelectedGroupId });
  },

  toggleHideAllAppearances: () => {
    set((s) => {
      const next = !s.hideAllAppearances;
      writeAppearanceVisibility(useDocumentStore.getState().document.id, next, s.hiddenGroupIds);
      return { hideAllAppearances: next };
    });
  },

  toggleGroupHidden: (groupId) => {
    set((s) => {
      const exists = s.hiddenGroupIds.includes(groupId);
      const nextIds = exists
        ? s.hiddenGroupIds.filter((id) => id !== groupId)
        : [...s.hiddenGroupIds, groupId];
      writeAppearanceVisibility(useDocumentStore.getState().document.id, s.hideAllAppearances, nextIds);
      return { hiddenGroupIds: nextIds };
    });
  },

  open: () => {
    if (get().active) return;
    activateTool('appearance', 'Solid');
    appearanceOpenUndoMark = useDocumentStore.getState().undoStack.length;
    const selItems = useSelectionStore.getState().items;
    const preBodySet = new Set<string>();
    for (const id of bodyIdsOf(selItems)) preBodySet.add(id);
    for (const pf of pickedFacesOf(selItems)) preBodySet.add(pf.bodyId);
    const preBodies = [...preBodySet];
    if (preBodies.length > 0) {
      const doc = useDocumentStore.getState().document;
      const singleId = preBodies.length === 1 ? preBodies[0] : null;
      const existingBodyGroup = singleId
        ? deriveAppearanceAssignments(doc).find(
            (a) => a.targetMode === 'body' && a.bodyIds.length === 1 && a.bodyIds[0] === singleId,
          )
        : undefined;
      const existingSpec = existingBodyGroup?.appearance ?? (singleId ? doc.bodies[singleId]?.appearance : undefined);
      const preset = existingSpec ? (MATERIAL_PRESET_BY_ID[existingSpec.material] ?? defaultPreset) : null;
      set({
        active: true,
        activeBodyId: preBodies[0],
        pickingBody: false,
        targetMode: 'body',
        action: 'paint',
        editingGroupId: existingBodyGroup ? existingBodyGroup.id : mintId('app_'),
        hoveredGroupId: null,
        browserSelectedGroupId: null,
        selectedBodyIds: preBodies,
        selectedFaces: [],
        bodyClickedFaceKeys: {},
        hasPendingPreview: false,
        brushPrimed: true,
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
    const projectAssignments = deriveAppearanceAssignments(useDocumentStore.getState().document);
    const defaultColor =
      projectAssignments[0]?.appearance.color ?? COMMON_FILAMENT_COLORS[0]?.color ?? '#18181b';
    set({
      active: true,
      activeBodyId: null,
      pickingBody: true,
      targetMode: 'body',
      action: 'paint',
      color: defaultColor,
      editingGroupId: mintId('app_'),
      hoveredGroupId: null,
      browserSelectedGroupId: null,
      selectedBodyIds: [],
      selectedFaces: [],
      angleSeedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: true,
    });
  },

  toggleBodyInSelection: (bodyId, clickedFaceKey) => {
    const s = get();
    const isAlready = s.selectedBodyIds.includes(bodyId);
    const nextIds = isAlready
      ? s.selectedBodyIds.filter((id) => id !== bodyId)
      : [...s.selectedBodyIds, bodyId];
    const nextClickedMap: Record<string, string> = { ...s.bodyClickedFaceKeys };
    if (clickedFaceKey && !isAlready) {
      nextClickedMap[bodyId] = clickedFaceKey;
    } else if (isAlready) {
      delete nextClickedMap[bodyId];
    }
    const nextGroupId = s.editingGroupId ?? mintId('app_');
    set({
      activeBodyId: nextIds[0] ?? null,
      pickingBody: false,
      targetMode: 'body',
      editingGroupId: nextGroupId,
      hoveredGroupId: null,
      browserSelectedGroupId: null,
      selectedBodyIds: nextIds,
      selectedFaces: [],
      bodyClickedFaceKeys: nextClickedMap,
      hasPendingPreview: false,
      brushPrimed: false,
    });
    if (nextIds.length > 0) {
      dispatchToTargets(
        nextGroupId,
        'body',
        nextIds,
        [],
        s.action,
        s.currentSpec(),
        nextClickedMap,
      );
    }
  },

  selectBody: (bodyId, clickedFaceKey, additive = false) => {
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
    if (additive) {
      const exists = s.selectedBodyIds.includes(bodyId);
      const nextIds = exists
        ? s.selectedBodyIds.filter((id) => id !== bodyId)
        : [...s.selectedBodyIds, bodyId];
      const nextClicked = { ...s.bodyClickedFaceKeys };
      if (clickedFaceKey && !exists) nextClicked[bodyId] = clickedFaceKey;
      if (exists) delete nextClicked[bodyId];
      set({
        activeBodyId: nextIds[0] ?? null,
        pickingBody: true,
        targetMode: 'body',
        action: 'paint',
        editingGroupId: mintId('app_'),
        hoveredGroupId: null,
        browserSelectedGroupId: null,
        selectedBodyIds: nextIds,
        selectedFaces: [],
        bodyClickedFaceKeys: nextClicked,
        hasPendingPreview: false,
        brushPrimed: true,
      });
      return;
    }
    const doc = useDocumentStore.getState().document;
    const allGroups = deriveAppearanceAssignments(doc);
    const owningBodyGroup = allGroups.find(
      (a) => a.targetMode === 'body' && a.bodyIds.includes(bodyId),
    );
    const existingSpec = owningBodyGroup?.appearance ?? doc.bodies[bodyId]?.appearance;
    const preset = existingSpec
      ? (MATERIAL_PRESET_BY_ID[existingSpec.material] ?? defaultPreset)
      : null;
    const nextGroupId =
      owningBodyGroup && owningBodyGroup.bodyIds.length === 1
        ? owningBodyGroup.id
        : mintId('app_');
    // Note: if `bodyId` belongs to a multi-body linked group, we intentionally do NOT
    // prematurely unlink it on click — `nextGroupId` is a fresh group ID, so:
    // - switching straight to Faces mode preserves the linked multi-body group intact;
    // - editing this body's Whole Body color/material cleanly unlinks only `bodyId` via upsertGroup.
    set({
      activeBodyId: bodyId,
      pickingBody: false,
      targetMode: 'body',
      action: 'paint',
      editingGroupId: nextGroupId,
      hoveredGroupId: null,
      browserSelectedGroupId: null,
      selectedBodyIds: [bodyId],
      selectedFaces: [],
      bodyClickedFaceKeys: clickedFaceKey ? { [bodyId]: clickedFaceKey } : {},
      hasPendingPreview: false,
      brushPrimed: true,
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

  selectBodies: (bodyIds, keepPicking = true) => {
    const unique = [...new Set(bodyIds)];
    set({
      activeBodyId: unique[0] ?? null,
      pickingBody: keepPicking,
      targetMode: 'body',
      action: 'paint',
      editingGroupId: mintId('app_'),
      hoveredGroupId: null,
      browserSelectedGroupId: null,
      selectedBodyIds: unique,
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: true,
    });
  },

  selectAllBodies: (bodyIds) => {
    if (bodyIds.length === 0) return;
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
      activeBodyId: bodyIds[0],
      pickingBody: false,
      targetMode: 'body',
      action: 'paint',
      editingGroupId: mintId('app_'),
      hoveredGroupId: null,
      browserSelectedGroupId: null,
      selectedBodyIds: [...bodyIds],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: true,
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
      selectedBodyIds: [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: true,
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
      brushPrimed: true,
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
  selectedGroupIds: [],
      hoveredGroupId: null,
      selectedBodyIds: [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: true,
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
      selectedGroupIds: [],
      hoveredGroupId: null,
      browserSelectedGroupId: null,
      pickingBody: false,
      targetMode: s.targetMode,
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
  selectedGroupIds: [],
      hoveredGroupId: null,
      selectedBodyIds: [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: true,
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
      selectedGroupIds: [group.id],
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

  toggleGroupSelection: (groupId, rangeIds) => {
    const s = get();
    const doc = useDocumentStore.getState().document;
    const allGroups = deriveAppearanceAssignments(doc);
    let nextIds: string[];
    if (rangeIds && rangeIds.length > 0) {
      nextIds = Array.from(new Set([...s.selectedGroupIds, ...rangeIds]));
    } else if (s.selectedGroupIds.includes(groupId)) {
      nextIds = s.selectedGroupIds.filter((id) => id !== groupId);
    } else {
      const base =
        s.selectedGroupIds.length > 0
          ? s.selectedGroupIds
          : s.editingGroupId && allGroups.some((g) => g.id === s.editingGroupId)
            ? [s.editingGroupId]
            : [];
      nextIds = Array.from(new Set([...base, groupId]));
    }
    const primary = nextIds.includes(groupId) ? groupId : (nextIds[nextIds.length - 1] ?? null);
    const primaryGroup = primary ? allGroups.find((g) => g.id === primary) : null;
    const preset = primaryGroup
      ? (MATERIAL_PRESET_BY_ID[primaryGroup.appearance.material] ?? defaultPreset)
      : null;
    set({
      editingGroupId: primary,
      selectedGroupIds: nextIds,
      hoveredGroupId: null,
      browserSelectedGroupId: null,
      ...(primaryGroup && preset
        ? {
            material: primaryGroup.appearance.material,
            color: normalizeHex(primaryGroup.appearance.color),
            shininess: Math.round((1 - (primaryGroup.appearance.roughness ?? preset.roughness)) * 100),
            textureScale: Math.round((primaryGroup.appearance.textureScale ?? 1) * 100),
            selectedBodyIds: nextIds.length === 1 ? [...primaryGroup.bodyIds] : [],
            selectedFaces:
              nextIds.length === 1
                ? primaryGroup.faces.map((f) => ({ bodyId: f.bodyId, faceKey: f.faceKey }))
                : [],
          }
        : {}),
      hasPendingPreview: false,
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

  deleteGroupFromBody: (groupId, bodyId) => {
    const doc = useDocumentStore.getState().document;
    const group = deriveAppearanceAssignments(doc).find((g) => g.id === groupId);
    if (!group) return;
    const remainingBodyIds =
      group.targetMode === 'body' ? group.bodyIds.filter((id) => id !== bodyId) : group.bodyIds;
    const remainingFaces =
      group.targetMode === 'face' ? group.faces.filter((f) => f.bodyId !== bodyId) : group.faces;
    const isEmpty =
      group.targetMode === 'body' ? remainingBodyIds.length === 0 : remainingFaces.length === 0;
    if (isEmpty) {
      get().deleteGroup(groupId);
      return;
    }
    useDocumentStore.getState().dispatch({
      type: 'appearance.upsertGroup',
      version: 1,
      params: {
        id: group.id,
        targetMode: group.targetMode,
        appearance: group.appearance,
        bodyIds: remainingBodyIds,
        faces: remainingFaces,
      },
      meta: { source: 'ui', label: 'Remove Appearance from Body' },
    });
    const s = get();
    if (s.editingGroupId === groupId) {
      set({
        selectedBodyIds: remainingBodyIds,
        selectedFaces: remainingFaces,
      });
    }
  },

  commitPendingShine: () => {
    const s = get();
    if (!s.hasPendingPreview) return;
    if (s.selectedGroupIds.length > 1) {
      const roughness = Math.max(0.03, Math.min(0.98, 1 - s.shininess / 100));
      const textureScale = Math.max(0.25, Math.min(4, s.textureScale / 100));
      dispatchPatchToGroups(
        s.selectedGroupIds,
        { roughness, ...(Math.abs(textureScale - 1) > 1e-4 ? { textureScale } : { textureScale: undefined }) },
        'Update Group Finish',
      );
      set({ hasPendingPreview: false });
      return;
    }
    if (!hasActiveTargets(s)) {
      set({ hasPendingPreview: false });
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
  selectedGroupIds: [],
      selectedBodyIds: [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: true,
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
        brushPrimed: true,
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
      pickingBody: false,
      editingGroupId: mintId('app_'),
      selectedGroupIds: [],
      selectedBodyIds: [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: true,
    });
  },

  setFaceSelectMode: (faceSelectMode) =>
    set((s) => ({
      faceSelectMode,
      angleSeedFaces: faceSelectMode === 'angle' ? s.angleSeedFaces : [],
    })),

  setAngleThresholdDeg: (deg) => {
    const nextDeg = Math.round(Math.max(5, Math.min(180, deg)));
    set({ angleThresholdDeg: nextDeg });
    const s = get();
    if (s.active && s.targetMode === 'face' && s.faceSelectMode === 'angle' && s.angleSeedFaces.length > 0) {
      const solids = useKernelStore.getState().solids;
      const nextFaces: AppearanceFaceTarget[] = [];
      const seen = new Set<string>();
      for (const seed of s.angleSeedFaces) {
        const solid = solids.find((item) => item.bodyId === seed.bodyId);
        const expanded = solid
          ? expandFaceSelection(solid, seed.faceKey, 'angle', nextDeg, 0.005, s.angleMaxHops)
          : [seed.faceKey];
        for (const fk of expanded) {
          const id = `${seed.bodyId}:${fk}`;
          if (seen.has(id)) continue;
          seen.add(id);
          nextFaces.push({ bodyId: seed.bodyId, faceKey: fk });
        }
      }
      const groupId = s.editingGroupId ?? mintId('app_');
      set({ selectedFaces: nextFaces, editingGroupId: groupId });
      if (nextFaces.length > 0) {
        dispatchToTargets(groupId, 'face', [], nextFaces, s.action, s.currentSpec());
      }
    }
  },

  setAngleMaxHops: (hops) => {
    const nextHops = Math.round(Math.max(1, Math.min(6, hops)));
    set({ angleMaxHops: nextHops });
    const s = get();
    if (s.active && s.targetMode === 'face' && s.faceSelectMode === 'angle' && s.angleSeedFaces.length > 0) {
      const solids = useKernelStore.getState().solids;
      const nextFaces: AppearanceFaceTarget[] = [];
      const seen = new Set<string>();
      for (const seed of s.angleSeedFaces) {
        const solid = solids.find((item) => item.bodyId === seed.bodyId);
        const expanded = solid
          ? expandFaceSelection(solid, seed.faceKey, 'angle', s.angleThresholdDeg, 0.005, nextHops)
          : [seed.faceKey];
        for (const fk of expanded) {
          const id = `${seed.bodyId}:${fk}`;
          if (seen.has(id)) continue;
          seen.add(id);
          nextFaces.push({ bodyId: seed.bodyId, faceKey: fk });
        }
      }
      const groupId = s.editingGroupId ?? mintId('app_');
      set({ selectedFaces: nextFaces, editingGroupId: groupId });
      if (nextFaces.length > 0) {
        dispatchToTargets(groupId, 'face', [], nextFaces, s.action, s.currentSpec());
      }
    }
  },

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
    if (prev.selectedGroupIds.length > 1) {
      set({
        material,
        shininess,
        action: 'paint',
        hasPendingPreview: false,
        brushPrimed: true,
      });
      dispatchPatchToGroups(
        prev.selectedGroupIds,
        {
          material,
          roughness: preset.roughness,
          metalness: preset.metalness,
          opacity: preset.opacity,
        },
        'Apply Material to Groups',
      );
      return;
    }
    const live = hasActiveTargets(prev);
    const groupId = prev.editingGroupId ?? mintId('app_');
    set({
      editingGroupId: groupId,
      ...(live ? { pickingBody: false } : {}),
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
    if (prev.selectedGroupIds.length > 1) {
      const patch: Partial<AppearanceSpec> = materialOverride
        ? (() => {
            const preset = MATERIAL_PRESET_BY_ID[materialOverride];
            return {
              color,
              material: materialOverride,
              roughness: preset.roughness,
              metalness: preset.metalness,
              opacity: preset.opacity,
            };
          })()
        : { color };
      set({
        color,
        ...(materialOverride
          ? {
              material: materialOverride,
              shininess: Math.round((1 - MATERIAL_PRESET_BY_ID[materialOverride].roughness) * 100),
            }
          : {}),
        action: 'paint',
        hasPendingPreview: false,
        brushPrimed: true,
      });
      dispatchPatchToGroups(prev.selectedGroupIds, patch, 'Apply Color to Groups');
      return;
    }
    const live = hasActiveTargets(prev);
    const groupId = prev.editingGroupId ?? mintId('app_');
    if (materialOverride) {
      const preset = MATERIAL_PRESET_BY_ID[materialOverride];
      set({
        editingGroupId: groupId,
        ...(live ? { pickingBody: false } : {}),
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
        ...(live ? { pickingBody: false } : {}),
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
      hasPendingPreview: hasActiveTargets(s) || s.selectedGroupIds.length > 1 ? true : s.hasPendingPreview,
      brushPrimed: true,
    }));
  },

  setTextureScale: (scalePct) => {
    const clamped = Math.round(Math.max(25, Math.min(400, scalePct)));
    set((s) => ({
      textureScale: clamped,
      action: 'paint',
      hasPendingPreview: hasActiveTargets(s) || s.selectedGroupIds.length > 1 ? true : s.hasPendingPreview,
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

    // Direct paint: clicking a body in Whole Body mode always toggles it in the active linked group
    // and paints immediately on every click (no Shift/Ctrl or second click needed).
    if (s.targetMode === 'body') {
      const firstFaceKey = Array.isArray(rawFaceKeys) ? rawFaceKeys[0] : rawFaceKeys;
      get().toggleBodyInSelection(bodyId, firstFaceKey);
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
      let nextAngleSeeds = s.angleSeedFaces;
      const clickedSeedKey = faceKeys[0];
      if (allAlreadySelected && s.action === 'paint') {
        const drop = new Set(faceKeys);
        nextFaces = s.selectedFaces.filter(
          (f) => !(f.bodyId === bodyId && drop.has(f.faceKey)),
        );
        if (s.faceSelectMode === 'angle' && clickedSeedKey) {
          nextAngleSeeds = s.angleSeedFaces.filter(
            (seed) => !(seed.bodyId === bodyId && seed.faceKey === clickedSeedKey),
          );
        }
      } else {
        const merged = [...s.selectedFaces];
        for (const fk of faceKeys) {
          if (!merged.some((f) => f.bodyId === bodyId && f.faceKey === fk)) {
            merged.push({ bodyId, faceKey: fk });
          }
        }
        nextFaces = merged;
        if (s.faceSelectMode === 'angle' && clickedSeedKey) {
          if (!nextAngleSeeds.some((seed) => seed.bodyId === bodyId && seed.faceKey === clickedSeedKey)) {
            nextAngleSeeds = [...nextAngleSeeds, { bodyId, faceKey: clickedSeedKey }];
          }
        }
      }
      set({ angleSeedFaces: nextAngleSeeds });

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

    // Body mode:
    // - Plain click on another body switches to it and paints it independently (never silently links).
    // - Shift+click (`additive`) explicitly adds/removes bodies in one linked multi-body group.
    const clickedFaceKey = faceKeys[0];
    const doc = useDocumentStore.getState().document;
    const alreadySelected = s.selectedBodyIds.includes(bodyId);
    const switchingBody = !additive && !alreadySelected;
    const existingSingleGroup = switchingBody
      ? deriveAppearanceAssignments(doc).find(
          (a) => a.targetMode === 'body' && a.bodyIds.length === 1 && a.bodyIds[0] === bodyId,
        )
      : undefined;
    const targetGroupId = switchingBody
      ? (existingSingleGroup?.id ?? mintId('app_'))
      : groupId;
    const nextBodyIds = additive
      ? alreadySelected
        ? s.selectedBodyIds.filter((id) => id !== bodyId)
        : [...s.selectedBodyIds, bodyId]
      : [bodyId];
    const nextClickedMap: Record<string, string> = additive ? { ...s.bodyClickedFaceKeys } : {};
    if (clickedFaceKey && nextBodyIds.includes(bodyId)) {
      nextClickedMap[bodyId] = clickedFaceKey;
    } else if (!nextBodyIds.includes(bodyId)) {
      delete nextClickedMap[bodyId];
    }

    if (s.action === 'clear') {
      dispatchToTargets(targetGroupId, 'body', [bodyId], [], 'clear', s.currentSpec(), nextClickedMap);
      set({
        activeBodyId: nextBodyIds[0] ?? s.activeBodyId,
        editingGroupId: targetGroupId,
        selectedBodyIds: nextBodyIds,
        bodyClickedFaceKeys: nextClickedMap,
        hasPendingPreview: false,
      });
      return;
    }

    if (s.brushPrimed) {
      dispatchToTargets(targetGroupId, 'body', nextBodyIds, [], 'paint', s.currentSpec(), nextClickedMap);
      set({
        activeBodyId: nextBodyIds[0] ?? s.activeBodyId,
        editingGroupId: targetGroupId,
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

  clearActiveBody: () => {
    const s = get();
    const bodyId = s.activeBodyId;
    if (!bodyId) return;
    useDocumentStore.getState().dispatch({
      type: 'appearance.apply',
      version: 1,
      params: {
        bodyId,
        appearance: null,
        clearFaceOverrides: true,
      },
      meta: { source: 'ui', label: 'Clear Body Appearances' },
    });
    set({
      editingGroupId: mintId('app_'),
      hoveredGroupId: null,
      selectedBodyIds: s.targetMode === 'body' ? [bodyId] : [],
      selectedFaces: [],
      bodyClickedFaceKeys: {},
      hasPendingPreview: false,
      brushPrimed: true,
    });
  },

  clearAll: () => {
    set({
      hasPendingPreview: false,
      brushPrimed: true,
    });
    useDocumentStore.getState().dispatch({
      type: 'appearance.clearAll',
      version: 1,
      params: {},
      meta: { source: 'ui', label: 'Clear All Appearances' },
    });
  },
}));

let lastAppearanceDocId = useDocumentStore.getState().document.id;
useDocumentStore.subscribe((state) => {
  const docId = state.document.id;
  if (docId === lastAppearanceDocId) return;
  lastAppearanceDocId = docId;
  const vis = readAppearanceVisibility(docId);
  useAppearanceStore.setState({
    hideAllAppearances: vis.hideAllAppearances,
    hiddenGroupIds: vis.hiddenGroupIds,
  });
});

registerToolSession({
  id: 'appearance',
  section: 'Solid',
  isActive: () => useAppearanceStore.getState().active,
  close: () => useAppearanceStore.getState().close(),
});
