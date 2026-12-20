import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext, userLengthMm } from '../core/expressions/parameters';
import { formatLengthNumber } from '../core/expressions/units';
import { useKernelStore } from '../kernel/client';
import { regionKeysOf, useSelectionStore } from '../session/selection';
import { computeFacePinchLimit } from '../solid/facePinchLimit';
import { effectiveFaceBinding, isOpposingThinWallPair, type FaceOffsetType, type FacePullMode, useExtrudeStore } from '../solid/session';
import { ExtrudeOperation, ExtrudeSpan } from '../solid/span';
import { bindDraggedInput, autoFocusSelect } from './dragInput';
import {
  HudActions,
  HudCheckbox,
  HudField,
  HudPair,
  HudSection,
  HudSegmented,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudAccent, hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';
import { LengthUnitLabel, useDisplayLengthUnit } from './UnitLabel';

/**
 * Extrude HUD bar.
 * Join, Cut, or New body. 1 Side, Symmetric, or 2 Sides.
 * The distance is signed: negative goes opposite the plane normal.
 */
export function ExtrudeHud() {
  const active = useExtrudeStore((s) => s.active);
  const distance = useExtrudeStore((s) => s.distance);
  const distanceTyped = useExtrudeStore((s) => s.distanceTyped);
  const distance2 = useExtrudeStore((s) => s.distance2);
  const taper = useExtrudeStore((s) => s.taper);
  const taper2 = useExtrudeStore((s) => s.taper2);
  const span = useExtrudeStore((s) => s.span);
  const operation = useExtrudeStore((s) => s.operation);
  const meshMode = useExtrudeStore((s) => s.meshMode);
  const error = useExtrudeStore((s) => s.error);
  const setDistance = useExtrudeStore((s) => s.setDistance);
  const setDistance2 = useExtrudeStore((s) => s.setDistance2);
  const setTaper = useExtrudeStore((s) => s.setTaper);
  const setTaper2 = useExtrudeStore((s) => s.setTaper2);
  const setSpan = useExtrudeStore((s) => s.setSpan);
  const setOperation = useExtrudeStore((s) => s.setOperation);
  const setMeshMode = useExtrudeStore((s) => s.setMeshMode);
  const pullMode = useExtrudeStore((s) => s.pullMode);
  const offsetType = useExtrudeStore((s) => s.offsetType);
  const faceBinding = useExtrudeStore((s) => s.faceBinding);
  const sketchFreeToMove = useExtrudeStore((s) => s.sketchFreeToMove);
  const bindingAtTip = useExtrudeStore((s) => s.bindingAtTip);
  const editingId = useExtrudeStore((s) => s.editingId);
  const editOriginFace = useExtrudeStore((s) => s.editOriginFace);
  const setPullMode = useExtrudeStore((s) => s.setPullMode);
  const setOffsetType = useExtrudeStore((s) => s.setOffsetType);
  const branchFromEdit = useExtrudeStore((s) => s.branchFromEdit);
  const flip = useExtrudeStore((s) => s.flip);
  const commit = useExtrudeStore((s) => s.commit);
  const close = useExtrudeStore((s) => s.close);
  const selected = useSelectionStore((s) => regionKeysOf(s.items).length);
  const face = useExtrudeStore((s) => s.face);
  const faces = useExtrudeStore((s) => s.faces);
  const isFacePull = Boolean(face) && selected === 0;
  const hasBoundFeature =
    faces.length <= 1 && (faceBinding?.kind === 'sketch-curve' || faceBinding?.kind === 'cap');
  const isCapBinding = faces.length <= 1 && faceBinding?.kind === 'cap';
  const autoResolvedOffset: 'constrained' | 'new-offset' = effectiveFaceBinding({
    pullMode,
    offsetType: 'auto',
    faceBinding: faces.length <= 1 ? faceBinding : null,
    sketchFreeToMove,
    bindingAtTip,
  })
    ? 'constrained'
    : 'new-offset';
  const distanceRef = useRef<HTMLInputElement>(null);
  const distance2Ref = useRef<HTMLInputElement>(null);
  const [distanceHot, setDistanceHot] = useState(false);
  const [distance2Hot, setDistance2Hot] = useState(false);
  const [taperHot, setTaperHot] = useState(false);
  const [taper2Hot, setTaper2Hot] = useState(false);
  const pendingFocus = useExtrudeStore((s) => s.pendingFocus);
  const solids = useKernelStore((s) => s.solids);
  const unit = useDisplayLengthUnit();
  const doc = useDocumentStore((s) => s.document);
  const hasBody = doc.features.some(
    (feature) =>
      feature.type === 'solid.box' ||
      feature.type === 'solid.extrude' ||
      feature.type === 'solid.revolve' ||
      feature.type === 'solid.loft' ||
      feature.type === 'solid.import',
  );

  const currentDistanceMm = useMemo(() => {
    if (!active || !distance.trim()) return 0;
    try {
      const val = userLengthMm(distance, parameterContext(doc));
      return Number.isFinite(val) ? val : 0;
    } catch {
      return 0;
    }
  }, [active, distance, doc]);

  const pinchDir: 1 | -1 | null =
    active && isFacePull && pullMode === 'push-pull' && faces.length <= 1 && face && Math.abs(currentDistanceMm) > 1e-4
      ? currentDistanceMm < 0
        ? -1
        : 1
      : null;

  const pinchLimitMm = useMemo(() => {
    if (!pinchDir || !face) return null;
    const solid = solids.find((s) => s.bodyId === face.bodyId);
    return computeFacePinchLimit(solid, face, pinchDir);
  }, [solids, face, pinchDir]);

  const maxSuggestion = useMemo(() => {
    if (pinchLimitMm === null) return null;
    if (Math.abs(currentDistanceMm) < Math.abs(pinchLimitMm) - 0.02) return null;
    const precision = unit === 'mm' ? 3 : 4;
    const valueText = formatLengthNumber(pinchLimitMm, unit, precision);
    const atMax = Math.abs(currentDistanceMm - pinchLimitMm) <= 0.005;
    return {
      valueText,
      label: `${valueText} ${unit}`,
      atMax,
    };
  }, [pinchLimitMm, currentDistanceMm, unit]);

  useEffect(() => {
    if (!active) return;
    const releaseDistance = bindDraggedInput('extrude-distance', () => distanceRef.current);
    const releaseOpposite = bindDraggedInput('extrude-distance-2', () => distance2Ref.current);
    return () => {
      releaseDistance();
      releaseOpposite();
    };
  }, [active]);

  useLayoutEffect(() => {
    const hasSelection = selected > 0 || faces.length > 0;
    if (!active || distanceTyped || pendingFocus === 2 || !hasSelection) return;
    if (distance2Ref.current && document.activeElement === distance2Ref.current) return;
    autoFocusSelect(distanceRef.current);
  }, [active, distance, distanceTyped, pendingFocus, selected, faces.length]);

  useLayoutEffect(() => {
    if (!active || span !== 'two' || pendingFocus !== 2) return;
    autoFocusSelect(distance2Ref.current);
    useExtrudeStore.setState({ pendingFocus: null });
  }, [active, span, pendingFocus]);

  const hasOpposingWallPair = isOpposingThinWallPair(faces, solids);
  const isPushPullMode = !editingId && selected === 0 && (pullMode === 'push-pull' || pullMode === 'slide');

  if (!active) return null;

  return (
    <ToolHudShell
      category="solid"
      toolId="extrude"
      title={isPushPullMode ? (pullMode === 'slide' ? 'Move Wall' : 'Push / Pull') : 'Extrude'}
      onSubmit={commit}
      onClose={close}
      closeLabel={isPushPullMode ? 'Cancel push / pull' : 'Cancel extrude'}
      error={error}
    >
      <ExtrudeHudBody
        isFacePull={isFacePull}
        isPushPullMode={isPushPullMode}
        hasOpposingWallPair={hasOpposingWallPair}
        pullMode={pullMode}
        offsetType={offsetType}
        hasSketchBinding={hasBoundFeature}
        isCapBinding={isCapBinding}
        sketchFreeToMove={isCapBinding ? true : sketchFreeToMove}
        bindingAtTip={bindingAtTip}
        autoResolvedOffset={autoResolvedOffset}
        isEditing={Boolean(editingId)}
        canBranchFromEdit={Boolean(editingId && editOriginFace)}
        branchFromEdit={branchFromEdit}
        setPullMode={setPullMode}
        setOffsetType={setOffsetType}
        distance={distance}
        distance2={distance2}
        taper={taper}
        taper2={taper2}
        distanceHot={distanceHot}
        distance2Hot={distance2Hot}
        taperHot={taperHot}
        taper2Hot={taper2Hot}
        distanceRef={distanceRef}
        distance2Ref={distance2Ref}
        setDistanceHot={setDistanceHot}
        setDistance2Hot={setDistance2Hot}
        setTaperHot={setTaperHot}
        setTaper2Hot={setTaper2Hot}
        setDistance={setDistance}
        maxSuggestion={maxSuggestion}
        onSnapMax={() => {
          if (!maxSuggestion) return;
          setDistance(maxSuggestion.valueText, 'type');
          autoFocusSelect(distanceRef.current);
        }}
        setDistance2={setDistance2}
        setTaper={setTaper}
        setTaper2={setTaper2}
        flip={flip}
        operation={operation}
        setOperation={setOperation}
        span={span}
        setSpan={setSpan}
        meshMode={meshMode}
        setMeshMode={setMeshMode}
        hasBody={hasBody}
        disabled={selected === 0 && !face}
      />
    </ToolHudShell>
  );
}

function ExtrudeHudBody({
  isFacePull,
  isPushPullMode,
  hasOpposingWallPair,
  pullMode,
  offsetType,
  hasSketchBinding,
  isCapBinding,
  sketchFreeToMove,
  bindingAtTip,
  autoResolvedOffset,
  isEditing,
  canBranchFromEdit,
  branchFromEdit,
  setPullMode,
  setOffsetType,
  distance,
  distance2,
  taper,
  taper2,
  distanceHot,
  distance2Hot,
  taperHot,
  taper2Hot,
  distanceRef,
  distance2Ref,
  setDistanceHot,
  setDistance2Hot,
  setTaperHot,
  setTaper2Hot,
  setDistance,
  maxSuggestion,
  onSnapMax,
  setDistance2,
  setTaper,
  setTaper2,
  flip,
  operation,
  setOperation,
  span,
  setSpan,
  meshMode,
  setMeshMode,
  hasBody,
  disabled,
}: {
  isFacePull: boolean;
  isPushPullMode: boolean;
  hasOpposingWallPair: boolean;
  pullMode: FacePullMode;
  offsetType: FaceOffsetType;
  hasSketchBinding: boolean;
  isCapBinding: boolean;
  sketchFreeToMove: boolean;
  bindingAtTip: boolean;
  autoResolvedOffset: 'constrained' | 'new-offset';
  isEditing: boolean;
  canBranchFromEdit: boolean;
  branchFromEdit: (mode: FacePullMode) => void;
  setPullMode: (mode: FacePullMode) => void;
  setOffsetType: (offsetType: FaceOffsetType) => void;
  distance: string;
  distance2: string;
  taper: string;
  taper2: string;
  distanceHot: boolean;
  distance2Hot: boolean;
  taperHot: boolean;
  taper2Hot: boolean;
  distanceRef: React.RefObject<HTMLInputElement | null>;
  distance2Ref: React.RefObject<HTMLInputElement | null>;
  setDistanceHot: (hot: boolean) => void;
  setDistance2Hot: (hot: boolean) => void;
  setTaperHot: (hot: boolean) => void;
  setTaper2Hot: (hot: boolean) => void;
  setDistance: (value: string, source: 'type' | 'drag') => void;
  maxSuggestion: { valueText: string; label: string; atMax: boolean } | null;
  onSnapMax: () => void;
  setDistance2: (value: string) => void;
  setTaper: (value: string) => void;
  setTaper2: (value: string) => void;
  flip: () => void;
  operation: ExtrudeOperation;
  setOperation: (op: ExtrudeOperation) => void;
  span: ExtrudeSpan;
  setSpan: (span: ExtrudeSpan) => void;
  meshMode: boolean;
  setMeshMode: (on: boolean) => void;
  hasBody: boolean;
  disabled: boolean;
}) {
  const layout = useHudLayout();
  const opChoices = isPushPullMode
    ? ([
        ['join', 'Join'],
        ['cut', 'Cut'],
      ] as const)
    : ([
        ['join', 'Join'],
        ['cut', 'Cut'],
        ['new', 'New body'],
      ] as const);

  return (
    <>
      {canBranchFromEdit ? (
        <HudSection title="Mode" divided={false}>
          <HudSegmented ariaLabel="Edit existing extrude or create new feature on face">
            <button
              type="button"
              aria-pressed={true}
              onMouseDown={(e) => e.preventDefault()}
              style={adaptiveModeBtnStyle('solid', true, layout)}
              title="Edit the existing Extrude distance, taper, and direction"
            >
              Edit Extrude
            </button>
            <button
              type="button"
              aria-pressed={false}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => branchFromEdit('push-pull')}
              style={adaptiveModeBtnStyle('solid', false, layout)}
              title="Create a new tip-level Push / Pull (Offset Face) on this face"
            >
              New Offset
            </button>
            <button
              type="button"
              aria-pressed={false}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => branchFromEdit('extrude')}
              style={adaptiveModeBtnStyle('solid', false, layout)}
              title="Create a new Extrude (Join / Cut / New body) straight off this face"
            >
              New Extrude
            </button>
          </HudSegmented>
        </HudSection>
      ) : !isEditing && (isFacePull || isPushPullMode || disabled) ? (
        <HudSection title="Mode" divided={false}>
          <HudSegmented ariaLabel="Push / Pull or Extrude">
            {([
              ['push-pull', 'Push / Pull'],
              ...(hasOpposingWallPair || pullMode === 'slide' ? ([['slide', 'Move Wall']] as const) : []),
              ['extrude', 'Extrude'],
            ] as readonly (readonly [FacePullMode, string])[]).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={pullMode === id}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setPullMode(id)}
                style={adaptiveModeBtnStyle('solid', pullMode === id, layout)}
                title={
                  id === 'slide'
                    ? 'Move both faces of a thin wall together while keeping wall thickness constant'
                    : id === 'push-pull'
                      ? 'Offset face along adjacent slanted or curved walls'
                      : 'Extrude straight along the face normal'
                }
              >
                {label}
              </button>
            ))}
          </HudSegmented>
        </HudSection>
      ) : null}

      {isPushPullMode && pullMode === 'push-pull' && !isEditing ? (
        <HudSection title="Offset Type" divided={false}>
          <HudSegmented ariaLabel="Push / Pull offset type">
            {([
              [
                'auto',
                'Auto',
                hasSketchBinding
                  ? !bindingAtTip
                    ? 'Automatic: downstream features exist — creating new offset'
                    : isCapBinding
                      ? 'Automatic: updates the existing Extrude distance'
                      : sketchFreeToMove
                        ? 'Automatic: follows sketch constraints'
                        : 'Automatic: locked in sketch — creating new offset'
                  : 'Automatic: creating new offset',
              ],
              [
                'constrained',
                'Constrained',
                hasSketchBinding
                  ? isCapBinding
                    ? 'Modify the existing Extrude distance directly'
                    : 'Drive the originating sketch directly (obeys constraints and updates dimensions)'
                  : 'Face is not linked to a sketch or extrude',
              ],
              [
                'new-offset',
                'New Offset',
                'Create a new tip-level Offset Face without changing the sketch',
              ],
            ] as const).map(([id, label, tip]) => {
              const isExplicit = offsetType === id;
              const isDisabled = id === 'constrained' && !hasSketchBinding;
              const isAutoChosen = !isDisabled && offsetType === 'auto' && id === autoResolvedOffset;
              const solidAccent = hudAccent('solid');
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={isExplicit}
                  data-auto-chosen={isAutoChosen ? 'true' : undefined}
                  disabled={isDisabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setOffsetType(id)}
                  style={adaptiveModeBtnStyle(
                    'solid',
                    isExplicit,
                    layout,
                    isDisabled
                      ? { opacity: 0.38, cursor: 'not-allowed' }
                      : isAutoChosen
                        ? {
                            border: `1px solid color-mix(in srgb, ${solidAccent} 65%, transparent)`,
                            background: `color-mix(in srgb, ${solidAccent} 6%, transparent)`,
                          }
                        : undefined,
                  )}
                  title={tip}
                >
                  {label}
                </button>
              );
            })}
          </HudSegmented>
        </HudSection>
      ) : null}
      <HudField label="Distance" hideLabelInHorizontal>
        <HudPair>
          <label style={adaptiveFieldBoxStyle('solid', distanceHot, layout)}>
            <VariableOfferInput
              ref={distanceRef}
              value={distance}
              placeholder="0"
              aria-label="Extrude distance in millimeters"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setDistanceHot(true)}
              onBlur={() => setDistanceHot(false)}
              onChange={(event) => setDistance(event.target.value, 'type')}
              style={adaptiveInputStyle(layout, 56, distance)}
            />
            <LengthUnitLabel style={unitStyle} />
          </label>
          <button
            type="button"
            onClick={flip}
            onMouseDown={(e) => e.preventDefault()}
            style={hudModeBtnStyle('solid', false)}
            title="Flip direction"
          >
            Flip
          </button>
          {layout === 'horizontal' && maxSuggestion ? (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onSnapMax}
              title={`Face pinches to zero at ${maxSuggestion.label} — click to snap`}
              style={maxSuggestionPillStyle(maxSuggestion.atMax)}
            >
              {maxSuggestion.atMax ? `At max ${maxSuggestion.label}` : `Max ${maxSuggestion.label}`}
            </button>
          ) : null}
        </HudPair>
      </HudField>

      {layout === 'vertical' && maxSuggestion ? (
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            marginTop: -2,
          }}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onSnapMax}
            title={`Face pinches to zero at ${maxSuggestion.label} — click to snap`}
            style={maxSuggestionPillStyle(maxSuggestion.atMax)}
          >
            {maxSuggestion.atMax ? `At max · ${maxSuggestion.label}` : `Max · ${maxSuggestion.label}`}
          </button>
        </div>
      ) : null}

      {!isFacePull && !isPushPullMode ? (
        <HudField label="Taper" hideLabelInHorizontal>
          <label style={adaptiveFieldBoxStyle('solid', taperHot, layout)}>
            <VariableOfferInput
              value={taper}
              placeholder="0"
              aria-label="Extrude taper angle in degrees"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setTaperHot(true)}
              onBlur={() => setTaperHot(false)}
              onChange={(event) => setTaper(event.target.value)}
              style={adaptiveInputStyle(layout, 56, taper)}
            />
            <span style={unitStyle}>°</span>
          </label>
        </HudField>
      ) : null}

      {!isFacePull && !isPushPullMode && span === 'two' ? (
        <>
          <HudField label="Dist 2" hideLabelInHorizontal>
            <label style={adaptiveFieldBoxStyle('solid', distance2Hot, layout)}>
              <VariableOfferInput
                ref={distance2Ref}
                value={distance2}
                aria-label="Opposite side extrude distance in millimeters"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setDistance2Hot(true)}
                onBlur={() => setDistance2Hot(false)}
                onChange={(event) => setDistance2(event.target.value)}
                style={adaptiveInputStyle(layout, 56, distance2)}
              />
              <LengthUnitLabel style={unitStyle} />
            </label>
          </HudField>
          <HudField label="Taper 2" hideLabelInHorizontal>
            <label style={adaptiveFieldBoxStyle('solid', taper2Hot, layout)}>
              <VariableOfferInput
                value={taper2}
                placeholder="0"
                aria-label="Opposite side extrude taper angle in degrees"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setTaper2Hot(true)}
                onBlur={() => setTaper2Hot(false)}
                onChange={(event) => setTaper2(event.target.value)}
                style={adaptiveInputStyle(layout, 56, taper2)}
              />
              <span style={unitStyle}>°</span>
            </label>
          </HudField>
        </>
      ) : null}

      <HudSection title="Operation" divided={false}>
        <HudSegmented ariaLabel="Extrude mode">
          {opChoices.map(([id, label]) => {
            const isDisabled = id === 'cut' && !hasBody;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={operation === id}
                disabled={isDisabled}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setOperation(id as ExtrudeOperation)}
                style={adaptiveModeBtnStyle(
                  'solid',
                  operation === id,
                  layout,
                  isDisabled ? { opacity: 0.38, cursor: 'not-allowed' } : undefined,
                )}
              >
                {label}
              </button>
            );
          })}
        </HudSegmented>
      </HudSection>

      {!isFacePull && !isPushPullMode ? (
        <HudSection title="Direction" divided={false}>
          <HudSegmented ariaLabel="Extrude direction">
            {([
              ['one', '1 Side'],
              ['symmetric', 'Symmetric'],
              ['two', '2 Sides'],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={span === id}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setSpan(id as ExtrudeSpan)}
                style={adaptiveModeBtnStyle('solid', span === id, layout)}
              >
                {label}
              </button>
            ))}
          </HudSegmented>
        </HudSection>
      ) : null}

      {!isFacePull && !isPushPullMode ? (
        <HudCheckbox
          checked={meshMode}
          onChange={setMeshMode}
          label="Mesh mode"
          title="Keep this extrude as a fast watertight mesh instead of SMLib B-Rep (switchable anytime)"
        />
      ) : null}

      <HudActions>
        <button type="submit" style={commitBtn} disabled={disabled}>
          OK
        </button>
      </HudActions>
    </>
  );
}

const unitStyle: React.CSSProperties = hudUnitStyle;

const commitBtn: React.CSSProperties = hudCommitBtnStyle('solid');

function maxSuggestionPillStyle(atMax: boolean): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 8px',
    borderRadius: 999,
    border: `1px solid ${atMax ? 'rgba(34, 197, 94, 0.55)' : 'rgba(245, 158, 11, 0.55)'}`,
    background: atMax ? 'rgba(34, 197, 94, 0.14)' : 'rgba(245, 158, 11, 0.14)',
    color: atMax ? '#4ade80' : '#fbbf24',
    fontSize: 11,
    fontWeight: 600,
    lineHeight: 1.35,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
  };
}
