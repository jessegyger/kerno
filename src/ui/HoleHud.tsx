import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useKernelStore } from '../kernel/client';
import {
  DRILL_POINTS,
  HOLE_KINDS,
  HOLE_SIZES,
  OFFSET_MODES,
  TAP_TYPES,
  THREADS,
  holeKindLabel,
  type DrillPoint,
  type OffsetMode,
  type TapType,
  type ThreadChoice,
} from '../solid/holePresets';
import { useHoleStore } from '../solid/holeSession';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudField,
  HudPair,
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
import { hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { LengthUnitLabel } from './UnitLabel';

/** Hole uses the unified draggable ToolHudShell layout. */
export function HoleHud() {
  const active = useHoleStore((s) => s.active);
  const size = useHoleStore((s) => s.size);
  const kind = useHoleStore((s) => s.kind);
  const depthMode = useHoleStore((s) => s.depthMode);
  const depth = useHoleStore((s) => s.depth);
  const depthTyped = useHoleStore((s) => s.depthTyped);
  const diameter = useHoleStore((s) => s.diameter);
  const tap = useHoleStore((s) => s.tap);
  const thread = useHoleStore((s) => s.thread);
  const offsetMode = useHoleStore((s) => s.offsetMode);
  const offset = useHoleStore((s) => s.offset);
  const drillPoint = useHoleStore((s) => s.drillPoint);
  const reversed = useHoleStore((s) => s.reversed);
  const placementMode = useHoleStore((s) => s.placementMode);
  const spotCount = useHoleStore((s) => s.spots.length);
  const placement = useHoleStore((s) => s.placement);
  const error = useHoleStore((s) => s.error);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));
  const setSize = useHoleStore((s) => s.setSize);
  const setKind = useHoleStore((s) => s.setKind);
  const setDepthMode = useHoleStore((s) => s.setDepthMode);
  const setDepth = useHoleStore((s) => s.setDepth);
  const setDiameter = useHoleStore((s) => s.setDiameter);
  const setTap = useHoleStore((s) => s.setTap);
  const setThread = useHoleStore((s) => s.setThread);
  const setOffsetMode = useHoleStore((s) => s.setOffsetMode);
  const setOffset = useHoleStore((s) => s.setOffset);
  const setDrillPoint = useHoleStore((s) => s.setDrillPoint);
  const setPlacementMode = useHoleStore((s) => s.setPlacementMode);
  const toggleReversed = useHoleStore((s) => s.toggleReversed);
  const commit = useHoleStore((s) => s.commit);
  const close = useHoleStore((s) => s.close);

  const depthRef = useRef<HTMLInputElement>(null);
  const diameterRef = useRef<HTMLInputElement>(null);
  const [hot, setHot] = useState(false);
  const [diameterHot, setDiameterHot] = useState(false);
  const shown = error || previewError;
  const placed = placement !== null;

  useEffect(() => {
    if (!active) return;
    const unbindDepth = bindDraggedInput('hole-depth', () => depthRef.current);
    const unbindDiameter = bindDraggedInput('hole-diameter', () => diameterRef.current);
    return () => {
      unbindDepth();
      unbindDiameter();
    };
  }, [active]);

  useLayoutEffect(() => {
    const hasSelection = placement !== null || spotCount > 0;
    if (!active || depthMode !== 'blind' || depthTyped || !hasSelection) return;
    autoFocusSelect(depthRef.current);
  }, [active, depth, depthTyped, depthMode, placement, spotCount]);

  // The diameter is a controlled field updated on every drag step. Keep its text
  // selected after each render so releasing the arrow and typing replaces it.
  useLayoutEffect(() => {
    if (!active) return;
    const field = diameterRef.current;
    if (field && document.activeElement === field) field.select();
  }, [active, diameter]);

  useLayoutEffect(() => {
    if (!active || depthMode !== 'blind') return;
    const field = depthRef.current;
    if (field && document.activeElement === field) field.select();
  }, [active, depth, depthMode]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="solid"
      toolId="hole"
      title="Hole"
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel hole"
      error={shown}
    >
      <HoleHudBody
        placementKind={placement?.kind ?? null}
        placed={placed}
        size={size}
        kind={kind}
        depthMode={depthMode}
        depth={depth}
        diameter={diameter}
        tap={tap}
        thread={thread}
        offsetMode={offsetMode}
        offset={offset}
        drillPoint={drillPoint}
        placementMode={placementMode}
        spotCount={spotCount}
        reversed={reversed}
        hot={hot}
        diameterHot={diameterHot}
        depthRef={depthRef}
        diameterRef={diameterRef}
        setHot={setHot}
        setDiameterHot={setDiameterHot}
        setSize={setSize}
        setKind={setKind}
        setDepthMode={setDepthMode}
        setDepth={setDepth}
        setDiameter={setDiameter}
        setTap={setTap}
        setThread={setThread}
        setOffsetMode={setOffsetMode}
        setOffset={setOffset}
        setDrillPoint={setDrillPoint}
        setPlacementMode={setPlacementMode}
        toggleReversed={toggleReversed}
      />
    </ToolHudShell>
  );
}

function HoleProfile({ kind }: { kind: (typeof HOLE_KINDS)[number] }) {
  const d =
    kind === 'counterbore'
      ? 'M7 3 V9 H12 V25 H24 V9 H29 V3'
      : kind === 'countersink'
        ? 'M6 3 L13 12 V25 H23 V12 L30 3'
        : kind === 'heatset'
          ? 'M11 3 V8 H8 V18 H11 V25 H25 V18 H28 V8 H25 V3'
          : 'M11 3 V25 H25 V3';
  return (
    <svg width="36" height="28" viewBox="0 0 36 28" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function HoleCountPicture({ many }: { many: boolean }) {
  return (
    <svg width="36" height="18" viewBox="0 0 36 18" aria-hidden="true">
      <circle cx={many ? 8 : 18} cy="9" r="4" fill="none" stroke="currentColor" strokeWidth="1.6" />
      {many ? (
        <>
          <circle cx="18" cy="9" r="4" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="28" cy="9" r="4" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </>
      ) : null}
    </svg>
  );
}

function ChoicePicture({ d }: { d: string }) {
  return (
    <svg width="36" height="22" viewBox="0 0 36 22" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

const TAP_PICTURE: Record<TapType, { label: string; d: string }> = {
  none: { label: 'No tap', d: 'M12 4 H24 M12 4 V18 H24 V4' },
  straight: { label: 'Straight tap', d: 'M12 3 V19 H24 V3 M12 8 H24 M12 13 H24' },
  bottoming: { label: 'Bottoming tap', d: 'M12 3 V16 H24 V3 M12 8 H24 M12 12 H24 M10 19 H26' },
};

const THREAD_PICTURE: Record<ThreadChoice, { label: string; d: string }> = {
  none: { label: 'No thread', d: 'M8 11 H28' },
  coarse: { label: 'Coarse thread', d: 'M4 16 L10 6 L16 16 L22 6 L28 16 L34 6' },
  fine: { label: 'Fine thread', d: 'M3 15 L6 7 L9 15 L12 7 L15 15 L18 7 L21 15 L24 7 L27 15 L30 7 L33 15' },
};

const OFFSET_PICTURE: Record<OffsetMode, { label: string; d: string }> = {
  none: { label: 'No offset', d: 'M6 4 H30 M12 4 V18 H24 V4' },
  offset: { label: 'Offset hole', d: 'M6 3 H30 M12 9 V19 H24 V9' },
};

const POINT_PICTURE: Record<DrillPoint, { label: string; d: string }> = {
  flat: { label: 'Flat drill point', d: 'M10 3 V16 H26 V3' },
  '118': { label: '118 degree drill point', d: 'M10 3 V10 L18 18 L26 10 V3' },
  '135': { label: '135 degree drill point', d: 'M8 3 V12 L18 18 L28 12 V3' },
};

function HoleHudBody({
  placementKind,
  placed,
  size,
  kind,
  depthMode,
  depth,
  diameter,
  tap,
  thread,
  offsetMode,
  offset,
  drillPoint,
  placementMode,
  spotCount,
  reversed,
  hot,
  diameterHot,
  depthRef,
  diameterRef,
  setHot,
  setDiameterHot,
  setSize,
  setKind,
  setDepthMode,
  setDepth,
  setDiameter,
  setTap,
  setThread,
  setOffsetMode,
  setOffset,
  setDrillPoint,
  setPlacementMode,
  toggleReversed,
}: {
  placementKind: string | null;
  placed: boolean;
  size: (typeof HOLE_SIZES)[number];
  kind: (typeof HOLE_KINDS)[number];
  depthMode: 'through' | 'blind';
  depth: string;
  diameter: string;
  tap: TapType;
  thread: ThreadChoice;
  offsetMode: OffsetMode;
  offset: string;
  drillPoint: DrillPoint;
  placementMode: 'single' | 'multiple';
  spotCount: number;
  reversed: boolean;
  hot: boolean;
  diameterHot: boolean;
  depthRef: React.RefObject<HTMLInputElement | null>;
  diameterRef: React.RefObject<HTMLInputElement | null>;
  setHot: (hot: boolean) => void;
  setDiameterHot: (hot: boolean) => void;
  setSize: (size: (typeof HOLE_SIZES)[number]) => void;
  setKind: (kind: (typeof HOLE_KINDS)[number]) => void;
  setDepthMode: (mode: 'through' | 'blind') => void;
  setDepth: (value: string, source: 'type' | 'drag') => void;
  setDiameter: (value: string, source: 'type' | 'drag') => void;
  setTap: (tap: TapType) => void;
  setThread: (thread: ThreadChoice) => void;
  setOffsetMode: (mode: OffsetMode) => void;
  setOffset: (value: string, source: 'type' | 'drag') => void;
  setDrillPoint: (point: DrillPoint) => void;
  setPlacementMode: (mode: 'single' | 'multiple') => void;
  toggleReversed: () => void;
}) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';

  return (
    <>
      <HudStatusPill filled={placed}>
        <span
          style={{
            padding: isVertical ? 0 : '0 6px',
            fontSize: 12,
            color: placed ? cssVar('text') : cssVar('text-muted'),
          }}
        >
          {placementMode === 'multiple' && spotCount > 0
            ? `${spotCount} hole${spotCount === 1 ? '' : 's'}`
            : placementKind === 'onSketch'
              ? 'Sketch line'
              : placementKind === 'sketchPoint'
                ? 'Sketch point'
                : placed
                  ? 'Face'
                  : 'Click a face or point'}
        </span>
      </HudStatusPill>

      <HudField label="Diameter" hideLabelInHorizontal>
        <label style={adaptiveFieldBoxStyle('solid', diameterHot, layout)}>
          <VariableOfferInput
            ref={diameterRef}
            value={diameter.replace(/mm$/i, '')}
            placeholder="0"
            aria-label="Hole diameter in millimeters"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            onFocus={() => setDiameterHot(true)}
            onBlur={() => setDiameterHot(false)}
            onChange={(event) => setDiameter(event.target.value, 'type')}
            style={adaptiveInputStyle(layout, 52, diameter.replace(/mm$/i, ''))}
          />
          <LengthUnitLabel style={hudUnitStyle} />
        </label>
      </HudField>

      <HudSection title="Depth" divided={false}>
        <HudSegmented ariaLabel="Hole depth">
          <button
            type="button"
            aria-pressed={depthMode === 'through'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setDepthMode('through')}
            style={adaptiveModeBtnStyle('solid', depthMode === 'through', layout)}
          >
            Through
          </button>
          <button
            type="button"
            aria-pressed={depthMode === 'blind'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setDepthMode('blind')}
            style={adaptiveModeBtnStyle('solid', depthMode === 'blind', layout)}
          >
            Blind
          </button>
        </HudSegmented>
      </HudSection>

      {depthMode === 'blind' ? (
        <HudField label="Depth" hideLabelInHorizontal>
          <HudPair>
            <label style={adaptiveFieldBoxStyle('solid', hot, layout)}>
              <VariableOfferInput
                ref={depthRef}
                value={depth.replace(/mm$/i, '')}
                placeholder="0"
                aria-label="Hole depth in millimeters"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHot(true)}
                onBlur={() => setHot(false)}
                onChange={(event) => setDepth(event.target.value, 'type')}
                style={adaptiveInputStyle(layout, 52, depth.replace(/mm$/i, ''))}
              />
              <LengthUnitLabel style={hudUnitStyle} />
            </label>

            <button
              type="button"
              aria-pressed={reversed}
              onMouseDown={(event) => event.preventDefault()}
              onClick={toggleReversed}
              style={{ ...hudModeBtnStyle('solid', reversed), flexShrink: 0 }}
            >
              Flip
            </button>
          </HudPair>
        </HudField>
      ) : (
        <HudPair>
          <button
            type="button"
            aria-pressed={reversed}
            onMouseDown={(event) => event.preventDefault()}
            onClick={toggleReversed}
            style={adaptiveModeBtnStyle('solid', reversed, layout)}
          >
            Flip
          </button>
        </HudPair>
      )}

      <HudSection title="Size" divided={false}>
        <HudSegmented ariaLabel="Hole size">
          {HOLE_SIZES.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={size === item}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setSize(item)}
              style={adaptiveModeBtnStyle('solid', size === item, layout)}
            >
              {item}
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      <HudSection title="Place" divided={false}>
        <HudSegmented ariaLabel="Hole placement">
          {(['single', 'multiple'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-label={mode === 'single' ? 'Single hole' : 'Multiple holes'}
              aria-pressed={placementMode === mode}
              title={mode === 'single' ? 'Single hole' : 'Multiple holes'}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPlacementMode(mode)}
              style={{ ...adaptiveModeBtnStyle('solid', placementMode === mode, layout), padding: 4 }}
            >
              <HoleCountPicture many={mode === 'multiple'} />
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      <HudSection title="Type" divided={false}>
        <HudSegmented ariaLabel="Hole kind">
          {HOLE_KINDS.map((item) => (
            <button
              key={item}
              type="button"
              aria-label={holeKindLabel(item)}
              aria-pressed={kind === item}
              title={holeKindLabel(item)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setKind(item)}
              style={{
                ...adaptiveModeBtnStyle('solid', kind === item, layout),
                height: 46,
                minHeight: 46,
                padding: '6px 4px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <HoleProfile kind={item} />
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      <HudSection title="Tap" divided={false}>
        <HudSegmented ariaLabel="Tap type">
          {TAP_TYPES.map((item) => (
            <button
              key={item}
              type="button"
              aria-label={TAP_PICTURE[item].label}
              aria-pressed={tap === item}
              title={TAP_PICTURE[item].label}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setTap(item)}
              style={{ ...adaptiveModeBtnStyle('solid', tap === item, layout), padding: 4 }}
            >
              <ChoicePicture d={TAP_PICTURE[item].d} />
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      <HudSection title="Thread" divided={false}>
        <HudSegmented ariaLabel="Thread">
          {THREADS.map((item) => (
            <button
              key={item}
              type="button"
              aria-label={THREAD_PICTURE[item].label}
              aria-pressed={thread === item}
              title={THREAD_PICTURE[item].label}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setThread(item)}
              style={{ ...adaptiveModeBtnStyle('solid', thread === item, layout), padding: 4 }}
            >
              <ChoicePicture d={THREAD_PICTURE[item].d} />
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      <HudSection title="Offset" divided={false}>
        <HudSegmented ariaLabel="Offset">
          {OFFSET_MODES.map((item) => (
            <button
              key={item}
              type="button"
              aria-label={OFFSET_PICTURE[item].label}
              aria-pressed={offsetMode === item}
              title={OFFSET_PICTURE[item].label}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setOffsetMode(item)}
              style={{ ...adaptiveModeBtnStyle('solid', offsetMode === item, layout), padding: 4 }}
            >
              <ChoicePicture d={OFFSET_PICTURE[item].d} />
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      {offsetMode === 'offset' ? (
        <HudField label="Offset" hideLabelInHorizontal>
          <label style={adaptiveFieldBoxStyle('solid', false, layout)}>
            <VariableOfferInput
              value={offset.replace(/mm$/i, '')}
              placeholder="0"
              aria-label="Hole offset in millimeters"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setOffset(event.target.value, 'type')}
              style={adaptiveInputStyle(layout, 52, offset.replace(/mm$/i, ''))}
            />
            <LengthUnitLabel style={hudUnitStyle} />
          </label>
        </HudField>
      ) : null}

      <HudSection title="Point" divided={false}>
        <HudSegmented ariaLabel="Drill point">
          {DRILL_POINTS.map((item) => (
            <button
              key={item}
              type="button"
              aria-label={POINT_PICTURE[item].label}
              aria-pressed={drillPoint === item}
              title={POINT_PICTURE[item].label}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setDrillPoint(item)}
              style={{ ...adaptiveModeBtnStyle('solid', drillPoint === item, layout), padding: 4 }}
            >
              <ChoicePicture d={POINT_PICTURE[item].d} />
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      <HudActions>
        <button type="submit" style={hudCommitBtnStyle('solid')} title="Apply hole (Enter)">
          Apply
        </button>
      </HudActions>
    </>
  );
}
