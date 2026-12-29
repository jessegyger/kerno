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
import { useT } from '../i18n';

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
  const t = useT();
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
        aria-label={t('hudB.sketchPatternPath.decrease', { label: ariaLabel })}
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
        aria-label={t('hudB.sketchPatternPath.increase', { label: ariaLabel })}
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
  const t = useT();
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
    if (!path) return t('hudB.sketchPatternPath.selectPath');
    const len = Math.round(pathLength2d(path.points, Boolean(path.closed)) * 10) / 10;
    const kindLabel =
      path.sourceKind === 'edge'
        ? path.edgeNames && path.edgeNames.length > 1
          ? t('hudB.sketchPatternPath.edgeChainCount', { count: path.edgeNames.length })
          : t('hudB.sketchPatternPath.bodyEdge')
        : path.itemIds && path.itemIds.length > 1
          ? t('hudB.sketchPatternPath.sketchChainCount', { count: path.itemIds.length })
          : t('hudB.sketchPatternPath.sketchCurve');
    return `${kindLabel} · ${len} mm`;
  }, [path, t]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="sketch"
      toolId="patternPath"
      title={t('hudB.sketchPatternPath.title')}
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hudB.sketchPatternPath.cancel')}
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
  const t = useT();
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
          aria-label={clearTitle ?? t('hudB.sketchPatternPath.clear')}
          title={clearTitle ?? t('hudB.sketchPatternPath.clear')}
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
      <HudField label={t('hudB.pattern.objects')} hideLabelInHorizontal>
        {renderPickPill(
          pick === 'objects',
          objectCount > 0,
          objectCount > 0 ? t('hudB.pattern.objectsCount', { count: objectCount }) : t('hudB.pattern.selectObjects'),
          () => setPick('objects'),
          objectCount > 0 ? clearObjects : undefined,
          t('hudB.pattern.clearSelectedObjects'),
        )}
      </HudField>

      <HudField label={t('hudB.pattern.path')} hideLabelInHorizontal>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {renderPickPill(
            pick === 'path',
            pathSelected,
            pathLabel,
            () => setPick('path'),
            pathSelected ? clearPath : undefined,
            t('hudB.patternPath.clearPath'),
          )}
          <QuickConstructionLineButton
            toolLabel={t('hudB.sketchPatternPath.title')}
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
              launchQuickConstructionLine(t('hudB.sketchPatternPath.title'), (lineId) => {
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

      <HudField label={t('hudB.sketchPatternPath.chain')} hideLabelInHorizontal>
        <label
          title={t('hudB.pattern.tangentChainTip')}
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
          <span>{t('hudB.pattern.tangentChain')}</span>
        </label>
      </HudField>

      <HudField label={t('hudB.pattern.count')}>
        <QtyStepper
          value={count}
          min={2}
          max={100}
          ariaLabel={t('hudB.sketchPatternPath.countAria')}
          title={t('hudB.pattern.countTip')}
          onChange={setCount}
        />
      </HudField>

      <HudField label={spacingType === 'extent' ? t('hudB.pattern.distance') : t('hudB.pattern.spacing')}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, width: isVertical ? '100%' : 'auto' }}>
          <label style={adaptiveFieldBoxStyle('sketch', hotField === 'distance', layout)}>
            <VariableOfferInput
              ref={distanceRef}
              value={distDisplay}
              placeholder="0"
              aria-label={t('hudB.pattern.pathDistAria')}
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
            title={t('hudB.pattern.reversePath')}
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

      <HudField label={t('hudB.pattern.distribution')} hideLabelInHorizontal>
        <HudSegmented ariaLabel={t('hudB.pattern.distributionModeAria')}>
          <button
            type="button"
            aria-pressed={spacingType === 'extent'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSpacingType('extent')}
            style={adaptiveModeBtnStyle('sketch', spacingType === 'extent', layout)}
          >
            {t('hudB.pattern.extent')}
          </button>
          <button
            type="button"
            aria-pressed={spacingType === 'spacing'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSpacingType('spacing')}
            style={adaptiveModeBtnStyle('sketch', spacingType === 'spacing', layout)}
          >
            {t('hudB.pattern.spacing')}
          </button>
        </HudSegmented>
      </HudField>

      <HudField label={t('hudB.pattern.direction')} hideLabelInHorizontal>
        <HudSegmented ariaLabel={t('hudB.pattern.directionModeAria')}>
          <button
            type="button"
            aria-pressed={directionType === 'oneSide'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setDirectionType('oneSide')}
            style={adaptiveModeBtnStyle('sketch', directionType === 'oneSide', layout)}
          >
            {t('hudB.pattern.oneSide')}
          </button>
          <button
            type="button"
            aria-pressed={directionType === 'symmetric'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setDirectionType('symmetric')}
            style={adaptiveModeBtnStyle('sketch', directionType === 'symmetric', layout)}
          >
            {t('hudB.pattern.symmetric')}
          </button>
        </HudSegmented>
      </HudField>

      <HudField label={t('hudB.pattern.align')} hideLabelInHorizontal>
        <HudSegmented ariaLabel={t('hudB.pattern.alignAria')}>
          <button
            type="button"
            aria-pressed={orientation === 'pathDirection'}
            title={t('hudB.pattern.alignPathTip')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('pathDirection')}
            style={adaptiveModeBtnStyle('sketch', orientation === 'pathDirection', layout)}
          >
            {t('hudB.pattern.path')}
          </button>
          <button
            type="button"
            aria-pressed={orientation === 'keepOrientation'}
            title={t('hudB.pattern.alignKeepTip')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('keepOrientation')}
            style={adaptiveModeBtnStyle('sketch', orientation === 'keepOrientation', layout)}
          >
            {t('hudB.pattern.keep')}
          </button>
          <button
            type="button"
            aria-pressed={orientation === 'identical'}
            title={t('hudB.pattern.alignFixedSketchTip')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('identical')}
            style={adaptiveModeBtnStyle('sketch', orientation === 'identical', layout)}
          >
            {t('hudB.pattern.fixed')}
          </button>
        </HudSegmented>
      </HudField>

      <HudField label={t('hudB.pattern.start')}>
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
            aria-label={t('hudB.pattern.startPointAria')}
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
          title={t('hudB.sketchPatternPath.applyTip')}
        >
          {t('common.apply')}
        </button>
      </HudActions>
    </>
  );
}
