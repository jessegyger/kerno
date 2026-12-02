import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDraftStore, type DraftPickStep } from '../solid/draftSession';
import { useKernelStore } from '../kernel/client';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudField,
  HudSegmented,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';

/** Fusion 360-style Draft tool HUD (Fixed Plane + Parting Line). */
export function DraftHud() {
  const active = useDraftStore((s) => s.active);
  const draftType = useDraftStore((s) => s.draftType);
  const pickStep = useDraftStore((s) => s.pickStep);
  const pullPlane = useDraftStore((s) => s.pullPlane);
  const partingTool = useDraftStore((s) => s.partingTool);
  const faces = useDraftStore((s) => s.faces);
  const fixedEdges = useDraftStore((s) => s.fixedEdges);
  const tangentChain = useDraftStore((s) => s.tangentChain);
  const flipPullDirection = useDraftStore((s) => s.flipPullDirection);
  const angleMode = useDraftStore((s) => s.angleMode);
  const direction = useDraftStore((s) => s.direction);
  const partingLineType = useDraftStore((s) => s.partingLineType);
  const angle = useDraftStore((s) => s.angle);
  const angle2 = useDraftStore((s) => s.angle2);
  const angleTyped = useDraftStore((s) => s.angleTyped);
  const error = useDraftStore((s) => s.error);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));

  const setDraftType = useDraftStore((s) => s.setDraftType);
  const setPickStep = useDraftStore((s) => s.setPickStep);
  const setPullPlane = useDraftStore((s) => s.setPullPlane);
  const setPartingTool = useDraftStore((s) => s.setPartingTool);
  const clearFaces = useDraftStore((s) => s.clearFaces);
  const clearFixedEdges = useDraftStore((s) => s.clearFixedEdges);
  const setTangentChain = useDraftStore((s) => s.setTangentChain);
  const toggleFlipPullDirection = useDraftStore((s) => s.toggleFlipPullDirection);
  const setAngleMode = useDraftStore((s) => s.setAngleMode);
  const setDirection = useDraftStore((s) => s.setDirection);
  const setPartingLineType = useDraftStore((s) => s.setPartingLineType);
  const setAngle = useDraftStore((s) => s.setAngle);
  const setAngle2 = useDraftStore((s) => s.setAngle2);
  const commit = useDraftStore((s) => s.commit);
  const close = useDraftStore((s) => s.close);

  const angleRef = useRef<HTMLInputElement>(null);
  const angle2Ref = useRef<HTMLInputElement>(null);
  const [hot1, setHot1] = useState(false);
  const [hot2, setHot2] = useState(false);
  const shown = error || previewError;

  useEffect(() => {
    if (!active) return;
    const unbind1 = bindDraggedInput('draft-angle', () => angleRef.current);
    const unbind2 = bindDraggedInput('draft-angle2', () => angle2Ref.current);
    return () => {
      unbind1();
      unbind2();
    };
  }, [active]);

  useLayoutEffect(() => {
    if (!active || angleTyped || !pullPlane || faces.length === 0) return;
    autoFocusSelect(angleRef.current);
  }, [active, pullPlane, faces.length, angleTyped]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="solid"
      toolId="draft"
      title="Draft"
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel draft"
      error={shown}
    >
      <DraftHudBody
        draftType={draftType}
        pickStep={pickStep}
        pullLabel={pullPlane?.label ?? null}
        partingLabel={partingTool?.label ?? null}
        facesCount={faces.length}
        fixedEdgesCount={fixedEdges.length}
        tangentChain={tangentChain}
        flipPullDirection={flipPullDirection}
        angleMode={angleMode}
        direction={direction}
        partingLineType={partingLineType}
        angle={angle}
        angle2={angle2}
        hot1={hot1}
        hot2={hot2}
        angleRef={angleRef}
        angle2Ref={angle2Ref}
        setHot1={setHot1}
        setHot2={setHot2}
        setDraftType={setDraftType}
        setPickStep={setPickStep}
        clearPull={() => setPullPlane(null)}
        clearParting={() => setPartingTool(null)}
        clearFaces={clearFaces}
        clearFixedEdges={clearFixedEdges}
        setTangentChain={setTangentChain}
        toggleFlipPullDirection={toggleFlipPullDirection}
        setAngleMode={setAngleMode}
        setDirection={setDirection}
        setPartingLineType={setPartingLineType}
        setAngle={setAngle}
        setAngle2={setAngle2}
      />
    </ToolHudShell>
  );
}

function PickRow({
  label,
  valueText,
  active,
  filled,
  onSelect,
  onClear,
}: {
  label: string;
  valueText: string;
  active: boolean;
  filled: boolean;
  onSelect: () => void;
  onClear?: () => void;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%' }}>
      <span style={{ fontSize: 11.5, color: cssVar('text-muted'), minWidth: 88 }}>{label}</span>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onSelect}
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          height: 26,
          padding: '0 8px',
          borderRadius: 6,
          border: `1px solid ${active ? cssVar('accent') : filled ? cssVar('border-strong') : cssVar('border')}`,
          background: active ? cssVar('accent-soft') : cssVar('input-bg'),
          color: filled ? cssVar('text') : cssVar('text-muted'),
          fontSize: 11.5,
          cursor: 'pointer',
          textAlign: 'left',
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{valueText}</span>
        {filled && onClear ? (
          <span
            role="button"
            tabIndex={-1}
            aria-label={`Clear ${label}`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onClear();
            }}
            style={clearBtn}
          >
            ×
          </span>
        ) : null}
      </button>
    </div>
  );
}

function DraftHudBody(props: {
  draftType: 'fixedPlane' | 'partingLine';
  pickStep: DraftPickStep;
  pullLabel: string | null;
  partingLabel: string | null;
  facesCount: number;
  fixedEdgesCount: number;
  tangentChain: boolean;
  flipPullDirection: boolean;
  angleMode: 'relative' | 'absolute';
  direction: 'oneSide' | 'twoSides' | 'symmetric';
  partingLineType: 'move' | 'fixed';
  angle: string;
  angle2: string;
  hot1: boolean;
  hot2: boolean;
  angleRef: React.RefObject<HTMLInputElement | null>;
  angle2Ref: React.RefObject<HTMLInputElement | null>;
  setHot1: (hot: boolean) => void;
  setHot2: (hot: boolean) => void;
  setDraftType: (t: 'fixedPlane' | 'partingLine') => void;
  setPickStep: (step: DraftPickStep) => void;
  clearPull: () => void;
  clearParting: () => void;
  clearFaces: () => void;
  clearFixedEdges: () => void;
  setTangentChain: (v: boolean) => void;
  toggleFlipPullDirection: () => void;
  setAngleMode: (m: 'relative' | 'absolute') => void;
  setDirection: (d: 'oneSide' | 'twoSides' | 'symmetric') => void;
  setPartingLineType: (k: 'move' | 'fixed') => void;
  setAngle: (v: string, src: 'type' | 'drag') => void;
  setAngle2: (v: string, src: 'type' | 'drag') => void;
}) {
  const layout = useHudLayout();
  const {
    draftType,
    pickStep,
    pullLabel,
    partingLabel,
    facesCount,
    fixedEdgesCount,
    tangentChain,
    flipPullDirection,
    angleMode,
    direction,
    partingLineType,
    angle,
    angle2,
    hot1,
    hot2,
    angleRef,
    angle2Ref,
  } = props;

  return (
    <>
      <HudSegmented ariaLabel="Draft type">
        <button
          type="button"
          aria-pressed={draftType === 'fixedPlane'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => props.setDraftType('fixedPlane')}
          style={adaptiveModeBtnStyle('solid', draftType === 'fixedPlane', layout)}
        >
          Fixed Plane
        </button>
        <button
          type="button"
          aria-pressed={draftType === 'partingLine'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => props.setDraftType('partingLine')}
          style={adaptiveModeBtnStyle('solid', draftType === 'partingLine', layout)}
        >
          Parting Line
        </button>
      </HudSegmented>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
        <PickRow
          label="Pull Direction"
          valueText={pullLabel ?? 'Select plane or face'}
          active={pickStep === 'pull'}
          filled={!!pullLabel}
          onSelect={() => props.setPickStep('pull')}
          onClear={props.clearPull}
        />

        {draftType === 'partingLine' ? (
          <PickRow
            label="Parting Tool"
            valueText={partingLabel ?? 'Select plane or face'}
            active={pickStep === 'partingTool'}
            filled={!!partingLabel}
            onSelect={() => props.setPickStep('partingTool')}
            onClear={props.clearParting}
          />
        ) : null}

        <PickRow
          label="Faces"
          valueText={facesCount === 0 ? 'Select faces' : `${facesCount} face${facesCount === 1 ? '' : 's'}`}
          active={pickStep === 'faces'}
          filled={facesCount > 0}
          onSelect={() => props.setPickStep('faces')}
          onClear={props.clearFaces}
        />

        {draftType === 'partingLine' ? (
          <PickRow
            label="Fixed Edges"
            valueText={
              fixedEdgesCount === 0
                ? 'Optional edges'
                : `${fixedEdgesCount} edge${fixedEdgesCount === 1 ? '' : 's'}`
            }
            active={pickStep === 'fixedEdges'}
            filled={fixedEdgesCount > 0}
            onSelect={() => props.setPickStep('fixedEdges')}
            onClear={props.clearFixedEdges}
          />
        ) : null}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%' }}>
        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11.5,
            color: cssVar('text'),
            cursor: 'pointer',
            userSelect: 'none',
          }}
        >
          <input
            type="checkbox"
            checked={tangentChain}
            onChange={(e) => props.setTangentChain(e.target.checked)}
          />
          Tangent Chain
        </label>

        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={props.toggleFlipPullDirection}
          style={{
            height: 24,
            padding: '0 8px',
            borderRadius: 6,
            border: `1px solid ${flipPullDirection ? cssVar('accent') : cssVar('border')}`,
            background: flipPullDirection ? cssVar('accent-soft') : cssVar('input-bg'),
            color: cssVar('text'),
            fontSize: 11.5,
            cursor: 'pointer',
          }}
          title="Flip Pull Direction"
        >
          ⇅ Flip Direction
        </button>
      </div>

      {draftType === 'fixedPlane' ? (
        <HudField label="Angle Mode">
          <HudSegmented ariaLabel="Angle mode">
            <button
              type="button"
              aria-pressed={angleMode === 'relative'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.setAngleMode('relative')}
              style={adaptiveModeBtnStyle('solid', angleMode === 'relative', layout)}
            >
              Relative
            </button>
            <button
              type="button"
              aria-pressed={angleMode === 'absolute'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.setAngleMode('absolute')}
              style={adaptiveModeBtnStyle('solid', angleMode === 'absolute', layout)}
            >
              Absolute
            </button>
          </HudSegmented>
        </HudField>
      ) : (
        <HudField label="Parting Line">
          <HudSegmented ariaLabel="Parting line type">
            <button
              type="button"
              aria-pressed={partingLineType === 'move'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.setPartingLineType('move')}
              style={adaptiveModeBtnStyle('solid', partingLineType === 'move', layout)}
            >
              Move
            </button>
            <button
              type="button"
              aria-pressed={partingLineType === 'fixed'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.setPartingLineType('fixed')}
              style={adaptiveModeBtnStyle('solid', partingLineType === 'fixed', layout)}
            >
              Fixed
            </button>
          </HudSegmented>
        </HudField>
      )}

      <HudField label={draftType === 'fixedPlane' ? 'Draft Sides' : 'Direction'}>
        <HudSegmented ariaLabel="Draft sides">
          <button
            type="button"
            aria-pressed={direction === 'oneSide'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.setDirection('oneSide')}
            style={adaptiveModeBtnStyle('solid', direction === 'oneSide', layout)}
          >
            One Side
          </button>
          <button
            type="button"
            aria-pressed={direction === 'twoSides'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.setDirection('twoSides')}
            style={adaptiveModeBtnStyle('solid', direction === 'twoSides', layout)}
          >
            Two Sides
          </button>
          <button
            type="button"
            aria-pressed={direction === 'symmetric'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.setDirection('symmetric')}
            style={adaptiveModeBtnStyle('solid', direction === 'symmetric', layout)}
          >
            Symmetric
          </button>
        </HudSegmented>
      </HudField>

      <HudField label={direction === 'twoSides' ? 'Angle 1' : 'Angle'}>
        <label style={adaptiveFieldBoxStyle('solid', hot1, layout)}>
          <VariableOfferInput
            ref={angleRef}
            value={angle.replace(/\s*deg$/i, '')}
            placeholder="5"
            aria-label="Draft angle in degrees"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => props.setAngle(event.target.value, 'type')}
            onFocus={() => props.setHot1(true)}
            onBlur={() => props.setHot1(false)}
            style={adaptiveInputStyle(layout)}
          />
          <span style={hudUnitStyle}>°</span>
        </label>
      </HudField>

      {direction === 'twoSides' ? (
        <HudField label="Angle 2">
          <label style={adaptiveFieldBoxStyle('solid', hot2, layout)}>
            <VariableOfferInput
              ref={angle2Ref}
              value={angle2.replace(/\s*deg$/i, '')}
              placeholder="5"
              aria-label="Draft side 2 angle in degrees"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => props.setAngle2(event.target.value, 'type')}
              onFocus={() => props.setHot2(true)}
              onBlur={() => props.setHot2(false)}
              style={adaptiveInputStyle(layout)}
            />
            <span style={hudUnitStyle}>°</span>
          </label>
        </HudField>
      ) : null}

      <HudActions>
        <button type="submit" style={hudCommitBtnStyle('solid')}>
          Apply
        </button>
      </HudActions>
    </>
  );
}

const clearBtn: React.CSSProperties = {
  display: 'inline-grid',
  placeItems: 'center',
  width: 16,
  height: 16,
  borderRadius: '50%',
  fontSize: 12,
  lineHeight: 1,
  color: cssVar('text-muted'),
  cursor: 'pointer',
};
