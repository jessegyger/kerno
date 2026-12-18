import { useEffect, useMemo, useRef, useState } from 'react';
import { FlipHorizontal2 } from 'lucide-react';
import { useKernelStore } from '../kernel/client';
import { pathPolylineLength } from '../kernel/pattern';
import { usePatternPathStore, type PatternPathPickStep } from '../solid/patternPathSession';
import { bindDraggedInput } from './dragInput';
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
import { LengthUnitLabel } from './UnitLabel';

const qtyBtnStyle: React.CSSProperties = {
  width: 26,
  height: '100%',
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  cursor: 'pointer',
  fontSize: 14,
  lineHeight: 1,
  padding: 0,
  flexShrink: 0,
};

function QtyStepper({
  value,
  min = 2,
  max = 100,
  ariaLabel,
  title,
  onChange,
}: {
  value: string;
  min?: number;
  max?: number;
  ariaLabel: string;
  title: string;
  onChange: (next: string) => void;
}) {
  const num = Number(value);
  const current = Number.isFinite(num) ? Math.round(num) : min;
  const step = (delta: number) => {
    const next = Math.max(min, Math.min(max, current + delta));
    onChange(String(next));
  };
  return (
    <div
      title={title}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        borderRadius: 6,
        border: `1px solid ${cssVar('border')}`,
        background: cssVar('input-bg'),
        overflow: 'hidden',
        height: 28,
        minWidth: 92,
      }}
    >
      <button
        type="button"
        aria-label={`Decrease ${ariaLabel}`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => step(-1)}
        style={qtyBtnStyle}
      >
        −
      </button>
      <input
        type="text"
        inputMode="numeric"
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          flex: 1,
          minWidth: 36,
          width: 38,
          textAlign: 'center',
          border: 'none',
          outline: 'none',
          background: 'transparent',
          color: cssVar('text'),
          fontSize: 12,
          fontVariantNumeric: 'tabular-nums',
          padding: '0 2px',
        }}
      />
      <button
        type="button"
        aria-label={`Increase ${ariaLabel}`}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => step(1)}
        style={qtyBtnStyle}
      >
        +
      </button>
    </div>
  );
}

const clearBtnStyle: React.CSSProperties = {
  width: 20,
  height: 20,
  padding: 0,
  marginRight: 3,
  border: 'none',
  borderRadius: 4,
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 13,
  lineHeight: 1,
  cursor: 'pointer',
  flexShrink: 0,
};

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
    if (!path) return 'Select path';
    const len = Math.round(pathPolylineLength(path.points, Boolean(path.closed)) * 10) / 10;
    const kindLabel =
      path.kind === 'sketch'
        ? path.itemIds && path.itemIds.length > 1
          ? `Sketch chain (${path.itemIds.length})`
          : 'Sketch curve'
        : path.edgeNames && path.edgeNames.length > 1
          ? `Edge chain (${path.edgeNames.length})`
          : 'Solid edge';
    return `${kindLabel} · ${len} mm`;
  }, [path]);

  if (!active) return null;

  const shownError = error || previewError;

  return (
    <ToolHudShell
      category="solid"
      toolId="patternPath3d"
      title="Pattern Along Path"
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
        pathSelected={Boolean(path)}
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
  const distDisplay = distance.replace(/mm$/i, '').trim();

  const renderTypeButton = (
    tabType: 'bodies' | 'faces',
    label: string,
    selectedCount: number,
    onClear: () => void,
  ) => {
    const activeTab = type === tabType;
    const pickingObjects = activeTab && pick === 'objects';
    const baseStyle = adaptiveModeBtnStyle('solid', activeTab, layout, { height: 26 });
    return (
      <div
        style={{
          ...baseStyle,
          padding: 0,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          boxShadow: pickingObjects ? `inset 0 0 0 1px ${cssVar('palette-solid')}` : undefined,
        }}
      >
        <button
          type="button"
          aria-pressed={activeTab}
          title={`Select ${label.toLowerCase()} to pattern`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (type !== tabType) setType(tabType);
            else setPick('objects');
          }}
          style={{
            flex: 1,
            height: '100%',
            padding: selectedCount > 0 && activeTab ? '0 2px 0 8px' : '0 8px',
            border: 'none',
            background: 'transparent',
            color: 'inherit',
            font: 'inherit',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          {selectedCount > 0 ? `${label} (${selectedCount})` : label}
        </button>
        {selectedCount > 0 && activeTab ? (
          <button
            type="button"
            aria-label={`Clear selected ${label.toLowerCase()}`}
            title={`Clear selected ${label.toLowerCase()}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onClear();
            }}
            style={{
              width: 18,
              height: '100%',
              padding: 0,
              marginRight: 2,
              border: 'none',
              background: 'transparent',
              color: 'inherit',
              opacity: 0.75,
              fontSize: 13,
              lineHeight: 1,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            ×
          </button>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <HudSegmented ariaLabel="Pattern object type">
        {renderTypeButton('bodies', 'Bodies', bodyCount, clearBodies)}
        {renderTypeButton('faces', 'Faces', faceCount, clearFaces)}
      </HudSegmented>

      <HudField label="Path" hideLabelInHorizontal>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            width: isVertical ? '100%' : 'auto',
            height: 28,
            borderRadius: 6,
            border: `1px solid ${pick === 'path' ? cssVar('palette-solid') : cssVar('border')}`,
            background: pick === 'path' ? cssVar('palette-solid-soft') : cssVar('input-bg'),
            overflow: 'hidden',
            boxSizing: 'border-box',
          }}
        >
          <button
            type="button"
            aria-pressed={pick === 'path'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPick('path')}
            style={{
              flex: isVertical ? 1 : undefined,
              height: '100%',
              padding: '0 8px',
              border: 'none',
              background: 'transparent',
              color: pathSelected ? cssVar('text') : cssVar('text-muted'),
              fontSize: 11.5,
              fontWeight: pick === 'path' ? 600 : 500,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              textAlign: isVertical ? 'left' : 'center',
            }}
          >
            {pathLabel}
          </button>
          {pathSelected ? (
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
          ) : null}
        </div>
      </HudField>

      <HudField label="Chain" hideLabelInHorizontal>
        <label
          title="Automatically follow smooth tangent-connected curves and edges (stops at sharp corners; uncheck to pick one segment at a time)"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 24,
            padding: '0 6px',
            borderRadius: 5,
            cursor: 'pointer',
            fontSize: 11.5,
            color: cssVar('text'),
            userSelect: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          <input
            type="checkbox"
            checked={tangentChain}
            onChange={(e) => setTangentChain(e.target.checked)}
            style={{ margin: 0, cursor: 'pointer', accentColor: cssVar('accent') }}
          />
          <span>Tangent Chain</span>
        </label>
      </HudField>

      <HudField label="Count">
        <QtyStepper
          value={count}
          min={2}
          max={100}
          ariaLabel="Pattern count"
          title="Number of instances along the path"
          onChange={setCount}
        />
      </HudField>

      <HudField label={spacingType === 'extent' ? 'Distance' : 'Spacing'}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, width: layout === 'vertical' ? '100%' : 'auto' }}>
          <label style={adaptiveFieldBoxStyle('solid', hotField === 'distance', layout)}>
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
            title="Reverse direction along path"
            onMouseDown={(e) => e.preventDefault()}
            onClick={toggleFlip}
            style={{
              height: 28,
              width: 28,
              flex: 'none',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 6,
              border: `1px solid ${flip ? cssVar('palette-solid') : cssVar('border')}`,
              background: flip ? cssVar('palette-solid-soft') : cssVar('input-bg'),
              color: flip ? cssVar('palette-solid') : cssVar('text-muted'),
              cursor: 'pointer',
            }}
          >
            <FlipHorizontal2 size={14} />
          </button>
        </div>
      </HudField>

      <HudField label="Distribution" hideLabelInHorizontal>
        <HudSegmented ariaLabel="Distribution mode">
          <button
            type="button"
            aria-pressed={spacingType === 'extent'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSpacingType('extent')}
            style={adaptiveModeBtnStyle('solid', spacingType === 'extent', layout)}
          >
            Extent
          </button>
          <button
            type="button"
            aria-pressed={spacingType === 'spacing'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSpacingType('spacing')}
            style={adaptiveModeBtnStyle('solid', spacingType === 'spacing', layout)}
          >
            Spacing
          </button>
        </HudSegmented>
      </HudField>

      <HudField label="Direction" hideLabelInHorizontal>
        <HudSegmented ariaLabel="Direction mode">
          <button
            type="button"
            aria-pressed={directionType === 'oneSide'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setDirectionType('oneSide')}
            style={adaptiveModeBtnStyle('solid', directionType === 'oneSide', layout)}
          >
            One Side
          </button>
          <button
            type="button"
            aria-pressed={directionType === 'symmetric'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setDirectionType('symmetric')}
            style={adaptiveModeBtnStyle('solid', directionType === 'symmetric', layout)}
          >
            Symmetric
          </button>
        </HudSegmented>
      </HudField>

      <HudField label="Align" hideLabelInHorizontal>
        <HudSegmented ariaLabel="Alignment mode">
          <button
            type="button"
            aria-pressed={orientation === 'pathDirection'}
            title="Rotate copies to follow the path direction"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('pathDirection')}
            style={adaptiveModeBtnStyle('solid', orientation === 'pathDirection', layout)}
          >
            Path
          </button>
          <button
            type="button"
            aria-pressed={orientation === 'keepOrientation'}
            title="Follow path offset without rotating the copies"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('keepOrientation')}
            style={adaptiveModeBtnStyle('solid', orientation === 'keepOrientation', layout)}
          >
            Keep
          </button>
          <button
            type="button"
            aria-pressed={orientation === 'identical'}
            title="Pure translation along path (Fusion-style Identical)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('identical')}
            style={adaptiveModeBtnStyle('solid', orientation === 'identical', layout)}
          >
            Fixed
          </button>
        </HudSegmented>
      </HudField>

      <HudField label="Start">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            width: layout === 'vertical' ? '100%' : 120,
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
            style={{ flex: 1, accentColor: cssVar('palette-solid'), cursor: 'pointer' }}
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

      <HudField label="Operation" hideLabelInHorizontal>
        <HudSegmented ariaLabel="Pattern operation">
          <button
            type="button"
            aria-pressed={operation === 'newBody'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOperation('newBody')}
            style={adaptiveModeBtnStyle('solid', operation === 'newBody', layout)}
          >
            New Body
          </button>
          <button
            type="button"
            aria-pressed={operation === 'join'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOperation('join')}
            style={adaptiveModeBtnStyle('solid', operation === 'join', layout)}
          >
            Join
          </button>
        </HudSegmented>
      </HudField>

      <HudActions>
        <button
          type="submit"
          style={hudCommitBtnStyle('solid')}
          title="Apply pattern along path (Enter)"
        >
          Apply
        </button>
      </HudActions>
    </>
  );
}
