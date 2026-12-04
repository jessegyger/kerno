/**
 * Right-click actions for a feature. Edit comes from the tool that registered it.
 * Hide is not an action.
 */
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Crosshair, Download, Focus, Layers, Orbit } from 'lucide-react';
import '../core/commands/coreCommands';
import type { FeatureNode } from '../core/document/types';
import { useDocumentStore } from '../core/commands/store';
import { kernelAcceptsModelEdits } from '../kernel/client';
import { toolForFeature, type OwnedSolid } from '../sketch/registry';
import { useSketchStore } from '../sketch/store';
import { featureIdOf, useSelectionStore } from '../session/selection';
import { MenuItem, menuDividerStyle, menuPanelStyle } from './Menu';

export type FeatureActionId = 'edit' | 'delete';

export function featureActions(feature: FeatureNode): { id: FeatureActionId; label: string; danger: boolean }[] {
  const actions: { id: FeatureActionId; label: string; danger: boolean }[] = [];
  if (feature.type === 'sketch') actions.push({ id: 'edit', label: 'Edit Sketch', danger: false });
  else if (toolForFeature(feature.type)?.edit) actions.push({ id: 'edit', label: 'Edit Feature', danger: false });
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
    useSelectionStore.getState().selectFeature(feature.id);
    if (feature.type === 'sketch') {
      useSketchStore.getState().openSketch(feature.id, true);
      return;
    }
    toolForFeature(feature.type)?.edit?.(feature);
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
  onSelectThrough,
  onCenterOrbit,
  onCenterHere,
  onResetOrbit,
  onGenerateOutlines,
  onExport,
  placement = 'up',
  ariaLabel,
}: {
  feature?: FeatureNode;
  x: number;
  y: number;
  onClose: () => void;
  onSelectThrough?: () => void;
  onCenterOrbit?: () => void;
  onCenterHere?: () => void;
  onResetOrbit?: () => void;
  onGenerateOutlines?: () => void;
  onExport?: () => void;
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
    onSelectThrough || onGenerateOutlines || onCenterOrbit || onCenterHere || onResetOrbit || onExport,
  );
  if (!hasTopItems && actions.length === 0) return null;

  const topCount =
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
