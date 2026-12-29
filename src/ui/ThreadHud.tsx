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
  HudSteps,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  hudStepTextStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { LengthUnitLabel } from './UnitLabel';

const SERIES: ThreadSeries[] = ['print', 'metric', 'unc', 'unf'];

const FITS: { value: ThreadFit; label: string; title: string }[] = [
  { value: 'exact', label: '0', title: 'Exact (0.00 mm radial clearance)' },
  { value: 'snug', label: 'Snug', title: 'Snug 3D-print fit (0.08 mm radial clearance)' },
  { value: 'standard', label: 'Std', title: 'Standard 3D-print fit (0.15 mm radial clearance)' },
  { value: 'loose', label: 'Loose', title: 'Loose 3D-print fit (0.30 mm radial clearance)' },
];

const PROFILES: { value: ThreadProfile; label: string; title: string }[] = [
  { value: 'print', label: '45° Print', title: '45° overhang (90° included) — zero-sag FDM printable' },
  { value: 'print50', label: '50°', title: '50° overhang (80° included) — stronger, FDM-friendly' },
  { value: 'sharp', label: '60° ISO', title: '60° ISO/UNC standard V-thread with truncated crest/root' },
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
      title={editingId ? 'Edit Thread' : 'Thread'}
      onSubmit={commit}
      onReset={resetSettings}
      onClose={close}
      closeLabel="Cancel thread"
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
        ? `${activeFaces.length} faces (${matedPairCount} mated)`
        : `${activeFaces.length} faces`;

  return (
    <>
      {/* Target face(s) + X-Ray see-through toggle */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <HudSteps ariaLabel="Thread selection step">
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
                    ? 'Click more cylindrical faces in the viewport to add, or × to clear'
                    : 'Required — Click a cylindrical face'
                }
              >
                <HudStepBadge step={1} active={activeFaces.length === 0} done={activeFaces.length > 0} />
                <span style={hudStepTextStyle}>{activeFaces.length > 0 ? selectionLabel : 'Pick a cylinder face'}</span>
              </span>
              {activeFaces.length > 0 && (
                <button
                  type="button"
                  aria-label="Clear selected faces"
                  title="Clear selected faces (or click a face in viewport to toggle it)"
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
          title="See through bodies to inspect or pick hidden mating shafts and holes"
          style={{
            ...adaptiveModeBtnStyle('solid', xray, layout),
            flex: '0 0 auto',
            height: 30,
            fontSize: 10.5,
            padding: '0 8px',
            whiteSpace: 'nowrap',
          }}
        >
          X-Ray
        </button>
      </div>

      {activeFaces.length > 0 && pendingMates.length > 0 && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={acceptAllSuggestedMates}
          title="Add all coaxial mating shafts/holes with phase-locked pitch and clearance"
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
            ? `+ Thread both (${pendingMates[0].label})`
            : `+ Pair ${pendingMates.length} mating faces`}
        </button>
      )}

      {activeFaces.length > 0 && pendingMates.length === 0 && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setPickingMate(!pickingMate)}
          title="Click additional cylindrical faces (or hidden mating holes/shafts with X-Ray) to thread them together"
          style={{
            ...adaptiveModeBtnStyle('solid', pickingMate, layout),
            flex: '0 0 auto',
            width: '100%',
            fontSize: 11,
            padding: '4px 8px',
          }}
        >
          {pickingMate
            ? 'Click mating hole / shaft (X-Ray on)…'
            : matedPairCount > 0
              ? `Phase-locked (${matedPairCount} ${matedPairCount === 1 ? 'pair' : 'pairs'}) · + Pick more`
              : '+ Pair mating / pick more faces'}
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
              title="Click a solid body in the viewport to bore and cut a matching internal thread into it"
              style={{
                ...adaptiveModeBtnStyle('solid', pickingCutBody, layout),
                flex: '0 0 auto',
                width: '100%',
                fontSize: 11,
                padding: '4px 8px',
              }}
            >
              {pickingCutBody
                ? 'Click a body…'
                : cutIntoBodies.length > 0
                  ? '+ Thread into another body'
                  : '+ Thread into body'}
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
                      aria-label={`Remove ${bodyNames[bid] || bid}`}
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
                    Clear
                  </button>
                )}
              </div>
            )}
          </div>
        )}

      {!mateFace && existingThreads.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 11, color: cssVar('text-faint'), whiteSpace: 'nowrap' }}>
            Match:
          </span>
          {existingThreads.slice(-2).map((item) => (
            <button
              key={item.id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => matchExistingThread(item.id)}
              title={`Copy specs from ${item.name} and flip to ${item.side === 'external' ? 'internal' : 'external'}`}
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
      <HudSegmented connected ariaLabel="Thread series">
        {SERIES.map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={series === item}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSeries(item)}
            style={{ ...adaptiveModeBtnStyle('solid', series === item, layout), height: 28, fontSize: 11, padding: '0 4px' }}
          >
            {threadSeriesLabel(item)}
          </button>
        ))}
      </HudSegmented>

      {/* Size */}
      <HudSection title="Size">
        <select
          aria-label="Thread size"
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
        <HudSection title="Pitch">
          <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
            <input
              aria-label="Thread pitch"
              value={pitchOverride}
              onChange={(e) => setPitchOverride(e.target.value)}
              placeholder={formatSketchMm(pitchMm)}
              style={compactInputStyle}
            />
            <span style={hudUnitStyle}>mm</span>
            <InlineStepper
              upLabel={`Increase pitch by ${pitchStep} mm`}
              downLabel={`Decrease pitch by ${pitchStep} mm`}
              onUp={() => stepPitch(1)}
              onDown={() => stepPitch(-1)}
            />
          </div>
        </HudSection>

        <HudSection title="Depth">
          <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
            <VariableOfferInput
              aria-label="Thread depth"
              value={depth}
              onChange={(e) => setDepth(e.target.value)}
              placeholder={formatSketchMm(tooth.depth)}
              style={compactInputStyle}
            />
            <span style={hudUnitStyle}>
              <LengthUnitLabel />
            </span>
            <InlineStepper
              upLabel="Increase thread depth by 0.05 mm"
              downLabel="Decrease thread depth by 0.05 mm"
              onUp={() => stepDepth(1)}
              onDown={() => stepDepth(-1)}
            />
          </div>
        </HudSection>
      </div>

      {/* 3D-Print Clearance */}
      <HudSection title="Clearance">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <HudSegmented connected ariaLabel="Thread clearance preset">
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
              const tip =
                materialMm != null
                  ? `${printProfile!.material.name} ${item.label.toLowerCase()} clearance (${materialMm} mm)`
                  : item.title;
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
                  {item.label}
                </button>
              );
            })}
          </HudSegmented>
          <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
            <span style={{ fontSize: 10.5, color: cssVar('text-faint'), paddingLeft: 4 }}>Gap</span>
            <VariableOfferInput
              aria-label="Thread clearance"
              value={clearance}
              onChange={(e) => setClearance(e.target.value)}
              placeholder={formatSketchMm(threadClearanceMm(fit))}
              style={compactInputStyle}
            />
            <span style={hudUnitStyle}>
              <LengthUnitLabel />
            </span>
            <InlineStepper
              upLabel="Increase clearance by 0.01 mm"
              downLabel="Decrease clearance by 0.01 mm"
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
            <HudSegmented connected ariaLabel="Clearance target">
              {(
                [
                  ['split', 'Split', 'Split clearance 50/50 between shaft and hole'],
                  ['shaft', 'Keep Shaft', 'Keep shaft exact nominal size — hole absorbs full clearance'],
                  ['hole', 'Keep Hole', 'Keep hole exact nominal size — shaft absorbs full clearance'],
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
      <HudSection title="Flank">
        <HudSegmented connected ariaLabel="Thread profile">
          {PROFILES.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={profile === item.value}
              title={item.title}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setProfile(item.value)}
              style={{ ...adaptiveModeBtnStyle('solid', profile === item.value, layout), height: 26, fontSize: 11, padding: '0 4px' }}
            >
              {item.label}
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      {/* Side + Hand */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 6 }}>
        <HudSegmented connected ariaLabel="Thread side">
          <button
            type="button"
            aria-pressed={side === 'external'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSide('external')}
            style={{ ...adaptiveModeBtnStyle('solid', side === 'external', layout), height: 26, fontSize: 11, padding: '0 6px' }}
          >
            External
          </button>
          <button
            type="button"
            aria-pressed={side === 'internal'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSide('internal')}
            style={{ ...adaptiveModeBtnStyle('solid', side === 'internal', layout), height: 26, fontSize: 11, padding: '0 6px' }}
          >
            Internal
          </button>
        </HudSegmented>

        <HudSegmented connected ariaLabel="Thread hand">
          <button
            type="button"
            aria-pressed={hand === 'right'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setHand('right')}
            style={{ ...adaptiveModeBtnStyle('solid', hand === 'right', layout), height: 26, fontSize: 11, padding: '0 7px' }}
          >
            RH
          </button>
          <button
            type="button"
            aria-pressed={hand === 'left'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setHand('left')}
            style={{ ...adaptiveModeBtnStyle('solid', hand === 'left', layout), height: 26, fontSize: 11, padding: '0 7px' }}
          >
            LH
          </button>
        </HudSegmented>
      </div>

      {/* Length: Full / Flip End + Slider + Numeric Input */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <HudCheckbox checked={fullLength} onChange={setFullLength} label="Full length" />
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setFlipEnd(!flipEnd)}
          title="Measure thread length and offset from the opposite end of the cylinder"
          style={{
            ...adaptiveModeBtnStyle('solid', flipEnd, layout),
            fontSize: 11,
            padding: '3px 7px',
          }}
        >
          Flip end
        </button>
      </div>

      {face && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 6, alignItems: 'end' }}>
          <HudSection title="Start (Tip)">
            <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#f5c451', flexShrink: 0, marginLeft: 3 }} />
              <VariableOfferInput
                ref={offsetRef}
                aria-label="Thread offset"
                value={offset}
                onChange={(e) => setOffset(e.target.value)}
                placeholder="0"
                style={compactInputStyle}
              />
              <span style={hudUnitStyle}>
                <LengthUnitLabel />
              </span>
              <InlineStepper
                upLabel="Increase start offset by 0.5 mm"
                downLabel="Decrease start offset by 0.5 mm"
                onUp={() => stepOffset(1)}
                onDown={() => stepOffset(-1)}
              />
            </div>
          </HudSection>

          <HudSection title="Length">
            <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#ffffff', border: '1px solid #121418', flexShrink: 0, marginLeft: 3 }} />
              <VariableOfferInput
                ref={lengthRef}
                aria-label="Thread length"
                value={fullLength ? formatSketchMm(maxLen) : length}
                onChange={(e) => setLength(e.target.value)}
                style={compactInputStyle}
              />
              <span style={hudUnitStyle}>
                <LengthUnitLabel />
              </span>
              <InlineStepper
                upLabel="Increase thread length"
                downLabel="Decrease thread length"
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
          label="Chamfered tip"
          title="45° lead-in chamfer on the gold Start (Tip) end of the thread"
        />
        {!fullLength && (
          <HudCheckbox
            checked={shankClearance}
            onChange={setShankClearance}
            label="Shank clearance"
            title="Extend radial clearance along the unthreaded shank so partial-length bolts slide freely"
          />
        )}
        <HudCheckbox
          checked={modeled}
          onChange={setModeled}
          label="Modeled helix"
          title="Cut real helical geometry now. Turn off to defer until STEP/STL/3MF export."
        />
      </div>

      <HudActions>
        <button
          type="submit"
          disabled={commitProbing || activeFaces.length === 0}
          title={
            commitProbing
              ? 'Applying thread…'
              : activeFaces.length === 0
                ? 'Pick a cylindrical face first'
                : 'Apply thread (Enter)'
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
          {commitProbing ? 'Working…' : 'OK'}
        </button>
      </HudActions>
    </>
  );
}
