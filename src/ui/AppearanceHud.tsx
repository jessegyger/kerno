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
import { useKernelStore } from '../kernel/client';
import { useSelectionStore } from '../session/selection';
import { useAppearanceStore } from './appearanceSession';
import { browserBodyRows } from './browserBodies';
import { ToolHudShell } from './ToolHudShell';
import { cssVar } from './theme';

export function AppearanceHud() {
  const active = useAppearanceStore((s) => s.active);
  const activeBodyId = useAppearanceStore((s) => s.activeBodyId);
  const pickingBody = useAppearanceStore((s) => s.pickingBody);
  const editingGroupId = useAppearanceStore((s) => s.editingGroupId);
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
  const selectBody = useAppearanceStore((s) => s.selectBody);
  const selectBodies = useAppearanceStore((s) => s.selectBodies);
  const selectAllBodies = useAppearanceStore((s) => s.selectAllBodies);
  const startPickBody = useAppearanceStore((s) => s.startPickBody);
  const commit = useAppearanceStore((s) => s.commit);
  const commitPendingShine = useAppearanceStore((s) => s.commitPendingShine);
  const toggleHideAllAppearances = useAppearanceStore((s) => s.toggleHideAllAppearances);
  const toggleGroupHidden = useAppearanceStore((s) => s.toggleGroupHidden);
  const startNewGroup = useAppearanceStore((s) => s.startNewGroup);
  const cancelDraftGroup = useAppearanceStore((s) => s.cancelDraftGroup);
  const editGroup = useAppearanceStore((s) => s.editGroup);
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
  const lastClickedBodyIdxRef = useRef<number | null>(null);

  const document = useDocumentStore((s) => s.document);
  const solids = useKernelStore((s) => s.solids);
  const generation = useKernelStore((s) => s.generation);
  const assignments = useMemo(() => deriveAppearanceAssignments(document), [document]);

  const bodyAssignments = useMemo(() => {
    const scopeIds = selectedBodyIds.length > 0 ? selectedBodyIds : activeBodyId ? [activeBodyId] : [];
    if (scopeIds.length === 0) return [];
    const scopeSet = new Set(scopeIds);
    return assignments.filter((a) =>
      a.targetMode === 'body'
        ? a.bodyIds.some((id) => scopeSet.has(id))
        : a.faces.some((f) => scopeSet.has(f.bodyId)),
    );
  }, [assignments, activeBodyId, selectedBodyIds]);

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
      ? `${selectedBodyIds.length} bodies (linked)`
      : (activeBodyMeta?.name ?? activeBodyId ?? '');
  const hasChosenBody = Boolean(activeBodyId && !pickingBody);
  const canPaintNow = hasChosenBody || selectedBodyIds.length > 0;

  const selectionCount =
    targetMode === 'body' ? selectedBodyIds.length : selectedFaces.length;
  const selectionLabel =
    targetMode === 'face'
      ? selectionCount === 0
        ? `Click faces on ${activeBodyLabel || 'body'} to select`
        : `${selectionCount} ${selectionCount === 1 ? 'face' : 'faces'} selected`
      : `Painting whole ${activeBodyLabel || 'body'}`;

  return (
    <ToolHudShell
      toolId="appearance"
      category="solid"
      title="Appearance"
      icon={<Palette size={14} />}
      onClose={close}
      variant="panel"
      autoHeight
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 9, width: 264, fontFamily: 'system-ui, -apple-system, sans-serif' }}>
        {/* STEP 1: Choose a Body */}
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, gap: 6 }}>
            <span style={{ ...sectionLabel, marginBottom: 0 }}>1. Body</span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              {hasChosenBody && bodyAssignments.length > 0 ? (
                <button
                  type="button"
                  onClick={clearActiveBody}
                  aria-label={`Clear colors on ${activeBodyLabel}`}
                  title={`Clear all colors on ${activeBodyLabel}`}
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
                  Clear
                </button>
              ) : null}
              {assignments.length > 0 ? (
                <button
                  type="button"
                  onClick={toggleHideAllAppearances}
                  aria-label={hideAllAppearances ? 'Show all appearances' : 'Hide all appearances'}
                  title={hideAllAppearances ? 'Show all appearances' : 'Hide all appearances'}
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
                  {hideAllAppearances ? 'Hidden' : 'Hide all'}
                </button>
              ) : null}
            </div>
          </div>

          {!hasChosenBody ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                padding: '8px 9px',
                borderRadius: 8,
                border: `1px solid ${cssVar('accent-border')}`,
                background: cssVar('accent-soft'),
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: cssVar('accent') }}>
                  {selectedBodyIds.length > 0
                    ? `${selectedBodyIds.length} selected`
                    : 'Click a body (Shift/Ctrl for multi)'}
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
                        height: 22,
                        padding: '0 8px',
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                        cursor: 'pointer',
                      }}
                    >
                      Select All
                    </button>
                  ) : null}
                  {activeBodyId ? (
                    <button
                      type="button"
                      onClick={() => {
                        useSelectionStore.getState().hoverFaceBody(null);
                        selectBody(activeBodyId);
                      }}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: cssVar('accent'),
                        fontSize: 10.5,
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    >
                      Cancel
                    </button>
                  ) : null}
                </div>
              </div>
              {bodyEntries.length > 0 ? (
                <div
                  style={{ display: 'flex', flexDirection: 'column', gap: 3 }}
                  onMouseLeave={() => useSelectionStore.getState().hoverFaceBody(null)}
                >
                  {bodyEntries.map((b, idx) => {
                    const isPicked = selectedBodyIds.includes(b.id);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onMouseEnter={() => useSelectionStore.getState().hoverFaceBody(b.id)}
                        onClick={(e) => {
                          useSelectionStore.getState().hoverFaceBody(null);
                          if (e.shiftKey && lastClickedBodyIdxRef.current !== null) {
                            const lo = Math.min(lastClickedBodyIdxRef.current, idx);
                            const hi = Math.max(lastClickedBodyIdxRef.current, idx);
                            const rangeIds = bodyEntries.slice(lo, hi + 1).map((item) => item.id);
                            const merged = [...new Set([...selectedBodyIds, ...rangeIds])];
                            selectBodies(merged, true);
                          } else if (e.shiftKey || e.ctrlKey || e.metaKey) {
                            lastClickedBodyIdxRef.current = idx;
                            selectBody(b.id, undefined, true);
                          } else {
                            lastClickedBodyIdxRef.current = idx;
                            selectBody(b.id, undefined, false);
                          }
                        }}
                        style={{
                          height: 26,
                          padding: '0 8px',
                          borderRadius: 6,
                          border: `1px solid ${isPicked ? cssVar('accent') : cssVar('border')}`,
                          background: isPicked ? cssVar('accent-soft') : cssVar('surface'),
                          color: isPicked ? cssVar('accent') : cssVar('text'),
                          fontSize: 11,
                          fontWeight: isPicked ? 600 : 500,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 7,
                          cursor: 'pointer',
                          textAlign: 'left',
                          width: '100%',
                        }}
                      >
                        <span
                          style={{
                            width: 9,
                            height: 9,
                            borderRadius: '50%',
                            background: b.color ?? 'transparent',
                            border: b.color
                              ? `1px solid ${cssVar('border-strong')}`
                              : `1.5px solid ${cssVar('text-muted')}`,
                            opacity: b.color ? 1 : 0.55,
                            flexShrink: 0,
                          }}
                        />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {b.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                padding: '6px 8px',
                borderRadius: 7,
                border: `1px solid ${cssVar('accent-border')}`,
                background: cssVar('accent-soft'),
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: '50%',
                    background: activeBodyMeta?.color ?? 'transparent',
                    border: activeBodyMeta?.color
                      ? `1px solid ${cssVar('border-strong')}`
                      : `1.5px solid ${cssVar('text-muted')}`,
                    opacity: activeBodyMeta?.color ? 1 : 0.6,
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: cssVar('accent'),
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {activeBodyLabel}
                </span>
              </div>
              <button
                type="button"
                onClick={startPickBody}
                style={{
                  height: 22,
                  padding: '0 8px',
                  borderRadius: 5,
                  border: `1px solid ${cssVar('accent-border')}`,
                  background: cssVar('surface'),
                  color: cssVar('accent'),
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                Change
              </button>
            </div>
          )}
        </div>

        {/* STEP 2: Big choice — Whole Body vs Faces */}
        {canPaintNow ? (
          <>
            <div>
              <div style={sectionLabel}>2. Apply To</div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <div style={{ ...segmentedWrap, flex: 1, display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
                  {([
                    ['body', 'Whole Body'],
                    ['face', 'Faces'],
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
                    title="Paint selected body or faces"
                    onClick={() => setAction('paint')}
                    style={{ ...segmentedBtn(action === 'paint'), height: 28 }}
                  >
                    <Paintbrush size={12} />
                  </button>
                  <button
                    type="button"
                    title="Clear appearance on selected body or faces"
                    onClick={() => setAction('clear')}
                    style={{ ...segmentedBtn(action === 'clear'), height: 28 }}
                  >
                    <Eraser size={12} />
                  </button>
                </div>
              </div>
            </div>

            {/* Face Selector Mode when in Faces mode */}
            {targetMode === 'face' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ ...sectionLabel, marginBottom: 0 }}>Face Select</span>
                  <div style={segmentedWrap}>
                    {([
                      ['single', 'Single', 'Pick one exact face (supports 0.01 mm insets)'],
                      ['angle', 'Angle', 'Select connected adjacent faces within edge angle'],
                      ['plane', 'Plane', 'Select all coplanar faces at the same plane depth'],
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
                        <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>Adjacent Depth</span>
                        <span style={{ fontSize: 10.5, color: cssVar('text-muted'), fontFamily: 'ui-monospace, monospace' }}>
                          {angleMaxHops} {angleMaxHops === 1 ? 'face' : 'faces'}
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label="Adjacent depth"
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
                        <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>Edge Angle</span>
                        <span style={{ fontSize: 10.5, color: cssVar('text-muted'), fontFamily: 'ui-monospace, monospace' }}>
                          ≤ {angleThresholdDeg}°
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label="Edge angle threshold"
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
                      title="Clear selection"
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

            {/* STEP 3: Appearances on this Body (only shown once this body has applied colors) */}
            {(() => {
              const hasSavedDraft = Boolean(
                editingGroupId && bodyAssignments.some((a) => a.id === editingGroupId),
              );
              const showDraftRow = Boolean(editingGroupId && !hasSavedDraft && targetMode === 'face');
              if (bodyAssignments.length === 0 && !showDraftRow) return null;
              const draftPreset = MATERIAL_PRESETS.find((p) => p.id === material);
              const draftDescriptor =
                material === 'solid' || !draftPreset ? color.toUpperCase() : draftPreset.shortLabel;
              const draftLabel = `(0) faces - ${draftDescriptor}`;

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
                      title={`${activeBodyLabel} Colors (${bodyAssignments.length})`}
                    >
                      {activeBodyLabel} Colors ({bodyAssignments.length})
                    </span>
                    <button
                      type="button"
                      onClick={startNewGroup}
                      title="Start a new face color group on this body"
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
                      <span>New Faces</span>
                    </button>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                    onMouseLeave={() => setHoveredGroupId(null)}
                  >
                    {bodyAssignments.map((item) => {
                      const isEditing = item.id === editingGroupId;
                      const isGroupHidden = hiddenGroupIds.includes(item.id);
                      const isVisuallyHidden = hideAllAppearances || isGroupHidden;
                      const label = formatAppearanceAssignmentLabel(item, activeBodyId ?? undefined);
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
                            aria-label={isGroupHidden ? `Show ${label}` : `Hide ${label}`}
                            title={isGroupHidden ? `Show ${label}` : `Hide ${label}`}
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
                            onClick={() => {
                              setHoveredGroupId(null);
                              editGroup(item.id);
                            }}
                            title={`Edit ${label}`}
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
                            aria-label={`Delete ${label}`}
                            title={`Delete ${label}`}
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
                          aria-label={`Delete ${draftLabel}`}
                          title={`Delete ${draftLabel}`}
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
                <div style={sectionLabel}>In This Design</div>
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

        {/* Shine / Roughness slider */}
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
            <span style={sectionLabel}>Shine</span>
            <span style={{ fontSize: 10.5, color: cssVar('text-muted'), fontFamily: 'ui-monospace, monospace' }}>
              {shininess}%
            </span>
          </div>
          <input
            type="range"
            aria-label="Material shine"
            min={0}
            max={100}
            step={1}
            value={shininess}
            onChange={(e) => setShininess(Number(e.target.value))}
            onPointerUp={commitPendingShine}
            onKeyUp={commitPendingShine}
            onBlur={commitPendingShine}
            style={{ width: '100%', accentColor: cssVar('accent') }}
          />
        </div>

        {/* Pattern / Texture Scale slider (only for textured materials) */}
        {materialHasTexture(material) ? (
          <div title="Scale pattern / texture size (25% – 400%)">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
              <span style={sectionLabel}>Texture Scale</span>
              <button
                type="button"
                disabled={textureScale === 100}
                title={textureScale !== 100 ? 'Reset texture scale to 100%' : undefined}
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
              aria-label="Texture scale"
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

        {/* Colors */}
        <div>
          <div style={sectionLabel}>Colors</div>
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
          </div>
        </div>

        {/* Custom Color + Save Color */}
        <div>
          <div style={sectionLabel}>Custom &amp; Saved Colors</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              type="color"
              aria-label="Pick custom color"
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
              aria-label="Hex color"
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
              title="Save this color for quick reuse"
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
              <span>Save</span>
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
                      title={`${hex} (right-click to remove)`}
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
                      aria-label={`Remove saved color ${hex}`}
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
          </>
        ) : null}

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
              Clear all colors from all solids?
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
                Cancel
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
                Clear All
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
              title="Clear all body and face coloring in this design"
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
              <span>Reset All</span>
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
              <span>OK</span>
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
      <div style={sectionLabel}>Material &amp; Texture</div>
      <button
        type="button"
        aria-label="Material and texture"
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
          aria-label="Material and texture options"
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

