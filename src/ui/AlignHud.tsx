import React from 'react';
import { ArrowLeftRight, RotateCw, X } from 'lucide-react';
import { useAlignStore } from '../solid/alignSession';
import { ToolHudShell } from './ToolHudShell';
import { cssVar } from './theme';

export const AlignHud: React.FC = () => {
  const active = useAlignStore((s) => s.active);
  const pickSlot = useAlignStore((s) => s.pickSlot);
  const from = useAlignStore((s) => s.from);
  const to = useAlignStore((s) => s.to);
  const flip = useAlignStore((s) => s.flip);
  const angleDeg = useAlignStore((s) => s.angleDeg);
  const capturePosition = useAlignStore((s) => s.capturePosition);
  const error = useAlignStore((s) => s.error);

  const setPickSlot = useAlignStore((s) => s.setPickSlot);
  const clearFrom = useAlignStore((s) => s.clearFrom);
  const clearTo = useAlignStore((s) => s.clearTo);
  const toggleFlip = useAlignStore((s) => s.toggleFlip);
  const rotate90 = useAlignStore((s) => s.rotate90);
  const setAngleDeg = useAlignStore((s) => s.setAngleDeg);
  const setCapturePosition = useAlignStore((s) => s.setCapturePosition);
  const commit = useAlignStore((s) => s.commit);
  const close = useAlignStore((s) => s.close);

  if (!active) return null;

  const ready = Boolean(from && to);

  const rowStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  };

  const pickBtnStyle = (selected: boolean, hasValue: boolean, accent: string): React.CSSProperties => ({
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    padding: '5px 8px',
    borderRadius: 6,
    border: `1px solid ${selected ? accent : hasValue ? cssVar('border-strong') : cssVar('border')}`,
    background: selected ? cssVar('accent-soft') : cssVar('section-bg'),
    color: hasValue ? cssVar('text') : cssVar('text-muted'),
    fontSize: 11.5,
    fontWeight: hasValue ? 500 : 400,
    cursor: 'pointer',
    fontFamily: 'inherit',
    textAlign: 'left',
  });

  const actionBtnStyle = (pressed: boolean): React.CSSProperties => ({
    flex: 1,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    padding: '5px 8px',
    borderRadius: 6,
    border: `1px solid ${pressed ? cssVar('accent') : cssVar('border-strong')}`,
    background: pressed ? cssVar('accent-soft') : cssVar('section-bg'),
    color: pressed ? cssVar('accent') : cssVar('text'),
    fontSize: 11.5,
    fontWeight: 500,
    cursor: 'pointer',
    fontFamily: 'inherit',
  });

  return (
    <ToolHudShell
      category="solid"
      toolId="align"
      title="Align"
      autoHeight
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel align"
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
        <div style={{ fontSize: 11, color: cssVar('text-muted'), lineHeight: 1.4 }}>
          {!from
            ? 'Click a face, cylinder, edge, or corner on the body to move.'
            : !to
              ? 'Click a target face, cylinder, edge, or corner to align onto.'
              : 'Use Flip or Angle to adjust orientation, then click OK.'}
        </div>

        {/* From selector */}
        <div style={rowStyle}>
          <span style={{ fontSize: 11.5, fontWeight: 600, color: '#38bdf8', width: 42, flexShrink: 0 }}>From</span>
          <button
            type="button"
            onClick={() => setPickSlot('from')}
            style={pickBtnStyle(pickSlot === 'from', Boolean(from), '#38bdf8')}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {from ? from.label : 'Select face / edge / vertex'}
            </span>
            {from ? (
              <span
                role="button"
                aria-label="Clear From selection"
                onClick={(e) => {
                  e.stopPropagation();
                  clearFrom();
                }}
                style={{ display: 'inline-flex', color: cssVar('text-muted'), padding: 1 }}
              >
                <X size={12} />
              </span>
            ) : null}
          </button>
        </div>

        {/* To selector */}
        <div style={rowStyle}>
          <span style={{ fontSize: 11.5, fontWeight: 600, color: '#22c55e', width: 42, flexShrink: 0 }}>To</span>
          <button
            type="button"
            onClick={() => setPickSlot('to')}
            style={pickBtnStyle(pickSlot === 'to', Boolean(to), '#22c55e')}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {to ? to.label : 'Select target face / edge / vertex'}
            </span>
            {to ? (
              <span
                role="button"
                aria-label="Clear To selection"
                onClick={(e) => {
                  e.stopPropagation();
                  clearTo();
                }}
                style={{ display: 'inline-flex', color: cssVar('text-muted'), padding: 1 }}
              >
                <X size={12} />
              </span>
            ) : null}
          </button>
        </div>

        {/* Flip & Angle controls */}
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button
            type="button"
            disabled={!ready}
            onClick={toggleFlip}
            style={{ ...actionBtnStyle(flip), opacity: ready ? 1 : 0.45 }}
            title="Flip alignment direction 180°"
          >
            <ArrowLeftRight size={13} />
            <span>Flip</span>
          </button>
          <button
            type="button"
            disabled={!ready}
            onClick={rotate90}
            style={{ ...actionBtnStyle(angleDeg % 360 !== 0), opacity: ready ? 1 : 0.45 }}
            title="Rotate 90° around the aligned axis"
          >
            <RotateCw size={13} />
            <span>Angle +90°</span>
          </button>
        </div>

        {/* Fine Angle input */}
        <div style={rowStyle}>
          <span style={{ fontSize: 11.5, color: cssVar('text-muted'), width: 42, flexShrink: 0 }}>Angle</span>
          <input
            type="number"
            step={15}
            disabled={!ready}
            value={angleDeg}
            onChange={(e) => setAngleDeg(Number(e.target.value) || 0)}
            style={{
              flex: 1,
              padding: '4px 8px',
              borderRadius: 6,
              border: `1px solid ${cssVar('border-strong')}`,
              background: cssVar('input-bg'),
              color: cssVar('text'),
              fontSize: 12,
              fontFamily: 'inherit',
              opacity: ready ? 1 : 0.5,
            }}
          />
          <span style={{ fontSize: 11, color: cssVar('text-muted') }}>deg</span>
        </div>

        {/* Capture Position checkbox (Fusion 360 style) */}
        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 7,
            fontSize: 11.5,
            color: cssVar('text'),
            cursor: 'pointer',
            userSelect: 'none',
            paddingTop: 2,
          }}
          title="Checked: records a dedicated Align step in the timeline. Unchecked: merges into a preceding Move/Align on the same body when possible."
        >
          <input
            type="checkbox"
            checked={capturePosition}
            onChange={(e) => setCapturePosition(e.target.checked)}
          />
          <span>Capture Position (add to timeline)</span>
        </label>

        {error ? (
          <div style={{ fontSize: 11, color: cssVar('danger'), lineHeight: 1.35 }}>{error}</div>
        ) : null}

        {/* OK / Cancel */}
        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', marginTop: 2 }}>
          <button
            type="button"
            onClick={close}
            style={{
              padding: '5px 12px',
              borderRadius: 6,
              border: `1px solid ${cssVar('border-strong')}`,
              background: cssVar('section-bg'),
              color: cssVar('text'),
              fontSize: 12,
              fontWeight: 500,
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!ready}
            onClick={commit}
            style={{
              padding: '5px 14px',
              borderRadius: 6,
              border: `1px solid ${cssVar('accent')}`,
              background: cssVar('accent'),
              color: '#fff',
              fontSize: 12,
              fontWeight: 600,
              cursor: ready ? 'pointer' : 'not-allowed',
              opacity: ready ? 1 : 0.5,
              fontFamily: 'inherit',
            }}
          >
            OK
          </button>
        </div>
      </div>
    </ToolHudShell>
  );
};
