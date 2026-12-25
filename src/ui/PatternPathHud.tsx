import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FlipHorizontal2 } from 'lucide-react';
import { useKernelStore } from '../kernel/client';
import { pathPolylineLength } from '../kernel/pattern';
import { usePatternPathStore, type PatternPathPickStep } from '../solid/patternPathSession';
import { bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudCheckbox,
  HudField,
  HudPair,
  HudQtyStepper,
  HudSection,
  HudSegmented,
  HudStepBadge,
  HudSteps,
  HudTabs,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  hudStepTextStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudAccent, hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { LengthUnitLabel } from './UnitLabel';

const PATTERN_PATH_TYPE_TABS = [
  { id: 'bodies', label: 'Bodies', title: 'Pattern whole bodies along path' },
  { id: 'faces', label: 'Faces', title: 'Pattern selected faces along path' },
] as const;

export function PatternPathHud() {
  const active = usePatternPathStore((s) => s.active);
  const type = usePatternPathStore((s) => s.type);
  const pick = usePatternPathStore((s) => s.pick);
  const operation = usePatternPathStore((s) => s.operation);
  const bodyIds = usePatternPathStore((s) => s.bodyIds);
  const faces = usePatternPathStore((s) => s.faces);
  const path = usePatternPathStore((s) => s.path);
  const tangentChain = usePatternPathStore((s) => s.tangentChain);
  const count = usePatternPathStore((s) => s.count);
  const distance = usePatternPathStore((s) => s.distance);
  const spacingType = usePatternPathStore((s) => s.spacingType);
  const directionType = usePatternPathStore((s) => s.directionType);
  const orientation = usePatternPathStore((s) => s.orientation);
  const startPoint = usePatternPathStore((s) => s.startPoint);
  const flip = usePatternPathStore((s) => s.flip);
  const error = usePatternPathStore((s) => s.error);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));

  const setType = usePatternPathStore((s) => s.setType);
  const setPick = usePatternPathStore((s) => s.setPick);
  const setOperation = usePatternPathStore((s) => s.setOperation);
  const clearBodies = usePatternPathStore((s) => s.clearBodies);
  const clearFaces = usePatternPathStore((s) => s.clearFaces);
  const clearPath = usePatternPathStore((s) => s.clearPath);
  const setTangentChain = usePatternPathStore((s) => s.setTangentChain);
  const setCount = usePatternPathStore((s) => s.setCount);
  const setDistance = usePatternPathStore((s) => s.setDistance);
  const setSpacingType = usePatternPathStore((s) => s.setSpacingType);
  const setDirectionType = usePatternPathStore((s) => s.setDirectionType);
  const setOrientation = usePatternPathStore((s) => s.setOrientation);
  const setStartPoint = usePatternPathStore((s) => s.setStartPoint);
  const toggleFlip = usePatternPathStore((s) => s.toggleFlip);
  const commit = usePatternPathStore((s) => s.commit);
  const close = usePatternPathStore((s) => s.close);

  const [hotField, setHotField] = useState<'count' | 'distance' | 'start' | null>(null);
  const distanceRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!active) return;
    return bindDraggedInput('solid-pattern-path-distance', () => distanceRef.current);
  }, [active]);

  const pathLabel = useMemo(() => {
    if (!path) return 'Pick path';
    const len = Math.round(pathPolylineLength(path.points, Boolean(path.closed)) * 10) / 10;
    const kindLabel =
      path.kind === 'sketch'
        ? path.itemIds && path.itemIds.length > 1
          ? `Sketch (${path.itemIds.length})`
          : 'Sketch'
        : path.edgeNames && path.edgeNames.length > 1
          ? `Edges (${path.edgeNames.length})`
          : 'Edge';
    return `${kindLabel} · ${len}mm`;
  }, [path]);

  if (!active) return null;

  const shownError = error || previewError;

  return (
    <ToolHudShell
      category="solid"
      toolId="patternPath3d"
      title="Path Pattern"
      phoneHeaderSlot={
        <HudTabs
          ariaLabel="Pattern object type"
          activeId={type}
          onChange={(id) => setType(id as 'bodies' | 'faces')}
          tabs={PATTERN_PATH_TYPE_TABS}
        />
      }
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel pattern along path"
      error={shownError}
    >
      <PatternPathHudBody
        type={type}
        pick={pick}
        operation={operation}
        bodyCount={bodyIds.length}
        faceCount={faces.length}
        pathSelected={Boolean(path && path.points.length >= 2)}
        pathLabel={pathLabel}
        tangentChain={tangentChain}
        count={count}
        distance={distance}
        spacingType={spacingType}
        directionType={directionType}
        orientation={orientation}
        startPoint={startPoint}
        flip={flip}
        hotField={hotField}
        distanceRef={distanceRef}
        setHotField={setHotField}
        setType={setType}
        setPick={setPick}
        setOperation={setOperation}
        clearBodies={clearBodies}
        clearFaces={clearFaces}
        clearPath={clearPath}
        setTangentChain={setTangentChain}
        setCount={setCount}
        setDistance={setDistance}
        setSpacingType={setSpacingType}
        setDirectionType={setDirectionType}
        setOrientation={setOrientation}
        setStartPoint={setStartPoint}
        toggleFlip={toggleFlip}
      />
    </ToolHudShell>
  );
}

function PatternPathHudBody({
  type,
  pick,
  operation,
  bodyCount,
  faceCount,
  pathSelected,
  pathLabel,
  tangentChain,
  count,
  distance,
  spacingType,
  directionType,
  orientation,
  startPoint,
  flip,
  hotField,
  distanceRef,
  setHotField,
  setType,
  setPick,
  setOperation,
  clearBodies,
  clearFaces,
  clearPath,
  setTangentChain,
  setCount,
  setDistance,
  setSpacingType,
  setDirectionType,
  setOrientation,
  setStartPoint,
  toggleFlip,
}: {
  type: 'bodies' | 'faces';
  pick: PatternPathPickStep;
  operation: 'join' | 'newBody';
  bodyCount: number;
  faceCount: number;
  pathSelected: boolean;
  pathLabel: string;
  tangentChain: boolean;
  count: string;
  distance: string;
  spacingType: 'extent' | 'spacing';
  directionType: 'oneSide' | 'symmetric';
  orientation: 'identical' | 'keepOrientation' | 'pathDirection';
  startPoint: number;
  flip: boolean;
  hotField: 'count' | 'distance' | 'start' | null;
  distanceRef: React.RefObject<HTMLInputElement | null>;
  setHotField: (f: 'count' | 'distance' | 'start' | null) => void;
  setType: (t: 'bodies' | 'faces') => void;
  setPick: (p: PatternPathPickStep) => void;
  setOperation: (o: 'join' | 'newBody') => void;
  clearBodies: () => void;
  clearFaces: () => void;
  clearPath: () => void;
  setTangentChain: (c: boolean) => void;
  setCount: (v: string) => void;
  setDistance: (v: string) => void;
  setSpacingType: (v: 'extent' | 'spacing') => void;
  setDirectionType: (v: 'oneSide' | 'symmetric') => void;
  setOrientation: (v: 'identical' | 'keepOrientation' | 'pathDirection') => void;
  setStartPoint: (v: number) => void;
  toggleFlip: () => void;
}) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const accent = hudAccent('solid');
  const distDisplay = distance.replace(/mm$/i, '').trim();

  const objectCount = type === 'bodies' ? bodyCount : faceCount;
  const objectLabel =
    type === 'bodies'
      ? objectCount > 0
        ? `Bodies (${objectCount})`
        : 'Select bodies'
      : objectCount > 0
        ? `Faces (${objectCount})`
        : 'Select faces';
  const clearObjects = type === 'bodies' ? clearBodies : clearFaces;
  const canCommit = objectCount > 0 && pathSelected;

  const stepsRow = (
    <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
      <HudSteps ariaLabel="Path pattern selection step">
        <span
          data-step-state={objectCount > 0 ? 'done' : pick === 'objects' ? 'active' : 'missing'}
          style={hudStepSegmentStateStyle('solid', pick === 'objects', objectCount > 0, false, isVertical)}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPick('objects')}
            aria-pressed={pick === 'objects'}
            aria-required={objectCount === 0 ? true : undefined}
            style={hudStepHitStateBtnStyle('solid', pick === 'objects', objectCount > 0)}
            title={
              objectCount > 0
                ? `Step 1 complete (${objectCount} selected) — click to add/change`
                : `Required — Step 1: Select ${type} to pattern`
            }
          >
            <HudStepBadge step={1} active={pick === 'objects'} done={objectCount > 0} />
            <span style={hudStepTextStyle}>{objectLabel}</span>
          </button>
          {objectCount > 0 && (
            <button
              type="button"
              aria-label={`Clear selected ${type}`}
              title={`Clear selected ${type}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                clearObjects();
              }}
              style={clearBtnStyle}
            >
              ×
            </button>
          )}
        </span>

        <span
          data-step-state={pathSelected ? 'done' : pick === 'path' ? 'active' : 'missing'}
          style={hudStepSegmentStateStyle('solid', pick === 'path', pathSelected, true, isVertical)}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPick('path')}
            aria-pressed={pick === 'path'}
            aria-required={!pathSelected ? true : undefined}
            style={hudStepHitStateBtnStyle('solid', pick === 'path', pathSelected)}
            title={
              pathSelected
                ? 'Step 2 complete — click to change path'
                : 'Required — Step 2: Select a sketch curve or 3D edge path'
            }
          >
            <HudStepBadge step={2} active={pick === 'path'} done={pathSelected} />
            <span style={hudStepTextStyle}>{pathLabel}</span>
          </button>
          {pathSelected && (
            <button
              type="button"
              aria-label="Clear path"
              title="Clear path"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                clearPath();
              }}
              style={clearBtnStyle}
            >
              ×
            </button>
          )}
        </span>
      </HudSteps>
    </div>
  );

  const commitTitle = canCommit
    ? 'Apply pattern along path (Enter)'
    : objectCount === 0 && !pathSelected
      ? `Select ${type} and a path first`
      : objectCount === 0
        ? `Select ${type} to pattern first`
        : 'Select a path first';

  return (
    <>
      {!isPhoneHorizontal && (
        <HudTabs
          ariaLabel="Pattern object type"
          activeId={type}
          onChange={(id) => setType(id as 'bodies' | 'faces')}
          tabs={PATTERN_PATH_TYPE_TABS}
        />
      )}

      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {stepsRow}
        </div>
      ) : (
        stepsRow
      )}

      <HudCheckbox
        checked={tangentChain}
        onChange={setTangentChain}
        label="Tangent Chain"
        title="Automatically follow smooth tangent-connected curves and edges (stops at sharp corners; uncheck to pick one segment at a time)"
      />

      <HudSection title="Distribution" divided={isVertical}>
        <HudField label="Count">
          <HudQtyStepper
            value={count}
            min={2}
            max={100}
            ariaLabel="Pattern count"
            title="Number of instances along the path"
            onChange={setCount}
          />
        </HudField>

        <HudField label={spacingType === 'extent' ? 'Distance' : 'Spacing'}>
          <HudPair gap={5} fullWidthInVertical>
            <label
              style={{ ...adaptiveFieldBoxStyle('solid', hotField === 'distance', layout), flex: 1, minWidth: 0 }}
            >
              <VariableOfferInput
                ref={distanceRef}
                value={distDisplay}
                placeholder="0"
                aria-label="Pattern distance along path"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHotField('distance')}
                onBlur={() => setHotField(null)}
                onChange={(e) => setDistance(e.target.value)}
                style={adaptiveInputStyle(layout, 54, distDisplay)}
              />
              <LengthUnitLabel style={hudUnitStyle} />
            </label>
            <button
              type="button"
              aria-pressed={flip}
              aria-label="Reverse direction along path"
              title="Reverse direction along path"
              onMouseDown={(e) => e.preventDefault()}
              onClick={toggleFlip}
              style={{
                height: isVertical ? 30 : 26,
                width: isVertical ? 30 : 26,
                boxSizing: 'border-box',
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 6,
                border: `1px solid ${flip ? accent : cssVar('border')}`,
                background: flip
                  ? `color-mix(in srgb, ${accent} 18%, transparent)`
                  : cssVar('section-bg'),
                color: flip ? accent : cssVar('text-muted'),
                cursor: 'pointer',
              }}
            >
              <FlipHorizontal2 size={14} />
            </button>
          </HudPair>
        </HudField>

        <HudSegmented connected ariaLabel="Distribution mode">
          <button
            type="button"
            aria-pressed={spacingType === 'extent'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSpacingType('extent')}
            style={adaptiveModeBtnStyle('solid', spacingType === 'extent', layout, { height: 26 })}
          >
            Extent
          </button>
          <button
            type="button"
            aria-pressed={spacingType === 'spacing'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSpacingType('spacing')}
            style={adaptiveModeBtnStyle('solid', spacingType === 'spacing', layout, { height: 26 })}
          >
            Spacing
          </button>
        </HudSegmented>

        <HudSegmented connected ariaLabel="Direction mode">
          <button
            type="button"
            aria-pressed={directionType === 'oneSide'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setDirectionType('oneSide')}
            style={adaptiveModeBtnStyle('solid', directionType === 'oneSide', layout, { height: 26 })}
          >
            One Side
          </button>
          <button
            type="button"
            aria-pressed={directionType === 'symmetric'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setDirectionType('symmetric')}
            style={adaptiveModeBtnStyle('solid', directionType === 'symmetric', layout, { height: 26 })}
          >
            Symmetric
          </button>
        </HudSegmented>

        <HudField label="Start">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              width: isVertical ? '100%' : 120,
            }}
          >
            <input
              type="range"
              min={0}
              max={1}
              step={0.005}
              value={startPoint}
              aria-label="Start point along path"
              onChange={(e) => setStartPoint(Number(e.target.value))}
              style={{ flex: 1, accentColor: accent, cursor: 'pointer' }}
            />
            <span
              style={{
                fontSize: 11,
                color: cssVar('text-muted'),
                minWidth: 32,
                textAlign: 'right',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {Math.round(startPoint * 100)}%
            </span>
          </div>
        </HudField>
      </HudSection>

      <HudSection title="Align">
        <HudSegmented connected ariaLabel="Alignment mode">
          <button
            type="button"
            aria-pressed={orientation === 'pathDirection'}
            title="Rotate copies to follow the path direction"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('pathDirection')}
            style={adaptiveModeBtnStyle('solid', orientation === 'pathDirection', layout, { height: 26 })}
          >
            Path
          </button>
          <button
            type="button"
            aria-pressed={orientation === 'keepOrientation'}
            title="Follow path offset without rotating the copies"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('keepOrientation')}
            style={adaptiveModeBtnStyle('solid', orientation === 'keepOrientation', layout, { height: 26 })}
          >
            Keep
          </button>
          <button
            type="button"
            aria-pressed={orientation === 'identical'}
            title="Pure translation along path (Fusion-style Identical)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('identical')}
            style={adaptiveModeBtnStyle('solid', orientation === 'identical', layout, { height: 26 })}
          >
            Fixed
          </button>
        </HudSegmented>
      </HudSection>

      <HudSection title="Operation">
        <HudSegmented connected ariaLabel="Pattern operation">
          <button
            type="button"
            aria-pressed={operation === 'newBody'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOperation('newBody')}
            style={adaptiveModeBtnStyle('solid', operation === 'newBody', layout, { height: 26 })}
          >
            New Body
          </button>
          <button
            type="button"
            aria-pressed={operation === 'join'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOperation('join')}
            style={adaptiveModeBtnStyle('solid', operation === 'join', layout, { height: 26 })}
          >
            Join
          </button>
        </HudSegmented>
      </HudSection>

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit}
          style={{ ...hudCommitBtnStyle('solid', !canCommit), height: 26, padding: '0 11px' }}
          title={commitTitle}
        >
          OK
        </button>
      </HudActions>
    </>
  );
}

const clearBtnStyle: React.CSSProperties = {
  marginLeft: 6,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  opacity: 0.7,
  font: 'inherit',
  fontSize: 14,
  lineHeight: 1,
  padding: 0,
  cursor: 'pointer',
  flexShrink: 0,
};
