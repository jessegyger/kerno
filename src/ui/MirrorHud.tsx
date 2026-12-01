import React from 'react';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import type { MirrorOperation, MirrorType } from '../solid/mirror';
import { useMirrorStore, type MirrorPlaneSelection } from '../solid/mirrorSession';
import {
  HudActions,
  HudSegmented,
  HudSteps,
  ToolHudShell,
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';
import { hudCommitBtnStyle, hudStepHitBtnStyle, hudStepSegmentStyle } from './hudStyles';

function planeLabel(plane: MirrorPlaneSelection | null): string {
  if (!plane) return 'Mirror Plane';
  if (plane.kind === 'datum') return `Plane: ${plane.datum.toUpperCase()}`;
  if (plane.kind === 'construction') {
    const datum = useDocumentStore.getState().document.datums[plane.planeId];
    return `Plane: ${datum?.name ?? 'Construction'}`;
  }
  return 'Plane: Face';
}

export function MirrorHud() {
  const active = useMirrorStore((s) => s.active);
  const type = useMirrorStore((s) => s.type);
  const pick = useMirrorStore((s) => s.pick);
  const operation = useMirrorStore((s) => s.operation);
  const bodyIds = useMirrorStore((s) => s.bodyIds);
  const faces = useMirrorStore((s) => s.faces);
  const plane = useMirrorStore((s) => s.plane);
  const error = useMirrorStore((s) => s.error);
  const previewError = useKernelStore((s) => s.previewError);

  const setType = useMirrorStore((s) => s.setType);
  const setPick = useMirrorStore((s) => s.setPick);
  const setOperation = useMirrorStore((s) => s.setOperation);
  const clearObjects = useMirrorStore((s) => s.clearObjects);
  const clearPlane = useMirrorStore((s) => s.clearPlane);
  const commit = useMirrorStore((s) => s.commit);
  const close = useMirrorStore((s) => s.close);

  if (!active) return null;

  const objectCount = type === 'bodies' ? bodyIds.length : faces.length;
  const objectLabel =
    type === 'bodies'
      ? objectCount > 0
        ? `Bodies (${objectCount})`
        : 'Bodies'
      : objectCount > 0
        ? `Faces (${objectCount})`
        : 'Faces';

  const canCommit = objectCount > 0 && plane !== null;
  const displayError = error ?? previewError;

  return (
    <ToolHudShell
      category="solid"
      toolId="mirror3d"
      title="Mirror"
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel mirror"
      error={displayError}
    >
      <MirrorHudBody
        type={type}
        pick={pick}
        operation={operation}
        objectCount={objectCount}
        objectLabel={objectLabel}
        plane={plane}
        canCommit={canCommit}
        setType={setType}
        setPick={setPick}
        setOperation={setOperation}
        clearObjects={clearObjects}
        clearPlane={clearPlane}
      />
    </ToolHudShell>
  );
}

function MirrorHudBody({
  type,
  pick,
  operation,
  objectCount,
  objectLabel,
  plane,
  canCommit,
  setType,
  setPick,
  setOperation,
  clearObjects,
  clearPlane,
}: {
  type: MirrorType;
  pick: 'objects' | 'plane';
  operation: MirrorOperation;
  objectCount: number;
  objectLabel: string;
  plane: MirrorPlaneSelection | null;
  canCommit: boolean;
  setType: (type: MirrorType) => void;
  setPick: (pick: 'objects' | 'plane') => void;
  setOperation: (op: MirrorOperation) => void;
  clearObjects: () => void;
  clearPlane: () => void;
}) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';

  return (
    <>
      <HudSegmented ariaLabel="Mirror type">
        {(
          [
            ['bodies', 'Bodies'],
            ['faces', 'Faces'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={type === id}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setType(id as MirrorType)}
            style={adaptiveModeBtnStyle('solid', type === id, layout, { height: 26 })}
          >
            {label}
          </button>
        ))}
      </HudSegmented>

      <HudSteps ariaLabel="Mirror selection step">
        <span style={stepSegmentStyle(pick === 'objects', false, isVertical)}>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setPick('objects')}
            aria-pressed={pick === 'objects'}
            style={stepHitBtnStyle(pick === 'objects')}
            title={`Step 1: Select ${type === 'bodies' ? 'bodies' : 'faces'} to mirror (Tab to switch)`}
          >
            {objectLabel}
          </button>
          {objectCount > 0 && (
            <button
              type="button"
              aria-label="Clear selected objects"
              title="Clear selected objects"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearObjects();
              }}
              style={clearBtnStyle}
            >
              ×
            </button>
          )}
        </span>

        <span style={stepSegmentStyle(pick === 'plane', true, isVertical)}>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setPick('plane')}
            aria-pressed={pick === 'plane'}
            style={stepHitBtnStyle(pick === 'plane')}
            title="Step 2: Select a planar face as the mirror plane (Tab to switch)"
          >
            {planeLabel(plane)}
          </button>
          {plane !== null && (
            <button
              type="button"
              aria-label="Clear mirror plane"
              title="Clear mirror plane"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearPlane();
              }}
              style={clearBtnStyle}
            >
              ×
            </button>
          )}
        </span>
      </HudSteps>

      <HudSegmented ariaLabel="Mirror operation">
        {(
          [
            ['join', 'Join'],
            ['newBody', 'New Body'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={operation === id}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setOperation(id as MirrorOperation)}
            style={adaptiveModeBtnStyle('solid', operation === id, layout, { height: 26 })}
          >
            {label}
          </button>
        ))}
      </HudSegmented>

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit}
          style={commitBtnStyle(!canCommit)}
          title="Apply mirror (Enter)"
        >
          OK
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
