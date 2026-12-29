import { useEffect, useMemo, useRef, useState } from 'react';
import { FlipHorizontal2 } from 'lucide-react';
import { activateTool } from '../session/toolCoordinator';
import { pathLength2d } from '../sketch/patternPath';
import { useSketchPatternPathStore } from '../sketch/patternPathSession';
import { formatSketchMm } from '../sketch/snaps';
import { bindDraggedInput } from './dragInput';
import {
  QuickConstructionLineButton,
  launchQuickConstructionLine,
  resolveSketchLineEndpoints,
} from './QuickConstructionLineButton';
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

export function SketchPatternPathHud() {
  const active = useSketchPatternPathStore((s) => s.active);
  const pick = useSketchPatternPathStore((s) => s.pick);
  const objectIds = useSketchPatternPathStore((s) => s.objectIds);
  const solidEdges = useSketchPatternPathStore((s) => s.solidEdges);
  const path = useSketchPatternPathStore((s) => s.path);
  const tangentChain = useSketchPatternPathStore((s) => s.tangentChain);
  const count = useSketchPatternPathStore((s) => s.count);
  const distance = useSketchPatternPathStore((s) => s.distance);
  const spacingType = useSketchPatternPathStore((s) => s.spacingType);
  const directionType = useSketchPatternPathStore((s) => s.directionType);
  const orientation = useSketchPatternPathStore((s) => s.orientation);
  const startPoint = useSketchPatternPathStore((s) => s.startPoint);
  const flip = useSketchPatternPathStore((s) => s.flip);
  const error = useSketchPatternPathStore((s) => s.error);

  const setPick = useSketchPatternPathStore((s) => s.setPick);
  const clearObjects = useSketchPatternPathStore((s) => s.clearObjects);
  const clearPath = useSketchPatternPathStore((s) => s.clearPath);
  const setTangentChain = useSketchPatternPathStore((s) => s.setTangentChain);
  const setCount = useSketchPatternPathStore((s) => s.setCount);
  const setDistance = useSketchPatternPathStore((s) => s.setDistance);
  const setSpacingType = useSketchPatternPathStore((s) => s.setSpacingType);
  const setDirectionType = useSketchPatternPathStore((s) => s.setDirectionType);
  const setOrientation = useSketchPatternPathStore((s) => s.setOrientation);
  const setStartPoint = useSketchPatternPathStore((s) => s.setStartPoint);
  const toggleFlip = useSketchPatternPathStore((s) => s.toggleFlip);
  const commit = useSketchPatternPathStore((s) => s.commit);
  const close = useSketchPatternPathStore((s) => s.close);

  const [hotField, setHotField] = useState<'distance' | null>(null);
  const distanceRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!active) return;
    return bindDraggedInput('sketch-pattern-path-distance', () => distanceRef.current);
  }, [active]);

  const pathLabel = useMemo(() => {
    if (!path) return 'Select path';
    const len = Math.round(pathLength2d(path.points, Boolean(path.closed)) * 10) / 10;
    const kindLabel =
      path.sourceKind === 'edge'
        ? path.edgeNames && path.edgeNames.length > 1
          ? `Edge chain (${path.edgeNames.length})`
          : 'Body edge'
        : path.itemIds && path.itemIds.length > 1
          ? `Sketch chain (${path.itemIds.length})`
          : 'Sketch curve';
    return `${kindLabel} · ${len} mm`;
  }, [path]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="sketch"
      toolId="patternPath"
      title="Pattern Along Path"
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel sketch pattern along path"
      error={error}
    >
      <SketchPatternPathHudBody
        pick={pick}
        objectCount={objectIds.length + solidEdges.length}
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
        setPick={setPick}
        clearObjects={clearObjects}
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

function SketchPatternPathHudBody({
  pick,
  objectCount,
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
  setPick,
  clearObjects,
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
  pick: 'objects' | 'path';
  objectCount: number;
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
  hotField: 'distance' | null;
  distanceRef: React.RefObject<HTMLInputElement | null>;
  setHotField: (f: 'distance' | null) => void;
  setPick: (p: 'objects' | 'path') => void;
  clearObjects: () => void;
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

  const renderPickPill = (
    active: boolean,
    filled: boolean,
    label: string,
    onClick: () => void,
    onClear?: () => void,
    clearTitle?: string,
  ) => (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        width: isVertical ? '100%' : 'auto',
        height: 28,
        borderRadius: 6,
        border: `1px solid ${active ? cssVar('palette-sketch') : cssVar('border')}`,
        background: active ? cssVar('palette-sketch-soft') : cssVar('input-bg'),
        overflow: 'hidden',
        boxSizing: 'border-box',
      }}
    >
      <button
        type="button"
        aria-pressed={active}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
        style={{
          flex: isVertical ? 1 : undefined,
          height: '100%',
          padding: '0 8px',
          border: 'none',
          background: 'transparent',
          color: filled ? cssVar('text') : cssVar('text-muted'),
          fontSize: 11.5,
          fontWeight: active ? 600 : 500,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          textAlign: isVertical ? 'left' : 'center',
        }}
      >
        {label}
      </button>
      {onClear ? (
        <button
          type="button"
          aria-label={clearTitle ?? 'Clear'}
          title={clearTitle ?? 'Clear'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onClear();
          }}
          style={clearBtnStyle}
        >
          ×
        </button>
      ) : null}
    </div>
  );

  return (
    <>
      <HudField label="Objects" hideLabelInHorizontal>
        {renderPickPill(
          pick === 'objects',
          objectCount > 0,
          objectCount > 0 ? `Objects (${objectCount})` : 'Select objects',
          () => setPick('objects'),
          objectCount > 0 ? clearObjects : undefined,
          'Clear selected objects',
        )}
      </HudField>

      <HudField label="Path" hideLabelInHorizontal>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {renderPickPill(
            pick === 'path',
            pathSelected,
            pathLabel,
            () => setPick('path'),
            pathSelected ? clearPath : undefined,
            'Clear path',
          )}
          <QuickConstructionLineButton
            toolLabel="Pattern Along Path"
            onLaunch={() => {
              const snap = useSketchPatternPathStore.getState();
              const saved = {
                sketchId: snap.sketchId,
                editingPatternId: snap.editingPatternId,
                objectIds: [...snap.objectIds],
                solidEdges: [...snap.solidEdges],
                path: snap.path,
                pathChunks: [...snap.pathChunks],
                tangentChain: snap.tangentChain,
                count: snap.count,
                distance: snap.distance,
                spacingType: snap.spacingType,
                directionType: snap.directionType,
                orientation: snap.orientation,
                startPoint: snap.startPoint,
                flip: snap.flip,
              };
              useSketchPatternPathStore.setState({ active: false });
              launchQuickConstructionLine('Pattern Along Path', (lineId) => {
                activateTool('patternPath', 'Draw');
                const ends = resolveSketchLineEndpoints(saved.sketchId, lineId);
                if (ends && lineId && saved.sketchId) {
                  const nextPath = {
                    points: [ends.start, ends.end] as [number, number][],
                    sourceKind: 'sketch' as const,
                    sketchId: saved.sketchId,
                    itemIds: [lineId],
                  };
                  const len = Math.hypot(ends.end[0] - ends.start[0], ends.end[1] - ends.start[1]);
                  useSketchPatternPathStore.setState({
                    ...saved,
                    active: true,
                    pick: 'path',
                    path: nextPath,
                    pathChunks: [nextPath],
                    distance: formatSketchMm(len),
                    error: null,
                  });
                } else {
                  useSketchPatternPathStore.setState({
                    ...saved,
                    active: true,
                    pick: 'path',
                    error: null,
                  });
                }
              });
            }}
          />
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
          ariaLabel="Sketch pattern count"
          title="Number of instances along the path"
          onChange={setCount}
        />
      </HudField>

      <HudField label={spacingType === 'extent' ? 'Distance' : 'Spacing'}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, width: isVertical ? '100%' : 'auto' }}>
          <label style={adaptiveFieldBoxStyle('sketch', hotField === 'distance', layout)}>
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
              border: `1px solid ${flip ? cssVar('palette-sketch') : cssVar('border')}`,
              background: flip ? cssVar('palette-sketch-soft') : cssVar('input-bg'),
              color: flip ? cssVar('palette-sketch') : cssVar('text-muted'),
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
            style={adaptiveModeBtnStyle('sketch', spacingType === 'extent', layout)}
          >
            Extent
          </button>
          <button
            type="button"
            aria-pressed={spacingType === 'spacing'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSpacingType('spacing')}
            style={adaptiveModeBtnStyle('sketch', spacingType === 'spacing', layout)}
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
            style={adaptiveModeBtnStyle('sketch', directionType === 'oneSide', layout)}
          >
            One Side
          </button>
          <button
            type="button"
            aria-pressed={directionType === 'symmetric'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setDirectionType('symmetric')}
            style={adaptiveModeBtnStyle('sketch', directionType === 'symmetric', layout)}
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
            style={adaptiveModeBtnStyle('sketch', orientation === 'pathDirection', layout)}
          >
            Path
          </button>
          <button
            type="button"
            aria-pressed={orientation === 'keepOrientation'}
            title="Follow path offset without rotating the copies"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('keepOrientation')}
            style={adaptiveModeBtnStyle('sketch', orientation === 'keepOrientation', layout)}
          >
            Keep
          </button>
          <button
            type="button"
            aria-pressed={orientation === 'identical'}
            title="Pure translation along path"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('identical')}
            style={adaptiveModeBtnStyle('sketch', orientation === 'identical', layout)}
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
            style={{ flex: 1, accentColor: cssVar('palette-sketch'), cursor: 'pointer' }}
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

      <HudActions>
        <button
          type="submit"
          style={hudCommitBtnStyle('sketch')}
          title="Apply sketch pattern along path (Enter)"
        >
          Apply
        </button>
      </HudActions>
    </>
  );
}
