import React, { useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import {
  threadSeriesLabel,
  threadSizesFor,
  type ThreadFit,
  type ThreadHand,
  type ThreadProfile,
  type ThreadSeries,
  type ThreadSide,
} from '../solid/threadPresets';
import { useThreadStore } from '../solid/threadSession';
import { useKernelStore } from '../kernel/client';
import { autoFocusSelect } from './dragInput';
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

const SERIES: ThreadSeries[] = ['metric', 'unc', 'unf', 'print'];
const FITS: { value: ThreadFit; label: string }[] = [
  { value: 'close', label: 'Close' },
  { value: 'standard', label: 'Std' },
  { value: 'loose', label: 'Loose' },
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
  const side = useThreadStore((s) => s.side);
  const hand = useThreadStore((s) => s.hand);
  const fit = useThreadStore((s) => s.fit);
  const profile = useThreadStore((s) => s.profile);
  const modeled = useThreadStore((s) => s.modeled);
  const fullLength = useThreadStore((s) => s.fullLength);
  const length = useThreadStore((s) => s.length);
  const offset = useThreadStore((s) => s.offset);
  const face = useThreadStore((s) => s.face);
  const error = useThreadStore((s) => s.error);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));
  const setSeries = useThreadStore((s) => s.setSeries);
  const setSize = useThreadStore((s) => s.setSize);
  const setSide = useThreadStore((s) => s.setSide);
  const setHand = useThreadStore((s) => s.setHand);
  const setFit = useThreadStore((s) => s.setFit);
  const setProfile = useThreadStore((s) => s.setProfile);
  const setModeled = useThreadStore((s) => s.setModeled);
  const setFullLength = useThreadStore((s) => s.setFullLength);
  const setLength = useThreadStore((s) => s.setLength);
  const setOffset = useThreadStore((s) => s.setOffset);
  const clearFace = useThreadStore((s) => s.clearFace);
  const commit = useThreadStore((s) => s.commit);
  const close = useThreadStore((s) => s.close);

  const lengthRef = useRef<HTMLInputElement>(null);
  const shown = error || previewError;

  useLayoutEffect(() => {
    if (!active || fullLength) return;
    autoFocusSelect(lengthRef.current);
  }, [active, fullLength]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="solid"
      toolId="thread"
      title={editingId ? 'Edit Thread' : 'Thread'}
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel thread"
      error={shown}
      verticalWidth={260}
      minWidth={248}
      forceVertical
    >
      <ThreadHudBody
        series={series}
        size={size}
        side={side}
        hand={hand}
        fit={fit}
        profile={profile}
        modeled={modeled}
        fullLength={fullLength}
        length={length}
        offset={offset}
        faceLabel={face?.label ?? null}
        lengthRef={lengthRef}
        setSeries={setSeries}
        setSize={setSize}
        setSide={setSide}
        setHand={setHand}
        setFit={setFit}
        setProfile={setProfile}
        setModeled={setModeled}
        setFullLength={setFullLength}
        setLength={setLength}
        setOffset={setOffset}
        clearFace={clearFace}
      />
    </ToolHudShell>
  );
}

function ThreadHudBody({
  series,
  size,
  side,
  hand,
  fit,
  profile,
  modeled,
  fullLength,
  length,
  offset,
  faceLabel,
  lengthRef,
  setSeries,
  setSize,
  setSide,
  setHand,
  setFit,
  setProfile,
  setModeled,
  setFullLength,
  setLength,
  setOffset,
  clearFace,
}: {
  series: ThreadSeries;
  size: string;
  side: ThreadSide;
  hand: ThreadHand;
  fit: ThreadFit;
  profile: ThreadProfile;
  modeled: boolean;
  fullLength: boolean;
  length: string;
  offset: string;
  faceLabel: string | null;
  lengthRef: React.RefObject<HTMLInputElement | null>;
  setSeries: (series: ThreadSeries) => void;
  setSize: (size: string) => void;
  setSide: (side: ThreadSide) => void;
  setHand: (hand: ThreadHand) => void;
  setFit: (fit: ThreadFit) => void;
  setProfile: (profile: ThreadProfile) => void;
  setModeled: (modeled: boolean) => void;
  setFullLength: (fullLength: boolean) => void;
  setLength: (length: string) => void;
  setOffset: (offset: string) => void;
  clearFace: () => void;
}) {
  const layout = useHudLayout();
  const sizes = threadSizesFor(series);

  return (
    <>
      <HudStatusPill>
        {faceLabel ? (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={clearFace}
            title="Clear face"
            style={{
              ...adaptiveModeBtnStyle('solid', true, layout),
              maxWidth: 180,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {faceLabel} ×
          </button>
        ) : (
          <span style={{ fontSize: 12, color: cssVar('text-faint') }}>Pick a cylinder face</span>
        )}
      </HudStatusPill>

      <HudSection title="Series">
        <select
          aria-label="Thread series"
          value={series}
          onChange={(e) => setSeries(e.target.value as ThreadSeries)}
          style={selectStyle}
        >
          {SERIES.map((item) => (
            <option key={item} value={item}>
              {threadSeriesLabel(item)}
            </option>
          ))}
        </select>
      </HudSection>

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

      <HudSegmented ariaLabel="Thread fit">
        {FITS.map((item) => (
          <button
            key={item.value}
            type="button"
            aria-pressed={fit === item.value}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setFit(item.value)}
            style={adaptiveModeBtnStyle('solid', fit === item.value, layout)}
          >
            {item.label}
          </button>
        ))}
      </HudSegmented>

      <HudSegmented ariaLabel="Thread profile">
        <button
          type="button"
          aria-pressed={profile === 'sharp'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setProfile('sharp')}
          style={adaptiveModeBtnStyle('solid', profile === 'sharp', layout)}
        >
          Sharp
        </button>
        <button
          type="button"
          aria-pressed={profile === 'print'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setProfile('print')}
          style={adaptiveModeBtnStyle('solid', profile === 'print', layout)}
        >
          Print
        </button>
      </HudSegmented>

      <HudCheckbox
        checked={modeled}
        onChange={setModeled}
        label="Modeled helix"
        title="When off, the thread stays deferred until export or print. Preview still shows grooves."
      />

      <HudCheckbox checked={fullLength} onChange={setFullLength} label="Full length" />

      {!fullLength && (
        <HudField label="Length">
          <div style={{ ...adaptiveFieldBoxStyle('solid', false, layout), display: 'flex', alignItems: 'center', gap: 4 }}>
            <VariableOfferInput
              ref={lengthRef}
              aria-label="Thread length"
              value={length}
              onChange={(e) => setLength(e.target.value)}
              style={{ ...adaptiveInputStyle(layout, 52, length), flex: 1 }}
            />
            <span style={hudUnitStyle}>
              <LengthUnitLabel />
            </span>
          </div>
        </HudField>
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

      <div style={{ fontSize: 11, color: cssVar('text-faint'), lineHeight: 1.35, minHeight: 30 }}>
        {modeled
          ? 'Modeled — helix cuts the solid now. Viewport shows the live groove preview.'
          : 'Deferred — grooves preview now; STEP/STL/3MF realize the helix on export.'}
      </div>

      <HudActions>
        <button type="submit" style={hudCommitBtnStyle('solid')}>
          OK
        </button>
      </HudActions>
    </>
  );
}
