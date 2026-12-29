import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDraftStore, type DraftPickStep } from '../solid/draftSession';
import { useKernelStore } from '../kernel/client';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudCheckbox,
  HudField,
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
import { hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';
import { useT } from '../i18n';

/** Fusion 360-style Draft tool HUD (Fixed Plane + Parting Line). */
export function DraftHud() {
  const t = useT();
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

  const draftTypeTabs = [
    { id: 'fixedPlane', label: t('hud.draft.tabFixedPlane'), title: t('hud.draft.tabFixedPlaneTitle') },
    { id: 'partingLine', label: t('hud.draft.tabPartingLine'), title: t('hud.draft.tabPartingLineTitle') },
  ] as const;

  return (
    <ToolHudShell
      category="solid"
      toolId="draft"
      title={t('hud.draft.title')}
      phoneHeaderSlot={
        <HudTabs
          ariaLabel={t('hud.draft.typeAria')}
          activeId={draftType}
          onChange={(id) => setDraftType(id as 'fixedPlane' | 'partingLine')}
          tabs={draftTypeTabs}
        />
      }
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hud.draft.cancel')}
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

function DraftStepPill({
  step,
  text,
  active,
  done,
  required,
  onSelect,
  onClear,
  clearLabel,
  title,
  isVertical,
}: {
  step: number;
  text: string;
  active: boolean;
  done: boolean;
  required: boolean;
  onSelect: () => void;
  onClear?: () => void;
  clearLabel: string;
  title?: string;
  isVertical: boolean;
}) {
  const t = useT();
  const showMissing = required && !done;
  return (
    <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
      <HudSteps ariaLabel={clearLabel}>
        <span
          data-step-state={done ? 'done' : active ? 'active' : 'missing'}
          style={hudStepSegmentStateStyle('solid', active, done, false, isVertical)}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onSelect}
            aria-pressed={active}
            aria-required={showMissing ? true : undefined}
            title={title}
            style={hudStepHitStateBtnStyle('solid', active, done)}
          >
            <HudStepBadge step={step} active={active} done={done} />
            <span style={hudStepTextStyle}>{text}</span>
          </button>
          {done && onClear ? (
            <button
              type="button"
              aria-label={t('hud.draft.clearItem', { label: clearLabel })}
              title={t('hud.draft.clearItem', { label: clearLabel })}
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
        </span>
      </HudSteps>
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
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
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

  const hasParting = draftType === 'fixedPlane' || Boolean(partingLabel) || fixedEdgesCount > 0;
  const canCommit = Boolean(pullLabel) && hasParting && facesCount > 0;
  const commitTitle = canCommit
    ? t('hud.draft.applyEnter')
    : !pullLabel
      ? t('hud.draft.selectPullFirst')
      : !hasParting
        ? t('hud.draft.selectPartingFirst')
        : t('hud.draft.selectFacesFirst');

  const draftTypeTabs = [
    { id: 'fixedPlane', label: t('hud.draft.tabFixedPlane'), title: t('hud.draft.tabFixedPlaneTitle') },
    { id: 'partingLine', label: t('hud.draft.tabPartingLine'), title: t('hud.draft.tabPartingLineTitle') },
  ] as const;

  const stepsContent =
    draftType === 'fixedPlane' ? (
      <HudSteps ariaLabel={t('hud.draft.selectionStepAria')}>
        <span
          data-step-state={pullLabel ? 'done' : pickStep === 'pull' ? 'active' : 'missing'}
          style={hudStepSegmentStateStyle('solid', pickStep === 'pull', !!pullLabel, false, isVertical)}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.setPickStep('pull')}
            aria-pressed={pickStep === 'pull'}
            aria-required={!pullLabel ? true : undefined}
            title={t('hud.draft.step1Req')}
            style={hudStepHitStateBtnStyle('solid', pickStep === 'pull', !!pullLabel)}
          >
            <HudStepBadge step={1} active={pickStep === 'pull'} done={!!pullLabel} />
            <span style={hudStepTextStyle}>{pullLabel ?? t('hud.draft.pullPlane')}</span>
          </button>
          {pullLabel && (
            <button
              type="button"
              aria-label={t('hud.draft.clearItem', { label: t('hud.draft.pullDirection') })}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                props.clearPull();
              }}
              style={clearBtnStyle}
            >
              ×
            </button>
          )}
        </span>

        <span
          data-step-state={facesCount > 0 ? 'done' : pickStep === 'faces' ? 'active' : 'missing'}
          style={hudStepSegmentStateStyle('solid', pickStep === 'faces', facesCount > 0, true, isVertical)}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.setPickStep('faces')}
            aria-pressed={pickStep === 'faces'}
            aria-required={facesCount === 0 ? true : undefined}
            title={t('hud.draft.step2ReqFaces')}
            style={hudStepHitStateBtnStyle('solid', pickStep === 'faces', facesCount > 0)}
          >
            <HudStepBadge step={2} active={pickStep === 'faces'} done={facesCount > 0} />
            <span style={hudStepTextStyle}>
              {facesCount === 0 ? t('hud.common.selectFaces') : t('hud.common.facesCount', { count: facesCount })}
            </span>
          </button>
          {facesCount > 0 && (
            <button
              type="button"
              aria-label={t('hud.draft.clearItem', { label: t('hud.common.faces') })}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                props.clearFaces();
              }}
              style={clearBtnStyle}
            >
              ×
            </button>
          )}
        </span>
      </HudSteps>
    ) : (
      <div style={{ display: 'flex', flexDirection: isVertical ? 'column' : 'row', gap: 5, width: isVertical ? '100%' : 'auto', flexWrap: 'wrap' }}>
        <DraftStepPill
          step={1}
          text={pullLabel ?? t('hud.draft.pullPlane')}
          active={pickStep === 'pull'}
          done={!!pullLabel}
          required
          clearLabel={t('hud.draft.pullDirection')}
          title={t('hud.draft.step1Req')}
          onSelect={() => props.setPickStep('pull')}
          onClear={props.clearPull}
          isVertical={isVertical}
        />
        <DraftStepPill
          step={2}
          text={partingLabel ?? t('hud.draft.partingTool')}
          active={pickStep === 'partingTool'}
          done={!!partingLabel}
          required={fixedEdgesCount === 0}
          clearLabel={t('hud.draft.partingToolCap')}
          title={t('hud.draft.step2Parting')}
          onSelect={() => props.setPickStep('partingTool')}
          onClear={props.clearParting}
          isVertical={isVertical}
        />
        <DraftStepPill
          step={3}
          text={facesCount === 0 ? t('hud.common.selectFaces') : t('hud.common.facesCount', { count: facesCount })}
          active={pickStep === 'faces'}
          done={facesCount > 0}
          required
          clearLabel={t('hud.common.faces')}
          title={t('hud.draft.step3ReqFaces')}
          onSelect={() => props.setPickStep('faces')}
          onClear={props.clearFaces}
          isVertical={isVertical}
        />
        <DraftStepPill
          step={4}
          text={
            fixedEdgesCount === 0
              ? t('hud.draft.fixedEdgesOpt')
              : t('hud.draft.edgesCount', { count: fixedEdgesCount })
          }
          active={pickStep === 'fixedEdges'}
          done={fixedEdgesCount > 0}
          required={false}
          clearLabel={t('hud.draft.fixedEdges')}
          title={t('hud.draft.step4OptEdges')}
          onSelect={() => props.setPickStep('fixedEdges')}
          onClear={props.clearFixedEdges}
          isVertical={isVertical}
        />
      </div>
    );

  return (
    <>
      {!isPhoneHorizontal && (
        <HudTabs
          ariaLabel={t('hud.draft.typeAria')}
          activeId={draftType}
          onChange={(id) => props.setDraftType(id as 'fixedPlane' | 'partingLine')}
          tabs={draftTypeTabs}
        />
      )}

      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {stepsContent}
        </div>
      ) : (
        stepsContent
      )}

      <HudSection title={draftType === 'fixedPlane' ? t('hud.common.angle') : t('hud.draft.parting')} divided={isVertical}>
        {draftType === 'fixedPlane' ? (
          <HudSegmented connected ariaLabel={t('hud.draft.angleModeAria')}>
            <button
              type="button"
              aria-pressed={angleMode === 'relative'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.setAngleMode('relative')}
              style={adaptiveModeBtnStyle('solid', angleMode === 'relative', layout, { height: 26 })}
            >
              {t('hud.draft.relative')}
            </button>
            <button
              type="button"
              aria-pressed={angleMode === 'absolute'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.setAngleMode('absolute')}
              style={adaptiveModeBtnStyle('solid', angleMode === 'absolute', layout, { height: 26 })}
            >
              {t('hud.draft.absolute')}
            </button>
          </HudSegmented>
        ) : (
          <HudSegmented connected ariaLabel={t('hud.draft.partingLineTypeAria')}>
            <button
              type="button"
              aria-pressed={partingLineType === 'move'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.setPartingLineType('move')}
              style={adaptiveModeBtnStyle('solid', partingLineType === 'move', layout, { height: 26 })}
            >
              {t('hud.draft.move')}
            </button>
            <button
              type="button"
              aria-pressed={partingLineType === 'fixed'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => props.setPartingLineType('fixed')}
              style={adaptiveModeBtnStyle('solid', partingLineType === 'fixed', layout, { height: 26 })}
            >
              {t('hud.draft.fixed')}
            </button>
          </HudSegmented>
        )}

        <HudSegmented connected ariaLabel={t('hud.draft.sidesAria')}>
          <button
            type="button"
            aria-pressed={direction === 'oneSide'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.setDirection('oneSide')}
            style={adaptiveModeBtnStyle('solid', direction === 'oneSide', layout, { height: 26, fontSize: 11.5, padding: '0 7px' })}
          >
            {t('hud.common.oneSideWord')}
          </button>
          <button
            type="button"
            aria-pressed={direction === 'twoSides'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.setDirection('twoSides')}
            style={adaptiveModeBtnStyle('solid', direction === 'twoSides', layout, { height: 26, fontSize: 11.5, padding: '0 7px' })}
          >
            {t('hud.common.twoSidesWord')}
          </button>
          <button
            type="button"
            aria-pressed={direction === 'symmetric'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.setDirection('symmetric')}
            style={adaptiveModeBtnStyle('solid', direction === 'symmetric', layout, { height: 26, fontSize: 11.5, padding: '0 7px' })}
          >
            {t('hud.common.symmetric')}
          </button>
        </HudSegmented>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: isPhoneHorizontal ? 'flex-start' : 'space-between',
            flexWrap: 'wrap',
            gap: isVertical ? 6 : 7,
            width: isVertical || isPhoneHorizontal ? '100%' : 'auto',
          }}
        >
          <HudField label={direction === 'twoSides' ? t('hud.common.angle1') : t('hud.common.angle')}>
            <label style={adaptiveFieldBoxStyle('solid', hot1, layout)}>
              <VariableOfferInput
                ref={angleRef}
                value={angle.replace(/\s*deg$/i, '')}
                placeholder="5"
                aria-label={t('hud.draft.angleAria')}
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

          <button
            type="button"
            aria-pressed={flipPullDirection}
            onMouseDown={(e) => e.preventDefault()}
            onClick={props.toggleFlipPullDirection}
            style={{
              ...hudModeBtnStyle('solid', flipPullDirection),
              height: isVertical ? 30 : 26,
              padding: '0 8px',
              flexShrink: 0,
              whiteSpace: 'nowrap',
            }}
            title={t('hud.draft.flipPullTitle')}
          >
            {t('hud.draft.flipBtn')}
          </button>

          <HudCheckbox
            checked={tangentChain}
            onChange={props.setTangentChain}
            label={t('hud.common.tangentChain')}
            title={t('hud.draft.tangentChainTitle')}
          />
        </div>

        {direction === 'twoSides' ? (
          <HudField label={t('hud.common.angle2')}>
            <label style={adaptiveFieldBoxStyle('solid', hot2, layout)}>
              <VariableOfferInput
                ref={angle2Ref}
                value={angle2.replace(/\s*deg$/i, '')}
                placeholder="5"
                aria-label={t('hud.draft.angle2Aria')}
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
