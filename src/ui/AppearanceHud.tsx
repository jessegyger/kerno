import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Check, ChevronDown, Eraser, Eye, EyeOff, Paintbrush, Palette, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type { AppearanceMaterialId, AppearanceSpec } from '../core/document/types';
import {
  deriveAppearanceAssignments,
  formatAppearanceAssignmentLabel,
} from '../core/appearance/assignments';
import {
  COMMON_FILAMENT_COLORS,
  MATERIAL_PRESETS,
  materialHasTexture,
} from '../core/appearance/presets';
import { useDocumentStore } from '../core/commands/store';
import { profileMaterials } from '../print/printProfiles';
import { useKernelStore } from '../kernel/client';
import { useSelectionStore } from '../session/selection';
import { useAppearanceStore } from './appearanceSession';
import { browserBodyRows } from './browserBodies';
import { ToolHudShell } from './ToolHudShell';
import { cssVar } from './theme';
import { useT } from '../i18n';

export function AppearanceHud() {
  const t = useT();
  const active = useAppearanceStore((s) => s.active);
  const activeBodyId = useAppearanceStore((s) => s.activeBodyId);
  const pickingBody = useAppearanceStore((s) => s.pickingBody);
  const editingGroupId = useAppearanceStore((s) => s.editingGroupId);
  const selectedGroupIds = useAppearanceStore((s) => s.selectedGroupIds);
  const targetMode = useAppearanceStore((s) => s.targetMode);
  const faceSelectMode = useAppearanceStore((s) => s.faceSelectMode);
  const angleThresholdDeg = useAppearanceStore((s) => s.angleThresholdDeg);
  const angleMaxHops = useAppearanceStore((s) => s.angleMaxHops);
  const action = useAppearanceStore((s) => s.action);
  const material = useAppearanceStore((s) => s.material);
  const color = useAppearanceStore((s) => s.color);
  const shininess = useAppearanceStore((s) => s.shininess);
  const textureScale = useAppearanceStore((s) => s.textureScale);
  const savedColors = useAppearanceStore((s) => s.savedColors);
  const selectedBodyIds = useAppearanceStore((s) => s.selectedBodyIds);
  const selectedFaces = useAppearanceStore((s) => s.selectedFaces);
  const hideAllAppearances = useAppearanceStore((s) => s.hideAllAppearances);
  const hiddenGroupIds = useAppearanceStore((s) => s.hiddenGroupIds);

  const close = useAppearanceStore((s) => s.close);
  const selectAllBodies = useAppearanceStore((s) => s.selectAllBodies);
  const commit = useAppearanceStore((s) => s.commit);
  const commitPendingShine = useAppearanceStore((s) => s.commitPendingShine);
  const toggleHideAllAppearances = useAppearanceStore((s) => s.toggleHideAllAppearances);
  const toggleGroupHidden = useAppearanceStore((s) => s.toggleGroupHidden);
  const startNewGroup = useAppearanceStore((s) => s.startNewGroup);
  const cancelDraftGroup = useAppearanceStore((s) => s.cancelDraftGroup);
  const editGroup = useAppearanceStore((s) => s.editGroup);
  const toggleGroupSelection = useAppearanceStore((s) => s.toggleGroupSelection);
  const deleteGroup = useAppearanceStore((s) => s.deleteGroup);
  const setHoveredGroupId = useAppearanceStore((s) => s.setHoveredGroupId);
  const setTargetMode = useAppearanceStore((s) => s.setTargetMode);
  const setFaceSelectMode = useAppearanceStore((s) => s.setFaceSelectMode);
  const setAngleThresholdDeg = useAppearanceStore((s) => s.setAngleThresholdDeg);
  const setAngleMaxHops = useAppearanceStore((s) => s.setAngleMaxHops);
  const setAction = useAppearanceStore((s) => s.setAction);
  const setMaterial = useAppearanceStore((s) => s.setMaterial);
  const setColor = useAppearanceStore((s) => s.setColor);
  const setShininess = useAppearanceStore((s) => s.setShininess);
  const setTextureScale = useAppearanceStore((s) => s.setTextureScale);
  const saveCurrentColor = useAppearanceStore((s) => s.saveCurrentColor);
  const removeSavedColor = useAppearanceStore((s) => s.removeSavedColor);
  const clearSelection = useAppearanceStore((s) => s.clearSelection);
  const clearActiveBody = useAppearanceStore((s) => s.clearActiveBody);
  const clearAll = useAppearanceStore((s) => s.clearAll);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [shineOpen, setShineOpen] = useState(false);
  const [savedColorsOpen, setSavedColorsOpen] = useState(false);
  const lastClickedGroupIdxRef = useRef<number | null>(null);

  const document = useDocumentStore((s) => s.document);
  const solids = useKernelStore((s) => s.solids);
  const generation = useKernelStore((s) => s.generation);
  const assignments = useMemo(() => deriveAppearanceAssignments(document), [document]);

  const bodyAssignments = useMemo(
    () => assignments.filter((a) => a.targetMode === targetMode),
    [assignments, targetMode],
  );

  const designFilaments = useMemo(() => {
    const profiles = document.printProfiles ?? [];
    const seen = new Set<string>();
    const out: {
      key: string;
      name: string;
      family: string;
      color?: string;
      finish: AppearanceMaterialId;
    }[] = [];
    for (const dp of profiles) {
      for (const m of profileMaterials(dp)) {
        const key = `${m.id}|${(m.color ?? '').toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          key,
          name: m.name,
          family: m.family,
          color: m.color,
          finish: m.name.toLowerCase().includes('silk') ? 'pla-silk' : '3d-printed',
        });
      }
    }
    return out;
  }, [document.printProfiles]);

  const designSwatches = useMemo(() => {
    const seen = new Set<string>();
    const out: AppearanceSpec[] = [];
    for (const a of assignments) {
      const key = `${a.appearance.material}|${a.appearance.color.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(a.appearance);
    }
    return out;
  }, [assignments]);

  const bodyEntries = useMemo(() => {
    const rows = browserBodyRows(document.bodies, solids, generation, document.bodyOrder);
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      color: document.bodies[row.id]?.appearance?.color ?? null,
    }));
  }, [solids, document.bodies, document.bodyOrder, generation]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target instanceof HTMLInputElement && target.type === 'text';
      if (e.key === 'Enter' && !isTextInput) {
        e.preventDefault();
        useAppearanceStore.getState().commit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        useAppearanceStore.getState().close();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active]);

  if (!active) return null;

  const activeBodyMeta = activeBodyId ? bodyEntries.find((b) => b.id === activeBodyId) : null;
  const activeBodyLabel =
    selectedBodyIds.length > 1
      ? t('hudB.appearance.bodiesLinked', { count: selectedBodyIds.length })
      : (activeBodyMeta?.name ?? activeBodyId ?? '');
  const hasChosenBody = Boolean(activeBodyId && !pickingBody);

  const selectionCount =
    targetMode === 'body' ? selectedBodyIds.length : selectedFaces.length;
  const faceBodyIds = Array.from(new Set(selectedFaces.map((f) => f.bodyId)));
  const faceBodySummary =
    faceBodyIds.length === 1
      ? (bodyEntries.find((b) => b.id === faceBodyIds[0])?.name ??
        document.bodies[faceBodyIds[0]]?.name ??
        t('hudB.appearance.body'))
      : t('hudB.appearance.bodiesCountLower', { count: faceBodyIds.length });
  const selectionLabel =
    targetMode === 'face'
      ? selectionCount === 0
        ? t('hudB.appearance.clickFacesAnyBody')
        : selectionCount === 1
          ? t('hudB.appearance.faceOnSummary', { count: selectionCount, summary: faceBodySummary })
          : t('hudB.appearance.facesOnSummary', { count: selectionCount, summary: faceBodySummary })
      : t('hudB.appearance.paintingWhole', { target: activeBodyLabel || t('hudB.appearance.bodyLower') });

  return (
    <ToolHudShell
      toolId="appearance"
      category="solid"
      title={t('hudB.appearance.title')}
      icon={<Palette size={14} />}
      onClose={close}
      variant="panel"
      autoHeight
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 9, width: 264, fontFamily: 'system-ui, -apple-system, sans-serif' }}>
        {/* Top bar: Apply To (Whole Body | Faces) + Paint/Eraser + Hide All */}
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, gap: 6 }}>
            <span style={{ ...sectionLabel, marginBottom: 0 }}>{t('hudB.appearance.applyTo')}</span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {targetMode === 'body' && hasChosenBody && bodyAssignments.length > 0 ? (
                <button
                  type="button"
                  onClick={clearActiveBody}
                  aria-label={t('hudB.appearance.clearColorsOn', { target: activeBodyLabel })}
                  title={t('hudB.appearance.clearAllColorsOn', { target: activeBodyLabel })}
                  style={{
                    height: 20,
                    padding: '0 6px',
                    borderRadius: 5,
                    border: `1px solid ${cssVar('border')}`,
                    background: cssVar('section-bg'),
                    color: cssVar('text-muted'),
                    fontSize: 10.5,
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    cursor: 'pointer',
                  }}
                >
                  <Eraser size={11} />
                  {t('hudB.appearance.clear')}
                </button>
              ) : null}
              {assignments.length > 0 ? (
                <button
                  type="button"
                  onClick={toggleHideAllAppearances}
                  aria-label={hideAllAppearances ? t('hudB.appearance.showAll') : t('hudB.appearance.hideAllAria')}
                  title={hideAllAppearances ? t('hudB.appearance.showAll') : t('hudB.appearance.hideAllAria')}
                  style={{
                    height: 20,
                    padding: '0 6px',
                    borderRadius: 5,
                    border: `1px solid ${hideAllAppearances ? cssVar('accent-border') : cssVar('border')}`,
                    background: hideAllAppearances ? cssVar('accent-soft') : cssVar('section-bg'),
                    color: hideAllAppearances ? cssVar('accent') : cssVar('text-muted'),
                    fontSize: 10.5,
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    cursor: 'pointer',
                  }}
                >
                  {hideAllAppearances ? <EyeOff size={11} /> : <Eye size={11} />}
                  {hideAllAppearances ? t('hudB.appearance.hidden') : t('hudB.appearance.hideAll')}
                </button>
              ) : null}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <div style={{ ...segmentedWrap, flex: 1, display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
              {([
                ['body', t('hudB.appearance.wholeBody')],
                ['face', t('hudB.pattern.faces')],
              ] as const).map(([id, label]) => {
                const on = targetMode === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTargetMode(id)}
                    style={{ ...segmentedBtn(on), height: 28, fontSize: 11.5 }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div style={segmentedWrap}>
              <button
                type="button"
                title={t('hudB.appearance.paintTip')}
                onClick={() => setAction('paint')}
                style={{ ...segmentedBtn(action === 'paint'), height: 28 }}
              >
                <Paintbrush size={12} />
              </button>
              <button
                type="button"
                title={t('hudB.appearance.eraseTip')}
                onClick={() => setAction('clear')}
                style={{ ...segmentedBtn(action === 'clear'), height: 28 }}
              >
                <Eraser size={12} />
              </button>
            </div>
          </div>
        </div>

        {/* Whole Body mode: compact live target pill (click bodies in viewport to toggle & paint) */}
        {targetMode === 'body' ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              padding: '5px 8px',
              borderRadius: 7,
              border: `1px solid ${selectedBodyIds.length > 0 ? cssVar('accent-border') : cssVar('border')}`,
              background: selectedBodyIds.length > 0 ? cssVar('accent-soft') : cssVar('section-bg'),
              fontSize: 11,
              color: selectedBodyIds.length > 0 ? cssVar('accent') : cssVar('text-muted'),
              fontWeight: selectedBodyIds.length > 0 ? 600 : 400,
            }}
          >
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {selectedGroupIds.length > 1
                ? t('hudB.appearance.groupsSelected', { count: selectedGroupIds.length })
                : selectedBodyIds.length === 0
                  ? t('hudB.appearance.clickBodiesViewport')
                  : selectedBodyIds.length === 1
                    ? (bodyEntries.find((b) => b.id === selectedBodyIds[0])?.name ??
                      document.bodies[selectedBodyIds[0]]?.name ??
                      t('hudB.appearance.body'))
                    : t('hudB.appearance.bodiesSelected', { count: selectedBodyIds.length })}
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              {bodyEntries.length > 1 ? (
                <button
                  type="button"
                  onClick={() => {
                    useSelectionStore.getState().hoverFaceBody(null);
                    selectAllBodies(bodyEntries.map((b) => b.id));
                  }}
                  style={{
                    border: `1px solid ${cssVar('accent-border')}`,
                    background: cssVar('surface'),
                    color: cssVar('accent'),
                    fontSize: 10.5,
                    fontWeight: 600,
                    borderRadius: 5,
                    height: 20,
                    padding: '0 7px',
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                  }}
                >
                  {t('common.all')}
                </button>
              ) : null}
              {selectedBodyIds.length > 0 ? (
                <button
                  type="button"
                  title={t('hudB.appearance.clearSelection')}
                  onClick={() => {
                    useSelectionStore.getState().hoverFaceBody(null);
                    clearSelection();
                  }}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: 'inherit',
                    padding: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    cursor: 'pointer',
                    opacity: 0.85,
                  }}
                >
                  <X size={12} />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

            {/* Face Selector Mode when in Faces mode */}
            {targetMode === 'face' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ ...sectionLabel, marginBottom: 0 }}>{t('hudB.appearance.faceSelect')}</span>
                  <div style={segmentedWrap}>
                    {([
                      ['single', t('hudB.appearance.single'), t('hudB.appearance.singleTip')],
                      ['angle', t('hudB.pattern.angle'), t('hudB.appearance.angleTip')],
                      ['plane', t('hudB.prim.plane'), t('hudB.appearance.planeTip')],
                    ] as const).map(([id, label, tip]) => (
                      <button
                        key={id}
                        type="button"
                        title={tip}
                        onClick={() => setFaceSelectMode(id)}
                        style={{ ...segmentedBtn(faceSelectMode === id), padding: '0 8px', fontSize: 11 }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                {faceSelectMode === 'angle' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
                        <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>{t('hudB.appearance.adjacentDepth')}</span>
                        <span style={{ fontSize: 10.5, color: cssVar('text-muted'), fontFamily: 'ui-monospace, monospace' }}>
                          {angleMaxHops === 1
                            ? t('hudB.appearance.oneFace', { count: angleMaxHops })
                            : t('hudB.appearance.manyFaces', { count: angleMaxHops })}
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label={t('hudB.appearance.adjacentDepthAria')}
                        min={1}
                        max={6}
                        step={1}
                        value={angleMaxHops}
                        onChange={(e) => setAngleMaxHops(Number(e.target.value))}
                        style={{ width: '100%', accentColor: cssVar('accent') }}
                      />
                    </div>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
                        <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>{t('hudB.appearance.edgeAngle')}</span>
                        <span style={{ fontSize: 10.5, color: cssVar('text-muted'), fontFamily: 'ui-monospace, monospace' }}>
                          ≤ {angleThresholdDeg}°
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label={t('hudB.appearance.edgeAngleAria')}
                        min={5}
                        max={180}
                        step={1}
                        value={angleThresholdDeg}
                        onChange={(e) => setAngleThresholdDeg(Number(e.target.value))}
                        style={{ width: '100%', accentColor: cssVar('accent') }}
                      />
                    </div>
                  </div>
                ) : null}
                {/* Live Face Selection Status Pill */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    padding: '5px 8px',
                    borderRadius: 7,
                    border: `1px solid ${selectionCount > 0 ? cssVar('accent-border') : cssVar('border')}`,
                    background: selectionCount > 0 ? cssVar('accent-soft') : cssVar('section-bg'),
                    fontSize: 11,
                    color: selectionCount > 0 ? cssVar('accent') : cssVar('text-muted'),
                    fontWeight: selectionCount > 0 ? 600 : 400,
                  }}
                >
                  <span>{selectionLabel}</span>
                  {selectionCount > 0 ? (
                    <button
                      type="button"
                      title={t('hudB.appearance.clearSelection')}
                      onClick={clearSelection}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'inherit',
                        padding: 0,
                        display: 'inline-flex',
                        alignItems: 'center',
                        cursor: 'pointer',
                        opacity: 0.85,
                      }}
                    >
                      <X size={12} />
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* Color Groups in this design for the active mode (Whole Body or Faces) */}
            {(() => {
              const hasSavedDraft = Boolean(
                editingGroupId && bodyAssignments.some((a) => a.id === editingGroupId),
              );
              const showDraftRow = Boolean(editingGroupId && !hasSavedDraft && bodyAssignments.length > 0);
              if (bodyAssignments.length === 0 && !showDraftRow) return null;
              const draftPreset = MATERIAL_PRESETS.find((p) => p.id === material);
              const draftDescriptor =
                material === 'solid' || !draftPreset ? color.toUpperCase() : draftPreset.shortLabel;
              const draftLabel =
                targetMode === 'body'
                  ? t('hudB.appearance.draftBodies', { desc: draftDescriptor })
                  : t('hudB.appearance.draftFaces', { desc: draftDescriptor });
              const groupHeading =
                selectedGroupIds.length > 1
                  ? targetMode === 'body'
                    ? t('hudB.appearance.bodyGroupsSelected', { count: bodyAssignments.length, selected: selectedGroupIds.length })
                    : t('hudB.appearance.faceGroupsSelected', { count: bodyAssignments.length, selected: selectedGroupIds.length })
                  : targetMode === 'body'
                    ? t('hudB.appearance.bodyGroups', { count: bodyAssignments.length })
                    : t('hudB.appearance.faceGroups', { count: bodyAssignments.length });

              return (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5, gap: 8 }}>
                    <span
                      style={{
                        ...sectionLabel,
                        marginBottom: 0,
                        flex: 1,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={groupHeading}
                    >
                      {groupHeading}
                    </span>
                    <button
                      type="button"
                      onClick={startNewGroup}
                      title={
                        targetMode === 'body'
                          ? t('hudB.appearance.newBodyGroupTip')
                          : t('hudB.appearance.newFaceGroupTip')
                      }
                      style={{
                        height: 22,
                        padding: '0 8px',
                        borderRadius: 6,
                        border: `1px solid ${cssVar('accent-border')}`,
                        background: cssVar('accent-soft'),
                        color: cssVar('accent'),
                        fontSize: 10.5,
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        cursor: 'pointer',
                        flexShrink: 0,
                        whiteSpace: 'nowrap',
                        fontFamily: 'inherit',
                      }}
                    >
                      <Plus size={11} />
                      <span>{t('hudB.prim.op.new')}</span>
                    </button>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                      maxHeight: 132,
                      overflowY: 'auto',
                    }}
                    onMouseLeave={() => setHoveredGroupId(null)}
                  >
                    {bodyAssignments.map((item, idx) => {
                      const isEditing =
                        item.id === editingGroupId || selectedGroupIds.includes(item.id);
                      const isGroupHidden = hiddenGroupIds.includes(item.id);
                      const isVisuallyHidden = hideAllAppearances || isGroupHidden;
                      const label = formatAppearanceAssignmentLabel(item);
                      return (
                        <div
                          key={item.id}
                          onMouseEnter={() => setHoveredGroupId(item.id)}
                          onMouseLeave={() => setHoveredGroupId(null)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '4px 6px',
                            borderRadius: 6,
                            border: `1px solid ${isEditing ? cssVar('accent-border') : cssVar('border')}`,
                            background: isEditing ? cssVar('accent-soft') : cssVar('section-bg'),
                            color: isEditing ? cssVar('accent') : cssVar('text'),
                            opacity: isVisuallyHidden && !isEditing ? 0.55 : 1,
                          }}
                        >
                          <button
                            type="button"
                            aria-label={isGroupHidden ? t('hudB.appearance.showGroup', { label }) : t('hudB.appearance.hideGroup', { label })}
                            title={isGroupHidden ? t('hudB.appearance.showGroup', { label }) : t('hudB.appearance.hideGroup', { label })}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleGroupHidden(item.id);
                            }}
                            style={{
                              border: 'none',
                              background: 'transparent',
                              color: isVisuallyHidden ? cssVar('text-muted') : 'inherit',
                              padding: 2,
                              borderRadius: 4,
                              display: 'inline-flex',
                              alignItems: 'center',
                              cursor: 'pointer',
                              flexShrink: 0,
                            }}
                          >
                            {isVisuallyHidden ? <EyeOff size={11} /> : <Eye size={11} />}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              setHoveredGroupId(null);
                              if (e.shiftKey && lastClickedGroupIdxRef.current !== null) {
                                const lo = Math.min(lastClickedGroupIdxRef.current, idx);
                                const hi = Math.max(lastClickedGroupIdxRef.current, idx);
                                const rangeIds = bodyAssignments.slice(lo, hi + 1).map((a) => a.id);
                                toggleGroupSelection(item.id, rangeIds);
                              } else if (e.metaKey || e.ctrlKey) {
                                lastClickedGroupIdxRef.current = idx;
                                toggleGroupSelection(item.id);
                              } else {
                                lastClickedGroupIdxRef.current = idx;
                                editGroup(item.id);
                              }
                            }}
                            title={t('hudB.appearance.editGroupTip', { label })}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              border: 'none',
                              background: 'transparent',
                              color: 'inherit',
                              padding: 0,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              cursor: 'pointer',
                              textAlign: 'left',
                              fontSize: 11,
                              fontWeight: isEditing ? 600 : 500,
                            }}
                          >
                            <span
                              style={{
                                width: 11,
                                height: 11,
                                borderRadius: 3,
                                flexShrink: 0,
                                background: item.appearance.color,
                                border: `1px solid ${cssVar('border-strong')}`,
                              }}
                            />
                            <span
                              style={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {label}
                            </span>
                          </button>
                          <button
                            type="button"
                            aria-label={t('hudB.appearance.deleteGroup', { label })}
                            title={t('hudB.appearance.deleteGroup', { label })}
                            onClick={(e) => {
                              e.stopPropagation();
                              deleteGroup(item.id);
                            }}
                            style={{
                              border: 'none',
                              background: 'transparent',
                              color: cssVar('text-muted'),
                              padding: 2,
                              borderRadius: 4,
                              display: 'inline-flex',
                              alignItems: 'center',
                              cursor: 'pointer',
                              flexShrink: 0,
                            }}
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      );
                    })}
                    {showDraftRow ? (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '4px 6px',
                          borderRadius: 6,
                          border: `1px dashed ${cssVar('accent-border')}`,
                          background: cssVar('accent-soft'),
                          color: cssVar('accent'),
                          fontSize: 11,
                          fontWeight: 600,
                        }}
                      >
                        <span
                          style={{
                            width: 11,
                            height: 11,
                            borderRadius: 3,
                            flexShrink: 0,
                            background: color,
                            border: `1px solid ${cssVar('border-strong')}`,
                          }}
                        />
                        <span
                          style={{
                            flex: 1,
                            minWidth: 0,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {draftLabel}
                        </span>
                        <button
                          type="button"
                          aria-label={t('hudB.appearance.deleteGroup', { label: draftLabel })}
                          title={t('hudB.appearance.deleteGroup', { label: draftLabel })}
                          onClick={(e) => {
                            e.stopPropagation();
                            cancelDraftGroup();
                          }}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: 'inherit',
                            padding: 2,
                            borderRadius: 4,
                            display: 'inline-flex',
                            alignItems: 'center',
                            cursor: 'pointer',
                            flexShrink: 0,
                            opacity: 0.85,
                          }}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })()}

            {/* In This Design swatches (quick 1-click reuse across bodies) */}
            {designSwatches.length > 0 ? (
              <div>
                <div style={sectionLabel}>{t('hudB.appearance.inThisDesign')}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {designSwatches.map((spec, idx) => {
                    const selected =
                      color.toLowerCase() === spec.color.toLowerCase() &&
                      material === spec.material &&
                      action === 'paint';
                    const presetLabel =
                      MATERIAL_PRESETS.find((p) => p.id === spec.material)?.shortLabel ?? spec.material;
                    return (
                      <button
                        key={`${spec.material}-${spec.color}-${idx}`}
                        type="button"
                        title={`${presetLabel} (${spec.color.toUpperCase()})`}
                        onClick={() => setColor(spec.color, spec.material)}
                        style={{
                          width: 22,
                          height: 22,
                          padding: 0,
                          borderRadius: 5,
                          cursor: 'pointer',
                          background: spec.color,
                          border: selected
                            ? `2px solid ${cssVar('accent')}`
                            : `1px solid ${cssVar('border-strong')}`,
                          boxShadow: selected ? `0 0 0 1px ${cssVar('surface')}` : undefined,
                        }}
                      />
                    );
                  })}
                </div>
              </div>
            ) : null}

        {/* Material & Texture dropdown */}
        <MaterialTextureDropdown value={material} onChange={setMaterial} />

        {/* Shine / Roughness (collapsed by default to keep the panel compact) */}
        <div>
          <button
            type="button"
            aria-expanded={shineOpen}
            onClick={() => setShineOpen((v) => !v)}
            style={{
              width: '100%',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '3px 0',
              border: 'none',
              background: 'transparent',
              color: cssVar('text-muted'),
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            <span style={{ ...sectionLabel, marginBottom: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <ChevronDown
                size={11}
                style={{
                  transform: shineOpen ? 'none' : 'rotate(-90deg)',
                  transition: 'transform 120ms ease',
                }}
              />
              <span>{t('hudB.appearance.shine')}</span>
            </span>
            <span style={{ fontSize: 10.5, color: cssVar('text-muted'), fontFamily: 'ui-monospace, monospace' }}>
              {shininess}%
            </span>
          </button>
          {shineOpen ? (
            <input
              type="range"
              aria-label={t('hudB.appearance.shineAria')}
              min={0}
              max={100}
              step={1}
              value={shininess}
              onChange={(e) => setShininess(Number(e.target.value))}
              onPointerUp={commitPendingShine}
              onKeyUp={commitPendingShine}
              onBlur={commitPendingShine}
              style={{ width: '100%', accentColor: cssVar('accent'), marginTop: 3 }}
            />
          ) : null}
        </div>

        {/* Pattern / Texture Scale slider (only for textured materials) */}
        {materialHasTexture(material) ? (
          <div title={t('hudB.appearance.textureScaleTip')}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
              <span style={sectionLabel}>{t('hudB.appearance.textureScale')}</span>
              <button
                type="button"
                disabled={textureScale === 100}
                title={textureScale !== 100 ? t('hudB.appearance.resetTextureScale') : undefined}
                onClick={() => {
                  setTextureScale(100);
                  commitPendingShine();
                }}
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  fontSize: 10.5,
                  color: cssVar('text-muted'),
                  fontFamily: 'ui-monospace, monospace',
                  cursor: textureScale !== 100 ? 'pointer' : 'default',
                }}
              >
                {textureScale}%
              </button>
            </div>
            <input
              type="range"
              aria-label={t('hudB.appearance.textureScaleAria')}
              min={25}
              max={400}
              step={5}
              value={textureScale}
              onChange={(e) => setTextureScale(Number(e.target.value))}
              onPointerUp={commitPendingShine}
              onKeyUp={commitPendingShine}
              onBlur={commitPendingShine}
              style={{ width: '100%', accentColor: cssVar('accent') }}
            />
          </div>
        ) : null}

        {/* Colors + inline Custom Color wheel in the last slot */}
        <div>
          <div style={sectionLabel}>{t('hudB.appearance.colors')}</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(10, 1fr)', gap: 4 }}>
            {COMMON_FILAMENT_COLORS.map((swatch) => {
              const selected = color.toLowerCase() === swatch.color.toLowerCase() && action === 'paint';
              return (
                <button
                  key={swatch.id}
                  type="button"
                  aria-label={swatch.name}
                  title={swatch.name}
                  onClick={() => setColor(swatch.color, swatch.material)}
                  style={{
                    width: '100%',
                    aspectRatio: '1 / 1',
                    padding: 0,
                    borderRadius: 5,
                    cursor: 'pointer',
                    background: swatch.color,
                    border: selected
                      ? `2px solid ${cssVar('accent')}`
                      : `1px solid ${cssVar('border-strong')}`,
                    boxShadow: selected ? `0 0 0 1px ${cssVar('surface')}` : undefined,
                  }}
                />
              );
            })}
            <label
              title={t('hudB.appearance.customColorTip', { hex: color.toUpperCase() })}
              style={{
                position: 'relative',
                display: 'block',
                width: '100%',
                aspectRatio: '1 / 1',
                borderRadius: 5,
                cursor: 'pointer',
                background:
                  'conic-gradient(#ef4444, #f59e0b, #eab308, #22c55e, #06b6d4, #3b82f6, #8b5cf6, #ec4899, #ef4444)',
                border: `1px solid ${cssVar('border-strong')}`,
                boxSizing: 'border-box',
                overflow: 'hidden',
              }}
            >
              <input
                type="color"
                aria-label={t('hudB.appearance.pickCustomColor')}
                value={color}
                onChange={(e) => setColor(e.target.value)}
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  opacity: 0,
                  cursor: 'pointer',
                  padding: 0,
                  border: 'none',
                }}
              />
            </label>
          </div>
        </div>

        {/* Design Filaments (only filaments attached to this design's Print Profiles) */}
        {designFilaments.length > 0 ? (
          <div>
            <div style={sectionLabel}>{t('hudB.appearance.designFilaments')}</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {designFilaments.map((fil) => {
                const isActive =
                  material === fil.finish &&
                  (!fil.color || color.toLowerCase() === fil.color.toLowerCase());
                return (
                  <button
                    key={fil.key}
                    type="button"
                    aria-pressed={isActive}
                    title={`${fil.name} (${fil.family})`}
                    onClick={() => {
                      setMaterial(fil.finish);
                      if (fil.color) setColor(fil.color);
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '4px 8px',
                      borderRadius: 6,
                      border: `1px solid ${isActive ? cssVar('accent') : cssVar('border')}`,
                      background: isActive ? cssVar('accent-soft') : cssVar('section-bg'),
                      color: isActive ? cssVar('accent') : cssVar('text'),
                      fontSize: 11,
                      fontWeight: isActive ? 600 : 500,
                      cursor: 'pointer',
                      maxWidth: '100%',
                    }}
                  >
                    {fil.color ? (
                      <span
                        style={{
                          width: 10,
                          height: 10,
                          borderRadius: '50%',
                          background: fil.color,
                          border: '1px solid rgba(255,255,255,0.28)',
                          flex: 'none',
                        }}
                      />
                    ) : null}
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {fil.name}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* Collapsible Custom & Saved Colors */}
        <div>
          <button
            type="button"
            aria-expanded={savedColorsOpen}
            onClick={() => setSavedColorsOpen((v) => !v)}
            style={{
              width: '100%',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '3px 0',
              border: 'none',
              background: 'transparent',
              color: cssVar('text-muted'),
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            <span style={{ ...sectionLabel, marginBottom: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <ChevronDown
                size={11}
                style={{
                  transform: savedColorsOpen ? 'none' : 'rotate(-90deg)',
                  transition: 'transform 120ms ease',
                }}
              />
              <span>{t('hudB.appearance.savedColors')}</span>
            </span>
            <span style={{ fontSize: 10.5, color: cssVar('text-muted'), fontFamily: 'ui-monospace, monospace' }}>
              {savedColors.length > 0 ? savedColors.length : color.toUpperCase()}
            </span>
          </button>
          {savedColorsOpen ? (
            <div style={{ marginTop: 5 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="color"
                  aria-label={t('hudB.appearance.pickCustomColorHex')}
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  style={{
                    width: 30,
                    height: 26,
                    padding: 0,
                    border: `1px solid ${cssVar('border-strong')}`,
                    borderRadius: 6,
                    background: 'transparent',
                    cursor: 'pointer',
                  }}
                />
                <input
                  type="text"
                  aria-label={t('hudB.appearance.hexColorAria')}
                  value={color}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (/^#?[0-9a-f]{6}$/i.test(v.trim())) setColor(v);
                  }}
                  style={{
                    flex: 1,
                    height: 26,
                    padding: '0 7px',
                    borderRadius: 6,
                    border: `1px solid ${cssVar('border-strong')}`,
                    background: cssVar('section-bg'),
                    color: cssVar('text'),
                    fontFamily: 'ui-monospace, monospace',
                    fontSize: 11.5,
                  }}
                />
                <button
                  type="button"
                  title={t('hudB.appearance.saveColorTip')}
                  onClick={saveCurrentColor}
                  style={{
                    height: 26,
                    padding: '0 8px',
                    borderRadius: 6,
                    border: `1px solid ${cssVar('border-strong')}`,
                    background: cssVar('section-bg'),
                    color: cssVar('text'),
                    fontSize: 11,
                    fontWeight: 500,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    cursor: 'pointer',
                  }}
                >
                  <Plus size={12} />
                  <span>{t('common.save')}</span>
                </button>
              </div>

              {savedColors.length > 0 ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
                  {savedColors.map((hex) => {
                    const selected = color.toLowerCase() === hex.toLowerCase() && action === 'paint';
                    return (
                      <div key={hex} style={{ position: 'relative', display: 'inline-flex' }}>
                        <button
                          type="button"
                          title={t('hudB.appearance.savedColorTip', { hex })}
                          onClick={() => setColor(hex)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            removeSavedColor(hex);
                          }}
                          style={{
                            width: 22,
                            height: 22,
                            padding: 0,
                            borderRadius: 5,
                            cursor: 'pointer',
                            background: hex,
                            border: selected
                              ? `2px solid ${cssVar('accent')}`
                              : `1px solid ${cssVar('border-strong')}`,
                          }}
                        />
                        <button
                          type="button"
                          aria-label={t('hudB.appearance.removeSavedColor', { hex })}
                          onClick={() => removeSavedColor(hex)}
                          style={{
                            position: 'absolute',
                            top: -4,
                            right: -4,
                            width: 12,
                            height: 12,
                            padding: 0,
                            borderRadius: '50%',
                            border: `1px solid ${cssVar('border-strong')}`,
                            background: cssVar('surface'),
                            color: cssVar('text-muted'),
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                          }}
                        >
                          <X size={8} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        {/* Bottom Footer: Reset All (with confirmation) + OK */}
        {confirmResetAll ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: '8px 9px',
              borderRadius: 7,
              border: `1px solid ${cssVar('danger')}`,
              background: cssVar('section-bg'),
            }}
          >
            <span style={{ fontSize: 11, fontWeight: 600, color: cssVar('text') }}>
              {t('hudB.appearance.confirmResetPrompt')}
            </span>
            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={() => setConfirmResetAll(false)}
                style={{
                  height: 25,
                  padding: '0 10px',
                  borderRadius: 6,
                  border: `1px solid ${cssVar('border-strong')}`,
                  background: cssVar('surface'),
                  color: cssVar('text'),
                  fontSize: 11,
                  fontWeight: 500,
                  cursor: 'pointer',
                }}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmResetAll(false);
                  clearAll();
                }}
                style={{
                  height: 25,
                  padding: '0 10px',
                  borderRadius: 6,
                  border: `1px solid ${cssVar('danger')}`,
                  background: cssVar('danger'),
                  color: '#ffffff',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {t('hudB.appearance.clearAll')}
              </button>
            </div>
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              paddingTop: 8,
              borderTop: `1px solid ${cssVar('divider')}`,
            }}
          >
            <button
              type="button"
              title={t('hudB.appearance.resetAllTip')}
              onClick={() => setConfirmResetAll(true)}
              style={{
                height: 28,
                padding: '0 10px',
                borderRadius: 7,
                border: `1px solid ${cssVar('border-strong')}`,
                background: cssVar('section-bg'),
                color: cssVar('text-muted'),
                fontSize: 11.5,
                fontWeight: 500,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              <RotateCcw size={12} />
              <span>{t('hudB.appearance.resetAll')}</span>
            </button>
            <button
              type="button"
              onClick={commit}
              style={{
                height: 28,
                padding: '0 16px',
                borderRadius: 7,
                border: `1px solid ${cssVar('accent-border')}`,
                background: cssVar('accent'),
                color: '#ffffff',
                fontSize: 12,
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                cursor: 'pointer',
              }}
            >
              <Check size={13} />
              <span>{t('common.ok')}</span>
            </button>
          </div>
        )}
      </div>
    </ToolHudShell>
  );
}

const sectionLabel: CSSProperties = {
  fontSize: 10.5,
  fontWeight: 600,
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  color: cssVar('text-faint'),
  marginBottom: 4,
};

const segmentedWrap: CSSProperties = {
  display: 'inline-flex',
  padding: 2,
  borderRadius: 7,
  background: cssVar('section-bg'),
  border: `1px solid ${cssVar('border')}`,
  gap: 2,
};

function segmentedBtn(active: boolean): CSSProperties {
  return {
    height: 24,
    padding: '0 10px',
    borderRadius: 5,
    border: 'none',
    cursor: 'pointer',
    fontSize: 11.5,
    fontWeight: 600,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    background: active ? cssVar('accent-soft') : 'transparent',
    color: active ? cssVar('accent') : cssVar('text-muted'),
  };
}

function MaterialTextureDropdown({
  value,
  onChange,
}: {
  value: AppearanceMaterialId;
  onChange: (next: AppearanceMaterialId) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [hoveredId, setHoveredId] = useState<AppearanceMaterialId | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const current = MATERIAL_PRESETS.find((p) => p.id === value) ?? MATERIAL_PRESETS[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <div style={sectionLabel}>{t('hudB.appearance.materialAndTexture')}</div>
      <button
        type="button"
        aria-label={t('hudB.appearance.materialAndTextureAria')}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={{
          width: '100%',
          height: 28,
          padding: '0 8px',
          borderRadius: 6,
          border: `1px solid ${open ? cssVar('accent-border') : cssVar('border-strong')}`,
          background: cssVar('section-bg'),
          color: cssVar('text'),
          fontSize: 11.5,
          fontWeight: 500,
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {current.label}
        </span>
        <ChevronDown
          size={13}
          style={{
            flex: 'none',
            color: cssVar('text-muted'),
            transform: open ? 'rotate(180deg)' : undefined,
            transition: 'transform 120ms ease',
          }}
        />
      </button>
      {open ? (
        <div
          role="listbox"
          aria-label={t('hudB.appearance.materialOptionsAria')}
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            right: 0,
            zIndex: 60,
            maxHeight: 220,
            overflowY: 'auto',
            padding: 4,
            borderRadius: 8,
            background: cssVar('chrome-inset'),
            border: `1px solid ${cssVar('border-strong')}`,
            boxShadow: cssVar('shadow'),
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          {MATERIAL_PRESETS.map((preset) => {
            const active = preset.id === value;
            const hovered = hoveredId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                role="option"
                aria-selected={active}
                onMouseEnter={() => setHoveredId(preset.id)}
                onMouseLeave={() => setHoveredId(null)}
                onClick={() => {
                  onChange(preset.id);
                  setOpen(false);
                }}
                style={{
                  width: '100%',
                  height: 26,
                  padding: '0 8px',
                  borderRadius: 5,
                  border: 'none',
                  background: active
                    ? cssVar('accent-soft')
                    : hovered
                      ? cssVar('hover-fill')
                      : 'transparent',
                  color: active ? cssVar('accent') : cssVar('text'),
                  fontSize: 11.5,
                  fontWeight: active ? 600 : 500,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  textAlign: 'left',
                }}
              >
                <span>{preset.label}</span>
                {active ? <Check size={12} style={{ flex: 'none' }} /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

