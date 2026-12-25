import React from 'react';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import { browserBodyRows } from './browserBodies';
import { planeForDatumId, type SplitBodyToolRef } from '../solid/splitBody';
import { useSplitBodyStore } from '../solid/splitBodySession';
import { HudActions, HudCheckbox, HudSteps, ToolHudShell, useHudLayout } from './ToolHudShell';
import { hudCommitBtnStyle, hudStepHitBtnStyle, hudStepSegmentStyle } from './hudStyles';
import { QuickPlaneButton, launchQuickPlane } from './QuickPlaneButton';

function toolLabel(tool: SplitBodyToolRef | null): string {
  if (!tool) return 'Splitting Plane';
  if (tool.kind === 'datum') {
    const plane = planeForDatumId(tool.id);
    if (plane === 'xy') return 'XY Plane';
    if (plane === 'xz') return 'XZ Plane';
    if (plane === 'yz') return 'YZ Plane';
    const datum = useDocumentStore.getState().document.datums[tool.id];
    return datum?.name ?? tool.id;
  }
  if (tool.kind === 'constructionPlane') {
    const datum = useDocumentStore.getState().document.datums[tool.id];
    return datum?.name ?? 'Construction Plane';
  }
  if (tool.kind === 'face') {
    const doc = useDocumentStore.getState().document;
    const kernel = useKernelStore.getState();
    const row = browserBodyRows(doc.bodies, kernel.solids, kernel.generation, doc.bodyOrder).find(
      (b) => b.id === tool.body,
    );
    const rawName = row?.name ?? doc.bodies[tool.body]?.name;
    const bodyName = rawName && rawName !== tool.body && !rawName.startsWith('body_') ? rawName : 'Body';
    return `Face on ${bodyName}`;
  }
  const sketch = useDocumentStore
    .getState()
    .document.features.find((f) => f.id === tool.sketchId);
  const skName = sketch?.name ?? 'Sketch';
  return tool.lineIds.length > 1 ? `${skName} (${tool.lineIds.length} curves)` : `${skName} Curve`;
}

export function SplitBodyHud() {
  const active = useSplitBodyStore((s) => s.active);
  const pick = useSplitBodyStore((s) => s.pick);
  const targetBodies = useSplitBodyStore((s) => s.targetBodies);
  const tool = useSplitBodyStore((s) => s.tool);
  const extendTool = useSplitBodyStore((s) => s.extendTool);
  const error = useSplitBodyStore((s) => s.error);
  const previewError = useKernelStore((s) => s.previewError);

  const setPick = useSplitBodyStore((s) => s.setPick);
  const setExtendTool = useSplitBodyStore((s) => s.setExtendTool);
  const clearTargets = useSplitBodyStore((s) => s.clearTargets);
  const clearTool = useSplitBodyStore((s) => s.clearTool);
  const commit = useSplitBodyStore((s) => s.commit);
  const close = useSplitBodyStore((s) => s.close);

  if (!active) return null;

  const displayError = error ?? previewError;
  const canCommit = targetBodies.length > 0 && tool !== null && !previewError;

  const editingId = useSplitBodyStore((s) => s.editingId);
  const canQuickPlane = !editingId;
  const handleQuickPlane = (kind: Parameters<typeof launchQuickPlane>[0]) => {
    const cur = useSplitBodyStore.getState();
    const snapshot = {
      targetBodies: [...cur.targetBodies],
      tool: cur.tool,
      extendTool: cur.extendTool,
      pick: cur.pick,
    };
    launchQuickPlane(kind, 'Split Body', (planeId) => {
      const store = useSplitBodyStore.getState();
      store.open();
      const nextTool: SplitBodyToolRef | null = planeId
        ? { kind: 'constructionPlane', id: planeId }
        : snapshot.tool;
      useSplitBodyStore.setState({
        active: true,
        targetBodies: snapshot.targetBodies,
        tool: nextTool,
        extendTool: snapshot.extendTool,
        pick: planeId ? 'tool' : snapshot.pick,
        error: null,
      });
      useSplitBodyStore.getState().syncPreview();
    });
  };

  return (
    <ToolHudShell
      category="solid"
      toolId="splitBody"
      title="Split Body"
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel split body"
      error={displayError}
    >
      <SplitBodyHudBody
        pick={pick}
        targetBodiesCount={targetBodies.length}
        tool={tool}
        extendTool={extendTool}
        canCommit={canCommit}
        canQuickPlane={canQuickPlane}
        onQuickPlane={handleQuickPlane}
        setPick={setPick}
        setExtendTool={setExtendTool}
        clearTargets={clearTargets}
        clearTool={clearTool}
      />
    </ToolHudShell>
  );
}

function SplitBodyHudBody({
  pick,
  targetBodiesCount,
  tool,
  extendTool,
  canCommit,
  canQuickPlane,
  onQuickPlane,
  setPick,
  setExtendTool,
  clearTargets,
  clearTool,
}: {
  pick: 'bodies' | 'tool';
  targetBodiesCount: number;
  tool: SplitBodyToolRef | null;
  extendTool: boolean;
  canCommit: boolean;
  canQuickPlane: boolean;
  onQuickPlane: (kind: Parameters<typeof launchQuickPlane>[0]) => void;
  setPick: (pick: 'bodies' | 'tool') => void;
  setExtendTool: (extend: boolean) => void;
  clearTargets: () => void;
  clearTool: () => void;
}) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';

  return (
    <>
      <HudSteps ariaLabel="Split Body selection step">
        <span style={stepSegmentStyle(pick === 'bodies', false, isVertical)}>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setPick('bodies')}
            aria-pressed={pick === 'bodies'}
            style={stepHitBtnStyle(pick === 'bodies')}
            title="Step 1: Select bodies to split (Tab to switch)"
          >
            {targetBodiesCount > 0 ? `Bodies (${targetBodiesCount})` : 'Bodies to Split'}
          </button>
          {targetBodiesCount > 0 && (
            <button
              type="button"
              aria-label="Clear bodies to split"
              title="Clear bodies to split"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearTargets();
              }}
              style={clearBtnStyle}
            >
              ×
            </button>
          )}
        </span>

        <span style={stepSegmentStyle(pick === 'tool', true, isVertical)}>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setPick('tool')}
            aria-pressed={pick === 'tool'}
            style={stepHitBtnStyle(pick === 'tool')}
            title="Step 2: Select a planar face on a body (Tab to switch)"
          >
            {toolLabel(tool)}
          </button>
          {tool && (
            <button
              type="button"
              aria-label="Clear splitting plane"
              title="Clear splitting plane"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearTool();
              }}
              style={clearBtnStyle}
            >
              ×
            </button>
          )}
        </span>
      </HudSteps>

      {canQuickPlane && (
        <QuickPlaneButton toolLabel="Split Body" onLaunch={onQuickPlane} />
      )}

      <HudCheckbox
        checked={extendTool}
        onChange={setExtendTool}
        label="Extend Splitting Tool"
        title="Extend splitting plane or line across the full bounding box of the selected bodies"
      />

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit}
          style={commitBtnStyle(!canCommit)}
          title="Split selected bodies (Enter)"
        >
          Split
        </button>
      </HudActions>
    </>
  );
}

function stepSegmentStyle(on: boolean, borderLeft: boolean, isVertical: boolean): React.CSSProperties {
  const base = hudStepSegmentStyle('solid', on, borderLeft);
  if (isVertical) {
    return { ...base, flex: '1 0 auto', justifyContent: 'space-between' };
  }
  return base;
}

function stepHitBtnStyle(on: boolean): React.CSSProperties {
  return {
    ...hudStepHitBtnStyle('solid', on),
    whiteSpace: 'nowrap',
  };
}

const clearBtnStyle: React.CSSProperties = {
  marginLeft: 6,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: 14,
  lineHeight: 1,
  padding: 0,
  cursor: 'pointer',
  flexShrink: 0,
};

function commitBtnStyle(disabled: boolean): React.CSSProperties {
  return { ...hudCommitBtnStyle('solid', disabled), height: 26, padding: '0 11px' };
}
