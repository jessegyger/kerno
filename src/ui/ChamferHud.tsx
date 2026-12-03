import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useChamferStore } from '../solid/chamferSession';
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
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { LengthUnitLabel } from './UnitLabel';

export function ChamferHud() {
  const active = useChamferStore((s) => s.active);
  const mode = useChamferStore((s) => s.mode);
  const distance1 = useChamferStore((s) => s.distance1);
  const distance2 = useChamferStore((s) => s.distance2);
  const d1Typed = useChamferStore((s) => s.d1Typed);
  const edges = useChamferStore((s) => s.edges);
  const error = useChamferStore((s) => s.error);
  const setMode = useChamferStore((s) => s.setMode);
  const setDistance1 = useChamferStore((s) => s.setDistance1);
  const setDistance2 = useChamferStore((s) => s.setDistance2);
  const swapDistances = useChamferStore((s) => s.swapDistances);
  const clearEdges = useChamferStore((s) => s.clearEdges);
  const commit = useChamferStore((s) => s.commit);
  const close = useChamferStore((s) => s.close);

  const d1Ref = useRef<HTMLInputElement>(null);
  const d2Ref = useRef<HTMLInputElement>(null);
  const [hot, setHot] = useState<'d1' | 'd2' | null>(null);

  useEffect(() => {
    if (!active) return;
    const u1 = bindDraggedInput('chamfer-d1', () => d1Ref.current);
    const u2 = bindDraggedInput('chamfer-d2', () => d2Ref.current);
    return () => {
      u1();
      u2();
    };
  }, [active]);

  useLayoutEffect(() => {
    if (!active || d1Typed) return;
    autoFocusSelect(d1Ref.current);
  }, [active, distance1, d1Typed]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="solid"
      toolId="chamfer3d"
      title="Chamfer"
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel chamfer"
      error={error}
    >
      <ChamferHudBody
        mode={mode}
        distance1={distance1}
        distance2={distance2}
        edgesCount={edges.length}
        hot={hot}
        d1Ref={d1Ref}
        d2Ref={d2Ref}
        setHot={setHot}
        setMode={setMode}
        setDistance1={setDistance1}
        setDistance2={setDistance2}
        swapDistances={swapDistances}
        clearEdges={clearEdges}
      />
    </ToolHudShell>
  );
}

function ChamferHudBody({
  mode,
  distance1,
  distance2,
  edgesCount,
  hot,
  d1Ref,
  d2Ref,
  setHot,
  setMode,
  setDistance1,
  setDistance2,
  swapDistances,
  clearEdges,
}: {
  mode: 'equal' | 'twoDistance';
  distance1: string;
  distance2: string;
  edgesCount: number;
  hot: 'd1' | 'd2' | null;
  d1Ref: React.RefObject<HTMLInputElement | null>;
  d2Ref: React.RefObject<HTMLInputElement | null>;
  setHot: (hot: 'd1' | 'd2' | null) => void;
  setMode: (mode: 'equal' | 'twoDistance') => void;
  setDistance1: (v: string, source: 'type' | 'drag') => void;
  setDistance2: (v: string, source: 'type' | 'drag') => void;
  swapDistances: () => void;
  clearEdges: () => void;
}) {
  const layout = useHudLayout();

  const swapButton = (
    <button
      type="button"
      aria-label="Swap distances"
      title="Swap all D1 and D2 distances"
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.currentTarget.blur();
        swapDistances();
      }}
      style={swapBtn}
    >
      <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M2.5 5.2h10.2M10 2.5l2.8 2.7L10 7.9M13.5 10.8H3.3M6 8.1 3.2 10.8 6 13.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );

  return (
    <>
      <HudStatusPill filled={edgesCount > 0}>
        <span
          style={{
            padding: layout === 'vertical' ? 0 : '0 6px',
            fontSize: 12,
            color: edgesCount > 0 ? cssVar('text') : cssVar('text-muted'),
          }}
        >
          {edgesCount === 0
            ? 'Click edges to select'
            : `${edgesCount} edge${edgesCount === 1 ? '' : 's'} selected`}
        </span>
        {edgesCount > 0 ? (
          <button
            type="button"
            aria-label="Clear selected edges"
            title="Clear selected edges"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              clearEdges();
            }}
            style={clearBtn}
          >
            ×
          </button>
        ) : null}
      </HudStatusPill>

      <HudSegmented ariaLabel="Chamfer mode">
        <button
          type="button"
          aria-pressed={mode === 'equal'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setMode('equal')}
          style={adaptiveModeBtnStyle('solid', mode === 'equal', layout)}
        >
          Equal
        </button>
        <button
          type="button"
          aria-pressed={mode === 'twoDistance'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setMode('twoDistance')}
          style={adaptiveModeBtnStyle('solid', mode === 'twoDistance', layout)}
        >
          Two Distances
        </button>
      </HudSegmented>

      <HudField label={mode === 'equal' ? 'Distance' : 'Dist 1'} hideLabelInHorizontal>
        <HudPair>
          <label style={adaptiveFieldBoxStyle('solid', hot === 'd1', layout)}>
            <VariableOfferInput
              ref={d1Ref}
              value={distance1.replace(/mm$/i, '')}
              placeholder="0"
              aria-label={mode === 'equal' ? 'Chamfer distance in millimeters' : 'Chamfer distance 1 in millimeters'}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setHot('d1')}
              onBlur={() => setHot(null)}
              onChange={(event) => setDistance1(event.target.value, 'type')}
              style={adaptiveInputStyle(layout, 52, distance1.replace(/mm$/i, ''))}
            />
            <LengthUnitLabel style={unitStyle} />
          </label>
          {mode === 'twoDistance' ? swapButton : null}
        </HudPair>
      </HudField>

      {mode === 'twoDistance' ? (
        <HudField label="Dist 2" hideLabelInHorizontal>
          <label style={adaptiveFieldBoxStyle('solid', hot === 'd2', layout)}>
            <VariableOfferInput
              ref={d2Ref}
              value={distance2.replace(/mm$/i, '')}
              placeholder="0"
              aria-label="Chamfer distance 2 in millimeters"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setHot('d2')}
              onBlur={() => setHot(null)}
              onChange={(event) => setDistance2(event.target.value, 'type')}
              style={adaptiveInputStyle(layout, 52, distance2.replace(/mm$/i, ''))}
            />
            <LengthUnitLabel style={unitStyle} />
          </label>
        </HudField>
      ) : null}

      <HudActions>
        <button type="submit" style={commitBtn} title="Apply chamfer (Enter)">
          Apply
        </button>
      </HudActions>
    </>
  );
}

const clearBtn: React.CSSProperties = {
  width: 20,
  height: 20,
  padding: 0,
  marginRight: 3,
  border: 'none',
  borderRadius: 4,
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 14,
  lineHeight: 1,
  cursor: 'pointer',
};

const swapBtn: React.CSSProperties = {
  width: 28,
  height: 28,
  padding: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  cursor: 'pointer',
  outline: 'none',
};

const unitStyle: React.CSSProperties = hudUnitStyle;

const commitBtn: React.CSSProperties = hudCommitBtnStyle('solid');
