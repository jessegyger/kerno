import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { useConstructionPlaneStore } from '../construction/constructionPlaneSession';
import type { AnglePlaneAxisRef, OffsetPlaneBaseRef } from '../construction/planes';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudField,
  HudPair,
  HudSegmented,
  HudStatusPill,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import {
  hudAccent,
  hudCommitBtnStyle,
  hudModeBtnStyle,
  hudStatusPillStyle,
  hudUnitStyle,
} from './hudStyles';
import { OriginPickerMark } from './marks';
import { cssVar } from './theme';

function describeOffsetBase(base: OffsetPlaneBaseRef | null, docDatums: Record<string, { name: string }>): string {
  if (!base) return 'Click a planar face, closed sketch, or plane';
  if (base.kind === 'face') return 'Face (1)';
  if (base.kind === 'construction') return docDatums[base.planeId]?.name ?? 'Construction Plane';
  if (base.id === 'dat_plane_xy') return 'XY Plane';
  if (base.id === 'dat_plane_xz') return 'XZ Plane';
  if (base.id === 'dat_plane_yz') return 'YZ Plane';
  return docDatums[base.id]?.name ?? 'Construction Plane';
}

function describeMidplaneSide(
  slot: 1 | 2,
  side: OffsetPlaneBaseRef | null,
  docDatums: Record<string, { name: string }>,
): string {
  if (!side) return `Plane ${slot}`;
  if (side.kind === 'face') return `Plane ${slot}: Face (1)`;
  if (side.kind === 'construction') return `Plane ${slot}: ${docDatums[side.planeId]?.name ?? 'Plane'}`;
  if (side.id === 'dat_plane_xy') return `Plane ${slot}: XY`;
  if (side.id === 'dat_plane_xz') return `Plane ${slot}: XZ`;
  if (side.id === 'dat_plane_yz') return `Plane ${slot}: YZ`;
  return `Plane ${slot}: ${docDatums[side.id]?.name ?? 'Plane'}`;
}

function describeAngleAxis(axis: AnglePlaneAxisRef | null): string {
  if (!axis) return 'Click an edge, line, or axis';
  if (axis.kind === 'datumAxis') {
    if (axis.id === 'dat_axis_x') return 'X Axis';
    if (axis.id === 'dat_axis_y') return 'Y Axis';
    return 'Z Axis';
  }
  if (axis.kind === 'edge') return 'Edge (1)';
  return 'Line (1)';
}

export function ConstructionPlaneHud() {
  const active = useConstructionPlaneStore((s) => s.active);
  const tool = useConstructionPlaneStore((s) => s.tool);
  const editingId = useConstructionPlaneStore((s) => s.editingId);

  const offsetBase = useConstructionPlaneStore((s) => s.offsetBase);
  const offsetDistance = useConstructionPlaneStore((s) => s.offsetDistance);
  const offsetDistanceTyped = useConstructionPlaneStore((s) => s.offsetDistanceTyped);
  const offsetFlipped = useConstructionPlaneStore((s) => s.offsetFlipped);

  const angleAxis = useConstructionPlaneStore((s) => s.angleAxis);
  const angleValue = useConstructionPlaneStore((s) => s.angleValue);
  const angleTyped = useConstructionPlaneStore((s) => s.angleTyped);
  const angleRefPicking = useConstructionPlaneStore((s) => s.angleRefPicking);
  const midplane1 = useConstructionPlaneStore((s) => s.midplane1);
  const midplane2 = useConstructionPlaneStore((s) => s.midplane2);
  const midplanePick = useConstructionPlaneStore((s) => s.midplanePick);
  const showOriginPicker = useConstructionPlaneStore((s) => s.showOriginPicker);
  const error = useConstructionPlaneStore((s) => s.error);

  const toggleOriginPicker = useConstructionPlaneStore((s) => s.toggleOriginPicker);
  const setOffsetDistance = useConstructionPlaneStore((s) => s.setOffsetDistance);
  const flipOffset = useConstructionPlaneStore((s) => s.flipOffset);
  const setAngleRefPicking = useConstructionPlaneStore((s) => s.setAngleRefPicking);
  const setAngleValue = useConstructionPlaneStore((s) => s.setAngleValue);
  const setMidplaneSide = useConstructionPlaneStore((s) => s.setMidplaneSide);
  const setMidplanePick = useConstructionPlaneStore((s) => s.setMidplanePick);
  const commit = useConstructionPlaneStore((s) => s.commit);
  const close = useConstructionPlaneStore((s) => s.close);

  const datums = useDocumentStore((s) => s.document.datums);

  const distRef = useRef<HTMLInputElement>(null);
  const angleRef = useRef<HTMLInputElement>(null);
  const [hot, setHot] = useState(false);

  useEffect(() => {
    if (!active) return;
    if (tool === 'offset') {
      return bindDraggedInput('construction-offset-distance', () => distRef.current);
    }
    return bindDraggedInput('construction-angle-deg', () => angleRef.current);
  }, [active, tool]);

  useLayoutEffect(() => {
    if (!active) return;
    if (tool === 'offset') {
      if (!offsetBase || offsetDistanceTyped) return;
      autoFocusSelect(distRef.current);
    } else if (tool === 'angle') {
      if (!angleAxis || angleTyped) return;
      autoFocusSelect(angleRef.current);
    }
  }, [active, tool, offsetBase, offsetDistance, offsetDistanceTyped, angleAxis, angleValue, angleTyped]);

  if (!active) return null;

  const ready =
    tool === 'offset'
      ? Boolean(offsetBase)
      : tool === 'midplane'
        ? Boolean(midplane1 && midplane2)
        : Boolean(angleAxis);

  const title =
    tool === 'offset'
      ? editingId
        ? 'Edit Offset Plane'
        : 'Offset Plane'
      : tool === 'midplane'
        ? editingId
          ? 'Edit Midplane'
          : 'Midplane'
        : editingId
          ? 'Edit Plane at Angle'
          : 'Plane at Angle';

  const toolId = tool === 'offset' ? 'offsetPlane' : tool === 'midplane' ? 'midplane' : 'planeAtAngle';

  return (
    <ToolHudShell
      category="construction"
      toolId={toolId}
      title={title}
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel construction plane"
      error={error}
    >
      <ConstructionPlaneHudBody
        tool={tool}
        editingId={editingId}
        ready={ready}
        datums={datums}
        offsetBase={offsetBase}
        offsetDistance={offsetDistance}
        offsetFlipped={offsetFlipped}
        angleAxis={angleAxis}
        angleValue={angleValue}
        angleRefPicking={angleRefPicking}
        midplane1={midplane1}
        midplane2={midplane2}
        midplanePick={midplanePick}
        showOriginPicker={showOriginPicker}
        hot={hot}
        distRef={distRef}
        angleRef={angleRef}
        setHot={setHot}
        toggleOriginPicker={toggleOriginPicker}
        setOffsetDistance={setOffsetDistance}
        flipOffset={flipOffset}
        setAngleRefPicking={setAngleRefPicking}
        setAngleValue={setAngleValue}
        setMidplaneSide={setMidplaneSide}
        setMidplanePick={setMidplanePick}
      />
    </ToolHudShell>
  );
}

function ConstructionPlaneHudBody({
  tool,
  editingId,
  ready,
  datums,
  offsetBase,
  offsetDistance,
  offsetFlipped,
  angleAxis,
  angleValue,
  angleRefPicking,
  midplane1,
  midplane2,
  midplanePick,
  showOriginPicker,
  hot,
  distRef,
  angleRef,
  setHot,
  toggleOriginPicker,
  setOffsetDistance,
  flipOffset,
  setAngleRefPicking,
  setAngleValue,
  setMidplaneSide,
  setMidplanePick,
}: {
  tool: 'offset' | 'midplane' | 'angle';
  editingId: string | null;
  ready: boolean;
  datums: Record<string, { name: string }>;
  offsetBase: OffsetPlaneBaseRef | null;
  offsetDistance: string;
  offsetFlipped: boolean;
  angleAxis: AnglePlaneAxisRef | null;
  angleValue: string;
  angleRefPicking: boolean;
  midplane1: OffsetPlaneBaseRef | null;
  midplane2: OffsetPlaneBaseRef | null;
  midplanePick: 1 | 2;
  showOriginPicker: boolean;
  hot: boolean;
  distRef: React.RefObject<HTMLInputElement | null>;
  angleRef: React.RefObject<HTMLInputElement | null>;
  setHot: (hot: boolean) => void;
  toggleOriginPicker: () => void;
  setOffsetDistance: (value: string, source: 'type' | 'drag') => void;
  flipOffset: () => void;
  setAngleRefPicking: (picking: boolean) => void;
  setAngleValue: (value: string, source: 'type' | 'drag') => void;
  setMidplaneSide: (slot: 1 | 2, side: OffsetPlaneBaseRef | null) => void;
  setMidplanePick: (slot: 1 | 2) => void;
}) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';

  const originBtn = (
    <button
      type="button"
      aria-label={tool === 'angle' && !angleRefPicking ? 'Toggle origin axis picker' : 'Toggle origin plane picker'}
      aria-pressed={showOriginPicker}
      onMouseDown={(event) => event.preventDefault()}
      onClick={toggleOriginPicker}
      style={{ ...originPickerBtn(showOriginPicker), flexShrink: 0 }}
      title={
        showOriginPicker
          ? 'Hide origin picker in viewport'
          : tool === 'angle' && !angleRefPicking
            ? 'Show origin axes in viewport to pick X, Y, or Z'
            : 'Show origin planes in viewport to pick XY, XZ, or YZ'
      }
    >
      <OriginPickerMark size={16} />
    </button>
  );

  return (
    <>
      {tool === 'midplane' ? (
        <HudPair>
          <HudSegmented ariaLabel="Midplane faces" columns={2}>
            {([1, 2] as const).map((slot) => {
              const side = slot === 1 ? midplane1 : midplane2;
              const activeSlot = midplanePick === slot;
              return (
                <span key={slot} style={stepSegmentStyle(activeSlot, Boolean(side), isVertical)}>
                  <button
                    type="button"
                    aria-pressed={activeSlot}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setMidplanePick(slot)}
                    style={stepHitBtnStyle(activeSlot, Boolean(side))}
                    title={`Click to select side ${slot}`}
                  >
                    {describeMidplaneSide(slot, side, datums)}
                  </button>
                  {side ? (
                    <button
                      type="button"
                      aria-label={`Clear plane ${slot}`}
                      title={`Clear plane ${slot}`}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        setMidplaneSide(slot, null);
                      }}
                      style={clearSlotBtnStyle}
                    >
                      ×
                    </button>
                  ) : null}
                </span>
              );
            })}
          </HudSegmented>
          {originBtn}
        </HudPair>
      ) : (
        <HudPair>
          <div style={{ flex: isVertical ? 1 : undefined, minWidth: 0 }}>
            <HudStatusPill filled={ready}>
              <span
                style={{
                  padding: isVertical ? 0 : '0 6px',
                  fontSize: 12,
                  color: ready ? cssVar('text') : cssVar('text-muted'),
                }}
              >
                {tool === 'offset'
                  ? describeOffsetBase(offsetBase, datums)
                  : describeAngleAxis(angleAxis)}
              </span>
            </HudStatusPill>
          </div>
          {originBtn}
        </HudPair>
      )}

      {tool === 'offset' && offsetBase ? (
        <HudField label="Distance" hideLabelInHorizontal>
          <HudPair>
            <label style={adaptiveFieldBoxStyle('construction', hot, layout)}>
              <VariableOfferInput
                ref={distRef}
                value={offsetDistance.replace(/mm$/i, '')}
                placeholder="0"
                aria-label="Offset distance in millimeters"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHot(true)}
                onBlur={() => setHot(false)}
                onChange={(event) => setOffsetDistance(event.target.value, 'type')}
                style={adaptiveInputStyle(layout, 58, offsetDistance.replace(/mm$/i, ''))}
              />
              <span style={unitStyle}>mm</span>
            </label>

            <button
              type="button"
              aria-pressed={offsetFlipped}
              onMouseDown={(event) => event.preventDefault()}
              onClick={flipOffset}
              style={modeBtn(offsetFlipped)}
              title="Flip offset direction"
            >
              Flip
            </button>
          </HudPair>
        </HudField>
      ) : null}

      {tool === 'angle' && angleAxis ? (
        <HudField label="Angle" hideLabelInHorizontal>
          <HudPair>
            <label style={adaptiveFieldBoxStyle('construction', hot, layout)}>
              <VariableOfferInput
                ref={angleRef}
                value={angleValue.replace(/deg$/i, '').replace(/°$/i, '')}
                placeholder="0"
                aria-label="Angle in degrees"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHot(true)}
                onBlur={() => setHot(false)}
                onChange={(event) => setAngleValue(event.target.value, 'type')}
                style={adaptiveInputStyle(layout, 58, angleValue.replace(/deg$/i, '').replace(/°$/i, ''))}
              />
              <span style={unitStyle}>deg</span>
            </label>
            <button
              type="button"
              aria-pressed={angleRefPicking}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setAngleRefPicking(!angleRefPicking)}
              style={modeBtn(angleRefPicking)}
              title="Pick a planar face or plane as the 0° reference"
            >
              {angleRefPicking ? 'Click Plane…' : 'Ref Plane'}
            </button>
          </HudPair>
        </HudField>
      ) : null}

      <HudActions>
        <button
          type="submit"
          disabled={!ready}
          style={commitBtn(!ready)}
          title="Create construction plane (Enter)"
        >
          {editingId ? 'Save' : 'OK'}
        </button>
      </HudActions>
    </>
  );
}

function originPickerBtn(active: boolean): React.CSSProperties {
  const accent = hudAccent('construction');
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 28,
    height: 28,
    padding: 0,
    borderRadius: 6,
    border: `1px solid ${active ? accent : cssVar('border')}`,
    background: active ? `color-mix(in srgb, ${accent} 18%, transparent)` : cssVar('section-bg'),
    color: active ? accent : cssVar('text-faint'),
    cursor: 'pointer',
  };
}

function modeBtn(active: boolean): React.CSSProperties {
  return hudModeBtnStyle('construction', active);
}

const unitStyle: React.CSSProperties = hudUnitStyle;

function commitBtn(disabled: boolean): React.CSSProperties {
  return hudCommitBtnStyle('construction', disabled);
}

function stepSegmentStyle(active: boolean, filled: boolean, isVertical: boolean): React.CSSProperties {
  const base = hudStatusPillStyle('construction', active, filled);
  return isVertical ? { ...base, flex: '1 0 auto', justifyContent: 'space-between' } : base;
}

function stepHitBtnStyle(active: boolean, filled: boolean): React.CSSProperties {
  return {
    height: '100%',
    padding: '0 8px',
    border: 'none',
    background: 'transparent',
    color: active ? hudAccent('construction') : filled ? cssVar('text') : cssVar('text-muted'),
    fontSize: 12,
    fontWeight: 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

const clearSlotBtnStyle: React.CSSProperties = {
  height: '100%',
  padding: '0 6px 0 2px',
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 13,
  lineHeight: 1,
  cursor: 'pointer',
  flexShrink: 0,
};
