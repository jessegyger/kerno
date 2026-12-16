/**
 * Right-click actions for a feature. Edit comes from the tool that registered it.
 * Hide is not an action.
 */
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Crosshair, Download, Focus, Layers, Orbit, Pencil } from 'lucide-react';
import '../core/commands/coreCommands';
import type { FeatureNode } from '../core/document/types';
import { useDocumentStore } from '../core/commands/store';
import { kernelAcceptsModelEdits, useKernelStore } from '../kernel/client';
import { buildFaceKeyMap, positionsBbox } from '../core/appearance/faceSelect';
import { toolForFeature, type OwnedSolid } from '../sketch/registry';
import { useSketchStore } from '../sketch/store';
import { featureIdOf, useSelectionStore } from '../session/selection';
import { MenuItem, menuDividerStyle, menuPanelStyle } from './Menu';
import { toast } from './Toast';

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
  if (feature.type === 'solid.text') return true;
  if (
    feature.type === 'solid.extrude' &&
    Array.isArray(feature.params.profiles) &&
    feature.params.profiles.length > 0
  ) {
    return true;
  }
  return false;
}

export function toggleFeatureRepresentation(feature: FeatureNode): void {
  if (!kernelAcceptsModelEdits()) return;
  if (!supportsMeshRepresentation(feature)) return;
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
  if (feature.type === 'sketch') actions.push({ id: 'edit', label: 'Edit Sketch', danger: false });
  else if (toolForFeature(feature.type)?.edit) actions.push({ id: 'edit', label: 'Edit Feature', danger: false });
  if (supportsMeshRepresentation(feature)) {
    actions.push({
      id: 'toggleMesh',
      label: feature.params.representation === 'mesh' ? 'Switch to B-Rep' : 'Switch to Mesh',
      danger: false,
    });
  }
  actions.push({
    id: 'delete',
    label: feature.type === 'sketch' ? 'Delete Sketch' : 'Delete',
    danger: true,
  });
  return actions;
}

/** The feature whose registered highlight owns this face. Timeline hover is a different path. */
export function featureForFace(faceName: string, features: FeatureNode[], solids: OwnedSolid[]): FeatureNode | undefined {
  for (let i = features.length - 1; i >= 0; i -= 1) {
    const feature = features[i];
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
  onCreateSketch,
  onSelectThrough,
  onCenterOrbit,
  onCenterHere,
  onResetOrbit,
  onGenerateOutlines,
  onExport,
  sketchConstructionAction,
  placement = 'up',
  ariaLabel,
}: {
  feature?: FeatureNode;
  x: number;
  y: number;
  onClose: () => void;
  onCreateSketch?: () => void;
  onSelectThrough?: () => void;
  onCenterOrbit?: () => void;
  onCenterHere?: () => void;
  onResetOrbit?: () => void;
  onGenerateOutlines?: () => void;
  onExport?: () => void;
  sketchConstructionAction?: { label: string; onClick: () => void };
  placement?: 'up' | 'down';
  ariaLabel?: string;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  const actions = feature ? featureActions(feature) : [];
  const hasTopItems = Boolean(
    onCreateSketch ||
      sketchConstructionAction ||
      onSelectThrough ||
      onGenerateOutlines ||
      onCenterOrbit ||
      onCenterHere ||
      onResetOrbit ||
      onExport,
  );
  if (!hasTopItems && actions.length === 0) return null;

  const topCount =
    (onCreateSketch ? 1 : 0) +
    (sketchConstructionAction ? 1 : 0) +
    (onSelectThrough ? 1 : 0) +
    (onGenerateOutlines ? 1 : 0) +
    (onCenterOrbit ? 1 : 0) +
    (onCenterHere ? 1 : 0) +
    (onResetOrbit ? 1 : 0) +
    (onExport ? 1 : 0);
  const estimatedHeight = topCount * 28 + (hasTopItems && actions.length > 0 ? 7 : 0) + actions.length * 28 + 12;
  const maxLeft = typeof window !== 'undefined' ? window.innerWidth - 176 : x;
  const maxTop = typeof window !== 'undefined' ? window.innerHeight - estimatedHeight - 8 : y;

  // Portal out of the timeline (z-index 45) so the menu sits above ErrorCopy (46).
  const panel = (
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel ?? feature?.name ?? 'Viewport'}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{
        ...menuPanelStyle,
        position: 'fixed',
        left: Math.max(8, Math.min(x, maxLeft)),
        top: placement === 'down' ? Math.max(8, Math.min(y, maxTop)) : y,
        ...(placement === 'up' ? { transform: 'translateY(calc(-100% - 6px))' } : {}),
        zIndex: 90,
      }}
    >
      {onCreateSketch && (
        <MenuItem
          onClick={() => {
            onCreateSketch();
            onClose();
          }}
        >
          <Pencil size={14} style={{ flex: 'none', opacity: 0.9 }} />
          <span>Create Sketch</span>
        </MenuItem>
      )}
      {sketchConstructionAction && (
        <MenuItem
          onClick={() => {
            sketchConstructionAction.onClick();
            onClose();
          }}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" style={{ flex: 'none', opacity: 0.9 }}>
            <path
              d="M2.5 13.5 L13.5 2.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeDasharray="2.8 2.4"
            />
          </svg>
          <span>{sketchConstructionAction.label}</span>
        </MenuItem>
      )}
      {onSelectThrough && (
        <MenuItem
          onClick={() => {
            onSelectThrough();
            onClose();
          }}
        >
          <Layers size={14} style={{ flex: 'none', opacity: 0.9 }} />
          <span>Select Faces…</span>
        </MenuItem>
      )}
      {onCenterHere && (
        <MenuItem
          onClick={() => {
            onCenterHere();
            onClose();
          }}
        >
          <Crosshair size={14} style={{ flex: 'none', opacity: 0.9 }} />
          <span>Center here</span>
        </MenuItem>
      )}
      {onGenerateOutlines && (
        <MenuItem
          onClick={() => {
            onGenerateOutlines();
            onClose();
          }}
        >
          <span>Generate Outlines</span>
        </MenuItem>
      )}
      {onCenterOrbit && (
        <MenuItem
          onClick={() => {
            onCenterOrbit();
            onClose();
          }}
        >
          <Orbit size={14} style={{ flex: 'none', opacity: 0.9 }} />
          <span>Center Orbit</span>
        </MenuItem>
      )}
      {onResetOrbit && (
        <MenuItem
          onClick={() => {
            onResetOrbit();
            onClose();
          }}
        >
          <Focus size={14} style={{ flex: 'none', opacity: 0.9 }} />
          <span>Reset Orbit</span>
        </MenuItem>
      )}
      {onExport && (
        <MenuItem
          onClick={() => {
            onExport();
            onClose();
          }}
        >
          <Download size={14} style={{ flex: 'none', opacity: 0.9 }} />
          <span>Export…</span>
        </MenuItem>
      )}
      {hasTopItems && actions.length > 0 && <div style={menuDividerStyle} />}
      {actions.map((action) => (
        <MenuItem
          key={action.id}
          danger={action.danger}
          onClick={() => {
            if (feature) runFeatureAction(feature, action.id);
            onClose();
          }}
        >
          {action.label}
        </MenuItem>
      ))}
    </div>
  );

  if (typeof document === 'undefined') return panel;
  return createPortal(panel, document.body);
}
