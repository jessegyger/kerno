import React, { useEffect, useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import {
  threadClearanceMm,
  threadSeriesLabel,
  threadSizesFor,
  threadToothGeometry,
  type ThreadFit,
  type ThreadHand,
  type ThreadProfile,
  type ThreadSeries,
  type ThreadSide,
} from '../solid/threadPresets';
import {
  countMatedPairs,
  existingThreadOptions,
  resolvedThreadPitchMm,
  threadLengthArrowGeometry,
  useThreadStore,
  type ExistingThreadOption,
  type ThreadClearanceBias,
  type ThreadFacePick,
} from '../solid/threadSession';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import { profileMaterials } from '../print/printProfiles';
import { resolveToolPrintContext } from '../print/printToolMath';
import { formatSketchMm } from '../sketch/snaps';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudCheckbox,
  HudSection,
  HudSegmented,
  HudStepBadge,
  HudStepLabelValue,
  HudSteps,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { LengthUnitLabel } from './UnitLabel';
import { useT, type I18nKey } from '../i18n';

const SERIES: ThreadSeries[] = ['print', 'metric', 'unc', 'unf'];

const FITS: { value: ThreadFit; labelKey?: I18nKey; literal?: string; titleKey: I18nKey }[] = [
  { value: 'exact', literal: '0', titleKey: 'hud.thread.fitExactTitle' },
  { value: 'snug', labelKey: 'hud.thread.fitSnug', titleKey: 'hud.thread.fitSnugTitle' },
  { value: 'standard', labelKey: 'hud.thread.fitStd', titleKey: 'hud.thread.fitStdTitle' },
  { value: 'loose', labelKey: 'hud.thread.fitLoose', titleKey: 'hud.thread.fitLooseTitle' },
];

const PROFILES: { value: ThreadProfile; labelKey?: I18nKey; literal?: string; titleKey: I18nKey }[] = [
  { value: 'print', labelKey: 'hud.thread.profilePrint', titleKey: 'hud.thread.profilePrintTitle' },
  { value: 'print50', literal: '50°', titleKey: 'hud.thread.profilePrint50Title' },
  { value: 'sharp', labelKey: 'hud.thread.profileSharp', titleKey: 'hud.thread.profileSharpTitle' },
];

const selectStyle: CSSProperties = {
  background: cssVar('chrome'),
  color: cssVar('text'),
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 6,
  padding: '4px 6px',
  fontSize: 12,
  fontFamily: 'inherit',
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
};

const nudgeColStyle: CSSProperties = {
  display: 'inline-flex',
  flexDirection: 'column',
  lineHeight: 1,
  marginLeft: 2,
  flexShrink: 0,
};

const nudgeBtnStyle: CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: cssVar('text'),
  cursor: 'pointer',
  fontSize: 8,
  lineHeight: '9px',
  padding: '0 2px',
  opacity: 0.78,
};

function InlineStepper({
  upLabel,
  downLabel,
  onUp,
  onDown,
}: {
  upLabel: string;
  downLabel: string;
  onUp: () => void;
  onDown: () => void;
}) {
  return (
    <span style={nudgeColStyle}>
      <button
        type="button"
        aria-label={upLabel}
        title={upLabel}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onUp}
        style={nudgeBtnStyle}
      >
        ▲
      </button>
      <button
        type="button"
        aria-label={downLabel}
        title={downLabel}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onDown}
        style={nudgeBtnStyle}
      >
        ▼
      </button>
    </span>
  );
}

export function ThreadHud() {
  const t = useT();
  const active = useThreadStore((s) => s.active);
  const editingId = useThreadStore((s) => s.editingId);
  const series = useThreadStore((s) => s.series);
  const size = useThreadStore((s) => s.size);
  const pitchOverride = useThreadStore((s) => s.pitchOverride);
  const side = useThreadStore((s) => s.side);
  const hand = useThreadStore((s) => s.hand);
  const fit = useThreadStore((s) => s.fit);
  const clearance = useThreadStore((s) => s.clearance);
  const clearanceBias = useThreadStore((s) => s.clearanceBias);
  const depth = useThreadStore((s) => s.depth);
  const profile = useThreadStore((s) => s.profile);
  const modeled = useThreadStore((s) => s.modeled);
  const fullLength = useThreadStore((s) => s.fullLength);
  const length = useThreadStore((s) => s.length);
  const offset = useThreadStore((s) => s.offset);
  const flipEnd = useThreadStore((s) => s.flipEnd);
  const leadIn = useThreadStore((s) => s.leadIn);
  const shankClearance = useThreadStore((s) => s.shankClearance);
  const face = useThreadStore((s) => s.face);
  const faces = useThreadStore((s) => s.faces);
  const mateFace = useThreadStore((s) => s.mateFace);
  const suggestedMate = useThreadStore((s) => s.suggestedMate);
  const suggestedMates = useThreadStore((s) => s.suggestedMates);
  const pickingMate = useThreadStore((s) => s.pickingMate);
  const cutIntoBodies = useThreadStore((s) => s.cutIntoBodies);
  const pickingCutBody = useThreadStore((s) => s.pickingCutBody);
  const xray = useThreadStore((s) => s.xray);
  const error = useThreadStore((s) => s.error);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));
  const commitProbing = useKernelStore((s) => (active ? s.commitProbing : false));

  const setSeries = useThreadStore((s) => s.setSeries);
  const setSize = useThreadStore((s) => s.setSize);
  const setPitchOverride = useThreadStore((s) => s.setPitchOverride);
  const setSide = useThreadStore((s) => s.setSide);
  const setHand = useThreadStore((s) => s.setHand);
  const setFit = useThreadStore((s) => s.setFit);
  const setClearance = useThreadStore((s) => s.setClearance);
  const setClearanceBias = useThreadStore((s) => s.setClearanceBias);
  const setDepth = useThreadStore((s) => s.setDepth);
  const setProfile = useThreadStore((s) => s.setProfile);
  const setModeled = useThreadStore((s) => s.setModeled);
  const setFullLength = useThreadStore((s) => s.setFullLength);
  const setLength = useThreadStore((s) => s.setLength);
  const setOffset = useThreadStore((s) => s.setOffset);
  const setFlipEnd = useThreadStore((s) => s.setFlipEnd);
  const setLeadIn = useThreadStore((s) => s.setLeadIn);
  const setShankClearance = useThreadStore((s) => s.setShankClearance);
  const clearFace = useThreadStore((s) => s.clearFace);
  const setPickingMate = useThreadStore((s) => s.setPickingMate);
  const setPickingCutBody = useThreadStore((s) => s.setPickingCutBody);
  const toggleCutBody = useThreadStore((s) => s.toggleCutBody);
  const clearCutBodies = useThreadStore((s) => s.clearCutBodies);
  const setXray = useThreadStore((s) => s.setXray);
  const acceptAllSuggestedMates = useThreadStore((s) => s.acceptAllSuggestedMates);
  const matchExistingThread = useThreadStore((s) => s.matchExistingThread);
  const resetSettings = useThreadStore((s) => s.resetSettings);
  const commit = useThreadStore((s) => s.commit);
  const close = useThreadStore((s) => s.close);

  const lengthRef = useRef<HTMLInputElement>(null);
  const offsetRef = useRef<HTMLInputElement>(null);
  const shown = error || previewError;

  useEffect(() => {
    if (!active) return;
    const unbindLen = bindDraggedInput('thread-length', () => lengthRef.current);
    const unbindOff = bindDraggedInput('thread-offset', () => offsetRef.current);
    return () => {
      unbindLen();
      unbindOff();
    };
  }, [active]);

  useLayoutEffect(() => {
    const hasSelection = face !== null || faces.length > 0;
    if (!active || fullLength || !hasSelection) return;
    autoFocusSelect(lengthRef.current);
  }, [active, fullLength, face, faces.length]);

  const doc = useDocumentStore((s) => s.document);
  const printProfile = resolveToolPrintContext(doc, face?.bodyId ?? faces[0]?.bodyId ?? null)?.profile ?? null;

  if (!active) return null;

  const existing = existingThreadOptions(editingId);

  return (
    <ToolHudShell
      category="solid"
      toolId="thread"
      title={editingId ? t('hud.thread.titleEdit') : t('hud.thread.title')}
      onSubmit={commit}
      onReset={resetSettings}
      onClose={close}
      closeLabel={t('hud.thread.cancel')}
      error={shown}
      verticalWidth={276}
      minWidth={260}
      forceVertical
    >
      <ThreadHudBody
        series={series}
        size={size}
        pitchOverride={pitchOverride}
        side={side}
        hand={hand}
        fit={fit}
        clearance={clearance}
        clearanceBias={clearanceBias}
        printProfile={printProfile}
        depth={depth}
        profile={profile}
        modeled={modeled}
        fullLength={fullLength}
        length={length}
        offset={offset}
        flipEnd={flipEnd}
        leadIn={leadIn}
        shankClearance={shankClearance}
        face={face}
        faces={faces}
        mateFace={mateFace}
        suggestedMate={suggestedMate}
        suggestedMates={suggestedMates}
        pickingMate={pickingMate}
        cutIntoBodies={cutIntoBodies}
        pickingCutBody={pickingCutBody}
        bodyNames={Object.fromEntries(Object.entries(doc.bodies).map(([id, b]) => [id, b.name || id]))}
        xray={xray}
        commitProbing={commitProbing}
        existingThreads={existing}
        lengthRef={lengthRef}
        offsetRef={offsetRef}
        setSeries={setSeries}
        setSize={setSize}
        setPitchOverride={setPitchOverride}
        setSide={setSide}
        setHand={setHand}
        setFit={setFit}
        setClearance={setClearance}
        setClearanceBias={setClearanceBias}
        setDepth={setDepth}
        setProfile={setProfile}
        setModeled={setModeled}
        setFullLength={setFullLength}
        setLength={setLength}
        setOffset={setOffset}
        setFlipEnd={setFlipEnd}
        setLeadIn={setLeadIn}
        setShankClearance={setShankClearance}
        clearFace={clearFace}
        setPickingMate={setPickingMate}
        setPickingCutBody={setPickingCutBody}
        toggleCutBody={toggleCutBody}
        clearCutBodies={clearCutBodies}
        setXray={setXray}
        acceptAllSuggestedMates={acceptAllSuggestedMates}
        matchExistingThread={matchExistingThread}
      />
    </ToolHudShell>
  );
}

function ThreadHudBody({
  series,
  size,
  pitchOverride,
  side,
  hand,
  fit,
  clearance,
  clearanceBias,
  printProfile,
  depth,
  profile,
  modeled,
  fullLength,
  length,
  offset,
  flipEnd,
  leadIn,
  shankClearance,
  face,
  faces,
  mateFace,
  suggestedMate,
  suggestedMates,
  pickingMate,
  cutIntoBodies,
  pickingCutBody,
  bodyNames,
  xray,
  commitProbing,
  existingThreads,
  lengthRef,
  offsetRef,
  setSeries,
  setSize,
  setPitchOverride,
  setSide,
  setHand,
  setFit,
  setClearance,
  setClearanceBias,
  setDepth,
  setProfile,
  setModeled,
  setFullLength,
  setLength,
  setOffset,
  setFlipEnd,
  setLeadIn,
  setShankClearance,
  clearFace,
  setPickingMate,
  setPickingCutBody,
  toggleCutBody,
  clearCutBodies,
  setXray,
  acceptAllSuggestedMates,
  matchExistingThread,
}: {
  series: ThreadSeries;
  size: string;
  pitchOverride: string;
  side: ThreadSide;
  hand: ThreadHand;
  fit: ThreadFit;
  clearance: string;
  clearanceBias: ThreadClearanceBias;
  printProfile: NonNullable<ReturnType<typeof resolveToolPrintContext>>['profile'] | null;
  depth: string;
  profile: ThreadProfile;
  modeled: boolean;
  fullLength: boolean;
  length: string;
  offset: string;
  flipEnd: boolean;
  leadIn: boolean;
  shankClearance: boolean;
  face: ThreadFacePick | null;
  faces: readonly ThreadFacePick[];
  mateFace: ThreadFacePick | null;
  suggestedMate: ThreadFacePick | null;
  suggestedMates: readonly ThreadFacePick[];
  pickingMate: boolean;
  cutIntoBodies: readonly string[];
  pickingCutBody: boolean;
  bodyNames: Record<string, string>;
  xray: boolean;
  commitProbing: boolean;
  existingThreads: ExistingThreadOption[];
  lengthRef: React.RefObject<HTMLInputElement | null>;
  offsetRef: React.RefObject<HTMLInputElement | null>;
  setSeries: (series: ThreadSeries) => void;
  setSize: (size: string) => void;
  setPitchOverride: (pitch: string) => void;
  setSide: (side: ThreadSide) => void;
  setHand: (hand: ThreadHand) => void;
  setFit: (fit: ThreadFit) => void;
  setClearance: (clearance: string) => void;
  setClearanceBias: (bias: ThreadClearanceBias) => void;
  setDepth: (depth: string) => void;
  setProfile: (profile: ThreadProfile) => void;
  setModeled: (modeled: boolean) => void;
  setFullLength: (fullLength: boolean) => void;
  setLength: (length: string) => void;
  setOffset: (offset: string) => void;
  setFlipEnd: (flipEnd: boolean) => void;
  setLeadIn: (leadIn: boolean) => void;
  setShankClearance: (shankClearance: boolean) => void;
  clearFace: () => void;
  setPickingMate: (picking: boolean) => void;
  setPickingCutBody: (picking: boolean) => void;
  toggleCutBody: (bodyId: string) => void;
  clearCutBodies: () => void;
  setXray: (xray: boolean) => void;
  acceptAllSuggestedMates: () => void;
  matchExistingThread: (featureId: string) => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const sizes = threadSizesFor(series);
  const activeFaces =
    faces.length > 0 ? faces : face ? (mateFace ? [face, mateFace] : [face]) : [];
  const primaryFace = activeFaces[0] ?? null;
  const matedPairCount = countMatedPairs(activeFaces);
  const pendingMates =
    suggestedMates.length > 0 ? suggestedMates : suggestedMate ? [suggestedMate] : [];

  const pitchMm = resolvedThreadPitchMm({ series, size, pitchOverride, face: primaryFace });
  const customClear = clearance.trim() ? Number(clearance.trim()) : null;
  const customDepth = depth.trim() ? Number(depth.trim()) : null;
  const tooth = threadToothGeometry(
    pitchMm,
    profile,
    fit,
    customClear != null && Number.isFinite(customClear) && customClear >= 0 ? customClear : null,
    customDepth != null && Number.isFinite(customDepth) && customDepth > 0 ? customDepth : null,
  );
  const arrowGeom = threadLengthArrowGeometry({ face: primaryFace, fullLength, length, offset, flipEnd });
  const maxLen = arrowGeom?.maxDistance ?? 50;
  const curLen = arrowGeom?.distance ?? (Number(length) || maxLen);

  const pitchStep = pitchMm < 1.5 ? 0.1 : 0.25;
  const stepPitch = (dir: -1 | 1) => {
    const next = Math.max(0.2, Math.round((pitchMm + dir * pitchStep) * 100) / 100);
    setPitchOverride(formatSketchMm(next));
  };
  const stepDepth = (dir: -1 | 1) => {
    const cur = customDepth != null && Number.isFinite(customDepth) && customDepth > 0 ? customDepth : tooth.depth;
    const next = Math.max(0.1, Math.round((cur + dir * 0.05) * 100) / 100);
    setDepth(formatSketchMm(next));
  };
  const compactInputStyle: CSSProperties = {
    ...adaptiveInputStyle(layout, 24, ''),
    width: 0,
    minWidth: 0,
    flex: 1,
  };
  const stepLength = (dir: -1 | 1) => {
    const step = curLen < 5 ? 0.25 : 0.5;
    const next = Math.max(0.5, Math.min(maxLen, Math.round((curLen + dir * step) * 100) / 100));
    setLength(formatSketchMm(next));
  };
  const stepOffset = (dir: -1 | 1) => {
    const curOff = Number(offset.trim()) || 0;
    const maxOff = Math.max(0, (arrowGeom?.totalHeight ?? maxLen) - 0.5);
    const next = Math.max(0, Math.min(maxOff, Math.round((curOff + dir * 0.5) * 100) / 100));
    setOffset(next === 0 ? '' : formatSketchMm(next));
  };

  const selectionLabel =
    activeFaces.length === 1
      ? activeFaces[0].label
      : matedPairCount > 0
        ? t('hud.thread.facesMated', { count: activeFaces.length, mated: matedPairCount })
        : t('hud.thread.facesPlain', { count: activeFaces.length });

  const seriesLabel = (s: ThreadSeries) =>
    s === 'print' ? t('hud.thread.seriesPrint') : s === 'metric' ? t('hud.thread.seriesMetric') : threadSeriesLabel(s);

  return (
    <>
      {/* Target face(s) + X-Ray see-through toggle */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <HudSteps ariaLabel={t('hud.thread.selectionStepAria')}>
            <span
              data-step-state={activeFaces.length > 0 ? 'done' : 'active'}
              style={hudStepSegmentStateStyle('solid', activeFaces.length === 0, activeFaces.length > 0, false, true)}
            >
              <span
                aria-required={activeFaces.length === 0 ? true : undefined}
                style={{
                  ...hudStepHitStateBtnStyle('solid', activeFaces.length === 0, activeFaces.length > 0),
                  cursor: 'default',
                }}
                title={
                  activeFaces.length > 0
                    ? t('hud.thread.stepDoneTip')
                    : t('hud.thread.stepReqTip')
                }
              >
                <HudStepBadge step={1} active={activeFaces.length === 0} done={activeFaces.length > 0} />
                <HudStepLabelValue
                  label="Faces"
                  value={activeFaces.length > 0 ? selectionLabel : null}
                  emptyText={t('hud.thread.pickCylinder')}
                  isVertical={layout === 'vertical'}
                />
              </span>
              {activeFaces.length > 0 && (
                <button
                  type="button"
                  aria-label={t('hud.common.clearSelectedFaces')}
                  title={t('hud.thread.clearFacesTitle')}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={clearFace}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: cssVar('text-muted'),
                    cursor: 'pointer',
                    padding: '0 6px 0 2px',
                    fontSize: 13,
                    lineHeight: 1,
                    flexShrink: 0,
                  }}
                >
                  ×
                </button>
              )}
            </span>
          </HudSteps>
        </div>
        <button
          type="button"
          aria-pressed={xray}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setXray(!xray)}
          title={t('hud.thread.xrayTitle')}
          style={{
            ...adaptiveModeBtnStyle('solid', xray, layout),
            flex: '0 0 auto',
            height: 30,
            fontSize: 10.5,
            padding: '0 8px',
            whiteSpace: 'nowrap',
          }}
        >
          {t('hud.common.xray')}
        </button>
      </div>

      {activeFaces.length > 0 && pendingMates.length > 0 && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={acceptAllSuggestedMates}
          title={t('hud.thread.acceptMatesTitle')}
          style={{
            ...adaptiveModeBtnStyle('solid', false, layout),
            flex: '0 0 auto',
            width: '100%',
            fontSize: 11,
            padding: '5px 8px',
            textAlign: 'left',
          }}
        >
          {pendingMates.length === 1
            ? t('hud.thread.threadBoth', { label: pendingMates[0].label })
            : t('hud.thread.pairMates', { count: pendingMates.length })}
        </button>
      )}

      {activeFaces.length > 0 && pendingMates.length === 0 && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setPickingMate(!pickingMate)}
          title={t('hud.thread.pickMateTitle')}
          style={{
            ...adaptiveModeBtnStyle('solid', pickingMate, layout),
            flex: '0 0 auto',
            width: '100%',
            fontSize: 11,
            padding: '4px 8px',
          }}
        >
          {pickingMate
            ? t('hud.thread.pickingMate')
            : matedPairCount > 0
              ? matedPairCount === 1
                ? t('hud.thread.phaseLockedOne', { count: matedPairCount })
                : t('hud.thread.phaseLockedMany', { count: matedPairCount })
              : t('hud.thread.pairOrPickMore')}
        </button>
      )}

      {activeFaces.length > 0 &&
        (side === 'external' || activeFaces.some((f, idx) => (idx === 0 ? side : f.suggestedSide) === 'external')) && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <button
              type="button"
              aria-pressed={pickingCutBody}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPickingCutBody(!pickingCutBody)}
              title={t('hud.thread.cutBodyTitle')}
              style={{
                ...adaptiveModeBtnStyle('solid', pickingCutBody, layout),
                flex: '0 0 auto',
                width: '100%',
                fontSize: 11,
                padding: '4px 8px',
              }}
            >
              {pickingCutBody
                ? t('hud.thread.clickBody')
                : cutIntoBodies.length > 0
                  ? t('hud.thread.threadIntoAnother')
                  : t('hud.thread.threadIntoBody')}
            </button>
            {cutIntoBodies.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
                {cutIntoBodies.map((bid) => (
                  <span
                    key={bid}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      fontSize: 10.5,
                      padding: '2px 6px',
                      borderRadius: 4,
                      background: cssVar('chrome'),
                      border: `1px solid ${cssVar('border')}`,
                      color: cssVar('text'),
                    }}
                  >
                    <span>{bodyNames[bid] || bid}</span>
                    <button
                      type="button"
                      aria-label={t('hud.thread.removeBodyAria', { name: bodyNames[bid] || bid })}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => toggleCutBody(bid)}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: cssVar('text-muted'),
                        cursor: 'pointer',
                        padding: 0,
                        fontSize: 12,
                        lineHeight: 1,
                      }}
                    >
                      ×
                    </button>
                  </span>
                ))}
                {cutIntoBodies.length > 1 && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={clearCutBodies}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: cssVar('text-muted'),
                      cursor: 'pointer',
                      fontSize: 10.5,
                      padding: '2px 4px',
                    }}
                  >
                    {t('hud.common.clear')}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

      {!mateFace && existingThreads.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 11, color: cssVar('text-faint'), whiteSpace: 'nowrap' }}>
            {t('hud.thread.match')}
          </span>
          {existingThreads.slice(-2).map((item) => (
            <button
              key={item.id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => matchExistingThread(item.id)}
              title={t('hud.thread.matchTitle', {
                name: item.name,
                side: item.side === 'external' ? t('hud.thread.sideInternalLower') : t('hud.thread.sideExternalLower'),
              })}
              style={{
                ...adaptiveModeBtnStyle('solid', false, layout),
                fontSize: 11,
                padding: '3px 7px',
                flex: 1,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {item.name}
            </button>
          ))}
        </div>
      )}

      {/* Series */}
      <HudSegmented connected ariaLabel={t('hud.thread.seriesAria')}>
        {SERIES.map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={series === item}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSeries(item)}
            style={{ ...adaptiveModeBtnStyle('solid', series === item, layout), height: 28, fontSize: 11, padding: '0 4px' }}
          >
            {seriesLabel(item)}
          </button>
        ))}
      </HudSegmented>

      {/* Size */}
      <HudSection title={t('hud.common.size')}>
        <select
          aria-label={t('hud.thread.sizeAria')}
          value={size}
          onChange={(e) => setSize(e.target.value)}
          style={selectStyle}
        >
          {sizes.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </HudSection>

      {/* Pitch & Depth */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 6, alignItems: 'end' }}>
        <HudSection title={t('hud.thread.pitch')}>
          <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
            <input
              aria-label={t('hud.thread.pitchAria')}
              value={pitchOverride}
              onChange={(e) => setPitchOverride(e.target.value)}
              placeholder={formatSketchMm(pitchMm)}
              style={compactInputStyle}
            />
            <span style={hudUnitStyle}>mm</span>
            <InlineStepper
              upLabel={t('hud.thread.incPitchAria', { step: pitchStep })}
              downLabel={t('hud.thread.decPitchAria', { step: pitchStep })}
              onUp={() => stepPitch(1)}
              onDown={() => stepPitch(-1)}
            />
          </div>
        </HudSection>

        <HudSection title={t('hud.common.depth')}>
          <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
            <VariableOfferInput
              aria-label={t('hud.thread.depthAria')}
              value={depth}
              onChange={(e) => setDepth(e.target.value)}
              placeholder={formatSketchMm(tooth.depth)}
              style={compactInputStyle}
            />
            <span style={hudUnitStyle}>
              <LengthUnitLabel />
            </span>
            <InlineStepper
              upLabel={t('hud.thread.incDepthAria')}
              downLabel={t('hud.thread.decDepthAria')}
              onUp={() => stepDepth(1)}
              onDown={() => stepDepth(-1)}
            />
          </div>
        </HudSection>
      </div>

      {/* 3D-Print Clearance */}
      <HudSection title={t('hud.thread.clearance')}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <HudSegmented connected ariaLabel={t('hud.thread.clearancePresetAria')}>
            {FITS.map((item) => {
              const hasMaterial = Boolean(printProfile && profileMaterials(printProfile).length > 0);
              const materialMm =
                hasMaterial && item.value === 'snug'
                  ? printProfile!.material.clearanceSnugMm
                  : hasMaterial && item.value === 'standard'
                    ? printProfile!.material.clearanceStandardMm
                    : hasMaterial && item.value === 'loose'
                      ? printProfile!.material.clearanceLooseMm
                      : null;
              const isPressed =
                materialMm != null
                  ? customClear != null && Math.abs(customClear - materialMm) < 1e-4
                  : !clearance.trim() && fit === item.value;
              const labelText = item.labelKey ? t(item.labelKey) : item.literal!;
              const tip =
                materialMm != null
                  ? t('hud.thread.materialClearanceTip', {
                      material: printProfile!.material.name,
                      fit: labelText.toLowerCase(),
                      mm: materialMm,
                    })
                  : t(item.titleKey);
              return (
                <button
                  key={item.value}
                  type="button"
                  aria-pressed={isPressed}
                  title={tip}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (materialMm != null) {
                      setFit(item.value);
                      setClearance(String(materialMm));
                    } else {
                      setFit(item.value);
                    }
                  }}
                  style={{ ...adaptiveModeBtnStyle('solid', isPressed, layout), height: 26, padding: '0 4px' }}
                >
                  {labelText}
                </button>
              );
            })}
          </HudSegmented>
          <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
            <span style={{ fontSize: 10.5, color: cssVar('text-faint'), paddingLeft: 4 }}>{t('hud.thread.gap')}</span>
            <VariableOfferInput
              aria-label={t('hud.thread.clearanceAria')}
              value={clearance}
              onChange={(e) => setClearance(e.target.value)}
              placeholder={formatSketchMm(threadClearanceMm(fit))}
              style={compactInputStyle}
            />
            <span style={hudUnitStyle}>
              <LengthUnitLabel />
            </span>
            <InlineStepper
              upLabel={t('hud.thread.incClearanceAria')}
              downLabel={t('hud.thread.decClearanceAria')}
              onUp={() => {
                const cur = customClear != null && Number.isFinite(customClear) ? customClear : threadClearanceMm(fit);
                const next = Math.round((cur + 0.01) * 100) / 100;
                setClearance(formatSketchMm(next));
              }}
              onDown={() => {
                const cur = customClear != null && Number.isFinite(customClear) ? customClear : threadClearanceMm(fit);
                const next = Math.max(0, Math.round((cur - 0.01) * 100) / 100);
                setClearance(formatSketchMm(next));
              }}
            />
          </div>
          {(matedPairCount > 0 || cutIntoBodies.length > 0) && (
            <HudSegmented connected ariaLabel={t('hud.thread.clearanceTargetAria')}>
              {(
                [
                  ['split', t('hud.thread.biasSplit'), t('hud.thread.biasSplitTitle')],
                  ['shaft', t('hud.thread.biasShaft'), t('hud.thread.biasShaftTitle')],
                  ['hole', t('hud.thread.biasHole'), t('hud.thread.biasHoleTitle')],
                ] as const
              ).map(([value, label, tip]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={clearanceBias === value}
                  title={tip}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setClearanceBias(value)}
                  style={{
                    ...adaptiveModeBtnStyle('solid', clearanceBias === value, layout),
                    height: 24,
                    fontSize: 10.5,
                    padding: '0 4px',
                  }}
                >
                  {label}
                </button>
              ))}
            </HudSegmented>
          )}
        </div>
      </HudSection>

      {/* Flank angle profile */}
      <HudSection title={t('hud.thread.flank')}>
        <HudSegmented connected ariaLabel={t('hud.thread.profileAria')}>
          {PROFILES.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={profile === item.value}
              title={t(item.titleKey)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setProfile(item.value)}
              style={{ ...adaptiveModeBtnStyle('solid', profile === item.value, layout), height: 26, fontSize: 11, padding: '0 4px' }}
            >
              {item.labelKey ? t(item.labelKey) : item.literal}
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      {/* Side + Hand */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 6 }}>
        <HudSegmented connected ariaLabel={t('hud.thread.sideAria')}>
          <button
            type="button"
            aria-pressed={side === 'external'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSide('external')}
            style={{ ...adaptiveModeBtnStyle('solid', side === 'external', layout), height: 26, fontSize: 11, padding: '0 6px' }}
          >
            {t('hud.thread.external')}
          </button>
          <button
            type="button"
            aria-pressed={side === 'internal'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSide('internal')}
            style={{ ...adaptiveModeBtnStyle('solid', side === 'internal', layout), height: 26, fontSize: 11, padding: '0 6px' }}
          >
            {t('hud.thread.internal')}
          </button>
        </HudSegmented>

        <HudSegmented connected ariaLabel={t('hud.thread.handAria')}>
          <button
            type="button"
            aria-pressed={hand === 'right'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setHand('right')}
            style={{ ...adaptiveModeBtnStyle('solid', hand === 'right', layout), height: 26, fontSize: 11, padding: '0 7px' }}
          >
            {t('hud.thread.rh')}
          </button>
          <button
            type="button"
            aria-pressed={hand === 'left'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setHand('left')}
            style={{ ...adaptiveModeBtnStyle('solid', hand === 'left', layout), height: 26, fontSize: 11, padding: '0 7px' }}
          >
            {t('hud.thread.lh')}
          </button>
        </HudSegmented>
      </div>

      {/* Length: Full / Flip End + Slider + Numeric Input */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <HudCheckbox checked={fullLength} onChange={setFullLength} label={t('hud.thread.fullLength')} />
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setFlipEnd(!flipEnd)}
          title={t('hud.thread.flipEndTitle')}
          style={{
            ...adaptiveModeBtnStyle('solid', flipEnd, layout),
            fontSize: 11,
            padding: '3px 7px',
          }}
        >
          {t('hud.thread.flipEnd')}
        </button>
      </div>

      {face && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 6, alignItems: 'end' }}>
          <HudSection title={t('hud.thread.startTip')}>
            <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#f5c451', flexShrink: 0, marginLeft: 3 }} />
              <VariableOfferInput
                ref={offsetRef}
                aria-label={t('hud.thread.offsetAria')}
                value={offset}
                onChange={(e) => setOffset(e.target.value)}
                placeholder="0"
                style={compactInputStyle}
              />
              <span style={hudUnitStyle}>
                <LengthUnitLabel />
              </span>
              <InlineStepper
                upLabel={t('hud.thread.incOffsetAria')}
                downLabel={t('hud.thread.decOffsetAria')}
                onUp={() => stepOffset(1)}
                onDown={() => stepOffset(-1)}
              />
            </div>
          </HudSection>

          <HudSection title={t('hud.thread.length')}>
            <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#ffffff', border: '1px solid #121418', flexShrink: 0, marginLeft: 3 }} />
              <VariableOfferInput
                ref={lengthRef}
                aria-label={t('hud.thread.lengthAria')}
                value={fullLength ? formatSketchMm(maxLen) : length}
                onChange={(e) => setLength(e.target.value)}
                style={compactInputStyle}
              />
              <span style={hudUnitStyle}>
                <LengthUnitLabel />
              </span>
              <InlineStepper
                upLabel={t('hud.thread.incLengthAria')}
                downLabel={t('hud.thread.decLengthAria')}
                onUp={() => stepLength(1)}
                onDown={() => stepLength(-1)}
              />
            </div>
          </HudSection>
        </div>
      )}

      {/* Tip chamfer + shank clearance + modeled */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <HudCheckbox
          checked={leadIn}
          onChange={setLeadIn}
          label={t('hud.thread.chamferedTip')}
          title={t('hud.thread.chamferedTipTitle')}
        />
        {!fullLength && (
          <HudCheckbox
            checked={shankClearance}
            onChange={setShankClearance}
            label={t('hud.thread.shankClearance')}
            title={t('hud.thread.shankClearanceTitle')}
          />
        )}
        <HudCheckbox
          checked={modeled}
          onChange={setModeled}
          label={t('hud.thread.modeledHelix')}
          title={t('hud.thread.modeledHelixTitle')}
        />
      </div>

      <HudActions>
        <button
          type="submit"
          disabled={commitProbing || activeFaces.length === 0}
          title={
            commitProbing
              ? t('hud.thread.applying')
              : activeFaces.length === 0
                ? t('hud.thread.pickFirst')
                : t('hud.thread.applyEnter')
          }
          style={{
            ...hudCommitBtnStyle('solid'),
            ...(commitProbing
              ? { opacity: 0.65, cursor: 'wait' }
              : activeFaces.length === 0
                ? { opacity: 0.5, cursor: 'not-allowed' }
                : {}),
          }}
        >
          {commitProbing ? t('hud.thread.working') : t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}
