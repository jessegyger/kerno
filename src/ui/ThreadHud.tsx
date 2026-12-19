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
  threadHasOpenFarEnd,
  threadLengthArrowGeometry,
  useThreadStore,
  type ExistingThreadOption,
  type ThreadFacePick,
} from '../solid/threadSession';
import { useKernelStore } from '../kernel/client';
import { formatSketchMm } from '../sketch/snaps';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudCheckbox,
  HudField,
  HudSection,
  HudSegmented,
  HudStatusPill,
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

const SERIES: ThreadSeries[] = ['print', 'metric', 'unc', 'unf'];

const FITS: { value: ThreadFit; label: string; title: string }[] = [
  { value: 'exact', label: '0', title: 'Exact (0.00 mm radial clearance)' },
  { value: 'snug', label: 'Snug', title: 'Snug 3D-print fit (0.08 mm radial clearance)' },
  { value: 'standard', label: 'Std', title: 'Standard 3D-print fit (0.15 mm radial clearance)' },
  { value: 'loose', label: 'Loose', title: 'Loose 3D-print fit (0.25 mm radial clearance)' },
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
  const profile = useThreadStore((s) => s.profile);
  const modeled = useThreadStore((s) => s.modeled);
  const fullLength = useThreadStore((s) => s.fullLength);
  const length = useThreadStore((s) => s.length);
  const offset = useThreadStore((s) => s.offset);
  const flipEnd = useThreadStore((s) => s.flipEnd);
  const leadIn = useThreadStore((s) => s.leadIn);
  const leadOut = useThreadStore((s) => s.leadOut);
  const shankClearance = useThreadStore((s) => s.shankClearance);
  const face = useThreadStore((s) => s.face);
  const faces = useThreadStore((s) => s.faces);
  const mateFace = useThreadStore((s) => s.mateFace);
  const suggestedMate = useThreadStore((s) => s.suggestedMate);
  const suggestedMates = useThreadStore((s) => s.suggestedMates);
  const pickingMate = useThreadStore((s) => s.pickingMate);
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
  const setProfile = useThreadStore((s) => s.setProfile);
  const setModeled = useThreadStore((s) => s.setModeled);
  const setFullLength = useThreadStore((s) => s.setFullLength);
  const setLength = useThreadStore((s) => s.setLength);
  const setOffset = useThreadStore((s) => s.setOffset);
  const setFlipEnd = useThreadStore((s) => s.setFlipEnd);
  const setLeadIn = useThreadStore((s) => s.setLeadIn);
  const setLeadOut = useThreadStore((s) => s.setLeadOut);
  const setShankClearance = useThreadStore((s) => s.setShankClearance);
  const setDraggingLength = useThreadStore((s) => s.setDraggingLength);
  const clearFace = useThreadStore((s) => s.clearFace);
  const setPickingMate = useThreadStore((s) => s.setPickingMate);
  const setXray = useThreadStore((s) => s.setXray);
  const acceptAllSuggestedMates = useThreadStore((s) => s.acceptAllSuggestedMates);
  const matchExistingThread = useThreadStore((s) => s.matchExistingThread);
  const commit = useThreadStore((s) => s.commit);
  const close = useThreadStore((s) => s.close);

  const lengthRef = useRef<HTMLInputElement>(null);
  const shown = error || previewError;

  useEffect(() => {
    if (!active) return;
    return bindDraggedInput('thread-length', () => lengthRef.current);
  }, [active]);

  useLayoutEffect(() => {
    if (!active || fullLength) return;
    autoFocusSelect(lengthRef.current);
  }, [active, fullLength]);

  if (!active) return null;

  const existing = existingThreadOptions(editingId);

  return (
    <ToolHudShell
      category="solid"
      toolId="thread"
      title={editingId ? 'Edit Thread' : 'Thread'}
      onSubmit={commit}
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
        profile={profile}
        modeled={modeled}
        fullLength={fullLength}
        length={length}
        offset={offset}
        flipEnd={flipEnd}
        leadIn={leadIn}
        leadOut={leadOut}
        shankClearance={shankClearance}
        face={face}
        faces={faces}
        mateFace={mateFace}
        suggestedMate={suggestedMate}
        suggestedMates={suggestedMates}
        pickingMate={pickingMate}
        xray={xray}
        commitProbing={commitProbing}
        existingThreads={existing}
        lengthRef={lengthRef}
        setSeries={setSeries}
        setSize={setSize}
        setPitchOverride={setPitchOverride}
        setSide={setSide}
        setHand={setHand}
        setFit={setFit}
        setClearance={setClearance}
        setProfile={setProfile}
        setModeled={setModeled}
        setFullLength={setFullLength}
        setLength={setLength}
        setOffset={setOffset}
        setFlipEnd={setFlipEnd}
        setLeadIn={setLeadIn}
        setLeadOut={setLeadOut}
        setShankClearance={setShankClearance}
        setDraggingLength={setDraggingLength}
        clearFace={clearFace}
        setPickingMate={setPickingMate}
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
  profile,
  modeled,
  fullLength,
  length,
  offset,
  flipEnd,
  leadIn,
  leadOut,
  shankClearance,
  face,
  faces,
  mateFace,
  suggestedMate,
  suggestedMates,
  pickingMate,
  xray,
  commitProbing,
  existingThreads,
  lengthRef,
  setSeries,
  setSize,
  setPitchOverride,
  setSide,
  setHand,
  setFit,
  setClearance,
  setProfile,
  setModeled,
  setFullLength,
  setLength,
  setOffset,
  setFlipEnd,
  setLeadIn,
  setLeadOut,
  setShankClearance,
  setDraggingLength,
  clearFace,
  setPickingMate,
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
  profile: ThreadProfile;
  modeled: boolean;
  fullLength: boolean;
  length: string;
  offset: string;
  flipEnd: boolean;
  leadIn: boolean;
  leadOut: boolean;
  shankClearance: boolean;
  face: ThreadFacePick | null;
  faces: readonly ThreadFacePick[];
  mateFace: ThreadFacePick | null;
  suggestedMate: ThreadFacePick | null;
  suggestedMates: readonly ThreadFacePick[];
  pickingMate: boolean;
  xray: boolean;
  commitProbing: boolean;
  existingThreads: ExistingThreadOption[];
  lengthRef: React.RefObject<HTMLInputElement | null>;
  setSeries: (series: ThreadSeries) => void;
  setSize: (size: string) => void;
  setPitchOverride: (pitch: string) => void;
  setSide: (side: ThreadSide) => void;
  setHand: (hand: ThreadHand) => void;
  setFit: (fit: ThreadFit) => void;
  setClearance: (clearance: string) => void;
  setProfile: (profile: ThreadProfile) => void;
  setModeled: (modeled: boolean) => void;
  setFullLength: (fullLength: boolean) => void;
  setLength: (length: string) => void;
  setOffset: (offset: string) => void;
  setFlipEnd: (flipEnd: boolean) => void;
  setLeadIn: (leadIn: boolean) => void;
  setLeadOut: (leadOut: boolean) => void;
  setShankClearance: (shankClearance: boolean) => void;
  setDraggingLength: (dragging: boolean) => void;
  clearFace: () => void;
  setPickingMate: (picking: boolean) => void;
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
  const tooth = threadToothGeometry(
    pitchMm,
    profile,
    fit,
    customClear != null && Number.isFinite(customClear) && customClear >= 0 ? customClear : null,
  );
  const arrowGeom = threadLengthArrowGeometry({ face: primaryFace, fullLength, length, offset, flipEnd });
  const maxLen = arrowGeom?.maxDistance ?? 50;
  const curLen = arrowGeom?.distance ?? (Number(length) || maxLen);
  const turns = curLen / Math.max(0.2, pitchMm);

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
          <HudStatusPill>
            {activeFaces.length > 0 ? (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={clearFace}
                title="Clear selected faces (or click a face in viewport to toggle it)"
                style={{
                  ...adaptiveModeBtnStyle('solid', true, layout),
                  maxWidth: 165,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {selectionLabel} ×
              </button>
            ) : (
              <span style={{ fontSize: 12, color: cssVar('text-faint') }}>Pick a cylinder face</span>
            )}
          </HudStatusPill>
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
            fontSize: 10.5,
            padding: '3px 6px',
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
      <HudSegmented ariaLabel="Thread series">
        {SERIES.map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={series === item}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSeries(item)}
            style={adaptiveModeBtnStyle('solid', series === item, layout)}
          >
            {threadSeriesLabel(item)}
          </button>
        ))}
      </HudSegmented>

      {/* Size & Pitch */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 86px', gap: 6, alignItems: 'end' }}>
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

        <HudSection title="Pitch">
          <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 3 }}>
            <input
              aria-label="Thread pitch"
              value={pitchOverride}
              onChange={(e) => setPitchOverride(e.target.value)}
              placeholder={formatSketchMm(pitchMm)}
              style={{ ...adaptiveInputStyle(layout, 42, pitchOverride), flex: 1, minWidth: 0 }}
            />
            <span style={hudUnitStyle}>mm</span>
          </div>
        </HudSection>
      </div>

      {/* 3D-Print Clearance */}
      <HudSection title="Clearance">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <HudSegmented ariaLabel="Thread clearance preset">
            {FITS.map((item) => (
              <button
                key={item.value}
                type="button"
                aria-pressed={!clearance.trim() && fit === item.value}
                title={item.title}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setFit(item.value)}
                style={adaptiveModeBtnStyle('solid', !clearance.trim() && fit === item.value, layout)}
              >
                {item.label}
              </button>
            ))}
          </HudSegmented>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 4, flex: 1, minWidth: 0 }}>
              <span style={{ fontSize: 10.5, color: cssVar('text-faint'), paddingLeft: 4 }}>Gap</span>
              <VariableOfferInput
                aria-label="Thread clearance"
                value={clearance}
                onChange={(e) => setClearance(e.target.value)}
                placeholder={formatSketchMm(threadClearanceMm(fit))}
                style={{ ...adaptiveInputStyle(layout, 42, clearance), flex: 1 }}
              />
              <span style={hudUnitStyle}>
                <LengthUnitLabel />
              </span>
            </div>
            <button
              type="button"
              aria-label="Decrease clearance by 0.01 mm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const cur = customClear != null && Number.isFinite(customClear) ? customClear : threadClearanceMm(fit);
                const next = Math.max(0, Math.round((cur - 0.01) * 100) / 100);
                setClearance(formatSketchMm(next));
              }}
              style={{
                ...adaptiveModeBtnStyle('solid', false, layout),
                flex: '0 0 auto',
                padding: '3px 7px',
                fontSize: 12,
                lineHeight: 1,
              }}
            >
              −
            </button>
            <button
              type="button"
              aria-label="Increase clearance by 0.01 mm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const cur = customClear != null && Number.isFinite(customClear) ? customClear : threadClearanceMm(fit);
                const next = Math.round((cur + 0.01) * 100) / 100;
                setClearance(formatSketchMm(next));
              }}
              style={{
                ...adaptiveModeBtnStyle('solid', false, layout),
                flex: '0 0 auto',
                padding: '3px 7px',
                fontSize: 12,
                lineHeight: 1,
              }}
            >
              +
            </button>
          </div>
        </div>
      </HudSection>

      {/* Flank angle profile */}
      <HudSection title="Flank">
        <HudSegmented ariaLabel="Thread profile">
          {PROFILES.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={profile === item.value}
              title={item.title}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setProfile(item.value)}
              style={adaptiveModeBtnStyle('solid', profile === item.value, layout)}
            >
              {item.label}
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      {/* Side + Hand */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 6 }}>
        <HudSegmented ariaLabel="Thread side">
          <button
            type="button"
            aria-pressed={side === 'external'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSide('external')}
            style={adaptiveModeBtnStyle('solid', side === 'external', layout)}
          >
            External
          </button>
          <button
            type="button"
            aria-pressed={side === 'internal'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSide('internal')}
            style={adaptiveModeBtnStyle('solid', side === 'internal', layout)}
          >
            Internal
          </button>
        </HudSegmented>

        <HudSegmented ariaLabel="Thread hand">
          <button
            type="button"
            aria-pressed={hand === 'right'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setHand('right')}
            style={adaptiveModeBtnStyle('solid', hand === 'right', layout)}
          >
            RH
          </button>
          <button
            type="button"
            aria-pressed={hand === 'left'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setHand('left')}
            style={adaptiveModeBtnStyle('solid', hand === 'left', layout)}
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <HudField label="Length">
            <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 4 }}>
              <VariableOfferInput
                ref={lengthRef}
                aria-label="Thread length"
                value={fullLength ? formatSketchMm(maxLen) : length}
                onChange={(e) => setLength(e.target.value)}
                style={{ ...adaptiveInputStyle(layout, 52, length), flex: 1 }}
              />
              <span style={hudUnitStyle}>
                <LengthUnitLabel />
              </span>
            </div>
          </HudField>
          <input
            type="range"
            aria-label="Thread length slider"
            min={0.5}
            max={Math.max(1, maxLen)}
            step={0.05}
            value={Math.min(maxLen, Math.max(0.5, curLen))}
            onPointerDown={() => setDraggingLength(true)}
            onPointerUp={() => setDraggingLength(false)}
            onBlur={() => setDraggingLength(false)}
            onChange={(e) => setLength(formatSketchMm(Number(e.target.value)))}
            style={{ width: '100%', accentColor: cssVar('solid-accent'), margin: 0 }}
          />
        </div>
      )}

      <HudField label="Offset">
        <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 4 }}>
          <VariableOfferInput
            aria-label="Thread offset"
            value={offset}
            onChange={(e) => setOffset(e.target.value)}
            placeholder="0"
            style={{ ...adaptiveInputStyle(layout, 52, offset), flex: 1 }}
          />
          <span style={hudUnitStyle}>
            <LengthUnitLabel />
          </span>
        </div>
      </HudField>

      {/* Tip chamfer + shank clearance */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <HudCheckbox
          checked={leadIn}
          onChange={setLeadIn}
          label="Chamfered tip"
          title="45° lead-in chamfer on the open tip of the bolt (or mouth of the hole) for easy engagement"
        />
        {threadHasOpenFarEnd({ face: primaryFace, side, flipEnd }) && (
          <HudCheckbox
            checked={leadOut}
            onChange={setLeadOut}
            label="Far chamfer"
            title="45° exit chamfer at the far open end of the thread"
          />
        )}
        {!fullLength && (
          <HudCheckbox
            checked={shankClearance}
            onChange={setShankClearance}
            label="Clearance on shank"
            title="Extend radial clearance along the unthreaded shank so partial-length bolts slide freely into the hole"
          />
        )}
      </div>

      <HudCheckbox
        checked={modeled}
        onChange={setModeled}
        label="Modeled helix"
        title="Cut real helical geometry now. Turn off to defer until STEP/STL/3MF export."
      />

      {/* Live spec readout */}
      <div style={{ fontSize: 11, color: cssVar('text-faint'), lineHeight: 1.35 }}>
        {`P ${formatSketchMm(pitchMm)} · ${tooth.flankAngleDeg}° flank · Depth ${formatSketchMm(tooth.depth)} · Gap ${formatSketchMm(tooth.clearance)} mm`}
        {face ? ` · ${turns.toFixed(1)} turns` : ''}
        {!modeled ? ' · Deferred (realized on export)' : ''}
      </div>

      <HudActions>
        <button
          type="submit"
          disabled={commitProbing}
          style={{
            ...hudCommitBtnStyle('solid'),
            ...(commitProbing ? { opacity: 0.65, cursor: 'wait' } : {}),
          }}
        >
          {commitProbing ? 'Working…' : 'OK'}
        </button>
      </HudActions>
    </>
  );
}
