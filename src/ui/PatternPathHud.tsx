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
import { useT } from '../i18n';

export function PatternPathHud() {
  const t = useT();
  const typeTabs = [
    { id: 'bodies', label: t('hudB.pattern.bodies'), title: t('hudB.patternPath.bodiesTip') },
    { id: 'faces', label: t('hudB.pattern.faces'), title: t('hudB.patternPath.facesTip') },
  ] as const;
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
    if (!path) return t('hudB.patternPath.pickPath');
    const len = Math.round(pathPolylineLength(path.points, Boolean(path.closed)) * 10) / 10;
    const kindLabel =
      path.kind === 'sketch'
        ? path.itemIds && path.itemIds.length > 1
          ? t('hudB.patternPath.sketchCount', { count: path.itemIds.length })
          : t('hudB.patternPath.sketch')
        : path.edgeNames && path.edgeNames.length > 1
          ? t('hudB.patternPath.edgesCount', { count: path.edgeNames.length })
          : t('hudB.patternPath.edge');
    return `${kindLabel} · ${len}mm`;
  }, [path, t]);

  if (!active) return null;

  const shownError = error || previewError;

  return (
    <ToolHudShell
      category="solid"
      toolId="patternPath3d"
      title={t('hudB.patternPath.title')}
      phoneHeaderSlot={
        <HudTabs
          ariaLabel={t('hudB.pattern.objectTypeAria')}
          activeId={type}
          onChange={(id) => setType(id as 'bodies' | 'faces')}
          tabs={typeTabs}
        />
      }
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hudB.patternPath.cancel')}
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
  const t = useT();
  const typeTabs = [
    { id: 'bodies', label: t('hudB.pattern.bodies'), title: t('hudB.patternPath.bodiesTip') },
    { id: 'faces', label: t('hudB.pattern.faces'), title: t('hudB.patternPath.facesTip') },
  ] as const;
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const accent = hudAccent('solid');
  const distDisplay = distance.replace(/mm$/i, '').trim();

  const objectCount = type === 'bodies' ? bodyCount : faceCount;
  const objectLabel =
    type === 'bodies'
      ? objectCount > 0
        ? t('hudB.pattern.bodiesCount', { count: objectCount })
        : t('hudB.pattern.selectBodies')
      : objectCount > 0
        ? t('hudB.pattern.facesCount', { count: objectCount })
        : t('hudB.pattern.selectFaces');
  const clearObjects = type === 'bodies' ? clearBodies : clearFaces;
  const canCommit = objectCount > 0 && pathSelected;

  const stepsRow = (
    <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
      <HudSteps ariaLabel={t('hudB.patternPath.stepsAria')}>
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
                ? t('hudB.patternCirc.step1Done', { count: objectCount })
                : type === 'bodies'
                  ? t('hudB.patternPath.step1BodiesReq')
                  : t('hudB.patternPath.step1FacesReq')
            }
          >
            <HudStepBadge step={1} active={pick === 'objects'} done={objectCount > 0} />
            <span style={hudStepTextStyle}>{objectLabel}</span>
          </button>
          {objectCount > 0 && (
            <button
              type="button"
              aria-label={type === 'bodies' ? t('hudB.pattern.clearSelectedBodies') : t('hudB.pattern.clearSelectedFaces')}
              title={type === 'bodies' ? t('hudB.pattern.clearSelectedBodies') : t('hudB.pattern.clearSelectedFaces')}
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
                ? t('hudB.patternPath.step2Done')
                : t('hudB.patternPath.step2Req')
            }
          >
            <HudStepBadge step={2} active={pick === 'path'} done={pathSelected} />
            <span style={hudStepTextStyle}>{pathLabel}</span>
          </button>
          {pathSelected && (
            <button
              type="button"
              aria-label={t('hudB.patternPath.clearPath')}
              title={t('hudB.patternPath.clearPath')}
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
    ? t('hudB.patternPath.applyTip')
    : objectCount === 0 && !pathSelected
      ? type === 'bodies'
        ? t('hudB.patternPath.selectBodiesAndPathFirst')
        : t('hudB.patternPath.selectFacesAndPathFirst')
      : objectCount === 0
        ? type === 'bodies'
          ? t('hudB.patternRect.selectBodiesFirst')
          : t('hudB.patternRect.selectFacesFirst')
        : t('hudB.patternPath.selectPathFirst');

  return (
    <>
      {!isPhoneHorizontal && (
        <HudTabs
          ariaLabel={t('hudB.pattern.objectTypeAria')}
          activeId={type}
          onChange={(id) => setType(id as 'bodies' | 'faces')}
          tabs={typeTabs}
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
        label={t('hudB.pattern.tangentChain')}
        title={t('hudB.pattern.tangentChainTip')}
      />

      <HudSection title={t('hudB.pattern.distribution')} divided={isVertical}>
        <HudField label={t('hudB.pattern.count')}>
          <HudQtyStepper
            value={count}
            min={2}
            max={100}
            ariaLabel={t('hudB.patternPath.countAria')}
            title={t('hudB.pattern.countTip')}
            onChange={setCount}
          />
        </HudField>

        <HudField label={spacingType === 'extent' ? t('hudB.pattern.distance') : t('hudB.pattern.spacing')}>
          <HudPair gap={5} fullWidthInVertical>
            <label
              style={{ ...adaptiveFieldBoxStyle('solid', hotField === 'distance', layout), flex: 1, minWidth: 0 }}
            >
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
              aria-label={t('hudB.pattern.reversePath')}
              title={t('hudB.pattern.reversePath')}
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

        <HudSegmented connected ariaLabel={t('hudB.pattern.distributionModeAria')}>
          <button
            type="button"
            aria-pressed={spacingType === 'extent'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSpacingType('extent')}
            style={adaptiveModeBtnStyle('solid', spacingType === 'extent', layout, { height: 26 })}
          >
            {t('hudB.pattern.extent')}
          </button>
          <button
            type="button"
            aria-pressed={spacingType === 'spacing'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSpacingType('spacing')}
            style={adaptiveModeBtnStyle('solid', spacingType === 'spacing', layout, { height: 26 })}
          >
            {t('hudB.pattern.spacing')}
          </button>
        </HudSegmented>

        <HudSegmented connected ariaLabel={t('hudB.pattern.directionModeAria')}>
          <button
            type="button"
            aria-pressed={directionType === 'oneSide'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setDirectionType('oneSide')}
            style={adaptiveModeBtnStyle('solid', directionType === 'oneSide', layout, { height: 26 })}
          >
            {t('hudB.pattern.oneSide')}
          </button>
          <button
            type="button"
            aria-pressed={directionType === 'symmetric'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setDirectionType('symmetric')}
            style={adaptiveModeBtnStyle('solid', directionType === 'symmetric', layout, { height: 26 })}
          >
            {t('hudB.pattern.symmetric')}
          </button>
        </HudSegmented>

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

      <HudSection title={t('hudB.pattern.align')}>
        <HudSegmented connected ariaLabel={t('hudB.pattern.alignAria')}>
          <button
            type="button"
            aria-pressed={orientation === 'pathDirection'}
            title={t('hudB.pattern.alignPathTip')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('pathDirection')}
            style={adaptiveModeBtnStyle('solid', orientation === 'pathDirection', layout, { height: 26 })}
          >
            {t('hudB.pattern.path')}
          </button>
          <button
            type="button"
            aria-pressed={orientation === 'keepOrientation'}
            title={t('hudB.pattern.alignKeepTip')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('keepOrientation')}
            style={adaptiveModeBtnStyle('solid', orientation === 'keepOrientation', layout, { height: 26 })}
          >
            {t('hudB.pattern.keep')}
          </button>
          <button
            type="button"
            aria-pressed={orientation === 'identical'}
            title={t('hudB.pattern.alignFixedTip')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOrientation('identical')}
            style={adaptiveModeBtnStyle('solid', orientation === 'identical', layout, { height: 26 })}
          >
            {t('hudB.pattern.fixed')}
          </button>
        </HudSegmented>
      </HudSection>

      <HudSection title={t('hudB.prim.operation')}>
        <HudSegmented connected ariaLabel={t('hudB.pattern.opAria')}>
          <button
            type="button"
            aria-pressed={operation === 'newBody'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOperation('newBody')}
            style={adaptiveModeBtnStyle('solid', operation === 'newBody', layout, { height: 26 })}
          >
            {t('hudB.pattern.newBody')}
          </button>
          <button
            type="button"
            aria-pressed={operation === 'join'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOperation('join')}
            style={adaptiveModeBtnStyle('solid', operation === 'join', layout, { height: 26 })}
          >
            {t('hudB.prim.op.join')}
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
          {t('common.ok')}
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
