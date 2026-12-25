import React from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import type { MirrorOperation, MirrorType } from '../solid/mirror';
import { useMirrorStore, type MirrorPlaneSelection } from '../solid/mirrorSession';
import {
  HudActions,
  HudPair,
  HudSection,
  HudSegmented,
  HudSteps,
  HudTabs,
  ToolHudShell,
  adaptiveModeBtnStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import { cssVar } from './theme';
import { hudAccent, hudCommitBtnStyle, hudStepHitBtnStyle, hudStepSegmentStyle } from './hudStyles';
import { QuickPlaneButton, launchQuickPlane } from './QuickPlaneButton';

const MIRROR_MODE_TABS = [
  { id: 'bodies', label: 'Bodies', title: 'Mirror whole bodies or split halves' },
  { id: 'faces', label: 'Faces', title: 'Mirror selected faces' },
  { id: 'features', label: 'Features', title: 'Mirror features by clicking them on the body or timeline' },
] as const;

function planeLabel(plane: MirrorPlaneSelection | null): string {
  if (!plane) return 'Pick plane';
  if (plane.kind === 'datum') return `Plane: ${plane.datum.toUpperCase()}`;
  if (plane.kind === 'construction') {
    const datum = useDocumentStore.getState().document.datums[plane.planeId];
    return `Plane: ${datum?.name ?? 'Construction'}`;
  }
  return 'Plane: Face';
}

function StepBadge({
  step,
  active,
  done,
}: {
  step: 1 | 2;
  active: boolean;
  done: boolean;
}) {
  const accent = hudAccent('solid');
  const needsPick = !done && !active;
  const stroke = done
    ? accent
    : active
      ? accent
      : `color-mix(in srgb, ${accent} 80%, ${cssVar('text-muted')})`;
  const fill = active
    ? accent
    : done
      ? `color-mix(in srgb, ${accent} 18%, transparent)`
      : 'transparent';
  const textFill = active
    ? cssVar('accent-text')
    : `color-mix(in srgb, ${accent} 88%, ${cssVar('text')})`;

  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <circle
        cx="8"
        cy="8"
        r="6.75"
        fill={fill}
        stroke={stroke}
        strokeWidth={needsPick ? 1.25 : 1}
        strokeDasharray={needsPick ? '2.3 1.9' : undefined}
      />
      {done ? (
        <path
          d="M4.8 8.2L7 10.4L11.4 5.7"
          fill="none"
          stroke={accent}
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <text
          x="8"
          y="8"
          textAnchor="middle"
          dominantBaseline="central"
          fill={textFill}
          fontSize="9.5"
          fontWeight="700"
          style={{ fontFamily: 'inherit', userSelect: 'none' }}
        >
          {step}
        </text>
      )}
    </svg>
  );
}

export function MirrorHud() {
  const active = useMirrorStore((s) => s.active);
  const editingId = useMirrorStore((s) => s.editingId);
  const type = useMirrorStore((s) => s.type);
  const pick = useMirrorStore((s) => s.pick);
  const operation = useMirrorStore((s) => s.operation);
  const halfMode = useMirrorStore((s) => s.halfMode);
  const halfSide = useMirrorStore((s) => s.halfSide);
  const bodyIds = useMirrorStore((s) => s.bodyIds);
  const faces = useMirrorStore((s) => s.faces);
  const featureIds = useMirrorStore((s) => s.featureIds);
  const plane = useMirrorStore((s) => s.plane);
  const error = useMirrorStore((s) => s.error);
  const previewError = useKernelStore((s) => s.previewError);

  const setType = useMirrorStore((s) => s.setType);
  const setPick = useMirrorStore((s) => s.setPick);
  const setOperation = useMirrorStore((s) => s.setOperation);
  const setHalfMode = useMirrorStore((s) => s.setHalfMode);
  const flipHalfSide = useMirrorStore((s) => s.flipHalfSide);
  const clearObjects = useMirrorStore((s) => s.clearObjects);
  const clearPlane = useMirrorStore((s) => s.clearPlane);
  const commit = useMirrorStore((s) => s.commit);
  const close = useMirrorStore((s) => s.close);

  if (!active) return null;

  const objectCount =
    type === 'bodies' ? bodyIds.length : type === 'features' ? featureIds.length : faces.length;
  const objectLabel =
    type === 'bodies'
      ? objectCount > 0
        ? `Bodies (${objectCount})`
        : 'Select bodies'
      : type === 'features'
        ? objectCount > 0
          ? `Features (${objectCount})`
          : 'Select features'
        : objectCount > 0
          ? `Faces (${objectCount})`
          : 'Select faces';

  const canCommit = objectCount > 0 && plane !== null;
  const displayError = error ?? previewError;

  const canQuickPlane = !editingId;
  const handleQuickPlane = (kind: Parameters<typeof launchQuickPlane>[0]) => {
    const cur = useMirrorStore.getState();
    const snapshot = {
      type: cur.type,
      operation: cur.operation,
      halfMode: cur.halfMode,
      halfSide: cur.halfSide,
      bodyIds: [...cur.bodyIds],
      faces: [...cur.faces],
      featureIds: [...cur.featureIds],
      plane: cur.plane,
      pick: cur.pick,
    };
    launchQuickPlane(kind, 'Mirror', (planeId) => {
      const store = useMirrorStore.getState();
      store.open();
      const nextPlane = planeId
        ? ({ kind: 'construction', planeId } as const)
        : snapshot.plane;
      useMirrorStore.setState({
        active: true,
        type: snapshot.type,
        operation: snapshot.operation,
        halfMode: snapshot.halfMode,
        halfSide: snapshot.halfSide,
        bodyIds: snapshot.bodyIds,
        faces: snapshot.faces,
        featureIds: snapshot.featureIds,
        plane: nextPlane,
        pick: planeId ? 'plane' : snapshot.pick,
        error: null,
      });
      useMirrorStore.getState().syncPreview();
    });
  };

  return (
    <ToolHudShell
      category="solid"
      toolId="mirror3d"
      title="Mirror"
      hideNumpad
      phoneHeaderSlot={
        <HudTabs
          ariaLabel="Mirror type"
          activeId={type}
          onChange={(id) => setType(id as MirrorType)}
          tabs={MIRROR_MODE_TABS}
        />
      }
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel mirror"
      error={displayError}
    >
      <MirrorHudBody
        type={type}
        pick={pick}
        operation={operation}
        halfMode={halfMode}
        halfSide={halfSide}
        objectCount={objectCount}
        objectLabel={objectLabel}
        plane={plane}
        canCommit={canCommit}
        canQuickPlane={canQuickPlane}
        onQuickPlane={handleQuickPlane}
        setType={setType}
        setPick={setPick}
        setOperation={setOperation}
        setHalfMode={setHalfMode}
        flipHalfSide={flipHalfSide}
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
  halfMode,
  halfSide,
  objectCount,
  objectLabel,
  plane,
  canCommit,
  canQuickPlane,
  onQuickPlane,
  setType,
  setPick,
  setOperation,
  setHalfMode,
  flipHalfSide,
  clearObjects,
  clearPlane,
}: {
  type: MirrorType;
  pick: 'objects' | 'plane';
  operation: MirrorOperation;
  halfMode: boolean;
  halfSide: 1 | -1;
  objectCount: number;
  objectLabel: string;
  plane: MirrorPlaneSelection | null;
  canCommit: boolean;
  canQuickPlane: boolean;
  onQuickPlane: (kind: Parameters<typeof launchQuickPlane>[0]) => void;
  setType: (type: MirrorType) => void;
  setPick: (pick: 'objects' | 'plane') => void;
  setOperation: (op: MirrorOperation) => void;
  setHalfMode: (halfMode: boolean) => void;
  flipHalfSide: () => void;
  clearObjects: () => void;
  clearPlane: () => void;
}) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();

  const referencesRow = (
    <HudPair gap={5} fullWidthInVertical>
      <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
        <HudSteps ariaLabel="Mirror selection step">
          <span
            data-step-state={objectCount > 0 ? 'done' : pick === 'objects' ? 'active' : 'missing'}
            style={stepSegmentStyle(pick === 'objects', objectCount > 0, false, isVertical)}
          >
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPick('objects')}
              aria-pressed={pick === 'objects'}
              aria-required={objectCount === 0 ? true : undefined}
              style={stepHitBtnStyle(pick === 'objects', objectCount > 0)}
              title={
                objectCount > 0
                  ? `Step 1 complete (${objectCount} selected) — click to add/change`
                  : type === 'features'
                    ? 'Required — Step 1: Click features on the body or in the timeline (Tab to switch)'
                    : `Required — Step 1: Select ${type === 'bodies' ? 'bodies' : 'faces'} to mirror (Tab to switch)`
              }
            >
              <StepBadge step={1} active={pick === 'objects'} done={objectCount > 0} />
              <span style={stepTextStyle}>{objectLabel}</span>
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

          <span
            data-step-state={plane !== null ? 'done' : pick === 'plane' ? 'active' : 'missing'}
            style={stepSegmentStyle(pick === 'plane', plane !== null, true, isVertical)}
          >
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPick('plane')}
              aria-pressed={pick === 'plane'}
              aria-required={plane === null ? true : undefined}
              style={stepHitBtnStyle(pick === 'plane', plane !== null)}
              title={
                plane !== null
                  ? 'Step 2 complete — click to change mirror plane'
                  : 'Required — Step 2: Select a planar face or plane as the mirror plane (Tab to switch)'
              }
            >
              <StepBadge step={2} active={pick === 'plane'} done={plane !== null} />
              <span style={stepTextStyle}>{planeLabel(plane)}</span>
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
      </div>

      {canQuickPlane && (
        <QuickPlaneButton toolLabel="Mirror" onLaunch={onQuickPlane} />
      )}
    </HudPair>
  );

  return (
    <>
      {!isPhoneHorizontal && (
        <HudTabs
          ariaLabel="Mirror type"
          activeId={type}
          onChange={(id) => setType(id as MirrorType)}
          tabs={MIRROR_MODE_TABS}
        />
      )}

      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {referencesRow}
        </div>
      ) : (
        <HudSection title="References" divided={false}>
          {referencesRow}
        </HudSection>
      )}

      {type === 'bodies' && (
        <HudSection title="Symmetry">
          <HudPair gap={5} fullWidthInVertical>
            <button
              type="button"
              aria-pressed={halfMode}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setHalfMode(!halfMode)}
              title="Split body at the mirror plane, keep one half, and mirror its features (holes, pockets, fillets) to the other side"
              style={adaptiveModeBtnStyle('solid', halfMode, layout, {
                height: 26,
                ...(isVertical ? { flex: '1 1 0%' } : null),
              })}
            >
              Mirror Half
            </button>
            {halfMode && (
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={flipHalfSide}
                aria-label="Flip kept side"
                title="Swap which side of the mirror plane is copied to the other side"
                style={{
                  height: isVertical ? 30 : 26,
                  padding: '0 9px',
                  borderRadius: 6,
                  border: `1px solid ${cssVar('border')}`,
                  background: cssVar('section-bg'),
                  color: cssVar('text'),
                  fontSize: 11.5,
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                <ArrowLeftRight size={12} />
                <span>{halfSide === 1 ? 'Side A' : 'Side B'}</span>
              </button>
            )}
          </HudPair>
        </HudSection>
      )}

      <HudSection title="Operation">
        <HudSegmented connected ariaLabel="Mirror operation">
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
      </HudSection>

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit}
          style={commitBtnStyle(!canCommit)}
          title={
            canCommit
              ? 'Apply mirror (Enter)'
              : objectCount === 0 && plane === null
                ? `Select ${type} and pick a mirror plane first`
                : objectCount === 0
                  ? `Select ${type} to mirror first`
                  : 'Pick a mirror plane first'
          }
        >
          OK
        </button>
      </HudActions>
    </>
  );
}

function stepSegmentStyle(
  on: boolean,
  done: boolean,
  borderLeft: boolean,
  isVertical: boolean,
): React.CSSProperties {
  const accent = hudAccent('solid');
  const needsPick = !done && !on;
  const base = hudStepSegmentStyle('solid', on, borderLeft);
  return {
    ...base,
    height: '100%',
    padding: '0 8px',
    boxSizing: 'border-box',
    boxShadow: on ? `inset 0 -2px 0 ${accent}` : undefined,
    borderBottom: needsPick
      ? `1.5px dashed color-mix(in srgb, ${accent} 65%, transparent)`
      : undefined,
    ...(isVertical
      ? { flex: '1 1 0%', minWidth: 0, justifyContent: 'space-between', overflow: 'hidden' }
      : null),
  };
}

function stepHitBtnStyle(on: boolean, done: boolean): React.CSSProperties {
  const accent = hudAccent('solid');
  const needsPick = !done && !on;
  return {
    ...hudStepHitBtnStyle('solid', on),
    height: '100%',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    color: on
      ? accent
      : done
        ? cssVar('text')
        : needsPick
          ? `color-mix(in srgb, ${accent} 58%, ${cssVar('text')})`
          : cssVar('text-faint'),
    whiteSpace: 'nowrap',
    minWidth: 0,
    overflow: 'hidden',
  };
}

const stepTextStyle: React.CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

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
