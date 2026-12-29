/**
 * Right-click actions for a feature. Edit comes from the tool that registered it.
 * Hide is not an action.
 */
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDownToLine, Check, Crosshair, Download, Focus, Grid3X3, Layers, Orbit, Pencil, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import '../core/commands/coreCommands';
import type { FeatureNode } from '../core/document/types';
import { useDocumentStore } from '../core/commands/store';
import { t as i18nT, useT } from '../i18n';
import { kernelAcceptsModelEdits, useKernelStore } from '../kernel/client';
import { buildFaceKeyMap, positionsBbox } from '../core/appearance/faceSelect';
import type { ConstraintKind } from '../sketch/constraints';
import { ConstraintIcon } from '../sketch/constraintIcons';
import { toolForFeature, type OwnedSolid } from '../sketch/registry';
import { useSketchStore } from '../sketch/store';
import { featureIdOf, useSelectionStore, type SelectionMode } from '../session/selection';
import { MenuItem, menuDividerStyle, menuPanelStyle } from './Menu';
import { cssVar } from './theme';
import { toast } from './Toast';
import { Z_MENU } from './windowFocus';

export type FeatureActionId = 'edit' | 'toggleMesh' | 'delete';

function findTopoRefDependents(featureId: string): string[] {
  const doc = useDocumentStore.getState().document;
  const idx = doc.features.findIndex((f) => f.id === featureId);
  if (idx < 0) return [];
  const prefix = `${featureId}/`;
  const hasPrefix = (val: unknown): boolean => {
    if (!val || typeof val !== 'object') return false;
    if (Array.isArray(val)) return val.some(hasPrefix);
    const rec = val as Record<string, unknown>;
    if (typeof rec.name === 'string' && rec.name.startsWith(prefix)) return true;
    if (typeof rec.faceName === 'string' && rec.faceName.startsWith(prefix)) return true;
    if (typeof rec.edgeName === 'string' && rec.edgeName.includes(prefix)) return true;
    return Object.values(rec).some(hasPrefix);
  };
  const deps: string[] = [];
  for (let i = idx + 1; i < doc.features.length; i += 1) {
    const f = doc.features[i];
    if (!f || f.suppressed) continue;
    if (hasPrefix(f.refs) || hasPrefix(f.params)) {
      deps.push(f.name);
    }
  }
  return deps;
}

export function supportsMeshRepresentation(feature: FeatureNode): boolean {
  if (feature.type === 'solid.text' || feature.type === 'solid.thread') return true;
  if (
    feature.type === 'solid.extrude' &&
    Array.isArray(feature.params.profiles) &&
    feature.params.profiles.length > 0
  ) {
    return true;
  }
  return false;
}

export function isMeshRepresentation(feature: FeatureNode): boolean {
  if (feature.type === 'solid.thread') return feature.params.modeled !== true;
  return feature.params.representation === 'mesh';
}

export function toggleFeatureRepresentation(feature: FeatureNode): void {
  if (!kernelAcceptsModelEdits()) return;
  if (!supportsMeshRepresentation(feature)) return;
  if (feature.type === 'solid.thread') {
    const nextModeled = feature.params.modeled !== true;
    const deps = !nextModeled ? findTopoRefDependents(feature.id) : [];
    useDocumentStore.getState().dispatch({
      type: 'feature.update',
      version: 1,
      params: {
        id: feature.id,
        params: { ...feature.params, modeled: nextModeled },
        refs: feature.refs,
      },
      meta: { source: 'ui', label: nextModeled ? 'Switch to B-Rep' : 'Switch to Mesh' },
    });
    if (deps.length > 0) {
      toast(
        i18nT('ws.featureMenu.switchedToMeshToast', { deps: deps.join(', ') }),
        { ms: 4200 },
      );
    }
    return;
  }
  const nextRep: 'brep' | 'mesh' = feature.params.representation === 'mesh' ? 'brep' : 'mesh';
  const deps = nextRep === 'mesh' ? findTopoRefDependents(feature.id) : [];

  // Snapshot exact 3D centroids of all currently colored faces on live solids so
  // switching B-Rep <-> Mesh retains every individual face's color seamlessly.
  const doc = useDocumentStore.getState().document;
  const faceApps = doc.faceAppearances;
  let faceAppearanceAnchors: Record<string, Record<string, [number, number, number]>> | undefined;
  if (faceApps) {
    const solids = useKernelStore.getState().solids;
    const anchors: Record<string, Record<string, [number, number, number]>> = {};
    for (const solid of solids) {
      const bodyApps = faceApps[solid.bodyId];
      if (!bodyApps) continue;
      const keys = buildFaceKeyMap(solid);
      for (let i = 0; i < solid.faces.length; i += 1) {
        const key = keys[i];
        if (!key || !bodyApps[key]) continue;
        const face = solid.faces[i]!;
        let pt: [number, number, number] | null = face.signature?.centroid ?? null;
        if (!pt) {
          const box = positionsBbox(face.positions);
          if (box) {
            pt = [
              (box.min[0] + box.max[0]) * 0.5,
              (box.min[1] + box.max[1]) * 0.5,
              (box.min[2] + box.max[2]) * 0.5,
            ];
          }
        }
        if (pt) {
          if (!anchors[solid.bodyId]) anchors[solid.bodyId] = {};
          anchors[solid.bodyId]![key] = [pt[0], pt[1], pt[2]];
        }
      }
    }
    if (Object.keys(anchors).length > 0) faceAppearanceAnchors = anchors;
  }

  useDocumentStore.getState().dispatch({
    type: 'feature.setRepresentation',
    version: 1,
    params: {
      id: feature.id,
      representation: nextRep,
      ...(faceAppearanceAnchors ? { faceAppearanceAnchors } : {}),
    },
    meta: { source: 'ui', label: nextRep === 'mesh' ? 'Switch to Mesh' : 'Switch to B-Rep' },
  });
  if (deps.length > 0) {
    toast(
      `Switched to Mesh — ${deps.join(', ')} depend on its faces until switched back to B-Rep.`,
      { ms: 4200 },
    );
  }
}

export function featureActions(feature: FeatureNode): { id: FeatureActionId; label: string; danger: boolean }[] {
  const actions: { id: FeatureActionId; label: string; danger: boolean }[] = [];
  if (feature.type === 'sketch') actions.push({ id: 'edit', label: i18nT('ws.featureMenu.editSketch'), danger: false });
  else if (toolForFeature(feature.type)?.edit) actions.push({ id: 'edit', label: i18nT('ws.featureMenu.editFeature'), danger: false });
  if (supportsMeshRepresentation(feature)) {
    actions.push({
      id: 'toggleMesh',
      label: isMeshRepresentation(feature) ? i18nT('ws.featureMenu.switchToBrep') : i18nT('ws.featureMenu.switchToMesh'),
      danger: false,
    });
  }
  actions.push({
    id: 'delete',
    label: feature.type === 'sketch' ? i18nT('ws.featureMenu.deleteSketch') : i18nT('common.delete'),
    danger: true,
  });
  return actions;
}

/** The feature whose registered highlight owns this face. Timeline hover is a different path. */
export function featureForFace(faceName: string, features: FeatureNode[], solids: OwnedSolid[]): FeatureNode | undefined {
  let faceGeomType: string | undefined;
  for (const solid of solids) {
    const match = solid.faces.find((f) => f.faceName === faceName);
    if (match) {
      faceGeomType = match.geomType;
      break;
    }
  }
  const isPlanarFilletArtifact = (feature: FeatureNode) =>
    feature.type === 'solid.fillet' && faceGeomType === 'plane';

  // Prefer the direct topological owner encoded in the face name prefix (`<featureId>/...`)
  // over downstream body-wide modifiers (e.g. Combine, Move, Scale) whose timeline highlight
  // covers every face of the body.
  const slash = faceName.indexOf('/');
  if (slash > 0) {
    const ownerId = faceName.slice(0, slash);
    const direct = features.find((f) => f.id === ownerId && !f.suppressed);
    if (direct && !isPlanarFilletArtifact(direct)) {
      const tool = toolForFeature(direct.type);
      if (tool?.highlight?.(direct, solids).faces.includes(faceName)) {
        return direct;
      }
    }
  }

  for (let i = features.length - 1; i >= 0; i -= 1) {
    const feature = features[i];
    if (feature.suppressed || isPlanarFilletArtifact(feature)) continue;
    const tool = toolForFeature(feature.type);
    if (!tool?.highlight) continue;
    if (tool.highlight(feature, solids).faces.includes(faceName)) return feature;
  }
  return undefined;
}

export function runFeatureAction(feature: FeatureNode, id: FeatureActionId) {
  if (!kernelAcceptsModelEdits()) return;
  if (id === 'edit') {
    if (feature.type === 'sketch') {
      useSelectionStore.getState().selectFeature(feature.id);
      useSketchStore.getState().openSketch(feature.id, true);
      return;
    }
    useSelectionStore.getState().clearFeature();
    useSelectionStore.getState().hoverFeature(null);
    toolForFeature(feature.type)?.edit?.(feature);
    return;
  }
  if (id === 'toggleMesh') {
    toggleFeatureRepresentation(feature);
    return;
  }
  useDocumentStore.getState().dispatch({
    type: 'feature.delete',
    version: 1,
    params: { id: feature.id },
    meta: { source: 'ui', label: 'Delete' },
  });
  if (featureIdOf(useSelectionStore.getState().items) === feature.id) useSelectionStore.getState().clearFeature();
}

export function FeatureMenu({
  feature,
  x,
  y,
  onClose,
  repeatAction,
  selectionMode,
  gridToggle,
  onCreateSketch,
  onSetPrintBottom,
  onHealFaces,
  onDeleteFace,
  onSelectThrough,
  onCenterOrbit,
  onCenterHere,
  onResetOrbit,
  onGenerateOutlines,
  onExport,
  sketchQuickTools,
  sketchConstructionAction,
  sketchConstraintActions,
  loopSelectionActions,
  placement = 'up',
  ariaLabel,
}: {
  feature?: FeatureNode;
  x: number;
  y: number;
  onClose: () => void;
  repeatAction?: { label: string; onClick: () => void };
  sketchQuickTools?: { id: string; label: string; icon: ReactNode; onClick: () => void }[];
  selectionMode?: { mode: SelectionMode; onChange: (mode: SelectionMode) => void };
  gridToggle?: { visible: boolean; onToggle: () => void };
  onCreateSketch?: () => void;
  onSetPrintBottom?: () => void;
  onHealFaces?: () => void;
  onDeleteFace?: () => void;
  onSelectThrough?: () => void;
  onCenterOrbit?: () => void;
  onCenterHere?: () => void;
  onResetOrbit?: () => void;
  onGenerateOutlines?: () => void;
  onExport?: () => void;
  sketchConstructionAction?: { label: string; onClick: () => void };
  sketchConstraintActions?: { kind: ConstraintKind; label: string; onClick: () => void }[];
  loopSelectionActions?: {
    label: string;
    count: number;
    onSelect: () => void;
    onPreview: () => void;
    onPreviewEnd: () => void;
  }[];
  placement?: 'up' | 'down';
  ariaLabel?: string;
}) {
  const t = useT();
  const menuRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [menuSize, setMenuSize] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    if (!renaming) return;
    const input = renameInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [renaming]);

  const commitFeatureRename = () => {
    if (!feature) {
      onClose();
      return;
    }
    const trimmed = renameDraft.trim();
    if (trimmed && trimmed !== feature.name && kernelAcceptsModelEdits()) {
      useDocumentStore.getState().dispatch({
        type: 'feature.rename',
        version: 1,
        params: { id: feature.id, name: trimmed },
        meta: { source: 'ui', label: 'Rename Feature' },
      });
    }
    onClose();
  };
  const committedLoopPreviewRef = useRef(false);
  const previewEndRef = useRef<(() => void) | null>(null);
  const isLoopPreviewingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onCloseRef.current();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);
  useEffect(() => {
    return () => {
      if (isLoopPreviewingRef.current && !committedLoopPreviewRef.current) {
        previewEndRef.current?.();
      }
    };
  }, []);

  const actions = feature ? featureActions(feature) : [];
  const constraintCount = sketchConstraintActions?.length ?? 0;
  const loopSelectionCount = loopSelectionActions?.length ?? 0;
  const hasQuickTools = Boolean(sketchQuickTools && sketchQuickTools.length > 0);
  const hasTopItems = Boolean(
    repeatAction ||
      hasQuickTools ||
      selectionMode ||
      gridToggle ||
      onCreateSketch ||
      onSetPrintBottom ||
      onHealFaces ||
      onDeleteFace ||
      sketchConstructionAction ||
      constraintCount > 0 ||
      loopSelectionCount > 0 ||
      onSelectThrough ||
      onGenerateOutlines ||
      onCenterOrbit ||
      onCenterHere ||
      onResetOrbit ||
      onExport,
  );
  if (!hasTopItems && actions.length === 0) return null;

  const topCount =
    (repeatAction ? 1 : 0) +
    (hasQuickTools ? 1 : 0) +
    (selectionMode ? 3 : 0) +
    (gridToggle ? 1 : 0) +
    (onCreateSketch ? 1 : 0) +
    (onSetPrintBottom ? 1 : 0) +
    (onHealFaces ? 1 : 0) +
    (onDeleteFace ? 1 : 0) +
    (sketchConstructionAction ? 1 : 0) +
    constraintCount +
    loopSelectionCount +
    (onSelectThrough ? 1 : 0) +
    (onGenerateOutlines ? 1 : 0) +
    (onCenterOrbit ? 1 : 0) +
    (onCenterHere ? 1 : 0) +
    (onResetOrbit ? 1 : 0) +
    (onExport ? 1 : 0);
  const estimatedHeight = topCount * 28 + actions.length * 28 + 44;
  const maxLeft =
    typeof window !== 'undefined' ? window.innerWidth - (menuSize?.w ?? 224) - 8 : x;
  const maxTop =
    typeof window !== 'undefined' ? window.innerHeight - (menuSize?.h ?? estimatedHeight) - 8 : y;

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setMenuSize((prev) =>
      prev && Math.abs(prev.w - rect.width) < 1 && Math.abs(prev.h - rect.height) < 1
        ? prev
        : { w: rect.width, h: rect.height },
    );
  }, [x, y, placement, topCount, actions.length]);

  const repeatSection: ReactNode[] = [];
  if (repeatAction) {
    repeatSection.push(
      <MenuItem
        key="repeat-last"
        onClick={() => {
          onClose();
          repeatAction.onClick();
        }}
      >
        <RotateCcw size={14} style={{ flex: 'none', color: cssVar('accent') }} />
        <span style={{ flex: 1 }}>{t('ws.featureMenu.repeat', { label: repeatAction.label })}</span>
        <span
          style={{
            marginLeft: 10,
            fontSize: 10.5,
            fontWeight: 500,
            color: cssVar('text-faint'),
          }}
        >
          {t('ws.featureMenu.space')}
        </span>
      </MenuItem>,
    );
  }
  if (sketchQuickTools && sketchQuickTools.length > 0) {
    repeatSection.push(
      <div
        key="sketch-quick-tools"
        role="group"
        aria-label={t('ws.featureMenu.quickSketchTools')}
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${sketchQuickTools.length}, 1fr)`,
          gap: 4,
          padding: '4px 6px 2px',
        }}
      >
        {sketchQuickTools.map((qt) => (
          <button
            key={qt.id}
            type="button"
            role="menuitem"
            title={qt.label}
            aria-label={qt.label}
            onClick={() => {
              onClose();
              qt.onClick();
            }}
            style={{
              height: 30,
              padding: 0,
              borderRadius: 6,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('section-bg'),
              color: cssVar('palette-sketch'),
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            {qt.icon}
          </button>
        ))}
      </div>,
    );
  }

  const selectionSection: ReactNode[] = [];
  if (selectionMode) {
    selectionSection.push(
      <div
        key="sel-mode-head"
        style={{
          padding: '2px 10px 2px',
          fontSize: 10,
          fontWeight: 600,
          letterSpacing: 0.4,
          textTransform: 'uppercase',
          color: cssVar('text-faint'),
        }}
      >
        {t('ws.featureMenu.selectionMode')}
      </div>,
      <MenuItem
        key="sel-window"
        role="menuitemcheckbox"
        active={selectionMode.mode === 'window'}
        onClick={() => {
          selectionMode.onChange('window');
          onClose();
        }}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" style={{ flex: 'none' }}>
          <rect
            x="2.2"
            y="3"
            width="11.6"
            height="10"
            rx="1.2"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeDasharray="2.4 1.8"
          />
        </svg>
        <span style={{ flex: 1 }}>{t('ws.featureMenu.windowSelection')}</span>
        {selectionMode.mode === 'window' ? <Check size={13} style={{ flex: 'none' }} /> : null}
      </MenuItem>,
      <MenuItem
        key="sel-freeform"
        role="menuitemcheckbox"
        active={selectionMode.mode === 'freeform'}
        onClick={() => {
          selectionMode.onChange('freeform');
          onClose();
        }}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" style={{ flex: 'none' }}>
          <path
            d="M3.2 9.4C2.2 6.2 4.8 3 8.4 3.2c3.2.2 5.4 2.4 4.8 5.2-.5 2.4-2.8 3.6-5.2 3.4-1.6-.1-2.8-.6-3.6-1.4"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeDasharray="2.2 1.8"
          />
          <circle cx="4.2" cy="11.4" r="1.4" fill="none" stroke="currentColor" strokeWidth="1.3" />
        </svg>
        <span style={{ flex: 1 }}>{t('ws.featureMenu.freeformSelection')}</span>
        {selectionMode.mode === 'freeform' ? <Check size={13} style={{ flex: 'none' }} /> : null}
      </MenuItem>,
    );
  }

  const sketchSection: ReactNode[] = [];
  if (onCreateSketch) {
    sketchSection.push(
      <MenuItem
        key="create-sketch"
        onClick={() => {
          onCreateSketch();
          onClose();
        }}
      >
        <Pencil size={14} style={{ flex: 'none', color: cssVar('palette-sketch') }} />
        <span>{t('ws.featureMenu.createSketch')}</span>
      </MenuItem>,
    );
  }
  if (onSetPrintBottom) {
    sketchSection.push(
      <MenuItem
        key="set-print-bottom"
        onClick={() => {
          onSetPrintBottom();
          onClose();
        }}
      >
        <ArrowDownToLine size={14} style={{ flex: 'none', color: cssVar('accent') }} />
        <span>{t('ws.featureMenu.setPrintBottom')}</span>
      </MenuItem>,
    );
  }
  if (onHealFaces) {
    sketchSection.push(
      <MenuItem
        key="heal-faces"
        onClick={() => {
          onHealFaces();
          onClose();
        }}
      >
        <Sparkles size={14} style={{ flex: 'none', color: cssVar('accent') }} />
        <span>{t('ws.featureMenu.healFaces')}</span>
      </MenuItem>,
    );
  }
  if (onDeleteFace) {
    sketchSection.push(
      <MenuItem
        key="delete-face"
        onClick={() => {
          onDeleteFace();
          onClose();
        }}
      >
        <Trash2 size={14} style={{ flex: 'none', color: cssVar('danger') }} />
        <span>{t('ws.featureMenu.deleteFace')}</span>
      </MenuItem>,
    );
  }
  if (sketchConstructionAction) {
    sketchSection.push(
      <MenuItem
        key="construction"
        onClick={() => {
          sketchConstructionAction.onClick();
          onClose();
        }}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          aria-hidden="true"
          style={{ flex: 'none', color: cssVar('palette-sketch') }}
        >
          <path
            d="M2.5 13.5 L13.5 2.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeDasharray="2.8 2.4"
          />
        </svg>
        <span>{sketchConstructionAction.label}</span>
      </MenuItem>,
    );
  }
  if (onGenerateOutlines) {
    sketchSection.push(
      <MenuItem
        key="gen-outlines"
        onClick={() => {
          onGenerateOutlines();
          onClose();
        }}
      >
        <span>{t('ws.featureMenu.generateOutlines')}</span>
      </MenuItem>,
    );
  }

  const constraintSection: ReactNode[] = (sketchConstraintActions ?? []).map((item) => (
    <MenuItem
      key={`con-${item.kind}`}
      onClick={() => {
        item.onClick();
        onClose();
      }}
    >
      <span style={{ display: 'inline-flex', color: cssVar('palette-constraints'), flex: 'none' }}>
        <ConstraintIcon kind={item.kind} size={14} />
      </span>
      <span>{item.label}</span>
    </MenuItem>
  ));

  const orbitColor = cssVar('palette-primitives');
  const orbitSection: ReactNode[] = [];
  if (onCenterHere) {
    orbitSection.push(
      <MenuItem
        key="center-here"
        onClick={() => {
          onCenterHere();
          onClose();
        }}
      >
        <Crosshair size={14} style={{ flex: 'none', color: orbitColor }} />
        <span>{t('ws.featureMenu.centerHere')}</span>
      </MenuItem>,
    );
  }
  if (onCenterOrbit) {
    orbitSection.push(
      <MenuItem
        key="center-orbit"
        onClick={() => {
          onCenterOrbit();
          onClose();
        }}
      >
        <Orbit size={14} style={{ flex: 'none', color: orbitColor }} />
        <span>{t('ws.featureMenu.centerOrbit')}</span>
      </MenuItem>,
    );
  }
  if (onResetOrbit) {
    orbitSection.push(
      <MenuItem
        key="reset-orbit"
        onClick={() => {
          onResetOrbit();
          onClose();
        }}
      >
        <Focus size={14} style={{ flex: 'none', color: orbitColor }} />
        <span>{t('ws.featureMenu.resetOrbit')}</span>
      </MenuItem>,
    );
  }

  const gridSection: ReactNode[] = [];
  if (gridToggle) {
    gridSection.push(
      <MenuItem
        key="toggle-grid"
        role="menuitemcheckbox"
        active={gridToggle.visible}
        onClick={() => {
          gridToggle.onToggle();
          onClose();
        }}
      >
        <Grid3X3 size={14} style={{ flex: 'none', color: gridToggle.visible ? cssVar('accent') : cssVar('text-muted') }} />
        <span style={{ flex: 1 }}>{t('ws.featureMenu.showGrid')}</span>
        {gridToggle.visible ? <Check size={13} style={{ flex: 'none' }} /> : null}
      </MenuItem>,
    );
  }

  const bodySection: ReactNode[] = [];
  if (onSelectThrough) {
    bodySection.push(
      <MenuItem
        key="select-through"
        onClick={() => {
          onSelectThrough();
          onClose();
        }}
      >
        <Layers size={14} style={{ flex: 'none', opacity: 0.9 }} />
        <span>{t('ws.featureMenu.selectFaces')}</span>
      </MenuItem>,
    );
  }
  if (onExport) {
    bodySection.push(
      <MenuItem
        key="export"
        onClick={() => {
          onExport();
          onClose();
        }}
      >
        <Download size={14} style={{ flex: 'none', opacity: 0.9 }} />
        <span>{t('ws.featureMenu.export')}</span>
      </MenuItem>,
    );
  }

  const featureSection: ReactNode[] = [];
  for (const action of actions) {
    featureSection.push(
      <MenuItem
        key={`act-${action.id}`}
        danger={action.danger}
        onClick={() => {
          if (feature) runFeatureAction(feature, action.id);
          onClose();
        }}
      >
        {action.label}
      </MenuItem>,
    );
    if (action.id === 'edit' && feature) {
      featureSection.push(
        <MenuItem
          key="act-rename"
          onClick={() => {
            setRenameDraft(feature.name);
            setRenaming(true);
          }}
        >
          <Pencil size={13} style={{ flex: 'none', opacity: 0.9 }} />
          <span>{t('common.rename')}</span>
        </MenuItem>,
      );
    }
  }
  if (feature && !actions.some((a) => a.id === 'edit')) {
    featureSection.unshift(
      <MenuItem
        key="act-rename"
        onClick={() => {
          setRenameDraft(feature.name);
          setRenaming(true);
        }}
      >
        <Pencil size={13} style={{ flex: 'none', opacity: 0.9 }} />
        <span>Rename</span>
      </MenuItem>,
    );
  }

  const loopSelectionSection: ReactNode[] = [];
  if (loopSelectionActions && loopSelectionActions.length > 0) {
    for (let i = 0; i < loopSelectionActions.length; i += 1) {
      const act = loopSelectionActions[i];
      loopSelectionSection.push(
        <MenuItem
          key={`loop-sel-${i}`}
          onMouseEnter={() => {
            isLoopPreviewingRef.current = true;
            previewEndRef.current = act.onPreviewEnd;
            act.onPreview();
          }}
          onMouseLeave={() => {
            if (!committedLoopPreviewRef.current && isLoopPreviewingRef.current) {
              isLoopPreviewingRef.current = false;
              act.onPreviewEnd();
            }
          }}
          onClick={() => {
            committedLoopPreviewRef.current = true;
            isLoopPreviewingRef.current = false;
            act.onSelect();
            onClose();
          }}
        >
          <span style={{ flex: 1 }}>{act.label}</span>
          <span
            style={{
              marginLeft: 10,
              fontSize: 10.5,
              fontWeight: 500,
              fontVariantNumeric: 'tabular-nums',
              color: cssVar('text-faint'),
            }}
          >
            {act.count}
          </span>
        </MenuItem>,
      );
    }
  }

  const sections = [
    repeatSection,
    loopSelectionSection,
    sketchSection,
    constraintSection,
    selectionSection,
    orbitSection,
    gridSection,
    bodySection,
    featureSection,
  ].filter((s) => s.length > 0);

  // Portal out of the timeline (z-index 45) so the menu sits above ErrorCopy (46) and floating surfaces.
  const panel = (
    <div
      ref={menuRef}
      role="menu"
      className="gcad-chrome-scroll"
      aria-label={ariaLabel ?? feature?.name ?? t('ws.featureMenu.viewport')}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{
        ...menuPanelStyle,
        background: cssVar('surface-solid'),
        position: 'fixed',
        left: Math.max(8, Math.min(x, maxLeft)),
        top: placement === 'down' ? Math.max(8, Math.min(y, maxTop)) : y,
        maxHeight: 'calc(100dvh - 16px)',
        overflowY: 'auto',
        ...(placement === 'up' ? { transform: 'translateY(calc(-100% - 6px))' } : {}),
        zIndex: Z_MENU,
      }}
    >
      {renaming && feature ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            commitFeatureRename();
          }}
          style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '4px 6px', minWidth: 200 }}
        >
          <input
            ref={renameInputRef}
            type="text"
            aria-label={t('ws.featureMenu.featureNameAria')}
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            style={{
              flex: 1,
              minWidth: 0,
              height: 26,
              padding: '0 7px',
              borderRadius: 5,
              border: `1px solid ${cssVar('accent')}`,
              background: cssVar('input-bg'),
              color: cssVar('text'),
              fontSize: 12,
              outline: 'none',
            }}
          />
          <button
            type="submit"
            title={t('ws.featureMenu.saveName')}
            aria-label={t('ws.featureMenu.saveName')}
            style={{
              height: 26,
              width: 26,
              flex: 'none',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 5,
              border: `1px solid ${cssVar('accent')}`,
              background: cssVar('accent'),
              color: cssVar('accent-text'),
              cursor: 'pointer',
              padding: 0,
            }}
          >
            <Check size={13} />
          </button>
        </form>
      ) : (
        sections.map((items, idx) => (
        <Fragment key={idx}>
          {idx > 0 && <div style={menuDividerStyle} />}
          {items}
        </Fragment>
      ))
      )}
    </div>
  );

  if (typeof document === 'undefined') return panel;
  return createPortal(panel, document.body);
}
